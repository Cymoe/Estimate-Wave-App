// The county lists that have come in, by email (recordRequests.ts) or picked by staff in Ops. Each is kept as it came,
// read and checked against the roll without saving anything (recordFilesRun.ts), and goes on the lists after staff
// approval. Direct MCAD updates can follow a reviewed first file. Untrusted emails wait unread for staff review.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, nowIso, platformOwner, requireStaff } from "./lib/access";
import { OFFICES, officeOf } from "./lib/recordOffices";
import { recordKind } from "./schema";
import { SELLER_COUNTIES, isSellerCounty, type RecordLine } from "./lib/signals";

/** A check or a save that never said how it ended. */
const STUCK_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const stuck = (f: Doc<"recordFiles">) => (f.status === "checking" || f.status === "saving") && Date.now() - Date.parse(f.updatedAt) > STUCK_MS;
const n = (x: number) => x.toLocaleString("en-US");

export type Unclear = { line: number; text: string; row: RecordLine; candidates: Array<{ parcelId: string; address: string; owner: string; useCode: string; valueCents?: number }> };

/** The files that have come in, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const files = await ctx.db.query("recordFiles").withIndex("by_received").order("desc").filter((q) => q.neq(q.field("status"), "set_aside")).take(30);
    // A pending review must stay reachable even when many other files have arrived.
    const schedule = await ctx.db.query("mcadSync").unique();
    if (schedule?.latest && !files.some(f => f._id === schedule.latest)) {
      const pending = await ctx.db.get(schedule.latest);
      if (pending && !["set_aside", "saved"].includes(pending.status)) files.unshift(pending);
    }
    return files.map((f) => ({
      id: f._id, directMcad: !!f.mcad, webFile: f.mcad?.kind === "web", county: f.county, kind: f.kind, source: f.source, name: f.name, from: f.from, requestId: f.requestId, receivedAt: f.receivedAt,
      status: stuck(f) ? ("failed" as const) : f.status, error: stuck(f) ? "It stopped part way." : f.error, check: f.check, progress: f.progress, saved: f.saved, uploadId: f.uploadId, placed: f.placed ?? [],
    }));
  },
});

export const uploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

async function check(ctx: MutationCtx, id: Id<"recordFiles">) {
  await ctx.db.patch(id, { status: "checking", error: undefined, updatedAt: nowIso() });
  await ctx.scheduler.runAfter(0, internal.recordFilesRun.check, { id });
}

/** A file staff picked, or a list they pasted: checked the same way as one the county sent. */
export const fromUpload = mutation({
  args: { storageId: v.id("_storage"), name: v.string(), county: v.string(), kind: recordKind, source: v.optional(v.literal("cad")) },
  handler: async (ctx, { storageId, name, county, kind, source }) => {
    const user = await requireStaff(ctx);
    if (!isSellerCounty(county)) fail("INVALID", `Seller lists are kept for ${SELLER_COUNTIES.join(" and ")} only`);
    const now = nowIso();
    const id = await ctx.db.insert("recordFiles", {
      county, kind, ...(source && kind === "tax_delinquent" ? { source } : {}), uploadedBy: user._id, name: name.slice(0, 120) || "list", receivedAt: now, updatedAt: now, originalId: storageId, status: "checking",
    });
    await check(ctx, id);
    return id;
  },
});

export const fromReply = internalMutation({
  args: { replyId: v.id("recordReplies"), attachmentId: v.string(), name: v.string(), originalId: v.id("_storage") },
  handler: async (ctx, { replyId, attachmentId, name, originalId }) => {
    const reply = await ctx.db.get(replyId);
    const request = reply && (await ctx.db.get(reply.requestId));
    const office = request && officeOf(request.office);
    const had = await ctx.db.query("recordFiles").withIndex("by_reply", (q) => q.eq("replyId", replyId)).collect();
    // Fetched again after a failure: the ones already kept stay as they are.
    if (!reply || !request || !office || had.some((f) => f.attachmentId === attachmentId)) {
      await ctx.storage.delete(originalId);
      return;
    }
    const id = await ctx.db.insert("recordFiles", {
      county: office.county, kind: office.kind, ...(office.source ? { source: office.source } : {}), requestId: request._id, replyId, attachmentId, from: reply.from, name, receivedAt: nowIso(), updatedAt: nowIso(), originalId, status: "held",
    });
    if (reply.trusted) await check(ctx, id);
  },
});

