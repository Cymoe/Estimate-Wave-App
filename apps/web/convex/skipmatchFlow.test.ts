import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { openBudget } from "./outreachCosts";
import { skipmatchFetch } from "./lib/skipmatch";
import { mismatched } from "./lib/lookupReceipt";
import { setup, signUp } from "./test.setup";

const base = "https://skipmatch.com/api/v1";
const file = "https://files.fixture.example/results.csv?token=signed";
const order = "11111111-2222-4333-8444-555555555555";
const key = "sm_live_synthetic";
const header = "FirstName,LastName,Phone1,Phone1Type,Phone2,Email1,HitFlag,Match type,Owner Name Check,More emails\n";
const csv = {
  hit: header + 'Dana,Reyes,4325550100,Mobile,,dana@fixture.example,HIT,Name match,,"second@fixture.example|third@fixture.example"\n',
  other: header + "Dana,Reyes,4325550100,Mobile,,pat@fixture.example,HIT,Owner at address,Owner name differs from your list - verify before outreach,\n",
  doubt: header + "Dana,Reyes,4325550100,Mobile,,pat@fixture.example,HIT,Address match,,\n",
  miss: header + "Dana,Reyes,,,,,MISS,,,\n",
};
const property = { address: "500 Rental Avenue", city: "Midland", state: "TX" };

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Sent = { path: string; auth: string | null; idem: string | null; body?: { record: Record<string, string>; max_charge_cents: number } };
/** Skipmatch, as its documentation describes it. Orders are remembered by key. */
function vendor() {
  const state = { csv: csv.hit, cents: 10, status: 202, slow: false, sent: [] as Sent[], orders: new Set<string>() };
  const send = async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    state.sent.push({ path: url.replace(base, ""), auth: headers.get("Authorization"), idem: headers.get("Idempotency-Key"), ...(body && { body }) });
    if (url === base + "/searches") {
      if (state.status !== 202) return Response.json({ error: { code: "refused" } }, { status: state.status });
      state.orders.add(headers.get("Idempotency-Key")!);
      return Response.json({ order_id: order, status: "queued", reserved_cents: 10 }, { status: 202 });
    }
    if (url === `${base}/orders/${order}`) return Response.json(state.slow ? { status: "processing" } : { status: "delivered", captured_cents: state.cents });
    if (url === `${base}/orders/${order}/download`) return Response.json({ url: file, expires_in_seconds: 300 });
    if (url === file) return new Response(state.csv);
    throw Error("Unexpected provider");
  };
  return { state, send };
}

const ask = (v: ReturnType<typeof vendor>, deadline = Date.now() + 60_000) => skipmatchFetch({
  key, deadline, turn: async () => 0, wait: async () => {}, send: (url, init) => v.send(String(url), init),
})("", { method: "POST", body: JSON.stringify({ first: "Dana", last: "Reyes", property }) });

test("one search is ordered once, read, and never sends the key to the file link", async () => {
  const v = vendor();
  const reply = await ask(v);
  expect(await reply.json()).toEqual({
    found: true, charged_cents: 10, match_type: "Name match", name_check: "",
    phones: [{ number: "4325550100", type: "Mobile" }], emails: ["dana@fixture.example", "second@fixture.example", "third@fixture.example"],
  });
  expect(v.state.sent[0].body).toEqual({ max_charge_cents: 10, record: {
    FirstName: "Dana", LastName: "Reyes", PropertyAddress: "500 Rental Avenue", PropertyCity: "Midland", PropertyState: "TX" } });
  expect(v.state.sent.at(-1)).toMatchObject({ path: file, auth: null });
  expect(v.state.sent.slice(0, -1).every(s => s.auth === "Bearer " + key)).toBe(true);
  await ask(v);
  expect(v.state.orders.size).toBe(1);
  expect([...v.state.orders][0]).toMatch(/^webbleads-[A-Za-z0-9_-]+$/);
});

test.each([402, 403, 409])("a refusal orders nothing, %s", async status => {
  const v = vendor();
  v.state.status = status;
  expect((await ask(v)).status).toBe(status);
  expect(v.state.sent).toHaveLength(1);
});

test("an order still open at the deadline, or an unreadable file, is left for the next Find", async () => {
  const v = vendor();
  v.state.slow = true;
  expect((await ask(v, Date.now() + 1_000)).status).toBe(504);
  v.state.slow = false;
  v.state.csv = "<html>";
  expect((await ask(v)).status).toBe(504);
  expect(v.state.orders.size).toBe(1);
});

