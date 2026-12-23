import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  budgetedFetch, checkEmails, checkPhonesWith, guarded, phoneCheckers, vendors, verifier, waterfall,
  type Field, type TraceInput,
} from "./lib/skipTrace";
import { internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { mailKey } from "./lib/outreach";
import { openBudget } from "./outreachCosts";
import * as receipts from "./outreachReceipts";
import { contactWaterfall } from "./lib/contactWaterfall";

// Fixtures deliberately include every paid adapter. Even a missing gate must
// never contact a live provider from this suite.
const env = {
  TRACERFY_API_KEY: "fixture", TRACERFY_API_BASE: "https://test.example/trace",
  OPENSOSDATA_API_KEY: "fixture", COBALT_API_KEY: "fixture", BATCHDATA_API_KEY: "fixture",
  ENFORMION_AP_NAME: "fixture", ENFORMION_AP_PASSWORD: "fixture", LEADMAGIC_API_KEY: "fixture",
  HUNTER_API_KEY: "fixture", ZEROBOUNCE_API_KEY: "fixture", TRESTLE_API_KEY: "fixture",
  TWILIO_ACCOUNT_SID: "fixture", TWILIO_AUTH_TOKEN: "fixture",
};
const mailing = { address: "1 EXAMPLE DR", city: "MIDLAND", state: "TX", zip: "79706" };
const who: TraceInput = {
  name: "Fixture LLC", company: "Fixture LLC", mailing, property: mailing,
  person: { name: "Jo Example", source: "permits" }, emails: ["jo@example.com"],
};
const phones = ["4325550101", "4325550102", "4325550103"].map(number => ({ number, type: "mobile" as const, source: "permits" }));
const emails = ["a", "b", "c"].map(name => ({ email: name + "@example.com", source: "tracerfy" }));
const wait = async () => {};
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected network request"); }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("every configured paid adapter asks under its own ID before the first HTTP request", async () => {
  const reserve = vi.fn<(source: string) => Promise<void>>(async () => { throw new Error("Provider price unavailable"); });
  const paid = (id: string) => guarded(budgetedFetch(id, reserve), 1000, wait);
  const stack = vendors(env, fetch, fetch, paid).filter(vendor => !vendor.free);
  for (const vendor of stack) {
    expect(vendor.connected).toBe(true);
    await expect(vendor.trace(who)).rejects.toThrow("Provider price unavailable");
    expect(reserve).toHaveBeenLastCalledWith(vendor.name);
  }
  await expect(verifier(env, fetch, paid).verify("jo@example.com")).rejects.toThrow("Provider price unavailable");
  const checked = await checkPhonesWith(phones, phoneCheckers(env, fetch, paid), [], { name: who.name });
  expect(checked.phones).toEqual(phones);
  expect(reserve.mock.calls.flat()).toEqual([
    "opensosdata", "cobalt", "batchdata", "tracerfy", "enformion", "leadmagic-mobile",
    "hunter", "leadmagic", "zerobounce", "trestle", "twilio",
  ]);
  expect(fetch).not.toHaveBeenCalled();
});

test.each([["POST", 429], ["GET", 429], ["GET", 503]] as const)(
  "%s %i reserves the retry separately and stops before exceeding the remaining budget",
  async (method, status) => {
    const send = vi.fn(async () => Response.json({}, { status }));
    const reserve = vi.fn(async () => { throw new Error("Provider cap reached"); }).mockResolvedValueOnce(undefined);
    const request = guarded(budgetedFetch("fixture", reserve, send), 1000, wait);
    await expect(request("https://test.example", { method })).rejects.toThrow("Provider cap reached");
    await expect(request("https://test.example", { method })).rejects.toThrow("Provider cap reached");
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("https://test.example", expect.objectContaining({ method, redirect: "error" }));
  },
);

