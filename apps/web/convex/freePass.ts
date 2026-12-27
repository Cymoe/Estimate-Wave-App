// Dedicated, opt-in work queue. No cron scans this queue. A free worker can
// publish people and verified mailboxes, but never a phone or a paid job.
import { v } from "convex/values";
import { countTreg, tregCalls } from "./lib/tregStats";
import { internal } from "./_generated/api";
import { savedBusinessFields, type BusinessFields } from "./lib/businessLookup";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalQuery, internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, isSuperAdmin, requireMember } from "./lib/access";
import { cityOf, companyKey, COMPANY_UNLOCK_CENTS, freeLookupsLeft, phonesCost, UNLOCK_CENTS } from "./lib/outreach";
import { isSampleAddress } from "./lib/emailOutreach";
import { validEmail, validPhone } from "./lib/individualProviders";
import { balance, enabledVerifiers, freeKey, limits, names, providers } from "./lib/freeEmail";
import { freeDiscoveryStatus, phoneScrub } from "./lib/skipTrace";
import { toolsUnlocked } from "./lib/tools";
import { cellsOf, enqueueApproved, freeIdentity, heldLookups, isCompany, isSampleRun, knownOf, knownFor, savedFreeCandidate } from "./outreach";
import { businessDomain, note } from "./lib/investorDiscovery";
import { plainName } from "./lib/skipTrace";
import { ageBand, outreachEmail, outreachPerson, outreachPhone } from "./schema";
import {begin as beginAgeCheck} from "./ageChecks";
import { combineBands, validBirthYear } from "./lib/ownerAge";
import { oceanAccount, oceanCeiling, oceanKey, oceanLimit, oceanScope, oceanSlot, oceanUnavailable, type OceanStatus } from "./lib/leadOcean";
import { evidenceLifetime, oceanReviewArgs } from "./lib/oceanEvidence";
import { officerRecords } from "./lib/officerRecords";
import { individual, norm, monthAfter, searchIdentity, starterKey, ownerSearchKey, reserveLite } from "./lib/ownerSearch";
import { listsState, onDoNotCall } from "./calls";

type Pass = Doc<"outreachFreePasses">;
type Contact = Doc<"outreachContacts">;
const org = { organizationId: v.id("organizations") };
const work = { passId: v.id("outreachFreePasses"), generation: v.number() };
const DAY = 86400000;
const latest = (ctx: QueryCtx, organizationId: Id<"organizations">, automatic = false, companyListId?: Id<"outreachLists">) =>
  ctx.db.query("outreachFreePasses").withIndex("by_org", q => q.eq("organizationId", organizationId))
    .filter(q => q.eq(q.field("companyListId"), companyListId))
    .filter(q => automatic ? q.eq(q.field("automatic"), true) : q.neq(q.field("automatic"), true)).order("desc").first();

