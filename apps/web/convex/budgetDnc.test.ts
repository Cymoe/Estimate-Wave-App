import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { FREE_LOOKUPS, UNLOCK_CENTS } from "./lib/outreach";
import { openBudget, reserveUsage } from "./outreachCosts";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Budget = Id<"outreachBudgets">;
const clean = (number: string) => ({ number, dnc: false, litigator: false });

// Synthetic prices put a two-number upload exactly at the cap. Only the fake
// transport can receive a submission. Drive settlement and expiry explicitly.
async function fixture() {
  vi.useFakeTimers();
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ "tracerfy-dnc": 10_000_000 }));
  vi.stubEnv("Tracerfy", "");
  vi.stubEnv("TRACERFY_API_KEY", "mock-key");
  vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
  vi.stubEnv("TRACERFY_DNC_API_BASE", "https://mock.tracerfy.com/v2/api");
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (url !== "https://mock.tracerfy.com/v2/api/dnc/scrub/" || init.method !== "POST") throw new Error("Unexpected request");
    return new Response(JSON.stringify({ dnc_queue_id: 1 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  const uploads = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)).phones);
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "screening@example.test");
  await t.run((ctx) => ctx.db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString(), outreachFreeUsed: FREE_LOOKUPS, walletBalanceCents: 10_000 }));
  const approve = (runKey: string, capCents = 2000) => t.run((ctx) =>
    openBudget(ctx, organizationId, userId, undefined, { runKey, capCents }));
  const read = (id: Budget) => t.run((ctx) => ctx.db.get(id));
  let serial = 0;
  async function stage(budgetId: Budget | undefined, ...candidates: Array<string | { number: string; dnc?: boolean; litigator?: boolean }>) {
    const at = new Date().toISOString();
    const { contactId, queueId } = await t.run(async (ctx) => {
      const contactId = await ctx.db.insert("outreachContacts", {
        organizationId, key: "test:" + ++serial, name: "Test " + serial, mailing: {}, properties: 1, totalValueCents: 0,
        why: "Test", kinds: [], listIds: [], status: "new", createdAt: at,
        enrichment: { phone: { status: "running", at, requestedBy: userId, budgetId }, email: { status: "locked" }, person: { status: "locked" } },
      });
      const queueId = await ctx.db.insert("outreachQueue", {
        organizationId, contactId, fields: ["phone"], state: "active", at, notBefore: Date.now(), budgetId,
      });
      return { contactId, queueId };
    });
    const phones = candidates.map((p) => ({ type: "mobile" as const, source: "tracerfy", ...(typeof p === "string" ? { number: p } : p) }));
    await t.mutation(internal.outreachDnc.stage, { queueId, screen: { source: "tracerfy", phones, tries: [] } });
    return () => t.run((ctx) => ctx.db.get(contactId));
  }
  const batch = () => t.run(async (ctx) => ({ batchId: (await ctx.db.query("outreachDncBatches").unique())!._id }));
  const submit = (args: Awaited<ReturnType<typeof batch>>) => t.action(internal.outreachDnc.submit, args);
  const settle = (args: Awaited<ReturnType<typeof batch>>) => t.mutation(internal.outreachDnc.settle, args);
  return { t, as, organizationId, approve, stage, read, batch, submit, settle, fetchMock, uploads };
}

test("a single-contact lookup shares one cap across the trace and bulk scrub, with a separate wallet debit", async () => {
  const { t, as, organizationId, fetchMock, batch, submit, settle } = await fixture();
  for (const key of ["BATCHDATA_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID"]) vi.stubEnv(key, "");
  vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", undefined);
  const contactId = await t.run((ctx) => ctx.db.insert("outreachContacts", {
    organizationId, name: "Vance Robert", key: "seller:VANCE", properties: 1, totalValueCents: 0,
    why: "Test", kinds: [], listIds: [], status: "new", createdAt: new Date().toISOString(),
    mailing: { address: "1 HARBOR DR", city: "MIDLAND", state: "TX", zip: "79706" },
  }));
  fetchMock.mockResolvedValueOnce(Response.json({ hit: true, persons: [{ phones: [{ number: "4325550001", type: "Mobile" }] }] }));
  await as.mutation(api.outreach.enrich, {
    organizationId, contactIds: [contactId], listId: null, fields: ["phone"], providerBudget: { runKey: "single-owner", capCents: 2000 },
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  const job = await batch();
  await submit(job);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "https://mock.tracerfy.com/v1/api/trace/lookup/", "https://mock.tracerfy.com/v2/api/dnc/scrub/",
  ]);
  expect(await as.query(api.outreachCosts.latest, { organizationId })).toMatchObject({
    capCents: 2000, active: true, usedMicros: 120_000, walletCents: 0, callablePhones: 0,
  });
  await t.mutation(internal.outreachDnc.complete, { ...job, results: [clean("4325550001")] });
  await settle(job);
  expect(await as.query(api.outreachCosts.latest, { organizationId })).toMatchObject({
    active: false, usedMicros: 120_000, walletCents: UNLOCK_CENTS, callablePhones: 1, blocked: 0,
    providers: [{ source: "tracerfy", units: 1 }, { source: "tracerfy-dnc", units: 1 }],
  });
});

