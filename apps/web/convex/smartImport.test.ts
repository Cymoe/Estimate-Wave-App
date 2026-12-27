import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { FREE_LOOKUPS } from "./lib/outreach";
import { markDuplicates, prepareSmartRow, type SmartRow, type SmartCheck } from "./lib/smartImport";

const record: SmartRow = {
  company: "Sample Mechanical", trade: "commercial hvac", phone: "4325550101",
  person: "Avery Example", title: "Service Director", email: "team@sample.example", emailKind: "company",
  website: "https://sample.example", notes: "Ask about renewals", research: "Maintains multiple sites.",
  city: "Mesa", state: "AZ", zip: "85201", origin: "Muse", sources: ["https://sample.example/team"],
};
const simple = { company: record.company, phone: record.phone, trade: record.trade };
const id = "smart-1234567890";
const other = "smart-9876543210";
async function fixture() {
  const t = setup();
  const { organizationId, as } = await signUp(t, "staff@example.com", { role: "staff" });
  await t.run(ctx => ctx.db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString(),
    walletBalanceCents: 2500, outreachFreeUsed: FREE_LOOKUPS }));
  const preview = (rows: SmartRow[]) => as.query(api.prospects.previewSmart, { organizationId, rows });
  const save = async (rows: SmartRow[], importId = id, checked?: SmartCheck[]) => {
    const checks = (checked ?? await preview(rows)).map(check => {
      if (check.action !== "add" && check.action !== "fill") throw Error("Cannot save this row: " + check.message);
      return { ...check, action: check.action as "add" | "fill" };
    });
    return as.mutation(api.prospects.saveSmart, { organizationId, importId, rows, checks });
  };
  const undo = (importId = id) => as.mutation(api.prospects.undoImport, { organizationId, importId });
  const snapshot = () => t.run(async ctx => ({
    contacts: await ctx.db.query("outreachContacts").collect(), lists: await ctx.db.query("outreachLists").collect(),
    members: await ctx.db.query("outreachMembers").collect(), prospects: await ctx.db.query("prospects").collect(),
    calls: await ctx.db.query("prospectCalls").collect(), counts: await ctx.db.query("prospectCounts").collect(),
    queue: await ctx.db.query("outreachQueue").collect(), wallet: (await ctx.db.get(organizationId))?.walletBalanceCents,
  }));
  return { t, organizationId, as, preview, save, undo, snapshot };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("whole-file duplicates are resolved before paging, conflicting rows are held and malformed data is flagged", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    line: i + 2, row: { company: "Example " + i, trade: "other", phone: String(4325550100 + i) }, issues: [],
  }));
  const marked = markDuplicates([...rows, { ...rows[0], line: 32 }, { ...rows[1], row: { ...rows[1].row, title: "CEO" }, line: 33 }]);
  expect(marked.filter(m => m.issues.length).map(m => m.line)).toEqual([3, 32, 33]);
  const suppressed = markDuplicates([rows[0], { ...rows[0], line: 33, issues: ["Opted out"] }]);
  expect(suppressed.every(item => item.issues.length)).toBe(true);
  for (const patch of [{ phone: "bad" }, { email: "bad" }, { person: "service manager" },
    { website: "javascript:alert(1)" }, { sources: ["data:text/html,bad"] }, { research: "=1+2" }, { notes: "a".repeat(501) }]) {
    expect(prepareSmartRow({ ...record, ...patch }).issues.length).toBeGreaterThan(0);
  }
});

test("a sourced business lands in the existing columns and Calls, with no lookup, charge or extra copy on retry", async () => {
  const s = await fixture();
  const before = await s.snapshot();
  const rows = [{ ...record, phone: "+1 (432) 555-0101" }];
  const checks = await s.preview(rows);
  expect(checks[0].action).toBe("add");
  expect(await s.snapshot()).toEqual(before);
  expect(await s.save(rows, id, checks)).toEqual({ added: 1, filled: 0, verified: 1 });
  const saved = await s.snapshot();
  expect(saved.contacts).toHaveLength(1);
  const [c] = saved.contacts;
  expect(c).toMatchObject({ key: "business:" + record.phone, person: { name: record.person, title: record.title, source: "csv" },
    phones: [{ number: record.phone, line: "work" }], emails: [{ email: record.email }], website: "sample.example",
    mailing: { city: "Mesa", state: "AZ", zip: "85201" }, research: { answer: record.research, sources: [{ url: record.sources![0] }] } });
  expect(c.emails?.[0].verified).toBeUndefined();
  for (const cell of Object.values(c.enrichment!)) {
    expect(cell?.status).toBe("found");
    expect(cell?.tries?.at(-1)?.note).toContain("Muse");
  }
  expect(saved.prospects[0]).toMatchObject({ notes: record.notes, email: record.email, contactId: c._id });
  expect(saved.prospects[0].contactName).toBeUndefined();
  const opened = await s.as.query(api.prospects.open, { organizationId: s.organizationId, id: saved.prospects[0]._id });
  expect(opened.prospect.contactName).toBe(record.person);
  expect(saved).toMatchObject({ calls: [], queue: [], wallet: 2500 });
  expect((await s.preview(rows))[0].action).toBe("skip");
  expect(await s.save(rows, id, checks)).toEqual({ added: 1, filled: 0, verified: 1 });
  expect(await s.snapshot()).toEqual(saved);
  expect(await s.undo()).toEqual({ removed: 1, more: false });
  expect(await s.snapshot()).toEqual(before);
});