test.each([["other", "listed under another name, may be someone else"], ["doubt", "may be someone else"]] as const)(
  "an unsure answer is labeled, %s", async (mode, marked) => {
    const v = vendor();
    v.state.csv = csv[mode];
    const found = mismatched("skipmatch", { name: "Dana Reyes", mailing: {} }, await (await ask(v)).text());
    expect(found.phones).toMatchObject([{ number: "4325550100", source: "skipmatch", marked }]);
    expect(found.emails).toMatchObject([{ email: "pat@fixture.example", marked }]);
  });

const officer = { name: "Dana Reyes", title: "Manager", source: "tx-comptroller", address: "Midland, TX" };
async function world(owner = true, person: typeof officer = officer) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  for (const name of ["TREG_TOKEN", "TREG_API_KEY", "TREG_TEAM_TOKEN", "TX_COMPTROLLER_API_KEY", "Sosdata", "SOSDATA_API_KEY", "OPENSOSDATA_API_KEY",
    "COBALT_API_KEY", "ANTHROPIC_API_KEY", "BATCHDATA_API_KEY", "Tracerfy", "TRACERFY_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY",
    "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "LEADOCEAN_FREE_API_KEY", "OUTREACH_LEADOCEAN_LIST_ID"]) vi.stubEnv(name, "");
  vi.stubEnv("OUTREACH_SIMULATE", "off");
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("MAILBOX_KEY", btoa("z".repeat(32)));
  vi.stubEnv("ZEROBOUNCE_API_KEY", "mock-key");
  vi.stubEnv("USASKIPS_API_KEY", "usk_synthetic");
  vi.stubEnv("OUTREACH_USASKIPS_ENABLED", "true");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, zerobounce: 10_000 }));
  vi.stubEnv("SKIPMATCH_API_KEY", key);
  const v = vendor();
  const order: string[] = [];
  const free = { limited: false };
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    const to = String(url);
    if (to.includes("zerobounce")) return Response.json({ status: "valid" });
    if (to.startsWith("https://usaskips.com/")) { order.push("usaskips"); return Response.json({ found: false, credits_charged: 0 }); }
    if (to.startsWith("https://skipmatch.com/") || to === file) { if (to.endsWith("/searches")) order.push("skipmatch"); return v.send(to, init); }
    if (to !== "https://mcp.exa.ai/mcp" || free.limited) return new Response("limited", { status: 429 });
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
    if (owner) await ctx.db.patch(userId, { role: "super_admin" });
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    const listId = await ctx.db.insert("outreachLists", { organizationId, title: "Investors", definition: { county: "Midland", who: "investor", companyOwned: true },
      createdAt: at, createdBy: userId, rowCount: 1, done: 0, truncated: false });
    const parcelId = await ctx.db.insert("parcels", { cadId: "R1", county: "Midland", owner: "Mesa Copper LLC", siteAddress: property.address, mailing: {}, useCode: "A1", addressKey: "500 RENTAL AVE", ownerOccupied: false, companyOwned: true, importedAt: at });
    const contactId = await ctx.db.insert("outreachContacts", { organizationId, key: "first", name: "Mesa Copper LLC", company: "Mesa Copper LLC",
      mailing: { address: "PO Box 9", city: "Midland", state: "TX" }, property: { parcelId, address: property.address, useCode: "A1" }, properties: 5, totalValueCents: 0, why: "Investor",
      kinds: ["investor"], listIds: [listId], status: "new", createdAt: at, person,
      enrichment: { person: { status: "found", source: person.source }, phone: { status: "locked" }, email: { status: "locked" } } } as never);
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    return { listId, contactId };
  });
  const find = async (runKey: string, sources?: string[]) => {
    vi.setSystemTime(Date.now() + 60_000);
    const { queued } = await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [contactId], bulk: true, fields: ["email"], providerBudget: { runKey, capCents: 100 },
      ...(sources && { sourceRetries: [{ contactId, email: sources }] }) });
    const pulse = setInterval(() => vi.advanceTimersByTime(1_000), 2);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
    const c = (await t.run(ctx => ctx.db.get(contactId)))!;
    const budget = (await t.run(ctx => ctx.db.query("outreachBudgets").collect())).find(b => b.runKey === runKey);
    return { queued, c, spent: budget?.providers.find(p => p.source === "skipmatch"), credit: (await t.run(ctx => ctx.db.query("sourceCredit").collect())).map(r => r.source) };
  };
  const offered = async () => (await as.query(api.outreach.contactsPage, { organizationId })).rows[0].enrichment.email.retrySources;
  return { t, v, free, order, find, offered, userId, organizationId, listId };
}

