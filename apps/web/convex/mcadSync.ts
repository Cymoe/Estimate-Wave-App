// MCAD's posted list is a separate channel from the optional email requests to county offices.
// One staff schedule for the source. Downloading runs in Node, saving uses the usual records inbox.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, isStaff, nowIso, platformOwner, requireStaff } from "./lib/access";

type State = Doc<"mcadSync">;
const DAY = 86_400_000;
const state = (ctx: QueryCtx) => ctx.db.query("mcadSync").unique();
const recent = (at?: string) => at && Date.now() - Date.parse(at) < 30 * 60_000;
const working = (f: Doc<"recordFiles"> | null) => f && (f.status === "checking" || f.status === "saving");
const current = async (ctx: QueryCtx, s: State) => s.latest ? ctx.db.get(s.latest) : null;

// Keep the activation day across short months, e.g. Jan 31 → Feb 28 → Mar 31.
export function nextMonth(iso: string, anchor: number) {
  const d = new Date(iso);
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0));
  end.setUTCDate(Math.min(anchor, end.getUTCDate()));
  end.setUTCHours(12, 12);
  return end.toISOString();
}

export const status = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const s = await state(ctx);
    if (!s) return null;
    const f = await current(ctx, s);
    const checking = s.fetching || working(f);
    const running = Boolean(checking && recent(s.fetching ? s.lastAttempt : f?.updatedAt));
    // The last saved file's question stays up while a newer file waits for review.
    const savedFile = s.lastSaved ? await ctx.db.get(s.lastSaved) : null;
    const base = {
      cleared: savedFile?.cleared?.found ? { id: savedFile._id, ...savedFile.cleared, most: mostGone(savedFile.cleared), asOf: savedFile.mcad?.fileDate } : undefined,
      owing: f?.mcad?.owing, held: f?.mcad?.held, note: s.note,
      enabled: s.enabled, running, nextAt: s.retryAt ?? s.nextAt, lastAttempt: s.lastAttempt, lastChecked: s.lastChecked,
      year: f?.mcad?.year, fileDate: f?.mcad?.fileDate, url: f?.mcad?.url, matched: f?.saved?.matched ?? f?.check?.matched,
    };
    if (running) return { ...base, outcome: "checking" as const, message: f?.status === "saving" ? "Saving matched properties…" : "Checking MCAD…" };
    if (f?.status === "ready" && f.error) return { ...base, outcome: "review" as const, message: "Save stopped. Check the file and retry Save to my lists below." };
    const error = s.error ?? (checking ? "The check stopped. Try again." : f?.status !== "set_aside" && f?.error);
    if (error) return { ...base, outcome: "error" as const, message: error };
    if (f?.status === "ready") return { ...base, outcome: "review" as const, message: "Review the MCAD file under Lists that came in." };
    if (f?.status === "set_aside") return { ...base, outcome: "unchanged" as const, message: "Staff set this file aside. Waiting for a new posting." };
    if (s.unchanged) return { ...base, outcome: "unchanged" as const, message: "MCAD still has the same file. Balances may have changed." };
    if (f?.status === "saved") return { ...base, outcome: "saved" as const, message: "Saved. Check current balances before outreach." };
    return { ...base, outcome: undefined, message: undefined };
  },
});

async function begin(ctx: MutationCtx, s: State) {
  const now = nowIso();
  const attempt = s.attempt + 1;
  let nextAt = s.nextAt ?? now;
  while (nextAt <= now) nextAt = nextMonth(nextAt, s.anchorDay);
  // Left from when this ran every three months.
  const soonest = nextMonth(now, s.anchorDay);
  if (nextAt > soonest) nextAt = soonest;
  await ctx.db.patch(s._id, { attempt, failures: s.retryAt ? s.failures : 0, nextAt, lastAttempt: now, fetching: true, error: undefined, note: undefined, unchanged: false, retryAt: undefined });
  await ctx.scheduler.runAfter(0, internal.mcadSyncRun.pull, { attempt });
}

