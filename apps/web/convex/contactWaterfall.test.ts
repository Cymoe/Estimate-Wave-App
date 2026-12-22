import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { contactWaterfall, mailboxChecks } from "./lib/contactWaterfall";
import type { Field, Vendor, Found } from "./lib/skipTrace";
import { setup, signUp } from "./test.setup";

const person = { name: "Dana Reyes", source: "roll" };
const email = { email: "dreyes@mesaridge.com", source: "exa" };
const phone = { number: "4325550147", source: "exa", type: "unknown" as const };
const company = "Mesa Ridge LLC";
const mailing = { address: "42 MAIN STREET", city: "Midland", state: "TX", zip: "79701" };
const input = { name: company, company, mailing, person };
const current = async () => true;
const freeCheck = vi.fn(async () => ({ verdict: "valid" as const, provider: "reoon" as const }));
const verifier = { name: "zerobounce", connected: true, verify: vi.fn(async () => "valid" as const) };
const paid = vi.fn(async () => ({ phones: [{ ...phone, source: "paid" }], emails: [{ ...email, source: "paid" }] }));
const lookup: Vendor = { name: "paid", connected: true, fields: ["email", "phone"], trace: paid };
const options = {
  input,
  current,
  fields: ["email", "phone"] as Field[],
  vendors: [lookup],
  freeCheck,
  verifier,
  bulkDnc: true,
  linked: async (): Promise<Found> => ({}),
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.useRealTimers();
});

test("a free phone stops phone tracing even when the paid mailbox vendor also returns a number", async () => {
  const linked = vi.fn(async () => ({ phones: [phone] }));
  const ocean = vi.fn(async () => ({}));
  const results = await contactWaterfall({ ...options, linked, ocean });
  expect(ocean).toHaveBeenCalledWith(input, { email: true, phone: false, person: false });
  expect(paid).toHaveBeenCalledTimes(1);
  expect(ocean.mock.invocationCallOrder[0]).toBeLessThan(paid.mock.invocationCallOrder[0]);
  expect(results.find((o) => o.field === "phone")).toMatchObject({ source: "linked", found: { phones: [phone] } });
  expect(results.find((o) => o.field === "email")).toMatchObject({
    source: "paid",
    found: { emails: [{ verified: true }] },
  });
  expect(verifier.verify).not.toHaveBeenCalled();
});

test("one paid request can resolve both remaining fields after discovery", async () => {
  const r = await contactWaterfall(options);
  expect(paid).toHaveBeenCalledTimes(1);
  expect(r.map((o) => o.source)).toEqual(["paid", "paid"]);
});

test("one existing shared phone, one public email and no paid lookups or LeadOcean", async () => {
  const ocean = vi.fn(async () => ({}));
  const r = await contactWaterfall({
    ...options,
    ocean,
    reuse: async (f) => (f === "phone" ? { found: { phones: [phone] }, note: "sister" } : undefined),
    linked: async (_, needs) => {
      expect(needs.phone).toBe(false);
      return { emails: [email] };
    },
  });
  expect(r.find((o) => o.field === "phone")?.source).toBe("shared");
  expect(r.find((o) => o.field === "email")?.found.emails?.[0].verified).toBe(true);
  expect(ocean).not.toHaveBeenCalled();
  expect(paid).not.toHaveBeenCalled();
  expect(verifier.verify).not.toHaveBeenCalled();
});

test("a manager found by registry gets a person search before paid contact tracing", async () => {
  const registry: Vendor = { name: "registry", fields: ["person"], connected: true, trace: async () => ({ person }) };
  const results = await contactWaterfall({
    ...options,
    input: { ...input, person: undefined },
    fields: ["person", "email", "phone"],
    vendors: [registry, lookup],
    linked: async (who) => (who.person ? { phones: [phone], emails: [email] } : {}),
  });
  expect(paid).not.toHaveBeenCalled();
  expect(results.every((o) => o.source)).toBe(true);
});

test("LeadOcean can fill an email-only gap without a phone request or any paid search", async () => {
  const ocean = vi.fn(async () => ({ emails: [email], phones: [phone] }));
  const results = await contactWaterfall({ ...options, fields: ["email"], ocean });
  expect(ocean).toHaveBeenCalledWith(input, { email: true, phone: false, person: false });
  expect(results).toMatchObject([{ field: "email", source: "leadocean", found: { emails: [{ verified: true }] } }]);
  expect(results[0].found.phones).toBeUndefined();
  expect(paid).not.toHaveBeenCalled();
});

