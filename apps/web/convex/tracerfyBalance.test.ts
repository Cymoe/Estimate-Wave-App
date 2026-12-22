import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { canTraceAfterHold } from "./tracerfyBalance";
import { waterfall, type Vendor } from "./lib/skipTrace";

const get = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("Tracerfy", "");
  vi.stubEnv("TRACERFY_API_BASE", "");
  vi.stubEnv("TRACERFY_API_KEY", "test-only");
  vi.stubGlobal("fetch", get);
});

afterEach(() => {
  get.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("anonymous and customer accounts cannot read platform billing", async () => {
  const t = setup();
  const { as } = await signUp(t, "customer@example.com");
  await expect(t.action(api.tracerfyBalance.check, {})).rejects.toThrow(/signed in/);
  await expect(as.action(api.tracerfyBalance.check, {})).rejects.toThrow(/staff/);
  expect(get).not.toHaveBeenCalled();
});

test.each([0, 940])("staff sees only the current credit count (%i) and time, with no queue or billing changes", async credits => {
  const t = setup();
  const { as, organizationId } = await signUp(t, "ops@example.com", { role: "staff" });
  const since = new Date().toISOString();
  await t.run(ctx => ctx.db.insert("sourceCredit", { source: "tracerfy", since, note: "HTTP 402", probeAt: 0 }));
  const snapshot = () => t.run(async ctx => ({
    hold: await ctx.db.query("sourceCredit").collect(),
    queue: await ctx.db.query("outreachQueue").collect(),
    dnc: await ctx.db.query("outreachDncBatches").collect(),
    budgets: await ctx.db.query("outreachBudgets").collect(),
    transactions: await ctx.db.query("walletTransactions").collect(),
    org: await ctx.db.get(organizationId),
    scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
  }));
  const before = await snapshot();
  vi.stubEnv("Tracerfy", " primary-token ");
  get.mockResolvedValueOnce(Response.json({
    balance: { credits, auto_topup: { enabled: true, threshold: 50 } },
    account: { id: 1234 }, totals: { credits_used: 2100 },
  }));
  const result = await as.action(api.tracerfyBalance.check, {});
  expect(result).toEqual({ status: "ok", credits, checkedAt: new Date(result.checkedAt).toISOString() });
  expect(get).toHaveBeenCalledTimes(1);
  const [url, options] = get.mock.calls[0];
  expect(String(url)).toMatch(/^https:\/\/tracerfy\.com\/v2\/api\/analytics\/usage\/\?start_date=\d{4}-\d{2}-\d{2}$/);
  expect(options).toMatchObject({
    method: "GET", redirect: "error", headers: { Authorization: "Bearer primary-token", Accept: "application/json" },
  });
  expect(options?.body).toBeUndefined();
  expect(await snapshot()).toEqual(before);
});

test("operator inspection uses the same free route and the fallback key", async () => {
  get.mockResolvedValueOnce(Response.json({ balance: { credits: 17 } }));
  const result = await setup().action(internal.tracerfyBalance.inspect, {});
  expect(result).toEqual({ status: "ok", credits: 17, checkedAt: expect.any(String) });
  expect(get).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("/analytics/usage/"),
    expect.objectContaining({ method: "GET", headers: expect.objectContaining({ Authorization: "Bearer test-only" }) }));
});

test("missing credentials and a mock endpoint never query the real account", async () => {
  vi.stubEnv("TRACERFY_API_KEY", "  ");
  const t = setup();
  expect(await t.action(internal.tracerfyBalance.inspect, {})).toMatchObject({ status: "missing" });
  vi.stubEnv("Tracerfy", "mock");
  vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api/");
  expect(await t.action(internal.tracerfyBalance.inspect, {})).toMatchObject({ status: "unavailable" });
  expect(get).not.toHaveBeenCalled();
  get.mockResolvedValueOnce(Response.json({ balance: { credits: 5 } }));
  expect(await canTraceAfterHold()).toBe(true);
  expect(get.mock.calls[0][0]).toMatch(/^https:\/\/mock\.tracerfy\.com\//);
});

test.each([401, 403, 402, 429, 500, 302])("HTTP %i cannot leak errors or be mistaken for zero credits", async status => {
  get.mockResolvedValueOnce(Response.json({ detail: "private", balance: { credits: 10 } }, { status }));
  expect(await setup().action(internal.tracerfyBalance.inspect, {})).toEqual({
    status: [401, 403].includes(status) ? "unauthorized" : "unavailable", checkedAt: expect.any(String),
  });
  expect(get).toHaveBeenCalledTimes(1);
});

test.each([null, {}, { balance: 123 }, { balance: { credits: "3" } }, { balance: { credits: -1 } },
  { balance: { credits: false } }, { balance: { credits: 0.4 } }, { balance: { credits: 1e20 } }])(
  "malformed balance %# is never coerced into usable credits", async payload => {
    get.mockResolvedValueOnce(Response.json(payload));
    expect(await setup().action(internal.tracerfyBalance.inspect, {})).toEqual({ status: "unavailable", checkedAt: expect.any(String) });
  },
);

test("a timeout or unreadable reply stays private and leaves tracing blocked", async () => {
  get.mockRejectedValueOnce(new Error("secret-token")).mockResolvedValueOnce(new Response("private text"));
  expect(await setup().action(internal.tracerfyBalance.inspect, {})).toEqual({ status: "unavailable", checkedAt: expect.any(String) });
  expect(await canTraceAfterHold()).toBe(false);
  expect(get).toHaveBeenCalledTimes(2);
});

test.each([0, 1, 4, 5, 20])("a held instant trace needs five credits, available %i", async credits => {
  get.mockResolvedValueOnce(Response.json({ balance: { credits } }));
  expect(await canTraceAfterHold()).toBe(credits >= 5);
  expect(get).toHaveBeenCalledTimes(1);
});

test("free hits do not even request Tracerfy analytics", async () => {
  const trace = vi.fn();
  const free: Vendor = { name: "permits", fields: ["email"], connected: true, free: true,
    trace: async () => ({ emails: [{ email: "example@example.com" }] }) };
  const held: Vendor = { name: "tracerfy", fields: ["email"], connected: true, creditReady: canTraceAfterHold, trace };
  const answers = await waterfall({ name: "Example" }, [free, held], ["email"]);
  expect(answers[0].source).toBe("permits");
  expect(get).not.toHaveBeenCalled();
  expect(trace).not.toHaveBeenCalled();
});
