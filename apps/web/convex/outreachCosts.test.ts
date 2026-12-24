import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { CREDIT_WAIT } from "./lib/skipTrace";
import { FREE_LOOKUPS, UNLOCK_CENTS } from "./lib/outreach";
import { openBudget, reserveUsage } from "./outreachCosts";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function fixture() {
  vi.useFakeTimers({ now: Date.parse("2026-12-21T18:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected request"); }));
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", "{}");
  const t = setup();
  const { as, userId, organizationId } = await signUp(t, "test@fixture.example");
  const now = new Date().toISOString();
  const listId = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: now, walletBalanceCents: 5000, outreachFreeUsed: FREE_LOOKUPS });
    return ctx.db.insert("outreachLists", {
      organizationId, title: "Test", definition: { county: "Midland", who: "land" }, createdAt: now,
      rowCount: 0, done: 0, createdBy: userId, truncated: false,
    });
  });
  const contact = (key: string) => t.run(ctx => ctx.db.insert("outreachContacts", {
    organizationId, key, name: "Fixture Owner", mailing: {}, properties: 1, totalValueCents: 0,
    why: "Fixture", kinds: ["land"], listIds: [listId], status: "new", createdAt: now, updatedAt: now,
  }));
  const approve = (runKey = "fixture", capCents = 2000) =>
    t.run(ctx => openBudget(ctx, organizationId, userId, listId, { runKey, capCents }));
  const report = () => as.query(api.outreachCosts.latest, { organizationId, listId });
  const queue = () => t.run(ctx => ctx.db.query("outreachQueue").collect());
  return { t, as, userId, organizationId, listId, approve, report, queue, contact };
}

test("one $20 limit for simultaneous pages and workers, down to the last microdollar", async () => {
  const { t, as, organizationId, listId, contact, report, queue } = await fixture();
  const ids = await Promise.all(["A", "B", "C", "D"].map(contact));
  const providerBudget = { runKey: "shared-pages", capCents: 2000 };
  const page = (i: number) => as.mutation(api.outreach.enrich, {
    organizationId, listId, contactIds: [ids[i]], fields: [i % 2 ? "phone" : "email"], providerBudget,
  });
  await Promise.all(ids.map((_, i) => page(i)));
  const jobs = await queue();
  expect(jobs).toHaveLength(4);
  expect(new Set(jobs.map(r => r.budgetId)).size).toBe(1);
  expect(await report()).toMatchObject({ active: true, usedMicros: 0, capCents: 2000 });
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ batchdata: 1_999_999, zerobounce: 1 }));
  await t.run(async ctx => {
    for (const job of jobs) await ctx.db.patch(job._id, { state: "active" });
  });
  const spend = (i: number, source: string, units = 1) => t.mutation(internal.outreachCosts.reserve, {
    queueId: jobs[i % jobs.length]._id, budgetId: jobs[0].budgetId!, source, units,
  });
  const results = await Promise.all(Array.from({ length: 16 }, (_, i) => spend(i, "batchdata")));
  expect(results.filter(r => r.ok)).toHaveLength(10);
  expect(await spend(1, "zerobounce", 11)).toMatchObject({ ok: false });
  expect(await spend(2, "zerobounce", 10)).toMatchObject({ ok: true });
  expect(await spend(3, "zerobounce")).toMatchObject({ ok: false });
  expect(await page(0)).toMatchObject({ queued: 0 });
  expect(await report()).toMatchObject({
    usedMicros: 20_000_000, walletCents: 0, blocked: 8,
    providers: [
      { source: "batchdata", units: 10, usedMicros: 19_999_990, blocked: 6 },
      { source: "zerobounce", units: 10, usedMicros: 10, blocked: 2 },
    ],
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("an approval has no provider cap by default and isolates results by organization, list and approval", async () => {
  const { t, as, organizationId, userId, listId, approve, report, contact, queue } = await fixture();
  const outsider = await signUp(t, "other@fixture.example");
  const id = await contact("A");
  expect(await report()).toBeNull();
  await as.mutation(api.outreach.enrich, { organizationId, contactIds: [id], listId, fields: ["email"] });
  const [{ budgetId }] = await queue();
  const result = await report();
  expect(result).toMatchObject({ active: true });
  expect(result!.capCents).toBeUndefined();
  expect(await as.query(api.outreachCosts.latest, { organizationId })).toBeNull();
  await expect(outsider.as.query(api.outreachCosts.latest, { organizationId, listId })).rejects.toThrow(/access/);
  expect(await t.run(ctx => reserveUsage(ctx, budgetId!, outsider.organizationId, "tracerfy", 1))).toMatchObject({ ok: false });
  const runKey = result!.runKey;
  await expect(approve(runKey, 2001)).rejects.toThrow(/different approval/);
  await expect(t.run(ctx => openBudget(ctx, organizationId, userId, undefined, { runKey }))).rejects.toThrow(/different approval/);
  await expect(t.run(ctx => openBudget(ctx, organizationId, outsider.userId, listId, { runKey }))).rejects.toThrow(/different approval/);
  expect(await t.run(ctx => openBudget(ctx, organizationId, userId, listId, { runKey }))).toBe(budgetId);
  expect(await report()).toEqual(result);
});

test("invalid budgets and bad prices cannot turn into uncapped work", async () => {
  const { t, approve, organizationId, report } = await fixture();
  for (const amount of [-1, 0.1, 1_000_001, Number.MAX_SAFE_INTEGER])
    await expect(approve("bad", amount)).rejects.toThrow(/spending cap/);
  for (const key of ["", " ".repeat(4), "x".repeat(129)]) await expect(approve(key)).rejects.toThrow(/lookup key/);
  const budget = await approve();
  const spend = (source: string, units = 1) => t.run(ctx => reserveUsage(ctx, budget, organizationId, source, units));
  for (const units of [-10, 0, 1.5, Number.MAX_SAFE_INTEGER]) expect(await spend("tracerfy", units)).toMatchObject({ ok: false });
  for (const rate of [null, 0, -1, 0.2, "100", {}, true]) {
    vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ tracerfy: rate }));
    expect(await spend("tracerfy")).toMatchObject({ ok: false });
  }
  for (const raw of ["oops", "[]", "null", "false"]) {
    vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", raw);
    expect(await spend("opensosdata")).toMatchObject({ ok: false });
  }
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"claude":1}');
  expect(await spend("claude")).toMatchObject({ ok: false });
  expect(await spend("unpriced")).toMatchObject({ ok: false });
  expect(await report()).toMatchObject({ usedMicros: 0 });
  expect(await spend("tracerfy")).toMatchObject({ ok: true });
  expect(await spend("opensosdata")).toMatchObject({ ok: true });
  expect(await report()).toMatchObject({ usedMicros: 200_000 });
});