/** Staff looked at who sent it and say it's all right; or it's tried again after it failed. */
export const checkNow = mutation({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const f = await ctx.db.get(id);
    if (!f || !(f.status === "held" || f.status === "failed" || stuck(f))) fail("INVALID", "That list is already checked");
    await check(ctx, id);
  },
});

export const setAside = mutation({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const f = await ctx.db.get(id);
    if (!f || ((f.status === "checking" || f.status === "saving") && !stuck(f))) fail("INVALID", "Wait until the app is done with that list");
    await ctx.db.patch(id, { status: "set_aside", updatedAt: nowIso() });
  },
});

async function beginSave(ctx: MutationCtx, f: Doc<"recordFiles"> | null, startedBy: Id<"users">) {
  if (!f || f.status !== "ready" || !f.rowsId || !f.check) fail("INVALID", "That list isn't ready to save");
  if (f.mcad) {
    const schedule = await ctx.db.query("mcadSync").unique();
    if (schedule?.latest !== f._id || schedule.fetching) fail("INVALID", "Check the latest MCAD file before saving.");
    if (!f.owingId) fail("INVALID", "Tap Check now first. This file was checked before paid owners could be found.");
    const prior = schedule.lastSaved && await ctx.db.get(schedule.lastSaved);
    if (prior?.mcad?.fileDate && (!f.mcad.fileDate || f.mcad.fileDate < prior.mcad.fileDate))
      fail("INVALID", "This MCAD posting is older than the saved file.");
    if (prior?.cleared?.state === "taking") fail("INVALID", "Wait until the owners who paid are off the list.");
  }
  const uploadId: Id<"sellerUploads"> = await ctx.runMutation(internal.signals.startUpload, { county: f.county, kind: f.kind, rows: f.check.rows, source: f.source, startedBy, ...(f.mcad ? { directMcad: true } : {}) });
  await ctx.db.patch(f._id, { status: "saving", uploadId, progress: 0, error: undefined, updatedAt: nowIso() });
  await ctx.scheduler.runAfter(0, internal.recordFilesRun.save, { id: f._id, uploadId });
}

/** "Save to my lists". */
export const save = mutation({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }) => {
    const user = await requireStaff(ctx);
    await beginSave(ctx, await ctx.db.get(id), user._id);
  },
});

/** A private link to the file as it came. */
export const original = query({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const f = await ctx.db.get(id);
    return f ? await ctx.storage.getUrl(f.originalId) : null;
  },
});

/** Page through only the matched properties while a file waits for staff review. */
type ReviewHome = { account: string; owner: string; address: string; years: string; baseCents?: number };
export const reviewMcad = action({
  args: { id: v.id("recordFiles"), offset: v.number() },
  handler: async (ctx, { id, offset }): Promise<{ total: number; rows: ReviewHome[] }> => {
    const f = await ctx.runQuery(internal.recordFiles.forStaff, { id });
    if (!Number.isSafeInteger(offset) || offset < 0 || !f?.mcad || f.status !== "ready" || !f.rowsId || !f.check)
      fail("INVALID", "This file is not waiting for MCAD review.");
    const blob = await ctx.storage.get(f.rowsId);
    if (!blob) fail("NOT_FOUND", "The checked homes are no longer available.");
    const lines = JSON.parse(await blob.text()) as RecordLine[];
    if (lines.length !== f.check.matched) fail("INVALID", "The matched count changed. Check the file again.");
    const rows = lines.slice(offset, offset + 20).map(r => ({
      account: r.caseNumber ?? "", owner: r.owner ?? "", address: r.address ?? "",
      years: r.detail?.match(/^MCAD tax years ([0-9, ]+)/)?.[1].trim() ?? "", baseCents: r.owedCents,
    }));
    return { total: lines.length, rows };
  },
});

/** Rows of a saved file that weren't put on a property: the ones staff can pick for, and the ones not on the roll. */
export const unclear = action({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }): Promise<Unclear[]> => {
    const f = await ctx.runQuery(internal.recordFiles.forStaff, { id });
    const blob = f?.unclearId && (await ctx.storage.get(f.unclearId));
    if (!f || !blob) return [];
    const placed = new Set(f.placed);
    return (JSON.parse(await blob.text()) as Unclear[]).filter((u) => !placed.has(u.line)).slice(0, 5000);
  },
});
export const forStaff = internalQuery({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    return await ctx.db.get(id);
  },
});
/** Remembers which lines were placed by hand (signals.ts placeRecords), so they aren't asked about again. */
export const placed = mutation({
  args: { id: v.id("recordFiles"), lines: v.array(v.number()) },
  handler: async (ctx, { id, lines }) => {
    await requireStaff(ctx);
    const f = await ctx.db.get(id);
    if (!f || lines.length > 100) fail("NOT_FOUND", "That list isn't here");
    await ctx.db.patch(id, { placed: [...new Set([...(f.placed ?? []), ...lines])].slice(-8000) });
  },
});

