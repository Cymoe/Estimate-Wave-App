import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { randomToken, sha256 } from "./lib/oauth";
import { FREE_LOOKUPS } from "./lib/outreach";
import { setup, signUp } from "./test.setup";

const now = Date.parse("2026-11-03T16:00:00Z");
const trade = "commercial hvac";
const fields = ["person", "phone", "email", "research"] as const;
const office = (n: number) => ({
  company: "Example Mechanical " + n, phone: String(4325550100 + n),
  email: "office" + n + "@mechanical.example", emailKind: "company" as const,
  person: "Avery Example", title: "Service Director", city: "Mesa", state: "AZ",
  website: "https://office" + n + ".example", sources: ["https://office" + n + ".example/team"],
  research: "Maintains commercial HVAC equipment.", notes: "Ask how service agreements renew.",
});

const digestForTest = () => sha256("wli_" + randomToken());
const day = 24 * 60 * 60 * 1000;
const batchId = "test-batch-01";

beforeEach(() => {
  // Keep the real lookup scheduler paused and fail on any provider request.
  vi.useFakeTimers({ now });
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected outbound request"); }));
});
afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(requests).toBe(0);
});

async function fixture() {
  const t = setup();
  const owner = await signUp(t, "owner@organization.example", { role: "staff" });
  const { organizationId, as } = owner;
  await t.run(ctx => ctx.db.patch(organizationId, {
    toolsUnlockedAt: new Date().toISOString(), walletBalanceCents: 2500, outreachFreeUsed: FREE_LOOKUPS,
  }));
  const snapshot = () => t.run(async ctx => ({
    contacts: await ctx.db.query("outreachContacts").collect(),
    lists: await ctx.db.query("outreachLists").collect(),
    members: await ctx.db.query("outreachMembers").collect(),
    prospects: await ctx.db.query("prospects").collect(),
    counts: await ctx.db.query("prospectCounts").collect(),
    calls: await ctx.db.query("prospectCalls").collect(),
    leads: await ctx.db.query("leads").collect(),
    messages: await ctx.db.query("outreachEmails").collect(),
    jobs: await ctx.db.query("outreachQueue").collect(),
    budgets: await ctx.db.query("outreachBudgets").collect(),
    purchases: await ctx.db.query("outreachReceipts").collect(),
    charges: await ctx.db.query("walletTransactions").collect(),
    wallet: (await ctx.db.get(organizationId))?.walletBalanceCents,
  }));
  const audit = () => t.run(async ctx => ({
    agents: await ctx.db.query("researchAgents").collect(),
    receipts: await ctx.db.query("researchImportReceipts").collect(),
    activity: await ctx.db.query("activityLogs").collect(),
  }));
  const connections = () => as.query(api.agentImports.connections, { organizationId });
  const issue = async (scope = trade) => {
    const digest = await digestForTest();
    const id = await as.mutation(api.agentImports.create, { organizationId, trade: scope, label: "Research agent", digest });
    const authorized = () => t.query(internal.agentImports.authorized, { digest });
    const send = (rows: unknown[], batch = batchId) =>
      t.mutation(internal.agentImports.ingest, { digest, batchId: batch, rows });
    return { digest, id, authorized, send };
  };
  return { t, owner, as, organizationId, snapshot, audit, connections, issue };
}

test("only staff owners and platform admins may issue agent credentials, and the digest is never listed", async () => {
  const s = await fixture();
  const { organizationId } = s;
  const ordinary = await signUp(s.t, "ordinary@example.com");
  const staff = await signUp(s.t, "staff@example.com", { role: "staff" });
  const admin = await signUp(s.t, "admin@example.com", { role: "super_admin" });
  const args = { organizationId, trade, label: "Sample", digest: await digestForTest() };
  await expect(s.t.mutation(api.agentImports.create, args)).rejects.toThrow();
  const assistant = s.t.withIdentity({ subject: s.owner.userId + "|agent", issuer: "fieldquote-assistant" });
  await expect(assistant.mutation(api.agentImports.create, args)).rejects.toThrow();
  await expect(ordinary.as.mutation(api.agentImports.create, { ...args, organizationId: ordinary.organizationId })).rejects.toThrow();
  await expect(staff.as.mutation(api.agentImports.create, args)).rejects.toThrow();
  await s.t.run(ctx => ctx.db.insert("memberships", {
    userId: staff.userId, organizationId, role: "admin", createdAt: new Date().toISOString(),
  }));
  await expect(staff.as.mutation(api.agentImports.create, args)).rejects.toThrow();
  expect((await s.audit()).agents).toEqual([]);
  const key = await s.issue();
  expect(await key.authorized()).toBe(true);
  const view = await s.connections();
  expect(view.agents).toMatchObject([{ id: key.id, label: "Research agent", trade, usedToday: 0 }]);
  expect(JSON.stringify(view)).not.toContain(key.digest);
  await expect(staff.as.query(api.agentImports.connections, { organizationId })).rejects.toThrow();
  await expect(staff.as.mutation(api.agentImports.revoke, { organizationId, id: key.id })).rejects.toThrow();
  await admin.as.mutation(api.agentImports.create, args);
  expect((await s.connections()).agents).toHaveLength(2);
});

