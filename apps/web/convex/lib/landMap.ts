// Midland land screening. Only public account IDs go to the parcel service. The other
// providers receive the footprint alone. The results are map observations, not legal access.
import { MIDLAND_PARCELS } from "./parcels";

export type Point = [number, number]; // WGS84 longitude, latitude
export type Polygon = Point[][];
/** Null means a layer could not be checked. An empty array means no features were returned. */
export type LandMap = {
  rings: Polygon;
  wells: Point[] | null;
  pipelines: Point[][] | null;
  floodZones: string[] | null;
  roads: Point[][] | null;
  frontageFeet: number | null;
};

const RRC = "https://gis.rrc.texas.gov/server/rest/services/rrc_public/RRC_Public_Viewer_Srvs/MapServer";
const FEMA = "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28";
const NEAR_FEET = 100;
const TXDOT = "https://services.arcgis.com/KTcxiTD9dsQw4r7Z/arcgis/rest/services/TxDOT_Roadways/FeatureServer/0";
const MIDLAND_ROADS = "https://maps.midlandtexas.gov/arcgis/rest/services/ReferenceData/Transportation/FeatureServer/3";
const CITY = "https://services.arcgis.com/0H6bQdxd9223gQB5/arcgis/rest/services";

type Feature = {
  attributes?: Record<string, unknown>;
  geometry?: { rings?: unknown; paths?: unknown; x?: number; y?: number };
};
type Params = Record<string, string>;

/** ArcGIS also returns error objects with HTTP 200. Never use an incomplete result as an all-clear. */
async function query(layer: string, params: Params): Promise<Feature[]> {
  const body = new URLSearchParams({ f: "json", outSR: "4326", geometryPrecision: "7", returnGeometry: "true", where: "1=1", ...params }).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const url = layer + "/query";
    // Large rural parcel boundaries can readily exceed a normal URL length.
    const response = body.length < 1700 ? await fetch(url + "?" + body, { signal: controller.signal }) :
      await fetch(url, { signal: controller.signal, method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
    if (!response.ok) throw new Error("Map layer unavailable");
    const data = await response.json() as { features?: Feature[]; error?: unknown; exceededTransferLimit?: boolean };
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features)) throw new Error("Incomplete map layer");
    return data.features;
  } finally {
    clearTimeout(timer);
  }
}

function point(coords: unknown): Point {
  if (!Array.isArray(coords) || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1]) ||
      Math.abs(coords[0]) > 180 || Math.abs(coords[1]) > 90) throw new Error("Invalid coordinates");
  return [coords[0], coords[1]];
}

function paths(features: Feature[], key: "paths" | "rings"): Point[][] {
  const unique = new Map<string, Point[]>();
  let vertices = 0;
  for (const f of features) {
    const parts = f.geometry?.[key];
    if (!Array.isArray(parts) || !parts.length) throw new Error("Missing shape");
    for (const part of parts) {
      if (!Array.isArray(part) || part.length < (key === "rings" ? 4 : 2)) throw new Error("Invalid shape");
      const line = part.map(point);
      const end = line[line.length - 1];
      if (key === "rings" && (end[0] !== line[0][0] || end[1] !== line[0][1])) throw new Error("Open ring");
      if (line.length > 8000 || (vertices += line.length) > 20000) throw new Error("Map layer too large");
      // Two ownership shares sometimes map to the same geometry.
      unique.set(JSON.stringify(line), line);
    }
  }
  return [...unique.values()];
}

async function floodZones(area: Params): Promise<string[] | null> {
  const params = { ...area, returnGeometry: "false" };
  const zones = await query(FEMA, { ...params, outFields: "FLD_ZONE,ZONE_SUBTY" }).then((features) =>
    [...new Set(features.map(({ attributes: a }) => {
      if (typeof a?.FLD_ZONE !== "string" || !a.FLD_ZONE.trim()) throw new Error("Missing flood zone");
      const subtype = typeof a.ZONE_SUBTY === "string" ? a.ZONE_SUBTY.trim() : "";
      return a.FLD_ZONE.trim() + (subtype ? " · " + subtype : "");
    }))]).catch(() => null);
  if (zones?.length) return zones;

  // Parts of Midland have no NFHL polygon. Consult the city's two floodplain layers too.
  const local = await Promise.all([100, 500].map(async (years, i) => {
    const url = CITY + "/" + years + "_Year_Floodplain_Collab/FeatureServer/" + (6 + i);
    const hits = await query(url, { ...params, outFields: "OBJECTID" }).catch(() => null);
    return hits === null ? null : hits.length ? "Midland " + years + "-year floodplain" : "";
  }));
  const found = local.filter((s): s is string => Boolean(s));
  if (found.length) return found;
  return zones === null || local.includes(null) ? null : [];
}