// ---- For recordFilesRun.ts ----

export const get = internalQuery({ args: { id: v.id("recordFiles") }, handler: async (ctx, { id }) => ctx.db.get(id) });

export const working = internalMutation({
  args: { id: v.id("recordFiles"), uploadId: v.id("sellerUploads"), progress: v.number() },
  handler: async (ctx, { id, uploadId, progress }) => {
    const f = await ctx.db.get(id);
    if (f?.uploadId === uploadId && f.status === "saving") await ctx.db.patch(id, { progress, updatedAt: nowIso() });
  },
});

export const stopped = internalMutation({
  args: { id: v.id("recordFiles"), status: v.union(v.literal("unreadable"), v.literal("failed"), v.literal("ready")), error: v.string(), layout: v.optional(v.string()) },
  handler: async (ctx, { id, status, error, layout }) => {
    const f = layout ? await ctx.db.get(id) : null;
    await ctx.db.patch(id, { status, error: error.slice(0, 300), updatedAt: nowIso(),
      ...(f?.mcad && layout && status === "unreadable" ? { mcad: { ...f.mcad, layout } } : {}) });
  },
});

/** What the check found, with anything about the list that doesn't look right. */
export const checked = internalMutation({
  args: {
    id: v.id("recordFiles"), rowsId: v.id("_storage"), owingId: v.optional(v.id("_storage")),
    principal: v.optional(v.object({ held: v.number(), outside: v.number(), multi: v.number() })),
    mcad: v.optional(v.object({ fileDate: v.string(), snapshot: v.boolean(), excluded: v.number(), owing: v.number(), held: v.number() })),
    found: v.object({ read: v.number(), rows: v.number(), matched: v.number(), unclear: v.number(), paid: v.number(), empty: v.number(), foreclosures: v.number(), skipped: v.optional(v.number()), newest: v.optional(v.string()), amounts: v.boolean() }),
  },
  handler: async (ctx, { id, rowsId, owingId, mcad, principal, found: { amounts, ...found } }) => {
    const f = await ctx.db.get(id);
    if (!f || f.status !== "checking") {
      if (owingId) await ctx.storage.delete(owingId);
      return ctx.storage.delete(rowsId);
    }
    if (Boolean(mcad) !== Boolean(f.mcad)) fail("INVALID", "The file check did not match its source.");
    const warnings: string[] = [];
    if (found.matched < found.rows / 2) warnings.push(`Only ${n(found.matched)} of ${n(found.rows)} match a property here. It may be the wrong county or the wrong kind of list.`);
    if (f.kind === "tax_delinquent") {
      const last = await ctx.db.query("sellerUploads").withIndex("by_county_kind_and_start", (q) => q.eq("county", f.county).eq("kind", f.kind)).order("desc")
        .filter((q) => q.and(q.eq(q.field("source"), f.source), q.neq(q.field("finishedAt"), undefined))).first();
      if (last && found.rows < last.rows / 2) warnings.push(`This list has ${n(found.rows)} on it. The last one had ${n(last.rows)}. It may be only part of the list.`);
      if (!amounts) warnings.push("It doesn't say how much anyone owes.");
      if (f.mcad && mcad) {
        const schedule = await ctx.db.query("mcadSync").unique();
        const prior = schedule?.lastSaved && await ctx.db.get(schedule.lastSaved);
        const when = prior?.mcad?.fileDate;
        const previous = prior?.saved?.matched;
        const newest = await ctx.db.query("sellerUploads").withIndex("by_county_kind_and_start", q => q.eq("county", f.county).eq("kind", f.kind))
          .order("desc").filter(q => q.eq(q.field("source"), "cad")).first();
        if (newest && (newest._id !== prior?.uploadId || newest.status !== "done"))
          warnings.push("Another list from the appraisal district is on file. Amounts that are newer than this file stay as they are.");
        if (when && mcad.fileDate <= when) warnings.push("This posting is no newer than the last one saved.");
        if (!mcad.snapshot && previous) warnings.push("The ZIP date alone cannot confirm when these balances were checked.");
        if (Date.now() - Date.parse(mcad.fileDate) > 120 * DAY_MS) warnings.push("The file is over 120 days old. Check for payments since then.");
        if (previous && (found.rows < previous * 0.8 || found.rows > previous * 1.5))
          warnings.push("The count changed substantially. Check coverage before saving.");
        if (found.empty) warnings.push("Some real estate accounts lacked both owner and property address.");
        if (principal) {
          warnings.push(`${n(principal.multi)} properties show two or more unpaid tax years. These appear first. Amounts are unpaid tax, before penalties and interest.`);
          warnings.push(`Held out ${n(principal.held)} accounts with payment plans, lawsuits, postponed taxes, bankruptcies or unclear details.${principal.outside ? ` Ignored ${n(principal.outside)} rows beyond the posted tax year.` : ""}`);
        }
        warnings.push(`${mcad.snapshot ? "Balance date" : "ZIP entry date"} ${mcad.fileDate}. Houses and land only. ${n(mcad.excluded)} other accounts were left out: under $250, another kind of property, or a different owner now. Verify balances before contact.`);
      }
    } else if (found.newest && Date.now() - Date.parse(found.newest) > 120 * DAY_MS) {
      warnings.push(`The newest record is from ${new Date(`${found.newest}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}. The list may be old.`);
    }
    if (found.skipped) {
      const one = found.skipped === 1;
      if (f.kind === "lien") warnings.push(`${n(found.skipped)} released ${one ? "lien was" : "liens were"} left out.`);
      else if (f.kind === "tax_suit") warnings.push(`${n(found.skipped)} dismissed or paid ${one ? "case was" : "cases were"} left out.`);
      else warnings.push(`${n(found.skipped)} ${one ? "row was" : "rows were"} left out: not a building fire, or the fire may have been set.`);
    }
    if (found.foreclosures) warnings.push(`${n(found.foreclosures)} foreclosure ${found.foreclosures === 1 ? "notice was" : "notices were"} left out. Add those homes in Auction. Don't contact the owners.`);
    if (f.rowsId) await ctx.storage.delete(f.rowsId);
    if (f.owingId) await ctx.storage.delete(f.owingId);
    await ctx.db.patch(id, { status: "ready", rowsId, owingId, ...(f.mcad && mcad ? { mcad: { ...f.mcad, ...mcad } } : {}), check: { ...found, warnings }, error: undefined, updatedAt: nowIso() });
  },
});

export const saved = internalMutation({
  args: { id: v.id("recordFiles"), uploadId: v.id("sellerUploads"), unclearId: v.id("_storage"), saved: v.object({ matched: v.number(), unclear: v.number(), notFound: v.number(), missing: v.number(), partial: v.boolean() }),
    cleared: v.optional(v.object({ found: v.number(), of: v.number() })) },
  handler: async (ctx, { id, uploadId, unclearId, saved, cleared }) => {
    const f = await ctx.db.get(id);
    if (!f || f.uploadId !== uploadId) return;
    if (f.unclearId) await ctx.storage.delete(f.unclearId);
    await ctx.db.patch(id, { status: "saved", saved, cleared, unclearId, placed: [], error: undefined, updatedAt: nowIso() });
    if (f.mcad) {
      const schedule = await ctx.db.query("mcadSync").unique();
      if (schedule?.latest === id && saved.matched) await ctx.db.patch(schedule._id, { lastSaved: id, unchanged: false });
      return;
    }
    // Picked by hand, but it answers what the office was asked: that ask is no longer waiting.
    if (f.requestId || !f.uploadedBy) return;
    const office = OFFICES.find((o) => o.county === f.county && o.kind === f.kind && o.source === f.source);
    const asked = office && (await ctx.db.query("recordRequests").withIndex("by_office", (q) => q.eq("office", office.key)).order("desc").first());
    if (asked?.status === "sent" && !asked.answeredAt) await ctx.db.patch(asked._id, { answeredAt: nowIso() });
  },
});

// ---- For the owner's agent (scripts/research-county.mjs), over the sealed owner workflow ----
// The same check and save staff get in Ops, and the list shows there too. It never drops anyone off a list.

const MAX_PARTS = 20;
const PARTS_KEPT_MS = DAY_MS;

/** The list this import became, unless staff set it aside. */
const imported = (ctx: QueryCtx, importId: string) =>
  ctx.db.query("recordFiles").withIndex("by_import", (q) => q.eq("importId", importId)).order("desc").filter((q) => q.neq(q.field("status"), "set_aside")).first();
const partsOf = (ctx: QueryCtx, importId: string) => ctx.db.query("recordParts").withIndex("by_import", (q) => q.eq("importId", importId)).collect();

/** One part of a list. Once the last is in, it's put together and checked. */
export const agentPart = internalMutation({
  args: { importId: v.string(), part: v.number(), of: v.number(), county: v.string(), kind: recordKind, source: v.optional(v.literal("cad")), name: v.string(), data: v.string() },
  handler: async (ctx, { importId, part, of, data, ...list }) => {
    await platformOwner(ctx);
    if (!isSellerCounty(list.county) || (list.source && (list.kind !== "tax_delinquent" || list.county !== "Midland"))) fail("INVALID", "Seller lists aren't kept for that");
    if (!Number.isInteger(of) || of < 1 || of > MAX_PARTS || !Number.isInteger(part) || part < 0 || part >= of) fail("INVALID", "That isn't a part of a list");
    const f = await imported(ctx, importId);
    if (f) {
      if (f.status === "failed" || stuck(f)) await check(ctx, f._id);
      return { received: of };
    }
    const had = await partsOf(ctx, importId);
    if (had.some((p) => p.of !== of)) fail("INVALID", "That list was sent in other parts");
    if (!had.length) await ctx.scheduler.runAfter(PARTS_KEPT_MS, internal.recordFiles.dropParts, { importId });
    const same = had.find((p) => p.part === part);
    if (same) await ctx.db.patch(same._id, { data });
    else await ctx.db.insert("recordParts", { importId, part, of, data });
    const received = had.length + (same ? 0 : 1);
    if (received === of) await ctx.scheduler.runAfter(0, internal.recordFilesRun.assemble, { importId, ...list });
    return { received };
  },
});

export const agentParts = internalQuery({
  args: { importId: v.string() },
  handler: async (ctx, { importId }) => (await partsOf(ctx, importId)).map((p) => p.data),
});

export const dropParts = internalMutation({
  args: { importId: v.string() },
  handler: async (ctx, { importId }) => {
    for (const p of await partsOf(ctx, importId)) await ctx.db.delete(p._id);
  },
});

/** The list is whole: from here it's like one staff picked. */
export const agentFile = internalMutation({
  args: { importId: v.string(), storageId: v.id("_storage"), county: v.string(), kind: recordKind, source: v.optional(v.literal("cad")), name: v.string() },
  handler: async (ctx, { importId, storageId, name, ...list }) => {
    for (const p of await partsOf(ctx, importId)) await ctx.db.delete(p._id);
    if (await imported(ctx, importId)) return void (await ctx.storage.delete(storageId));
    const owner = await platformOwner(ctx);
    const now = nowIso();
    const id = await ctx.db.insert("recordFiles", { ...list, importId, uploadedBy: owner._id, name: name.slice(0, 120), receivedAt: now, updatedAt: now, originalId: storageId, status: "checking" });
    await check(ctx, id);
  },
});

/** Where a list is: counts and warnings only. */
export const agentStatus = internalQuery({
  args: { importId: v.string() },
  handler: async (ctx, { importId }) => {
    const f = await imported(ctx, importId);
    if (!f) {
      const parts = await partsOf(ctx, importId);
      return { state: parts.length && parts.length === parts[0].of ? "waiting" : "missing" };
    }
    const { check: c, saved: s } = f;
    return {
      state: stuck(f) || f.status === "unreadable" || f.status === "held" ? "failed" : f.status,
      ...(stuck(f) ? { error: "It stopped part way." } : f.error ? { error: f.error } : {}),
      ...(c ? { check: { rows: c.rows, matched: c.matched, unclear: c.unclear, warnings: c.warnings } } : {}),
      ...(s && f.status === "saved" ? { saved: { matched: s.matched, unclear: s.unclear, notFound: s.notFound, missing: s.missing } } : {}),
    };
  },
});

/** Saves a checked list, only when it's still the one whose counts were looked at. Asked again, it does nothing more. */
export const agentSave = internalMutation({
  args: { importId: v.string(), rows: v.number(), matched: v.number() },
  handler: async (ctx, { importId, rows, matched }) => {
    const owner = await platformOwner(ctx);
    const f = await imported(ctx, importId);
    if (f?.check?.rows !== rows || f.check.matched !== matched) fail("INVALID", "That isn't what the check found");
    if (f.status === "saved" || (f.status === "saving" && !stuck(f))) return { saving: true };
    await beginSave(ctx, f, owner._id);
    return { saving: true };
  },
});