test("a second source can fill exact matches without changing saved data, notes or callbacks", async () => {
  const s = await fixture();
  await s.as.mutation(api.prospects.importRows, { organizationId: s.organizationId, importId: "old-import",
    rows: [{ ...simple, email: record.email, notes: "Keep me" }] });
  const [p] = (await s.snapshot()).prospects;
  await s.t.run(ctx => ctx.db.patch(p._id, { status: "callback", lastNote: "Call Tuesday" }));
  const fill = [{ ...simple, person: record.person, title: record.title, origin: "Another agent" }];
  expect((await s.preview(fill))[0]).toMatchObject({ action: "fill", fields: ["Decision maker", "Job title"] });
  expect(await s.save(fill)).toEqual({ added: 0, filled: 1, verified: 1 });
  const saved = await s.snapshot();
  expect(saved.contacts[0].person?.name).toBe(record.person);
  expect(saved.contacts[0].emails?.[0].email).toBe(record.email);
  expect(saved.prospects[0]).toMatchObject({ notes: "Keep me", status: "callback", lastNote: "Call Tuesday" });
  expect((await s.undo()).removed).toBe(0);
  expect((await s.undo("old-import")).removed).toBe(0);
  for (const diff of [{ email: "other@sample.example" }, { phone: "4325550198" }, { notes: "new notes" },
    { person: "Different Person" }, { company: "Someone else" }, { title: "Owner", person: record.person }]) {
    expect((await s.preview([{ ...simple, ...diff }]))[0].action).toBe("conflict");
  }
  expect(await s.snapshot()).toEqual(saved);
});

test("a business without a phone is saved only in Outreach, then links in place when supplied a matching office", async () => {
  const s = await fixture();
  const { phone, ...partial } = record;
  await s.save([partial]);
  const a = await s.snapshot();
  expect(a.prospects).toEqual([]);
  expect(a.contacts[0].phones).toBeUndefined();
  expect(a.contacts[0].note).toBeUndefined();
  expect(a.contacts[0].smartImport?.pendingNotes).toBe(record.notes);
  const pageArgs = { organizationId: s.organizationId, listId: a.lists[0]._id };
  expect((await s.as.query(api.outreach.contactsPage, pageArgs)).rows[0].prospectNotes).toBe(record.notes);
  const member = await signUp(s.t, "partner@example.com");
  await s.t.run(ctx => ctx.db.insert("memberships", {
    organizationId: s.organizationId, userId: member.userId, role: "owner", createdAt: new Date().toISOString(),
  }));
  const ordinary = await member.as.query(api.outreach.contactsPage, pageArgs);
  expect(JSON.stringify(ordinary)).not.toContain(record.notes);
  const fill = [{ ...partial, phone }];
  expect((await s.preview(fill))[0].fields).toEqual(["Phone"]);
  expect(await s.save(fill, other)).toEqual({ added: 0, filled: 1, verified: 1 });
  const b = await s.snapshot();
  expect(b.contacts).toHaveLength(1);
  expect(b.contacts[0]._id).toBe(a.contacts[0]._id);
  expect(b.prospects[0]).toMatchObject({ phone, contactId: a.contacts[0]._id, notes: record.notes });
  expect(b.lists[0].rowCount).toBe(1);
  expect((await s.undo()).removed).toBe(0);
  expect((await s.undo(other)).removed).toBe(0);
});

