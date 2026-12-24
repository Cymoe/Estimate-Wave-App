// The five sites use the same balance for paid and free lookups or offer
// dashboard access only. Never submit requests to a metered provider here.
import { v } from "convex/values";
import { countTreg, tregCalls } from "./lib/tregStats";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, isSuperAdmin, requireMember } from "./lib/access";
import { toolsUnlocked } from "./lib/tools";
import { individual } from "./lib/ownerSearch";
import { enabledVerifiers } from "./lib/freeEmail";
import { splitName, STATE_NAMES } from "./lib/skipTrace";
import {
  availableRows,
  providers,
  validEmail,
  validPhone,
  type IndividualProvider,
  type IndividualRow,
} from "./lib/individualProviders";
import { listsState, onDoNotCall } from "./calls";
import { eligible, needs } from "./freePass";
import { cellsOf, freeIdentity, knownFor, knownOf, savedFreeCandidate } from "./outreach";

type Batch = Doc<"outreachIndividualBatches">;
type Owner = Doc<"outreachContacts">;
type Pass = Doc<"outreachFreePasses">;
const context = { organizationId: v.id("organizations"), passId: v.id("outreachFreePasses") };
const batchArgs = { ...context, batchId: v.id("outreachIndividualBatches") };
const task = { batchId: batchArgs.batchId, version: v.number() };
const current = (ctx: QueryCtx, id: Pass["_id"]) =>
  ctx.db
    .query("outreachIndividualBatches")
    .withIndex("by_pass", (q) => q.eq("passId", id))
    .order("desc")
    .first();
const period = (provider: IndividualProvider) => (provider.monthly ? new Date().toISOString().slice(0, 7) : "once");
function providerFor(id: string) {
  const provider = providers.find((p) => p.id === id);
  if (!provider) fail("INVALID", "Unknown provider");
  return provider;
}
async function authorize(ctx: QueryCtx, args: { organizationId: Pass["organizationId"]; passId: Pass["_id"] }) {
  const { user, organization } = await requireMember(ctx, args.organizationId, "admin");
  const pass = await ctx.db.get(args.passId);
  if (!pass || pass.organizationId !== args.organizationId || !toolsUnlocked(organization))
    fail("FORBIDDEN", "Open the current pass as an Outreach admin.");
  return { pass, user };
}
async function history(ctx: QueryCtx, p: Pass) {
  return ctx.db
    .query("outreachIndividualBatches")
    .withIndex("by_org", (q) => q.eq("organizationId", p.organizationId))
    .order("desc")
    .collect();
}
const usage = (all: Batch[], provider: IndividualProvider) =>
  all.reduce((sum, b) => sum + (b.provider === provider.id && b.period === period(provider) ? b.units : 0), 0);
function personal(c: Owner, p: Pass) {
  // Keep the separate manual export restricted to its original audience.
  return eligible(c, p) && c.kinds.includes("land") && !c.kinds.includes("realtor") && individual(c);
}
const identity = (c: Owner) => JSON.stringify([freeIdentity(c), c.property?.parcelId, c.property?.address]);
function address(c: Owner) {
  const { first, last } = splitName(c.name);
  const { address, city, state, zip } = c.mailing;
  const st = state?.trim().toUpperCase();
  if (
    !first ||
    !last ||
    first.length < 2 ||
    last.length < 2 ||
    !address?.trim() ||
    !city?.trim() ||
    !st ||
    !/^[A-Z]{2}$/.test(st) ||
    !STATE_NAMES[st] ||
    !zip ||
    !/^\d{5}(-?\d{4})?$/.test(zip.trim())
  )
    return null;
  return { first, last, address: address.trim(), city: city.trim(), state: st, zip: zip.trim().slice(0, 5) };
}
const summary = (b: Batch) => ({
  batchId: b._id,
  state: b.state,
  provider: b.provider,
  count: b.count,
  updated: b.updated,
  units: b.units,
  pending: b.pending.length,
  phones: b.phones,
  emails: b.emails,
  rejected: b.rejected,
  skipped: b.skipped,
});
export const status = query({
  args: context,
  handler: async (ctx, args) => {
    const { pass } = await authorize(ctx, args);
    const all = await history(ctx, pass);
    const batches = all.filter((b) => b.passId === pass._id);
    return {
      batch: batches.length ? summary(batches[0]) : null,
      stages: providers.map((p) => {
        const rows = batches.filter((b) => b.provider === p.id);
        return {
          id: p.id,
          reserved: usage(all, p),
          attempted: rows.reduce((n, b) => n + b.attempted.length, 0),
          phones: rows.reduce((n, b) => n + b.phones, 0),
          emails: rows.reduce((n, b) => n + b.emails, 0),
        };
      }),
    };
  },
});

