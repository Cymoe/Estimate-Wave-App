// Every list's owners get every source, as investors do, when the platform's owner asks.
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { fullPlan } from "./lib/ownerSearch";
import { personalRequest } from "./lib/personalSources";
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

type Kind = "wholesale" | "land" | "custom" | "commercial" | "commercial_seller" | "investor";
type Extra = { key?: string; company?: string; person?: { name: string; title: string; source: string }; mailing?: Record<string, string> };
async function world({ owner = true, name = "REYES DANA", kinds = ["wholesale"] as Kind[], extra = {} as Extra } = {}) {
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
  const sent: Record<string, Record<string, unknown>> = {};
  const answers = { tracerfy: unclear as unknown, usaskips: { found: false, credits_charged: 0 } as unknown, skipmatch: "Dana,Reyes,,,,,MISS,,,\n" };
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    const to = String(url);
    if (to.includes("zerobounce")) return Response.json({ status: "valid" });
    if (to.includes("tracerfy")) { order.push("tracerfy"); sent.tracerfy = JSON.parse(String(init?.body)); return Response.json(answers.tracerfy); }
    if (to.includes("enformion")) { order.push("enformion"); return Response.json({ isError: false, message: "", error: { inputErrors: [], warnings: [] } }); }
    if (to.startsWith("https://usaskips.com/")) { order.push("usaskips"); sent.usaskips = JSON.parse(String(init?.body)); return Response.json(answers.usaskips); }
    if (to.startsWith("https://skipmatch.com/")) {
      if (to.endsWith("/searches")) { order.push("skipmatch"); sent.skipmatch = JSON.parse(String(init?.body)).record; return Response.json({ order_id: "11111111-2222-4333-8444-555555555555", status: "queued", reserved_cents: 10 }, { status: 202 }); }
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
      kinds, listIds: [listId], status: "new", createdAt: at, ...extra,
      enrichment: { person: { status: extra.person ? "found" : "locked" }, phone: { status: "locked" }, email: { status: "locked" } } } as never);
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
  return { t, organizationId, contactId, answers, order, sent, find, offered, kindsAre };
}

test("every source gets its turn, once each, and an unclear answer is shown with its label", async () => {
  const w = await world();
  const c = await w.find("first");
  expect(w.order).toEqual(["usaskips", "tracerfy", "skipmatch"]);
  expect(c.emails?.length).toBeGreaterThan(0);
  expect(c.emails?.every(e => e.source === "tracerfy" && !!e.marked)).toBe(true);
});

