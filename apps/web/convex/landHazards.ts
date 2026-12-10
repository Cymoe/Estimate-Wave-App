// Marks Midland's parcels that touch a flood zone or a wetland (lib/landHazards.ts), weekly and after a deploy.
// Each mapped area is handed to the city's parcel layer, which answers with the parcels it touches; then every
// parcel that has a shape on the city's map is settled as checked, so what touched nothing reads as clear and what
// has no shape stays "not checked". A few thousand small requests, in steps well inside an action's time.
//
//   npx convex run landHazards:sync '{"ifStale":true,"background":true}'
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation } from "./_generated/server";
import { HAZARD_LAYERS, HAZARD_SOURCE, HAZARD_VERSION, PARCEL_SHAPES, hazardOf, hasMark, mergeHazard, sameHazard, type Hazard } from "./lib/landHazards";
import { MIDLAND_PARCELS } from "./lib/parcels";
import { query, type Feature } from "./parcels";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** How long one step reads before handing on to the next. */
const STEP_MS = 4 * 60 * 1000;
/** How many times a step may fail in a row before the check stops and records why. */
const STEP_TRIES = 5;
/**
 * Mapped areas read at a time, and how many of them ask the parcel layer at once: the city's server allows only so
 * many requests a minute, and eight at once ran into that. Tests lower the first.
 */
export const HAZARD_PACE = { areas: 40, atOnce: 3, retryMs: 60_000 };
const MARK_ROWS = 300;
const SETTLE_ROWS = 500;

const flood = v.union(v.literal("floodway"), v.literal("100"), v.literal("500"));
const hit = v.object({ cadId: v.string(), flood: v.optional(flood), playa: v.optional(v.boolean()), wetland: v.optional(v.boolean()) });

/**
 * Keeps what this run found of each parcel: added to what the same run already found of it (a lot in the floodplain
 * and on a wetland), in place of what an earlier run said. Returns how many parcels now read differently.
 */
export const mark = internalMutation({
  args: { hits: v.array(hit), stamp: v.string() },
  handler: async (ctx, { hits, stamp }) => {
    let changed = 0;
    for (const { cadId, ...found } of hits) {
      const parcel = await ctx.db.query("parcels").withIndex("by_cad_id", (q) => q.eq("cadId", cadId)).first();
      if (!parcel || parcel.county !== MIDLAND_PARCELS.county) continue;
      const now: Hazard = parcel.hazardAt === stamp ? mergeHazard(parcel, found) : mergeHazard(found, {});
      if (parcel.hazardAt === stamp && sameHazard(parcel, now)) continue;
      if (!parcel.hazardAt || !sameHazard(parcel, now)) changed++;
      await ctx.db.patch(parcel._id, { flood: now.flood, playa: now.playa, wetland: now.wetland, hazardAt: stamp });
    }
    return changed;
  },
});

/**
 * After the mapped areas: these parcels have a shape on the city's map, so each one this run found nothing against
 * is clear. One never checked before is stamped; one an earlier run marked loses its marks. Returns how many changed.
 */
export const settle = internalMutation({
  args: { cadIds: v.array(v.string()), stamp: v.string() },
  handler: async (ctx, { cadIds, stamp }) => {
    let changed = 0;
    for (const cadId of cadIds) {
      const parcel = await ctx.db.query("parcels").withIndex("by_cad_id", (q) => q.eq("cadId", cadId)).first();
      if (!parcel || parcel.county !== MIDLAND_PARCELS.county || parcel.hazardAt === stamp) continue;
      if (parcel.hazardAt && !hasMark(parcel)) continue;
      await ctx.db.patch(parcel._id, { flood: undefined, playa: undefined, wetland: undefined, hazardAt: stamp });
      changed++;
    }
    return changed;
  },
});

/** The district account numbers of the parcels that touch one mapped area. */
async function touching(area: Feature, wkid: number): Promise<string[]> {
  const rings = area.geometry?.rings;
  if (!rings?.length) return [];
  const ids: string[] = [];
  for (let offset = 0; ; ) {
    const answer = await query(
      PARCEL_SHAPES.layer,
      {
        where: "1=1",
        geometry: JSON.stringify({ rings, spatialReference: { wkid } }),
        geometryType: "esriGeometryPolygon",
        inSR: String(wkid),
        spatialRel: "esriSpatialRelIntersects",
        outFields: PARCEL_SHAPES.id,
        orderByFields: "OBJECTID ASC",
        resultOffset: String(offset),
        resultRecordCount: String(PARCEL_SHAPES.pageSize),
      },
      "Midland parcels in a mapped area",
    );
    const features = answer.features ?? [];
    for (const f of features) {
      const id = f.attributes?.[PARCEL_SHAPES.id];
      if (typeof id === "string" && id.trim()) ids.push(id.trim());
    }
    offset += features.length;
    if (features.length === 0 || !answer.exceededTransferLimit) return ids;
  }
}

type Result = { skipped?: true; scheduled?: true; next?: string; areas?: number; changed?: number; error?: string };

