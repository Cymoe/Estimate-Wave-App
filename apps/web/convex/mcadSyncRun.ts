"use node";
import { createHash } from "node:crypto";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { DISTRICT_ROLL } from "./lib/districtRoll";
import { attorneyLink } from "./lib/mcadAttorney";
import { MAX_FILE_BYTES, Unreadable } from "./lib/sheet";

// The listing and the chosen file are public MCAD URLs. Never follow a redirect to another host.
async function download(url: string, limit: number) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) throw new Unreadable("MCAD download failed (HTTP " + response.status + ").");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Unreadable("MCAD returned a file above the size limit.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export const pull = internalAction({
  args: { attempt: v.number() },
  handler: async (ctx, { attempt }): Promise<void> => {
    if (!await ctx.runQuery(internal.mcadSync.pending, { attempt })) return;
    try {
      const html = (await download(DISTRICT_ROLL.page, 3 * 1024 * 1024)).toString("utf8");
      const link = attorneyLink(html);
      if (link.year > new Date().getUTCFullYear()) throw new Unreadable("The listed tax year is in the future.");
      const zip = await download(link.url, MAX_FILE_BYTES);
      if (zip.readUInt32LE(0) !== 0x04034b50) throw new Unreadable("MCAD did not return a ZIP file.");
      const digest = createHash("sha256").update(zip).digest("hex");
      const originalId = await ctx.storage.store(new Blob([new Uint8Array(zip)], { type: "application/zip" }));
      await ctx.runMutation(internal.mcadSync.arrived, { attempt, ...link, digest, originalId });
    } catch (e) {
      const error = e instanceof Unreadable ? e.message : "Couldn’t download the MCAD file. The last list was kept.";
      await ctx.runMutation(internal.mcadSync.failed, { attempt, error });
    }
  },
});
