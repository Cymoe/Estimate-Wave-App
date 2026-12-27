import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { DEFAULT_SCRIPT, fillScript, freshPlace, readProspects } from "./lib/prospects";
import { setup, signUp } from "./test.setup";

const DAY = 24 * 60 * 60 * 1000;
// A Tuesday, 10am in Midland.
const TUESDAY = Date.parse("2026-11-03T16:00:00Z");
const IMPORT = "import-0001";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TUESDAY);
});
afterEach(() => vi.useRealTimers());

const row = (n: number, over: Record<string, unknown> = {}) => ({ company: `Roofer ${n}`, phone: `(432) 555-01${String(n).padStart(2, "0")}`, trade: "roofing", tier: "B", reviews: n, ...over });

async function start(rows: unknown[] = [row(1), row(2), row(3, { tier: "A" })]) {
  const t = setup();
  const boss = await signUp(t, "boss@example.com", { role: "super_admin" });
  const { organizationId } = boss;
  await boss.as.mutation(api.prospects.importRows, { organizationId, importId: IMPORT, rows });
  const list = (tab: "call" | "callback" | "interested" | "done", more: { trade?: string; search?: string; limit?: number } = {}) => boss.as.query(api.prospects.list, { organizationId, tab, ...more });
  const names = async (...args: Parameters<typeof list>) => (await list(...args)).map((p) => p.company);
  const counts = async () => Object.fromEntries((await boss.as.query(api.prospects.overview, { organizationId })).counts.map((c) => [`${c.trade}/${c.status}`, c.count]));
  const log = (id: Id<"prospects">, outcome: "no_answer" | "voicemail" | "callback" | "interested" | "not_interested" | "wrong_number" | "do_not_call", more = {}) =>
    boss.as.mutation(api.prospects.log, { organizationId, id, outcome, ...more });
  const open = (id: Id<"prospects">) => boss.as.query(api.prospects.open, { organizationId, id });
  return { t, ...boss, list, names, counts, log, open };
}

describe("reading a spreadsheet", () => {
  test("the lead finder's columns, quoted commas, repeats and rows without a number", () => {
    const { rows, noPhone, repeats } = readProspects(
      'Tier,Company,Vertical,Phone,Email,Website,City,Google Rating,Google Reviews,Notes\r\n' +
        'A,"Peak, Inc",pest_control,(214) 555-0101,Info@Peak.example,https://peak.example,Dallas,4.9,"1,204",Hiring\r\n' +
        "B,No Phone,roofing,,,,,,,\r\n" +
        "B,Peak again,roofing,+1 214 555 0101,,,,,,\r\n" +
        "C,Odd,roofing,2145550102,not-an-email,javascript:alert(1),,nine,,\r\n",
    );
    expect(rows).toEqual([
      { company: "Peak, Inc", phone: "2145550101", trade: "pest control", tier: "A", email: "info@peak.example", website: "https://peak.example", city: "Dallas", rating: 4.9, reviews: 1204, notes: "Hiring" },
      { company: "Odd", phone: "2145550102", trade: "roofing", tier: "C" },
    ]);
    expect({ noPhone, repeats }).toEqual({ noPhone: 1, repeats: 1 });
  });
  test("a file with no phone column is refused", () => expect(() => readProspects("Company,City\nA,B")).toThrow("Phone column"));
  test("best first, and the script fills in", () => {
    expect(freshPlace({ tier: "A", reviews: 1 })).toBeLessThan(freshPlace({ tier: "B", reviews: 9000 }));
    expect(freshPlace({})).toBeLessThan(0);
    const said = fillScript(DEFAULT_SCRIPT, { caller: "Sam", us: "Webb Leads", company: "Peak", trade: "roofing" });
    expect(said).toContain("this is Sam with Webb Leads");
    expect(said).not.toMatch(/[{}]/);
  });
});

describe("the list", () => {
  test("best first; the same file twice adds nobody twice", async () => {
    const s = await start();
    expect(await s.names("call")).toEqual(["Roofer 3", "Roofer 2", "Roofer 1"]);
    const again = await s.as.mutation(api.prospects.importRows, { organizationId: s.organizationId, importId: "import-0002", rows: [row(1), row(4), { company: "Nobody" }] });
    expect(again).toEqual({ added: 1, already: 1, blocked: 0, unreadable: 1 });
    expect(await s.counts()).toEqual({ "roofing/to_call": 4 });
  });

  test("numbers that asked not to be called never come in", async () => {
    const s = await start([]);
    await s.as.mutation(api.calls.addDoNotCall, { phone: "4325550101" });
    expect(await s.as.mutation(api.prospects.importRows, { organizationId: s.organizationId, importId: IMPORT, rows: [row(1)] })).toMatchObject({ added: 0, blocked: 1 });
  });

  test("by trade, and by name", async () => {
    const s = await start([row(1), row(2, { company: "Green Lawns", trade: "landscaping" })]);
    expect(await s.names("call", { trade: "landscaping" })).toEqual(["Green Lawns"]);
    expect(await s.names("done", { search: "roofer" })).toEqual(["Roofer 1"]);
  });

  test("a name search spans call stages but stays in the selected trade before the result limit", async () => {
    const s = await start([row(1, { company: "Example Roofing" }), row(2, { company: "Example Air", trade: "commercial hvac" })]);
    expect((await s.names("done", { search: "Example" })).sort()).toEqual(["Example Air", "Example Roofing"]);
    for (const [trade, match] of [["commercial hvac", "Example Air"], ["roofing", "Example Roofing"]]) {
      expect(await s.names("done", { search: "Example", trade, limit: 1 })).toEqual([match]);
    }
    expect(await s.names("call", { search: "Example", trade: "plumbing" })).toEqual([]);
  });

  test("undo takes back the import but keeps anyone already called", async () => {
    const s = await start();
    const [first] = await s.list("call");
    await s.log(first._id, "interested");
    expect(await s.as.mutation(api.prospects.undoImport, { organizationId: s.organizationId, importId: IMPORT })).toEqual({ removed: 2, more: false });
    expect(await s.counts()).toEqual({ "roofing/interested": 1 });
    expect(await s.names("interested")).toEqual(["Roofer 3"]);
  });

  test("only staff who belong to the company, and never another company's rows", async () => {
    const s = await start();
    const [first] = await s.list("call");
    const { organizationId } = s;
    const contractor = await signUp(s.t, "owner@example.com");
    const staff = await signUp(s.t, "staff@example.com", { role: "staff" });
    await expect(contractor.as.query(api.prospects.overview, { organizationId: contractor.organizationId })).rejects.toThrow(/staff/);
    await expect(staff.as.query(api.prospects.list, { organizationId, tab: "call" })).rejects.toThrow(/access/);
    await expect(staff.as.query(api.prospects.open, { organizationId: staff.organizationId, id: first._id })).rejects.toThrow(/any more/);
    await expect(staff.as.mutation(api.prospects.log, { organizationId: staff.organizationId, id: first._id, outcome: "interested" })).rejects.toThrow(/any more/);
    expect(await staff.as.query(api.prospects.list, { organizationId: staff.organizationId, tab: "call" })).toEqual([]);
    await expect(s.t.query(api.prospects.overview, { organizationId })).rejects.toThrow(/signed in/);
  });
});

