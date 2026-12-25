import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { DEFAULT_SCRIPT, fillScript, freshPlace, readProspects } from "./lib/prospects";
import { setup, signUp } from "./test.setup";

const DAY = 24 * 60 * 60 * 1000;
// A Tuesday, 10am in Midland.
const TUESDAY = Date.parse("2026-11-03T16:00:00Z");
const IMPORT = "import-0001";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TUESDAY);
});
afterEach(() => vi.useRealTimers());

const row = (n: number, over: Record<string, unknown> = {}) => ({ company: `Roofer ${n}`, phone: `(432) 555-01${String(n).padStart(2, "0")}`, trade: "roofing", tier: "B", reviews: n, ...over });

async function start(rows: unknown[] = [row(1), row(2), row(3, { tier: "A" })]) {
  const t = setup();
  const boss = await signUp(t, "boss@example.com", { role: "super_admin" });
  const { organizationId } = boss;
  await boss.as.mutation(api.prospects.importRows, { organizationId, importId: IMPORT, rows });
  const list = (tab: "call" | "callback" | "interested" | "done", more: { trade?: string; search?: string; limit?: number } = {}) => boss.as.query(api.prospects.list, { organizationId, tab, ...more });
  const names = async (...args: Parameters<typeof list>) => (await list(...args)).map((p) => p.company);
  const counts = async () => Object.fromEntries((await boss.as.query(api.prospects.overview, { organizationId })).counts.map((c) => [`${c.trade}/${c.status}`, c.count]));
  const log = (id: Id<"prospects">, outcome: "no_answer" | "voicemail" | "callback" | "interested" | "not_interested" | "wrong_number" | "do_not_call", more = {}) =>
    boss.as.mutation(api.prospects.log, { organizationId, id, outcome, ...more });
  const open = (id: Id<"prospects">) => boss.as.query(api.prospects.open, { organizationId, id });
  return { t, ...boss, list, names, counts, log, open };
}

describe("reading a spreadsheet", () => {
  test("the lead finder's columns, quoted commas, repeats and rows without a number", () => {
    const { rows, noPhone, repeats } = readProspects(
      'Tier,Company,Vertical,Phone,Email,Website,City,Google Rating,Google Reviews,Notes\r\n' +
        'A,"Peak, Inc",pest_control,(214) 555-0101,Info@Peak.example,https://peak.example,Dallas,4.9,"1,204",Hiring\r\n' +
        "B,No Phone,roofing,,,,,,,\r\n" +
        "B,Peak again,roofing,+1 214 555 0101,,,,,,\r\n" +
        "C,Odd,roofing,2145550102,not-an-email,javascript:alert(1),,nine,,\r\n",
    );
    expect(rows).toEqual([
      { company: "Peak, Inc", phone: "2145550101", trade: "pest control", tier: "A", email: "info@peak.example", website: "https://peak.example", city: "Dallas", rating: 4.9, reviews: 1204, notes: "Hiring" },
      { company: "Odd", phone: "2145550102", trade: "roofing", tier: "C" },
    ]);
    expect({ noPhone, repeats }).toEqual({ noPhone: 1, repeats: 1 });
  });
  test("a file with no phone column is refused", () => expect(() => readProspects("Company,City\nA,B")).toThrow("Phone column"));
  test("best first, and the script fills in", () => {
    expect(freshPlace({ tier: "A", reviews: 1 })).toBeLessThan(freshPlace({ tier: "B", reviews: 9000 }));
    expect(freshPlace({})).toBeLessThan(0);
    const said = fillScript(DEFAULT_SCRIPT, { caller: "Sam", us: "Webb Leads", company: "Peak", trade: "roofing" });
    expect(said).toContain("this is Sam with Webb Leads");
    expect(said).not.toMatch(/[{}]/);
  });
});