test("the credential determines organization and trade, even for identical offices and batch IDs", async () => {
  const s = await fixture();
  const other = await signUp(s.t, "other@example.com", { role: "staff" });
  await s.t.run(ctx => ctx.db.patch(other.organizationId, { toolsUnlockedAt: new Date().toISOString() }));
  const key = await s.issue();
  await expect(other.as.mutation(api.agentImports.revoke, {
    organizationId: other.organizationId, id: key.id,
  })).rejects.toThrow();
  const digest = await digestForTest();
  await other.as.mutation(api.agentImports.create, {
    organizationId: other.organizationId, digest, trade: "roofing", label: "Other account",
  });
  const rows = [office(1)];
  expect(await key.send(rows)).toMatchObject({ ok: true, added: 1 });
  expect(await s.t.mutation(internal.agentImports.ingest, { digest, batchId, rows })).toMatchObject({
    ok: true, added: 1, replayed: false,
  });
  const saved = await s.snapshot();
  expect(saved.contacts).toHaveLength(2);
  expect(saved.prospects.map(p => [p.organizationId, p.trade])).toEqual([
    [s.organizationId, trade], [other.organizationId, "roofing"],
  ]);
  expect(saved.lists.map(l => [l.organizationId, l.prospectTrade])).toEqual([
    [s.organizationId, trade], [other.organizationId, "roofing"],
  ]);
});

test.each(["revoked", "expired", "lost staff role", "lost ownership", "inactive organization"])("%s credentials cannot write or replay a receipt", async state => {
  const s = await fixture();
  const key = await s.issue();
  expect(await key.send([office(1)])).toMatchObject({ ok: true });
  const { organizationId } = s;
  if (state === "revoked") await s.as.mutation(api.agentImports.revoke, { organizationId, id: key.id });
  if (state === "expired") {
    vi.setSystemTime(now + 90 * day - 1);
    expect(await key.authorized()).toBe(true);
    vi.setSystemTime(now + 90 * day + 1);
  }
  if (state === "lost staff role") await s.t.run(ctx => ctx.db.patch(s.owner.userId, { role: undefined }));
  if (state === "inactive organization") await s.t.run(ctx => ctx.db.patch(organizationId, { isActive: false }));
  if (state === "lost ownership") await s.t.run(async ctx => {
    const membership = await ctx.db.query("memberships").withIndex("by_organization_and_user",
      q => q.eq("organizationId", organizationId).eq("userId", s.owner.userId)).unique();
    await ctx.db.patch(membership!._id, { role: "member" });
  });
  const before = await s.snapshot();
  const audit = await s.audit();
  expect(await key.authorized()).toBe(false);
  for (const reply of [await key.send([office(1)]), await key.send([office(2)], "new-batch")]) {
    expect(reply).toMatchObject({ ok: false, error: "unauthorized" });
  }
  expect(await s.snapshot()).toEqual(before);
  expect(await s.audit()).toEqual(audit);
});

test("invalid rows, unsupported fields and oversized batches reject all rows before any write", async () => {
  const s = await fixture();
  const key = await s.issue();
  const before = await s.snapshot();
  for (const bad of [
    { ...office(2), organizationId: s.organizationId }, { ...office(2), trade: "roofing" },
    { ...office(2), sources: [] }, { ...office(2), sources: ["http://sample.example/about"] },
    { ...office(2), person: "service manager" }, { ...office(2), emailKind: undefined },
    { ...office(2), phone: "missing" }, { company: "Missing Channels", sources: office(2).sources },
  ]) {
    expect(await key.send([office(1), bad])).toMatchObject({ ok: false, error: "invalid" });
  }
  expect(await key.send([], batchId)).toMatchObject({ ok: false, error: "invalid" });
  expect(await key.send([office(1)], "short")).toMatchObject({ ok: false, error: "invalid" });
  expect(await key.send(Array.from({ length: 26 }, (_, i) => office(i)))).toMatchObject({ ok: false, error: "invalid" });
  expect(await s.snapshot()).toEqual(before);
  expect((await s.connections()).agents[0].usedToday).toBe(0);
});

