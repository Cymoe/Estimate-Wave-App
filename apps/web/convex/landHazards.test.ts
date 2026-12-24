import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { setup } from "./test.setup";
import { HAZARD_PACE } from "./landHazards";
import { coverage, isPlaya, shape, type HazardMaps } from "./lib/landCoverage";
import { HAZARDS, HAZARD_SOURCE, matchesHazards } from "./lib/landHazards";
import { MIDLAND_PARCELS } from "./lib/parcels";
import { defaultTitle, definitionFromArgs, guessDefinition, landParcelFilter } from "./lib/outreach";

const box = (x: number, y: number, w: number, h = w): [number, number][] => [[x, y], [x, y + h], [x + w, y + h], [x + w, y], [x, y]];
const maps = (given: Partial<HazardMaps>): HazardMaps => ({ floodway: [], flood100: [], flood500: [], playa: [], wetland: [], ...given });
const lot = shape([box(1000, 1000, 100)]);

describe("how much of a parcel a hazard covers", () => {
  test("the percent is of the parcel, overlapping areas count once, and a hole in either isn't land under water", () => {
    expect(coverage([lot], maps({ flood100: [shape([box(1050, 900, 500)])] }))).toEqual({ flood100: 50 });
    expect(coverage([lot], maps({ wetland: [shape([box(1000, 1000, 100, 30)]), shape([box(1000, 1010, 100, 30)])] }))).toEqual({ wetland: 40 });
    expect(coverage([lot], maps({ flood500: [shape([box(900, 900, 300), box(1000, 1000, 50, 100)])] }))).toEqual({ flood500: 50 });
    const ring = shape([box(1000, 1000, 100), box(1025, 1025, 50)]);
    expect(coverage([ring], maps({ flood100: [shape([box(1025, 1025, 50)])] }))).toEqual({});
  });
  test("a sliver is never rounded to none, a shared edge is not an overlap, and nothing near is clear", () => {
    expect(coverage([lot], maps({ floodway: [shape([box(1000, 1000, 2, 2)])] }))).toEqual({ floodway: 0.1 });
    expect(coverage([lot], maps({ floodway: [shape([box(1100, 1000, 100)])] }))).toEqual({});
    expect(coverage([lot], maps({ wetland: [shape([box(5000, 5000, 100)])] }))).toEqual({});
  });
  test("a split parcel is measured as one, and one with no real outline can't be settled", () => {
    const parts = [lot, shape([box(1100, 1000, 100)])];
    expect(coverage(parts, maps({ flood100: [shape([box(1100, 1000, 100)])] }))).toEqual({ flood100: 50 });
    expect(coverage([lot, lot], maps({ flood100: [shape([box(1000, 1000, 50, 100)])] }))).toEqual({ flood100: 50 });
    expect(coverage([shape([[[0, 0], [1, 1], [2, 2], [0, 0]]])], maps({}))).toBeUndefined();
    expect(() => shape(undefined)).toThrow();
    expect([isPlaya("MI43-A1"), isPlaya(null), isPlaya(" "), isPlaya("N"), isPlaya(0)]).toEqual([true, false, false, false, false]);
  });
});