// Reserve before download. Never refund reservations automatically on abandon,
// since the provider may already have processed the file. Repeat downloads
// reuse the same batch, and another tab cannot reserve the same balance.
export const prepare = mutation({
  args: { ...context, provider: v.string(), freeUnits: v.number(), limit: v.number(), confirmedFreeOnly: v.boolean() },
  handler: async (ctx, args) => {
    const { pass: p, user } = await authorize(ctx, args);
    const automatic = await ctx.db.query("outreachFreePasses").withIndex("by_org", q => q.eq("organizationId",p.organizationId))
      .filter(q => q.eq(q.field("automatic"),true)).first();
    if (p.automatic || p.companyListId || (automatic && automatic.state !== "done")) fail("INVALID","Finish the free waterfall first.");
    if (!["done", "waiting"].includes(p.state)) fail("INVALID", "Wait for the initial pass to finish.");
    if (process.env.OUTREACH_FREE_DISCOVERY === "off" || !args.confirmedFreeOnly) fail("INVALID", "Confirm free access first.");
    const provider = providerFor(args.provider);
    if(provider.id==="usaskips" && await ctx.db.query("outreachAgeTrials").first())fail("INVALID","USASkips free trial already reserved.");
    const all = await history(ctx, p);
    const last = all.find((b) => b.passId === p._id);
    if (last && last.state !== "closed") fail("INVALID", "Finish the current batch first.");
    const max = availableRows(provider, args.freeUnits, usage(all, provider));
    if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > max)
      fail("INVALID", "This exceeds the confirmed free allowance.");
    const tried = new Set(all.filter((b) => b.provider === provider.id).flatMap((b) => b.attempted));
    // Prioritize incomplete returns before new people. Each owner is offered
    // once per provider across all of this organization's lists and passes.
    const scope = new Set([...p.missing, ...p.emailOnly, ...(p.individualScreens ?? [])]);
    const order = new Set([...all.filter((b) => b.passId === p._id).flatMap((b) => b.attempted), ...scope]);
    const ids = [...order].filter((id) => scope.has(id) && !tried.has(id));
    const known = await knownOf(ctx, p.organizationId);
    const items: Batch["items"] = [];
    for (let i = 0; i < ids.length && items.length < args.limit; i += 64) {
      const owners = await Promise.all(ids.slice(i, i + 64).map((id) => ctx.db.get(id)));
      for (const c of owners) {
        if (!c || !personal(c, p) || !address(c) || knownFor(c, known)) continue;
        const open = needs(c);
        if (!open.email && (!open.phone || (await savedFreeCandidate(ctx, c))?.phone)) continue;
        if (p.screen.includes(c._id) && !(await savedFreeCandidate(ctx, c))?.phone) continue;
        if (provider.id === "propwire" && !c.property) continue;
        items.push({ contactId: c._id, identity: identity(c), ref: "R" + crypto.randomUUID() });
        if (items.length === args.limit) break;
      }
    }
    if (!items.length)
      fail("INVALID", "No eligible landowners with a full mailing address remain for this provider. Choose the next provider.");
    const id = await ctx.db.insert("outreachIndividualBatches", {
      organizationId: p.organizationId,
      passId: p._id,
      requestedBy: user._id,
      provider: provider.id,
      period: period(provider),
      units: items.length * provider.perRow,
      count: items.length,
      state: "open",
      items,
      attempted: [],
      pending: [],
      phones: 0,
      emails: 0,
      rejected: 0,
      skipped: 0,
      version: 0,
      updated: Date.now(),
    });
    return id;
  },
});

async function getBatch(
  ctx: QueryCtx,
  args: { organizationId: Pass["organizationId"]; passId: Pass["_id"]; batchId: Batch["_id"] },
) {
  const { pass, user } = await authorize(ctx, args);
  const b = await current(ctx, pass._id);
  if (!b || b._id !== args.batchId || b.organizationId !== args.organizationId || b.state === "closed")
    fail("INVALID", "This batch has already closed or changed.");
  return { pass, user, b };
}