test("an officer with no home address is found last, by the rental's address, and the key never reaches a log", async () => {
  const logs = (["log", "warn", "error", "info"] as const).map(m => vi.spyOn(console, m));
  const w = await world();
  const { c, spent } = await w.find("first");
  expect(w.order.at(-1)).toBe("skipmatch");
  expect(w.order.filter(s => s === "skipmatch")).toHaveLength(1);
  expect(w.v.state.sent[0].body?.record).toMatchObject({ FirstName: "Dana", LastName: "Reyes", PropertyAddress: property.address });
  expect(c.emails?.[0]).toMatchObject({ email: "dana@fixture.example", source: "skipmatch", verified: true });
  expect(c.emails?.[0].marked).toBeUndefined();
  expect(spent).toMatchObject({ units: 1, usedMicros: 100_000 });
  expect(spent?.freeMicros).toBeUndefined();
  expect(JSON.stringify(logs.flatMap(l => l.mock.calls))).not.toMatch(/sm_live|dana@fixture|4325550100|token=/);
});

test("a client's Find never asks it", async () => {
  const w = await world(false);
  await w.find("first");
  expect(w.v.state.sent).toEqual([]);
  const budgets = await w.t.run(ctx => ctx.db.query("outreachBudgets").collect());
  expect(budgets.length).toBeGreaterThan(0);
  expect(budgets.every(b => !b.lookupSources?.includes("skipmatch"))).toBe(true);
});

test("a registered agent is not the owner and is never bought", async () => {
  const w = await world(true, { ...officer, title: "Registered Agent" });
  await w.find("first");
  expect(w.v.state.sent).toEqual([]);
});

test("a miss is free and isn't asked again", async () => {
  const w = await world();
  Object.assign(w.v.state, { csv: csv.miss, cents: 0 });
  const { c, spent } = await w.find("first");
  expect(c.emails ?? []).toEqual([]);
  expect(spent).toMatchObject({ usedMicros: 100_000, freeMicros: 100_000 });
  await w.find("second");
  expect(w.order.filter(s => s === "skipmatch")).toHaveLength(1);
});

test("another name at the address is shown with its label", async () => {
  const w = await world();
  w.v.state.csv = csv.other;
  const { c } = await w.find("first");
  expect(c.emails).toMatchObject([{ email: "pat@fixture.example", marked: "listed under another name, may be someone else" }]);
});

test("out of credit costs nothing, holds nobody, and works once topped up", async () => {
  const w = await world();
  w.v.state.status = 402;
  const first = await w.find("first");
  expect(first.spent).toMatchObject({ usedMicros: 100_000, freeMicros: 100_000 });
  expect(first.credit).toEqual(["skipmatch"]);
  expect(first.c.enrichment?.email.status).not.toBe("running");
  w.v.state.status = 202;
  vi.setSystemTime(Date.now() + 15 * 60_000);
  const second = await w.find("second");
  expect(second.c.emails?.[0]).toMatchObject({ email: "dana@fixture.example" });
  expect(second.credit).toEqual([]);
});

test("a slow order is read by the next Find, not bought again", async () => {
  const w = await world();
  w.v.state.slow = true;
  const first = await w.find("first");
  expect(first.c.enrichment?.email.status).not.toBe("running");
  w.v.state.slow = false;
  const { c } = await w.find("second");
  expect(c.emails?.[0]).toMatchObject({ email: "dana@fixture.example" });
  expect(w.v.state.orders.size).toBe(1);
});

test("only the platform owner's approval includes it", async () => {
  const w = await world();
  const id = await w.t.run(ctx => openBudget(ctx, w.organizationId, w.userId, w.listId));
  expect((await w.t.run(ctx => ctx.db.get(id)))?.lookupSources).toContain("skipmatch");
});

test.each(["nothing found", "free limit", "client"])("someone already searched is asked about once it is connected, and nothing is bought twice, %s", async mode => {
  const w = await world(mode !== "client", { ...officer, address: "10 Test Street, Midland, TX 79701" });
  w.free.limited = mode === "free limit";
  vi.stubEnv("SKIPMATCH_API_KEY", "");
  const { c: before } = await w.find("before");
  expect(before.enrichment?.email.status).toBe(mode === "free limit" ? "failed" : "none");
  vi.stubEnv("SKIPMATCH_API_KEY", key);
  const offered = await w.offered();
  expect(offered ?? []).toEqual(mode === "nothing found" ? ["skipmatch"] : []);
  if (mode === "client") return;
  const { c } = await w.find("after", offered);
  expect(w.order).toEqual(["usaskips", "skipmatch"]);
  expect(c.emails?.[0]).toMatchObject({ email: "dana@fixture.example" });
});
