import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { mailKey } from "./lib/outreach";
import { CREDIT_WAIT } from "./lib/skipTrace";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const company = "Mesa Ridge Land LLC";
const page = {
  url: "https://mesaridgeland.com/contact",
  title: company,
  text: "Mesa Ridge Land LLC\nMidland, TX\nManaging Member: Dana Reyes\nEmail: info@mesaridgeland.com\nOffice: (432) 555-0184",
};
const exa = "https://mcp.exa.ai/mcp";
const leadMagic = "https://api.leadmagic.io/v1/people/email-finder";

async function fixture(individual = false) {
  vi.useFakeTimers({ now: Date.parse("2026-11-05T15:00:00Z"), toFake: ["Date"] });
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("OUTREACH_SIMULATE", "off");
  for (const key of [
    "TREG_TOKEN", "TREG_API_KEY", "TREG_TEAM_TOKEN", "TX_COMPTROLLER_API_KEY", "Sosdata", "SOSDATA_API_KEY", "OPENSOSDATA_API_KEY",
    "COBALT_API_KEY", "ANTHROPIC_API_KEY", "BATCHDATA_API_KEY", "Tracerfy", "TRACERFY_API_KEY", "ENFORMION_AP_NAME",
    "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "ZEROBOUNCE_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID",
  ]) vi.stubEnv(key, "");

  const queries: string[] = [];
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === leadMagic) return Response.json({ status: "not_found" });
    if (url !== exa) throw new Error("Unexpected provider");
    const { id, method, params } = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} } });
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list") return reply({ tools: [{ name: "web_search_exa", inputSchema: { type: "object" } }] });
    if (method === "tools/call" && params.name === "web_search_exa") {
      queries.push(params.arguments.query);
      return reply({ structuredContent: { results: [page] } });
    }
    throw new Error("Unexpected MCP method");
  });
  vi.stubGlobal("fetch", request);
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "owner@company.example");
  const mailing = { address: "1 HARBOR DR", city: "MIDLAND", state: "TX", zip: "79706" };
  const at = new Date().toISOString();
  const contactId = await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    return ctx.db.insert("outreachContacts", {
      organizationId, key: "owner:fixture", mailing, mail: mailKey(mailing),
      ...(individual ? { name: "Vance Robert" } : { name: company, company }),
      properties: 1, totalValueCents: 0, why: "Land", kinds: ["land"], listIds: [], status: "new", createdAt: at,
    });
  });
  const enrich = (fields: Array<"person" | "phone" | "email"> = ["person", "email"]) =>
    as.mutation(api.outreach.enrich, { organizationId, contactIds: [contactId], fields });
  const read = () => t.run(async (ctx) => (await ctx.db.get(contactId))!);
  const finish = () => t.finishAllScheduledFunctions(() => {});
  return { t, organizationId, contactId, at, userId, enrich, read, finish, request, queries };
}

