import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { contactOrder } from "./lib/fieldPlan";
import { MISSED_BEFORE } from "./lib/skipTrace";
import { countFlow } from "./lib/sourceFlow";
import { stageOf, turnOf } from "./lib/sourceStages";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const hit = (source: string) => ({ source, outcome: "hit" as const });
const miss = (source: string) => ({ source, outcome: "miss" as const });
const error = (source: string) => ({ source, outcome: "error" as const, note: "HTTP 500" });
const skipped = (source: string, note: string) => ({ source, outcome: "skipped" as const, note });

test("counts owners, not calls: misses count for a paid source, a skip and an error are not misses", () => {
  const flow = countFlow([
    { status: "found", source: "usaskips", tries: [miss("permits"), miss("leadmagic"), hit("usaskips"), skipped("tracerfy", "Already found"), hit("tracerfy-dnc")] },
    // Asked twice, and once left alone because it had missed: one owner, one miss.
    { status: "none", tries: [miss("leadmagic"), skipped("leadmagic", MISSED_BEFORE), skipped("usaskips", MISSED_BEFORE), skipped("enformion", "Not connected")] },
    { status: "failed", tries: [error("leadmagic")] },
    // An answer whose history was lost still counts for the source that gave it.
    { status: "found", source: "leadmagic", tries: [] },
    { status: "found", source: "shared", tries: [] },
    { status: "found", source: "tracerfy", simulated: true, tries: [hit("tracerfy")] },
    { status: "locked" },
    undefined,
  ], "phone");
  const of = (s: string) => flow.sources.find((x) => x.source === s);
  expect(of("leadmagic")).toEqual({ source: "leadmagic", asked: 4, found: 1, missed: 2, failed: 1 });
  expect(of("usaskips")).toEqual({ source: "usaskips", asked: 2, found: 1, missed: 1, failed: 0 });
  expect(of("tracerfy")).toBeUndefined();
  expect(of("enformion")).toBeUndefined();
  expect(flow).toMatchObject({ owners: 8, looked: 5, found: 3, none: 1, failed: 1, running: 0 });
  // The copied answer came from no step here.
  expect(flow.stages).toEqual({ records: { asked: 1, found: 0 }, free: { asked: 0, found: 0 }, paid: { asked: 4, found: 2 }, checks: { asked: 1, found: 0 } });
});

test("the paid sources stand in the order a lookup asks them", () => {
  const ids = contactOrder.map((s) => s.id);
  expect(ids.map((id) => stageOf(id, "phone"))).toEqual(ids.map(() => "paid"));
  expect([...ids].reverse().sort((a, b) => turnOf(a) - turnOf(b))).toEqual(ids);
  expect(stageOf("batchdata", "phone")).toBeUndefined();
});

test("staff read one list or the whole company, with samples left out; nobody else can", async () => {
  const t = setup();
  const ops = await signUp(t, "ops@example.com", { role: "staff" });
  const other = await signUp(t, "customer@example.com");
  const organizationId = ops.organizationId;
  const listId = await t.run(async (ctx) => {
    const base = { organizationId, truncated: false, done: 0, createdBy: ops.userId, createdAt: "2026-12-01T00:00:00Z" };
    const id = await ctx.db.insert("outreachLists", { ...base, title: "Made-up list", definition: { county: "Midland", who: "commercial" }, rowCount: 1 } as never);
    const cell = (tries: unknown[], over = {}) => ({ status: "none", tries, ...over });
    const add = (key: string, listIds: unknown[], phone: unknown) =>
      ctx.db.insert("outreachContacts", {
        organizationId, key, name: `Sample ${key}`, mailing: {}, properties: 1, totalValueCents: 0, why: "", kinds: ["commercial"], listIds, status: "new", signals: [],
        createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
        enrichment: { phone, email: { status: "locked" }, person: { status: "locked" }, research: { status: "locked" } },
      } as never);
    await add("a", [id], cell([miss("tracerfy")]));
    await add("b", [], cell([hit("tracerfy")], { status: "found", source: "tracerfy" }));
    return id;
  });
  const whole = await ops.as.query(api.outreach.sourceFlow, { organizationId });
  expect(whole.phone.sources).toEqual([{ source: "tracerfy", asked: 2, found: 1, missed: 1, failed: 0 }]);
  expect(whole.spent).toEqual([]);
  const one = await ops.as.query(api.outreach.sourceFlow, { organizationId, listId });
  expect(one.list?.title).toBe("Made-up list");
  expect(one.phone).toMatchObject({ owners: 1, looked: 1, found: 0, none: 1 });
  await expect(other.as.query(api.outreach.sourceFlow, { organizationId: other.organizationId })).rejects.toThrow(/staff/);
  await expect(ops.as.query(api.outreach.sourceFlow, { organizationId: other.organizationId, listId })).rejects.toThrow(/No such list/);
});

test("balances: staff only, one free read, just the number back, and no failure looks like zero", async () => {
  const t = setup();
  const ops = await signUp(t, "ops@example.com", { role: "staff" });
  const other = await signUp(t, "customer@example.com");
  const get = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", get);
  vi.stubEnv("LEADMAGIC_API_KEY", "");
  vi.stubEnv("SKIPMATCH_API_KEY", "sm-test");
  const check = (source: "leadmagic" | "skipmatch") => ops.as.action(api.sourceBalance.check, { source });
  await expect(other.as.action(api.sourceBalance.check, { source: "skipmatch" })).rejects.toThrow(/staff/);
  expect(await check("leadmagic")).toEqual({ status: "missing", checkedAt: expect.any(String) });
  expect(get).not.toHaveBeenCalled();
  vi.stubEnv("LEADMAGIC_API_KEY", "lm-test");
  get.mockResolvedValueOnce(Response.json({ credits: 15432.5, account: "private" }));
  expect(await check("leadmagic")).toEqual({ status: "ok", amount: 15432.5, unit: "credits", checkedAt: expect.any(String) });
  get.mockResolvedValueOnce(Response.json({ available_cents: 1250, email: "private" }));
  expect(await check("skipmatch")).toEqual({ status: "ok", amount: 1250, unit: "cents", checkedAt: expect.any(String) });
  expect(get.mock.calls.map(([url, init]) => [url, init?.method, (init?.headers as Record<string, string>)["X-API-Key"] ?? (init?.headers as Record<string, string>).Authorization])).toEqual([
    ["https://api.leadmagic.io/v1/credits", "GET", "lm-test"],
    ["https://skipmatch.com/api/v1/credit", "GET", "Bearer sm-test"],
  ]);
  get.mockResolvedValueOnce(new Response("private words", { status: 401 }));
  expect(await check("skipmatch")).toEqual({ status: "unauthorized", checkedAt: expect.any(String) });
  for (const bad of [new Response("private words", { status: 500 }), Response.json({ available_cents: "12" }), Response.json(null), new Response("not json")]) {
    get.mockResolvedValueOnce(bad);
    expect(await check("skipmatch")).toEqual({ status: "unavailable", checkedAt: expect.any(String) });
  }
});
