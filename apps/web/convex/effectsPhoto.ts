"use node";
// The tall photo an AI effects scene is made from (lib/effects.ts tallCrop): the middle 9:16 of our real photo,
// nothing added or changed, stored as a JPEG for Higgsfield to fetch. In the Node runtime for the JPEG reader.
import { v } from "convex/values";
import jpeg from "jpeg-js";
import { internalAction } from "./_generated/server";
import { cropToTall } from "./lib/effects";

/** The URL of the photo's tall crop, or null when it can't be read as a JPEG (the original is sent instead). */
export const tall = internalAction({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }): Promise<string | null> => {
    const blob = await ctx.storage.get(storageId);
    if (!blob) return null;
    try {
      const photo = jpeg.decode(new Uint8Array(await blob.arrayBuffer()), { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 60, maxMemoryUsageInMB: 512 });
      const out = jpeg.encode(cropToTall(photo), 92);
      const id = await ctx.storage.store(new Blob([new Uint8Array(out.data)], { type: "image/jpeg" }));
      return await ctx.storage.getUrl(id);
    } catch {
      return null;
    }
  },
});
