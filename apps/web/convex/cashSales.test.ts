import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { cashSale, cashSearchBody, sameAgent, zillowUrl } from "./lib/cashSales";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const home = (n: number, over: Record<string, unknown> = {}) => ({
  _id: `h${n}`,
  address: { street: `${n}00 Sample St`, city: "Midland", state: "TX", zip: "79701-1234" },
  owner: { fullName: "Mesa Homes LLC", mailingAddress: { street: "9 Example Rd", city: "Midland", state: "TX", zip: "79705" } },
  sale: { lastSale: { saleDate: `2026-0${n}-10T00:00:00.000Z` } },
  quickLists: { cashBuyer: true },
  ...over,
});
const solo = (n: number) => home(n, { owner: { fullName: "Pat Q Doe", names: [{ first: "Pat", middle: "Q", last: "Doe", full: "Pat Q Doe" }], mailingAddress: { street: `${n}00 Sample St`, city: "Midland", state: "TX", zip: "79701" } } });

/** BatchData, answering with these homes from the request's skip. */
function stub(homes: unknown[]) {
  type Asked = { searchCriteria: { sale: { lastSaleDate: { minDate: string } } }; options: { skip: number; take: number } };
  const asked: Asked[] = [];
  vi.stubEnv("BATCHDATA_API_KEY", "test-key");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Asked;
    asked.push(body);
    const { skip, take } = body.options;
    return new Response(JSON.stringify({ results: { properties: homes.slice(skip, skip + take), meta: { results: { resultsFound: homes.length } } } }));
  }));
  return asked;
}

