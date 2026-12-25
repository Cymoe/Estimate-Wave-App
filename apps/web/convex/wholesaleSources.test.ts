// The wholesale lists' owners get every source, as investors do, when the platform's owner asks.
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { fullPlan } from "./lib/ownerSearch";
import { setup, signUp } from "./test.setup";

const property = { address: "500 Rental Avenue", useCode: "A1" };
const person = (first: string, email: string) => ({ first_name: first, last_name: "Reyes", mailing_address: { street: "10 Test Street", city: "Midland", state: "TX", zip: "79701" }, phones: [], emails: [{ email }] });
const unclear = { hit: true, credits_deducted: 5, persons: [person("Pat", "pat@fixture.example"), person("Lee", "lee@fixture.example")] };
const skipmatchCsv = "FirstName,LastName,Phone1,Phone1Type,Phone2,Email1,HitFlag,Match type,Owner Name Check,More emails\n";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Kind = "wholesale" | "land";
async function world({ owner = true, name = "REYES DANA", kinds = ["wholesale"] as Kind[] } = {}) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  for (const key of ["TREG_TOKEN", "TREG_API_KEY", "TREG_TEAM_TOKEN", "TX_COMPTROLLER_API_KEY", "Sosdata", "SOSDATA_API_KEY", "OPENSOSDATA_API_KEY",
    "COBALT_API_KEY", "ANTHROPIC_API_KEY", "BATCHDATA_API_KEY", "Tracerfy", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY",
    "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "LEADOCEAN_FREE_API_KEY", "OUTREACH_LEADOCEAN_LIST_ID"]) vi.stubEnv(key, "");
  vi.stubEnv("OUTREACH_SIMULATE", "off");
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("MAILBOX_KEY", btoa("z".repeat(32)));
  vi.stubEnv("ZEROBOUNCE_API_KEY", "mock-key");
  vi.stubEnv("TRACERFY_API_KEY", "mock-tracerfy");
  vi.stubEnv("USASKIPS_API_KEY", "usk_synthetic");
  vi.stubEnv("OUTREACH_USASKIPS_ENABLED", "true");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, zerobounce: 10_000, tracerfy: 100_000 }));
  vi.stubEnv("SKIPMATCH_API_KEY", "sm_live_synthetic");
  const order: string[] = [];
  const answers = { tracerfy: unclear as unknown, skipmatch: "Dana,Reyes,,,,,MISS,,,\n" };
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    const to = String(url);
    if (to.includes("zerobounce")) return Response.json({ status: "valid" });
    if (to.includes("tracerfy")) { order.push("tracerfy"); return Response.json(answers.tracerfy); }
    if (to.startsWith("https://usaskips.com/")) { order.push("usaskips"); return Response.json({ found: false, credits_charged: 0 }); }
    if (to.startsWith("https://skipmatch.com/")) {
      if (to.endsWith("/searches")) { order.push("skipmatch"); return Response.json({ order_id: "11111111-2222-4333-8444-555555555555", status: "queued", reserved_cents: 10 }, { status: 202 }); }
      if (to.endsWith("/download")) return Response.json({ url: "https://files.fixture.example/results.csv", expires_in_seconds: 300 });
      return Response.json({ status: "delivered", captured_cents: answers.skipmatch.includes("MISS") ? 0 : 10 });
    }
    if (to.startsWith("https://files.fixture.example/")) return new Response(skipmatchCsv + answers.skipmatch);
    if (to !== "https://mcp.exa.ai/mcp") return new Response("limited", { status: 429 });
    const { id, method, params } = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} } });
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list") return reply({ tools: [{ name: "web_search_exa", inputSchema: { type: "object" } }] });
    vi.setSystemTime(Date.now() + 1001);
    return reply({ structuredContent: { results: [] } });
  }));
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "operator@fixture.example");
  const at = new Date().toISOString();
  const { listId, contactId } = await t.run(async ctx => {
    await ctx.db.patch(userId, { role: owner ? "super_admin" : "staff" } as never);
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at, walletBalanceCents: 100_000 });
    const listId = await ctx.db.insert("outreachLists", { organizationId, title: "Pre-foreclosure", definition: { county: "Midland", who: "wholesale", wholesale: "pre_foreclosure" },
      createdAt: at, createdBy: userId, rowCount: 1, done: 0, truncated: false });
    const parcelId = await ctx.db.insert("parcels", { cadId: "R1", county: "Midland", owner: name, siteAddress: property.address, mailing: {}, useCode: "A1", addressKey: "500 RENTAL AVE", ownerOccupied: false, companyOwned: false, importedAt: at });
    const contactId = await ctx.db.insert("outreachContacts", { organizationId, key: "first", name,
      mailing: { address: "10 Test Street", city: "Midland", state: "TX", zip: "79701" }, property: { ...property, parcelId }, properties: 2, totalValueCents: 0, why: "Pre-foreclosure",
      kinds, listIds: [listId], status: "new", createdAt: at,
      enrichment: { person: { status: "locked" }, phone: { status: "locked" }, email: { status: "locked" } } } as never);
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    return { listId, contactId };
  });
  const find = async (runKey: string, sources?: string[]) => {
    vi.setSystemTime(Date.now() + 60_000);
    await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [contactId], bulk: true, fields: ["email"], providerBudget: { runKey, capCents: 100 },
      ...(sources && { sourceRetries: [{ contactId, email: sources }] }) });
    const pulse = setInterval(() => vi.advanceTimersByTime(1_000), 2);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
    return (await t.run(ctx => ctx.db.get(contactId)))!;
  };
  const kindsAre = (next: Kind[]) => t.run(ctx => ctx.db.patch(contactId, { kinds: next }));
  const offered = async () => (await as.query(api.outreach.contactsPage, { organizationId })).rows[0].enrichment.email.retrySources;
  return { answers, order, find, offered, kindsAre };
}

