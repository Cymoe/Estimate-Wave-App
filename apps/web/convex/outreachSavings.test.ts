import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { FREE_LOOKUPS, mailKey, UNLOCK_CENTS } from "./lib/outreach";
import { BUSY_RETRY_MS } from "./lib/skipTrace";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function fixture() {
  vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
  vi.useFakeTimers({ now: Date.parse("2026-11-05T15:00:00Z"), toFake: ["Date"] });
  vi.stubGlobal("fetch", vi.fn());
  const t = setup();
  const { as, organizationId } = await signUp(t, "owner@company.example");
  const mailing = { address: "1 HARBOR DR", city: "MIDLAND", state: "TX", zip: "79706" };
  const createdAt = new Date().toISOString();
  const owner = {
    organizationId, mailing, mail: mailKey(mailing), properties: 0, totalValueCents: 0, why: "Test",
    kinds: [], listIds: [], status: "new" as const, createdAt,
  };
  const contactId = await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: createdAt, outreachFreeUsed: FREE_LOOKUPS, walletBalanceCents: UNLOCK_CENTS });
    return ctx.db.insert("outreachContacts", { ...owner, key: "seller:VANCE", name: "Vance Robert" });
  });
  const enrich = (bulk = false) => as.mutation(api.outreach.enrich, { organizationId, contactIds: [contactId], fields: ["phone", "email"], bulk });
  const queue = () => t.run(async (ctx) => ctx.db.query("outreachQueue").collect());
  const read = () => t.run(async (ctx) => (await ctx.db.get(contactId))!);
  return { t, contactId, owner, enrich, queue, read };
}

test("a real email can be shared independently of a phone, never a simulated result or another organization's data", async () => {
  const { t, contactId, owner, enrich, read } = await fixture();
  const person = { name: "Kai Moana", source: "tx-comptroller" };
  const found = { status: "found" as const };
  const fake = { ...found, simulated: true };
  const other = await signUp(t, "other@company.example");
  const peer = {
    ...owner, person, name: "Example LLC", key: "owner:EXAMPLE", company: "Example LLC",
    enrichment: { person: found, phone: found, email: found },
    phones: [{ number: "4325550420", type: "mobile" as const, source: "tracerfy" }],
    emails: [{ email: "other@company.example", source: "tracerfy" }],
  };
  await t.run(async (ctx) => {
    await ctx.db.patch(contactId, { person });
    await ctx.db.insert("outreachContacts", { ...peer, organizationId: other.organizationId });
    await ctx.db.insert("outreachContacts", { ...peer, key: "owner:SAMPLE", note: "Sample run" });
    await ctx.db.insert("outreachContacts", { ...peer, key: "owner:SIMULATED", enrichment: { ...peer.enrichment, person: fake } });
    await ctx.db.insert("outreachContacts", { ...peer, key: "owner:PHONE", enrichment: { ...peer.enrichment, email: fake } });
    await ctx.db.insert("outreachContacts", {
      ...peer, key: "owner:EMAIL", phones: undefined, enrichment: { ...peer.enrichment, phone: { status: "none" } },
      emails: [{ email: "demo@example.com", source: "shared" }, { email: "kai@company.example", source: "tracerfy" }],
    });
  });
  await enrich();
  await t.finishAllScheduledFunctions(() => {});
  const row = await read();
  expect(row.emails).toEqual([{ email: "kai@company.example", source: "tracerfy" }]);
  expect(row.phones).toEqual(peer.phones);
  expect(row.enrichment).toMatchObject({ phone: { source: "shared", chargedCents: 0 }, email: { source: "shared" } });
  expect(fetch).not.toHaveBeenCalled();
});

