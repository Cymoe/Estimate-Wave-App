// Dedicated, opt-in work queue. No cron scans this queue. A free worker can
// publish people and verified mailboxes, but never a phone or a paid job.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, isSuperAdmin, requireMember } from "./lib/access";
import { COMPANY_UNLOCK_CENTS, freeLookupsLeft, phonesCost, UNLOCK_CENTS } from "./lib/outreach";
import { freeDiscoveryStatus, phoneScrub } from "./lib/skipTrace";
import { toolsUnlocked } from "./lib/tools";
import { cellsOf, enqueueApproved, freeIdentity, heldLookups, isCompany, isSampleRun, savedFreeCandidate } from "./outreach";
import { outreachEmail, outreachPerson, outreachPhone } from "./schema";
import { listsState, onDoNotCall } from "./calls";

type Pass = Doc<"outreachFreePasses">;
type Contact = Doc<"outreachContacts">;
const org = { organizationId: v.id("organizations") };
const work = { passId: v.id("outreachFreePasses"), generation: v.number() };
const DAY = 86400000;
const latest = (ctx: QueryCtx, organizationId: Id<"organizations">) =>
  ctx.db.query("outreachFreePasses").withIndex("by_org", q => q.eq("organizationId", organizationId)).order("desc").first();

export function eligible(c: Contact, p: Pass) {
  return c.organizationId === p.organizationId && !c.leadId && !c.clientId && !isSampleRun(c) && !c.afterLookup &&
    !["skip", "not_interested", "lead", "client", "done"].includes(c.status) && c.email?.state !== "opted_out" &&
    !Object.values(cellsOf(c)).some(x => x?.status === "running" || x?.simulated);
}
export const needs = (c: Contact) => {
  const cells = cellsOf(c);
  return { phone: !c.phones?.length && cells.phone.status !== "found", email: !c.emails?.length && cells.email.status !== "found" };
};
function tally(p: Pass, c: Contact, cached: boolean) {
  const open = needs(c);
  if (open.phone && cached) {
    p.screen.push(c._id);
    if (!isCompany(c)) (p.individualScreens ??= []).push(c._id);
  }
  else if (open.phone) {
    p.missing.push(c._id);
    if (isCompany(c)) p.missingCompanies++;
    if (open.email) p.neither++;
  } else if (open.email) p.emailOnly.push(c._id);
  if (open.email) p.noEmail++;
}

async function schedule(ctx: MutationCtx, p: Pass) {
  if (p.cursor >= p.ids.length) {
    if (!p.deferred.length) p.state = "done";
    else {
      // Preserve the completed owners. Tomorrow only the capped requests need another turn.
      const stalled = p.round > 0 && p.deferred.length === p.ids.length;
      p.ids = p.deferred;
      p.deferred = [];
      p.cursor = 0;
      p.round++;
      p.blocked = [];
      p.state = stalled ? "stopped" : "waiting";
      p.wake = stalled ? undefined : Date.now() + DAY;
    }
  }
  p.updated = Date.now();
  p.generation++;
  await ctx.db.replace(p._id, p);
  if (p.state === "running" || p.state === "waiting")
    await ctx.scheduler.runAfter(p.wake ? Math.max(0, p.wake - Date.now()) : 0, internal.freePass.step,
      { passId: p._id, generation: p.generation });
}

async function requireBatchClosed(ctx: QueryCtx, p: Pass) {
  const batch = await ctx.db.query("outreachIndividualBatches").withIndex("by_pass", q => q.eq("passId", p._id)).order("desc").first();
  if (batch && batch.state !== "closed") fail("INVALID", "Finish the individual owner batch first.");
}