describe("the list", () => {
  test("best first; the same file twice adds nobody twice", async () => {
    const s = await start();
    expect(await s.names("call")).toEqual(["Roofer 3", "Roofer 2", "Roofer 1"]);
    const again = await s.as.mutation(api.prospects.importRows, { organizationId: s.organizationId, importId: "import-0002", rows: [row(1), row(4), { company: "Nobody" }] });
    expect(again).toEqual({ added: 1, already: 1, blocked: 0, unreadable: 1 });
    expect(await s.counts()).toEqual({ "roofing/to_call": 4 });
  });

  test("numbers that asked not to be called never come in", async () => {
    const s = await start([]);
    await s.as.mutation(api.calls.addDoNotCall, { phone: "4325550101" });
    expect(await s.as.mutation(api.prospects.importRows, { organizationId: s.organizationId, importId: IMPORT, rows: [row(1)] })).toMatchObject({ added: 0, blocked: 1 });
  });

  test("by trade, and by name", async () => {
    const s = await start([row(1), row(2, { company: "Green Lawns", trade: "landscaping" })]);
    expect(await s.names("call", { trade: "landscaping" })).toEqual(["Green Lawns"]);
    expect(await s.names("done", { search: "roofer" })).toEqual(["Roofer 1"]);
  });

  test("undo takes back the import but keeps anyone already called", async () => {
    const s = await start();
    const [first] = await s.list("call");
    await s.log(first._id, "interested");
    expect(await s.as.mutation(api.prospects.undoImport, { organizationId: s.organizationId, importId: IMPORT })).toEqual({ removed: 2, more: false });
    expect(await s.counts()).toEqual({ "roofing/interested": 1 });
    expect(await s.names("interested")).toEqual(["Roofer 3"]);
  });

  test("only staff who belong to the company, and never another company's rows", async () => {
    const s = await start();
    const [first] = await s.list("call");
    const { organizationId } = s;
    const contractor = await signUp(s.t, "owner@example.com");
    const staff = await signUp(s.t, "staff@example.com", { role: "staff" });
    await expect(contractor.as.query(api.prospects.overview, { organizationId: contractor.organizationId })).rejects.toThrow(/staff/);
    await expect(staff.as.query(api.prospects.list, { organizationId, tab: "call" })).rejects.toThrow(/access/);
    await expect(staff.as.query(api.prospects.open, { organizationId: staff.organizationId, id: first._id })).rejects.toThrow(/any more/);
    await expect(staff.as.mutation(api.prospects.log, { organizationId: staff.organizationId, id: first._id, outcome: "interested" })).rejects.toThrow(/any more/);
    expect(await staff.as.query(api.prospects.list, { organizationId: staff.organizationId, tab: "call" })).toEqual([]);
    await expect(s.t.query(api.prospects.overview, { organizationId })).rejects.toThrow(/signed in/);
  });
});

