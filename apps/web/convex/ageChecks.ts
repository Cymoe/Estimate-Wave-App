// Only a new, explicitly confirmed check schedules work. No cron or deployment backfill.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { fail, isSuperAdmin, requireMember } from "./lib/access";
import { toolsUnlocked } from "./lib/tools";
import { ownerKey, OwnerGrouper } from "./lib/outreach";
import { isLandUse, isResidentialUse } from "./lib/parcels";
import { individual } from "./lib/ownerSearch";
import { eligible } from "./freePass";
import { freeIdentity, knownFor, knownOf, rollUse } from "./outreach";
import { combineBands, type AgeBand } from "./lib/ownerAge";
import { addressOf, matchKey, settings, loadLead, usaCall, untouchedTrial, usaResult } from "./lib/ageProviders";
import { ageBand } from "./schema";

type Job = Doc<"outreachAgeChecks">;
type Contact = Doc<"outreachContacts">;
const org = { organizationId: v.id("organizations") };
const job = { id: v.id("outreachAgeChecks") };
const latest = (ctx: QueryCtx, id: Id<"organizations">) =>
  ctx.db
    .query("outreachAgeChecks")
    .withIndex("by_org", (q) => q.eq("organizationId", id))
    .order("desc")
    .first();
const scope = (c: Contact, j: Job, known: Awaited<ReturnType<typeof knownOf>>) =>
  eligible(c, j) && individual(c) && !knownFor(c, known);
function current(c: Contact) {
  const identity = freeIdentity(c);
  return c.ageHints?.identity === identity ? c.ageHints : { identity };
}
function locked(c: Contact) {
  return c.ownerBirth?.identity === freeIdentity(c);
}
async function allowed(ctx: QueryCtx, p: Job) {
  if (p.state !== "running" || process.env.OUTREACH_FREE_DISCOVERY === "off") return false;
  const o = await ctx.db.get(p.organizationId),
    u = await ctx.db.get(p.requestedBy);
  if (!o?.isActive || !toolsUnlocked(o) || !u) return false;
  const m = await ctx.db
    .query("memberships")
    .withIndex("by_organization_and_user", (q) =>
      q.eq("organizationId", p.organizationId).eq("userId", p.requestedBy),
    )
    .unique();
  return isSuperAdmin(u) || m?.role === "owner" || m?.role === "admin";
}

async function senior(ctx: QueryCtx, c: Contact) {
  // Only a current roll owner key can establish a homestead. Seller, permit
  // and license keys cannot establish ownership by name alone.
  const requireLand = c.kinds.includes("land");
  if (!c.key || !c.mailing.address || OwnerGrouper.keyFor({ owner: c.name, mailing: c.mailing }) !== c.key) return;
  const holdings = ctx.db
    .query("parcels")
    .withIndex("by_county_and_owner_key", (q) => q.eq("county", "Midland").eq("ownerKey", c.key))
    .filter((q) => q.and(q.eq(q.field("retiredAt"), undefined), q.eq(q.field("companyOwned"), false)));
  const live = (p: Doc<"parcels">) =>
    !p.retiredAt &&
    !p.companyOwned &&
    p.rollAt &&
    p.ownerId &&
    !/^(0+|null|unknown|n\/a)$/i.test(p.ownerId.trim()) &&
    p.ownerId.trim() &&
    ownerKey(p.owner) === ownerKey(c.name);
  // Land contacts still need a separate holding. For a homeowner, the
  // listed parcel can itself be the qualifying residence. Reject mixed IDs
  // and roll dates instead of attributing a namesake's exemption.
  let anchor: Doc<"parcels"> | undefined;
  let listed = !c.property;
  const homes: Doc<"parcels">[] = [];
  for await (const p of holdings) {
    if (!live(p)) continue;
    if (p._id === c.property?.parcelId) listed = true;
    if (!requireLand || isLandUse(rollUse(p))) {
      if (anchor && (anchor.ownerId !== p.ownerId || anchor.rollAt !== p.rollAt)) return;
      anchor = p;
    }
    if (isResidentialUse(p.useCode) && p.over65 && p.homestead) homes.push(p);
  }
  if (!anchor || (!requireLand && !listed)) return;
  const { ownerId, rollAt } = anchor;
  return homes.find((p) => p.ownerId === ownerId && p.rollAt === rollAt)?.rollAt;
}

