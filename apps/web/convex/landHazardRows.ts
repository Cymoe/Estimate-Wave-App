// The parcels side of the flood and wetland check (landHazards.ts): which land to check, and what was found.
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { MIDLAND_PARCELS, isLandUse } from "./lib/parcels";
import { HAZARDS } from "./lib/landHazards";
import { rollUse } from "./outreach";
import { landHazardPercents } from "./schema";

/** One page of the roll, its land only, each with every account it is on the city's map under. */
export const page = internalQuery({
  args: { cursor: v.union(v.string(), v.null()), size: v.number() },
  handler: async (ctx, { cursor, size }) => {
    const read = await ctx.db
      .query("parcels")
      .withIndex("by_county_and_address_key", (q) => q.eq("county", MIDLAND_PARCELS.county))
      .paginate({ cursor, numItems: size });
    const rows = read.page
      .filter((p) => !p.retiredAt && (isLandUse(p.useCode) || isLandUse(rollUse(p))))
      .map((p) => ({ id: p._id, accounts: [...new Set([p.cadId, ...(p.accounts ?? [])])] }));
    return { rows, cursor: read.continueCursor, isDone: read.isDone };
  },
});

/** Keeps what was found: all five at once, so a parcel is never half checked. Returns how many now read differently. */
export const save = internalMutation({
  args: { rows: v.array(v.object({ id: v.id("parcels"), hazards: v.optional(landHazardPercents) })) },
  handler: async (ctx, { rows }) => {
    let changed = 0;
    for (const { id, hazards } of rows) {
      const parcel = await ctx.db.get(id);
      if (!parcel) continue;
      const was = parcel.hazards;
      if (Boolean(was) === Boolean(hazards) && HAZARDS.every((k) => was?.[k] === hazards?.[k])) continue;
      await ctx.db.patch(id, { hazards });
      changed++;
    }
    return changed;
  },
});
