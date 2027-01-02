"use node";
import { createHash } from "node:crypto";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { DISTRICT_ROLL } from "./lib/districtRoll";
import { attorneyDate, attorneyLink, readAttorneyArchive } from "./lib/mcadAttorney";
import { readWebFile, webLink } from "./lib/mcadWeb";
import { MAX_FILE_BYTES, Unreadable } from "./lib/sheet";

// The listing and the chosen file are public MCAD URLs. Never follow a redirect to another host.
async function download(url: string, limit: number, ms = 60_000) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(ms) });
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

/** The web file holds every table behind the district's website. */
const MAX_WEB_BYTES = 200 * 1024 * 1024;
const why = (e: unknown, name: string) => (e instanceof Unreadable ? e.message : `Couldn’t download the MCAD ${name}.`);
const isZip = (b: Buffer) => b.length > 4 && b.readUInt32LE(0) === 0x04034b50;

async function attorneyFile(html: string) {
  const link = attorneyLink(html);
  if (link.year > new Date().getUTCFullYear()) throw new Unreadable("The listed tax year is in the future.");
  const zip = await download(link.url, MAX_FILE_BYTES);
  if (!isZip(zip)) throw new Unreadable("MCAD did not return a ZIP file.");
  // One that can't be read is still kept for staff to look at, when it is the only file there is.
  const read = await readAttorneyArchive(zip, link.year).catch(() => undefined);
  let fileDate = read?.snapshotDate ?? read?.fileDate;
  try {
    fileDate ??= attorneyDate(zip);
  } catch {
    // No date to go by.
  }
  return { ...link, zip, fileDate, bankrupt: read && new Set(read.bankrupt) };
}

async function webFile(html: string, bankrupt?: ReadonlySet<string>) {
  const url = webLink(html);
  const zip = await download(url, MAX_WEB_BYTES, 240_000);
  if (!isZip(zip)) throw new Unreadable("The MCAD Web File is not a ZIP file.");
  const read = await readWebFile(zip, bankrupt);
  if (read.fileDate > new Date().toISOString().slice(0, 10)) throw new Unreadable("The MCAD Web File is dated in the future.");
  return { url, read, digest: createHash("sha256").update(zip).digest("hex") };
}

/** Looks at both files the district posts with balances, and hands over the one written last. */
export const pull = internalAction({
  args: { attempt: v.number() },
  handler: async (ctx, { attempt }): Promise<void> => {
    if (!await ctx.runQuery(internal.mcadSync.pending, { attempt })) return;
    try {
      const html = (await download(DISTRICT_ROLL.page, 3 * 1024 * 1024)).toString("utf8");
      const problems: string[] = [];
      const attorney = await attorneyFile(html).catch((e) => void problems.push(why(e, "Delinquent Attorney File")));
      const web = await webFile(html, attorney?.bankrupt).catch((e) => void problems.push(why(e, "Web File")));
      if (web && (!attorney?.fileDate || web.read.fileDate >= attorney.fileDate)) {
        if (!attorney?.bankrupt) problems.push("Bankruptcies couldn’t be checked.");
        // Only what is owed and by whom is kept, not the district's whole website.
        const originalId = await ctx.storage.store(new Blob([JSON.stringify(web.read)], { type: "application/json" }));
        await ctx.runMutation(internal.mcadSync.arrived, { attempt, kind: "web", year: web.read.year, url: web.url, digest: web.digest, fileDate: web.read.fileDate, originalId, ...(problems.length ? { note: problems.join(" ") } : {}) });
        return;
      }
      if (!attorney) throw new Unreadable([...new Set(problems)].join(" "));
      const { zip, year, url, fileDate } = attorney;
      const digest = createHash("sha256").update(zip).digest("hex");
      const originalId = await ctx.storage.store(new Blob([new Uint8Array(zip)], { type: "application/zip" }));
      await ctx.runMutation(internal.mcadSync.arrived, { attempt, kind: "attorney", year, url, digest, originalId, ...(fileDate ? { fileDate } : {}), ...(problems.length ? { note: problems.join(" ") } : {}) });
    } catch (e) {
      const error = e instanceof Unreadable ? e.message : "Couldn’t download the MCAD file. The last list was kept.";
      await ctx.runMutation(internal.mcadSync.failed, { attempt, error });
    }
  },
});
