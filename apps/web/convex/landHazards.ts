"use node";
// Checks Midland's land against the flood zone and wetland maps (lib/landHazards.ts), weekly and after a deploy. The
// maps are small enough to hold whole, so each step reads them, then works through the roll's land: the city's outline
// of each parcel, and how much of it each hazard covers. Node's runtime for the memory. Free public maps only.
//
//   npx convex run landHazards:sync '{"ifStale":true,"background":true}'
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { FEET, coverage, isPlaya, shape, type HazardMaps, type Shape } from "./lib/landCoverage";
import { HAZARD_SOURCE, HAZARD_VERSION } from "./lib/landHazards";
import { MIDLAND_PARCELS } from "./lib/parcels";

const CITY = "https://services.arcgis.com/0H6bQdxd9223gQB5/arcgis/rest/services";
const WETLANDS = "https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/Wetlands/MapServer/0";
/** Midland County, for the one map that covers the whole country. */
const COUNTY_BOX = { geometry: "-102.2972,31.6446,-101.7679,32.1328", geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects" };

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** How long one step works before handing on to the next. */
const STEP_MS = 4 * 60 * 1000;
/** How many times a step may fail in a row before the check stops and records why. */
const STEP_TRIES = 5;
/** Parcels read from the roll at a time, accounts asked about in one request, and requests at once: more ran into the city's limit. */
export const HAZARD_PACE = { parcels: 2000, accounts: 150, atOnce: 3, mapPage: 500, retryMs: 60_000, waits: [0, 2_000, 6_000] };

type Feature = { attributes?: Record<string, unknown>; geometry?: { rings?: unknown } };

/** Every shape a query matches, page by page. An error or a short answer throws: half a map must never read as clear. */
async function readShapes(layer: string, params: Record<string, string>, what: string): Promise<Feature[]> {
  const all: Feature[] = [];
  for (;;) {
    const body = new URLSearchParams({
      f: "json", where: "1=1", returnGeometry: "true", outSR: String(FEET), orderByFields: "OBJECTID ASC",
      resultOffset: String(all.length), resultRecordCount: String(HAZARD_PACE.mapPage), ...params,
    });
    let answer: { features?: Feature[]; exceededTransferLimit?: boolean } | undefined;
    let last = "";
    for (const wait of HAZARD_PACE.waits) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      try {
        const response = await fetch(`${layer}/query`, {
          method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(60_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const read = await response.json();
        if (read.error || !Array.isArray(read.features)) throw new Error(read.error?.message ?? "no answer");
        answer = read;
        break;
      } catch (e) {
        last = e instanceof Error ? e.message : String(e);
      }
    }
    if (!answer?.features) throw new Error(`${what}: ${last}`);
    all.push(...answer.features);
    if (!answer.features.length && answer.exceededTransferLimit) throw new Error(`${what}: the answer stopped short`);
    if (!answer.exceededTransferLimit && answer.features.length < HAZARD_PACE.mapPage) return all;
  }
}

async function readMaps(): Promise<HazardMaps> {
  const read = async (what: string, layer: string, params: Record<string, string>) => {
    const features = await readShapes(layer, { outFields: "OBJECTID", geometryPrecision: "0", maxAllowableOffset: "3", ...params }, `Midland ${what}`);
    // Each of these has shapes today. An empty one is a map that moved, not a county with no flood zones.
    if (!features.length) throw new Error(`Midland ${what}: the map is empty`);
    return features.map((f) => ({ playa: isPlaya(f.attributes?.PLAYA), ...shape(f.geometry?.rings) }));
  };
  const [floodway, flood100, flood500, wetland] = await Promise.all([
    read("floodway", `${CITY}/Floodway_Collab/FeatureServer/4`, {}),
    read("100-year flood zone", `${CITY}/100_Year_Floodplain_Collab/FeatureServer/6`, { outFields: "OBJECTID,PLAYA" }),
    read("500-year flood zone", `${CITY}/500_Year_Floodplain_Collab/FeatureServer/7`, {}),
    read("wetlands", WETLANDS, COUNTY_BOX),
  ]);
  return { floodway, flood100, flood500, playa: flood100.filter((f) => f.playa), wetland };
}

/** The city's outline of each account that has one. */
async function outlines(accounts: string[]): Promise<Map<string, Shape[]>> {
  const found = new Map<string, Shape[]>();
  const wanted = [...new Set(accounts)].filter((a) => /^R\d{1,12}$/.test(a));
  const chunks: string[][] = [];
  for (let i = 0; i < wanted.length; i += HAZARD_PACE.accounts) chunks.push(wanted.slice(i, i + HAZARD_PACE.accounts));
  for (let i = 0; i < chunks.length; i += HAZARD_PACE.atOnce) {
    await Promise.all(chunks.slice(i, i + HAZARD_PACE.atOnce).map(async (ids) => {
      const where = `SU_NUM IN (${ids.map((id) => `'${id}'`).join(",")})`;
      for (const f of await readShapes(MIDLAND_PARCELS.layer, { where, outFields: "SU_NUM", geometryPrecision: "1" }, "Midland parcel outlines")) {
        const id = String(f.attributes?.SU_NUM ?? "").trim();
        try {
          found.set(id, [...(found.get(id) ?? []), shape(f.geometry?.rings)]);
        } catch {
          // An account with no drawn outline stays not checked.
        }
      }
    }));
  }
  return found;
}

type Result = { skipped?: true; scheduled?: true; more?: true; land?: number; checked?: number; changed?: number; error?: string };

export const sync = internalAction({
  args: {
    /** Skip when a clean check of this HAZARD_VERSION ran in the last week. */
    ifStale: v.optional(v.boolean()),
    /** Schedule the check and return at once: it takes a few minutes. */
    background: v.optional(v.boolean()),
    // Where a step picks up from the one before.
    from: v.optional(v.object({ cursor: v.union(v.string(), v.null()), land: v.number(), checked: v.number(), changed: v.number(), failures: v.number() })),
  },
  handler: async (ctx, { ifStale, background, from }): Promise<Result> => {
    if (ifStale) {
      const last = await ctx.runQuery(internal.permits.sourceState, { source: HAZARD_SOURCE });
      if (last && !last.error && last.fieldsVersion === HAZARD_VERSION && Date.now() - Date.parse(last.syncedAt) < WEEK_MS) return { skipped: true };
    }
    if (background) {
      await ctx.scheduler.runAfter(0, internal.landHazards.sync, {});
      return { scheduled: true };
    }
    const at = from ?? { cursor: null, land: 0, checked: 0, changed: 0, failures: 0 };
    const started = Date.now();
    let done = false;
    let error: string | undefined;
    try {
      const maps = await readMaps();
      while (!done && Date.now() - started < STEP_MS) {
        const page: { rows: { id: Id<"parcels">; accounts: string[] }[]; cursor: string; isDone: boolean } =
          await ctx.runQuery(internal.landHazardRows.page, { cursor: at.cursor, size: HAZARD_PACE.parcels });
        const drawn = await outlines(page.rows.flatMap((r) => r.accounts));
        const rows = page.rows.map(({ id, accounts }) => {
          const shapes = accounts.flatMap((a) => drawn.get(a) ?? []);
          return { id, hazards: shapes.length ? coverage(shapes, maps) : undefined };
        });
        for (let i = 0; i < rows.length; i += 500) at.changed += await ctx.runMutation(internal.landHazardRows.save, { rows: rows.slice(i, i + 500) });
        at.land += rows.length;
        at.checked += rows.filter((r) => r.hazards).length;
        at.cursor = page.cursor;
        at.failures = 0;
        done = page.isDone;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      at.failures++;
    }
    const { land, checked, changed } = at;
    // More to do, or a map server down for a moment: on from the same place.
    if (!done && at.failures < STEP_TRIES) {
      await ctx.scheduler.runAfter(error ? HAZARD_PACE.retryMs : 0, internal.landHazards.sync, { from: at });
      return { more: true, land, checked, changed, ...(error ? { error } : {}) };
    }
    await ctx.runMutation(internal.permits.recordSync, { source: HAZARD_SOURCE, fetched: land, added: checked, updated: changed, error, fieldsVersion: error ? undefined : HAZARD_VERSION });
    // The land lists read these off the owners: rebuilt when any parcel reads differently.
    if (changed) await ctx.scheduler.runAfter(0, internal.outreachRebuild.rebuild, {});
    return { land, checked, changed, ...(error ? { error } : {}) };
  },
});
