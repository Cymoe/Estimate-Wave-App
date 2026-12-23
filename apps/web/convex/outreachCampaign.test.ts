import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { openBudget, reserveUsage } from "./outreachCosts";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture() {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("No network in spending tests"); }));
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ leadmagic: 19_800, test: 1 }));
  vi.stubEnv("TRACERFY_API_KEY", "mock");
  const t = setup();
  const { as, userId, organizationId } = await signUp(t, "admin@example.test");
  const now = new Date().toISOString();
  await t.run(ctx => ctx.db.patch(organizationId, { toolsUnlockedAt: now, walletBalanceCents: 5000 }));
  const list = (county = "Midland", minParcels = 5, companyOwned = true) => t.run(ctx => ctx.db.insert("outreachLists", {
    organizationId, title: "Fixture", definition: { county, who: "investor", companyOwned, minParcels },
    rowCount: 0, done: 0, createdBy: userId, truncated: false, createdAt: now,
  }));
  const listId = await list();
  const owner = (key: string, ...listIds: Id<"outreachLists">[]) => t.run(ctx => ctx.db.insert("outreachContacts", {
    organizationId, key, name: key, mailing: {}, properties: 5, totalValueCents: 0,
    why: "Test", kinds: ["investor"], listIds, status: "new", createdAt: now, updatedAt: now,
  }));
  const prior = (runKey: string, usedMicros: number, id: Id<"outreachLists"> | null = listId) =>
    t.run(ctx => ctx.db.insert("outreachBudgets", {
      organizationId, listId: id ?? undefined, requestedBy: userId, runKey, capCents: 1980,
      usedMicros, blocked: 0, walletCents: 1000, verifiedEmails: 0, callablePhones: 0, providers: [],
    }));
  const approve = (runKey: string, id = listId, capCents = 1980) =>
    t.run(ctx => openBudget(ctx, organizationId, userId, id, { runKey, capCents }));
  const totals = (id = listId) => as.query(api.outreachCosts.campaign, { organizationId, listId: id });
  const reserve = (budgetId: Id<"outreachBudgets">, units: number) => t.run(ctx =>
    reserveUsage(ctx, budgetId, organizationId, "test", units));
  const activate = () => t.run(async ctx => {
    const jobs = await ctx.db.query("outreachQueue").collect();
    for (const job of jobs) await ctx.db.patch(job._id, { state: "active" });
    return jobs;
  });
  return { t, as, organizationId, list, listId, owner, prior, approve, totals, reserve, activate };
}

test("all earlier protected approvals count once, including superseded runs and sub-cent reservations", async () => {
  const { t, as, organizationId, list, listId, prior, approve, totals, reserve } = await fixture();
  const second = await list();
  const other = await list("Ector");
  const individual = await list("Midland", 5, false);
  const landlords = await list("Midland", 3);
  for (const id of [other, individual, landlords, null]) await prior("outside-" + id, 3_000_000, id);
  expect(await totals(other)).toBeNull();
  expect(await totals()).toMatchObject({ usedMicros: 0, remainingMicros: 19_800_000 });
  await prior("initial", 400_000);
  await prior("screens", 60_000);
  await prior("traces", 3_000_000);
  await prior("other-source", 14_000_000);
  for (let i = 0; i < 17; i++) await prior("email-" + i, 19_800);
  await prior("superseding", 0);
  const expected = { capMicros: 19_800_000, usedMicros: 17_796_600, remainingMicros: 2_003_400 };
  expect(await totals(second)).toEqual(expected);
  expect(await as.query(api.outreachCosts.latest, { organizationId, listId })).toMatchObject({ usedMicros: 0, campaign: expected });
  const outsider = await signUp(t, "other@example.test");
  await expect(outsider.as.query(api.outreachCosts.campaign, { organizationId, listId })).rejects.toThrow(/access/);
  expect(await outsider.as.query(api.outreachCosts.campaign, { organizationId: outsider.organizationId, listId })).toBeNull();
  const budget = await approve("new", second);
  expect(await reserve(budget, 2_003_401)).toMatchObject({ ok: false });
  expect(await reserve(budget, 2_003_400)).toEqual({ ok: true, units: 2_003_400 });
  expect(await reserve(await approve("another"), 1)).toMatchObject({ ok: false });
  expect(await reserve(await approve("unrelated", other), 1)).toMatchObject({ ok: true });
  expect(await totals()).toMatchObject({ usedMicros: 19_800_000, remainingMicros: 0 });
  expect(fetch).not.toHaveBeenCalled();
});

test("concurrent approvals share a single balance and keep smaller per-run limits after list removal", async () => {
  const { t, list, listId, prior, approve, reserve, totals } = await fixture();
  const second = await list();
  const legacy = await prior("legacy", 19_700_000);
  const a = await approve("a", second, 4);
  const b = await approve("b");
  expect(await reserve(a, 40_001)).toMatchObject({ ok: false });
  const calls = await Promise.all(Array.from({ length: 15 }, (_, i) => reserve([a, b, legacy][i % 3], 10_000)));
  expect(calls.filter(c => c.ok)).toHaveLength(10);
  expect(await totals()).toMatchObject({ usedMicros: 19_800_000, remainingMicros: 0 });
  await t.run(ctx => ctx.db.delete(listId));
  expect(await reserve(await approve("new", second), 1)).toMatchObject({ ok: false });
  expect(await totals(second)).toMatchObject({ usedMicros: 19_800_000, remainingMicros: 0 });
});