describe("a list the owner had loaded", () => {
  const csv = "Company,Phone,Vertical\nPeak,4325550101,roofing\nMesa,4325550102,roofing\n";
  const args = { company: "Webb Leads", importId: "owner-0001", csv };

  test("makes the account once, adds the companies, and a second run changes nothing", async () => {
    const t = setup();
    await expect(t.mutation(internal.prospects.loadList, args)).rejects.toThrow(/owner/);
    const boss = await signUp(t, "boss@example.com", { role: "super_admin" });
    await expect(t.query(internal.prospects.verifyList, args)).rejects.toThrow(/wasn't found/);
    expect(await t.mutation(internal.prospects.loadList, args)).toEqual({ state: "created" });
    expect(await t.mutation(internal.prospects.loadList, { ...args, company: "webb leads" })).toEqual({ state: "existing" });
    expect(await t.query(internal.prospects.verifyList, args)).toEqual({ rows: 2, here: 2 });
    const mine = (await boss.as.query(api.organizations.list, {})).filter((o) => o.name === "Webb Leads");
    expect(mine).toHaveLength(1);
    expect(await boss.as.query(api.prospects.list, { organizationId: mine[0]._id, tab: "call" })).toHaveLength(2);
  });

  test("uses the account that is already there, and refuses to guess between two", async () => {
    const s = await start([]);
    await s.as.mutation(api.organizations.update, { id: s.organizationId, data: { name: "Webb Leads" } });
    await s.t.mutation(internal.prospects.loadList, args);
    expect(await s.names("call")).toHaveLength(2);
    await s.as.mutation(api.organizations.create, { data: { name: "Webb Leads" } });
    await expect(s.t.mutation(internal.prospects.loadList, args)).rejects.toThrow(/More than one/);
  });
});

describe("the owner's daily call brief", () => {
  const company = "Webb Leads";
  const hvac = (n: number) => row(n, { company: `Air ${n}`, trade: "Commercial HVAC", notes: "Private details" });
  const activity = (s: Awaited<ReturnType<typeof start>>, phones: string[] = []) =>
    s.t.query(internal.prospects.dailyActivity, { company, phones });
  async function ready(rows = [hvac(1)]) {
    const s = await start(rows);
    await s.as.mutation(api.organizations.update, { id: s.organizationId, data: { name: company } });
    return s;
  }

  test("no account creation or unlocking, no other company, ambiguous owner or duplicate company", async () => {
    const s = await start([]);
    await expect(activity(s)).rejects.toThrow(/single active/);
    expect(await s.t.run(ctx => ctx.db.query("organizations").collect())).toHaveLength(1);
    await s.as.mutation(api.organizations.update, { id: s.organizationId, data: { name: company } });
    const before = await s.t.run(ctx => ctx.db.get(s.organizationId));
    expect(await activity(s)).toEqual({ date: "2026-11-03", rows: [], callbacks: [] });
    expect(await s.t.run(ctx => ctx.db.get(s.organizationId))).toEqual(before);
    await expect(s.t.query(internal.prospects.dailyActivity, { company: "Other", phones: [] })).rejects.toThrow(/Only Webb Leads/);
    await s.as.mutation(api.organizations.create, { data: { name: company } });
    await expect(activity(s)).rejects.toThrow(/single active/);
    await signUp(s.t, "second@example.com", { role: "super_admin" });
    await expect(activity(s)).rejects.toThrow(/single platform owner/);
  });

  test("a similarly named tenant cannot stand in for the owner's account", async () => {
    const s = await start([]);
    const tenant = await signUp(s.t, "other@example.com");
    await tenant.as.mutation(api.organizations.update, { id: tenant.organizationId, data: { name: company } });
    await expect(activity(s)).rejects.toThrow(/must own/);
    await s.t.run(ctx => ctx.db.patch(s.userId, { role: "staff" }));
    await expect(activity(s)).rejects.toThrow(/single platform owner/);
  });

  test("zero to ten distinct canonical numbers, always in request order", async () => {
    const s = await ready();
    const phones = Array.from({ length: 10 }, (_, i) => "432555010" + i);
    for (const bad of [["4325550100", "4325550100"], ["(432) 555-0100"], ["432555010a"], [...phones, "4325550110"]]) {
      await expect(activity(s, bad)).rejects.toThrow(/distinct 10-digit/);
    }
    const { rows } = await activity(s, phones);
    expect(rows.map(r => r.phone)).toEqual(phones);
    expect(rows[0]).toEqual({ phone: phones[0], status: "absent", attempts: 0 });
    expect(rows[1]).toEqual({ phone: phones[1], status: "to_call", company: "Air 1", attempts: 0 });
  });

  test("only confirms a visible linked Outreach brief, without sending its contents or logging a call", async () => {
    const s = await ready([
      { ...hvac(1), notes: '01 · Start here. Ask for Avery P. Example, owner. “Who handles renewals?”' },
      { ...hvac(2), notes: '02 · 2026-11-03. Ask for the manager. “Who handles repairs?”' },
      hvac(3),
    ]);
    await s.t.run(ctx => ctx.db.patch(s.organizationId, { toolsUnlockedAt: new Date().toISOString() }));
    const rows = (await s.list("call")).reverse();
    const phones = rows.map(r => r.phone);
    const brief = await activity(s, phones);
    expect(brief.rows.map(r => r.outreachBrief)).toEqual([true, true, undefined]);
    expect(brief.rows.every(r => r.attempts === 0)).toBe(true);
    expect(JSON.stringify(brief)).not.toMatch(/Avery|manager|renewals|repairs|Private details/);
    const c = await s.t.run(ctx => ctx.db.get(rows[0].contactId!));
    const listId = c!.listIds[0];
    const page = await s.as.query(api.outreach.contactsPage, { organizationId: s.organizationId, listId });
    expect(page.rows.filter(r => r.prospectNotes?.includes("Ask for"))).toHaveLength(2);
    await s.t.run(async ctx => {
      const member = await ctx.db.query("outreachMembers").withIndex("by_list_contact", q =>
        q.eq("listId", listId).eq("contactId", c!._id)).unique();
      await ctx.db.delete(member!._id);
    });
    await s.log(rows[1]._id, "not_interested");
    expect((await activity(s, phones)).rows.every(r => !r.outreachBrief)).toBe(true);
  });

  const notes = '01 · Start here. Ask for the service manager. “Who handles renewals?” Check with the service manager.';
  const brief = (n: number) => ({ ...hvac(n), notes, email: `office${n}@air.example` });
  const edit = (n: number) => ({
    business: `Air ${n}`, phone: `432555010${n}`, expectedRole: "Service Manager", name: "Jordan Example", title: "Service Director",
  });
  async function suggestions(rows = [brief(1)]) {
    const s = await ready(rows);
    await s.t.run(ctx => ctx.db.patch(s.organizationId, { toolsUnlockedAt: new Date().toISOString() }));
    const check = (edits: ReturnType<typeof edit>[]) => s.t.query(internal.prospects.checkSuggestions, { company, edits });
    const apply = (edits: ReturnType<typeof edit>[]) => s.t.mutation(internal.prospects.applySuggestions, { company, edits });
    return { ...s, check, apply };
  }

  test("a suggested name changes only the ask in Outreach, keeping the callback, history and contact intact on repeat", async () => {
    const s = await suggestions();
    const [p] = await s.list("call");
    await s.log(p._id, "callback", { note: "Call after lunch", callbackAt: new Date(TUESDAY + DAY).toISOString() });
    const contact = () => s.t.run(ctx => ctx.db.get(p.contactId!));
    const before = await s.open(p._id);
    const business = await contact();
    const edits = [edit(1)];
    const ask = "Jordan Example, Service Director";
    const updated = notes.replace("the service manager", ask);
    expect(await s.check(edits)).toEqual({ rows: [{ phone: p.phone, status: "ready", ask: "the service manager" }] });
    vi.setSystemTime(TUESDAY + 1000);
    const updatedAt = new Date().toISOString();
    expect(await s.apply(edits)).toEqual({ checked: 1 });
    const page = await s.as.query(api.outreach.contactsPage, { organizationId: s.organizationId, listId: business!.listIds[0] });
    expect(page.rows[0]).toMatchObject({ prospectId: p._id, prospectNotes: updated, prospectLastOutcome: "callback" });
    expect(page.rows[0].prospectContactName).toBeUndefined();
    expect(await s.check(edits)).toEqual({ rows: [{ phone: p.phone, status: "verified", ask }] });
    vi.setSystemTime(TUESDAY + 2000);
    expect(await s.apply(edits)).toEqual({ checked: 1 });
    expect(await s.open(p._id)).toEqual({ ...before, prospect: { ...before.prospect, notes: updated, updatedAt } });
    expect(await contact()).toEqual({ ...business, updatedAt });
  });

  test("accept a city or a leading job title, but never replace a named suggestion or truncate the question", async () => {
    const s = await suggestions([
      { ...brief(1), city: "Dallas", notes: notes.replace("the service manager", "Dallas sales manager") },
      { ...brief(2), notes: notes.replace("the service manager", "Director of operations") },
      { ...brief(3), notes: notes.replace("the service manager", "Taylor Example") },
      { ...brief(4), notes: notes.padEnd(500, "x") },
    ]);
    const edits = ["Dallas sales manager", "director of operations", "Taylor Example", "service manager"]
      .map((expectedRole, i) => ({ ...edit(i + 1), expectedRole }));
    expect((await s.check(edits)).rows.map(r => r.status)).toEqual(["ready", "ready", "conflict", "conflict"]);
    await expect(s.apply(edits)).rejects.toThrow();
  });

  test("a stale role, mismatched company or existing suggestion rejects the entire batch", async () => {
    const s = await suggestions([brief(1), brief(2)]);
    const first = edit(1);
    const second = { ...edit(2), name: "Riley Example" };
    const before = await s.list("call");
    for (const stale of [{ expectedRole: "owner" }, { business: first.business }]) {
      const edits = [first, { ...second, ...stale }];
      expect((await s.check(edits)).rows.map(r => [r.phone, r.status])).toEqual([[first.phone, "ready"], [second.phone, "conflict"]]);
      await expect(s.apply(edits)).rejects.toThrow();
      expect(await s.list("call")).toEqual(before);
    }
    await s.apply([second]);
    const conflict = [first, { ...second, name: "Alex Example" }];
    await expect(s.apply(conflict)).rejects.toThrow();
    expect((await s.check([first, second])).rows.map(r => r.status)).toEqual(["ready", "verified"]);
  });

  test("confirmed names, blocked or hidden contacts and other trades cannot receive suggestions", async () => {
    const s = await suggestions([...[1, 2, 3, 4, 5, 6].map(brief), { ...brief(7), trade: "roofing" }]);
    const [one, two, three, four, five, six] = (await s.list("call")).reverse();
    await s.as.mutation(api.prospects.update, { organizationId: s.organizationId, id: one._id, contactName: "Avery Example", email: "" });
    await s.t.run(ctx => ctx.db.patch(two.contactId!, { person: { name: "Casey Example", source: "tx-comptroller" } }));
    await s.log(three._id, "wrong_number");
    await s.log(four._id, "do_not_call");
    await s.log(five._id, "not_interested");
    await s.t.run(ctx => ctx.db.patch(six.contactId!, { listIds: [] }));
    const edits = [1, 2, 3, 4, 5, 6, 7].map(edit);
    expect((await s.check(edits)).rows.map(r => r.status)).toEqual(Array(7).fill("conflict"));
    for (const e of edits) await expect(s.apply([e])).rejects.toThrow();
  });

  test("both suggestion operations require the owner's account and one to seven distinct office numbers", async () => {
    const s = await suggestions();
    const first = edit(1);
    for (const edits of [[], [first, first], [{ ...first, phone: "(432) 555-0101" }], Array.from({ length: 8 }, (_, i) => edit(i))]) {
      await expect(s.check(edits)).rejects.toThrow();
      await expect(s.apply(edits)).rejects.toThrow();
    }
    const other = { company: "Other", edits: [first] };
    await expect(s.t.query(internal.prospects.checkSuggestions, other)).rejects.toThrow();
    await expect(s.t.mutation(internal.prospects.applySuggestions, other)).rejects.toThrow();
    await s.t.run(ctx => ctx.db.patch(s.organizationId, { toolsUnlockedAt: undefined }));
    await expect(s.apply([first])).rejects.toThrow();
  });

  describe("filling missing Outreach contacts from public business sources", () => {
    const roof = { company, trade: "roofing" } as const;
    const air = { company, trade: "commercial hvac" } as const;
    const person = { name: "Jordan Example", title: "President", source: "https://peak.example/leadership" };
    const email = { address: "office@peak.example", kind: "company", source: "https://peak.example/contact" } as const;
    const office = (n: number) => ({ business: `Roofer ${n}`, phone: `43255501${String(n).padStart(2, "0")}` });
    async function fixture(rows: (ReturnType<typeof row> & Record<string, unknown>)[] = [row(1)]) {
      const s = await ready(rows);
      await s.t.run(ctx => ctx.db.patch(s.organizationId, { toolsUnlockedAt: new Date().toISOString() }));
      const snapshot = () => s.t.run(async ctx => ({
        contacts: await ctx.db.query("outreachContacts").collect(),
        prospects: await ctx.db.query("prospects").collect(),
        calls: await ctx.db.query("prospectCalls").collect(),
      }));
      return { ...s, snapshot };
    }

    test("pages one trade by office, exposing gaps without saved names, addresses or notes", async () => {
      const s = await fixture([...Array.from({ length: 21 }, (_, i) => row(i + 1)), {
        ...hvac(22), city: "Odessa", website: "https://air.example", email: "saved@air.example",
        notes: notes.replace("the service manager", "Avery Example, Director"),
      }]);
      const page = (offset: number) => s.t.query(internal.prospects.contactRoster, { ...roof, offset });
      const first = await page(0);
      expect(first.rows).toHaveLength(20);
      expect(first.next).toBe(20);
      const last = await page(first.next!);
      expect(last.next).toBeNull();
      expect(last.rows).toHaveLength(1);
      expect([...first.rows, ...last.rows]).toEqual(expect.arrayContaining(
        Array.from({ length: 21 }, (_, i) => ({ ...office(i + 1), missingName: true, missingEmail: true })),
      ));
      expect(await s.t.query(internal.prospects.contactRoster, { ...air, offset: 0 })).toEqual({
        rows: [{ business: "Air 22", phone: "4325550122", city: "Odessa", website: "https://air.example", missingName: true, missingEmail: false }],
        next: null, skipped: 0,
      });
      for (const offset of [-1, 0.5, 501]) await expect(page(offset)).rejects.toThrow();
    });

    test("a read-only check followed by a repeatable fill keeps the callback and leaves delivery unverified", async () => {
      const s = await fixture([row(1, { notes: "Keep the original notes" })]);
      const [p] = await s.list("call");
      await s.log(p._id, "callback", { note: "Call back tomorrow", callbackAt: new Date(TUESDAY + DAY).toISOString() });
      const args = { ...roof, edits: [{ ...office(1), person, email }] };
      const before = await s.snapshot();
      expect(await s.t.query(internal.prospects.checkContactGaps, args)).toEqual({ rows: [{ phone: p.phone, status: "ready" }] });
      expect(await s.snapshot()).toEqual(before);
      vi.setSystemTime(TUESDAY + 1000);
      expect(await s.t.mutation(internal.prospects.applyContactGaps, args)).toEqual({ checked: 1 });
      const saved = await s.snapshot();
      expect(saved.contacts).toHaveLength(1);
      expect(saved.contacts[0].person).toEqual({ name: person.name, title: person.title, source: "csv" });
      expect(saved.contacts[0].emails).toEqual([{ email: email.address, source: "csv" }]);
      expect(saved.contacts[0].enrichment?.person.tries?.at(-1)?.note).toContain(person.source);
      expect(saved.contacts[0].enrichment?.email.tries?.at(-1)?.note).toBe("Company inbox at " + email.source);
      expect(saved.prospects).toEqual([{ ...before.prospects[0], email: email.address, updatedAt: new Date().toISOString() }]);
      expect(saved.calls).toEqual(before.calls);
      expect((await s.open(p._id)).prospect).toMatchObject({ contactName: person.name, email: email.address });
      expect(await s.t.query(internal.prospects.checkContactGaps, args)).toEqual({ rows: [{ phone: p.phone, status: "verified" }] });
      vi.setSystemTime(TUESDAY + 2000);
      await s.t.mutation(internal.prospects.applyContactGaps, args);
      expect(await s.snapshot()).toEqual(saved);
    });

    test("email alone preserves a named call guide and a name alone preserves an existing mailbox", async () => {
      const guide = notes.replace("the service manager", "Avery Example, Director");
      const s = await fixture([{ ...hvac(1), notes: guide }, { ...hvac(2), email: "saved@air.example" }]);
      const edits = [
        { business: "Air 1", phone: office(1).phone, email: { ...email, address: "avery@air.example", kind: "direct" as const } },
        { business: "Air 2", phone: office(2).phone, person },
      ];
      expect(await s.t.mutation(internal.prospects.applyContactGaps, { ...air, edits })).toEqual({ checked: 2 });
      const saved = await s.snapshot();
      expect(saved.prospects[0]).toMatchObject({ notes: guide, email: "avery@air.example" });
      expect(saved.contacts[0].person).toBeUndefined();
      expect(saved.contacts[1].emails).toEqual([{ email: "saved@air.example", source: "csv" }]);
      expect(saved.contacts[1].person?.name).toBe(person.name);
      const change = { ...air, edits: [{ business: "Air 1", phone: office(1).phone, person }] };
      await expect(s.t.mutation(internal.prospects.applyContactGaps, change)).rejects.toThrow();
      expect(await s.snapshot()).toEqual(saved);
    });

    const guidePerson = { ...person, source: "call-guide" };
    const guide = notes.replace("the service manager", "Jordan Example, President");
    const guided = (n: number) => ({ business: `Air ${n}`, phone: office(n).phone, person: guidePerson });

    test("reviewed names populate the contact and call card once, leaving other data intact", async () => {
      const alternate = guide.replace("President.", "President, or Midland service manager.");
      const s = await fixture([{ ...brief(1), notes: alternate, city: "Midland" }, { ...hvac(2), notes: guide }]);
      const args = { ...air, edits: [guided(1), guided(2)] };
      const check = async () => (await s.t.query(internal.prospects.checkContactGaps, args)).rows.map(r => r.status);
      const before = await s.snapshot();
      expect(await check()).toEqual(["ready", "ready"]);
      expect(await s.snapshot()).toEqual(before);
      vi.setSystemTime(TUESDAY + 1000);
      await s.t.mutation(internal.prospects.applyContactGaps, args);
      const saved = await s.snapshot();
      expect(saved.prospects).toEqual(before.prospects);
      expect(saved.calls).toEqual([]);
      for (const [i, c] of saved.contacts.entries()) {
        const prior = before.contacts[i];
        expect(c).toEqual({ ...prior, person: { name: person.name, title: person.title, source: "csv" },
          updatedAt: new Date().toISOString(), enrichment: { ...prior.enrichment,
            person: { status: "found", source: "csv", at: new Date().toISOString(),
              tries: [{ source: "csv", outcome: "hit", note: "Name and title from the existing call notes" }] },
          } });
        expect((await s.open(saved.prospects[i]._id)).prospect.contactName).toBe(person.name);
      }
      expect(await check()).toEqual(["verified", "verified"]);
      vi.setSystemTime(TUESDAY + 2000);
      await s.t.mutation(internal.prospects.applyContactGaps, args);
      expect(await s.snapshot()).toEqual(saved);
    });

    test("a missing, conflicting or role-only guide, or a caller's own contact blocks the entire fill", async () => {
      const s = await fixture([{ ...brief(1), notes: guide }, brief(2), hvac(3), { ...brief(4), notes: guide },
        { ...brief(5), notes: notes.replace("the service manager", "Sales Manager, President") }]);
      const [four] = (await s.list("call")).filter(p => p.company === "Air 4");
      await s.as.mutation(api.prospects.update, { organizationId: s.organizationId, id: four._id, contactName: "Saved Contact", email: "" });
      const before = await s.snapshot();
      for (const other of [guided(2), guided(3), guided(4), { ...guided(5), person: { ...guidePerson, name: "Sales Manager" } }]) {
        const args = { ...air, edits: [guided(1), other] };
        expect((await s.t.query(internal.prospects.checkContactGaps, args)).rows.map(r => r.status)).toEqual(["ready", "conflict"]);
        await expect(s.t.mutation(internal.prospects.applyContactGaps, args)).rejects.toThrow();
      }
      for (const patch of [{ person: { ...guidePerson, title: "Vice President" } }, { email }]) {
        const args = { ...air, edits: [{ ...guided(1), ...patch }] };
        await expect(s.t.mutation(internal.prospects.applyContactGaps, args)).rejects.toThrow();
      }
      expect(await s.snapshot()).toEqual(before);
    });

    const daily = (n: number) => {
      const contacts = Array.from({ length: n }, (_, i) => ({ ...guided(i + 1), person,
        email: { ...email, address: `office${i + 1}@air.example` } }));
      const csv = ["Company,Phone,Vertical,Email,Notes", ...contacts.map(c =>
        [c.business, c.phone, "Commercial HVAC", c.email.address, '"' + guide + '"'].join(","))].join("\n");
      return { company, importId: "daily-list", csv, contacts };
    };

    test("the morning import verifies all five saved people and inboxes and refuses to repair stale data on retry", async () => {
      const s = await fixture([]);
      const args = daily(5);
      const read = () => s.t.query(internal.prospects.verifyList, args);
      const save = () => s.t.mutation(internal.prospects.loadList, args);
      expect(await read()).toEqual({ rows: 5, here: 0 });
      expect(await save()).toEqual({ state: "created" });
      expect(await read()).toEqual({ rows: 5, here: 5 });
      const after = await s.snapshot();
      expect(after.contacts).toHaveLength(5);
      expect(after.calls).toHaveLength(0);
      for (const [i, c] of after.contacts.entries()) {
        expect(c.person).toEqual({ name: person.name, title: person.title, source: "csv" });
        expect(c.enrichment?.person.tries?.at(-1)?.note).toContain(person.source);
        expect(c.enrichment?.email.tries?.at(-1)?.note).toContain(email.source);
        expect(c.emails).toEqual([{ email: args.contacts[i].email.address, source: "csv" }]);
        expect(after.prospects[i]).toMatchObject({ notes: guide, email: args.contacts[i].email.address });
        expect(after.prospects[i].contactName).toBeUndefined();
      }
      vi.setSystemTime(TUESDAY + 1000);
      expect(await save()).toEqual({ state: "existing" });
      expect(await s.snapshot()).toEqual(after);
      await s.t.run(ctx => ctx.db.patch(after.contacts[0]._id, { person: undefined }));
      const changed = await s.snapshot();
      await expect(read()).rejects.toThrow();
      await expect(save()).rejects.toThrow();
      expect(await s.snapshot()).toEqual(changed);
    });

    test("morning saves reject incomplete lists, mismatches, duplicates and blocked addresses without partial imports", async () => {
      const s = await fixture([brief(3)]);
      const args = daily(2);
      const { csv, contacts } = args;
      const before = await s.snapshot();
      for (const bad of [
        daily(3), daily(6), { ...args, contacts: [] }, { ...args, contacts: [...contacts].reverse() },
        { ...args, csv: csv.replace("President", "Director") }, { ...args, csv: csv.replace("office1", "new") },
        { ...args, csv: csv.replace("Commercial HVAC", "Roofing") },
        { ...args, contacts: [guided(1), contacts[1]] }, { ...args, contacts: [{ ...contacts[0], person: guidePerson }, contacts[1]] },
      ]) await expect(s.t.mutation(internal.prospects.loadList, bad)).rejects.toThrow();
      await s.t.run(ctx => ctx.db.insert("emailOptOuts", {
        organizationId: s.organizationId, email: contacts[1].email.address, how: "unsubscribe", at: new Date().toISOString(),
      }));
      await expect(s.t.mutation(internal.prospects.loadList, args)).rejects.toThrow();
      expect(await s.snapshot()).toEqual(before);
    });

    test("a lookup in progress or an address saved only in Outreach blocks a stale fill", async () => {
      const s = await fixture([row(1), row(2)]);
      const [one, two] = (await s.list("call")).reverse();
      await s.t.run(async ctx => {
        const c = await ctx.db.get(one.contactId!);
        await ctx.db.patch(one.contactId!, { enrichment: { ...c!.enrichment!, person: { status: "running" } } });
        await ctx.db.patch(two.contactId!, { emails: [{ email: "existing@peak.example", source: "csv" }] });
      });
      const args = { ...roof, edits: [{ ...office(1), person }, { ...office(2), email }] };
      const before = await s.snapshot();
      expect((await s.t.query(internal.prospects.checkContactGaps, args)).rows.map(r => r.status)).toEqual(["conflict", "conflict"]);
      await expect(s.t.mutation(internal.prospects.applyContactGaps, args)).rejects.toThrow();
      expect(await s.snapshot()).toEqual(before);
    });

    test("a stale or mismatched row rejects the whole batch, even after a successful check", async () => {
      const s = await fixture([row(1), row(2)]);
      const args = { ...roof, edits: [{ ...office(1), person }, { ...office(2), email }] };
      expect((await s.t.query(internal.prospects.checkContactGaps, args)).rows.map(r => r.status)).toEqual(["ready", "ready"]);
      const [second] = await s.list("call");
      await s.as.mutation(api.prospects.update, { organizationId: s.organizationId, id: second._id, contactName: "Casey Example", email: "saved@peak.example" });
      const before = await s.snapshot();
      for (const stale of [args.edits[1], { ...office(2), person }, { ...office(3), email }]) {
        const batch = { ...roof, edits: [args.edits[0], stale] };
        expect((await s.t.query(internal.prospects.checkContactGaps, batch)).rows.map(r => r.status)).toEqual(["ready", "conflict"]);
        await expect(s.t.mutation(internal.prospects.applyContactGaps, batch)).rejects.toThrow();
        expect(await s.snapshot()).toEqual(before);
      }
      for (const invalid of [{ ...roof, edits: [{ ...office(1), business: "Different shop", person }] },
        { ...air, edits: [{ ...office(1), person }] }]) {
        await expect(s.t.mutation(internal.prospects.applyContactGaps, invalid)).rejects.toThrow();
      }
      expect(await s.snapshot()).toEqual(before);
    });

    test("blocked, disconnected and declined offices are skipped, and an email opt-out prevents the write", async () => {
      const s = await fixture([1, 2, 3, 4, 5, 6].map(n => row(n)));
      const [one, two, three, four, five] = (await s.list("call")).reverse();
      await s.log(one._id, "wrong_number");
      await s.log(two._id, "not_interested");
      await s.as.mutation(api.calls.addDoNotCall, { phone: three.phone });
      await s.t.run(async ctx => {
        await ctx.db.patch(four._id, { contactId: undefined });
        await ctx.db.patch(five.contactId!, { listIds: [] });
        await ctx.db.insert("emailOptOuts", { organizationId: s.organizationId, email: email.address, how: "unsubscribe", at: new Date().toISOString() });
      });
      expect(await s.t.query(internal.prospects.contactRoster, { ...roof, offset: 0 })).toEqual({
        rows: [{ ...office(6), missingName: true, missingEmail: true }], next: null, skipped: 5,
      });
      const args = { ...roof, edits: [...[1, 2, 3, 4, 5].map(n => ({ ...office(n), person })), { ...office(6), email }] };
      const before = await s.snapshot();
      expect((await s.t.query(internal.prospects.checkContactGaps, args)).rows.map(r => r.status)).toEqual(Array(6).fill("conflict"));
      await expect(s.t.mutation(internal.prospects.applyContactGaps, args)).rejects.toThrow();
      expect(await s.snapshot()).toEqual(before);
    });

    test("losing membership or archiving the list after review prevents a write", async () => {
      const s = await fixture([row(1), row(2)]);
      const args = { ...roof, edits: [1, 2].map(n => ({ ...office(n), person })) };
      const check = async () => (await s.t.query(internal.prospects.checkContactGaps, args)).rows.map(r => r.status);
      expect(await check()).toEqual(["ready", "ready"]);
      const listId = await s.t.run(async ctx => {
        const [member] = await ctx.db.query("outreachMembers").collect();
        await ctx.db.delete(member._id);
        return member.listId;
      });
      expect(await check()).toEqual(["conflict", "ready"]);
      await s.t.run(ctx => ctx.db.patch(listId, { archivedAt: new Date().toISOString() }));
      expect(await check()).toEqual(["conflict", "conflict"]);
      await expect(s.t.mutation(internal.prospects.applyContactGaps, args)).rejects.toThrow();
    });

    test("both operations require a valid, bounded batch, HTTPS evidence and the owner's enabled account", async () => {
      const s = await fixture();
      const first = { ...office(1), person };
      for (const edits of [[], [office(1)], [first, first], [{ ...first, phone: "(432) 555-0101" }],
        [{ ...first, person: { ...person, source: "http://peak.example" } }],
        [{ ...office(1), email: { ...email, source: "javascript:void(0)" } }],
        Array.from({ length: 11 }, (_, i) => ({ ...office(i), person }))]) {
        await expect(s.t.query(internal.prospects.checkContactGaps, { ...roof, edits })).rejects.toThrow();
        await expect(s.t.mutation(internal.prospects.applyContactGaps, { ...roof, edits })).rejects.toThrow();
      }
      for (const account of [{ ...roof, company: "Other" }, roof]) {
        if (account === roof) await s.t.run(ctx => ctx.db.patch(s.organizationId, { toolsUnlockedAt: undefined }));
        await expect(s.t.query(internal.prospects.contactRoster, { ...account, offset: 0 })).rejects.toThrow();
        await expect(s.t.query(internal.prospects.checkContactGaps, { ...account, edits: [first] })).rejects.toThrow();
        await expect(s.t.mutation(internal.prospects.applyContactGaps, { ...account, edits: [first] })).rejects.toThrow();
      }
    });
  });

  test("the latest owner outcome is independent of staff activity, contacts, notes and another account's calls", async () => {
    const s = await ready([hvac(1), hvac(2)]);
    const { organizationId } = s;
    const [two, one] = await s.list("call");
    const other = await signUp(s.t, "staff@example.com", { role: "staff" });
    await s.t.run(ctx => ctx.db.insert("memberships", { userId: other.userId, organizationId, role: "member", createdAt: new Date().toISOString() }));
    await s.as.mutation(api.prospects.update, { organizationId, id: one._id, contactName: "Private", email: "private@example.com" });
    await s.log(one._id, "no_answer");
    await s.log(one._id, "voicemail", { note: "Private voicemail note" });
    for (const p of [one, two]) await other.as.mutation(api.prospects.log, { organizationId, id: p._id, outcome: "interested" });
    await other.as.mutation(api.prospects.importRows, { organizationId: other.organizationId, importId: IMPORT, rows: [hvac(1)] });
    const [foreign] = await other.as.query(api.prospects.list, { organizationId: other.organizationId, tab: "call" });
    await s.as.mutation(api.prospects.log, { organizationId: other.organizationId, id: foreign._id, outcome: "callback", callbackAt: new Date(TUESDAY + 60000).toISOString() });
    expect(await activity(s, [one.phone, two.phone])).toEqual({
      date: "2026-11-03",
      rows: [
        { phone: one.phone, company: one.company, status: "interested", attempts: 2, outcome: "voicemail" },
        { phone: two.phone, company: two.company, status: "interested", attempts: 0 },
      ],
      callbacks: [],
    });
  });

  test.each([
    ["2026-03-08", "2026-03-08T06:00:00Z", "2026-03-09T02:00:00Z", "2026-03-09T05:00:00Z"],
    ["2026-11-01", "2026-11-01T05:00:00Z", "2026-11-02T03:00:00Z", "2026-11-02T06:00:00Z"],
  ])("Central day %s includes midnight and ends at the next midnight, even when the clocks change", async (date, start, close, end) => {
    vi.setSystemTime(Date.parse(start) - 1);
    const s = await ready([hvac(1), hvac(2)]);
    const [two, one] = await s.list("call");
    await s.log(one._id, "no_answer");
    vi.setSystemTime(Date.parse(start));
    const callbackAt = new Date(Date.parse(close) - 1).toISOString();
    await s.log(one._id, "callback", { callbackAt });
    await s.log(two._id, "callback", { callbackAt: close });
    vi.setSystemTime(Date.parse(start) + 8 * 3600000);
    expect(await activity(s, [one.phone])).toEqual({
      date, rows: [{ phone: one.phone, company: one.company, status: "callback", attempts: 1, outcome: "callback", callbackAt }],
      callbacks: [{ phone: one.phone, company: one.company, callbackAt }],
    });
    vi.setSystemTime(Date.parse(end) - 1);
    await s.log(one._id, "voicemail");
    expect((await activity(s, [one.phone])).rows[0]).toMatchObject({ attempts: 2, outcome: "voicemail", callbackAt });
    vi.setSystemTime(Date.parse(end));
    expect((await activity(s, [one.phone])).rows[0]).toEqual({ phone: one.phone, company: one.company, status: "callback", attempts: 0, callbackAt });
  });

  test("first five unblocked commercial HVAC callbacks, including overdue but excluding future days", async () => {
    const s = await ready([row(0), ...Array.from({ length: 9 }, (_, i) => hvac(i + 1))]);
    const people = (await s.list("call")).reverse();
    for (const [i, p] of people.entries()) {
      await s.log(p._id, "callback", { callbackAt: new Date(TUESDAY + (i === 9 ? DAY : (i + 1) * 60000)).toISOString() });
    }
    vi.setSystemTime(TUESDAY + 240000);
    const blocked = people[1];
    await s.as.mutation(api.calls.addDoNotCall, { phone: blocked.phone });
    for (let i = 0; i < 3; i++) await s.log(people[3]._id, "no_answer");
    const { rows, callbacks } = await activity(s, [blocked.phone, people[3].phone]);
    expect(rows.map(r => r.status)).toEqual(["blocked", "blocked"]);
    expect(callbacks).toEqual([2, 4, 5, 6, 7].map(i => ({
      phone: people[i].phone, company: people[i].company, callbackAt: new Date(TUESDAY + (i + 1) * 60000).toISOString(),
    })));
    for (const i of [2, 4, 5, 6, 7]) await s.log(people[i]._id, "interested");
    expect((await activity(s)).callbacks.map(c => c.phone)).toEqual([people[8].phone]);
  });

  test("a do-not-call entry blocks even a number missing from the account, without losing actual call outcomes", async () => {
    const s = await ready([hvac(1), hvac(2)]);
    const [two, one] = await s.list("call");
    await s.log(one._id, "wrong_number");
    await s.log(two._id, "do_not_call");
    await s.as.mutation(api.calls.addDoNotCall, { phone: "4325550103" });
    expect((await activity(s, [one.phone, two.phone, "4325550103"])).rows).toEqual([
      { phone: one.phone, company: one.company, status: "blocked", attempts: 1, outcome: "wrong_number" },
      { phone: two.phone, company: two.company, status: "blocked", attempts: 1, outcome: "do_not_call" },
      { phone: "4325550103", status: "blocked", attempts: 0 },
    ]);
  });

  test("only flags matching the office number block the call card, daily results and callbacks", async () => {
    const s = await ready();
    const [p] = await s.list("call");
    await s.log(p._id, "callback", { callbackAt: new Date(TUESDAY + 60000).toISOString() });
    const phone = { number: "+1 (432) 555-0101", type: "unknown" as const, source: "csv" };
    for (const flag of [{ dnc: true }, { litigator: true }, { unchecked: true }, { marked: "wrong person" }]) {
      await s.t.run(ctx => ctx.db.patch(p.contactId!, { phones: [phone, { ...phone, ...flag }] }));
      expect((await s.open(p._id)).blocked).toMatch(/Outreach flagged/);
      const brief = await activity(s, [p.phone]);
      expect(brief.rows[0]).toEqual({ phone: p.phone, company: p.company, status: "blocked", attempts: 1, outcome: "callback" });
      expect(brief.callbacks).toEqual([]);
    }
    await s.t.run(ctx => ctx.db.patch(p.contactId!, { phones: [{ ...phone, number: "4325550102", dnc: true }, phone] }));
    expect((await s.open(p._id)).blocked).toBeUndefined();
    const brief = await activity(s, [p.phone]);
    expect(brief.rows[0].status).toBe("callback");
    expect(brief.callbacks.map(c => c.phone)).toEqual([p.phone]);
  });
});

test("a tab opens with 100 companies and gives more when asked", async () => {
  const s = await start(Array.from({ length: 130 }, (_, i) => row(i, { phone: `432555${1000 + i}` })));
  expect(await s.list("call")).toHaveLength(100);
  expect(await s.list("call", { limit: 200 })).toHaveLength(130);
  expect(await s.list("call", { search: "Roofer", limit: 200 })).toHaveLength(130);
});

describe("the same companies in Outreach", () => {
  const contacts = (s: Awaited<ReturnType<typeof start>>) => s.t.run((ctx) => ctx.db.query("outreachContacts").collect());
  const lists = (s: Awaited<ReturnType<typeof start>>) => s.t.run((ctx) => ctx.db.query("outreachLists").collect());

  test("a list a trade, with the phone, email, site and place the file came with", async () => {
    const s = await start([
      row(1, { company: "Bondoc Roofing: San Antonio Roofing Company", email: "office@bondoc.example", website: "https://www.bondoc.example/?utm=1", address: "12 Main St, San Antonio, TX 78201", city: "San Antonio", rating: 4.9 }),
      row(2),
      row(3, { trade: "solar" }),
    ]);
    expect((await lists(s)).map((l) => [l.title, l.rowCount]).sort()).toEqual([["Roofing companies", 2], ["Solar companies", 1]]);
    const [c] = await contacts(s);
    expect(c).toMatchObject({ name: "Bondoc Roofing", company: "Bondoc Roofing", website: "bondoc.example", mailing: { address: "12 Main St", city: "San Antonio", state: "TX", zip: "78201" }, onLists: 1 });
    expect([c.phones?.[0].number, c.emails?.[0].email, c.enrichment?.email?.status]).toEqual(["4325550101", "office@bondoc.example", "found"]);
    expect((await contacts(s))[1].enrichment?.email?.status).toBe("locked");
  });

  test("companies loaded before are filed on the next load, once, with the better email", async () => {
    const s = await start([row(1, { email: "old@peak.example" })]);
    await s.as.mutation(api.organizations.update, { id: s.organizationId, data: { name: "Webb Leads" } });
    await s.t.run(async (ctx) => {
      for (const t of ["outreachContacts", "outreachMembers", "outreachLists"] as const) for (const d of await ctx.db.query(t).collect()) await ctx.db.delete(d._id);
      for (const p of await ctx.db.query("prospects").collect()) await ctx.db.patch(p._id, { contactId: undefined });
    });
    const load = { company: "Webb Leads", importId: "owner-0002", csv: "Company,Phone,Vertical,Email\nRoofer 1,4325550101,roofing,info@peak.example\n" };
    expect((await s.t.query(internal.prospects.verifyList, load)).here).toBe(0);
    for (let i = 0; i < 2; i++) await s.t.mutation(internal.prospects.loadList, load);
    expect(await s.t.query(internal.prospects.verifyList, load)).toEqual({ rows: 1, here: 1 });
    expect((await contacts(s)).map((c) => c.emails?.[0].email)).toEqual(["info@peak.example"]);
    expect((await s.list("call"))[0].email).toBe("info@peak.example");
    expect((await s.t.run((ctx) => ctx.db.get(s.organizationId)))?.toolsUnlockedAt).toBeTruthy();
  });

  test("what a lookup finds shows on the call, and an email learned on a call goes to Outreach", async () => {
    const s = await start([row(1)]);
    const [c] = await contacts(s);
    await s.t.run((ctx) => ctx.db.patch(c._id, { emails: [{ email: "found@peak.example", source: "exa", verified: true }], person: { name: "Ana Diaz", source: "tx-comptroller" } }));
    const [p] = await s.list("call");
    expect([p.email, p.contactName]).toEqual(["found@peak.example", "Ana Diaz"]);
    await s.as.mutation(api.prospects.update, { organizationId: s.organizationId, id: p._id, contactName: "Ana", email: "ana@peak.example" });
    expect((await contacts(s))[0].emails?.map((e) => e.email)).toEqual(["ana@peak.example", "found@peak.example"]);
  });

  test("the list opens in Outreach and its missing emails can be looked up there", async () => {
    const s = await start([row(1, { website: "https://peak.example", city: "Midland" }), row(2, { email: "info@mesa.example" })]);
    await s.t.run((ctx) => ctx.db.patch(s.organizationId, { toolsUnlockedAt: "2026-12-01T00:00:00.000Z" }));
    const [c] = await contacts(s);
    const [list] = await s.as.query(api.outreach.lists, { organizationId: s.organizationId });
    expect(list).toMatchObject({ title: "Roofing companies", rowCount: 2 });
    await s.as.mutation(api.outreach.enrich, { organizationId: s.organizationId, contactIds: [c._id], fields: ["person", "email"] });
    const asked = await s.t.query(internal.outreach.contactForTrace, { contactId: c._id });
    expect(asked).toMatchObject({ company: "Roofer 1", website: "peak.example", mailing: { city: "Midland", state: "TX" }, fields: ["person", "email"] });
  });

  test("someone who says no on a call isn't emailed after", async () => {
    const s = await start([row(1, { email: "info@peak.example" })]);
    const [p] = await s.list("call");
    await s.log(p._id, "not_interested");
    expect((await contacts(s))[0].status).toBe("not_interested");
    expect((await s.t.run((ctx) => ctx.db.query("emailOptOuts").collect())).map((o) => o.email)).toEqual(["info@peak.example"]);
  });

  test("undoing an import takes them off, except one already worked in Outreach", async () => {
    const s = await start([row(1), row(2)]);
    const [c] = await contacts(s);
    await s.t.run((ctx) => ctx.db.patch(c._id, { note: "Met at the expo" }));
    await s.as.mutation(api.prospects.undoImport, { organizationId: s.organizationId, importId: IMPORT });
    expect((await contacts(s)).map((x) => x._id)).toEqual([c._id]);
    expect((await lists(s))[0].rowCount).toBe(1);
  });
});

describe("calls", () => {
  test("nobody picks up: back the next day after the new ones, and left alone after three", async () => {
    const s = await start([row(1), row(2)]);
    const two = (await s.list("call"))[0];
    await s.log(two._id, "no_answer");
    expect(await s.names("call")).toEqual(["Roofer 1"]);
    for (const outcome of ["voicemail", "no_answer"] as const) {
      vi.setSystemTime(Date.now() + DAY);
      expect(await s.names("call")).toEqual(["Roofer 1", "Roofer 2"]);
      await s.log(two._id, outcome);
    }
    vi.setSystemTime(Date.now() + DAY);
    expect(await s.names("call")).toEqual(["Roofer 1"]);
    expect((await s.open(two._id)).blocked).toMatch(/3 times/);
    vi.setSystemTime(Date.now() + 31 * DAY);
    expect(await s.names("call")).toEqual(["Roofer 1", "Roofer 2"]);
    expect((await s.open(two._id)).blocked).toBeUndefined();
  });

  test("a callback needs a time ahead, comes soonest first, and stays through a missed call", async () => {
    const s = await start([row(1), row(2)]);
    const [two, one] = await s.list("call");
    await expect(s.log(one._id, "callback")).rejects.toThrow(/Pick a time/);
    await expect(s.log(one._id, "callback", { callbackAt: new Date(TUESDAY - DAY).toISOString() })).rejects.toThrow(/Pick a time/);
    await s.log(two._id, "callback", { callbackAt: new Date(TUESDAY + 2 * DAY).toISOString() });
    await s.log(one._id, "callback", { callbackAt: new Date(TUESDAY + DAY).toISOString(), note: "Ask for Lee" });
    await s.log(one._id, "no_answer");
    expect(await s.names("callback")).toEqual(["Roofer 1", "Roofer 2"]);
    expect((await s.list("callback"))[0].lastNote).toBe("Ask for Lee");
    expect(await s.counts()).toEqual({ "roofing/callback": 2 });
  });

  test("don't call again is for good, on every account and for the homeowner callers too", async () => {
    const s = await start([row(1)]);
    const [one] = await s.list("call");
    await s.log(one._id, "do_not_call");
    expect((await s.open(one._id)).blocked).toMatch(/asked not/);
    await expect(s.log(one._id, "interested")).rejects.toThrow(/asked not/);
    await expect(s.as.mutation(api.prospects.reopen, { organizationId: s.organizationId, id: one._id })).rejects.toThrow(/asked not/);
    expect(await s.as.query(api.calls.check, { phone: one.phone })).toMatchObject({ ok: false });
  });

  test("a wrong tap can be put back; who to ask for is kept; today adds up", async () => {
    const s = await start([row(1)]);
    const { organizationId } = s;
    const [one] = await s.list("call");
    await s.log(one._id, "not_interested");
    expect(await s.names("done")).toEqual(["Roofer 1"]);
    expect((await s.open(one._id)).blocked).toMatch(/declined/);
    await s.as.mutation(api.prospects.reopen, { organizationId, id: one._id });
    await s.as.mutation(api.prospects.update, { organizationId, id: one._id, contactName: " Lee ", email: "Lee@Roof.example" });
    expect((await s.list("call"))[0]).toMatchObject({ contactName: "Lee", email: "lee@roof.example" });
    await expect(s.as.mutation(api.prospects.update, { organizationId, id: one._id, contactName: "", email: "nope" })).rejects.toThrow(/email/);
    await s.log(one._id, "interested", { note: "Wants a demo" });
    const { today } = await s.as.query(api.prospects.overview, { organizationId });
    expect(today).toEqual({ calls: 2, answered: 2, interested: 1 });
    expect((await s.open(one._id)).calls.map((c) => c.outcome)).toEqual(["interested", "not_interested"]);
  });

  test("no dialing outside calling hours, and the script is the company's own", async () => {
    const s = await start([row(1)]);
    const { organizationId } = s;
    const [one] = await s.list("call");
    vi.setSystemTime(Date.parse("2026-11-04T04:30:00Z"));
    expect((await s.open(one._id)).blocked).toMatch(/9am to 9pm/);
    const script = async () => (await s.as.query(api.prospects.overview, { organizationId })).script;
    expect(await script()).toBe(DEFAULT_SCRIPT);
    await s.as.mutation(api.prospects.saveScript, { organizationId, script: "Hi {company}" });
    expect(await script()).toBe("Hi {company}");
    await s.as.mutation(api.prospects.saveScript, { organizationId, script: " " });
    expect(await script()).toBe(DEFAULT_SCRIPT);
  });
});