test("one bundled lookup reserves once for both fields and a custom endpoint", async () => {
  const order: string[] = [];
  const send = vi.fn(async () => {
    order.push("sent");
    return Response.json({ hit: true, persons: [{ phones, emails: ["jo@example.com"] }] });
  });
  const paid = (id: string) => guarded(budgetedFetch(id, async source => { order.push(source); }, send));
  const result = await waterfall(who, vendors({ TRACERFY_API_KEY: "fixture", TRACERFY_API_BASE: env.TRACERFY_API_BASE }, fetch, fetch, paid), ["phone", "email"]);
  expect(result.map(r => r.source)).toEqual(["tracerfy", "tracerfy"]);
  expect(order).toEqual(["tracerfy", "sent"]);
  expect(send).toHaveBeenCalledWith("https://test.example/trace/trace/lookup/", expect.anything());
  expect(fetch).not.toHaveBeenCalled();
});

test("a free verified address survives an exhausted paid fallback for the phone", async () => {
  const reserve = vi.fn(async () => { throw new Error("Provider cap reached"); });
  const paid = (id: string) => guarded(budgetedFetch(id, reserve));
  let discoveries = 0;
  const results = await contactWaterfall({
    input: who, fields: ["email", "phone"], vendors: vendors(env, fetch, fetch, paid),
    bulkDnc: true, current: async () => true,
    linked: async () => { discoveries++; return { emails: [emails[0]] }; },
    freeCheck: async () => ({ verdict: "valid", provider: "treg" }),
    verifier: verifier(env, fetch, paid),
  });
  expect(discoveries).toBe(1);
  expect(results.find(r => r.field === "email")?.found.emails).toEqual([{ ...emails[0], verified: true }]);
  expect(results.find(r => r.field === "phone")?.source).toBeUndefined();
  expect(reserve.mock.calls.flat()).toEqual(["batchdata", "tracerfy", "enformion", "leadmagic-mobile"]);
  expect(fetch).not.toHaveBeenCalled();
});

test("an unavailable free mailbox check cannot trigger an unmetered paid verifier", async () => {
  const reserve = vi.fn<(source: string) => Promise<void>>(async () => { throw new Error("Provider cap reached"); });
  const paid = (id: string) => guarded(budgetedFetch(id, reserve));
  const [result] = await contactWaterfall({
    input: who, fields: ["email"], vendors: [], bulkDnc: false, current: async () => true,
    linked: async () => ({ emails }), freeCheck: async () => ({ verdict: "pause" }),
    verifier: verifier(env, fetch, paid),
  });
  expect(result.found.emails).toBeUndefined();
  expect(reserve.mock.calls.flat()).toEqual(["zerobounce"]);
  expect(fetch).not.toHaveBeenCalled();
});

test("reaching the limit mid-check preserves completed verdicts and cannot restore a rejected address or phone", async () => {
  const reserve = () => vi.fn(async () => { throw new Error("Provider cap reached"); })
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  const mail = vi.fn().mockResolvedValueOnce(Response.json({ status: "invalid" })).mockResolvedValueOnce(Response.json({ status: "valid" }));
  const checked = await checkEmails(emails, verifier(env, fetch, id => budgetedFetch(id, reserve(), mail)));
  expect(mail).toHaveBeenCalledTimes(2);
  expect(checked.emails).toEqual([{ ...emails[1], verified: true }, emails[2]]);
  const line = vi.fn().mockResolvedValueOnce(Response.json({ phone: { is_valid: false } }))
    .mockResolvedValueOnce(Response.json({ phone: { is_valid: true } }));
  const result = await checkPhonesWith(phones, phoneCheckers(env, fetch, id => budgetedFetch(id, reserve(), line)), [], { name: who.name });
  expect(line).toHaveBeenCalledTimes(2);
  expect(result.phones.map(p => p.number)).toEqual([phones[1].number, phones[2].number]);
  expect(result.phones[0].verified).toBe(true);
  expect(result.phones[1].verified).toBeUndefined();
  expect(result.tries[1].outcome).toBe("skipped");
  expect(fetch).not.toHaveBeenCalled();
});