test("mixed approvals bind eligible members from All contacts and other lists without metering unrelated owners", async () => {
  const { t, as, organizationId, list, listId, owner, prior, totals, activate } = await fixture();
  const other = await list("Ector");
  const unprotected = await owner("unrelated", other);
  const direct = await owner("direct", listId);
  const overlap = await owner("overlap", other, listId);
  await prior("legacy", 19_700_000);
  for (const [id, from] of [[unprotected, null], [direct, null], [overlap, other]] as const) {
    await as.mutation(api.outreach.enrich, { organizationId, listId: from, contactIds: [id],
      fields: ["email"], providerBudget: { runKey: from ? "other" : "all", capCents: 1980 } });
  }
  const jobs = await activate();
  const charge = (id: Id<"outreachContacts">) => {
    const job = jobs.find(j => j.contactId === id)!;
    return t.mutation(internal.outreachCosts.reserve, { queueId: job._id, budgetId: job.budgetId!, source: "tracerfy", units: 1 });
  };
  expect(await charge(unprotected)).toMatchObject({ ok: true });
  expect(await totals()).toMatchObject({ remainingMicros: 100_000 });
  await t.run(ctx => ctx.db.patch(direct, { listIds: [] }));
  expect(await charge(direct)).toMatchObject({ ok: true });
  expect(await charge(overlap)).toMatchObject({ ok: false });
  expect(await charge(unprotected)).toMatchObject({ ok: true });
  expect(await as.query(api.outreachCosts.latest, { organizationId })).toMatchObject({
    usedMicros: 300_000, campaign: { usedMicros: 19_800_000, remainingMicros: 0 },
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("DNC keeps mixed approvals in separate groups and takes only the affordable protected numbers", async () => {
  const { t, as, organizationId, listId, owner, prior, activate, totals } = await fixture();
  const protectedOwner = await owner("member", listId);
  const unrelated = await owner("nonmember");
  await prior("legacy", 19_770_000);
  await as.mutation(api.outreach.enrich, { organizationId, listId: null, contactIds: [protectedOwner, unrelated],
    fields: ["phone"], providerBudget: { runKey: "all", capCents: 1980 } });
  const jobs = await activate();
  const held = jobs[0].budgetId!;
  expect(await t.run(ctx => reserveUsage(ctx, held, organizationId, "leadmagic", 1, false, true, protectedOwner)))
    .toMatchObject({ ok: false });
  for (const job of jobs) {
    const numbers = job.contactId === protectedOwner ? ["4325550111", "4325550112"] : ["4325550113"];
    await t.mutation(internal.outreachDnc.stage, {
      queueId: job._id, screen: { source: "tracerfy", tries: [],
        phones: numbers.map(number => ({ number, type: "mobile", source: "tracerfy" })) },
    });
  }
  const batchId = await t.run(async ctx => (await ctx.db.query("outreachDncBatches").unique())!._id);
  expect(await t.mutation(internal.outreachDnc.claim, { batchId })).toEqual(["4325550111"]);
  expect(await t.run(async ctx => (await ctx.db.get(batchId))?.queueIds)).toHaveLength(1);
  expect(await totals()).toMatchObject({ remainingMicros: 10_000 });
  expect(fetch).not.toHaveBeenCalled();
});

test("staff retries from All contacts respect prior reservations and previews create no approval", async () => {
  const { t, organizationId, owner, listId, prior, activate, totals } = await fixture();
  const staff = await signUp(t, "operator@example.test", { role: "staff" });
  vi.stubEnv("HUNTER_API_KEY", "mock");
  const id = await owner("fixture", listId);
  const budgetId = await prior("used", 19_800_000);
  await t.run(ctx => ctx.db.patch(id, { enrichment: {
    person: { status: "locked" }, phone: { status: "failed", budgetId },
    email: { status: "none", budgetId, tries: [{ source: "hunter", outcome: "skipped", note: "Not connected" }] },
  } }));
  const routes = [api.outreach.retryFailed, api.outreach.retryNewSources];
  for (const route of routes)
    expect(await staff.as.mutation(route, { organizationId, dryRun: true })).toMatchObject({ asked: 1 });
  expect(await staff.as.query(api.outreachCosts.latest, { organizationId })).toBeNull();
  for (const [i, route] of routes.entries()) await staff.as.mutation(route, {
    organizationId, providerBudget: { runKey: "staff-" + i, capCents: 1980 },
  });
  const jobs = await activate();
  expect(jobs).toHaveLength(2);
  for (const job of jobs) {
    expect(await t.mutation(internal.outreachCosts.reserve, {
      budgetId: job.budgetId!, queueId: job._id, source: "tracerfy", units: 1,
    })).toMatchObject({ ok: false });
  }
  expect(await totals()).toMatchObject({ usedMicros: 19_800_000, remainingMicros: 0 });
  expect(fetch).not.toHaveBeenCalled();
});