test("a saved receipt replays once without additional writes or usage, and rejects a different body", async () => {
  const s = await fixture();
  const key = await s.issue();
  const row = office(1);
  const first = await key.send([row]);
  expect(first).toMatchObject({ ok: true, replayed: false, added: 1, filled: 0, verified: 1, skipped: 0, skippedRows: [] });
  const saved = await s.snapshot();
  expect(saved).toMatchObject({ calls: [], leads: [], messages: [], jobs: [], budgets: [], purchases: [], charges: [], wallet: 2500 });
  expect(saved.contacts).toHaveLength(1);
  const [contact] = saved.contacts;
  expect(contact).toMatchObject({
    organizationId: s.organizationId, person: { name: row.person, title: row.title },
    emails: [{ email: row.email }], phones: [{ number: row.phone, line: "work" }],
    research: { answer: row.research, sources: [{ url: row.sources[0] }] },
  });
  expect(contact.emails?.[0].verified).toBeUndefined();
  const opened = await s.as.query(api.prospects.open, {
    organizationId: s.organizationId, id: saved.prospects[0]._id,
  });
  expect(opened.prospect).toMatchObject({ contactId: contact._id, contactName: row.person, email: row.email, notes: row.notes });
  const usage = await s.connections();
  const audit = await s.audit();
  expect(audit.receipts).toHaveLength(1);
  for (const value of [batchId, row.company, row.phone, row.email, row.person, row.notes, key.digest]) {
    expect(JSON.stringify([first, audit.activity, audit.receipts])).not.toContain(value);
  }
  expect(usage.agents[0]).toMatchObject({ usedToday: 1, last: { added: 1, filled: 0, skipped: 0 } });
  vi.setSystemTime(now + 5000);
  expect(await key.send([row])).toEqual({ ...first, replayed: true });
  expect(await key.send([{ ...row, title: "Owner" }])).toMatchObject({ ok: false, error: "batch_conflict" });
  expect(await s.snapshot()).toEqual(saved);
  expect(await s.audit()).toEqual(audit);
  expect(await s.connections()).toEqual(usage);
});

test.each(["roofing", "other"])("a key scoped to %s cannot fill a commercial HVAC office", async scope => {
  const s = await fixture();
  const key = await s.issue(scope);
  const row = office(1);
  await s.as.mutation(api.prospects.importRows, {
    organizationId: s.organizationId, importId: "existing-hvac", rows: [{ company: row.company, phone: row.phone, trade }],
  });
  const before = await s.snapshot();
  expect(await key.send([{ company: row.company, phone: row.phone, sources: row.sources, person: row.person }]))
    .toMatchObject({ ok: true, added: 0, filled: 0, skipped: 1, skippedRows: [1] });
  expect(await s.snapshot()).toEqual(before);
});

test("fills only missing details, retaining unrelated contacts, existing phone, inbox, guide, callback and call history", async () => {
  const s = await fixture();
  const key = await s.issue();
  const { organizationId } = s;
  const { company, phone, email, sources, person, title, research } = office(1);
  await s.as.mutation(api.prospects.importRows, {
    organizationId, importId: "previous-list", rows: [
      { company, trade, phone, email, notes: "Keep the existing guide" },
      { company: "Unrelated Example", trade, phone: "4325550180" },
    ],
  });
  const { prospects: [p] } = await s.snapshot();
  await s.as.mutation(api.prospects.log, {
    id: p._id, organizationId, outcome: "callback", callbackAt: new Date(now + day).toISOString(), note: "Keep this private.",
  });
  const { contacts: [original, control], ...before } = await s.snapshot();
  vi.setSystemTime(now + 1000);
  const rows = [{ company, phone, sources, person, title, research }];
  const first = await key.send(rows);
  expect(first).toMatchObject({ ok: true, added: 0, filled: 1, skipped: 0, verified: 1 });
  const saved = await s.snapshot();
  const { contacts: [updated, untouched], ...after } = saved;
  // The marker prevents the previous CSV's undo from removing an enriched office.
  expect(after).toEqual({ ...before, prospects: [
    { ...before.prospects[0], smartFilled: true, updatedAt: new Date().toISOString() },
    before.prospects[1],
  ] });
  expect(untouched).toEqual(control);
  expect(updated).toMatchObject({
    _id: original._id, person: { name: person, title }, research: { answer: research },
    phones: original.phones, emails: original.emails, listIds: original.listIds,
    enrichment: { phone: original.enrichment!.phone, email: original.enrichment!.email },
  });
  expect(await key.send(rows)).toEqual({ ...first, replayed: true });
  expect(await key.send(rows, "batch-again")).toMatchObject({ ok: true, filled: 0, skipped: 1, skippedRows: [1] });
  expect(await s.snapshot()).toEqual(saved);
});