test.each([false, true])("one retry for both fields retains their progress, hold and bulk mode (%s)", async (bulk) => {
  const { t, contactId, enrich, queue, read } = await fixture();
  for (const k of ["BATCHDATA_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY"]) vi.stubEnv(k, "");
  vi.stubEnv("TRACERFY_API_KEY", "tf-test");
  vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api");
  vi.stubEnv("TRACERFY_DNC_API_BASE", "https://mock.tracerfy.com/v2/api");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", undefined);
  let lookups = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/trace/lookup/")) {
      // The vendor's initial answer and one immediate rate-limit retry both fail.
      if (++lookups <= 2) return Response.json({ detail: "slow down", retry_after_seconds: 0.001 }, { status: 429 });
      return Response.json({ hit: true, persons: [{ phones: [{ number: "4325550300", type: "Mobile" }], emails: ["vance@company.example"] }] });
    }
    if (url.endsWith("/dnc/scrub/")) return Response.json({ dnc_queue_id: 1 });
    throw new Error("Unexpected request");
  }));
  const first = await enrich(bulk);
  await t.finishAllScheduledFunctions(() => {});
  const pending = await queue();
  expect(pending).toHaveLength(1);
  expect(pending[0]).toMatchObject({ fields: ["phone", "email"], attempt: 1, state: "queued", bulk, phoneCents: UNLOCK_CENTS });
  const progress = await t.run(async (ctx) => ctx.db.query("outreachProgress").collect());
  expect(progress.map((p) => p.field).sort()).toEqual(["email", "phone"]);
  expect(progress.every((p) => p.tries.at(-1)?.note?.includes("trying again"))).toBe(true);
  const after = await read();
  expect(after.enrichment?.phone.at).toBe(pending[0].at);
  expect(after.enrichment?.email.at).toBe(pending[0].at);
  expect(await t.mutation(internal.outreach.giveUp, { contactId, at: first.at, fields: ["phone", "email"] })).toEqual({ failed: 0 });
  expect(lookups).toBe(2);
  const budgetId = pending[0].budgetId!;
  expect(await t.run(ctx => ctx.db.get(budgetId))).toMatchObject({ usedMicros: 200000 });
  vi.setSystemTime(Date.now() + BUSY_RETRY_MS[0] + 1);
  await t.mutation(internal.outreach.pump, {});
  await t.finishAllScheduledFunctions(() => {});
  expect(lookups).toBe(3);
  // A single-owner request and a list both use the reserved screening path.
  expect(await queue()).toMatchObject([{ state: "screening", budgetId, fields: ["phone"] }]);
  expect((await read()).phones).toBeUndefined();
  const batchId = await t.run(async ctx => (await ctx.db.query("outreachDncBatches").unique())!._id);
  await t.action(internal.outreachDnc.submit, { batchId });
  await t.mutation(internal.outreachDnc.complete, { batchId, results: [{ number: "4325550300", dnc: false, litigator: false }] });
  await t.mutation(internal.outreachDnc.settle, { batchId });
  expect(await t.run(ctx => ctx.db.get(budgetId))).toMatchObject({ usedMicros: 320_000, walletCents: UNLOCK_CENTS });
  expect((await read()).enrichment).toMatchObject({ phone: { status: "found", chargedCents: UNLOCK_CENTS }, email: { status: "found" } });
  expect(await t.run(async (ctx) => ctx.db.query("walletTransactions").collect())).toHaveLength(1);
  expect(await queue()).toEqual([]);
});

test("bulk tracing waits for screening credit before spending money on the next paid source", async () => {
  const { t, enrich, read } = await fixture();
  vi.stubEnv("TRACERFY_API_KEY", "tf-test");
  vi.stubEnv("ENFORMION_AP_NAME", "test");
  vi.stubEnv("ENFORMION_AP_PASSWORD", "test");
  const request = vi.fn(async () => Response.json({ error: "Insufficient credits." }, { status: 402 }));
  vi.stubGlobal("fetch", request);
  await enrich(true);
  await t.finishAllScheduledFunctions(() => {});
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(expect.stringContaining("/trace/lookup/"), expect.anything());
  const owner = await read();
  expect(owner.enrichment?.phone).toMatchObject({ status: "failed", bulkDnc: true, error: expect.stringContaining("out of credit") });
  expect(owner.enrichment?.email.status).toBe("failed");
  expect(await t.run(async (ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);
});