async function roadLines(area: Params): Promise<Point[][] | null> {
  // TxDOT includes local and county roads. Check municipal centerlines where the state has no match.
  const params = { ...area, distance: String(NEAR_FEET), units: "esriSRUnit_Foot", maxAllowableOffset: "0.000005" };
  const get = (layer: string) => query(layer, params).then((fs) => paths(fs, "paths")).catch(() => null);
  const state = await get(TXDOT);
  if (state?.length) return state;
  const city = await get(MIDLAND_ROADS);
  if (city?.length) return city;
  return city === null || state === null ? null : [];
}

/**
 * Project road segments onto nearby exterior parcel edges in local feet. Count only
 * parallel runs (within 20 degrees) and merge overlapping projections so a divided
 * highway cannot double the result. This estimates frontage, not a right of access.
 */
export function estimateFrontage(rings: Polygon, roads: Point[][]): number | null {
  if (!rings.length) return null;
  if (!roads.length) return 0;
  const [lon, lat] = rings[0][0];
  const east = 365220 * Math.cos(lat * Math.PI / 180);
  const feet = ([x, y]: Point): Point => [(x - lon) * east, (y - lat) * 363800];
  const segments = roads.flatMap((road) => {
    const xy = road.map(feet);
    return xy.slice(1).map((p, i) => [xy[i], p]);
  });
  const angle = Math.tan(20 * Math.PI / 180);
  let length = 0;
  if (segments.length * rings.reduce((count, r) => count + r.length, 0) > 2_000_000) return null;
  for (const ring of rings) {
    const xy = ring.map(feet);
    // ArcGIS exterior rings run clockwise. Interior rings (holes) have the opposite winding.
    const area = xy.slice(1).reduce((sum, [x, y], i) => sum + xy[i][0] * y - xy[i][1] * x, 0);
    if (area >= 0) continue;
    for (let i = 1; i < xy.length; i++) {
      const [x, y] = xy[i - 1];
      const dx = xy[i][0] - x, dy = xy[i][1] - y;
      const size = Math.hypot(dx, dy);
      if (size < 0.01) continue;
      const along = ([u, v]: Point) => ((u - x) * dx + (v - y) * dy) / size;
      const across = ([u, v]: Point) => ((v - y) * dx - (u - x) * dy) / size;
      const spans: [number, number][] = [];
      for (const [a, b] of segments) {
        const ax = along(a), bx = along(b);
        let low = Math.max(0, Math.min(ax, bx)), high = Math.min(size, Math.max(ax, bx));
        if (low >= high) continue;
        const ay = across(a);
        const slope = (across(b) - ay) / (bx - ax);
        if (Math.abs(slope) > angle) continue;
        // Exterior is to the left. Allow 5 ft of offset on the interior for alignment error.
        if (Math.abs(slope) < 1e-9) {
          if (ay < -5 || ay > NEAR_FEET) continue;
        } else {
          const near = ax + (-5 - ay) / slope, far = ax + (NEAR_FEET - ay) / slope;
          low = Math.max(low, Math.min(near, far));
          high = Math.min(high, Math.max(near, far));
        }
        if (high > low) spans.push([low, high]);
      }
      let through = 0;
      for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
        length += Math.max(0, end - Math.max(start, through));
        through = Math.max(through, end);
      }
    }
  }
  return Math.round(length);
}

export async function loadLandMap(cadId: string, accounts: string[] = []): Promise<LandMap> {
  const missing: LandMap = { rings: [], wells: null, pipelines: null, floodZones: null, roads: null, frontageFeet: null };
  const ids = [...new Set([cadId, ...accounts])];
  if (ids.length > 100 || !ids.every((id) => /^R\d{1,12}$/.test(id))) return missing;
  const rings = await query(MIDLAND_PARCELS.layer, {
    where: "SU_NUM IN (" + ids.map((id) => "'" + id + "'").join(",") + ")",
    outFields: "SU_NUM",
  }).then((features) => paths(features, "rings")).catch(() => []);
  if (!rings.length) return missing;

  const area = {
    geometryType: "esriGeometryPolygon", geometry: JSON.stringify({ rings, spatialReference: { wkid: 4326 } }),
    inSR: "4326", spatialRel: "esriSpatialRelIntersects",
  };
  const [wells, pipelines, zones, roads] = await Promise.all([
    query(RRC + "/1", area).then((fs) => fs.map((f) => point([f.geometry?.x, f.geometry?.y]))).catch(() => null),
    // Layer 12 is all mapped pipelines. Layer 14 is limited to transmission lines.
    query(RRC + "/12", { ...area, maxAllowableOffset: "0.000005" }).then((fs) => paths(fs, "paths")).catch(() => null),
    floodZones(area),
    roadLines(area),
  ]);
  return { rings, wells, pipelines, floodZones: zones, roads, frontageFeet: roads ? estimateFrontage(rings, roads) : null };
}