export const rows = query({
  args: batchArgs,
  handler: async (ctx, args) => {
    const { pass, b } = await getBatch(ctx, args);
    if (b.state !== "open" || process.env.OUTREACH_FREE_DISCOVERY === "off") fail("INVALID", "Batch unavailable.");
    const provider = providerFor(b.provider);
    if (b.period !== period(provider))
      fail("INVALID", "The monthly allowance changed. Close this batch and check the new balance.");
    const known = await knownOf(ctx, b.organizationId);
    const result: IndividualRow[] = [];
    for (const item of b.items) {
      const c = await ctx.db.get(item.contactId);
      if (!c || !personal(c, pass) || identity(c) !== item.identity || knownFor(c, known)) continue;
      const fields = address(c);
      if (!fields) continue;
      const open = needs(c);
      const phoneNeeded = open.phone && !(await savedFreeCandidate(ctx, c))?.phone;
      if (!open.email && !phoneNeeded) continue;
      const parcel = provider.property && c.property ? await ctx.db.get(c.property.parcelId) : null;
      result.push({
        ref: item.ref,
        ...fields,
        phoneNeeded,
        emailNeeded: open.email,
        ...(provider.property ? { property: c.property?.address, parcel: parcel?.cadId, county: parcel?.county } : {}),
      });
    }
    return result;
  },
});

function touchPass(p: Pass) {
  // A waiting company's scheduled job owns its generation until it wakes.
  if (p.state === "done") p.generation++;
}
async function saveBatch(ctx: MutationCtx, b: Batch) {
  b.updated = Date.now();
  b.version++;
  await ctx.db.replace(b._id, b);
  if (b.state === "verifying")
    await ctx.scheduler.runAfter(0, internal.skipTrace.verifyIndividual, { batchId: b._id, version: b.version });
}

export const reconcile = mutation({
  args: {
    ...batchArgs,
    results: v.array(
      v.object({
        ref: v.string(),
        phone: v.optional(v.string()),
        email: v.optional(v.string()),
        blocked: v.optional(v.boolean()),
      }),
    ),
    confirmed: v.boolean(),
  },
  handler: async (ctx, args) => {
    const { pass: p, b, user } = await getBatch(ctx, args);
    if (b.state !== "open" || !args.confirmed || args.results.length > b.count)
      fail("INVALID", "Review this batch before importing.");
    const map = new Map(args.results.map((r) => [r.ref, r]));
    const refs = new Set(b.items.map((i) => i.ref));
    if (map.size !== args.results.length || args.results.some((r) => !refs.has(r.ref)))
      fail("INVALID", "Duplicate or unknown owner reference.");
    const known = await knownOf(ctx, p.organizationId);
    const lists = await listsState(ctx);
    for (const item of b.items) {
      const r = map.get(item.ref);
      const c = await ctx.db.get(item.contactId);
      if (!c || !personal(c, p) || identity(c) !== item.identity || knownFor(c, known)) {
        b.skipped++;
        continue;
      }
      b.attempted.push(c._id);
      if (!r) continue;
      const open = needs(c);
      const number = r.phone && validPhone(r.phone);
      const email = r.email && validEmail(r.email);
      if ((r.phone && !number) || (r.email && !email)) fail("INVALID", "Correct the invalid phone or email before importing.");
      const prior = await savedFreeCandidate(ctx, c);
      if (!prior) {
        const stale = await ctx.db
          .query("outreachFreeCandidates")
          .withIndex("by_contact", (q) => q.eq("contactId", c._id))
          .first();
        if (stale && stale.organizationId === p.organizationId) await ctx.db.delete(stale._id);
      }
      const keepPhone = open.phone && !prior?.phone && number && !r.blocked && !(await onDoNotCall(ctx, number, lists));
      if (number && open.phone && !prior?.phone && !keepPhone) b.rejected++;
      const keepEmail = open.email && email && !prior?.pending;
      if (!keepPhone && !keepEmail) continue;
      if (keepPhone && number) {
        const i = p.missing.indexOf(c._id);
        if (i < 0) {
          b.skipped++;
          continue;
        }
        p.missing.splice(i, 1);
        p.screen.push(c._id);
        (p.individualScreens ??= []).push(c._id);
        if (open.email) p.neither = Math.max(0, p.neither - 1);
        b.phones++;
      }
      if (keepEmail) b.pending.push(c._id);
      const row = {
        organizationId: p.organizationId,
        contactId: c._id,
        identity: freeIdentity(c),
        phone:
          keepPhone && number
            ? { number, type: "unknown" as const, line: "personal" as const, source: b.provider }
            : prior?.phone,
        pending: keepEmail && email ? { email, source: b.provider } : prior?.pending,
      };
      if (prior) await ctx.db.patch(prior._id, row);
      else {
        const id = await ctx.db.insert("outreachFreeCandidates", row);
        await ctx.scheduler.runAfter(20 * 86400000, internal.freePass.expire, { id });
      }
    }
    b.items = [];
    b.requestedBy = user._id;
    b.state = b.pending.length ? "verifying" : "closed";
    touchPass(p);
    await ctx.db.replace(p._id, p);
    await saveBatch(ctx, b);
    return summary(b);
  },
});