test("only unique unscreened numbers reserve budget once, even with duplicate submissions", async () => {
  const { t, organizationId, approve, stage, read, batch, submit, settle, uploads } = await fixture();
  const budget = await approve("dedupe");
  await t.run(async (ctx) => {
    await ctx.db.insert("outreachDncResults", { organizationId, results: [clean("4325550003")] });
    await ctx.db.insert("doNotCall", { phone: "4325550004", list: "asked", addedAt: new Date().toISOString() });
  });
  const first = await stage(budget, "4325550001", "4325550003", "4325550004");
  const second = await stage(budget, "+1 (432) 555-0001", "4325550002", { number: "4325550005", litigator: true });
  await stage(budget, { number: "4325550006", dnc: true });
  const job = await batch();
  await Promise.all([submit(job), submit(job)]);
  expect(uploads()).toEqual([["4325550001", "4325550002"]]);
  expect(await read(budget)).toMatchObject({
    usedMicros: 20_000_000, providers: [{ source: "tracerfy-dnc", usedMicros: 20_000_000, units: 2, blocked: 0 }],
  });
  await t.mutation(internal.outreachDnc.complete, { ...job, results: ["4325550002", "4325550001"].map(clean) });
  await settle(job);
  await settle(job);
  expect((await first())?.phones?.map((p) => p.dnc)).toEqual([false, false, true]);
  expect((await second())?.phones?.at(-1)?.litigator).toBe(true);
  expect(await read(budget)).toMatchObject({ callablePhones: 3 });
});

test("an over-budget batch withholds unscreened numbers, retains private retries and settles cached rows", async () => {
  const { t, organizationId, approve, stage, read, batch, submit, settle, fetchMock } = await fixture();
  const budget = await approve("over-cap", 999);
  await t.run((ctx) => ctx.db.insert("outreachDncResults", { organizationId, results: [clean("4325550004")] }));
  const blocked = await stage(budget, "4325550001", "4325550002", "4325550003");
  const cached = await stage(budget, "4325550004");
  const job = await batch();
  await submit(job);
  await settle(job);
  expect(fetchMock).not.toHaveBeenCalled();
  expect((await blocked())?.phones).toBeUndefined();
  expect((await blocked())?.enrichment?.phone.status).toBe("failed");
  expect((await cached())?.phones?.[0].number).toBe("4325550004");
  expect((await t.run((ctx) => ctx.db.query("outreachDncRetries").unique()))?.screen.phones).toHaveLength(3);
  expect(await read(budget)).toMatchObject({ usedMicros: 0, blocked: 1, walletCents: UNLOCK_CENTS, callablePhones: 1 });
});

test("a partial allowance screens one per owner first and keeps every unchecked number private", async () => {
  const { t, approve, stage, read, batch, submit, settle, uploads } = await fixture();
  const budget = await approve("partial");
  const first = await stage(budget, "4325550001", "4325550002");
  const second = await stage(budget, "4325550003", "4325550004");
  const third = await stage(budget, "4325550005");
  const job = await batch();
  await submit(job);
  expect(uploads()).toEqual([["4325550001", "4325550003"]]);
  await t.mutation(internal.outreachDnc.complete, { ...job, results: [clean("4325550001"), { ...clean("4325550003"), dnc: true }] });
  await settle(job);
  expect((await first())?.phones?.map(p => p.number)).toEqual(["4325550001"]);
  expect((await second())?.phones).toBeUndefined();
  expect((await third())?.phones).toBeUndefined();
  expect(await read(budget)).toMatchObject({ usedMicros: 20_000_000, blocked: 1, callablePhones: 1, walletCents: UNLOCK_CENTS });
  const retries = await t.run((ctx) => ctx.db.query("outreachDncRetries").collect());
  expect(retries.flatMap(r => r.screen.phones.map(p => p.number)).sort()).toEqual(["4325550002", "4325550003", "4325550004", "4325550005"]);
});