const used = async (ctx: QueryCtx) => !!(await ctx.db.query("outreachAgeTrials").first());
export const status = query({
  args: org,
  handler: async (ctx, { organizationId }) => {
    await requireMember(ctx, organizationId);
    const p = await latest(ctx, organizationId);
    const config = settings(organizationId, process.env);
    return {
      lead: !!config.lead,
      usa: config.usa ? ((await used(ctx)) ? "reserved" : "ready") : "off",
      report: p
        ? {
            id: p._id,
            state: p.state,
            total: p.ids.length,
            cursor: p.cursor,
            checked: p.checked,
            seniors: p.seniors,
            lead: p.lead,
            usa: p.usa,
            leadMatches: p.leadMatches,
            usaMatches: p.usaMatches,
            updated: p.updated,
          }
        : null,
    };
  },
});

export async function begin(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  requestedBy: Id<"users">,
  ids: Id<"outreachContacts">[],
  useTrial: boolean,
) {
  const prev = await latest(ctx, organizationId);
  if (prev?.state === "running") fail("INVALID", "An age check is already running.");
  if (!ids.length || ids.length > 5000 || process.env.OUTREACH_FREE_DISCOVERY === "off")
    fail("INVALID", "Check free settings and select up to 5,000 owners.");
  const config = settings(organizationId, process.env);
  const id = await ctx.db.insert("outreachAgeChecks", {
    organizationId,
    requestedBy,
    ids,
    cursor: 0,
    checked: 0,
    seniors: 0,
    leadMatches: 0,
    usaMatches: 0,
    state: "running",
    lead: config.lead ? "pending" : "off",
    usa: useTrial && config.usa && !(await used(ctx)) ? "pending" : "off",
    updated: Date.now(),
  });
  if (prev) await ctx.db.delete(prev._id);
  await ctx.scheduler.runAfter(0, internal.ageChecks.run, { id });
  return id;
}
export const start = mutation({
  args: { ...org, contactIds: v.array(v.id("outreachContacts")), useTrial: v.boolean() },
  handler: async (ctx, args) => {
    const { user, organization } = await requireMember(ctx, args.organizationId, "admin");
    if (!toolsUnlocked(organization)) fail("FORBIDDEN", "Outreach is locked");
    return begin(ctx, args.organizationId, user._id, [...new Set(args.contactIds)], args.useTrial);
  },
});
export const stop = mutation({
  args: { ...org, ...job },
  handler: async (ctx, args) => {
    await requireMember(ctx, args.organizationId, "admin");
    const p = await ctx.db.get(args.id);
    if (p?.organizationId === args.organizationId && p.state === "running")
      await ctx.db.patch(p._id, { state: "stopped", updated: Date.now(), trial: undefined });
  },
});

const size = 32;
export const page = internalQuery({
  args: job,
  handler: async (ctx, { id }) => {
    const p = await ctx.db.get(id);
    if (!p || !(await allowed(ctx, p))) return null;
    const keys: string[] = [];
    if (p.lead === "pending") {
      for (const cid of p.ids.slice(p.cursor, p.cursor + size)) {
        const c = await ctx.db.get(cid);
        const a = c?.organizationId === p.organizationId && individual(c) && !locked(c) && addressOf(c);
        if (a) keys.push(matchKey(a));
      }
    }
    return {
      organizationId: p.organizationId,
      cursor: p.cursor,
      lead: p.lead,
      usa: p.usa,
      keys,
      job: p.job,
      attempts: p.attempts ?? 0,
      finished: p.cursor === p.ids.length,
    };
  },
});
export const scan = internalMutation({
  args: { ...job, cursor: v.number(), bands: v.array(v.object({ key: v.string(), band: ageBand })) },
  handler: async (ctx, { id, cursor, bands }) => {
    const p = await ctx.db.get(id);
    if (!p || p.cursor !== cursor || !(await allowed(ctx, p))) return false;
    const known = await knownOf(ctx, p.organizationId);
    const trial = p.trial ?? [];
    for (const cid of p.ids.slice(cursor, cursor + size)) {
      p.cursor++;
      const c = await ctx.db.get(cid);
      if (!c || !scope(c, p, known) || (locked(c) && c.ownerBirth?.year === null)) continue;
      p.checked++;
      const seniorRoll = await senior(ctx, c);
      if (seniorRoll) p.seniors++;
      let hints = { ...current(c), seniorRoll };
      const address = !locked(c) && addressOf(c);
      if (address) {
        const b = bands.find((x) => x.key === matchKey(address))?.band;
        if (b) {
          hints = { ...hints, ...combineBands(hints, b) };
          if (!hints.conflict) p.leadMatches++;
        }
        if (
          p.usa === "pending" &&
          trial.length < 25 &&
          !hints.conflict &&
          (!hints.band || hints.band.min !== hints.band.max)
        )
          trial.push({ ref: crypto.randomUUID(), id: c._id, identity: freeIdentity(c) });
      }
      if (seniorRoll || c.ageHints || hints.band || hints.conflict)
        await ctx.db.patch(cid, { ageHints: hints, updatedAt: new Date().toISOString() });
    }
    await ctx.db.patch(id, {
      cursor: p.cursor,
      checked: p.checked,
      seniors: p.seniors,
      leadMatches: p.leadMatches,
      trial,
      updated: Date.now(),
    });
    return true;
  },
});