async function start(homes: unknown[] = [solo(1), home(2), home(3)]) {
  vi.useFakeTimers({ now: new Date("2026-12-26T12:00:00Z") });
  const asked = stub(homes);
  const t = setup();
  const boss = await signUp(t, "boss@example.com", { role: "super_admin" });
  await t.run(async (ctx) => {
    await ctx.db.patch(boss.organizationId, { toolsUnlockedAt: "2026-12-01T00:00:00.000Z" });
    const license = (licenseNumber: string, first: string, last: string, county = "Midland") =>
      ctx.db.insert("realtors", { county, licenseNumber, type: "agent", name: `${first} ${last}`, first, last, supervisor: false, brokerage: { licenseNumber: "9", name: "SAMPLE REALTY, LLC", type: "brokerage" }, importedAt: "2026-12-01", seenAt: "2026-12-01" });
    await license("1-SA", "ANA", "DIAZ");
    await license("2-SA", "MICHAEL", "REYES", "Ector");
    await license("3-SA", "PAT", "LEE");
    await license("4-SA", "PAT", "LEE", "Ector");
  });
  const search = async (take = 25) => {
    await boss.as.mutation(api.cashSales.search, { county: "Midland", take });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const see = () => boss.as.query(api.cashSales.overview, { county: "Midland" });
  const name = (id: Id<"cashSales">, typed: string | null, more = {}) => boss.as.mutation(api.cashSales.setAgent, { id, name: typed, ...more });
  const list = (of: "agents" | "buyers") => boss.as.mutation(api.cashSales.makeList, { organizationId: boss.organizationId, county: "Midland", of });
  return { t, ...boss, asked, search, see, name, list };
}

describe("reading a home", () => {
  test("asks for homes bought with cash since a day", () =>
    expect(cashSearchBody("Ector", "2026-01-01", 25, 25)).toEqual({
      searchCriteria: { query: "Ector County, TX", general: { propertyTypeCategory: { equals: "Residential" } }, sale: { lastSaleDate: { minDate: "2026-01-01" } }, quickLists: ["cash-buyer"] },
      options: { skip: 25, take: 25 },
    }));
  test("a home marked not cash, or with no buyer, address or date, is left out", () => {
    expect(cashSale(home(1))).toMatchObject({ homeId: "bd:h1", address: "100 SAMPLE ST", zip: "79701", soldOn: "2026-01-10", buyer: "MESA HOMES LLC" });
    for (const over of [{ quickLists: { cashBuyer: false } }, { owner: {} }, { address: {} }, { sale: {} }]) expect(cashSale(home(1, over))).toBeUndefined();
  });
  test("the Zillow address, and names that are the same person or may be", () => {
    expect(zillowUrl({ address: "100 SAMPLE ST", city: "MIDLAND", zip: "79701" })).toBe("https://www.zillow.com/homes/100-SAMPLE-ST,-MIDLAND,-TX-79701_rb/");
    const r = { name: "", first: "MICHAEL", last: "DE LEON" };
    expect([sameAgent("Michael De Leon Jr.", r), sameAgent("Mike De Leon", r), sameAgent("Ana De Leon", r), sameAgent("Michael", r)]).toEqual(["same", "maybe", undefined, undefined]);
  });
});

describe("the paid search", () => {
  test("only the owner starts one, only up to 100, and only when BatchData is connected", async () => {
    const s = await start();
    const staff = await signUp(s.t, "staff@example.com", { role: "staff" });
    const stranger = await signUp(s.t, "someone@example.com");
    await expect(staff.as.mutation(api.cashSales.search, { county: "Midland", take: 25 })).rejects.toThrow("admins");
    await expect(stranger.as.query(api.cashSales.overview, { county: "Midland" })).rejects.toThrow("staff");
    for (const take of [0, 101, 2.5]) await expect(s.search(take)).rejects.toThrow("1 to 100");
    vi.stubEnv("BATCHDATA_API_KEY", "");
    await expect(s.search()).rejects.toThrow("isn't connected");
    expect(s.asked).toEqual([]);
  });

  test("a second tap doesn't pay twice, and the next search carries on where the last stopped", async () => {
    const s = await start();
    await s.as.mutation(api.cashSales.search, { county: "Midland", take: 2 });
    await expect(s.as.mutation(api.cashSales.search, { county: "Midland", take: 2 })).rejects.toThrow("already running");
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    await s.search(2);
    await s.search(2);
    const options = s.asked.map((a) => [a.searchCriteria.sale.lastSaleDate.minDate, a.options.skip, a.options.take]);
    // Read through: what has sold since the first search, and the month before it.
    expect(options).toEqual([["2025-12-26", 0, 2], ["2025-12-26", 2, 2], ["2026-11-26", 0, 2]]);
    expect((await s.see()).sales).toHaveLength(3);
  });

  test("a refused search says why, is asked once, and is started over by hand from the same place", async () => {
    const s = await start();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Out of balance", { status: 402 })));
    await s.search();
    expect((await s.see()).search).toMatchObject({ status: "failed", error: expect.stringContaining("Out of balance") });
    expect(fetch).toHaveBeenCalledTimes(1);
    const asked = stub([home(1)]);
    await s.search();
    expect(asked.map((a) => a.options.skip)).toEqual([0]);
  });
});

describe("who represented the buyer", () => {
  test("repeat buyers' homes come first; a name is matched to its license, asked about, or kept as it is", async () => {
    const s = await start();
    await s.search();
    const [a, b, c] = (await s.see()).sales;
    expect([a.buyer, a.buyerHomes, b.buyerHomes, c.buyerHomes]).toEqual(["Mesa Homes LLC", 2, 2, 1]);
    expect((await s.name(a.id, "ana diaz")).options).toEqual([]);
    // Two people with the name, and a short name for one: nothing is saved until one is picked.
    expect((await s.name(b.id, "Pat Lee")).options.map((o) => o.licenseNumber)).toEqual(["3-SA", "4-SA"]);
    const maybe = await s.name(b.id, "Mike Reyes");
    expect(maybe.options).toEqual([{ licenseNumber: "2-SA", name: "Michael Reyes", brokerage: "Sample Realty, LLC" }]);
    expect((await s.see()).sales[1].agent).toBeUndefined();
    await expect(s.name(b.id, "Mike Reyes", { licenseNumber: "1-SA" })).rejects.toThrow("doesn't match");
    await s.name(b.id, "Ana Diaz");
    await s.name(c.id, "Kim Stone");
    expect((await s.see()).agents.map((x) => [x.name, x.licenseNumber, x.deals])).toEqual([["Ana Diaz", "1-SA", 2], ["Kim Stone", undefined, 1]]);
    await s.name(c.id, "");
    expect((await s.see()).sales[2].agent).toEqual({ name: "" });
    await s.name(c.id, null);
    expect((await s.see()).sales[2].agent).toBeUndefined();
    await expect(s.name(c.id, "Kim")).rejects.toThrow("first and last");
  });

  test("a home sold again has a new buyer, whose agent isn't known", async () => {
    const s = await start([home(1)]);
    await s.search();
    await s.name((await s.see()).sales[0].id, "Ana Diaz");
    stub([home(1, { sale: { lastSale: { saleDate: "2026-12-01T00:00:00.000Z" } }, owner: { fullName: "Pat Doe", names: [{ first: "Pat", last: "Doe" }] } })]);
    await s.search();
    const { sales } = await s.see();
    expect(sales.map((x) => [x.buyer, x.soldOn, x.agent])).toEqual([["Doe Pat", "2026-12-01", undefined]]);
  });
});

describe("into Outreach", () => {
  test("licensed agents with their count; again adds the new and updates the count; no lookups", async () => {
    const s = await start();
    await s.search();
    const { sales } = await s.see();
    await expect(s.list("agents")).rejects.toThrow("No licensed agents");
    await s.name(sales[0].id, "Ana Diaz");
    await s.name(sales[1].id, "Kim Stone", { unlicensed: true });
    const first = await s.list("agents");
    expect(first).toMatchObject({ added: 1, count: 1 });
    await s.name(sales[1].id, "Ana Diaz");
    await s.name(sales[2].id, "Mike Reyes", { licenseNumber: "2-SA" });
    expect(await s.list("agents")).toEqual({ listId: first.listId, added: 1, count: 2 });
    const contacts = await s.t.run((ctx) => ctx.db.query("outreachContacts").collect());
    expect(contacts.map((c) => [c.name, c.company, c.mailing.city, c.why])).toEqual([
      ["Ana Diaz", "Sample Realty, LLC", "Midland", "Represented 2 cash purchases, latest Mar 2026"],
      ["Michael Reyes", "Sample Realty, LLC", "Odessa", "Represented 1 cash buyer, latest Jan 2026"],
    ]);
    expect(contacts.map((c) => [c.person?.name, c.enrichment?.phone?.status, c.enrichment?.email?.status])).toEqual([["Ana Diaz", "locked", "locked"], ["Michael Reyes", "locked", "locked"]]);
    // The county's realtors never fill it.
    await s.t.mutation(internal.outreach.refreshList, { listId: first.listId } as never);
    await expect(s.as.mutation(api.outreach.extend, { organizationId: s.organizationId, listId: first.listId })).rejects.toThrow("Cash sales");
    const [list] = await s.as.query(api.outreach.lists, { organizationId: s.organizationId });
    expect(list).toMatchObject({ title: "Agents with cash buyers, Midland", rowCount: 2 });
    expect(s.asked).toHaveLength(1);
  });

  test("the buyers, a company as a company, most homes first", async () => {
    const s = await start();
    await s.search();
    expect(await s.list("buyers")).toMatchObject({ added: 2, count: 2 });
    const contacts = await s.t.run((ctx) => ctx.db.query("outreachContacts").collect());
    expect(contacts.map((c) => [c.name, c.company, c.properties, c.why])).toEqual([
      ["Mesa Homes LLC", "Mesa Homes LLC", 2, "Bought 2 homes with cash, latest Mar 2026"],
      ["Doe Pat Q", undefined, 1, "Bought 1 home with cash, latest Jan 2026"],
    ]);
  });
});