test("a new company lookup finds the manager and company email in one public search before paid sources", async () => {
  const { t, enrich, read, finish, request, queries } = await fixture();
  vi.stubEnv("COBALT_API_KEY", "test-cobalt");
  vi.stubEnv("LEADMAGIC_API_KEY", "test-leadmagic");
  expect(await enrich()).toMatchObject({ queued: 1, costCents: 0 });
  await finish();
  const owner = await read();
  expect(owner.person).toMatchObject({ name: "Dana Reyes", source: "exa" });
  expect(owner.emails).toMatchObject([{ email: "info@mesaridgeland.com", source: "exa" }]);
  expect(owner.emails?.[0].verified).not.toBe(true);
  expect(owner.phones).toBeUndefined();
  expect(owner.enrichment).toMatchObject({ person: { status: "found", source: "exa" }, email: { status: "found", source: "exa" } });
  expect(queries).toEqual([expect.stringMatching(/mesa ridge land/i)]);
  expect(queries[0]).not.toMatch(/harbor dr/i);
  expect(request.mock.calls.every(([url]) => url === exa)).toBe(true);
  expect(await t.run((ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);
});

test("a public office phone from a single lookup stays private when screening is unavailable", async () => {
  const { t, organizationId, enrich, read, finish, request } = await fixture();
  await enrich(["phone"]);
  await finish();
  const batch = await t.run((ctx) => ctx.db.query("outreachDncBatches").unique());
  expect(batch?.phase).toBe("gathering");
  expect((await read()).phones).toBeUndefined();
  await t.action(internal.outreachDnc.submit, { batchId: batch!._id });
  await finish();
  const owner = await read();
  expect(owner.enrichment?.phone.status).toBe("failed");
  expect(owner.enrichment?.phone.tries?.at(-1)).toMatchObject({ source: "tracerfy-dnc", outcome: "error" });
  expect(owner.phones).toBeUndefined();
  expect(request.mock.calls.every(([url]) => url === exa)).toBe(true);
  expect((await t.run((ctx) => ctx.db.get(organizationId)))?.outreachFreeUsed ?? 0).toBe(0);
  expect(await t.run((ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);
});

test("readiness reports enabled sources without exposing credentials or starting lookups", async () => {
  const { t, organizationId, request, finish } = await fixture();
  const staff = await signUp(t, "operator@company.example", { role: "staff" });
  const readiness = () => t.query(internal.outreach.readiness, {});
  expect(await readiness()).toMatchObject({ freeDiscovery: { exa: true, treg: false } });
  vi.stubEnv("TREG_TOKEN", "private-test-token");
  const ready = await readiness();
  expect(ready.freeDiscovery).toEqual({ exa: true, treg: true });
  const sources = await staff.as.query(api.outreach.sources, { organizationId });
  expect(sources.filter((s) => s.name === "exa" || s.name === "treg")).toMatchObject([
    { name: "exa", connected: true }, { name: "treg", connected: true },
  ]);
  expect(JSON.stringify({ ready, sources })).not.toContain("private-test-token");
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "off");
  expect(await readiness()).toMatchObject({ freeDiscovery: { exa: false, treg: false } });
  await finish();
  expect(await t.run((ctx) => ctx.db.query("outreachQueue").collect())).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});

test.each(["individual", "feature off"])("discovery is skipped for %s", async (scenario) => {
  const { request, enrich, read, finish } = await fixture(scenario === "individual");
  vi.stubEnv("TREG_API_KEY", "test-treg");
  if (scenario === "feature off") vi.stubEnv("OUTREACH_FREE_DISCOVERY", "off");
  expect(await enrich()).toMatchObject({ queued: 1 });
  await finish();
  expect(request).not.toHaveBeenCalled();
  const owner = await read();
  expect(owner.person).toBeUndefined();
  expect(owner.emails).toBeUndefined();
  expect(owner.enrichment?.email.status).not.toBe("running");
});

test.each(["new sources", "credit probe"])("an existing company's %s job cannot start discovery", async (job) => {
  const { t, contactId, at, userId, finish, request, read } = await fixture();
  vi.stubEnv("TREG_TOKEN", "test-treg");
  const credit = job === "credit probe";
  await t.run(async (ctx) => {
    await ctx.db.patch(contactId, {
      person: { name: "Dana Reyes", source: "tx-comptroller" },
      enrichment: {
        person: { status: "found", at, source: "tx-comptroller" },
        phone: { status: "locked" },
        email: {
          status: credit ? "failed" : "none", at, requestedBy: userId,
          tries: credit ? [{ source: "leadmagic", outcome: "skipped", note: CREDIT_WAIT }]
            : ["exa", "treg", "leadmagic"].map((source) => ({ source, outcome: "skipped" as const, note: "Not connected" })),
        },
      },
    });
    if (credit) await ctx.db.insert("sourceCredit", { source: "leadmagic", since: at, note: "out of credit", probeAt: Date.now() });
  });
  if (!credit) expect(await t.mutation(internal.outreach.tryNewSources, { dryRun: true })).toMatchObject({ asked: 0, sources: [] });
  vi.stubEnv("LEADMAGIC_API_KEY", "test-leadmagic");
  const before = await read();
  if (credit) expect(await t.mutation(internal.outreach.probeCreditHolds, {})).toEqual({ probing: 0 });
  else {
    expect(await t.mutation(internal.outreach.tryNewSources, { dryRun: true })).toMatchObject({ asked: 1, sources: ["leadmagic"] });
    expect(await t.mutation(internal.outreach.tryNewSources, {})).toMatchObject({ asked: 0, dryRun: true });
  }
  await finish();
  expect(request).not.toHaveBeenCalled();
  expect(await read()).toEqual(before);
});

test("a rejected keyless search pauses other workers for an hour without creating retries", async () => {
  const { t, enrich, finish, request } = await fixture();
  request.mockResolvedValueOnce(new Response("", { status: 429 }));
  await enrich(["person", "email"]);
  await finish();
  expect(request).toHaveBeenCalledTimes(1);
  expect(await t.query(internal.outreach.exaPaused, {})).toBe(true);
  expect(await t.mutation(internal.outreach.exaSlot, {})).toBe(-1);
  vi.setSystemTime(Date.now() + 3_600_001);
  expect(await t.mutation(internal.outreach.exaSlot, {})).toBe(0);
  expect(await t.mutation(internal.outreach.exaSlot, {})).toBe(1000);
  expect(await t.run((ctx) => ctx.db.query("outreachQueue").collect())).toEqual([]);
});