async function job(fields: Field[], capCents: number, company?: string) {
  vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
  vi.useFakeTimers({ now: Date.parse("2026-12-07T12:00Z"), toFake: ["Date"] });
  const t = setup();
  const { userId, organizationId } = await signUp(t, "owner@example.com");
  const at = new Date().toISOString();
  const { contactId, queueId, budgetId } = await t.run(async ctx => {
    const budgetId = await openBudget(ctx, organizationId, userId, undefined, { runKey: "test", capCents });
    const running = { status: "running" as const, at, requestedBy: userId, budgetId };
    const locked = { status: "locked" as const };
    const contactId = await ctx.db.insert("outreachContacts", {
      organizationId, mailing, mail: mailKey(mailing), properties: 0, totalValueCents: 0, why: "Test",
      kinds: [], listIds: [], status: "new", createdAt: at, key: "seller:TEST", name: company ?? "EXAMPLE JO", company,
      enrichment: {
        phone: fields.includes("phone") ? running : locked, email: fields.includes("email") ? running : locked,
        person: fields.includes("person") ? running : locked, research: fields.includes("research") ? running : locked,
      },
    });
    const queueId = await ctx.db.insert("outreachQueue", {
      organizationId, contactId, fields, at, notBefore: Date.now(), state: "active", budgetId, unified: true,
    });
    return { contactId, queueId, budgetId };
  });
  const run = () => t.action(internal.skipTrace.trace, { contactId, queueId, fields, unified: true });
  const read = () => t.run(async ctx => ({
    budget: (await ctx.db.get(budgetId))!,
    owner: (await ctx.db.get(contactId))!,
    queue: await ctx.db.query("outreachQueue").collect(),
  }));
  return { t, budgetId, queueId, run, read };
}

test("with no price for variable-cost AI, neither the person fallback nor research sends a request", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ claude: 1000 }));
  const { run, read } = await job(["person", "research"], 2000, who.company);
  await run();
  const { owner, budget } = await read();
  expect(fetch).not.toHaveBeenCalled();
  expect(budget).toMatchObject({ usedMicros: 0, providers: [{ source: "claude", blocked: 2 }] });
  expect(owner.enrichment?.research.status).toBe("failed");
});

test("a queue item with zero budget cannot call a paid registry, phone source, or verifier", async () => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const { run, read } = await job(["phone", "email"], 0);
  await run();
  const { budget, owner } = await read();
  expect(fetch).not.toHaveBeenCalled();
  expect(budget.usedMicros).toBe(0);
  expect(budget.blocked).toBeGreaterThan(0);
  expect(owner.enrichment?.email.status).toBe("failed");
  expect(owner.enrichment?.phone.status).toBe("failed");
});

test("a failed archive retains the original answer and prevents a second provider charge", async () => {
  vi.stubEnv("TRACERFY_API_KEY", "fixture");
  vi.stubEnv("ZEROBOUNCE_API_KEY", "fixture");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ zerobounce: 1000 }));
  const { t, run, read } = await job(["email"], 2000);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    hit: true, credits_deducted: 5, persons: [{ first_name: "Jo", last_name: "Example", emails: ["jo@example.com"] }],
  })));
  const original = receipts.receiptFetch;
  const simulated = vi.spyOn(receipts, "receiptFetch").mockImplementation((ctx, ...args) =>
    original({ ...ctx, storage: { ...ctx.storage, store: async () => { throw new Error("Storage unavailable"); } } }, ...args));
  try {
    await run();
    const { owner, budget } = await read();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(budget.usedMicros).toBe(100000);
    expect(owner.emails?.[0].email).toBe("jo@example.com");
    expect(owner.emails?.[0].verified).not.toBe(true);
    const row = await t.run(ctx => ctx.db.query("outreachReceipts").unique());
    expect(row).toMatchObject({ billed: "hit", credits: 5, review: true, saved: true });
    expect(row?.file).toBeUndefined();
  } finally {
    simulated.mockRestore();
  }
});

test("a retry cannot spend past the last affordable lookup, even after a 429", async () => {
  vi.stubEnv("TRACERFY_API_KEY", "fixture");
  const { run, read } = await job(["email"], 10);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ retry_after_seconds: 0.001 }, { status: 429 })));
  await run();
  const { budget, queue } = await read();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(budget).toMatchObject({ usedMicros: 100000, providers: [{ source: "tracerfy", units: 1, blocked: 1 }] });
  expect(queue).toEqual([]);
});