test("when free verification is exhausted, a single paid check of a duplicate precedes any paid search", async () => {
  const check = vi.fn(async () => ({ verdict: "pause" as const }));
  const r = await contactWaterfall({
    ...options,
    fields: ["email"],
    freeCheck: check,
    linked: async () => ({ emails: [email] }),
    ocean: async () => ({ emails: [email] }),
  });
  expect(check).toHaveBeenCalledTimes(1);
  expect(verifier.verify).toHaveBeenCalledTimes(1);
  expect(r[0].found.emails?.[0].verified).toBe(true);
  expect(paid).not.toHaveBeenCalled();
});

test.each(["invalid", "unsure"] as const)("never spend a verification credit to overturn %s", async (verdict) => {
  const checks = mailboxChecks(async () => ({ verdict }), verifier, current);
  expect(await checks.check([email], true, true)).toEqual([]);
  expect(verifier.verify).not.toHaveBeenCalled();
});

test("a stale request cannot roll into a paid lookup", async () => {
  let live = true;
  await expect(
    contactWaterfall({
      ...options,
      current: async () => live,
      linked: async () => {
        live = false;
        return {};
      },
    }),
  ).rejects.toThrow(/no longer active/);
  expect(paid).not.toHaveBeenCalled();
});

async function fixture() {
  vi.useFakeTimers({ now: Date.parse("2026-11-05T15:00:00Z"), toFake: ["Date"] });
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("OUTREACH_FREE_EMAIL_ACCOUNTS", "emailvalidation");
  vi.stubEnv("EMAIL_VALIDATION_FREE_API_KEY", "synthetic");
  vi.stubEnv("ZEROBOUNCE_API_KEY", "never-use");
  vi.stubEnv("LEADMAGIC_API_KEY", "never-use");
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "https://api.email-validation.org/v1/credits")
      return Response.json({ debt: 0, pending: 0, balance: 5, lots: [{ remaining: 5 }] });
    if (url === "https://api.email-validation.org/v1/validate")
      return Response.json({
        email: email.email,
        status: "valid",
        action: "send",
        reason: "accepted",
        catch_all_domain: false,
        disposable: false,
        mx_found: true,
      });
    if (url !== "https://mcp.exa.ai/mcp") throw new Error("Unexpected provider");
    const { id, method, params } = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} } });
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list") return reply({ tools: [{ name: "web_search_exa", inputSchema: { type: "object" } }] });
    return reply({
      structuredContent: {
        results: [
          {
            url: "https://directory.test/person",
            title: "Dana Reyes",
            text: "Dana Reyes lives at 42 MAIN ST Midland TX 79701. Phone 432 555 0147. Email dreyes@mesaridge.com",
          },
        ],
      },
    });
  });
  vi.stubGlobal("fetch", request);
  const t = setup();
  const { as, userId, organizationId } = await signUp(t, "admin@local.example");
  const at = new Date().toISOString();
  const rows = await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    const list = {
      organizationId,
      createdBy: userId,
      title: "Investors",
      definition: { who: "investor" as const, county: "Midland" },
      rowCount: 1,
      done: 0,
      truncated: false,
      createdAt: at,
    };
    const listId = await ctx.db.insert("outreachLists", list);
    const other = await ctx.db.insert("outreachLists", { ...list, title: "Land" });
    const contactId = await ctx.db.insert("outreachContacts", {
      organizationId,
      key: "synthetic",
      name: "REYES DANA",
      mailing,
      properties: 5,
      totalValueCents: 0,
      why: "Investor",
      kinds: ["investor"],
      listIds: [listId],
      status: "new",
      createdAt: at,
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    return { listId, contactId, other };
  });
  const args = { organizationId, listId: rows.listId, contactIds: [rows.contactId] };
  const read = () => t.run((ctx) => ctx.db.get(rows.contactId));
  return { ...rows, t, as, read, args, request, at };
}