test("count only distinct new verified and callable results, with wallet charges posted separately", async () => {
  const { t, as, organizationId, listId, report, contact, queue } = await fixture();
  const ids = await Promise.all(["A", "B", "C"].map(contact));
  const email = (email: string, verified = true) => ({ email, verified, source: "permits" });
  const line = (number: string, dnc?: boolean, litigator?: boolean) => ({ number, dnc, litigator, type: "mobile" as const, source: "permits" });
  await t.run(ctx => ctx.db.patch(ids[0], { emails: [email("old@example.com")], phones: [line("4325550101", false)] }));
  await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: ids,
    fields: ["phone", "email"], providerBudget: { runKey: "yield", capCents: 0 } });
  for (const job of await queue()) {
    const contactId = job.contactId;
    const source = contactId === ids[2] ? "shared" : "permits";
    const first = contactId === ids[0];
    const args = { contactId, source, queueId: job._id };
    const results = source === "shared" ? [email("shared@example.com")] : [
      email(first ? "NEW@example.com" : "new@example.com"), email("pending@example.com", false), ...(first ? [email("old@example.com")] : []),
    ];
    for (let retry = 0; retry < 2; retry++) await t.mutation(internal.outreach.recordEnrichment,
      { ...args, field: "email", emails: results });
    await t.mutation(internal.outreach.recordEnrichment, { ...args, field: "phone", phones: source === "shared" ? [line("4325550111", false)] : [
      line(first ? "+1 (432) 555-0102" : "4325550102", false), line("4325550103", true), line("4325550104", false, true),
      line("4325550105"), ...(first ? [line("4325550101", false)] : []),
    ] });
    await t.mutation(internal.outreach.lookupDone, { queueId: job._id });
  }
  const result = await report();
  expect(result).toMatchObject({ active: false, verifiedEmails: 1, callablePhones: 1, walletCents: 2 * UNLOCK_CENTS, usedMicros: 0 });
  const fingerprints = await t.run(ctx => ctx.db.query("outreachBudgetResults").collect());
  expect(fingerprints).toHaveLength(2);
  expect(JSON.stringify([fingerprints, result])).not.toMatch(/example\.com|432555/);
});