export const start = mutation({
  args: { ...org, contactIds: v.array(v.id("outreachContacts")), title: v.string() },
  handler: async (ctx, { organizationId, contactIds, title }) => {
    const { user, organization } = await requireMember(ctx, organizationId, "admin");
    if (!toolsUnlocked(organization)) fail("FORBIDDEN", "Outreach is locked");
    if (!freeDiscoveryStatus(process.env).exa) fail("INVALID", "Free discovery is disabled");
    const ids = [...new Set(contactIds)];
    if (!ids.length || ids.length > 5000) fail("INVALID", "Choose between 1 and 5,000 owners per pass");
    const prev = await latest(ctx, organizationId);
    if (prev && (prev.state === "running" || prev.state === "waiting")) fail("INVALID", "A free pass is already active");
    if (prev) {
      await requireBatchClosed(ctx, prev);
      await ctx.db.delete(prev._id);
    }
    const passId = await ctx.db.insert("outreachFreePasses", {
      organizationId, requestedBy: user._id, title: title.trim().slice(0, 160), ids, total: ids.length, cursor: 0,
      deferred: [], blocked: [], generation: 0, updated: Date.now(), round: 0, state: "running",
      skipped: 0, errors: 0, people: 0, emails: 0, screen: [], missing: [], missingCompanies: 0,
      noEmail: 0, neither: 0, emailOnly: [], screened: 0, submitted: 0,
    });
    await ctx.scheduler.runAfter(0, internal.freePass.step, { passId, generation: 0 });
    return passId;
  },
});

export const control = mutation({
  args: { ...org, ...work, action: v.union(v.literal("stop"), v.literal("resume"), v.literal("finish")) },
  handler: async (ctx, args) => {
    const { user, organization } = await requireMember(ctx, args.organizationId, "admin");
    const p = await ctx.db.get(args.passId);
    if (!p || p.organizationId !== args.organizationId || p.state === "done") fail("INVALID", "No active pass");
    if (args.action === "stop") {
      await ctx.db.patch(p._id, { state: "stopped", generation: p.generation + 1, updated: Date.now() });
      return;
    }
    if (p.generation !== args.generation || p.state === "running" && Date.now() - p.updated < 12 * 60_000)
      fail("INVALID", "Refresh the free pass before continuing");
    if (!toolsUnlocked(organization)) fail("FORBIDDEN", "Outreach is locked");
    p.requestedBy = user._id;
    p.state = "running";
    p.wake = undefined;
    p.blocked = [];
    if (args.action === "finish") {
      // Finalize remaining owners using cached results alone.
      p.ids = [...p.ids.slice(p.cursor), ...p.deferred];
      p.deferred = [];
      p.cursor = 0;
      p.blocked = ["finish"];
    }
    await schedule(ctx, p);
  },
});

export const step = internalMutation({
  args: work,
  handler: async (ctx, { passId, generation }) => {
    const p = await ctx.db.get(passId);
    if (!p || p.generation !== generation || !["running", "waiting"].includes(p.state) || (p.wake ?? 0) > Date.now()) return;
    const org = await ctx.db.get(p.organizationId);
    const user = await ctx.db.get(p.requestedBy);
    const membership = await ctx.db.query("memberships").withIndex("by_organization_and_user", q =>
      q.eq("organizationId", p.organizationId).eq("userId", p.requestedBy)).unique();
    if (!org || !toolsUnlocked(org) || !user || (!isSuperAdmin(user) && !["owner", "admin"].includes(membership?.role ?? "")) ||
        (!freeDiscoveryStatus(process.env).exa && !p.blocked.includes("finish"))) {
      await ctx.db.patch(passId, { state: "stopped", generation: generation + 1 });
      return;
    }
    p.state = "running";
    p.wake = undefined;
    // Personal owners stay local. Never send a home address to a business search.
    for (let i = 0; i < 48 && p.cursor < p.ids.length; i++) {
      const c = await ctx.db.get(p.ids[p.cursor]);
      if (!c || !eligible(c, p)) { p.skipped++; p.cursor++; continue; }
      const company = isCompany(c);
      const cached = await savedFreeCandidate(ctx, c);
      const open = needs(c);
      if (company && !p.blocked.includes("finish") && (!c.person || (open.phone && !cached?.phone) || open.email)) {
        p.updated = Date.now();
        p.generation++;
        await ctx.db.replace(passId, p);
        await ctx.scheduler.runAfter(0, internal.skipTrace.freeOnly, {
          passId, generation: p.generation, contactId: c._id, identity: freeIdentity(c), blocked: p.blocked,
          input: { name: c.name, company: c.company, mailing: c.mailing, person: c.person, address: c.property?.address,
            needPhone: open.phone && !cached?.phone, needEmail: open.email, pending: cached?.pending },
        });
        return;
      }
      tally(p, c, !!cached?.phone);
      p.cursor++;
    }
    await schedule(ctx, p);
  },
});