test("one single-owner request meters the trace, mailbox and phone lines, then stages DNC instead of paying for a single scrub", async () => {
  for (const name of ["TRACERFY_API_KEY", "ZEROBOUNCE_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"])
    vi.stubEnv(name, "fixture");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ zerobounce: 1000, twilio: 500 }));
  const { run, read, budgetId } = await job(["phone", "email"], 2000);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/trace/lookup/"))
      return Response.json({ hit: true, persons: [{ phones: phones.slice(0, 2), emails: ["jo@example.com"] }] });
    if (url.includes("zerobounce.net")) return Response.json({ status: "valid" });
    if (url.includes("twilio.com")) return Response.json({ valid: true });
    throw new Error("Unexpected network request");
  }));
  await run();
  const { budget, owner, queue } = await read();
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(budget.usedMicros).toBe(102000);
  expect(budget.providers).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "tracerfy", units: 1 }),
    expect.objectContaining({ source: "zerobounce", units: 1 }),
    expect.objectContaining({ source: "trestle", units: 0, blocked: 1 }),
    expect.objectContaining({ source: "twilio", units: 2 }),
  ]));
  expect(owner.emails?.[0].verified).toBe(true);
  expect(owner.phones).toBeUndefined();
  expect(queue).toMatchObject([{ state: "screening", budgetId, fields: ["phone"] }]);
});

test.each([
  ["disabled screening", { "tracerfy-dnc": 0 }, 2000],
  ["one cent short of screening", {}, 11],
] as const)("a phone-only paid lookup is blocked with %s", async (_why, rates, capCents) => {
  vi.stubEnv("TRACERFY_API_KEY", "fixture");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify(rates));
  const { run, read } = await job(["phone"], capCents);
  await run();
  const { budget, queue } = await read();
  expect(fetch).not.toHaveBeenCalled();
  expect(budget).toMatchObject({ usedMicros: 0, providers: [{ source: "tracerfy", units: 0, blocked: 1 }] });
  expect(queue).toEqual([]);
});

test("a fallback cannot buy a phone without a connected DNC service, including with a verified email", async () => {
  vi.stubEnv("ENFORMION_AP_NAME", "fixture");
  vi.stubEnv("ENFORMION_AP_PASSWORD", "fixture");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ enformion: 100000 }));
  const { t, run, read } = await job(["phone"], 2000);
  const { owner } = await read();
  await t.run(ctx => ctx.db.patch(owner._id, { emails: [{ email: "jo@example.com", source: "permits", verified: true }] }));
  await run();
  const { budget, queue } = await read();
  expect(fetch).not.toHaveBeenCalled();
  expect(budget).toMatchObject({ usedMicros: 0, providers: [{ source: "enformion", units: 0, blocked: 1 }] });
  expect(queue).toEqual([]);
});

test("a free verified mailbox makes the next bundled request phone-only", async () => {
  const requests: [string, boolean | undefined][] = [];
  const paid = (id: string, phone?: boolean) => budgetedFetch(id, async () => {
    requests.push([id, phone]);
    throw new Error("Provider screening unavailable or unpriced.");
  });
  const results = await contactWaterfall({
    input: who, fields: ["phone", "email"], vendors: vendors({ TRACERFY_API_KEY: "fixture" }, fetch, fetch, paid),
    bulkDnc: true, current: async () => true, linked: async () => ({ emails: [emails[0]] }),
    freeCheck: async () => ({ verdict: "valid", provider: "treg" }),
    verifier: verifier(env, fetch, paid),
  });
  expect(results.find(r => r.field === "email")?.found.emails?.[0].verified).toBe(true);
  expect(requests).toEqual([["tracerfy", true]]);
  expect(fetch).not.toHaveBeenCalled();
});

test("without discovery the worker still enforces each retry field before verification and DNC", async () => {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ batchdata: 100000, enformion: 250000, zerobounce: 1000 }));
  vi.stubEnv("TRESTLE_API_KEY", "");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "");
  const { t, queueId, run, read } = await job(["phone", "email"], 1980);
  await t.run(ctx => ctx.db.patch(queueId, { retrySources: { email: ["tracerfy"], phone: ["enformion"] } }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/trace/lookup/"))
      return Response.json({ hit: true, persons: [{ first_name: "Jo", last_name: "Example", phones: [phones[0]], emails: ["jo@example.com"] }] });
    if (url.endsWith("/Contact/Enrich"))
      return Response.json({ person: { firstName: "Jo", lastName: "Example", phones: [phones[1]], emails: ["other@example.com"] } });
    if (url.includes("zerobounce.net")) return Response.json({ status: "valid" });
    throw new Error("Unexpected network request");
  }));
  await run();
  const { budget, owner, queue } = await read();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(budget.providers.map(p => p.source)).toEqual(["tracerfy", "enformion", "zerobounce"]);
  expect(budget.usedMicros).toBe(351000);
  expect(owner.emails).toMatchObject([{ email: "jo@example.com", verified: true }]);
  expect(owner.phones).toBeUndefined();
  expect(queue).toMatchObject([{ state: "screening", screen: { source: "enformion", phones: [{ number: phones[1].number }] } }]);
});