export const setEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, { enabled }) => {
    const user = await requireStaff(ctx);
    const s = await state(ctx);
    if ((s?.enabled ?? false) === enabled) return;
    if (!enabled && s) {
      // Invalidate any outstanding fetch. A save already in progress can finish.
      await ctx.db.patch(s._id, { enabled: false, nextAt: undefined, retryAt: undefined, fetching: false, attempt: s.attempt + 1 });
      return;
    }
    if (s && await busy(ctx, s))
      fail("INVALID", "Wait for the current MCAD file to finish.");
    await enable(ctx, user, s);
  },
});

async function enable(ctx: MutationCtx, user: Doc<"users">, s: State | null) {
  const fields = { enabled: true, enabledBy: user._id, anchorDay: new Date().getUTCDate(), failures: 0 };
  if (s) await ctx.db.patch(s._id, fields);
  const id = s?._id ?? await ctx.db.insert("mcadSync", { ...fields, attempt: 0, fetching: false });
  await begin(ctx, (await ctx.db.get(id))!);
}

// One-time activation through the same owner-only channel as county lists.
// A repeated request can never override Turn off or request a second import.
export const agentStart = internalMutation({
  args: {},
  handler: async (ctx) => {
    const owner = await platformOwner(ctx);
    if (!await state(ctx)) await enable(ctx, owner, null);
    return { ok: true };
  },
});

// Re-check just the first rejected archive after a reader fix. No URL or file ID comes from the caller.
// It must still be in the active schedule and have no saved predecessor, so this can only stage a review.
export const agentRetry = internalMutation({
  args: {},
  handler: async (ctx) => {
    const owner = await platformOwner(ctx);
    const s = await state(ctx);
    if (!s?.enabled || s.enabledBy !== owner._id || s.fetching || s.lastSaved || s.error)
      fail("INVALID", "The initial MCAD check is not waiting for a repair.");
    const f = await current(ctx, s);
    if (!f?.mcad || f.uploadId || f.check || f.rowsId || f.mcad.attempt !== s.attempt)
      fail("INVALID", "The first MCAD check is no longer pending.");
    if (f.status === "checking") return { ok: true };
    if (f.status !== "unreadable" && f.status !== "failed") fail("INVALID", "That file is not waiting for a repair.");
    await ctx.db.patch(f._id, { status: "checking", error: undefined, updatedAt: nowIso() });
    await ctx.scheduler.runAfter(0, internal.recordFilesRun.check, { id: f._id });
    return { ok: true };
  },
});

/** Return the actual inbox state without exposing URLs, storage IDs or owner records. */
export const agentStatus = internalQuery({
  args: {},
  handler: async (ctx) => {
    await platformOwner(ctx);
    const s = await state(ctx);
    if (!s?.enabled) return { state: "off", enabled: false };
    const f = await current(ctx, s);
    const base = { enabled: true, nextAt: s.retryAt ?? s.nextAt, lastChecked: s.lastChecked };
    if (s.error) return { ...base, state: "failed", error: s.error };
    if (s.fetching || working(f)) return recent(s.fetching ? s.lastAttempt : f?.updatedAt)
      ? { ...base, state: "checking" }
      : { ...base, state: "failed", error: "Check stopped." };
    if (!f?.mcad) return { ...base, state: "failed", error: "No MCAD file found." };
    const file = { ...base, year: f.mcad.year, fileDate: f.mcad.fileDate };
    if (f.status === "set_aside") return { ...file, state: "set_aside" };
    if (!f.check || f.error || (f.status !== "ready" && f.status !== "saved"))
      return { ...file, state: "failed", error: f.error || "File needs review.", warnings: f.mcad.layout ? [f.mcad.layout] : [] };
    return { ...file, state: f.status, read: f.check.read, matched: f.check.matched, excluded: f.mcad.excluded, owing: f.mcad.owing, held: f.mcad.held, cleared: f.cleared?.found, warnings: f.check.warnings };
  },
});

const busy = async (ctx: QueryCtx, s: State) => {
  const f = await current(ctx, s);
  return (s.fetching && recent(s.lastAttempt)) || (working(f) && recent(f?.updatedAt));
};

export const checkNow = mutation({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const s = await state(ctx);
    if (!s?.enabled) fail("INVALID", "Turn on the MCAD check first.");
    if (await busy(ctx, s)) fail("INVALID", "MCAD is already being checked.");
    await begin(ctx, s);
  },
});