export const save = internalMutation({
  args: { ...work, contactId: v.id("outreachContacts"), identity: v.string(), blocked: v.array(v.string()),
    phone: v.optional(outreachPhone), email: v.optional(outreachEmail), pending: v.optional(outreachEmail),
    person: v.optional(outreachPerson), retry: v.boolean(), unavailable: v.boolean() },
  handler: async (ctx, args) => {
    const p = await ctx.db.get(args.passId);
    if (!p || p.state !== "running" || args.generation !== p.generation || p.ids[p.cursor] !== args.contactId) return;
    const c = await ctx.db.get(args.contactId);
    p.cursor++;
    p.blocked = args.blocked;
    if (!c || !eligible(c, p) || freeIdentity(c) !== args.identity) p.skipped++;
    else {
      const open = needs(c);
      const at = new Date().toISOString();
      const cells = cellsOf(c);
      const patch: Partial<Contact> = {};
      if (args.person && !c.person && cells.person.status !== "found") {
        patch.person = args.person;
        patch.home = args.person.address?.trim().toUpperCase();
        cells.person = { status: "found", at, source: args.person.source, chargedCents: 0 };
        p.people++;
      }
      if (open.email && args.email?.verified && args.email.nameMatch !== false) {
        patch.emails = [args.email];
        cells.email = { status: "found", at, source: args.email.source, chargedCents: 0,
          tries: [{ source: args.email.source, outcome: "hit" }, { source: "treg-verify", outcome: "hit", note: "Deliverable" }] };
        p.emails++;
      }
      if (patch.person || patch.emails)
        await ctx.db.patch(c._id, { ...patch, enrichment: cells, unlock: undefined, updatedAt: at });
      const prior = await ctx.db.query("outreachFreeCandidates").withIndex("by_contact", q => q.eq("contactId", c._id)).first();
      const existing = prior?.identity === args.identity && prior.organizationId === p.organizationId ? prior.phone : undefined;
      const phone = open.phone ? existing ?? args.phone : undefined;
      const allowed = phone && !phone.dnc && !phone.litigator && !await onDoNotCall(ctx, phone.number, await listsState(ctx)) ? phone : undefined;
      if (prior) await ctx.db.delete(prior._id);
      const pending = open.email && !patch.emails ? args.pending : undefined;
      if (allowed || pending) {
        const id = await ctx.db.insert("outreachFreeCandidates", { organizationId: p.organizationId, identity: args.identity,
          contactId: c._id, phone: allowed, pending });
        await ctx.scheduler.runAfter(20 * DAY, internal.freePass.expire, { id });
      }
      if (args.retry) p.deferred.push(c._id);
      else {
        if (args.unavailable) p.errors++;
        tally(p, { ...c, ...patch }, Boolean(allowed));
      }
    }
    await schedule(ctx, p);
  },
});

export const expire = internalMutation({
  args: { id: v.id("outreachFreeCandidates") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row) return;
    const remaining = row._creationTime + 90 * DAY - Date.now();
    if (remaining > 0) await ctx.scheduler.runAfter(Math.min(remaining, 20 * DAY), internal.freePass.expire, { id });
    else await ctx.db.delete(id);
  },
});