test("a rate-limited source retry is never resubmitted by the transport or requeued", async () => {
  vi.stubEnv("TRACERFY_API_KEY", "fixture");
  vi.stubEnv("BATCHDATA_API_KEY", "fixture");
  const { t, queueId, run, read } = await job(["email"], 1980);
  await t.run(ctx => ctx.db.patch(queueId, { retrySources: { email: ["tracerfy"] } }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "slow down" }, { status: 429 })));
  await run();
  const { budget, owner, queue } = await read();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(budget.providers).toMatchObject([{ source: "tracerfy", units: 1 }]);
  expect(owner.enrichment?.email.error).toContain("No automatic retry");
  expect(queue).toEqual([]);
});

test("a new provider still needs approval in the original source snapshot", async () => {
  const { t, queueId, run, read } = await job(["email"], 1980);
  await t.run(ctx => ctx.db.patch(queueId, { retrySources: { email: ["tracerfy"] } }));
  vi.stubEnv("TRACERFY_API_KEY", "fixture");
  await run();
  const { budget, owner, queue } = await read();
  expect(fetch).not.toHaveBeenCalled();
  expect(budget.providers).toEqual([]);
  expect(owner.enrichment?.email.status).toBe("none");
  expect(queue).toEqual([]);
});

test.each(["budget", "snapshot"] as const)("a restricted job with no %s fails closed", async missing => {
  vi.stubEnv("TRACERFY_API_KEY", "fixture");
  const { t, budgetId, queueId, run, read } = await job(["email"], 1980);
  await t.run(async ctx => {
    await ctx.db.patch(queueId, {
      retrySources: { email: ["tracerfy"] }, budgetId: missing === "budget" ? undefined : budgetId,
    });
    if (missing === "snapshot") await ctx.db.patch(budgetId, { lookupSources: undefined });
  });
  await run();
  const { budget, owner, queue } = await read();
  expect(fetch).not.toHaveBeenCalled();
  expect(budget.providers).toEqual([]);
  expect(owner.enrichment?.email.status).toBe("failed");
  expect(queue).toEqual([]);
});

test("practice mode still meters its OpenSOSData exception when there are no live phone adapters", async () => {
  vi.stubEnv("OUTREACH_SIMULATE", "");
  vi.stubEnv("OPENSOSDATA_API_KEY", "fixture");
  vi.stubEnv("SAMPLE_STEP_MS", "0");
  const { t, queueId, read } = await job(["phone", "person"], 0, who.company);
  const { owner: { _id: contactId } } = await read();
  await t.run(ctx => ctx.db.patch(queueId, { unified: undefined }));
  await t.action(internal.skipTrace.trace, { contactId, queueId, fields: ["phone", "person"] });
  const { owner, budget } = await read();
  expect(fetch).not.toHaveBeenCalled();
  expect(budget).toMatchObject({ usedMicros: 0, providers: [{ source: "opensosdata", units: 0, blocked: 1 }] });
  expect(owner.enrichment?.phone.simulated).toBe(true);
});

test("a removed queue row cannot downgrade a delayed lookup to an uncapped call", async () => {
  vi.stubEnv("TRACERFY_API_KEY", "fixture");
  const { t, queueId, read } = await job(["email"], 2000);
  const { owner: { _id: contactId } } = await read();
  await t.run(ctx => ctx.db.delete(queueId));
  await t.action(internal.skipTrace.trace, { contactId, queueId, fields: ["email"], discovery: true, attempt: 1 });
  const { budget } = await read();
  expect(fetch).not.toHaveBeenCalled();
  expect(budget.usedMicros).toBe(0);
});