export const sync = internalAction({
  args: {
    /** Skip when a clean check of this HAZARD_VERSION ran in the last week. */
    ifStale: v.optional(v.boolean()),
    /** Schedule the check and return at once: it takes a few minutes. */
    background: v.optional(v.boolean()),
    // Where a step picks up from the one before.
    stamp: v.optional(v.string()),
    layer: v.optional(v.number()),
    offset: v.optional(v.number()),
    areas: v.optional(v.number()),
    changed: v.optional(v.number()),
    failures: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<Result> => {
    if (args.ifStale && args.stamp === undefined) {
      const last = await ctx.runQuery(internal.permits.sourceState, { source: HAZARD_SOURCE });
      if (last && !last.error && last.fieldsVersion === HAZARD_VERSION && Date.now() - Date.parse(last.syncedAt) < WEEK_MS) return { skipped: true };
    }
    if (args.background) {
      await ctx.scheduler.runAfter(0, internal.landHazards.sync, {});
      return { scheduled: true };
    }
    const stamp = args.stamp ?? new Date().toISOString();
    let layer = args.layer ?? 0;
    let offset = args.offset ?? 0;
    let areas = args.areas ?? 0;
    let changed = args.changed ?? 0;
    const started = Date.now();
    let error: string | undefined;
    let done = false;
    try {
      while (Date.now() - started < STEP_MS) {
        const source = HAZARD_LAYERS[layer];
        if (source) {
          // A page of this layer's mapped areas, with their shapes.
          const answer = await query(
            source.layer,
            { where: "1=1", outFields: source.fields, returnGeometry: "true", outSR: String(source.wkid), orderByFields: "OBJECTID ASC", resultOffset: String(offset), resultRecordCount: String(HAZARD_PACE.areas), ...source.params },
            `Midland ${source.kind === "wetland" ? "wetlands" : "flood zones"}`,
          );
          const features = answer.features ?? [];
          const found = new Map<string, Hazard>();
          for (let i = 0; i < features.length; i += HAZARD_PACE.atOnce) {
            await Promise.all(
              features.slice(i, i + HAZARD_PACE.atOnce).map(async (area) => {
                const says = hazardOf(source.kind, area.attributes);
                for (const id of await touching(area, source.wkid)) found.set(id, mergeHazard(found.get(id) ?? {}, says));
              }),
            );
          }
          const hits = [...found].map(([cadId, h]) => ({ cadId, ...h }));
          for (let i = 0; i < hits.length; i += MARK_ROWS) changed += await ctx.runMutation(internal.landHazards.mark, { hits: hits.slice(i, i + MARK_ROWS), stamp });
          areas += features.length;
          offset += features.length;
          if (features.length === 0 || (!answer.exceededTransferLimit && features.length < HAZARD_PACE.areas)) {
            layer++;
            offset = 0;
          }
          continue;
        }
        // Every layer read: a page of the parcels that have a shape, settled as checked.
        const answer = await query(
          PARCEL_SHAPES.layer,
          { where: "1=1", outFields: PARCEL_SHAPES.id, orderByFields: "OBJECTID ASC", resultOffset: String(offset), resultRecordCount: String(PARCEL_SHAPES.pageSize) },
          "Midland parcel shapes",
        );
        const features = answer.features ?? [];
        const ids = [...new Set(features.flatMap((f) => (typeof f.attributes?.[PARCEL_SHAPES.id] === "string" && (f.attributes[PARCEL_SHAPES.id] as string).trim() ? [(f.attributes[PARCEL_SHAPES.id] as string).trim()] : [])))];
        for (let i = 0; i < ids.length; i += SETTLE_ROWS) changed += await ctx.runMutation(internal.landHazards.settle, { cadIds: ids.slice(i, i + SETTLE_ROWS), stamp });
        offset += features.length;
        if (features.length === 0 || !answer.exceededTransferLimit) {
          done = true;
          break;
        }
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const next = { stamp, layer, offset, areas, changed };
    if (!done && !error) {
      await ctx.scheduler.runAfter(0, internal.landHazards.sync, next);
      return { next: `${layer}:${offset}`, areas, changed };
    }
    // A failure partway (a map server down for a moment): the same page again a minute later.
    const failures = (args.failures ?? 0) + 1;
    if (error && failures < STEP_TRIES) {
      await ctx.scheduler.runAfter(HAZARD_PACE.retryMs, internal.landHazards.sync, { ...next, failures });
      return { next: `${layer}:${offset}`, areas, changed, error };
    }
    // Stopped short: nothing was settled, so no parcel reads as clear on half a check. The next run starts over.
    await ctx.runMutation(internal.permits.recordSync, { source: HAZARD_SOURCE, fetched: areas, added: 0, updated: changed, error, fieldsVersion: error ? undefined : HAZARD_VERSION });
    // Outreach's land lists read the marks off the owners: rebuilt when any parcel reads differently.
    if (!error && changed > 0) await ctx.scheduler.runAfter(0, internal.outreachRebuild.rebuild, {});
    return { areas, changed, ...(error ? { error } : {}) };
  },
});