describe("the hazard rules on a list", () => {
  test.each(HAZARDS)("%s can be left out or required on its own", (key) => {
    for (const other of HAZARDS) {
      expect(matchesHazards({ [other]: 40 }, { landHazards: { [key]: "out" } })).toBe(other !== key);
      expect(matchesHazards({ [other]: 40 }, { landHazards: { [key]: "only" } })).toBe(other === key);
    }
  });
  test("rules combine: each required one must be there, and none of the left-out ones", () => {
    const landHazards = { playa: "only", wetland: "only", floodway: "out" } as const;
    expect(matchesHazards({ playa: 5, wetland: 5 }, { landHazards })).toBe(true);
    expect(matchesHazards({ playa: 5 }, { landHazards })).toBe(false);
    expect(matchesHazards({ playa: 5, wetland: 5, floodway: 1 }, { landHazards })).toBe(false);
  });
  test("one under the percent is ignored; one at it counts", () => {
    const def = { landHazards: { wetland: "out" }, hazardMinPercent: 10 } as const;
    expect([9.9, 10, 10.1].map((wetland) => matchesHazards({ wetland }, def))).toEqual([true, false, false]);
    expect([9.9, 10].map((wetland) => matchesHazards({ wetland }, { ...def, landHazards: { wetland: "only" } }))).toEqual([false, true]);
  });
  test("land never checked is left out unless asked for, and no rules changes nothing", () => {
    expect(matchesHazards(undefined, { landHazards: { wetland: "out" } })).toBe(false);
    expect(matchesHazards(undefined, { landHazards: { wetland: "out" }, includeUnchecked: true })).toBe(true);
    expect(matchesHazards({}, { landHazards: { wetland: "out" } })).toBe(true);
    for (const hazards of [undefined, {}, { floodway: 100 }]) {
      expect(matchesHazards(hazards, {})).toBe(true);
      expect(matchesHazards(hazards, { landHazards: {} })).toBe(true);
    }
  });
  test("they go with the other parcel filters", () => {
    const keep = landParcelFilter({ county: "Midland", who: "land", minParcelAcres: 5, landHazards: { flood100: "out" } }, Date.now());
    expect(keep({ useCode: "D1", acres: 6, hazards: {} })).toBe(true);
    expect(keep({ useCode: "D1", acres: 4, hazards: {} })).toBe(false);
    expect(keep({ useCode: "D1", acres: 6, hazards: { flood100: 3 } })).toBe(false);
  });
  test("a list asked for in words, or by the assistant, carries them", () => {
    const asked = (ask: string) => guessDefinition(ask)?.definition.landHazards;
    expect(asked("vacant lots not in a flood zone")).toEqual({ floodway: "out", flood100: "out" });
    expect(asked("land with no flood zones or wetlands")).toEqual({ floodway: "out", flood100: "out", wetland: "out" });
    expect(asked("ranch land with playa lakes")).toEqual({ playa: "only" });
    expect(asked("land outside the 500-year flood zone")).toEqual({ flood500: "out" });
    expect(asked("land without wetlands but in a floodway")).toEqual({ wetland: "out", floodway: "only" });
    expect(asked("flood-free vacant lots")).toEqual({ floodway: "out", flood100: "out" });
    expect(asked("vacant lots")).toBeUndefined();
    const def = definitionFromArgs({ who: "land", leave_out_hazards: ["floodway"], only_hazards: ["wetland"], hazard_min_percent: 5, include_unchecked: true });
    expect(def).toEqual({ county: "Midland", who: "land", landHazards: { floodway: "out", wetland: "only" }, hazardMinPercent: 5, includeUnchecked: true });
    expect(defaultTitle(def)).toContain("no floodway, with wetland");
    expect(definitionFromArgs({ who: "land", hazard_min_percent: 5 })).toEqual({ county: "Midland", who: "land" });
    expect(() => definitionFromArgs({ who: "land", leave_out_hazards: ["slope"] })).toThrow(/must be among/);
    expect(() => definitionFromArgs({ who: "land", leave_out_hazards: ["playa"], only_hazards: ["playa"] })).toThrow(/both/);
    expect(() => definitionFromArgs({ who: "land", leave_out_hazards: ["playa"], hazard_min_percent: 101 })).toThrow(/percent/);
    expect(() => definitionFromArgs({ who: "investor", leave_out_hazards: ["playa"] })).toThrow(/Land filters/);
  });
});

type World = { floodway: Mapped[]; flood100: Mapped[]; flood500: Mapped[]; wetland: Mapped[]; parcels: Record<string, [number, number][]>; down?: string };
type Mapped = { ring: [number, number][]; playa?: string };
const pace = { ...HAZARD_PACE };
const far = { ring: box(90000, 90000, 10) };

function serve(world: World) {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: { body?: URLSearchParams }) => {
    const url = String(input);
    const ask = new URLSearchParams(init?.body);
    if (world.down && url.includes(world.down)) return new Response("down", { status: 503 });
    const offset = Number(ask.get("resultOffset"));
    const size = Number(ask.get("resultRecordCount"));
    const page = (all: unknown[]) => Response.json({ features: all.slice(offset, offset + size), exceededTransferLimit: offset + size < all.length });
    if (url.startsWith(MIDLAND_PARCELS.layer)) {
      const ids = [...ask.get("where")!.matchAll(/'(\w+)'/g)].map((m) => m[1]);
      return page(ids.filter((id) => world.parcels[id]).map((id) => ({ attributes: { SU_NUM: id }, geometry: { rings: [world.parcels[id]] } })));
    }
    const kind = url.includes("Floodway") ? "floodway" : url.includes("100_Year") ? "flood100" : url.includes("500_Year") ? "flood500" : "wetland";
    return page(world[kind].map((m) => ({ attributes: { PLAYA: m.playa ?? null }, geometry: { rings: [m.ring] } })));
  }));
}