export const due = internalMutation({
  args: {},
  handler: async (ctx) => {
    const s = await state(ctx);
    if (!s?.enabled || await busy(ctx, s)) return;
    const now = nowIso();
    // A next check over a month off was set when this ran every three months: it is due now.
    const waiting = s.nextAt && now < s.nextAt && s.nextAt <= nextMonth(now, s.anchorDay);
    if (!s.fetching && (!s.nextAt || waiting) && (!s.retryAt || now < s.retryAt)) return;
    const user = await ctx.db.get(s.enabledBy);
    if (!user || !isStaff(user)) {
      await ctx.db.patch(s._id, { enabled: false, fetching: false, nextAt: undefined, retryAt: undefined, error: "Staff access changed. Turn on the check again." });
      return;
    }
    await begin(ctx, s);
  },
});

async function active(ctx: QueryCtx, attempt: number) {
  const s = await state(ctx);
  return s?.enabled && s.fetching && s.attempt === attempt ? s : null;
}
export const pending = internalQuery({
  args: { attempt: v.number() },
  handler: async (ctx, { attempt }) => Boolean(await active(ctx, attempt)),
});
export const failed = internalMutation({
  args: { attempt: v.number(), error: v.string() },
  handler: async (ctx, { attempt, error }) => {
    const s = await active(ctx, attempt);
    if (!s) return;
    const failures = s.failures + 1;
    // Two daily retries for a temporary outage. Never advance the monthly anchor on a retry.
    const retryAt = failures <= 2 ? new Date(Date.parse(nowIso().slice(0, 10)) + DAY + 12 * 3600_000).toISOString() : undefined;
    await ctx.db.patch(s._id, { fetching: false, error: error.slice(0, 240), failures, retryAt });
  },
});

/** By the day each was written; by tax year only when one has no day. */
const older = (a: { fileDate?: string; year: number }, b: { fileDate?: string; year: number }) => (a.fileDate && b.fileDate ? a.fileDate < b.fileDate : a.year < b.year);
/** More than half of the list coming off is asked about twice. */
export const mostGone = (c: { found: number; of: number }) => c.found > c.of / 2;

// Claim each version once, including link changes that serve the same ZIP.
export const arrived = internalMutation({
  args: { attempt: v.number(), originalId: v.id("_storage"), year: v.number(), url: v.string(), digest: v.string(),
    kind: v.union(v.literal("web"), v.literal("attorney")), fileDate: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, { originalId, note, ...mcad }) => {
    const s = await active(ctx, mcad.attempt);
    if (!s) return ctx.storage.delete(originalId);
    const now = nowIso();
    const prev = await current(ctx, s);
    const duplicate = await ctx.db.query("recordFiles").withIndex("by_mcad_digest", q => q.eq("mcad.digest", mcad.digest)).first();
    const done = { fetching: false, lastChecked: now, failures: 0, retryAt: undefined, note };
    if (duplicate) await ctx.storage.delete(originalId);
    if ((duplicate && duplicate._id !== s.latest) || (prev?.mcad && older(mcad, prev.mcad))) {
      if (!duplicate) await ctx.storage.delete(originalId);
      await ctx.db.patch(s._id, { ...done, error: ["MCAD linked an older posting. The last list was kept.", note].filter(Boolean).join(" "), note: undefined });
      return;
    }
    if (duplicate && !["failed", "unreadable", "checking", "saving"].includes(duplicate.status)) {
      await ctx.db.patch(s._id, { ...done, unchanged: true });
      return;
    }
    const fields = { mcad, status: "checking" as const, updatedAt: now, error: undefined };
    if (duplicate) await ctx.db.patch(duplicate._id, fields);
    const id = duplicate?._id ?? await ctx.db.insert("recordFiles", {
      ...fields, originalId, receivedAt: now, from: "MCAD Open Records", county: "Midland", kind: "tax_delinquent",
      source: "cad", name: mcad.year + " and prior · " + (mcad.kind === "web" ? "MCAD Web File" : "Delinquent Attorney File.zip"),
    });
    // The file this one takes the place of can't be saved by mistake.
    if (prev && prev._id !== id && prev.status === "ready") await ctx.db.patch(prev._id, { status: "set_aside", updatedAt: now });
    await ctx.db.patch(s._id, { ...done, latest: id });
    await ctx.scheduler.runAfter(0, internal.recordFilesRun.check, { id });
  },
});