describe("a list the owner had loaded", () => {
  const csv = "Company,Phone,Vertical\nPeak,4325550101,roofing\nMesa,4325550102,roofing\n";
  const args = { company: "Webb Leads", importId: "owner-0001", csv };

  test("makes the account once, adds the companies, and a second run changes nothing", async () => {
    const t = setup();
    await expect(t.mutation(internal.prospects.loadList, args)).rejects.toThrow(/owner/);
    const boss = await signUp(t, "boss@example.com", { role: "super_admin" });
    await expect(t.query(internal.prospects.verifyList, args)).rejects.toThrow(/wasn't found/);
    expect(await t.mutation(internal.prospects.loadList, args)).toEqual({ state: "created" });
    expect(await t.mutation(internal.prospects.loadList, { ...args, company: "webb leads" })).toEqual({ state: "existing" });
    expect(await t.query(internal.prospects.verifyList, args)).toEqual({ rows: 2, here: 2 });
    const mine = (await boss.as.query(api.organizations.list, {})).filter((o) => o.name === "Webb Leads");
    expect(mine).toHaveLength(1);
    expect(await boss.as.query(api.prospects.list, { organizationId: mine[0]._id, tab: "call" })).toHaveLength(2);
  });

  test("uses the account that is already there, and refuses to guess between two", async () => {
    const s = await start([]);
    await s.as.mutation(api.organizations.update, { id: s.organizationId, data: { name: "Webb Leads" } });
    await s.t.mutation(internal.prospects.loadList, args);
    expect(await s.names("call")).toHaveLength(2);
    await s.as.mutation(api.organizations.create, { data: { name: "Webb Leads" } });
    await expect(s.t.mutation(internal.prospects.loadList, args)).rejects.toThrow(/More than one/);
  });
});

test("a tab opens with 100 companies and gives more when asked", async () => {
  const s = await start(Array.from({ length: 130 }, (_, i) => row(i, { phone: `432555${1000 + i}` })));
  expect(await s.list("call")).toHaveLength(100);
  expect(await s.list("call", { limit: 200 })).toHaveLength(130);
  expect(await s.list("call", { search: "Roofer", limit: 200 })).toHaveLength(130);
});

describe("calls", () => {
  test("nobody picks up: back the next day after the new ones, and left alone after three", async () => {
    const s = await start([row(1), row(2)]);
    const two = (await s.list("call"))[0];
    await s.log(two._id, "no_answer");
    expect(await s.names("call")).toEqual(["Roofer 1"]);
    for (const outcome of ["voicemail", "no_answer"] as const) {
      vi.setSystemTime(Date.now() + DAY);
      expect(await s.names("call")).toEqual(["Roofer 1", "Roofer 2"]);
      await s.log(two._id, outcome);
    }
    vi.setSystemTime(Date.now() + DAY);
    expect(await s.names("call")).toEqual(["Roofer 1"]);
    expect((await s.open(two._id)).blocked).toMatch(/3 times/);
    vi.setSystemTime(Date.now() + 31 * DAY);
    expect(await s.names("call")).toEqual(["Roofer 1", "Roofer 2"]);
    expect((await s.open(two._id)).blocked).toBeUndefined();
  });

  test("a callback needs a time ahead, comes soonest first, and stays through a missed call", async () => {
    const s = await start([row(1), row(2)]);
    const [two, one] = await s.list("call");
    await expect(s.log(one._id, "callback")).rejects.toThrow(/Pick a time/);
    await expect(s.log(one._id, "callback", { callbackAt: new Date(TUESDAY - DAY).toISOString() })).rejects.toThrow(/Pick a time/);
    await s.log(two._id, "callback", { callbackAt: new Date(TUESDAY + 2 * DAY).toISOString() });
    await s.log(one._id, "callback", { callbackAt: new Date(TUESDAY + DAY).toISOString(), note: "Ask for Lee" });
    await s.log(one._id, "no_answer");
    expect(await s.names("callback")).toEqual(["Roofer 1", "Roofer 2"]);
    expect((await s.list("callback"))[0].lastNote).toBe("Ask for Lee");
    expect(await s.counts()).toEqual({ "roofing/callback": 2 });
  });

  test("don't call again is for good, on every account and for the homeowner callers too", async () => {
    const s = await start([row(1)]);
    const [one] = await s.list("call");
    await s.log(one._id, "do_not_call");
    expect((await s.open(one._id)).blocked).toMatch(/asked not/);
    await expect(s.log(one._id, "interested")).rejects.toThrow(/asked not/);
    await expect(s.as.mutation(api.prospects.reopen, { organizationId: s.organizationId, id: one._id })).rejects.toThrow(/asked not/);
    expect(await s.as.query(api.calls.check, { phone: one.phone })).toMatchObject({ ok: false });
  });

  test("a wrong tap can be put back; who to ask for is kept; today adds up", async () => {
    const s = await start([row(1)]);
    const { organizationId } = s;
    const [one] = await s.list("call");
    await s.log(one._id, "not_interested");
    expect(await s.names("done")).toEqual(["Roofer 1"]);
    await s.as.mutation(api.prospects.reopen, { organizationId, id: one._id });
    await s.as.mutation(api.prospects.update, { organizationId, id: one._id, contactName: " Lee ", email: "Lee@Roof.example" });
    expect((await s.list("call"))[0]).toMatchObject({ contactName: "Lee", email: "lee@roof.example" });
    await expect(s.as.mutation(api.prospects.update, { organizationId, id: one._id, contactName: "", email: "nope" })).rejects.toThrow(/email/);
    await s.log(one._id, "interested", { note: "Wants a demo" });
    const { today } = await s.as.query(api.prospects.overview, { organizationId });
    expect(today).toEqual({ calls: 2, answered: 2, interested: 1 });
    expect((await s.open(one._id)).calls.map((c) => c.outcome)).toEqual(["interested", "not_interested"]);
  });

  test("no dialing outside calling hours, and the script is the company's own", async () => {
    const s = await start([row(1)]);
    const { organizationId } = s;
    const [one] = await s.list("call");
    vi.setSystemTime(Date.parse("2026-11-04T04:30:00Z"));
    expect((await s.open(one._id)).blocked).toMatch(/9am to 9pm/);
    const script = async () => (await s.as.query(api.prospects.overview, { organizationId })).script;
    expect(await script()).toBe(DEFAULT_SCRIPT);
    await s.as.mutation(api.prospects.saveScript, { organizationId, script: "Hi {company}" });
    expect(await script()).toBe("Hi {company}");
    await s.as.mutation(api.prospects.saveScript, { organizationId, script: " " });
    expect(await script()).toBe(DEFAULT_SCRIPT);
  });
});
