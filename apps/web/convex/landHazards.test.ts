import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { setup } from "./test.setup";
import { HAZARD_PACE } from "./landHazards";
import { HAZARD_LAYERS, HAZARD_SOURCE, PARCEL_SHAPES, hazardOf, hazardWord, isPlaya, isWet, mergeHazard, worseFlood } from "./lib/landHazards";
import { QUERY_WAITS } from "./parcels";

const pace = { ...HAZARD_PACE };
const waits = [...QUERY_WAITS];
beforeEach(() => {
  HAZARD_PACE.areas = 2;
  HAZARD_PACE.retryMs = 0;
  QUERY_WAITS.splice(0, QUERY_WAITS.length, 0);
  vi.useFakeTimers({ now: Date.parse("2026-12-13T09:40:00Z"), toFake: ["Date"] });
});
afterEach(() => {
  Object.assign(HAZARD_PACE, pace);
  QUERY_WAITS.splice(0, QUERY_WAITS.length, ...waits);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("what a mapped area says of a parcel", () => {
  test("the worse flood zone wins, a playa and a wetland are kept, and the 500-year zone is a note that blocks nothing", () => {
    expect(worseFlood("500", "100")).toBe("100");
    expect(worseFlood("floodway", "100")).toBe("floodway");
    expect(worseFlood(undefined, "500")).toBe("500");
    expect(mergeHazard({ flood: "500" }, { flood: "100", playa: true })).toEqual({ flood: "100", playa: true });
    expect(mergeHazard({ flood: "100" }, { wetland: true })).toEqual({ flood: "100", wetland: true });
    expect([isPlaya("Y"), isPlaya(1), isPlaya(" "), isPlaya(null), isPlaya("N"), isPlaya(0)]).toEqual([true, true, false, false, false, false]);
    expect(hazardOf("100", { PLAYA: "Y" })).toEqual({ flood: "100", playa: true });
    expect(hazardOf("100", { PLAYA: null })).toEqual({ flood: "100" });
    expect(hazardOf("wetland", {})).toEqual({ wetland: true });
    expect([isWet({ flood: "floodway" }), isWet({ flood: "100" }), isWet({ wetland: true }), isWet({ flood: "500" }), isWet({})]).toEqual([true, true, true, false, false]);
    expect(hazardWord({ flood: "floodway", wetland: true, hazardAt: "x" })).toBe("Floodway");
    expect(hazardWord({ flood: "100", playa: true, hazardAt: "x" })).toBe("Playa");
    expect(hazardWord({ flood: "100", hazardAt: "x" })).toBe("Flood zone");
    expect(hazardWord({ wetland: true, flood: "500", hazardAt: "x" })).toBe("Wetland");
    expect(hazardWord({ flood: "500", hazardAt: "x" })).toBe("500-year flood zone");
    // Checked and clear says nothing; never checked says so.
    expect(hazardWord({ hazardAt: "x" })).toBeUndefined();
    expect(hazardWord({})).toBe("Not checked");
  });
});

// A map of the test county: each layer's areas, and the parcels each area touches.
type Area = { id: number; playa?: string; touches: string[] };
type World = { floodway: Area[]; "100": Area[]; "500": Area[]; wetland: Area[]; shapes: string[]; down?: string };

function serve(world: World) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: { body?: string }) => {
      const url = String(input);
      const params = new URLSearchParams(init?.body ?? url.split("?")[1] ?? "");
      const layer = url.split("/query")[0];
      calls.push(layer);
      if (world.down && layer.includes(world.down)) return new Response("down", { status: 503 });
      const offset = Number(params.get("resultOffset") ?? 0);
      const size = Number(params.get("resultRecordCount") ?? 1000);
      const page = <T>(all: T[]) => ({ features: all.slice(offset, offset + size), exceededTransferLimit: offset + size < all.length });
      if (layer === PARCEL_SHAPES.layer) {
        const ask = params.get("geometry");
        if (!ask) return Response.json(page(world.shapes.map((id) => ({ attributes: { SU_NUM: id } }))));
        // The "shape" handed over names its area: [[kind index, area id]].
        const [[[kind, id]]] = (JSON.parse(ask) as { rings: number[][][] }).rings;
        const area = world[HAZARD_LAYERS[kind].kind].find((a) => a.id === id);
        return Response.json(page((area?.touches ?? []).map((cad) => ({ attributes: { SU_NUM: cad } }))));
      }
      const kind = HAZARD_LAYERS.findIndex((l) => l.layer === layer);
      return Response.json(page(world[HAZARD_LAYERS[kind].kind].map((a) => ({ attributes: { OBJECTID: a.id, PLAYA: a.playa ?? null }, geometry: { rings: [[[kind, a.id]]] } }))));
    }),
  );
  return calls;
}