test("every source gets its turn, once each, and an unclear answer is shown with its label", async () => {
  const w = await world();
  const c = await w.find("first");
  expect(w.order).toEqual(["usaskips", "tracerfy", "skipmatch"]);
  expect(c.emails?.length).toBeGreaterThan(0);
  expect(c.emails?.every(e => e.source === "tracerfy" && !!e.marked)).toBe(true);
});

test("an unclear answer from an ordinary lookup is opened again, not bought again", async () => {
  // Any other kind of list still gets the ordinary lookup: what these owners had before.
  const w = await world({ kinds: ["land"] });
  const before = await w.find("before");
  expect(before.emails ?? []).toEqual([]);
  expect(before.enrichment?.email.status).toBe("failed");
  expect(w.order).toEqual(["tracerfy"]);
  await w.kindsAre(["wholesale"]);
  const c = await w.find("after");
  expect(w.order).toEqual(["tracerfy", "usaskips", "skipmatch"]);
  expect(c.emails?.[0]).toMatchObject({ source: "tracerfy", marked: expect.any(String) });
});

test("an owner nobody found is offered the sources that were passed over, once", async () => {
  const w = await world({ kinds: ["land"] });
  w.answers.tracerfy = { hit: false, persons: [], credits_deducted: 0 };
  expect((await w.find("before")).enrichment?.email.status).toBe("none");
  expect(await w.offered()).toBeUndefined();
  await w.kindsAre(["wholesale"]);
  const offered = await w.offered();
  expect(offered).toEqual(expect.arrayContaining(["usaskips", "skipmatch"]));
  expect(offered).not.toContain("tracerfy");
  await w.find("after", offered);
  expect(w.order).toEqual(["tracerfy", "usaskips", "skipmatch"]);
  expect(await w.offered()).toBeUndefined();
});

test("another staff member's lookup is the ordinary one", async () => {
  const w = await world({ owner: false });
  const c = await w.find("first");
  expect(w.order).toEqual(["tracerfy"]);
  expect(c.emails ?? []).toEqual([]);
});

test.each([
  ["REYES DANA", undefined, ["wholesale"], true, true],
  ["REYES DANA", undefined, ["wholesale"], false, false],
  ["MESA COPPER LLC", "MESA COPPER LLC", ["wholesale"], true, true],
  ["REYES HEIRS", undefined, ["wholesale"], true, false],
  ["REYES DANA", undefined, ["land"], true, false],
  ["REYES HEIRS", undefined, ["investor"], false, true],
] as const)("who gets every source: %s %s %s, owner asking %s", (name, company, kinds, atCost, expected) => {
  expect(fullPlan({ name, company, kinds: [...kinds] }, atCost)).toBe(expected);
});