// Serialize trial use across all organizations, keys and restarts. An ambiguous
// submission is never resubmitted. A job holds one credit per input row.
export const reserve = internalMutation({
  args: job,
  handler: async (ctx, { id }) => {
    const p = await ctx.db.get(id);
    if (
      !p ||
      !(await allowed(ctx, p)) ||
      p.usa !== "pending" ||
      p.cursor !== p.ids.length ||
      !settings(p.organizationId, process.env).usa ||
      (await used(ctx))
    )
      return [];
    const history = await ctx.db
      .query("outreachIndividualBatches")
      .withIndex("by_org", (q) => q.eq("organizationId", p.organizationId))
      .filter((q) => q.eq(q.field("provider"), "usaskips"))
      .first();
    if (history) return [];
    const known = await knownOf(ctx, p.organizationId);
    const rows: Array<NonNullable<ReturnType<typeof addressOf>> & { id: string }> = [];
    for (const item of p.trial ?? []) {
      const c = await ctx.db.get(item.id);
      if (!c || !scope(c, p, known) || locked(c) || freeIdentity(c) !== item.identity) continue;
      const a = addressOf(c);
      if (a) rows.push({ id: item.ref, ...a });
    }
    if (!rows.length || rows.length > 25) return [];
    await ctx.db.insert("outreachAgeTrials", { checkId: id });
    await ctx.db.patch(id, {
      usa: "reserved",
      trial: p.trial?.filter((t) => rows.some((x) => x.id === t.ref)),
      updated: Date.now(),
    });
    return rows;
  },
});
export const record = internalMutation({
  args: {
    ...job,
    lead: v.string(),
    usa: v.string(),
    remote: v.optional(v.string()),
    results: v.optional(
      v.array(v.object({ id: v.string(), name: v.string(), age: v.number(), current_address: v.string() })),
    ),
    stop: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const p = await ctx.db.get(args.id);
    if (!p || p.state !== "running") return;
    if (args.stop || !(await allowed(ctx, p))) {
      await ctx.db.patch(p._id, { state: "stopped", trial: undefined, updated: Date.now() });
      return;
    }
    if (args.remote && (p.attempts ?? 0) < 30) {
      await ctx.db.patch(p._id, {
        job: args.remote,
        lead: args.lead,
        usa: "waiting",
        attempts: (p.attempts ?? 0) + 1,
        updated: Date.now(),
      });
      await ctx.scheduler.runAfter(30000, internal.ageChecks.run, { id: p._id });
      return;
    }
    if (args.results && p.job && p.usa === "waiting") {
      const known = await knownOf(ctx, p.organizationId);
      for (const t of p.trial ?? []) {
        const matches = args.results.filter((r) => r.id === t.ref);
        if (matches.length !== 1) continue;
        const c = await ctx.db.get(t.id);
        if (!c || !scope(c, p, known) || locked(c) || freeIdentity(c) !== t.identity) continue;
        const band = usaResult(matches[0], c, new Date(p._creationTime).getUTCFullYear());
        if (!band) continue;
        const hints = current(c);
        const merged = combineBands(hints, band);
        await ctx.db.patch(c._id, { ageHints: { ...hints, ...merged }, updatedAt: new Date().toISOString() });
        if (!merged.conflict) p.usaMatches++;
      }
    }
    await ctx.db.patch(p._id, {
      state: "done",
      lead: args.lead,
      usa: args.remote ? "timed out" : args.usa,
      usaMatches: p.usaMatches,
      trial: undefined,
      updated: Date.now(),
    });
  },
});