test("separate approvals and a legacy job stay isolated through submission, expiry and settlement", async () => {
  const { t, approve, stage, read, batch, submit, settle, uploads } = await fixture();
  const a = await approve("run-a");
  const b = await approve("run-b");
  await stage(a, "4325550001");
  const legacy = await stage(undefined, "4325550002");
  const other = await stage(b, "4325550003");
  await stage(a, "4325550004");
  const job = await batch();
  await submit(job);
  expect(uploads()).toEqual([["4325550001", "4325550004"]]);
  await t.mutation(internal.outreachDnc.complete, { ...job, results: ["4325550001", "4325550004"].map(clean) });
  await settle(job);
  const oldJob = await batch();
  await t.mutation(internal.outreachDnc.expire, oldJob);
  await settle(oldJob);
  expect((await legacy())?.enrichment?.phone.status).toBe("failed");
  expect((await other())?.enrichment?.phone.status).toBe("running");
  expect(await read(b)).toMatchObject({ usedMicros: 0 });
  vi.setSystemTime(Date.now() + 31_001);
  await submit(await batch());
  expect(uploads()).toEqual([["4325550001", "4325550004"], ["4325550003"]]);
  expect(await read(a)).toMatchObject({ usedMicros: 20_000_000 });
  expect(await read(b)).toMatchObject({ usedMicros: 10_000_000 });
});

test("a zero cap allows cached answers from a prior approval but blocks a new number", async () => {
  const { t, approve, stage, read, batch, submit, settle, uploads } = await fixture();
  const a = await approve("existing-result");
  const b = await approve("free-checks", 0);
  await stage(a, "4325550001");
  const cached = await stage(b, "4325550001");
  const unknown = await stage(b, "4325550002");
  const first = await batch();
  await submit(first);
  await t.mutation(internal.outreachDnc.complete, { ...first, results: [clean("4325550001")] });
  await settle(first);
  vi.setSystemTime(Date.now() + 31_001);
  const next = await batch();
  await submit(next);
  await settle(next);
  expect(uploads()).toEqual([["4325550001"]]);
  expect(await read(b)).toMatchObject({ usedMicros: 0, blocked: 1 });
  expect((await cached())?.phones?.[0].number).toBe("4325550001");
  expect((await unknown())?.phones).toBeUndefined();
});

test.each(["disabled rate", "underpriced rate", "missing key", "lost response"])("a single phone fails closed on %s", async (scenario) => {
  const { t, approve, stage, read, batch, submit, settle, fetchMock } = await fixture();
  if (scenario === "disabled rate") vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"tracerfy-dnc":0}');
  if (scenario === "underpriced rate") vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"tracerfy-dnc":19999}');
  if (scenario === "missing key") vi.stubEnv("TRACERFY_API_KEY", "");
  if (scenario === "lost response") fetchMock.mockRejectedValueOnce(new Error("network error"));
  const budget = await approve("single");
  const contact = await stage(budget, "4325550001");
  const job = await batch();
  await submit(job);
  await submit(job);
  await settle(job);
  expect(fetchMock).toHaveBeenCalledTimes(scenario === "lost response" ? 1 : 0);
  expect(await read(budget)).toMatchObject({ usedMicros: scenario === "lost response" ? 10_000_000 : 0 });
  expect((await contact())?.phones).toBeUndefined();
  expect((await contact())?.enrichment?.phone.status).toBe("failed");
  expect(await t.run((ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);
});