async function addParcels(t: ReturnType<typeof setup>, ids: string[]) {
  await t.run(async (ctx) => {
    for (const cadId of ids)
      await ctx.db.insert("parcels", { county: "Midland", cadId, useCode: "C1", siteAddress: `${cadId} ST`, addressKey: `cad:${cadId}`, looseKey: `cad:${cadId}`, owner: "LAND CO", mailing: {}, ownerOccupied: false, companyOwned: true, importedAt: "2026-12-01T00:00:00.000Z" });
  });
}

const marks = async (t: ReturnType<typeof setup>) =>
  await t.run(async (ctx) => Object.fromEntries((await ctx.db.query("parcels").collect()).map((p) => [p.cadId, [p.hazardAt ? "checked" : "not checked", p.flood, p.playa ? "playa" : undefined, p.wetland ? "wetland" : undefined].filter(Boolean).join(" ")])));

describe("checking Midland's land against the flood and wetland maps", () => {
  test("each parcel is marked with what it touches; one with a shape that touches nothing is clear; one with no shape stays unchecked; a later run takes back what the maps no longer say", async () => {
    const t = setup();
    await addParcels(t, ["R1", "R2", "R3", "R4", "R5", "R6"]);
    const world: World = {
      floodway: [{ id: 1, touches: ["R1"] }],
      // Three areas, so the layer is read in two pages; R1 is in the floodway too, and R9 is a parcel we don't keep.
      "100": [{ id: 1, touches: ["R1", "R2"] }, { id: 2, playa: "Y", touches: ["R3"] }, { id: 3, touches: ["R9"] }],
      "500": [{ id: 1, touches: ["R2", "R4"] }],
      wetland: [{ id: 1, touches: ["R2"] }],
      // R6 has no shape on the city's map.
      shapes: ["R1", "R2", "R3", "R4", "R5", "R9"],
    };
    serve(world);
    await t.action(internal.landHazards.sync, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await marks(t)).toEqual({ R1: "checked floodway", R2: "checked 100 wetland", R3: "checked 100 playa", R4: "checked 500", R5: "checked", R6: "not checked" });
    const state = await t.query(internal.permits.sourceState, { source: HAZARD_SOURCE });
    // Six areas read. A parcel two layers mark counts once for each (R2: the floodplain, then the wetland).
    expect(state).toMatchObject({ fetched: 6, updated: 6 });
    expect(state?.error).toBeUndefined();
    // Checked within the week: the deploy's run is skipped.
    expect(await t.action(internal.landHazards.sync, { ifStale: true })).toEqual({ skipped: true });

    // The city redraws its map: R1 is out of everything, R5 is in the floodplain.
    vi.setSystemTime(Date.parse("2026-12-20T09:40:00Z"));
    world.floodway = [];
    world["100"] = [{ id: 1, touches: ["R2", "R5"] }, { id: 2, playa: "Y", touches: ["R3"] }];
    await t.action(internal.landHazards.sync, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await marks(t)).toEqual({ R1: "checked", R2: "checked 100 wetland", R3: "checked 100 playa", R4: "checked 500", R5: "checked 100", R6: "not checked" });
    expect(await t.query(internal.permits.sourceState, { source: HAZARD_SOURCE })).toMatchObject({ updated: 4 });
  });

  test("a re-read of the district's roll keeps a parcel's marks", async () => {
    const t = setup();
    await addParcels(t, ["R1"]);
    serve({ floodway: [], "100": [{ id: 1, playa: "Y", touches: ["R1"] }], "500": [], wetland: [], shapes: ["R1"] });
    await t.action(internal.landHazards.sync, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const row = { cadId: "R1", useCode: "C1", siteAddress: "R1 ST", addressKey: "cad:R1", looseKey: "cad:R1", owner: "NEW LAND CO", mailing: {}, ownerOccupied: false, companyOwned: true, acres: 2 };
    await t.mutation(internal.parcels.upsertRoll, { rows: [{ row, deeds: [], buildings: [], returnedMail: false, accounts: ["R1"] }], stamp: "2026-12-14T00:00:00.000Z", fileDate: "2026-12-01" });
    expect(await t.run(async (ctx) => (await ctx.db.query("parcels").collect()).map((p) => [p.owner, p.acres, p.flood, p.playa, Boolean(p.hazardAt)]))).toEqual([["NEW LAND CO", 2, "100", true, true]]);
  });

  test("a map that can't be read settles nothing: no parcel reads as clear on half a check, and the failure is recorded", async () => {
    const t = setup();
    await addParcels(t, ["R1", "R2"]);
    serve({ floodway: [], "100": [{ id: 1, touches: ["R1"] }], "500": [], wetland: [{ id: 1, touches: [] }], shapes: ["R1", "R2"], down: "wetlandsmapservice" });
    await t.action(internal.landHazards.sync, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await marks(t)).toEqual({ R1: "checked 100", R2: "not checked" });
    expect((await t.query(internal.permits.sourceState, { source: HAZARD_SOURCE }))?.error).toMatch(/wetlands: HTTP 503/);
  });
});