export const manage = mutation({
  args: { ...batchArgs, action: v.union(v.literal("retry"), v.literal("close")) },
  handler: async (ctx, args) => {
    const { b, user } = await getBatch(ctx, args);
    if (args.action === "retry") {
      if (!b.pending.length || (b.state === "verifying" && Date.now() - b.updated < 120000))
        fail("INVALID", "Verification is still running.");
      b.state = "verifying";
      b.requestedBy = user._id;
    } else {
      for (const id of b.pending) {
        const c = await ctx.db.get(id);
        const row = c && (await savedFreeCandidate(ctx, c));
        if (row?.pending?.source === b.provider) {
          if (row.phone) await ctx.db.patch(row._id, { pending: undefined });
          else await ctx.db.delete(row._id);
        }
      }
      b.items = [];
      b.pending = [];
      b.state = "closed";
    }
    await saveBatch(ctx, b);
  },
});

async function target(ctx: QueryCtx, batchId: Batch["_id"], version: number) {
  const b = await ctx.db.get(batchId);
  if (!b || b.version !== version || b.state !== "verifying") return;
  const p = await ctx.db.get(b.passId);
  if (!p || p.organizationId !== b.organizationId) return;
  const org = await ctx.db.get(b.organizationId);
  const user = await ctx.db.get(b.requestedBy);
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_organization_and_user", (q) => q.eq("organizationId", b.organizationId).eq("userId", b.requestedBy))
    .unique();
  if (
    !org ||
    !toolsUnlocked(org) ||
    !user ||
    (!isSuperAdmin(user) && !["owner", "admin"].includes(membership?.role ?? "")) ||
    process.env.OUTREACH_FREE_DISCOVERY === "off" ||
    !enabledVerifiers(process.env).length
  )
    return { b, p };
  const c = await ctx.db.get(b.pending[0]);
  const row = c && c.organizationId === p.organizationId ? await savedFreeCandidate(ctx, c) : null;
  const email = row?.pending?.email.trim().toLowerCase();
  const valid = c && personal(c, p) && needs(c).email && (!email ||
    !await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email",
      q => q.eq("organizationId",p.organizationId).eq("email",email)).first());
  return { b, p, c, row, valid };
}
export const next = internalQuery({
  args: task,
  handler: async (ctx, args) => {
    const job = await target(ctx, args.batchId, args.version);
    if (!job || !("row" in job)) return null;
    return job.valid && job.row?.pending?.source === job.b.provider ? job.row.pending.email : "";
  },
});
export const record = internalMutation({
  args: {
    ...task,
    email: v.union(v.string(), v.null()),
    calls: v.optional(tregCalls),
    verifier: v.optional(v.string()),
    decision: v.union(v.literal("valid"), v.literal("reject"), v.literal("pause")),
  },
  handler: async (ctx, args) => {
    const job = await target(ctx, args.batchId, args.version);
    if (!job) return;
    const { p, b, c, row } = job;
    const activity = await countTreg(ctx, p.organizationId, args.calls);
    if (args.decision === "pause" || !("row" in job)) b.state = "paused";
    else {
      b.pending.shift();
      if (c && row?.pending && row.pending.source === b.provider && (!job.valid || row.pending.email === args.email)) {
        if (!job.valid) b.skipped++;
        else if (args.decision === "valid") {
          const cells = cellsOf(c),
            at = new Date().toISOString();
          cells.email = {
            status: "found",
            at,
            source: b.provider,
            ...(activity.length ? { tregActivity: activity } : {}),
            chargedCents: 0,
            tries: [
              { source: b.provider, outcome: "hit" },
              { source: (args.verifier ?? "treg")+"-verify", outcome: "hit", note: "Deliverable" },
            ],
          };
          await ctx.db.patch(c._id, {
            emails: [{ ...row.pending, verified: true }],
            enrichment: cells,
            unlock: undefined,
            updatedAt: at,
          });
          p.emails++;
          p.noEmail = Math.max(0, p.noEmail - 1);
          if (p.missing.includes(c._id)) p.neither = Math.max(0, p.neither - 1);
          p.emailOnly = p.emailOnly.filter((id) => id !== c._id);
          touchPass(p);
          await ctx.db.replace(p._id, p);
          b.emails++;
        } else b.rejected++;
        if (row.phone) await ctx.db.patch(row._id, { pending: undefined });
        else await ctx.db.delete(row._id);
      } else b.skipped++;
      if (!b.pending.length) b.state = "closed";
    }
    await saveBatch(ctx, b);
  },
});