test("a changed batch rolls back completely, including if the contact becomes restricted during review", async () => {
  const s = await fixture();
  const rows = [simple, { company: "Second", trade: "plumbing", phone: "4325550102", email: "info@other.example" }];
  const preview = await s.preview(rows);
  await s.t.run(ctx => ctx.db.insert("emailOptOuts", { organizationId: s.organizationId, email: rows[1].email!,
    how: "unsubscribe", at: new Date().toISOString() }));
  await expect(s.save(rows, id, preview)).rejects.toThrow(/changed/);
  expect((await s.preview(rows))[1].action).toBe("blocked");
  await s.as.mutation(api.calls.addDoNotCall, { phone: simple.phone! });
  expect((await s.preview(rows))[0].action).toBe("blocked");
  expect((await s.snapshot()).contacts).toEqual([]);
});

test("prospect-only caller details, active lookups, changed selections and other organizations stay protected", async () => {
  const s = await fixture();
  const outsider = await signUp(s.t, "other@example.com", { role: "staff" });
  const ordinary = await signUp(s.t, "member@example.com");
  for (const { as, organizationId } of [outsider, ordinary]) {
    for (const scope of [s.organizationId, organizationId].slice(0, as === outsider.as ? 1 : 2)) {
      await expect(as.query(api.prospects.previewSmart, { organizationId: scope, rows: [record] })).rejects.toThrow();
      await expect(as.mutation(api.prospects.saveSmart, { organizationId: scope, rows: [record], importId: id,
        checks: [{ action: "add", fields: [], message: "" }] })).rejects.toThrow();
    }
  }
  await s.save([simple]);
  const { contacts: [c], prospects: [p] } = await s.snapshot();
  const checks = await s.preview([record]);
  await s.t.run(ctx => ctx.db.patch(p._id, { contactName: "Caller Name" }));
  expect((await s.preview([record]))[0].action).toBe("conflict");
  await expect(s.save([record], other, checks)).rejects.toThrow();
  await s.t.run(ctx => ctx.db.patch(c._id, { enrichment: { ...c.enrichment!, email: { status: "running" } } }));
  expect((await s.preview([{ ...simple, email: record.email }]))[0].action).toBe("conflict");
});

test("the real waterfall queues only a missing field after Smart Import", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn());
  const s = await fixture();
  await s.save([{ ...record, email: undefined, emailKind: undefined }]);
  const { contacts: [c], lists: [list] } = await s.snapshot();
  await s.as.mutation(api.outreach.enrich, { organizationId: s.organizationId, contactIds: [c._id], listId: list._id,
    fields: ["phone", "email", "person", "research"], bulk: true });
  const { queue } = await s.snapshot();
  expect(queue.map(q => q.fields)).toEqual([["email"]]);
  expect(fetch).not.toHaveBeenCalled();
});

test("a checked name, its role and its source cannot be substituted during save or retry", async () => {
  const s = await fixture();
  const checked = await s.preview([record]);
  const changed = { ...record, person: "New Person" };
  await expect(s.save([changed], id, checked)).rejects.toThrow(/changed/);
  expect((await s.snapshot()).contacts).toHaveLength(0);
  await s.save([record], id, checked);
  await expect(s.save([{ ...record, origin: "Another agent" }], id, checked)).rejects.toThrow(/changed/);
});

test("an outside list cannot contradict a named routing suggestion, including the title", async () => {
  const s = await fixture();
  const notes = 'Ask for Avery Example, Service Director, or service manager. “Who handles renewals?”';
  await s.save([{ ...simple, notes }]);
  const data = { ...simple, person: "Avery Example" };
  expect((await s.preview([{ ...data, title: "Owner" }]))[0].action).toBe("conflict");
  expect((await s.preview([{ ...data, title: "Service Director" }]))[0].action).toBe("fill");
});

test("the list of a filled office cannot change the destination for another trade", async () => {
  const s = await fixture();
  await s.save([simple]);
  await s.save([{ ...simple, trade: "other", email: record.email },
    { company: "Example South", trade: "other", phone: "4325550199" }], other);
  const saved = await s.snapshot();
  expect(saved.lists.map(l => [l.prospectTrade, l.rowCount])).toEqual([["commercial hvac", 1], ["other", 1]]);
});

test("two branch labels on one domain remain distinct and restricted mail never moves to Calls", async () => {
  const s = await fixture();
  const first = { ...record, company: "Example Air - East", phone: undefined };
  const second = { ...record, company: "Example Air - West", email: undefined, emailKind: undefined };
  await s.save([first]);
  expect((await s.preview([second]))[0].action).toBe("add");
  await s.t.run(ctx => ctx.db.insert("emailOptOuts", { organizationId: s.organizationId, email: record.email!,
    how: "unsubscribe", at: new Date().toISOString() }));
  expect((await s.preview([{ ...second, company: first.company }]))[0].action).toBe("blocked");
  expect((await s.undo()).removed).toBe(1);
});
