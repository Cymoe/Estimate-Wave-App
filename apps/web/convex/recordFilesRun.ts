"use node";
// Reads a county list and checks it, then saves it once staff say so (recordFiles.ts), in Convex's Node runtime: a
// whole county's file is held at once, which the default runtime's 64 MB doesn't allow for.
import { createHash } from "node:crypto";
import { brotliDecompressSync } from "node:zlib";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import type { Unclear } from "./recordFiles";
import { recordKind } from "./schema";
import { readRecordFile, type RecordKind, type RecordLine } from "./lib/signals";
import { attorneyLayout, readAttorneyArchive } from "./lib/mcadAttorney";
import { MAX_FILE_BYTES, Unreadable, fileText } from "./lib/sheet";

/** Rows matched in one step (signals.ts UPLOAD_CHUNK). */
const STEP = 150;
const json = (x: unknown) => new Blob([JSON.stringify(x)], { type: "application/json" });
const SKIPPED_ALL: Partial<Record<RecordKind, string>> = {
  lien: "Every lien on it has been released.",
  fire: "None of these are fires at a building that can go on a list.",
  tax_suit: "Every case on it was dismissed or paid.",
};
const why = (err: unknown) => (err instanceof Error ? err.message : "server error");

/** Puts a list the owner's agent sent in parts back together (recordFiles.ts agentPart). One that isn't what was sent is dropped. */
export const assemble = internalAction({
  args: { importId: v.string(), county: v.string(), kind: recordKind, source: v.optional(v.literal("cad")), name: v.string() },
  handler: async (ctx, { importId, ...list }): Promise<void> => {
    try {
      const parts = await ctx.runQuery(internal.recordFiles.agentParts, { importId });
      // Put together already, by the same last part sent twice.
      if (!parts.length) return;
      const csv = brotliDecompressSync(Buffer.from(parts.join(""), "base64"), { maxOutputLength: MAX_FILE_BYTES }).toString("utf8");
      if (createHash("sha256").update([list.county, list.kind, list.source ?? "", csv].join("\n")).digest("hex") !== importId) throw new Error("not the list that was sent");
      const storageId = await ctx.storage.store(new Blob([csv], { type: "text/csv" }));
      await ctx.runMutation(internal.recordFiles.agentFile, { importId, storageId, ...list });
    } catch {
      await ctx.runMutation(internal.recordFiles.dropParts, { importId });
    }
  },
});