test("the actual Find queue handles an individual on a mixed list, saves verified email and holds the phone for DNC", async () => {
  const { t, as, args, read, request } = await fixture();
  expect(await as.mutation(api.outreach.enrich, args)).toMatchObject({ queued: 1 });
  await t.finishAllScheduledFunctions(() => {});
  const c = await read();
  expect(c?.enrichment?.email).toMatchObject({ status: "found", source: "linked" });
  expect(c?.emails).toMatchObject([{ email: email.email, verified: true }]);
  expect(c?.phones).toBeUndefined();
  const [row] = await t.run((ctx) => ctx.db.query("outreachQueue").collect());
  expect(row).toMatchObject({ state: "screening", fields: ["phone"], screen: { source: "linked" } });
  expect(request.mock.calls.map(([url]) => new URL(url).hostname)).toEqual([
    "mcp.exa.ai",
    "mcp.exa.ai",
    "mcp.exa.ai",
    "mcp.exa.ai",
    "api.email-validation.org",
    "api.email-validation.org",
  ]);
  expect(await t.run((ctx) => ctx.db.query("outreachFreePasses").collect())).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);
});

test("an email-only request in All contacts preserves the saved phone and never queues DNC", async () => {
  const { t, as, args, read, contactId, at } = await fixture();
  await t.run((ctx) =>
    ctx.db.patch(contactId, {
      phones: [phone],
      enrichment: { phone: { status: "found", at }, person: { status: "locked" }, email: { status: "locked" } },
    }),
  );
  await as.mutation(api.outreach.enrich, { ...args, listId: null, fields: ["email"] });
  await t.finishAllScheduledFunctions(() => {});
  expect((await read())?.phones).toEqual([phone]);
  expect((await read())?.emails?.[0].verified).toBe(true);
  expect(await t.run((ctx) => ctx.db.query("outreachQueue").collect())).toEqual([]);
});

test("a mismatched list is rejected before any work or credit reservation", async () => {
  const { as, args, other, request, t } = await fixture();
  await expect(as.mutation(api.outreach.enrich, { ...args, listId: other })).rejects.toThrow(/left the list/);
  expect(await t.run((ctx) => ctx.db.query("outreachQueue").collect())).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});

test("an invalid address is a miss and the next eligible source can answer", async () => {
  const alternative = { ...email, email: "officer@mesaridge.com" };
  const fallback = vi.fn(async () => ({ emails: [alternative] }));
  const r = await contactWaterfall({
    ...options,
    fields: ["email"],
    freeCheck: async (address) => ({ verdict: address === email.email ? "invalid" : "valid" }),
    vendors: [lookup, { ...lookup, name: "fallback", trace: fallback }],
  });
  expect(r[0].source).toBe("fallback");
  expect(r[0].found.emails).toMatchObject([{ ...alternative, verified: true }]);
  expect(verifier.verify).not.toHaveBeenCalled();
});

test("manual retry respects the selected list and an unrelated paused land pass is untouched", async () => {
  const { as, t, at, contactId, other, args, request } = await fixture();
  const ops = await signUp(t, "ops@local.example", { role: "staff" });
  const { organizationId, listId } = args;
  const pausedId = await t.run(async (ctx) => {
    const enrichment = {
      phone: { status: "failed" as const, at },
      email: { status: "locked" as const },
      person: { status: "locked" as const },
    };
    await ctx.db.patch(contactId, { enrichment });
    // A duplicate membership must never double the preview or a provider request.
    await ctx.db.insert("outreachMembers", { listId, contactId, organizationId });
    const id = await ctx.db.insert("outreachContacts", {
      name: "LAND OWNER",
      organizationId,
      key: "other",
      mailing,
      properties: 1,
      totalValueCents: 0,
      why: "Land",
      kinds: ["land"],
      listIds: [other],
      status: "new",
      createdAt: at,
      enrichment,
    });
    await ctx.db.insert("outreachMembers", { listId: other, contactId: id, organizationId });
    return id;
  });
  const passId = await as.mutation(api.freePass.start, {
    organizationId,
    contactIds: [pausedId],
    title: "Synthetic land",
  });
  await as.mutation(api.freePass.control, { organizationId, passId, generation: 0, action: "stop" });
  const prior = await t.run((ctx) => ctx.db.get(passId));
  const review = (scope?: typeof listId) =>
    ops.as.mutation(api.outreach.retryFailed, { organizationId, listId: scope, dryRun: true });
  expect((await review(listId)).asked).toBe(1);
  expect((await review(other)).asked).toBe(0);
  expect((await review()).asked).toBe(1);
  await t.finishAllScheduledFunctions(() => {});
  expect(await t.run((ctx) => ctx.db.get(passId))).toEqual(prior);
  expect(await t.run((ctx) => ctx.db.query("outreachQueue").collect())).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});
