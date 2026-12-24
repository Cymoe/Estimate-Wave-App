import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { reserveUsage } from "./outreachCosts";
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
  const listId = await t.run(ctx => ctx.db.insert("outreachLists", {
    organizationId, title: "Fixture", definition: { county: "Midland", who: "investor", companyOwned: true, minParcels: 5 },
    rowCount: 0, done: 0, createdBy: userId, truncated: false, createdAt: now,
  }));
  const owner = (key: string, ...listIds: Id<"outreachLists">[]) => t.run(ctx => ctx.db.insert("outreachContacts", {
    organizationId, key, name: key, mailing: {}, properties: 5, totalValueCents: 0,
    why: "Test", kinds: ["investor"], listIds, status: "new", createdAt: now, updatedAt: now,
  }));
  const prior = (runKey: string, usedMicros: number) => t.run(ctx => ctx.db.insert("outreachBudgets", {
    organizationId, listId, requestedBy: userId, runKey, capCents: 1980, midlandThroughMicros: usedMicros,
    usedMicros, blocked: 0, walletCents: 1000, verifiedEmails: 0, callablePhones: 0, providers: [],
  }));
  const activate = () => t.run(async ctx => {
    const jobs = await ctx.db.query("outreachQueue").collect();
    for (const job of jobs) await ctx.db.patch(job._id, { state: "active" });
    return jobs;
  });
  return { t, as, organizationId, listId, owner, prior, activate };
}

test("a new Midland approval is not held back by what earlier ones used", async () => {
  const { t, as, organizationId, listId, owner, prior, activate } = await fixture();
  const id = await owner("member", listId);
  const old = await prior("used up", 19_800_000);
  await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [id], fields: ["phone", "email"],
    providerBudget: { runKey: "fresh" } });
  const [{ budgetId }] = await activate();
  expect(await t.run(ctx => reserveUsage(ctx, budgetId!, organizationId, "tracerfy", 250))).toEqual({ ok: true, units: 250 });
  const latest = await as.query(api.outreachCosts.latest, { organizationId, listId });
  expect(latest).toMatchObject({ runKey: "fresh", usedMicros: 25_000_000, blocked: 0 });
  expect(latest!.capCents).toBeUndefined();
  // Usage is still recorded, an unpriced provider is still refused, and an older approval keeps its cap.
  expect(await t.run(ctx => reserveUsage(ctx, budgetId!, organizationId, "unpriced", 1))).toMatchObject({ ok: false });
  expect(await t.run(ctx => reserveUsage(ctx, old, organizationId, "tracerfy", 1))).toMatchObject({ ok: false });
  // A page left open from before the change still asks for the shared balance.
  expect(await as.query(api.outreachCosts.campaign, { organizationId, listId })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("without a provider cap, a wallet that cannot cover the phones still stops the lookup", async () => {
  const { t, as, organizationId, listId, owner } = await fixture();
  const id = await owner("member", listId);
  await t.run(ctx => ctx.db.patch(organizationId, { walletBalanceCents: 0, outreachFreeUsed: 1000 }));
  await expect(as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [id], fields: ["phone"],
    providerBudget: { runKey: "broke" } })).rejects.toThrow(/Balance too low/);
  await t.run(async ctx => {
    expect(await ctx.db.query("outreachBudgets").first()).toBeNull();
    expect(await ctx.db.query("outreachQueue").first()).toBeNull();
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("a page opened before the limit was removed cannot bring it back", async () => {
  const { t, as, organizationId, listId, owner } = await fixture();
  const enrich = async (key: string, runKey: string, capCents: number) => as.mutation(api.outreach.enrich, {
    organizationId, listId, contactIds: [await owner(key, listId)], fields: ["email"], providerBudget: { runKey, capCents } });
  await enrich("one", "old-page", 1980);
  await enrich("two", "old-page", 1980); // The next page of the same approval.
  await enrich("three", "chosen", 0); // A choice of free searches only is kept.
  expect((await t.run(ctx => ctx.db.query("outreachBudgets").collect())).map(b => b.capCents)).toEqual([undefined, 0]);
});