export const status = query({
  args: org,
  handler: async (ctx, { organizationId }) => {
    const { organization } = await requireMember(ctx, organizationId);
    const p = await latest(ctx, organizationId);
    if (!p) return null;
    const done = p.state === "done";
    const free = Math.max(0, freeLookupsLeft(organization) - (done ? (await heldLookups(ctx, organizationId)).phones.length : 0));
    const left = p.ids.length - p.cursor + p.deferred.length;
    const lastBatch = await ctx.db.query("outreachIndividualBatches").withIndex("by_pass", q => q.eq("passId", p._id)).order("desc").first();
    const prices = [...Array(p.missingCompanies).fill(COMPANY_UNLOCK_CENTS), ...Array(p.missing.length - p.missingCompanies).fill(UNLOCK_CENTS)];
    const individuals = p.individualScreens?.length ?? 0;
    const screenPrices = [...Array(individuals).fill(UNLOCK_CENTS), ...Array(p.screen.length - individuals).fill(COMPANY_UNLOCK_CENTS)];
    return {
      batchOpen: !!lastBatch && lastBatch.state !== "closed",
      passId: p._id, generation: p.generation, state: p.state, title: p.title, round: p.round, wake: p.wake,
      total: p.total, completed: p.total - left, deferred: p.deferred.length, updated: p.updated,
      skipped: p.skipped, errors: p.errors, emails: p.emails, people: p.people,
      screen: p.screen.length, missing: p.missing.length, neither: p.neither, noEmail: p.noEmail,
      emailOnly: p.emailOnly.length, screened: p.screened, submitted: p.submitted,
      screenCents: phonesCost(screenPrices, free), missingCents: phonesCost(prices, free),
      totalCents: phonesCost([...screenPrices, ...prices], free),
      dncReady: phoneScrub(process.env).connected && !await ctx.db.query("sourceCredit").withIndex("by_source", q => q.eq("source", "tracerfy")).first(),
      treg: freeDiscoveryStatus(process.env).treg,
    };
  },
});

// This is the only paid transition. Each page requires an authenticated
// request, the current position and an explicit remaining wallet ceiling.
export const approve = mutation({
  args: { ...org, ...work, mode: v.union(v.literal("screen"), v.literal("missing"), v.literal("emailOnly")), maxCents: v.number() },
  handler: async (ctx, { organizationId, passId, generation, mode, maxCents }) => {
    await requireMember(ctx, organizationId, "admin");
    const p = await ctx.db.get(passId);
    if (!p || p.organizationId !== organizationId || p.state !== "done" || p.generation !== generation)
      fail("INVALID", "Review the latest totals before continuing");
    if (!Number.isSafeInteger(maxCents) || maxCents < 0) fail("INVALID", "Invalid maximum");
    if (mode !== "emailOnly" && (!phoneScrub(process.env).connected ||
        await ctx.db.query("sourceCredit").withIndex("by_source", q => q.eq("source", "tracerfy")).first()))
      fail("INVALID", "Restore Tracerfy screening before requesting phones");
    await requireBatchClosed(ctx, p);
    const ids = p[mode].splice(0, 100);
    if (mode === "screen" && p.individualScreens) p.individualScreens = p.individualScreens.filter(id => !ids.includes(id));
    if (!ids.length) fail("INVALID", "Nothing left to submit");
    const ready: Id<"outreachContacts">[] = [];
    for (const id of ids) {
      const c = await ctx.db.get(id);
      if (!c || !eligible(c, p)) continue;
      const open = needs(c);
      if (mode === "emailOnly" ? !open.email : !open.phone) continue;
      if (mode === "screen" && !(await savedFreeCandidate(ctx, c))?.phone)
        fail("INVALID", "Saved phones have changed. Start a new free pass.");
      ready.push(id);
    }
    const result = ready.length ? await enqueueApproved(ctx, { organizationId, contactIds: ready, bulk: true,
      fields: mode === "screen" ? ["phone"] : mode === "emailOnly" ? ["email"] : ["person", "phone", "email"] }) :
      { queued: 0, costCents: 0 };
    if (result.costCents > maxCents) fail("INVALID", "Price changed. Review the remaining owners.");
    if (mode === "screen") p.screened += result.queued;
    else p.submitted += result.queued;
    if (mode === "missing") {
      let count = 0;
      for (const id of ids) { const c = await ctx.db.get(id); if (c && isCompany(c)) count++; }
      p.missingCompanies = Math.min(p.missing.length, Math.max(0, p.missingCompanies - count));
    }
    p.generation++;
    await ctx.db.replace(passId, p);
    return { generation: p.generation, more: p[mode].length > 0, chargedAtMost: result.costCents, queued: result.queued };
  },
});

export const active = internalQuery({
  args: work,
  handler: async (ctx, { passId, generation }) => {
    const p = await ctx.db.get(passId);
    return p?.state === "running" && p.generation === generation;
  },
});
