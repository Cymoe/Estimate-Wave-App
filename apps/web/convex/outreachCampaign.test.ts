import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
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

test("the platform owner's lookups never need or touch a wallet, a member's still do", async () => {
  const { t, as, organizationId, listId, owner } = await fixture();
  const [mine, theirs] = [await owner("mine", listId), await owner("theirs", listId)];
  const { as: boss, userId } = await signUp(t, "boss@example.test", { role: "super_admin" });
  await t.run(ctx => ctx.db.patch(organizationId, { walletBalanceCents: 0, outreachFreeUsed: 1000 }));
  const ask = (who: typeof as, id: Id<"outreachContacts">) => who.mutation(api.outreach.enrich, {
    organizationId, listId, contactIds: [id], fields: ["phone", "research"], providerBudget: { runKey: id } });
  expect(await ask(boss, mine)).toMatchObject({ queued: 1, costCents: 0 });
  await expect(ask(as, theirs)).rejects.toThrow(/Balance too low/);
  await t.mutation(internal.outreach.recordEnrichment, { contactId: mine, field: "phone", source: "tracerfy",
    phones: [{ number: "4325550123", type: "mobile", source: "tracerfy", dnc: false }] });
  await t.mutation(internal.outreach.recordEnrichment, { contactId: mine, field: "research", source: "claude",
    research: { question: "Q", answer: "A", sources: [], at: new Date().toISOString() } });
  const c = (await t.run(ctx => ctx.db.get(mine)))!;
  expect(c.phones).toHaveLength(1);
  expect(c.enrichment).toMatchObject({ phone: { status: "found", requestedBy: userId }, research: { status: "found" } });
  expect(await t.run(ctx => ctx.db.query("walletTransactions").collect())).toEqual([]);
  expect((await boss.query(api.outreach.contacts, { organizationId })).atCost).toBe(true);
  expect((await as.query(api.outreach.contacts, { organizationId })).atCost).toBe(false);
});

test("the cost shown leaves out searches a source confirmed were free", async () => {
  const { t, as, organizationId, listId, owner, activate } = await fixture();
  const contactId = await owner("member", listId);
  await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [contactId], fields: ["phone"], providerBudget: { runKey: "cost" } });
  const [{ _id: queueId, budgetId }] = await activate();
  await t.run(ctx => reserveUsage(ctx, budgetId!, organizationId, "tracerfy", 3));
  for (const billed of ["hit", "miss", "unknown"] as const)
    await t.mutation(internal.outreachReceipts.record, { contactId, queueId, source: "tracerfy", status: 200, billed, review: false, candidatePhones: 0, candidateEmails: 0 });
  expect(await as.query(api.outreachCosts.latest, { organizationId, listId })).toMatchObject({ usedMicros: 300_000, costMicros: 200_000, atCost: false });
});