/** Reads the file and says what saving it would do. Nothing goes on a list. */
export const check = internalAction({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }): Promise<void> => {
    const f = await ctx.runQuery(internal.recordFiles.get, { id });
    if (!f || f.status !== "checking") return;
    let raw: Uint8Array | undefined;
    try {
      const blob = await ctx.storage.get(f.originalId);
      if (!blob) throw new Unreadable("The file is gone.");
      raw = new Uint8Array(await blob.arrayBuffer());
      const direct = f.mcad ? await readAttorneyArchive(raw, f.mcad.year) : undefined;
      const file = direct?.file ?? readRecordFile(fileText(raw), f.kind);
      const today = new Date().toISOString().slice(0, 10);
      let mcad, principal;
      if (direct) {
        const fileDate = direct.snapshotDate ?? direct.fileDate;
        if (!fileDate || fileDate > today) throw new Unreadable("MCAD did not supply a usable file date. No balances were updated.");
        const homes: RecordLine[] = [];
        for (let i = 0; i < file.rows.length; i += STEP) {
          const rows = file.rows.slice(i, i + STEP);
          homes.push(...await ctx.runQuery(internal.signals.directMatches, { rows }));
        }
        if (!homes.length) throw new Unreadable("No residential accounts matched the Midland property roll. Check the file and the roll.");
        mcad = { fileDate, snapshot: Boolean(direct.snapshotDate), excluded: file.rows.length - homes.length };
        if (direct.principal) principal = { ...direct.principal, multi: homes.filter(r => (r.yearsOwed ?? 0) >= 2).length };
        file.rows = homes.sort((a, b) => (b.yearsOwed ?? 0) - (a.yearsOwed ?? 0) || (b.owedCents ?? 0) - (a.owedCents ?? 0));
      }
      if (!file.rows.length)
        throw new Unreadable(
          file.foreclosures ? "Every row is a foreclosure notice. Add those homes in Auction, and don't contact the owners."
          : file.skipped ? SKIPPED_ALL[f.kind] ?? "Every row was left out."
          : file.paid ? "Nobody on it owes anything."
          : f.kind === "lien" ? "It doesn't say who owes. It needs a heading such as Debtor or Property Address."
          : f.kind === "heirship" ? "It doesn't say who died. It needs a heading such as Decedent."
          : "No names or addresses were found in it. It needs a heading row, such as Owner, Address or Case Number.",
        );
      let matched = direct ? file.rows.length : 0;
      let unclear = 0;
      for (let i = 0; !direct && i < file.rows.length; i += STEP) {
        const r = await ctx.runQuery(internal.signals.previewRows, { county: f.county, kind: f.kind, source: f.source, rows: file.rows.slice(i, i + STEP) });
        matched += r.matched;
        unclear += r.unclear;
      }
      if (!matched && !unclear) throw new Unreadable(`None of the ${file.rows.length.toLocaleString("en-US")} rows match a property here. Check that it's the right county, and has a heading row such as Owner or Address.`);
      const newest = file.rows.reduce<string | undefined>((a, r) => (r.date && r.date <= today && (!a || r.date > a) ? r.date : a), undefined);
      await ctx.runMutation(internal.recordFiles.checked, {
        id, rowsId: await ctx.storage.store(json(file.rows)), mcad, principal,
        found: { read: file.read, rows: file.rows.length, matched, unclear, paid: file.paid, empty: file.empty, foreclosures: file.foreclosures, ...(file.skipped ? { skipped: file.skipped } : {}), ...(newest ? { newest } : {}), amounts: file.rows.some((r) => r.owedCents !== undefined) },
      });
    } catch (err) {
      const layout = f.mcad && raw && err instanceof Unreadable ? attorneyLayout(raw) : undefined;
      await ctx.runMutation(internal.recordFiles.stopped, { id, layout, status: err instanceof Unreadable ? "unreadable" : "failed", error: f.mcad && !(err instanceof Unreadable) ? "Could not check the MCAD file. Try again." : why(err) });
    }
  },
});

/** Puts a checked list's rows on the lists, in steps. One that stops part way can be saved again: nothing goes on twice. */
export const save = internalAction({
  args: { id: v.id("recordFiles"), uploadId: v.id("sellerUploads") },
  handler: async (ctx, { id, uploadId }): Promise<void> => {
    const f = await ctx.runQuery(internal.recordFiles.get, { id });
    if (!f || f.status !== "saving" || f.uploadId !== uploadId || !f.rowsId) return;
    try {
      const blob = await ctx.storage.get(f.rowsId);
      if (!blob) throw new Error("the checked list is gone");
      const rows = JSON.parse(await blob.text()) as RecordLine[];
      const left: Unclear[] = [];
      let matched = 0;
      for (let offset = 0; offset < rows.length; offset += STEP) {
        const r = await ctx.runMutation(internal.signals.uploadRows, { uploadId, offset, rows: rows.slice(offset, offset + STEP) });
        matched += r.added + r.already;
        left.push(...r.unmatched);
        await ctx.runMutation(internal.recordFiles.working, { id, uploadId, progress: Math.min(offset + STEP, rows.length) });
      }
      const end = await ctx.runMutation(internal.signals.finishUpload, { uploadId });
      const unclear = left.filter((u) => u.candidates.length).length;
      // The ones to pick for come first.
      left.sort((a, b) => Number(b.candidates.length > 0) - Number(a.candidates.length > 0));
      await ctx.runMutation(internal.recordFiles.saved, { id, uploadId, unclearId: await ctx.storage.store(json(left)), saved: { matched, unclear, notFound: left.length - unclear, ...end } });
    } catch (err) {
      await ctx.runMutation(internal.recordFiles.stopped, { id, status: "ready", error: `Saving stopped part way: ${why(err)}. Save it again; nothing goes on twice.` });
    }
  },
});
