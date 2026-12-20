"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import { loadLandMap, type LandMap } from "./lib/landMap";

// The browser supplies only internal IDs. Resolve public account numbers after checking
// membership and current ownership. Never send contact or deal details to GIS services.
export const map = action({
  args: { organizationId: v.id("organizations"), contactId: v.id("outreachContacts"), parcelId: v.id("parcels") },
  handler: async (ctx, target): Promise<LandMap> => {
    const { cadId, accounts } = await ctx.runQuery(internal.landDeals.mapParcel, target);
    return loadLandMap(cadId, accounts);
  },
});