test("an unclear answer from an ordinary lookup is opened again, not bought again", async () => {
  // An imported person still gets the ordinary lookup: what every owner here had before.
  const w = await world({ kinds: ["custom"] });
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
  const w = await world({ kinds: ["custom"] });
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

const nobody = { hit: false, persons: [], credits_deducted: 0 };

test.each(["land", "commercial_seller"] as const)("an owner on any other list gets every source too: %s", async kind => {
  const w = await world({ kinds: [kind], extra: kind === "commercial_seller" ? { key: "seller:REYES DANA" } : {} });
  w.answers.tracerfy = nobody;
  await w.find("first");
  expect(w.order).toEqual(["usaskips", "tracerfy", "skipmatch"]);
  // Someone else lives at a home a past owner sold.
  expect("PropertyAddress" in w.sent.skipmatch).toBe(kind === "land");
});

test("of a couple, the first person named is searched", async () => {
  const w = await world({ name: "REYES DANA M & JORDAN" });
  w.answers.tracerfy = nobody;
  w.answers.skipmatch = "Dana,Reyes,,,,dana@fixture.example,HIT,Name match,,\n";
  const c = await w.find("first");
  expect(w.sent.usaskips).toMatchObject({ first_name: "DANA", last_name: "REYES" });
  expect(w.sent.skipmatch).toMatchObject({ FirstName: "DANA", LastName: "REYES" });
  expect(c.emails).toMatchObject([{ email: "dana@fixture.example", source: "skipmatch" }]);
  expect(c.emails?.[0].marked).toBeUndefined();
});

const trace = (name: string) => ({ found: true, credits_charged: 1, name, current_address: "10 Test Street, Midland, TX 79701", phones: [], emails: ["dana@fixture.example"] });
test.each([
  ["Dana Reyes Jr", undefined], ["Dana Reyes Sr", expect.any(String)], ["Dana Reyes", expect.any(String)],
])("a Jr is only sure when the answer says so: %s", async (name, marked) => {
  const w = await world({ name: "REYES DANA JR" });
  w.answers.tracerfy = nobody;
  w.answers.usaskips = trace(name);
  const c = await w.find("first");
  expect(w.sent.usaskips).toMatchObject({ first_name: "DANA", last_name: "REYES" });
  expect(c.emails).toHaveLength(1);
  expect(c.emails?.[0].marked).toEqual(marked);
});

test("Skipmatch never says Jr or Sr, so its answer about one is labeled", async () => {
  const w = await world({ name: "REYES DANA JR" });
  w.answers.tracerfy = nobody;
  w.answers.skipmatch = "Dana,Reyes,,,,dana@fixture.example,HIT,Name match,,\n";
  expect((await w.find("first")).emails).toMatchObject([{ email: "dana@fixture.example", marked: "may be someone else" }]);
});

test("someone else's lookup of a couple on an investor list asks nobody new", async () => {
  const w = await world({ owner: false, name: "REYES DANA & JORDAN", kinds: ["investor"] });
  w.answers.tracerfy = nobody;
  await w.find("first");
  expect(w.order).toEqual(["tracerfy"]);
});

test("a couple some sources couldn't read is offered those, once", async () => {
  const w = await world({ name: "REYES DANA & JORDAN", kinds: ["investor"] });
  w.answers.tracerfy = nobody;
  await w.find("first");
  expect(await w.offered()).toBeUndefined();
  const note: Record<string, string> = { usaskips: "Requires a named individual with a supported street and ZIP", skipmatch: "Needs a full name and an address" };
  await w.t.run(async ctx => {
    const c = (await ctx.db.get(w.contactId))!;
    const email = c.enrichment!.email;
    await ctx.db.patch(w.contactId, { enrichment: { ...c.enrichment!, email: { ...email, tries: email.tries?.map(t => note[t.source] ? { source: t.source, outcome: "skipped" as const, note: note[t.source] } : t) } } });
  });
  const offered = await w.offered();
  expect(offered?.sort()).toEqual(["skipmatch", "usaskips"]);
  await w.find("second", offered);
  expect(await w.offered()).toBeUndefined();
  expect(w.order.filter(s => s === "tracerfy")).toHaveLength(1);
});

test("off the investor lists, an officer with no home address is still asked about at the company's", async () => {
  const w = await world({ name: "Mesa Copper LLC", kinds: ["commercial"], extra: { company: "Mesa Copper LLC", person: { name: "Dana Reyes", title: "Manager", source: "tx-comptroller" } } });
  w.answers.tracerfy = nobody;
  await w.find("first");
  expect(w.order).toEqual(["tracerfy", "skipmatch"]);
});

test.each([
  ["REYES DANA", undefined, ["wholesale"], true, true],
  ["REYES DANA", undefined, ["land"], true, true],
  ["REYES DANA", undefined, ["land"], false, false],
  ["REYES DANA", undefined, ["custom"], true, false],
  ["DANA REYES", undefined, ["realtor"], true, false],
  ["REYES DANA & JORDAN", undefined, ["land"], true, true],
  ["MESA COPPER LLC", "MESA COPPER LLC", ["commercial"], true, true],
  ["REYES HEIRS", undefined, ["wholesale"], true, false],
  ["REYES HEIRS", undefined, ["investor"], false, true],
] as const)("who gets every source: %s %s %s, owner asking %s", (name, company, kinds, atCost, expected) => {
  expect(fullPlan({ name, company, kinds: [...kinds] }, atCost)).toBe(expected);
});

test.each([
  ["REYES DANA & JORDAN", "DANA REYES"], ["REYES DANA M & COLE JORDAN", "DANA REYES"], ["REYES DANA ETUX JORDAN", "DANA REYES"], ["REYES DANA AND JORDAN", "DANA REYES"],
  ["REYES DANA, JR", "DANA REYES"], ["REYES JR DANA", "DANA REYES"], ["REYES DANA III & JORDAN", "DANA REYES"],
  ["REYES & COLE", undefined], ["REYES DANA ET AL", undefined], ["REYES DANA / JORDAN", undefined], ["REYES JR", undefined],
])("%s is searched as %s", (name, expected) => {
  const asked = personalRequest("usaskips", { name, mailing: { address: "10 Test Street", city: "Midland", state: "TX", zip: "79701" } });
  expect(asked && asked.first + " " + asked.last).toBe(expected);
});

test("an EnformionGO search that finds nobody says so and costs nothing", async () => {
  const w = await world();
  vi.stubEnv("ENFORMION_AP_NAME", "fixture");
  vi.stubEnv("ENFORMION_AP_PASSWORD", "fixture");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, zerobounce: 10_000, tracerfy: 100_000, enformion: 250_000 }));
  w.answers.tracerfy = nobody;
  const c = await w.find("first");
  expect(w.order).toEqual(["usaskips", "tracerfy", "enformion", "skipmatch"]);
  expect(c.enrichment?.email.status).toBe("none");
  expect(c.enrichment?.email.tries).toContainEqual({ source: "enformion", outcome: "miss", note: "No match" });
  const budget = await w.t.run(ctx => ctx.db.query("outreachBudgets").first());
  const spent = budget?.providers.find(p => p.source === "enformion");
  expect(spent).toMatchObject({ units: 1, usedMicros: 250_000, freeMicros: 250_000 });
});