test("an earlier $19.80 approval admits exactly 990 bulk DNC checks, even with competing workers", async () => {
  const { t, organizationId, read, fetchMock } = await fixture();
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", undefined);
  const { userId } = (await t.run(ctx => ctx.db.query("memberships").unique()))!;
  const id = await t.run(ctx => openBudget(ctx, organizationId, userId, undefined, { runKey: "earlier" }));
  // Approved before the default cap was retired. A new approval no longer stores it.
  await t.run(ctx => ctx.db.patch(id, { capCents: 1980 }));
  const reserve = (units: number) => t.run(ctx => reserveUsage(ctx, id, organizationId, "tracerfy-dnc", units, true));
  expect((await t.query(internal.outreach.readiness, {})).bulkDnc).toMatchObject({
    priced: true, perNumberMicros: 20_000, screening: 0,
  });
  expect(await reserve(989)).toEqual({ ok: true, units: 989 });
  expect(await read(id)).toMatchObject({ capCents: 1980, usedMicros: 19_780_000 });
  const last = await Promise.all([reserve(1), reserve(1)]);
  expect(last.filter(r => r.ok)).toHaveLength(1);
  expect(await reserve(1)).toMatchObject({ ok: false, error: expect.stringContaining("cap") });
  expect(await read(id)).toMatchObject({
    usedMicros: 19_800_000, blocked: 2, walletCents: 0,
    providers: [{ source: "tracerfy-dnc", usedMicros: 19_800_000, units: 990, blocked: 2 }],
  });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("a $19.90 trace reservation leaves five bulk checks, with duplicates and cached numbers excluded", async () => {
  const { t, organizationId, approve, stage, read, batch, submit, uploads } = await fixture();
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"zerobounce":1000}');
  const id = await approve("mixed");
  expect(await t.run(ctx => reserveUsage(ctx, id, organizationId, "tracerfy", 199))).toEqual({ ok: true, units: 199 });
  await t.run(ctx => ctx.db.insert("outreachDncResults", { organizationId, results: [clean("4325550007")] }));
  await stage(id, "4325550001", "4325550002", "4325550003");
  await stage(id, "4325550004", "4325550005", "4325550006");
  await stage(id, "+1 432-555-0001", "4325550007");
  const job = await batch();
  await Promise.all([submit(job), submit(job)]);
  expect(uploads()).toHaveLength(1);
  expect(uploads()[0].sort()).toEqual(["4325550001", "4325550002", "4325550003", "4325550004", "4325550005"]);
  expect(await read(id)).toMatchObject({
    usedMicros: 20_000_000, blocked: 1, walletCents: 0,
    providers: [{ source: "tracerfy", units: 199 }, { source: "tracerfy-dnc", usedMicros: 100_000, units: 5 }],
  });
  expect(await t.run(ctx => reserveUsage(ctx, id, organizationId, "zerobounce", 1))).toMatchObject({ ok: false });
});

test("a one-cent remainder cannot submit a two-cent check", async () => {
  const { t, organizationId, approve, stage, read, batch, submit, fetchMock } = await fixture();
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"zerobounce":10000}');
  const id = await approve("one-cent-left");
  expect(await t.run(ctx => reserveUsage(ctx, id, organizationId, "zerobounce", 1999))).toEqual({ ok: true, units: 1999 });
  await stage(id, "4325550001");
  await submit(await batch());
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await read(id)).toMatchObject({ usedMicros: 19_990_000, blocked: 1, walletCents: 0 });
});

test("a failed check still gives the platform owner the number, and Find rechecks it without buying it again", async () => {
  const { t, as, organizationId, approve, stage, batch, submit, settle, uploads, fetchMock } = await fixture();
  const { userId } = (await t.run(ctx => ctx.db.query("memberships").unique()))!;
  await t.run(ctx => ctx.db.patch(userId, { role: "super_admin" }));
  const read = await stage(await approve("first"), "4325550001");
  const job = await batch();
  await submit(job);
  await t.mutation(internal.outreachDnc.complete, { ...job, error: "Tracerfy is down." });
  await settle(job);
  const shown = (await read())!;
  expect(shown.phones).toMatchObject([{ number: "4325550001", unchecked: true }]);
  expect(shown.phones![0].dnc).toBeUndefined();
  expect(shown.enrichment!.phone).toMatchObject({ status: "found", unchecked: true });
  vi.setSystemTime(Date.now() + 40_000);
  expect(await as.mutation(api.outreach.enrich, { organizationId, contactIds: [shown._id], fields: ["phone"], providerBudget: { runKey: "second" } })).toMatchObject({ queued: 1, costCents: 0 });
  await t.run(async ctx => { for (const b of await ctx.db.query("outreachDncBatches").collect()) if (b._id === job.batchId) await ctx.db.delete(b._id); });
  const again = await batch();
  await submit(again);
  await t.mutation(internal.outreachDnc.complete, { ...again, results: [{ number: "4325550001", dnc: false, litigator: false }] });
  await settle(again);
  expect(uploads()).toHaveLength(2);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const cleared = (await read())!;
  expect(cleared.phones).toMatchObject([{ number: "4325550001", dnc: false }]);
  expect(cleared.phones![0].unchecked).toBeUndefined();
  expect(cleared.enrichment!.phone.unchecked).toBeUndefined();
  expect(await t.run(ctx => ctx.db.query("walletTransactions").collect())).toEqual([]);
});