test("a mixed batch skips conflicting and duplicate offices, do-not-call numbers and opted-out inboxes", async () => {
  const s = await fixture();
  const key = await s.issue();
  await key.send([office(1), office(6)], "seed-agent");
  const seeded = await s.snapshot();
  await s.as.mutation(api.calls.addDoNotCall, { phone: office(2).phone });
  await s.t.run(ctx => ctx.db.insert("emailOptOuts", {
    organizationId: s.organizationId, email: office(3).email, how: "unsubscribe", at: new Date(now).toISOString(),
  }));
  const rows = [
    { ...office(1), person: "Another Example" }, office(2), office(3), office(4),
    office(5), { ...office(5), phone: "4325550150" }, office(6),
  ];
  const receipt = await key.send(rows);
  expect(receipt).toMatchObject({
    ok: true, added: 1, filled: 0, skipped: 6, verified: 1, skippedRows: [1, 2, 3, 5, 6, 7],
  });
  const saved = await s.snapshot();
  expect(saved.contacts).toHaveLength(3);
  expect(saved.contacts.slice(0, 2)).toEqual(seeded.contacts);
  expect(saved.prospects.slice(0, 2)).toEqual(seeded.prospects);
  expect(saved.prospects[2].phone).toBe(office(4).phone);
  expect(await key.send(rows)).toEqual({ ...receipt, replayed: true });
  expect(await s.snapshot()).toEqual(saved);
});

test("daily limits count submitted rows, allow receipt retries and reset at Central midnight", async () => {
  const s = await fixture();
  const key = await s.issue();
  const rows = Array.from({ length: 25 }, (_, i) => office(i + 1));
  const receipt = await key.send(rows);
  expect(receipt).toMatchObject({ ok: true, added: 25, verified: 25 });
  for (const batch of ["second-run", "third-run", "fourth-run"]) {
    expect(await key.send(rows, batch)).toMatchObject({ ok: true, skipped: 25 });
  }
  expect((await s.connections()).agents[0].usedToday).toBe(100);
  const before = await s.snapshot();
  vi.setSystemTime(Date.parse("2026-11-04T05:59:59Z"));
  expect(await key.send([office(1)], "over-limit")).toMatchObject({ ok: false, error: "limit" });
  expect(await key.send(rows)).toEqual({ ...receipt, replayed: true });
  expect(await s.snapshot()).toEqual(before);
  vi.setSystemTime(Date.parse("2026-11-04T06:00:00Z"));
  expect((await s.connections()).agents[0].usedToday).toBe(0);
  expect(await key.send([office(1)], "over-limit")).toMatchObject({ ok: true, skipped: 1 });
  expect((await s.connections()).agents[0].usedToday).toBe(1);
}, 15_000);

test("bulk waterfall skips complete businesses and queues only each missing field, with no provider calls", async () => {
  const s = await fixture();
  const key = await s.issue();
  const rows = fields.map((field, i) => {
    const row: Partial<ReturnType<typeof office>> = office(i + 1);
    delete row[field];
    if (field === "person") delete row.title;
    if (field === "email") delete row.emailKind;
    return row;
  });
  expect(await key.send([...rows, office(5)])).toMatchObject({ ok: true, added: 5, verified: 5 });
  const saved = await s.snapshot();
  expect(saved).toMatchObject({ jobs: [], budgets: [], calls: [], messages: [], purchases: [], charges: [] });
  expect(saved.prospects).toHaveLength(4);
  const { organizationId } = s;
  const listId = saved.lists[0]._id;
  const complete = saved.contacts.find(c => c.company === office(5).company)!;
  const start = (contactIds: Array<typeof complete._id>) => s.as.mutation(api.outreach.enrich, {
    organizationId, contactIds, fields: [...fields], listId, bulk: true,
  });
  expect(await start([complete._id])).toMatchObject({ queued: 0, costCents: 0 });
  expect(await s.snapshot()).toEqual(saved);
  expect(await start(saved.contacts.map(c => c._id))).toMatchObject({ queued: 4 });
  const queued = await s.snapshot();
  expect(queued.jobs).toHaveLength(4);
  for (const [i, missing] of fields.entries()) {
    const original = saved.contacts.find(c => c.company === office(i + 1).company)!;
    const contactId = original._id;
    const current = queued.contacts.find(c => c._id === contactId)!;
    expect(queued.jobs.find(job => job.contactId === contactId)?.fields).toEqual([missing]);
    expect(await s.t.query(internal.outreach.contactForTrace, { contactId })).toMatchObject({ fields: [missing] });
    for (const field of fields) {
      if (field !== missing) expect(current.enrichment![field]).toEqual(original.enrichment![field]);
    }
    for (const key of ["person", "phones", "emails", "research"] as const) expect(current[key]).toEqual(original[key]);
  }
  expect(queued.contacts.find(c => c._id === complete._id)).toEqual(complete);
  expect(queued).toMatchObject({ calls: [], messages: [], purchases: [], charges: [], wallet: 2500 });
  expect(queued.prospects).toEqual(saved.prospects);
});
