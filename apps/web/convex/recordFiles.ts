// The county lists that have come in, by email (recordRequests.ts) or picked by staff in Ops. Each is kept as it came,
// read and checked against the roll without saving anything (recordFilesRun.ts), and goes on the lists only when staff
// tap Save. A file that came from anyone but the office that was asked waits, unread, until staff say it's all right.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { fail, nowIso, requireStaff } from "./lib/access";
import { OFFICES, officeOf } from "./lib/recordOffices";
import { SELLER_COUNTIES, isSellerCounty, type RecordLine } from "./lib/signals";

const recordKind = v.union(v.literal("tax_delinquent"), v.literal("probate"), v.literal("lis_pendens"), v.literal("divorce"), v.literal("eviction"));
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
    return files.map((f) => ({
      id: f._id, county: f.county, kind: f.kind, source: f.source, name: f.name, from: f.from, requestId: f.requestId, receivedAt: f.receivedAt,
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

/** "Save to my lists". */
export const save = mutation({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }) => {
    const user = await requireStaff(ctx);
    const f = await ctx.db.get(id);
    if (!f || f.status !== "ready" || !f.rowsId || !f.check) fail("INVALID", "That list isn't ready to save");
    const uploadId: Id<"sellerUploads"> = await ctx.runMutation(internal.signals.startUpload, { county: f.county, kind: f.kind, rows: f.check.rows, source: f.source, startedBy: user._id });
    await ctx.db.patch(id, { status: "saving", uploadId, progress: 0, updatedAt: nowIso() });
    await ctx.scheduler.runAfter(0, internal.recordFilesRun.save, { id, uploadId });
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
  args: { id: v.id("recordFiles"), status: v.union(v.literal("unreadable"), v.literal("failed"), v.literal("ready")), error: v.string() },
  handler: async (ctx, { id, status, error }) => {
    await ctx.db.patch(id, { status, error: error.slice(0, 300), updatedAt: nowIso() });
  },
});

/** What the check found, with anything about the list that doesn't look right. */
export const checked = internalMutation({
  args: {
    id: v.id("recordFiles"), rowsId: v.id("_storage"),
    found: v.object({ read: v.number(), rows: v.number(), matched: v.number(), unclear: v.number(), paid: v.number(), empty: v.number(), foreclosures: v.number(), newest: v.optional(v.string()), amounts: v.boolean() }),
  },
  handler: async (ctx, { id, rowsId, found: { amounts, ...found } }) => {
    const f = await ctx.db.get(id);
    if (!f || f.status !== "checking") return;
    const warnings: string[] = [];
    if (found.matched < found.rows / 2) warnings.push(`Only ${n(found.matched)} of ${n(found.rows)} match a property here. It may be the wrong county or the wrong kind of list.`);
    if (f.kind === "tax_delinquent") {
      const last = await ctx.db.query("sellerUploads").withIndex("by_county_kind_and_start", (q) => q.eq("county", f.county).eq("kind", f.kind)).order("desc")
        .filter((q) => q.and(q.eq(q.field("source"), f.source), q.neq(q.field("finishedAt"), undefined))).first();
      if (last && found.rows < last.rows / 2) warnings.push(`This list has ${n(found.rows)} on it. The last one had ${n(last.rows)}. It may be only part of the list.`);
      if (!amounts) warnings.push("It doesn't say how much anyone owes.");
    } else if (found.newest && Date.now() - Date.parse(found.newest) > 120 * DAY_MS) {
      warnings.push(`The newest record is from ${new Date(`${found.newest}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}. The list may be old.`);
    }
    if (found.foreclosures) warnings.push(`${n(found.foreclosures)} foreclosure ${found.foreclosures === 1 ? "notice was" : "notices were"} left out. Add those homes in Auction. Don't contact the owners.`);
    if (f.rowsId) await ctx.storage.delete(f.rowsId);
    await ctx.db.patch(id, { status: "ready", rowsId, check: { ...found, warnings }, error: undefined, updatedAt: nowIso() });
  },
});

export const saved = internalMutation({
  args: { id: v.id("recordFiles"), uploadId: v.id("sellerUploads"), unclearId: v.id("_storage"), saved: v.object({ matched: v.number(), unclear: v.number(), notFound: v.number(), missing: v.number(), partial: v.boolean() }) },
  handler: async (ctx, { id, uploadId, unclearId, saved }) => {
    const f = await ctx.db.get(id);
    if (!f || f.uploadId !== uploadId) return;
    if (f.unclearId) await ctx.storage.delete(f.unclearId);
    await ctx.db.patch(id, { status: "saved", saved, unclearId, placed: [], error: undefined, updatedAt: nowIso() });
    // Picked by hand, but it answers what the office was asked: that ask is no longer waiting.
    if (f.requestId || !f.uploadedBy) return;
    const office = OFFICES.find((o) => o.county === f.county && o.kind === f.kind && o.source === f.source);
    const asked = office && (await ctx.db.query("recordRequests").withIndex("by_office", (q) => q.eq("office", office.key)).order("desc").first());
    if (asked?.status === "sent" && !asked.answeredAt) await ctx.db.patch(asked._id, { answeredAt: nowIso() });
  },
});