export function eligible(c: Contact, p: Pick<Pass,"organizationId">) {
  return c.organizationId === p.organizationId && !c.leadId && !c.clientId && !isSampleRun(c) && !c.afterLookup &&
    !["skip", "not_interested", "lead", "client", "done"].includes(c.status) && c.email?.state !== "opted_out" &&
    !Object.values(cellsOf(c)).some(x => x?.status === "running" || x?.simulated);
}
export const needs = (c: Contact) => {
  const cells = cellsOf(c);
  return { phone: !c.phones?.length && cells.phone.status !== "found", email: !c.emails?.length && cells.email.status !== "found" };
};
function tally(p: Pass, c: Contact, cached: boolean, saved?: BusinessFields) {
  const open = gaps(c, p, saved);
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
  const verifyLast = p.savedChecks?.queue[0]?.recheck && !p.blocked.includes(VERIFY) &&
    p.savedChecks.queue.length > (p.savedChecks.deferred??0);
  if (p.cursor >= p.ids.length && !verifyLast) {
    if (!p.deferred.length && !p.savedChecks?.queue.length) p.state = "done";
    else {
      // Preserve the completed owners. Tomorrow only the capped requests need another turn.
      const stalled = !p.automatic && p.round > 0 && p.deferred.length === p.ids.length &&
        (!p.savedChecks || p.savedChecks.lastRemaining === p.savedChecks.queue.length);
      if (p.savedChecks) {
        p.savedChecks.lastRemaining = p.savedChecks.queue.length;
        p.savedChecks.deferred = 0;
        p.savedChecks.consecutiveErrors = 0;
      }
      if (p.companyListId) p.waitReason = stalled ? "No progress on the last free retry" : "Waiting for free discovery capacity";
      if (p.savedChecks?.queue.length) p.waitReason = "Waiting for free email verification";
      if (p.automatic) p.waitReason = "Waiting for free email verification";
      p.searchOnlyFrom = undefined;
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
    await ctx.scheduler.runAfter(p.wake ? Math.min(20 * DAY, Math.max(0, p.wake - Date.now())) : 0, internal.freePass.step,
      { passId: p._id, generation: p.generation });
}

async function requireBatchClosed(ctx: QueryCtx, p: Pass) {
  const batch = await ctx.db.query("outreachIndividualBatches").withIndex("by_pass", q => q.eq("passId", p._id)).order("desc").first();
  if (batch && batch.state !== "closed") fail("INVALID", "Finish the individual owner batch first.");
}

export const start = mutation({
  args: { ...org, peopleFirst:v.optional(v.boolean()), companyListId: v.optional(v.id("outreachLists")), automatic: v.optional(v.boolean()), includeAge:v.optional(v.boolean()), ageSources:v.optional(v.boolean()), useTrial:v.optional(v.boolean()), contactIds: v.array(v.id("outreachContacts")), title: v.string() },
  handler: async (ctx, { organizationId, contactIds, title, companyListId, automatic, includeAge, ageSources, useTrial, peopleFirst }) => {
    const { user, organization } = await requireMember(ctx, organizationId, "admin");
    if (!toolsUnlocked(organization)) fail("FORBIDDEN", "Outreach is locked");
    if ((includeAge || ageSources || useTrial) && !automatic)
      fail("INVALID", "Age checks require the free-only individual waterfall.");
    if (!freeDiscoveryStatus(process.env).exa) fail("INVALID", "Free discovery is disabled");
    const ids = [...new Set(contactIds)];
    if (!ids.length || ids.length > 5000) fail("INVALID", "Choose between 1 and 5,000 owners per pass");
    if (automatic) {
      const batch = await ctx.db.query("outreachIndividualBatches").withIndex("by_org", q => q.eq("organizationId", organizationId)).order("desc").first();
      if (batch && batch.state !== "closed") fail("INVALID", "Finish the manual batch first.");
    }
    if (companyListId && automatic) fail("INVALID", "Choose the company pass or the individual pass.");
    const prev = await latest(ctx, organizationId, automatic, companyListId);
    if (prev && (prev.state === "running" || prev.state === "waiting")) fail("INVALID", "A free pass is already active");
    if (prev) {
      await requireBatchClosed(ctx, prev);
      await ctx.db.delete(prev._id);
    }
    if(automatic && includeAge && ageSources)await beginAgeCheck(ctx,organizationId,user._id,ids,!!useTrial);
    const savedChecks = companyListId ? await planChecks(ctx, organizationId, companyListId, ids) : undefined;
    const passId = await ctx.db.insert("outreachFreePasses", {
      useOcean: companyListId && peopleFirst && oceanKey(companyListId) ? true : undefined,
      companyListId, savedChecks, peopleFirst: companyListId && peopleFirst ? true : undefined,
      ...(companyListId && savedChecks ? {cycle:Date.now(), stats:{}, rechecks:reviewCounts(savedChecks.queue)} : {}),
      ...(automatic ? { automatic: true, includeAge: !!includeAge, starter: !!starterKey(process.env), searches: 0 } : {}),
      organizationId, requestedBy: user._id, title: title.trim().slice(0, 160), ids, total: ids.length, cursor: 0,
      deferred: [], blocked: [], generation: 0, updated: Date.now(), round: 0, state: "running",
      skipped: 0, errors: 0, people: 0, emails: 0, screen: [], missing: [], missingCompanies: 0,
      noEmail: 0, neither: 0, emailOnly: [], screened: 0, submitted: 0,
    });
    await ctx.scheduler.runAfter(0, internal.freePass.step, { passId, generation: 0 });
    return passId;
  },
});

async function stopPass(ctx: MutationCtx, p: Pass) {
  await ctx.db.patch(p._id, {
    state: "stopped", wake: undefined, waitReason: undefined, generation: p.generation + 1, updated: Date.now(),
  });
}

// Operator-only hold for a previously observed company timer. Never select a
// pass by owner count alone or interrupt work created after the observation.
export const pauseWaitingCompany = internalMutation({
  args: { expectedTotal: v.number(), expectedCounty: v.string(), observedAt: v.number() },
  handler: async (ctx, { expectedTotal, expectedCounty, observedAt }) => {
    const key = process.env.OUTREACH_LEADOCEAN_LIST_ID?.trim();
    const id = key && ctx.db.normalizeId("outreachLists", key);
    const list = id ? await ctx.db.get(id) : null;
    if (!list?.definition.companyOwned || list.definition.county !== expectedCounty)
      fail("INVALID", "Configured company list changed");
    const p = await latest(ctx, list.organizationId, false, list._id);
    if (!p || p.total !== expectedTotal || p._creationTime > observedAt || !Number.isSafeInteger(observedAt) || observedAt > Date.now())
      fail("INVALID", "Company pass changed");
    if (p.state === "stopped" || p.state === "done") return { state: p.state, changed: false };
    if (p.state !== "waiting" || p.updated > observedAt)
      fail("INVALID", "Waiting company pass changed");
    await stopPass(ctx, p);
    return { state: "stopped", changed: true };
  },
});

export const control = mutation({
  args: { ...org, ...work, action: v.union(v.literal("stop"), v.literal("resume"), v.literal("finish")) },
  handler: async (ctx, args) => {
    const { user, organization } = await requireMember(ctx, args.organizationId, "admin");
    const p = await ctx.db.get(args.passId);
    if (!p || p.organizationId !== args.organizationId || p.state === "done") fail("INVALID", "No active pass");
    if (args.action === "stop") {
      await stopPass(ctx, p);
      return;
    }
    if (p.generation !== args.generation || p.state === "running" && Date.now() - p.updated < 12 * 60_000)
      fail("INVALID", "Refresh the free pass before continuing");
    if (!toolsUnlocked(organization)) fail("FORBIDDEN", "Outreach is locked");
    if (p.automatic) {
      p.waitReason = undefined;
      p.failures = 0;
      p.starter = !!starterKey(process.env);
    }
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
      p.officers=undefined; p.peopleFirst=undefined;
      if (p.savedChecks) {
        const reviews=p.savedChecks.queue.filter(x=>x.recheck).length;
        p.savedChecks.skipped+=p.savedChecks.queue.length-reviews;
        if(p.rechecks)p.rechecks.skipped+=reviews;
        p.savedChecks.queue=[];
      }
    }
    if (args.action === "resume" && p.officers?.ocean === "only") {
      await queueOfficer(ctx, p);
      return;
    }
    if (args.action === "resume" && p.savedChecks?.queue.length) {
      // Resume the saved inbox queue even when all company discovery is complete.
      p.savedChecks.consecutiveErrors = 0;
      p.savedChecks.deferred = 0;
      p.savedChecks.reason = undefined;
      p.savedChecks.lastRemaining = undefined;
      p.waitReason = undefined;
      p.updated = Date.now();
      p.generation++;
      await ctx.db.replace(p._id,p);
      await ctx.scheduler.runAfter(0,internal.freePass.step,{passId:p._id,generation:p.generation});
      return;
    }
    await schedule(ctx, p);
  },
});

// Re-evaluate a waiting full company list after its saved-address checks.
// Keep the original results and invalidate the old scheduled callback.
export const revisitCompany = internalMutation({
  args: {...org,...work,companyListId:v.id("outreachLists"),expectedTotal:v.number()},
  handler:async(ctx,{organizationId,companyListId,passId,generation,expectedTotal})=>{
    const p = await latest(ctx,organizationId,false,companyListId);
    if (!p || p._id!==passId || p.generation!==generation || p.state!=="waiting" ||
        !p.savedChecks || p.savedChecks.queue.length || p.total!==expectedTotal ||
        !await allowedToRun(ctx,p) || !await listActive(ctx,p))
      fail("INVALID","Refresh the company list before rerunning discovery.");
    await requireBatchClosed(ctx,p);
    for(const automatic of [false,true]){
      const other=await latest(ctx,organizationId,automatic);
      if(other && !["done","stopped"].includes(other.state)) fail("INVALID","Another free pass is active.");
    }
    const rows=await ctx.db.query("outreachMembers").withIndex("by_list",q=>q.eq("listId",companyListId)).collect();
    const ids=[...new Set(rows.map(r=>r.contactId))];
    if(ids.length!==expectedTotal || rows.length!==expectedTotal || rows.some(r=>r.organizationId!==organizationId))
      fail("INVALID","Company list membership changed.");
    for(const id of ids){
      const c=await ctx.db.get(id);
      if(!c || c.organizationId!==organizationId || !c.listIds.includes(companyListId) || !isCompany(c))
        fail("INVALID","Company list membership changed.");
    }
    const fresh=await planChecks(ctx,organizationId,companyListId,ids,true);
    p.savedChecks.queue=fresh.queue;
    p.savedChecks.lastRemaining=undefined;
    p.savedChecks.deferred=0;
    p.savedChecks.consecutiveErrors=0;
    p.savedChecks.reason=undefined;
    await ctx.db.patch(p._id,{ids,stats:{},cycle:Date.now(),rechecks:reviewCounts(fresh.queue),cursor:0,deferred:[],blocked:[],round:0,skipped:0,errors:0,
      screen:[],missing:[],missingCompanies:0,neither:0,noEmail:0,emailOnly:[],managerSearches:0,
      starter:undefined,searchOnlyFrom:undefined,searches:0,
      state:"running",waitReason:undefined,wake:undefined,generation:generation+1,savedChecks:p.savedChecks,updated:Date.now()});
    await ctx.scheduler.runAfter(0,internal.freePass.step,{passId,generation:generation+1});
    return {total:ids.length,generation:generation+1};
  }
});

export const step = internalMutation({
  args: work,
  handler: async (ctx, { passId, generation }) => {
    const p = await ctx.db.get(passId);
    if (!p || p.generation !== generation || !["running", "waiting"].includes(p.state)) return;
    if (p.wake && p.wake > Date.now()) {
      // A full calendar month can exceed a 32-bit scheduler delay.
      await ctx.scheduler.runAfter(Math.min(20 * DAY, p.wake - Date.now()), internal.freePass.step, {passId, generation});
      return;
    }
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
    p.waitReason = undefined;
    if (p.companyListId && !await listActive(ctx, p)) {
      await ctx.db.patch(passId, { state: "stopped", generation: generation + 1, updated: Date.now() });
      return;
    }
    const checks = p.savedChecks;
    if (checks?.queue.length && !checks.prioritized) {
      // Give every company a first chance before checking alternate inboxes.
      const seen = new Set<Contact["_id"]>();
      const first: typeof checks.queue = [], other: typeof checks.queue = [];
      for (const item of checks.queue) {
        (item.contacts.some(id => !seen.has(id)) ? first : other).push(item);
        for (const id of item.contacts) seen.add(id);
      }
      checks.queue = [...first, ...other].sort((a,b)=>Number(!!a.recheck)-Number(!!b.recheck));
      checks.prioritized = true;
      // An in-flight pass from before per-address deferral may already
      // have stopped on a network failure. Never clear a quota refusal.
      if (checks.reason === "Verification unavailable" && p.blocked.includes(VERIFY)) {
        p.blocked = p.blocked.filter(route => route !== VERIFY);
        deferAddress(checks);
      }
    }
    if (checks && (!checks.queue[0]?.recheck || p.cursor>=p.ids.length) && checks.queue.length > (checks.deferred ?? 0) && !p.blocked.includes(VERIFY)) {
      p.updated = Date.now();
      p.generation++;
      await ctx.db.replace(passId, p);
      await ctx.scheduler.runAfter(0, internal.skipTrace.verifySaved, { passId, generation: p.generation });
      return;
    }
    // The automatic queue is always opt-in. A legacy pass never visits this branch.
    if (p.companyListId && p.peopleFirst && !p.blocked.includes("finish")) {
      p.peopleFirst=undefined;
      await groupOfficers(ctx,p,p.ids,undefined,p.useOcean ? "first" : undefined);
      p.useOcean=undefined;
      if(p.officers){await queueOfficer(ctx,p);return;}
    }
    if(p.officers){await queueOfficer(ctx,p);return;}
    const known = p.automatic || p.companyListId ? await knownOf(ctx, p.organizationId) : null;
    for (let i = 0; i < 48 && p.cursor < p.ids.length; i++) {
      const c = await ctx.db.get(p.ids[p.cursor]);
      if (!c || !eligible(c, p)) { p.skipped++; p.cursor++; continue; }
      if (p.companyListId && (!inCompanyList(c, p) || (known && knownFor(c, known)))) { p.skipped++; p.cursor++; continue; }
      if (p.automatic && (!individual(c) || (known && knownFor(c, known)))) {
        p.skipped++; p.cursor++; continue;
      }
      const company = isCompany(c);
      const cached = await savedFreeCandidate(ctx, c);
      const saved = await savedBusinessFields(ctx, c);
      const open = gaps(c, p, saved);
      if (p.automatic && !p.blocked.includes("finish")) {
        const pending = open.email ? cached?.pending : undefined;
        const searched = c.freeSearch?.identity === freeIdentity(c);
        const search = !pending && (needsYear(c,p) || (!searched && ((open.phone && !cached?.phone) || open.email)));
        if (search && !searchIdentity(c)) { p.skipped++; p.cursor++; continue; }
        if (pending || search) {
          if (ownerSearchKey(process.env)) p.starter = false;
          if (search && p.starter && !await reserveLite(ctx)) {
            await waitForFree(ctx, p, "exhausted");
            return;
          }
          p.updated = Date.now();
          p.generation++;
          if (search) p.searches = (p.searches ?? 0) + 1;
          await ctx.db.replace(passId, p);
          const job = { passId, generation: p.generation };
          await ctx.scheduler.runAfter(0, internal.skipTrace.searchOwner, job);
          // Actions are at-most-once. Recover a lost worker without accepting stale results.
          await ctx.scheduler.runAfter(120000, internal.freePass.recoverOwner, job);
          return;
        }
      }
      // If queued verification could resolve this email, finish the other
      // fields now and revisit this one after the shared verdict is available.
      const queuedEmail = !!(p.companyListId && open.email &&
        p.savedChecks?.queue.some(item=>!item.recheck && item.contacts.includes(c._id)));
      if (queuedEmail) open.email = false;
      if (!p.automatic && company && !p.blocked.includes("finish") && ((!c.person && !saved?.person) || (open.phone && !cached?.phone) || open.email)) {
        p.updated = Date.now();
        p.generation++;
        await ctx.db.replace(passId, p);
        if(p.companyListId) await ctx.scheduler.runAfter(300000,internal.freePass.recoverCompany,{passId,generation:p.generation});
        await ctx.scheduler.runAfter(0, internal.skipTrace.freeOnly, {
          passId, generation: p.generation, contactId: c._id, identity: freeIdentity(c), blocked: p.blocked,
          byField: !!p.companyListId, queuedEmail, searchOnly: p.searchOnlyFrom !== undefined && p.cursor >= p.searchOnlyFrom,
          input: { name: c.name, company: c.company, mailing: c.mailing, person: c.person ?? saved?.caller, address: c.property?.address,
            needPhone: open.phone && !cached?.phone, needEmail: open.email, pending: cached?.pending },
        });
        return;
      }
      if (queuedEmail && !p.blocked.includes("finish")) p.deferred.push(c._id);
      else tally(p, c, !!cached?.phone, saved);
      p.cursor++;
    }
    await schedule(ctx, p);
  },
});

export const save = internalMutation({
  args: { ...work, calls: v.optional(tregCalls), contactId: v.id("outreachContacts"), identity: v.string(), blocked: v.array(v.string()),
    verifier: v.optional(v.string()), usedName:v.optional(v.boolean()), stats:v.optional(v.record(v.string(),v.number())),
    phone: v.optional(outreachPhone), email: v.optional(outreachEmail), pending: v.optional(outreachEmail),
    band:v.optional(ageBand),ageConflict:v.optional(v.boolean()), searchedAge:v.optional(v.boolean()),
    birth: v.optional(v.object({year:v.number(),domain:v.string()})),
    wait: v.optional(v.string()), automatic: v.optional(v.boolean()),
    person: v.optional(outreachPerson), retry: v.boolean(), unavailable: v.boolean() },
  handler: async (ctx, args) => {
    const p = await ctx.db.get(args.passId);
    if (!p || p.state !== "running" || args.generation !== p.generation || p.ids[p.cursor] !== args.contactId) return;
    if (!!p.automatic !== !!args.automatic) return;
    if (p.automatic && args.wait) { await waitForFree(ctx, p, args.wait); return; }
    if (p.companyListId && !await allowedToRun(ctx,p)) {
      await ctx.db.patch(p._id, {state:"stopped",generation:p.generation+1,updated:Date.now()});
      return;
    }
    if (p.automatic && !await allowedToRun(ctx,p)) { await waitForFree(ctx,p,"configuration"); return; }
    const activity = await countTreg(ctx, p.organizationId, args.calls);
    p.failures = 0;
    if (p.companyListId && args.usedName) p.managerSearches=(p.managerSearches??0)+1;
    const c = await ctx.db.get(args.contactId);
    p.cursor++;
    p.blocked = p.automatic && args.retry ? ["verify"] : args.blocked;
    if (!c || !eligible(c, p) || freeIdentity(c) !== args.identity ||
      (p.companyListId && args.usedName && c.person && c.person.name !== args.person?.name) ||
      (p.companyListId && (!inCompanyList(c, p) || !await listActive(ctx, p) || knownFor(c, await knownOf(ctx, p.organizationId)))) ||
      (p.automatic && (!individual(c) || knownFor(c, await knownOf(ctx, p.organizationId))))) p.skipped++;
    else {
      const saved = await savedBusinessFields(ctx, c);
      const open = gaps(c, p, saved);
      const at = new Date().toISOString();
      const cells = cellsOf(c);
      const patch: Partial<Contact> = {};
      if (args.person && !c.person && !saved?.person && cells.person.status !== "found") {
        patch.person = args.person;
        patch.home = args.person.address?.trim().toUpperCase();
        cells.person = { status: "found", at, source: args.person.source, chargedCents: 0 };
        p.people++;
      }
      if (open.email && args.email?.verified && args.email.nameMatch !== false &&
          (!p.companyListId || (!c.emails?.some(e=>e.email.trim().toLowerCase()===args.email!.email) &&
           !await suppressed(ctx,p.organizationId,args.email.email)))) {
        patch.emails = [args.email, ...(c.emails ?? []).filter(e => e.email.toLowerCase() !== args.email!.email.toLowerCase())];
        cells.email = { status: "found", at, source: args.email.source, chargedCents: 0,
          tries: [{ source: args.email.source, outcome: "hit" }, { source: (args.verifier ?? "treg")+"-verify", outcome: "hit", note: "Deliverable" }] };
        p.emails++;
      }
      if (activity.length) {
        if (patch.emails) cells.email.tregActivity = activity;
        else if (patch.person) cells.person.tregActivity = activity;
      }
      if (args.birth && needsYear(c,p) && validBirthYear(args.birth.year)) {
        patch.ownerBirth = { ...args.birth, recordedAt: at, identity: args.identity };
        p.agesAdded = (p.agesAdded ?? 0) + 1;
      }
      if(!patch.ownerBirth && needsYear(c,p)&&(args.band||args.ageConflict)){
        const prior=c.ageHints?.identity===args.identity?c.ageHints:{identity:args.identity};
        patch.ageHints={...prior,...(args.ageConflict?{conflict:true,band:undefined}:combineBands(prior,args.band!))};
      }
      if (p.automatic && args.searchedAge !== undefined) {
        patch.freeSearch = { identity: args.identity, age: args.searchedAge };
      }
      if (patch.person || patch.emails || patch.ownerBirth || patch.ageHints || patch.freeSearch)
        await ctx.db.patch(c._id, { ...patch, ...(patch.person || patch.emails ? {enrichment:cells,unlock:undefined} : {}), updatedAt: at });
      const prior = await ctx.db.query("outreachFreeCandidates").withIndex("by_contact", q => q.eq("contactId", c._id)).first();
      const existing = prior?.identity === args.identity && prior.organizationId === p.organizationId &&
        prior._creationTime > Date.now() - 90 * DAY ? prior.phone : undefined;
      const phone = open.phone ? existing ?? args.phone : undefined;
      const allowed = phone && !phone.dnc && !phone.litigator && !await onDoNotCall(ctx, phone.number, await listsState(ctx)) ? phone : undefined;
      const pending = open.email && !patch.emails ? args.pending : undefined;
      if ((p.automatic || p.companyListId) && prior && prior.identity === args.identity && prior.organizationId === p.organizationId &&
          prior._creationTime > Date.now() - 90 * DAY && (allowed || pending)) {
        await ctx.db.patch(prior._id, { phone: allowed, pending });
      } else {
        if (prior) await ctx.db.delete(prior._id);
        if (allowed || pending) {
          const id = await ctx.db.insert("outreachFreeCandidates", { organizationId: p.organizationId, identity: args.identity,
            contactId: c._id, phone: allowed, pending });
          await ctx.scheduler.runAfter(20 * DAY, internal.freePass.expire, { id });
        }
      }
      if(p.companyListId && args.stats){
        const still=gaps({...c,...patch},p);
        const incomplete=still.email||(still.phone&&!allowed)||!(c.person||patch.person);
        const stats=args.stats;
        const result=args.retry ? "Waiting for free capacity" : !incomplete ? "Fields covered" :
          args.unavailable ? "Source unavailable" : "Free sources exhausted";
        if(incomplete&&!args.retry&&!args.unavailable)note(stats,"exhausted");
        if(pending)note(stats,"awaitingVerification");
        const listId=p.companyListId;
        const previous=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",c._id).eq("listId",listId)).first();
        const cycle=p.cycle??p._creationTime;
        const event={organizationId:p.organizationId,passId:p._id,contactId:c._id,listId,cycle,stats,result,at:Date.now()};
        if(previous?.passId===p._id && previous.cycle===cycle && (previous.stats.officerRows || previous.stats.oceanRows)) {
          event.stats={...previous.stats};
          for(const [key,count] of Object.entries(stats))note(event.stats,key,count);
        }
        if(previous)await ctx.db.replace(previous._id,event);
        else await ctx.db.insert("outreachFreeReviews",event);
        const totals=p.stats??={};
        for(const [key,count] of Object.entries(stats))note(totals,key,count);
      }
      if (args.retry) p.deferred.push(c._id);
      else {
        if (args.unavailable) p.errors++;
        tally(p, { ...c, ...patch }, Boolean(allowed), saved);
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
  args: { ...org, automatic: v.optional(v.boolean()), companyListId: v.optional(v.id("outreachLists")) },
  handler: async (ctx, { organizationId, automatic, companyListId }) => {
    const { user, organization } = await requireMember(ctx, organizationId);
    const p = await latest(ctx, organizationId, automatic, companyListId);
    if (!p) return null;
    const done = p.state === "done";
    const freeOnly = p.automatic || p.companyListId;
    const free = freeOnly ? 0 : isSuperAdmin(user) ? Infinity : Math.max(0, freeLookupsLeft(organization) - (done ? (await heldLookups(ctx, organizationId)).phones.length : 0));
    const left = p.ids.length - p.cursor + p.deferred.length;
    const lastBatch = await ctx.db.query("outreachIndividualBatches").withIndex("by_pass", q => q.eq("passId", p._id)).order("desc").first();
    const prices = freeOnly ? [] : [...Array(p.missingCompanies).fill(COMPANY_UNLOCK_CENTS), ...Array(p.missing.length - p.missingCompanies).fill(UNLOCK_CENTS)];
    const individuals = p.individualScreens?.length ?? 0;
    const screenPrices = freeOnly ? [] : [...Array(individuals).fill(UNLOCK_CENTS), ...Array(p.screen.length - individuals).fill(COMPANY_UNLOCK_CENTS)];
    return {
      leadOcean: oceanScope(companyListId) ? {
        configured: !!oceanKey(companyListId), available: oceanAvailable(p),
        running: !!p.officers?.ocean && p.state === "running", reason: p.oceanIssue,
        improvedRetry: legacyOceanRetry(p) && oceanAvailable(p),
      } : undefined,
      verifiers: enabledVerifiers(process.env), managerSearches:p.managerSearches, stats:p.stats, cycle:p.cycle,
      rechecks:p.rechecks&&{...p.rechecks,remaining:p.savedChecks?.queue.filter(x=>x.recheck).length??0},
      savedChecks: p.savedChecks && { byVerifier:p.savedChecks.byVerifier, total:p.savedChecks.total, remaining:p.savedChecks.queue.filter(x=>!x.recheck).length,
        valid:p.savedChecks.valid, invalid:p.savedChecks.invalid, unsure:p.savedChecks.unsure,
        skipped:p.savedChecks.skipped, attempts:p.savedChecks.attempts, reason:p.savedChecks.reason },
      includeAge:p.includeAge, agesAdded:p.agesAdded, automatic: p.automatic, starter: p.starter, searches: p.searches, waitReason: p.waitReason,
      batchOpen: !!lastBatch && lastBatch.state !== "closed",
      passId: p._id, generation: p.generation, state: p.state, title: p.title, round: p.round, wake: p.wake,
      total: p.total, completed: p.total - left, deferred: p.deferred.length, updated: p.updated,
      skipped: p.skipped, errors: p.errors, emails: p.emails, people: p.people,
      screen: p.screen.length, missing: p.missing.length, neither: p.neither, noEmail: p.noEmail,
      emailOnly: p.emailOnly.length, screened: p.screened, submitted: p.submitted,
      screenCents: phonesCost(screenPrices, free), missingCents: phonesCost(prices, free),
      totalCents: phonesCost([...screenPrices, ...prices], free),
      dncReady: !freeOnly && phoneScrub(process.env).connected && !await ctx.db.query("sourceCredit").withIndex("by_source", q => q.eq("source", "tracerfy")).first(),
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
    if (p.automatic || p.companyListId) fail("INVALID", "Automatic waterfalls are free only.");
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
      const saved = await savedBusinessFields(ctx, c);
      const open = gaps(c, p, saved);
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
  args: { ...work, officer:v.optional(v.id("outreachContacts")), address:v.optional(v.string()), number:v.optional(v.string()) },
  handler: async (ctx, { passId, generation, address, number, officer }) => {
    const p = await ctx.db.get(passId);
    if (!p || p.state !== "running" || p.generation !== generation) return false;
    if (officer ? !p.officers?.groups[p.officers.index]?.includes(officer) : p.officers) return false;
    const id = officer ?? p.ids[p.cursor];
    const c = id && await ctx.db.get(id);
    if (!c || !eligible(c,p) || !await allowedToRun(ctx,p)) return false;
    if(officer){
      const known=await knownOf(ctx,p.organizationId);
      if((address && known.has("e:"+address)) || (number && known.has("p:"+number)))return false;
    }
    if (number && (c.phones?.some(e=>validPhone(e.number)===number) ||
        await onDoNotCall(ctx,number,await listsState(ctx)))) return false;
    if (address && ((p.companyListId && isSampleAddress(address)) || c.emails?.some(e => e.email.trim().toLowerCase() === address) ||
        await suppressed(ctx,p.organizationId,address))) return false;
    return !p.companyListId || (inCompanyList(c,p) && await listActive(ctx,p) &&
      !knownFor(c,await knownOf(ctx,p.organizationId)));
  },
});

// No credentials or contact details in scheduled function arguments. The worker
// reads the current owner only while its generation is authorized.
export async function allowedToRun(ctx: QueryCtx, p: Pick<Pass, "organizationId" | "requestedBy">) {
  if (!freeDiscoveryStatus(process.env).exa) return false;
  const org = await ctx.db.get(p.organizationId);
  const user = await ctx.db.get(p.requestedBy);
  if (!org || !toolsUnlocked(org) || !user) return false;
  const membership = await ctx.db.query("memberships").withIndex("by_organization_and_user", q =>
    q.eq("organizationId", p.organizationId).eq("userId", p.requestedBy)).unique();
  return isSuperAdmin(user) || ["owner", "admin"].includes(membership?.role ?? "");
}

// Only the dedicated Starter-only account may cover a keyless cooldown.
// Use the same deployment-wide monthly reservations as the individual queue.
export const reserveCompanyLite = internalMutation({
  args: {...work,officer:v.optional(v.id("outreachContacts"))},
  handler: async (ctx, {passId, generation,officer}) => {
    const p = await ctx.db.get(passId);
    if (!p?.companyListId || p.automatic || p.generation !== generation || p.state !== "running" ||
        !starterKey(process.env) || !await allowedToRun(ctx,p) || !await listActive(ctx,p)) return false;
    if (officer ? !p.officers?.groups[p.officers.index]?.includes(officer) : p.officers) return false;
    const id = officer ?? p.ids[p.cursor];
    const c = id && await ctx.db.get(id);
    if (!c || !inCompanyList(c,p) || knownFor(c,await knownOf(ctx,p.organizationId)) || !await reserveLite(ctx)) return false;
    // When free capacity first becomes available mid-pass, give the earlier
    // deferred rows a search-only turn. Never repeat capped company routes.
    if (!officer && !p.starter && !p.round && !p.savedChecks?.queue.some(x=>!x.recheck) && p.deferred.length) {
      p.ids = p.ids.slice(p.cursor);
      p.cursor = 0;
      p.searchOnlyFrom = p.ids.length;
      p.ids.push(...p.deferred);
      p.deferred = [];
    }
    p.starter = true;
    p.searches = (p.searches ?? 0) + 1;
    await ctx.db.replace(passId,p);
    return true;
  },
});

async function waitForFree(ctx: MutationCtx, p: Pass, reason: string) {
  const failures = (p.failures ?? 0) + 1;
  p.failures = failures;
  p.waitReason = reason === "configuration" ? "Check free search settings and permissions" :
    reason === "exhausted" ? "Waiting for the monthly Starter reset" :
    reason === "limited" ? "Waiting for free search capacity" : "Search temporarily unavailable";
  p.state = reason === "configuration" || (reason === "error" && failures >= 4) ? "stopped" : "waiting";
  const delay = reason === "limited" ? (p.starter ? 60_000 : 3600000) : 30000;
  p.wake = p.state === "stopped" ? undefined : reason === "exhausted" ? monthAfter(Date.now()) :
    Date.now() + Math.min(DAY, delay * 2 ** Math.min(12, failures - 1));
  await schedule(ctx, p);
}

export const recoverOwner = internalMutation({
  args: work,
  handler: async (ctx, {passId, generation}) => {
    const p = await ctx.db.get(passId);
    if (p?.automatic && p.state === "running" && p.generation === generation) await waitForFree(ctx, p, "error");
  },
});

function needsYear(c: Contact,p: Pass) {
  if (!p.automatic || !p.includeAge) return false;
  const identity = freeIdentity(c);
  return c.ownerBirth?.identity !== identity && !(c.freeSearch?.identity === identity && c.freeSearch.age);
}

export const ownerInput = internalQuery({
  args: work,
  handler: async (ctx, {passId, generation}) => {
    const p = await ctx.db.get(passId);
    if (!p?.automatic || p.state !== "running" || p.generation !== generation || p.blocked.includes("finish")) return null;
    const contactId = p.ids[p.cursor];
    const c = await ctx.db.get(contactId);
    const job = {passId, generation, contactId, automatic: true, blocked: p.blocked, identity: c ? freeIdentity(c) : "",
      retry: false, unavailable: false};
    if (!await allowedToRun(ctx, p)) return {job, wait: "configuration"};
    if (!c || !eligible(c,p) || !individual(c)) return {job};
    const cached = await savedFreeCandidate(ctx, c);
    const open = gaps(c, p);
    const lookup = searchIdentity(c);
    const pending = open.email ? cached?.pending : undefined;
    const age = needsYear(c,p);
    if (age && lookup) lookup.query += " age born";
    return {job, lookup, pending, age, phone: open.phone && !cached?.phone, email: open.email, starter: p.starter};
  },
});

// Verify existing company inboxes once per normalized address. Scheduled jobs
// receive only an opaque pass ID and generation, never an email or API key.
const VERIFY = "treg.people.email.verify";

export function gaps(c: Contact, p: Pick<Pass, "companyListId">, saved?: BusinessFields) {
  const open = needs(c);
  if (p.companyListId) {
    open.email = !c.emails?.some(e=>e.verified===true && e.nameMatch!==false && e.grade!=="F" &&
      validEmail(e.email) && !isSampleAddress(e.email));
    open.phone = !c.phones?.some(n=>!n.dnc && !n.litigator && n.grade!=="F" && validPhone(n.number));
  }
  if (saved?.phone) open.phone = false;
  if (saved?.email) open.email = false;
  return open;
}

function inCompanyList(c: Contact, p: Pick<Pass,"companyListId"|"organizationId">) {
  return !!p.companyListId && c.listIds.includes(p.companyListId) && isCompany(c) && eligible(c, p);
}
export async function listActive(ctx: QueryCtx, p: Pick<Pass,"companyListId"|"organizationId">) {
  const l = p.companyListId && await ctx.db.get(p.companyListId);
  return !!l && l.organizationId === p.organizationId && !l.filling && !l.removing && !l.archivedAt && l.definition.companyOwned === true;
}
function unchecked(e: NonNullable<Contact["emails"]>[number]) {
  return e.verified === undefined && !e.checked && e.grade !== "F" && e.nameMatch !== false
    && !isSampleAddress(e.email.trim()) ? validEmail(e.email) : undefined;
}
export const suppressed = async (ctx: QueryCtx, organizationId: Pass["organizationId"], email: string) =>
  !!await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email",
    q => q.eq("organizationId", organizationId).eq("email", email)).first();

function reviewCounts(queue:{recheck?:boolean}[]){
  return {total:queue.filter(x=>x.recheck).length,valid:0,invalid:0,unsure:0,skipped:0};
}
function uncertain(e:NonNullable<Contact["emails"]>[number]){
  return e.checked==="unknown"&&e.verified===undefined&&e.grade!=="F"&&e.nameMatch!==false&&
    !isSampleAddress(e.email.trim())?validEmail(e.email):undefined;
}
async function planChecks(ctx: MutationCtx, organizationId: Pass["organizationId"], companyListId: Id<"outreachLists">, ids: Pass["ids"], reviewsOnly=false) {
  const scope = { organizationId, companyListId };
  if (!await listActive(ctx, scope)) fail("INVALID","Choose an active company list.");
  if (!enabledVerifiers(process.env).length) fail("INVALID","Connect a free email verifier first.");
  const unique = new Map<string,Set<Contact["_id"]>>(),reviews=new Map<string,Set<Contact["_id"]>>();
  const known = await knownOf(ctx, organizationId);
  for (const id of ids) {
    const c = await ctx.db.get(id);
    if (!c || c.organizationId !== organizationId || !c.listIds.includes(companyListId) || !isCompany(c))
      fail("INVALID","Refresh the selected company list.");
    if (!eligible(c, scope) || knownFor(c, known)) continue;
    for (const e of c.emails ?? []) {
      const prior=uncertain(e);
      if(prior&&!c.emails?.some(x=>x.verified&&x.grade!=="F"&&x.nameMatch!==false)){
        const group=reviews.get(prior)??new Set<Contact["_id"]>();
        group.add(id);reviews.set(prior,group);
      }
      if(reviewsOnly)continue;
      const email = unchecked(e);
      if (!email) continue;
      const contacts = unique.get(email) ?? new Set<Contact["_id"]>();
      contacts.add(id);
      unique.set(email, contacts);
    }
  }
  const queue = [];
  for (const [email, contacts] of unique) {
    if (!await suppressed(ctx, organizationId, email)) queue.push({ email, contacts: [...contacts] });
  }
  const total=queue.length;
  for(const [email,contacts] of reviews)if(!unique.has(email)&&!await suppressed(ctx,organizationId,email))
    queue.push({email,contacts:[...contacts],recheck:true});
  return {queue,total,valid:0,invalid:0,unsure:0,skipped:0,attempts:0};
}

async function remainingMatches(ctx: QueryCtx, p: Pass) {
  const item = p.savedChecks?.queue[0];
  const matches: Contact[] = [];
  if (!item || await suppressed(ctx,p.organizationId,item.email)) return matches;
  const known = await knownOf(ctx,p.organizationId);
  for (const id of item.contacts) {
    const c = await ctx.db.get(id);
    if (c && inCompanyList(c,p) && !knownFor(c,known) && (!item.recheck||gaps(c,p).email)&&c.emails?.some(e=>(item.recheck?uncertain(e):unchecked(e))===item.email)) matches.push(c);
  }
  return matches;
}

export const savedInput = internalQuery({
  args: work,
  handler: async (ctx,{passId,generation}) => {
    const p = await ctx.db.get(passId);
    if (!p?.savedChecks?.queue.length || p.generation !== generation || p.state !== "running") return null;
    if (!await allowedToRun(ctx,p) || !await listActive(ctx,p)) return null;
    return { email: (await remainingMatches(ctx,p)).length ? p.savedChecks.queue[0].email : undefined };
  }
});

function deferAddress(checks: NonNullable<Pass["savedChecks"]>) {
  // Try another address, at most once per address per round.
  checks.queue.push(checks.queue.shift()!);
  checks.deferred = (checks.deferred ?? 0) + 1;
  checks.consecutiveErrors = (checks.consecutiveErrors ?? 0) + 1;
}

export const saveCheck = internalMutation({
  args: {...work, calls:v.optional(tregCalls), verdict:v.union(v.literal("valid"),v.literal("invalid"),v.literal("unsure"),
    v.literal("skip"),v.literal("pause")), reason:v.optional(v.string()), provider:v.optional(v.string())},
  handler: async (ctx,{passId,generation,verdict,reason,provider,calls}) => {
    const p = await ctx.db.get(passId);
    if (!p?.savedChecks?.queue.length || p.generation !== generation || p.state !== "running") return;
    if (!await allowedToRun(ctx,p) || !await listActive(ctx,p)) {
      await ctx.db.patch(passId,{state:"stopped",generation:generation+1,updated:Date.now()});
      return;
    }
    await countTreg(ctx, p.organizationId, calls);
    const checks=p.savedChecks;
    const recheck=checks.queue[0].recheck;
    const totals=recheck&&p.rechecks?p.rechecks:checks;
    if (verdict !== "skip"&&!recheck) checks.attempts++;
    if(recheck&&verdict!=="skip")note(p.stats,"recheck-"+(provider??verdict));
    if (verdict === "pause") {
      // Leave this item pending. Other free sources can still fill gaps.
      checks.reason=reason;
      if (reason === "Verification unavailable" || reason === "No confirmed free verdict" ||
          /^Verification unavailable \(5\d\d\)$/.test(reason ?? "")) {
        deferAddress(checks);
        if (checks.consecutiveErrors! >= 3) p.blocked.push(VERIFY);
      } else p.blocked.push(VERIFY);
    } else {
      checks.consecutiveErrors=0;
      const contacts = verdict === "skip" ? [] : await remainingMatches(ctx,p);
      const {email}=checks.queue.shift()!;
      checks.reason=undefined;
      if (verdict === "skip" || !contacts.length) totals.skipped++;
      else {
        totals[verdict]++;
        if (provider&&!recheck) {
          const counts = checks.byVerifier ??= {};
          counts[provider] = (counts[provider] ?? 0) + 1;
        }
        for (const c of contacts) {
          const emails=c.emails!.map(e=>(recheck?uncertain(e):unchecked(e))!==email ? e :
            verdict==="unsure" ? {...e,checked:"unknown"} : {...e,checked:undefined,verified:verdict==="valid"});
          if(recheck&&verdict==="valid"){
            p.emails++;
            if(!p.deferred.includes(c._id)&&!p.ids.slice(p.cursor).includes(c._id)){
              p.noEmail=Math.max(0,p.noEmail-1);
              p.emailOnly=p.emailOnly.filter(id=>id!==c._id);
              if(p.missing.includes(c._id))p.neither=Math.max(0,p.neither-1);
            }
            const r=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>q.eq("contactId",c._id).eq("listId",p.companyListId!)).first();
            if(r?.passId===p._id)await ctx.db.patch(r._id,{result:"Saved email verified on recheck",stats:{...r.stats,recovered:1}});
          }
          await ctx.db.patch(c._id,{emails,updatedAt:new Date().toISOString()});
        }
      }
    }
    p.updated=Date.now();
    p.generation++;
    await ctx.db.replace(passId,p);
    await ctx.scheduler.runAfter(0,internal.freePass.step,{passId,generation:p.generation});
  }
});

// The free APIs share one deployment-wide allowance. Acquire a short lease
// before reading a balance, then reserve a credit before sending any address.
// Losing a worker costs at most a reservation and never releases credit twice.
const providerId = v.union(v.literal("emailvalidation"),v.literal("bouncelayer"),v.literal("zerobounce"),v.literal("reoon"));
export const verifierLease = internalMutation({
  args: {id:providerId},
  handler: async (ctx,{id}) => {
    if (!freeKey(id,process.env)) return null;
    const now = Date.now();
    const record = await ctx.db.query("outreachFreeVerifierUsage").withIndex("by_provider",q=>q.eq("provider",id)).unique();
    if (record && (record.lease > now || record.nextAt > now + 12500)) return null;
    const period = id === "emailvalidation" ? "signup" : new Date(now).toISOString().slice(0,id==="reoon"?10:7);
    const used = record?.period === period ? record.used : 0;
    const instant = record?.instant ?? 0;
    if (used >= limits[id] && (id !== "reoon" || instant >= limits.instant)) return null;
    const delay = Math.max(0,(record?.nextAt ?? 0)-now);
    const lease = now + delay + 40000;
    const state = {provider:id,period,used,instant,lease,nextAt:now+delay,reserved:false,
      lastBalance:record?.period===period ? record.lastBalance : undefined, lastInstant:record?.lastInstant};
    if (record) await ctx.db.replace(record._id,state);
    else await ctx.db.insert("outreachFreeVerifierUsage",state);
    return {lease, delay};
  }
});

export const reserveCheck = internalMutation({
  args:{id:providerId,lease:v.number(),remaining:v.number(),instant:v.optional(v.number()),claimedGrant:v.optional(v.boolean())},
  handler:async(ctx,{id,lease,remaining,instant,claimedGrant})=>{
    const r = await ctx.db.query("outreachFreeVerifierUsage").withIndex("by_provider",q=>q.eq("provider",id)).unique();
    if (!r || r.lease !== lease || r.reserved || r.nextAt > Date.now() || lease <= Date.now() || !freeKey(id,process.env)) return false;
    // Claiming a new agent account can increase its free grant once, mid-month.
    const claimed = id === "bouncelayer" && claimedGrant && process.env.BOUNCELAYER_CLAIM_URL &&
      r.lastBalance !== undefined && r.lastBalance <= 25 && r.used <= 25 && remaining > 25;
    if (!Number.isSafeInteger(remaining) || remaining < 0 || remaining > limits[id] ||
        (r.lastBalance !== undefined && remaining > r.lastBalance && !claimed)) return false;
    if (id === "reoon" && (instant === undefined || !Number.isSafeInteger(instant) || instant < 0 ||
        instant > limits.instant || (r.lastInstant !== undefined && instant > r.lastInstant))) return false;
    if (remaining > 0 && r.used < limits[id]) {
      await ctx.db.patch(r._id,{used:r.used+1,lastBalance:remaining,lastInstant:instant,reserved:true});
      return true;
    }
    if (id==="reoon" && remaining===0 && instant && r.instant < limits.instant) {
      await ctx.db.patch(r._id,{instant:r.instant+1,lastBalance:0,lastInstant:instant,reserved:true});
      return true;
    }
    return false;
  }
});

export const releaseVerifier = internalMutation({
  args:{id:providerId,lease:v.number(),ok:v.boolean()},
  handler:async(ctx,{id,lease,ok})=>{
    const r = await ctx.db.query("outreachFreeVerifierUsage").withIndex("by_provider",q=>q.eq("provider",id)).unique();
    if (!r || r.lease !== lease) return;
    // Budget both the balance read and verification under BounceLayer's 10/min.
    const delay = !ok ? 15*60000 : id==="bouncelayer" ? 12200 : 0;
    await ctx.db.patch(r._id,{lease:0,nextAt:Date.now()+delay});
  }
});

export const canCheckBalances = internalQuery({
  args:org,
  handler:async(ctx,{organizationId})=>{
    const {organization} = await requireMember(ctx,organizationId,"admin");
    return toolsUnlocked(organization) && process.env.OUTREACH_FREE_DISCOVERY !== "off";
  }
});

// Deliberately no email input. Only the providers' free balance endpoints.
export const checkBalances = action({
  args:org,
  handler:async(ctx,args):Promise<{name:string; status:string}[]>=>{
    if (!await ctx.runQuery(internal.freePass.canCheckBalances,args)) fail("FORBIDDEN","Outreach is locked");
    return Promise.all(providers.map(async id=>{
      const name = names[id];
      const key = freeKey(id,process.env);
      if (!key) return {name,status:"Not enabled"};
      const b = await balance(id,key);
      if (!b) return {name,status:"Balance unavailable or outside free limits"};
      return {name,status:id==="reoon" ? b.remaining+" daily · "+b.instant+" instant" : b.remaining+" credits left"};
    }));
  }
});

// A provider timeout must never silently lose the rest of a company list.
export const recoverCompany=internalMutation({
  args:work,
  handler:async(ctx,{passId,generation})=>{
    const p=await ctx.db.get(passId);
    if(!p?.companyListId||p.state!=="running"||generation!==p.generation)return;
    if(p.officers){
      if (p.officers.ocean) interruptOcean(p,oceanUnavailable);
      else note(p.stats,"officerTimeout");
      await advanceOfficer(ctx,p);
      return;
    }
    if(!p.ids[p.cursor])return;
    p.deferred.push(p.ids[p.cursor++]);p.errors++;
    note(p.stats,"workerTimeout");
    await schedule(ctx,p);
  }
});

export const fieldReview=query({
  args:{...org,companyListId:v.id("outreachLists"),contactId:v.id("outreachContacts")},
  handler:async(ctx,{organizationId,companyListId,contactId})=>{
    await requireMember(ctx,organizationId);
    const c=await ctx.db.get(contactId);
    const p=await latest(ctx,organizationId,false,companyListId);
    if(!c||!p||!inCompanyList(c,p))return null;
    const r=await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list",q=>
      q.eq("contactId",contactId).eq("listId",companyListId)).first();
    if(!r||r.organizationId!==organizationId||r.passId!==p._id||r.cycle!==(p.cycle??p._creationTime))return null;
    return {result:r.result,stats:r.stats,at:r.at};
  }
});

// Read every current parcel through its owner index. Each page is independently
// authorized and small enough to stay below Convex transaction limits.
export const portfolioPage=internalQuery({
  args:{...work,cursor:v.union(v.null(),v.string())},
  handler:async(ctx,{passId,generation,cursor})=>{
    const p=await ctx.db.get(passId);
    if(!p?.companyListId||p.state!=="running"||p.generation!==generation)return null;
    const c=await ctx.db.get(p.ids[p.cursor]);
    const list=await ctx.db.get(p.companyListId);
    if(!list||!c||!inCompanyList(c,p)||!await listActive(ctx,p))return null;
    const county=list.definition.county;
    const peers=new Set<string>();
    if(!cursor&&c.person){
      if(c.person.via)peers.add(c.person.via);
      if(c.home){
        const linked=await ctx.db.query("outreachContacts").withIndex("by_organization_and_home",q=>
          q.eq("organizationId",p.organizationId).eq("home",c.home)).take(50);
        for(const peer of linked)if(peer._id!==c._id&&peer.company&&peer.person&&eligible(peer,p)&&
          plainName(peer.person.name)===plainName(c.person.name))peers.add(peer.company);
      }
    }
    const batch=await ctx.db.query("parcels").withIndex("by_county_and_owner_key",q=>
      q.eq("county",county).eq("ownerKey",c.key)).paginate({cursor,numItems:60});
    const streets=batch.page.filter(x=>!x.retiredAt&&x.siteAddress).map(x=>x.siteAddress);
    if(!cursor&&c.property?.address)streets.push(c.property.address);
    const domains=(c.emails??[]).filter(x=>x.verified!==false&&x.nameMatch!==false&&x.grade!=="F")
      .map(x=>validEmail(x.email)?.split("@")[1]).filter((s):s is string=>!!s&&businessDomain(s));
    return {next:batch.isDone?null:batch.continueCursor,streets,parcels:batch.page.length,
      info:{city:cityOf(county),county,alias:c.brand,peers:[...peers],domains}};
  }
});

// One pagination stream per address. The source must name the owner company,
// or identify its officer as the owner applicant. Never import a builder.
export const permitPage=internalQuery({
  args:{...work,key:v.string(),cursor:v.union(v.null(),v.string())},
  handler:async(ctx,{passId,generation,key,cursor})=>{
    const p=await ctx.db.get(passId);
    if(!p?.companyListId||p.state!=="running"||p.generation!==generation)return null;
    const c=await ctx.db.get(p.ids[p.cursor]),list=await ctx.db.get(p.companyListId);
    if(!list||!c?.company||!inCompanyList(c,p)||!await listActive(ctx,p))return null;
    const batch=await ctx.db.query("permits").withIndex("by_county_and_address_key",q=>
      q.eq("county",list.definition.county).eq("addressKey",key)).paginate({cursor,numItems:100});
    const wanted=companyKey(c.company);
    const entries=batch.page.flatMap(x=>x.contacts??[]).filter(a=>{
      if(/contractor|designer|architect|engineer|plumber|electrician/i.test(a.role))return false;
      return !!wanted&&companyKey(a.company)===wanted ||
        !!(c.person&&a.person&&/\bowner\b/i.test(a.role)&&plainName(a.person)===plainName(c.person.name));
    });
    return {next:batch.isDone?null:batch.continueCursor,count:batch.page.length,entries:entries.map(a=>({email:a.email,number:a.phone}))};
  }
});
// An officer can represent several companies. Share identical searches in a
// single action, never a result or an identity decision. The company cursor,
// previous inbox decisions and retry time survive this phase unchanged.
async function groupOfficers(ctx: MutationCtx, p: Pass, ids: Pass["ids"], resumeAt?: number, ocean?: "only" | "first") {
  const known = await knownOf(ctx, p.organizationId);
  const groups = new Map<string, Pass["ids"]>();
  for (const id of ids) {
    const c = await ctx.db.get(id);
    if (!c?.person?.name || !inCompanyList(c, p) || knownFor(c, known)) continue;
    const open = gaps(c, p);
    if (!open.email && (!open.phone || (await savedFreeCandidate(ctx, c))?.phone)) continue;
    const key = norm(c.person.name.trim().replace(/^([^,]+),\s*(.+)$/, "$2 $1"));
    const rows = groups.get(key) ?? [];
    rows.push(id);
    groups.set(key, rows);
  }
  const batches: Pass["ids"][] = [];
  for (const rows of groups.values()) for (let i = 0; i < rows.length; i += 3) batches.push(rows.slice(i, i + 3));
  if (batches.length) {
    p.officers = {
      ocean,
      groups: batches,
      index: 0,
      started: Date.now(),
      resumeAt,
      reason: p.waitReason,
      verifyPaused: p.blocked.includes(VERIFY),
    };
    const stats = (p.stats ??= {});
    const total = batches.reduce((n, b) => n + b.length, 0);
    if (ocean !== "only") {
      stats.officerNames = groups.size;
      stats.officerTotal = total;
    }
    if (ocean) {
      stats.oceanV2 = 1;
      stats.oceanNames = groups.size;
      stats.oceanTotal = total;
    }
  }
  return { names: groups.size, rows: p.stats?.officerTotal ?? 0, started:p.officers?.started };
}

async function queueOfficer(ctx: MutationCtx, p: Pass) {
  p.state = "running";
  p.updated = Date.now();
  p.generation++;
  p.wake = undefined;
  p.waitReason = undefined;
  await ctx.db.replace(p._id, p);
  const job = { passId: p._id, generation: p.generation };
  await ctx.scheduler.runAfter(0, internal.skipTrace.searchOfficers, job);
  await ctx.scheduler.runAfter(300000, internal.freePass.recoverCompany, job);
}

async function advanceOfficer(ctx: MutationCtx, p: Pass) {
  const stage = p.officers!;
  if (++stage.index < stage.groups.length) return queueOfficer(ctx, p);
  p.officers = undefined;
  p.updated = Date.now();
  p.generation++;
  if (stage.resumeAt) {
    p.wake = stage.resumeAt;
    p.waitReason = stage.reason;
    p.state = "waiting";
  } else if (stage.ocean === "only") {
    p.state = "done";
    await ctx.db.replace(p._id, p);
    return;
  } else if (stage.verifyPaused && !p.blocked.includes(VERIFY)) p.blocked.push(VERIFY);
  await ctx.db.replace(p._id, p);
  await ctx.scheduler.runAfter(Math.max(0, (p.wake ?? 0) - Date.now()), internal.freePass.step, {
    passId: p._id,
    generation: p.generation,
  });
}

// An add-on checks only the gaps in this company list. A saved key must
// never turn a scheduled retry or another organization's pass into a search.
const oceanList = { ...org, companyListId: v.id("outreachLists") };
// Only a finished legacy search without a reveal may opt into the new
// matcher once. No retry code or scheduler consults this predicate.
function legacyOceanRetry(p: Pass) {
  const s = p.stats;
  return !!(
    s?.oceanTotal &&
    s.oceanRows === s.oceanTotal &&
    s.oceanSearches &&
    !s.oceanV2 &&
    !s.oceanEnriched &&
    !s.oceanVerified &&
    !s.oceanPending &&
    !s.oceanHeld &&
    !p.oceanRemaining?.length &&
    !p.oceanIssue
  );
}

// Preserve the lifetime reservation and the old search count, but don't
// attribute the previous run's unknown outcomes to a new match rule.
function separateLegacyStats(stats: Record<string, number>) {
  const prior = stats.oceanSearches;
  for (const k of Object.keys(stats)) {
    if (k.startsWith("ocean") && k !== "oceanReserved") delete stats[k];
  }
  if (prior) stats.oceanPriorSearches = prior;
}

function oceanAvailable(p: Pass) {
  return (
    (p.state === "done" || (p.state === "waiting" && !!p.wake && p.wake > Date.now())) &&
    !!p.savedChecks &&
    !p.savedChecks.queue.some((x) => !x.recheck) &&
    !p.officers &&
    !p.screened &&
    !p.submitted &&
    !p.automatic &&
    !p.blocked.includes("finish") &&
    (!p.stats?.oceanTotal || !!p.oceanRemaining?.length || legacyOceanRetry(p)) &&
    (p.stats?.oceanReserved ?? 0) < oceanCeiling
  );
}

export const canCheckLeadOcean = internalQuery({
  args: oceanList,
  handler: async (ctx, scope) => {
    const { organization } = await requireMember(ctx, scope.organizationId, "admin");
    return toolsUnlocked(organization) && oceanScope(scope.companyListId) && (await listActive(ctx, scope));
  },
});

export const checkLeadOcean = action({
  args: oceanList,
  handler: async (ctx, scope): Promise<OceanStatus> => {
    if (!(await ctx.runQuery(internal.freePass.canCheckLeadOcean, scope)))
      fail("FORBIDDEN", "LeadOcean is not enabled for this list.");
    const key = oceanKey(scope.companyListId);
    if (!key) return { ok: false, message: "Set LEADOCEAN_FREE_API_KEY and enable free discovery in Convex." };
    const { ok, message, remaining } = await oceanAccount(key, oceanSlot(ctx));
    return { ok, message, remaining };
  },
});

export const runLeadOcean = mutation({
  args: { ...oceanList, ...work, improvedRetry: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { organizationId, companyListId } = args;
    const { user, organization } = await requireMember(ctx, organizationId, "admin");
    if (!toolsUnlocked(organization) || !oceanKey(companyListId) || !(await listActive(ctx, args)))
      fail("FORBIDDEN", "LeadOcean is not enabled for this list.");
    const p = await latest(ctx, organizationId, false, companyListId);
    if (!p || p._id !== args.passId || p.generation !== args.generation || !oceanAvailable(p) ||
        legacyOceanRetry(p) !== !!args.improvedRetry)
      fail("INVALID", "Refresh the free pass before checking decision makers.");
    await requireBatchClosed(ctx, p);
    const members = await ctx.db
      .query("outreachMembers")
      .withIndex("by_list", (q) => q.eq("listId", companyListId))
      .take(p.total + 1);
    const ids = new Set(members.map((m) => m.contactId));
    if (
      ids.size !== p.total ||
      ids.size !== members.length ||
      members.some((m) => m.organizationId !== organizationId) ||
      [
        ...p.ids,
        ...p.deferred,
        ...(p.savedChecks?.queue.flatMap((x) => x.contacts) ?? []),
        ...(p.oceanRemaining?.flat() ?? []),
      ].some((id) => !ids.has(id))
    )
      fail("INVALID", "LeadOcean requires the same full company list. Refresh the list first.");
    p.requestedBy = user._id;
    if (args.improvedRetry && p.stats) separateLegacyStats(p.stats);
    if (p.oceanRemaining?.length) {
      (p.stats ??= {}).oceanV2 = 1;
      p.officers = {
        groups: p.oceanRemaining,
        index: 0,
        started: Date.now(),
        resumeAt: p.wake,
        reason: p.waitReason,
        ocean: "only",
      };
      p.oceanRemaining = undefined;
      p.oceanIssue = undefined;
    } else {
      await groupOfficers(ctx, p, [...ids], p.wake, "only");
    }
    if (!p.officers) fail("INVALID", "No eligible decision makers have open fields.");
    await queueOfficer(ctx, p);
  },
});

// Both entry points share one lifetime Free allowance. Seed it once from
// reservations predating the direct waterfall, including failed requests.
export async function reserveOceanCredits(ctx: MutationCtx, organizationId: Pass["organizationId"], listId: Id<"outreachLists">, records: number) {
  if (!Number.isSafeInteger(records) || records < 0 || records > oceanLimit) return false;
  const usage = await ctx.db.query("outreachOceanUsage").unique();
  const reserved = usage?.reserved ?? (await ctx.db.query("outreachFreePasses")
    .withIndex("by_org", q => q.eq("organizationId", organizationId))
    .filter(q => q.eq(q.field("companyListId"), listId)).collect())
    .reduce((total, pass) => total + (pass.stats?.oceanReserved ?? 0), 0);
  if (!Number.isSafeInteger(reserved) || reserved < 0 || reserved >= oceanCeiling || reserved + records > oceanCeiling) return false;
  if (records) {
    if (usage) await ctx.db.patch(usage._id, { reserved: reserved + records });
    else await ctx.db.insert("outreachOceanUsage", { reserved: reserved + records });
  }
  return true;
}

// Reserve the worst case *before* sending any name or ID. The provider's
// live lifetime balance is checked separately before every metered request.
export const reserveOcean = internalMutation({
  args: { ...work, officer: v.id("outreachContacts"), records: v.number(), identity: v.string() },
  handler: async (ctx, { passId, generation, officer, records, identity }) => {
    const p = await ctx.db.get(passId);
    if (
      !p?.officers?.ocean ||
      p.state !== "running" ||
      p.generation !== generation ||
      p.automatic ||
      !p.officers.groups[p.officers.index]?.includes(officer) ||
      !oceanKey(p.companyListId) ||
      !Number.isSafeInteger(records) ||
      records < 0 ||
      records > oceanLimit ||
      !(await allowedToRun(ctx, p)) ||
      !(await listActive(ctx, p))
    )
      return false;
    const c = await ctx.db.get(officer);
    if (
      !c?.person ||
      !inCompanyList(c, p) ||
      snapshot(c) !== identity ||
      knownFor(c, await knownOf(ctx, p.organizationId))
    )
      return false;
    const open = gaps(c, p),
      cached = await savedFreeCandidate(ctx, c);
    if ((!open.email || cached?.pending) && (!open.phone || cached?.phone)) return false;
    const stats = (p.stats ??= {});
    // Sizing sends a name but costs zero. Apply the same membership,
    // generation and open-field checks without incrementing any budget.
    const reserved = (stats.oceanReserved ?? 0) + records;
    if (!p.companyListId || reserved > oceanCeiling || !(await reserveOceanCredits(ctx, p.organizationId, p.companyListId, records))) return false;
    if (records === 0) return true;
    stats.oceanReserved = reserved;
    await ctx.db.patch(passId, { stats });
    return true;
  },
});

// Keep an interrupted batch for explicit continuation. Never schedule
// LeadOcean on a timer or lose the previous company retry.
function interruptOcean(p: Pass, reason: string) {
  const stage = p.officers!;
  p.oceanIssue = reason;
  p.oceanRemaining = stage.groups.slice(stage.index);
  note(p.stats, "oceanError");
  if (stage.ocean === "only") stage.index = stage.groups.length;
  else stage.ocean = undefined;
}

// Insert the new phase into an already waiting list once. Do not rerun
// completed company lookups, resume other queues or reset daily limits.
export const prioritizeOfficers = internalMutation({
  args: {
    ...org,
    ...work,
    companyListId: v.id("outreachLists"),
    cycle: v.number(),
    expectedTotal: v.number(),
    expectedRows: v.number(),
    expectedNames: v.number(),
  },
  handler: async (ctx, args) => {
    const { organizationId, companyListId } = args;
    const p = await latest(ctx, organizationId, false, companyListId);
    if (
      !p ||
      p._id !== args.passId ||
      p.generation !== args.generation ||
      p.cycle !== args.cycle ||
      p.state !== "waiting" ||
      !p.wake ||
      p.wake <= Date.now() ||
      !p.savedChecks ||
      p.savedChecks.queue.some((x) => !x.recheck) ||
      p.total !== args.expectedTotal ||
      p.officers ||
      p.stats?.officerTotal ||
      p.submitted ||
      p.screened ||
      enabledVerifiers(process.env).includes("ZeroBounce") ||
      !(await listActive(ctx, p)) ||
      !(await allowedToRun(ctx, p))
    )
      fail("INVALID", "Waiting company pass changed");
    await requireBatchClosed(ctx, p);
    for (const automatic of [false, true]) {
      const other = await latest(ctx, organizationId, automatic);
      if (other && other.state !== "stopped") fail("INVALID", "Other passes must remain paused");
    }
    const rows = await ctx.db
      .query("outreachMembers")
      .withIndex("by_list", (q) => q.eq("listId", companyListId))
      .collect();
    const ids = new Set(rows.map((r) => r.contactId));
    if (
      ids.size !== args.expectedTotal ||
      ids.size !== rows.length ||
      rows.some((x) => x.organizationId !== organizationId) ||
      [...p.ids, ...p.deferred, ...p.savedChecks.queue.flatMap((x) => x.contacts)].some((id) => !ids.has(id))
    )
      fail("INVALID", "Company list changed");
    const result = await groupOfficers(ctx, p, [...ids], p.wake);
    if (!result.started || result.names !== args.expectedNames || result.rows !== args.expectedRows)
      fail("INVALID", "Decision makers changed");
    await queueOfficer(ctx, p);
    return { ...result, generation: p.generation };
  },
});

export const snapshot = (c: Contact) =>
  JSON.stringify([freeIdentity(c), c.person?.name, c.person?.address, c.person?.title, c.person?.via]);
export const officerGroup = internalQuery({
  args: work,
  handler: async (ctx, { passId, generation }) => {
    const p = await ctx.db.get(passId);
    if (
      !p?.officers ||
      p.state !== "running" ||
      p.generation !== generation ||
      !(await allowedToRun(ctx, p)) ||
      !(await listActive(ctx, p))
    )
      return null;
    return {
      ids: p.officers.groups[p.officers.index],
      companyListId: p.companyListId,
      ocean: p.officers.ocean,
      verifyPaused: p.officers.verifyPaused,
      searchPaused: p.officers.searchPaused,
    };
  },
});

export async function evidenceFor(ctx: QueryCtx, c: Contact, listId: Id<"outreachLists">) {
  const row = await ctx.db.query("outreachOceanEvidence").withIndex("by_list_contact",
    (q) => q.eq("listId", listId).eq("contactId", c._id)).unique();
  return row && row.organizationId === c.organizationId && row._creationTime + evidenceLifetime > Date.now() ? row : null;
}

export const expireOceanEvidence = internalMutation({
  args: { id: v.id("outreachOceanEvidence") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row) return;
    const remaining = row._creationTime + evidenceLifetime - Date.now();
    if (remaining > 0) await ctx.scheduler.runAfter(Math.ceil(remaining), internal.freePass.expireOceanEvidence, { id });
    else await ctx.db.delete(id);
  },
});

// Persist before attempting a reveal. Recheck permission, membership, filing
// and generation in this transaction, including after a slow provider response.
export const saveOceanEvidence = internalMutation({
  args: { ...work, officer: v.id("outreachContacts"), identity: v.string(), box: v.string() },
  handler: async (ctx, { passId, generation, officer, identity, box }) => {
    const p = await ctx.db.get(passId);
    if (!p?.companyListId || !p.officers?.ocean || p.automatic || p.state !== "running" ||
        p.generation !== generation || !p.officers.groups[p.officers.index]?.includes(officer) ||
        !oceanKey(p.companyListId) || !box.startsWith("v1.") || box.length > 131072 ||
        !(await allowedToRun(ctx, p)) || !(await listActive(ctx, p))) return false;
    const c = await ctx.db.get(officer);
    if (!c?.person || !inCompanyList(c, p) || snapshot(c) !== identity ||
        knownFor(c, await knownOf(ctx, p.organizationId))) return false;
    return persistOceanEvidence(ctx, c, p.companyListId, box);
  },
});

export async function persistOceanEvidence(ctx: MutationCtx, c: Contact, listId: Id<"outreachLists">, box: string) {
  if (!box.startsWith("v1.") || box.length > 131072) return false;
  const prior = await ctx.db.query("outreachOceanEvidence").withIndex("by_list_contact",
    (q) => q.eq("listId", listId).eq("contactId", c._id)).unique();
  if (prior && prior.organizationId !== c.organizationId) return false;
  if (prior && prior._creationTime + evidenceLifetime > Date.now()) {
    // Replacing a saved decision must never slide the retention window.
    await ctx.db.patch(prior._id, { box });
    return true;
  }
  if (prior) await ctx.db.delete(prior._id);
  const id = await ctx.db.insert("outreachOceanEvidence", {
    organizationId: c.organizationId, listId, contactId: c._id, box,
  });
  await ctx.scheduler.runAfter(evidenceLifetime, internal.freePass.expireOceanEvidence, { id });
  return true;
}

export async function officerContext(ctx: QueryCtx, c: Contact, county: string, needed: boolean, withAliases: boolean) {
  const input = { company: c.company, name: c.name, person: c.person, mailing: c.mailing };
  const records = needed
    ? await officerRecords(ctx, c, county, withAliases)
    : { phones: [], emails: [], stats: {}, peers: [], aliases: [], officerPlaces: [] };
  const portfolio = {
    city: cityOf(county), county, alias: c.brand, aliases: records.aliases, officerPlaces: records.officerPlaces,
    peers: records.peers, streets: [], domains: [],
  };
  return { input, portfolio, records, identity: snapshot(c) };
}

// The active lookup queue can save evidence even on a list that never had a
// standalone pass. Only return historical counts and the availability of a recheck.
export const savedReport = query({
  args: oceanList,
  handler: async (ctx, args): Promise<{stats: Record<string,number>; evidence: boolean} | null> => {
    await requireMember(ctx, args.organizationId, "admin");
    if (!await listActive(ctx, args)) return null;
    const prior = await latest(ctx, args.organizationId, false, args.companyListId);
    const evidence = oceanScope(args.companyListId) && !!await ctx.db.query("outreachOceanEvidence")
      .withIndex("by_list_contact", q => q.eq("listId", args.companyListId))
      .filter(q => q.and(q.eq(q.field("organizationId"), args.organizationId),
        q.gt(q.field("_creationTime"), Date.now() - evidenceLifetime))).first();
    return prior?.stats || evidence ? { stats: prior?.stats ?? {}, evidence } : null;
  },
});

// List-wide rechecks are paged and read-only. Return IDs only to the action,
// which then reads and revalidates one investor per transaction.
export const reviewPage = internalQuery({
  args: oceanReviewArgs,
  handler: async (ctx, args) => {
    const { organization } = await requireMember(ctx, args.organizationId, "admin");
    if (!toolsUnlocked(organization) || !oceanScope(args.companyListId) || !(await listActive(ctx, args)))
      fail("FORBIDDEN", "This list is unavailable for review.");
    if (args.contactId) return { ids: [args.contactId], next: null };
    const rows = await ctx.db.query("outreachOceanEvidence").withIndex("by_list_contact", (q) => {
      const list = q.eq("listId", args.companyListId);
      return args.after ? list.gt("contactId", args.after) : list;
    }).take(9);
    return {
      ids: rows.slice(0, 8).filter((row) => row.organizationId === args.organizationId &&
        row._creationTime + evidenceLifetime > Date.now()).map((row) => row.contactId),
      next: rows.length > 8 ? rows[7].contactId : null,
    };
  },
});

export const reviewInput = internalQuery({
  args: { ...oceanList, contactId: v.id("outreachContacts") },
  handler: async (ctx, args) => {
    const { organization } = await requireMember(ctx, args.organizationId, "admin");
    const { companyListId, contactId, organizationId } = args;
    const c = await ctx.db.get(contactId);
    if (!toolsUnlocked(organization) || !oceanScope(companyListId) || !(await listActive(ctx, args)) ||
        !c?.person || !inCompanyList(c, args) || knownFor(c, await knownOf(ctx, organizationId))) return null;
    const row = await evidenceFor(ctx, c, companyListId);
    const list = await ctx.db.get(companyListId);
    if (!row || !list) return null;
    const { input, portfolio, identity } = await officerContext(ctx, c, list.definition.county, true, true);
    return { input, portfolio: { ...portfolio, alias: undefined }, identity, box: row.box, at: row._creationTime };
  },
});

export const officerInput = internalQuery({
  args: { ...work, officer: v.id("outreachContacts") },
  handler: async (ctx, { passId, generation, officer }) => {
    const p = await ctx.db.get(passId);
    if (
      !p?.companyListId ||
      p.state !== "running" ||
      p.generation !== generation ||
      !p.officers?.groups[p.officers.index].includes(officer) ||
      !(await allowedToRun(ctx, p)) ||
      !(await listActive(ctx, p))
    )
      return null;
    const c = await ctx.db.get(officer),
      list = await ctx.db.get(p.companyListId);
    if (!list || !c?.person || !inCompanyList(c, p) || knownFor(c, await knownOf(ctx, p.organizationId))) return null;
    const open = gaps(c, p),
      cached = await savedFreeCandidate(ctx, c);
    const needPhone = open.phone && !cached?.phone;
    const needEmail = open.email && !cached?.pending;
    const context = await officerContext(ctx, c, list.definition.county, needPhone || needEmail, !!p.officers.ocean);
    const evidence = p.officers.ocean ? await evidenceFor(ctx, c, p.companyListId) : null;
    return { ...context, needPhone, needEmail, evidence: evidence?.box };
  },
});

export const saveOfficers = internalMutation({
  args: {
    ...work,
    oceanIssue: v.optional(v.string()),
    verifyPaused: v.boolean(),
    searchPaused: v.boolean(),
    results: v.array(
      v.object({
        officer: v.id("outreachContacts"),
        calls: v.optional(tregCalls),
        identity: v.string(),
        stats: v.record(v.string(), v.number()),
        phone: v.optional(outreachPhone),
        email: v.optional(outreachEmail),
        pending: v.optional(outreachEmail),
        verifier: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { passId, generation, results, verifyPaused, searchPaused, oceanIssue }) => {
    const p = await ctx.db.get(passId);
    if (!p?.officers || !p.companyListId || p.state !== "running" || p.generation !== generation) return;
    if (!(await allowedToRun(ctx, p)) || !(await listActive(ctx, p))) {
      await ctx.db.patch(passId, { state: "stopped", updated: Date.now(), generation: generation + 1 });
      return;
    }
    const listId = p.companyListId,
      group = new Set(p.officers.groups[p.officers.index]);
    const known = await knownOf(ctx, p.organizationId);
    p.officers.verifyPaused = verifyPaused;
    p.officers.searchPaused = searchPaused;
    const totals = (p.stats ??= {});
    const onlyOcean = p.officers.ocean === "only";
    for (const r of results) {
      if (!group.delete(r.officer)) continue;
      const activity = await countTreg(ctx, p.organizationId, r.calls);
      const c = await ctx.db.get(r.officer);
      if (!c?.person || snapshot(c) !== r.identity || !inCompanyList(c, p) || knownFor(c, known)) {
        note(totals, onlyOcean ? "oceanSkipped" : "officerSkipped");
        continue;
      }
      const stats = r.stats;
      if (!onlyOcean) note(stats, "officerRows");
      if (p.officers.ocean && !oceanIssue) note(stats, "oceanRows");
      const prior = await savedFreeCandidate(ctx, c);
      const saved = await savedBusinessFields(ctx, c);
      const open = gaps(c, p, saved);
      const candidate = r.email ?? r.pending;
      const address = candidate && validEmail(candidate.email);
      let pending = prior?.pending,
        phone = prior?.phone;
      if (
        open.email &&
        !pending &&
        candidate &&
        address &&
        !known.has("e:"+address) && !isSampleAddress(address) &&
        candidate.nameMatch !== false &&
        candidate.grade !== "F" &&
        !c.emails?.some((e) => e.email.trim().toLowerCase() === address) &&
        !(await suppressed(ctx, p.organizationId, address))
      ) {
        if (r.email?.verified && r.verifier) {
          const at = new Date().toISOString(),
            cells = cellsOf(c);
          cells.email = {
            status: "found",
            at,
            source: r.email.source,
            ...(activity.length ? { tregActivity: activity } : {}),
            chargedCents: 0,
            tries: [
              { source: r.email.source, outcome: "hit" },
              { source: r.verifier + "-verify", outcome: "hit", note: "Deliverable" },
            ],
          };
          await ctx.db.patch(c._id, {
            emails: [{ ...r.email, email: address }, ...(c.emails ?? [])],
            enrichment: cells,
            updatedAt: at,
            unlock: undefined,
          });
          p.emails++;
          if (!onlyOcean) note(stats, "officerVerified");
          if (r.email.source === "LeadOcean") note(stats, "oceanVerified");
          open.email = false;
        } else if (r.pending && !r.pending.verified) {
          pending = { ...r.pending, email: address };
          if (!onlyOcean) note(stats, "officerPending");
          if (r.pending.source === "LeadOcean") note(stats, "oceanPending");
        }
      }
      const n = r.phone && validPhone(r.phone.number);
      if (
        open.phone &&
        !phone &&
        r.phone &&
        n &&
        !known.has("p:"+n) && !r.phone.dnc &&
        !r.phone.litigator &&
        r.phone.grade !== "F" &&
        !c.phones?.some((x) => validPhone(x.number) === n) &&
        !(await onDoNotCall(ctx, n, await listsState(ctx)))
      ) {
        phone = { ...r.phone, number: n };
        if (!onlyOcean) note(stats, "officerHeld");
        if (r.phone.source === "LeadOcean") note(stats, "oceanHeld");
      }
      if (stats.officerHeld || stats.officerPending || stats.oceanHeld || stats.oceanPending) {
        if (prior) await ctx.db.patch(prior._id, { phone, pending });
        else {
          const stale = await ctx.db
            .query("outreachFreeCandidates")
            .withIndex("by_contact", (q) => q.eq("contactId", c._id))
            .first();
          if (stale) await ctx.db.delete(stale._id);
          const id = await ctx.db.insert("outreachFreeCandidates", {
            organizationId: p.organizationId,
            contactId: c._id,
            identity: freeIdentity(c),
            phone,
            pending,
          });
          await ctx.scheduler.runAfter(20 * 86400000, internal.freePass.expire, { id });
        }
      }
      // Update completed rows in place for an add-on. Pending results may
      // join an existing free retry but must never create a new run.
      const changed = onlyOcean
        ? stats.oceanHeld || stats.oceanVerified || stats.oceanPending
        : p.officers.resumeAt && (stats.officerVerified || stats.officerHeld || stats.officerPending || stats.officerLimited);
      if (changed && !p.ids.includes(c._id, p.cursor)) {
        p.screen = p.screen.filter((id) => id !== c._id);
        p.emailOnly = p.emailOnly.filter((id) => id !== c._id);
        if (p.missing.includes(c._id)) {
          p.missing = p.missing.filter((id) => id !== c._id);
          p.missingCompanies = Math.max(0, p.missingCompanies - 1);
          if (gaps(c, p).email) p.neither = Math.max(0, p.neither - 1);
        }
        if (gaps(c, p).email) p.noEmail = Math.max(0, p.noEmail - 1);
        if (!onlyOcean || (stats.oceanPending && p.officers.resumeAt)) p.ids.push(c._id);
        else tally(p, { ...c, emails: stats.oceanVerified && r.email ? [r.email] : c.emails }, !!phone);
      }
      const previous = await ctx.db
        .query("outreachFreeReviews")
        .withIndex("by_contact_list", (q) => q.eq("contactId", c._id).eq("listId", listId))
        .first();
      const combined: Record<string, number> =
        previous?.passId === passId && previous.cycle === p.cycle ? { ...previous.stats } : {};
      if (p.officers.ocean) {
        if (totals.oceanPriorSearches && !combined.oceanV2) separateLegacyStats(combined);
        combined.oceanV2 = 1;
        // Ordinals are local to a single review. A continued attempt can
        // have a different ordering and must not inherit stale reasons.
        if (stats.oceanCounts || stats.oceanReuse || stats.oceanCached)
          for (const key of Object.keys(combined)) if (key.startsWith("oceanProfile")) delete combined[key];
      }
      for (const [key, count] of Object.entries(stats)) {
        note(combined, key, count);
        if (!key.startsWith("oceanProfile")) note(totals, key, count);
      }
      const result = pending
        ? "Awaiting free email verification"
        : !open.email && (!open.phone || phone)
          ? "Fields covered"
          : stats.officerError
            ? "Decision maker search interrupted"
            : p.ids.includes(c._id, p.cursor)
              ? "Company fallback pending"
              : "No additional confirmed match";
      const event = {
        passId,
        organizationId: p.organizationId,
        contactId: c._id,
        listId,
        cycle: p.cycle ?? p._creationTime,
        stats: combined,
        at: Date.now(),
        result,
      };
      if (previous) await ctx.db.replace(previous._id, event);
      else await ctx.db.insert("outreachFreeReviews", event);
    }
    if (p.officers.ocean && oceanIssue) interruptOcean(p, oceanIssue);
    else note(totals, onlyOcean ? "oceanSkipped" : "officerSkipped", group.size);
    await advanceOfficer(ctx, p);
  },
});