async function addParcels(t: ReturnType<typeof setup>, rows: { cadId: string; useCode?: string; accounts?: string[] }[]) {
  await t.run(async (ctx) => {
    for (const { cadId, useCode = "C1", accounts } of rows)
      await ctx.db.insert("parcels", { county: "Midland", cadId, useCode, accounts, siteAddress: `${cadId} ST`, addressKey: `cad:${cadId}`, looseKey: `cad:${cadId}`, owner: "LAND CO", mailing: { address: "9 HOME LN", city: "MIDLAND", state: "TX", zip: "79701" }, ownerOccupied: false, companyOwned: true, importedAt: "2026-12-01T00:00:00.000Z" });
  });
}
const kept = (t: ReturnType<typeof setup>) => t.run(async (ctx) => Object.fromEntries((await ctx.db.query("parcels").collect()).map((p) => [p.cadId, p.hazards ?? "not checked"])));
const check = async (t: ReturnType<typeof setup>) => {
  await t.action(internal.landHazards.sync, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
};
const world = (): World => ({
  // Three areas, so the layer is read in pages.
  floodway: [far], flood100: [{ ring: box(0, 0, 50, 100) }, { ring: box(1000, 0, 100), playa: "MI7" }, far], flood500: [far], wetland: [{ ring: box(0, 0, 100, 10) }],
  parcels: { R1: box(0, 0, 100), R2: box(1000, 0, 100), R3: box(3000, 0, 100), R5: box(1000, 100, 100), R9: box(0, 0, 100) },
});

describe("checking Midland's land against the maps", () => {
  beforeEach(() => {
    Object.assign(HAZARD_PACE, { parcels: 2, accounts: 2, mapPage: 2, retryMs: 0, waits: [0] });
    vi.useFakeTimers({ now: Date.parse("2026-12-20T09:40:00Z"), toFake: ["Date"] });
  });
  afterEach(() => {
    Object.assign(HAZARD_PACE, pace);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("keeps each percent, joins a split parcel's accounts, leaves buildings alone and land with no outline unchecked; a later run takes back what moved", async () => {
    const t = setup();
    await addParcels(t, [{ cadId: "R1" }, { cadId: "R2", accounts: ["R2", "R5"] }, { cadId: "R3", useCode: "D1" }, { cadId: "R4" }, { cadId: "R9", useCode: "F1" }]);
    const now = world();
    serve(now);
    await check(t);
    expect(await kept(t)).toEqual({ R1: { flood100: 50, wetland: 10 }, R2: { flood100: 50, playa: 50 }, R3: {}, R4: "not checked", R9: "not checked" });
    const state = () => t.query(internal.permits.sourceState, { source: HAZARD_SOURCE });
    expect(await state()).toMatchObject({ fetched: 4, added: 3, updated: 3 });
    // The owners the lists read were rebuilt with them.
    const [owner] = await t.run((ctx) => ctx.db.query("owners").collect());
    expect(owner.landParcels?.map((p) => p.hazards)).toContainEqual({ flood100: 50, wetland: 10 });
    expect(await t.action(internal.landHazards.sync, { ifStale: true })).toEqual({ skipped: true });

    now.flood100 = [{ ring: box(3000, 0, 25, 100) }];
    delete now.parcels.R1;
    await check(t);
    expect(await kept(t)).toMatchObject({ R1: "not checked", R2: {}, R3: { flood100: 25 } });
    expect(await state()).toMatchObject({ updated: 3 });
  });

  test.each(["Wetlands", "Floodway", "ParcelOwnership"])("with %s down, nothing is cleared or changed, and the failure is recorded", async (down) => {
    const t = setup();
    await addParcels(t, [{ cadId: "R1" }]);
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("parcels").first())!._id, { hazards: { floodway: 7 } }));
    serve({ ...world(), down });
    await check(t);
    expect(await kept(t)).toEqual({ R1: { floodway: 7 } });
    expect((await t.query(internal.permits.sourceState, { source: HAZARD_SOURCE }))?.error).toMatch(/HTTP 503/);
  });

  test("a map that comes back empty is a failure, not a county with no wetlands", async () => {
    const t = setup();
    await addParcels(t, [{ cadId: "R1" }]);
    serve({ ...world(), wetland: [] });
    await check(t);
    expect(await kept(t)).toEqual({ R1: "not checked" });
    expect((await t.query(internal.permits.sourceState, { source: HAZARD_SOURCE }))?.error).toMatch(/wetlands: the map is empty/);
  });

  test("a re-read of the district's roll keeps what was found", async () => {
    const t = setup();
    await addParcels(t, [{ cadId: "R1" }]);
    serve(world());
    await check(t);
    const row = { cadId: "R1", useCode: "C1", siteAddress: "R1 ST", addressKey: "cad:R1", looseKey: "cad:R1", owner: "NEW LAND CO", mailing: {}, ownerOccupied: false, companyOwned: true, acres: 2 };
    await t.mutation(internal.parcels.upsertRoll, { rows: [{ row, deeds: [], buildings: [], returnedMail: false, accounts: ["R1"] }], stamp: "2026-12-21T00:00:00.000Z", fileDate: "2026-12-01" });
    expect(await kept(t)).toEqual({ R1: { flood100: 50, wetland: 10 } });
  });
});
