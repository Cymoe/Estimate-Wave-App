import { afterEach, describe, expect, test, vi } from "vitest";
import { estimateFrontage, loadLandMap, type Point } from "./lib/landMap";

afterEach(() => vi.unstubAllGlobals());

const at = (east: number, north: number): Point => [-102 + east / (365220 * Math.cos(32 * Math.PI / 180)), 32 + north / 363800];
// Clockwise parcel exterior, 200 by 250 ft.
const lot = [at(0, 0), at(0, 250), at(200, 250), at(200, 0), at(0, 0)];
const southRoad = [at(-50, -30), at(280, -30)];
const feature = (geometry: unknown) => ({ geometry });

function stubGIS(layer: (url: URL) => unknown) {
  const calls: URL[] = [];
  vi.stubGlobal("fetch", async (input: string, options?: RequestInit) => {
    const url = new URL(input);
    if (options?.body) url.search = String(options.body);
    calls.push(url);
    const response = layer(url);
    return new Response(JSON.stringify(Array.isArray(response) ? { features: response } : response));
  });
  return calls;
}

describe("Midland parcel screening", () => {
  test("the footprint alone is shared with other layers, one boundary for duplicate account shares", async () => {
    const pipeline = [at(100, -20), at(100, 300)];
    const calls = stubGIS(({ pathname }) => {
      if (pathname.includes("ParcelOwnership")) return [feature({ rings: [lot] }), feature({ rings: [lot] })];
      if (pathname.includes("/28/")) return [{ attributes: { FLD_ZONE: "AE", ZONE_SUBTY: "FLOODWAY" } }];
      if (pathname.includes("/1/")) return [feature({ x: -102, y: 32 })];
      if (pathname.includes("/12/")) return [feature({ paths: [pipeline] })];
      if (pathname.includes("TxDOT")) return [feature({ paths: [southRoad] })];
    });
    const result = await loadLandMap("R000000123", ["R000000123", "R000000124"]);
    expect(result).toEqual({ rings: [lot], wells: [[-102, 32]], pipelines: [pipeline], roads: [southRoad], floodZones: ["AE · FLOODWAY"], frontageFeet: 200 });
    expect(calls).toHaveLength(5);
    expect(calls[0].searchParams.get("where")).toBe("SU_NUM IN ('R000000123','R000000124')");
    expect(calls[0].searchParams.get("outFields")).toBe("SU_NUM");
    for (const url of calls.slice(1)) {
      expect(url.href).not.toContain("R000000123");
      expect(JSON.parse(url.searchParams.get("geometry")!).rings).toEqual([lot]);
      expect(url.searchParams.get("spatialRel")).toBe("esriSpatialRelIntersects");
      expect(url.searchParams.get("distance")).toBe(url.pathname.includes("TxDOT") ? "100" : null);
    }
  });

  test("missing or unsafe parcel ids and invalid shapes never trigger a search elsewhere", async () => {
    const calls = stubGIS(() => [feature({ rings: [lot.slice(1)] })]);
    expect((await loadLandMap("R1' OR 1=1")).rings).toEqual([]);
    expect((await loadLandMap("Ector:1234")).rings).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(await loadLandMap("R000000123")).toEqual({ rings: [], wells: null, pipelines: null, roads: null, frontageFeet: null, floodZones: null });
    expect(calls).toHaveLength(1);
  });

  test("errors and partial layers show unknown while valid empty layers stay distinct", async () => {
    stubGIS(({ pathname }) => {
      if (pathname.includes("ParcelOwnership")) return [feature({ rings: [lot] })];
      if (pathname.includes("/1/")) return { features: [], exceededTransferLimit: true };
      if (pathname.includes("/12/")) return { error: { code: 500 } };
      if (pathname.includes("TxDOT")) throw new Error("unavailable");
      return [];
    });
    expect(await loadLandMap("R123")).toMatchObject({ wells: null, pipelines: null, roads: null, frontageFeet: null, floodZones: [] });
  });

  test("local floodplain and road layers supplement empty results and outage", async () => {
    stubGIS(({ pathname }) => {
      if (pathname.includes("ParcelOwnership")) return [feature({ rings: [lot] })];
      if (pathname.includes("100_Year")) return [{ attributes: { OBJECTID: 22 } }];
      if (pathname.includes("Transportation")) return [feature({ paths: [southRoad] })];
      if (pathname.includes("TxDOT")) return { error: { code: 500 } };
      return [];
    });
    expect(await loadLandMap("R123")).toMatchObject({ wells: [], pipelines: [], roads: [southRoad], frontageFeet: 200, floodZones: ["Midland 100-year floodplain"] });
  });

  test("a service failure can never produce an empty flood screen", async () => {
    stubGIS(({ pathname }) => {
      if (pathname.includes("ParcelOwnership")) return [feature({ rings: [lot] })];
      if (pathname.includes("NFHL")) throw new Error("offline");
      return [];
    });
    expect(await loadLandMap("R123")).toMatchObject({ roads: [], frontageFeet: 0, floodZones: null });
  });
});

describe("estimated frontage", () => {
  test("overlap, corners, split roads, distant and interior roads", () => {
    const divided = [at(70, -55), at(150, -55)];
    const east = [at(245, 90), at(245, 400)];
    expect(estimateFrontage([lot], [southRoad, divided, east])).toBe(360);
    expect(estimateFrontage([lot], [divided])).toBe(80);
    expect(estimateFrontage([lot], [[at(0, -101), at(200, -101)], [at(0, 70), at(200, 70)]])).toBe(0);
    expect(estimateFrontage([lot], [[at(10, -30), at(60, -30), at(95, -30)]])).toBe(85);
  });

  test("no frontage for a perpendicular road ending at an edge or an interior hole", () => {
    const hole = [at(75, 70), at(135, 70), at(135, 150), at(75, 150), at(75, 70)];
    expect(estimateFrontage([lot, hole], [[at(100, -200), at(100, 0)], [at(85, 115), at(120, 115)]])).toBe(0);
  });
});