// A check reads the private LeadPost feed once and sends no contact data to it.
// USASkips gets only the selected, revalidated trial rows, never an entire list.
export const run = internalAction({
  args: job,
  handler: async (ctx, { id }): Promise<null | void> => {
    const finish = async (lead: string, usa: string, stop = false) =>
      ctx.runMutation(internal.ageChecks.record, { id, lead, usa, stop });
    try {
      let pageState = await ctx.runQuery(internal.ageChecks.page, { id });
      if (!pageState) return await finish("off", "off", true);
      const config = settings(pageState.organizationId, process.env);
      let lead = pageState.lead;
      let index = new Map<string, AgeBand | null>();
      if (lead === "pending") {
        try {
          if (!config.lead) throw Error();
          index = await loadLead(config.lead, Number(process.env.OUTREACH_LEADPOST_AS_OF_YEAR));
          lead = "complete";
        } catch {
          lead = "unavailable";
        }
      }
      while (!pageState.finished) {
        const bands = pageState.keys.flatMap((key: string) => {
          const band = index.get(key);
          return band ? [{ key, band }] : [];
        });
        const ok = await ctx.runMutation(internal.ageChecks.scan, { id, cursor: pageState.cursor, bands });
        if (!ok) return await finish(lead, "off", true);
        pageState = await ctx.runQuery(internal.ageChecks.page, { id });
        if (!pageState) return await finish(lead, "off", true);
      }
      const key = config.usa;
      if (pageState.usa === "off" || !key) return await finish(lead, "off");
      try {
        if (!pageState.job) {
          if (pageState.usa !== "pending") return await finish(lead, "blocked");
          const balance = await usaCall(key, "/balance");
          if (!untouchedTrial(balance)) return await finish(lead, "free credits unverified");
          const rows = await ctx.runMutation(internal.ageChecks.reserve, { id });
          if (!rows.length) return await finish(lead, "no eligible trial rows");
          const ack = await usaCall(key, "/jobs", { rows, ref: "ages-" + id });
          if (
            typeof ack.job_id !== "string" ||
            !/^[-a-zA-Z0-9_]{1,80}$/.test(ack.job_id) ||
            ack.credits_held !== rows.length
          )
            throw Error();
          return await ctx.runMutation(internal.ageChecks.record, { id, lead, usa: "waiting", remote: ack.job_id });
        }
        const path = "/jobs/" + pageState.job;
        const state = await usaCall(key, path);
        if (["pending", "processing"].includes(state.status))
          return await ctx.runMutation(internal.ageChecks.record, {
            id,
            lead,
            usa: "waiting",
            remote: pageState.job,
          });
        if (state.status !== "completed") throw Error();
        const reply = await usaCall(key, path + "/results?page=1&size=500");
        const rows = reply.results ?? reply.rows ?? reply;
        if (!Array.isArray(rows) || rows.length > 25) throw Error();
        const results = rows.flatMap((r) => {
          const v = r.result ?? r;
          const ref = r.id ?? r.input?.id;
          if (
            v.found === false ||
            typeof ref !== "string" ||
            ref.length > 60 ||
            typeof v.name !== "string" ||
            v.name.length > 200 ||
            typeof v.current_address !== "string" ||
            v.current_address.length > 350 ||
            !/^\d{2,3}$/.test(String(v.age))
          )
            return [];
          return [{ id: ref, name: v.name, age: Number(v.age), current_address: v.current_address }];
        });
        return await ctx.runMutation(internal.ageChecks.record, { id, lead, usa: "complete", results });
      } catch {
        return await finish(lead, "unavailable");
      }
    } catch {
      return await finish("unavailable", "unavailable", true);
    }
  },
});