test("credit recovery cannot reopen a field; fresh approvals have separate caps including $0", async () => {
  const { t, as, organizationId, listId, contact, queue } = await fixture();
  const id = await contact("retry");
  const expected = new Map();
  for (const field of ["email", "phone"] as const) {
    await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [id], fields: [field],
      providerBudget: { runKey: field, capCents: field === "email" ? 0 : 10 } });
    const [job] = await queue();
    expected.set(field, job.budgetId);
    await t.mutation(internal.outreach.recordEnrichment, { contactId: id, field, queueId: job._id, error: "credit",
      tries: [{ source: "tracerfy", outcome: "skipped", note: CREDIT_WAIT }] });
    await t.mutation(internal.outreach.lookupDone, { queueId: job._id });
  }
  expect(await t.mutation(internal.outreach.resumeCreditWaits, { source: "tracerfy" })).toEqual({ resumed: 0 });
  expect(await queue()).toEqual([]);
  const cells = await t.run(async ctx => (await ctx.db.get(id))!.enrichment!);
  for (const field of ["email", "phone"] as const) {
    expect(cells[field]).toMatchObject({ status: "failed", budgetId: expected.get(field) });
    const prior = expected.get(field);
    await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [id], fields: [field],
      providerBudget: { runKey: "retry-" + field, capCents: field === "email" ? 0 : 10 } });
    const job = (await queue()).find(j => j.fields.includes(field))!;
    expect(job.budgetId).not.toBe(prior);
    expected.set(field, job.budgetId);
  }
  const jobs = await queue();
  expect(jobs).toHaveLength(2);
  for (const row of jobs) {
    expect(row.budgetId).toBe(expected.get(row.fields[0]));
    expect(row.listId).toBe(listId);
    const charge = () => t.mutation(internal.outreachCosts.reserve, {
      queueId: row._id, budgetId: row.budgetId!, source: "tracerfy", units: 1,
    });
    expect((await charge()).ok).toBe(false);
    await t.run(ctx => ctx.db.patch(row._id, { state: "active" }));
    expect((await charge()).ok).toBe(row.fields[0] === "phone");
    expect((await charge()).ok).toBe(false);
    await t.mutation(internal.outreach.lookupDone, { queueId: row._id });
    expect((await charge()).ok).toBe(false);
  }
  expect(fetch).not.toHaveBeenCalled();
});

test("background discovery cannot reopen a budget, staff previews are read-only, and approvals get a fresh limit", async () => {
  vi.stubEnv("HUNTER_API_KEY", "fixture");
  const { t, organizationId, contact, queue, approve } = await fixture();
  const staff = await signUp(t, "operator@fixture.example", { role: "staff" });
  const id = await contact("retry");
  const prior = await approve("prior", 0);
  await t.run(ctx => ctx.db.patch(id, { enrichment: {
    person: { status: "locked" }, phone: { status: "failed", budgetId: prior },
    email: { status: "none", budgetId: prior, tries: [{ source: "hunter", outcome: "skipped", note: "Not connected" }] },
  } }));
  expect(await t.mutation(internal.outreach.tryNewSources, {})).toMatchObject({ asked: 0 });
  const args = { organizationId };
  for (const route of [api.outreach.retryFailed, api.outreach.retryNewSources]) {
    expect(await staff.as.mutation(route, { ...args, dryRun: true })).toMatchObject({ asked: 1 });
    expect(await staff.as.query(api.outreachCosts.latest, args)).toBeNull();
  }
  expect(await queue()).toEqual([]);
  for (const route of [api.outreach.retryFailed, api.outreach.retryNewSources])
    await staff.as.mutation(route, { ...args, providerBudget: { runKey: "staff", capCents: 5 } });
  const jobs = await queue();
  expect(jobs).toHaveLength(2);
  expect(jobs[0].budgetId).not.toBe(prior);
  expect(jobs[0].budgetId).toBe(jobs[1].budgetId);
  expect(await staff.as.query(api.outreachCosts.latest, args)).toMatchObject({ capCents: 5, walletCents: 0 });
  expect(fetch).not.toHaveBeenCalled();
});
