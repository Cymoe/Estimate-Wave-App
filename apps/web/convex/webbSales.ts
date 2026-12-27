// Webb Leads' own sales desk. Prospects and their existing call history remain
// the source of truth. Opening Today never changes a contact or places a call.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { listsState } from "./calls";
import { fail } from "./lib/access";
import { callingHours, centralMidnight, MAX_TRIES } from "./lib/calls";
import { centralDay } from "./lib/emailOutreach";
import { normalizePhone } from "./lib/intake";
import { prospectGuide } from "./lib/prospectGuide";
import { requireWebbSales } from "./lib/webbLeads";
import { callRestriction, callsOf, linkedBusiness, missesIn, recordProspectCall, shown } from "./prospects";
import { webbSalesStage } from "./schema";

type Office = Doc<"prospects">;
type Deal = Doc<"webbSalesDeals">;
type Lists = Awaited<ReturnType<typeof listsState>>;
const TARGET = 5;
const HVAC = "commercial hvac";
// Bound the work even if a whole list becomes ineligible between imports.
const SCREEN_LIMIT = 100;
const iso = (ms: number) => new Date(ms).toISOString();

// The two midnights can be 23 or 25 hours apart. In Chicago, 06 UTC
// precedes a daylight saving change and 18 UTC follows it.
function businessDay(now: number) {
  const date = centralDay(now);
  const start = centralMidnight(Date.parse(date + "T06:00:00Z"));
  const end = centralMidnight(Date.parse(date + "T18:00:00Z")) + 86_400_000;
  return { date, start, end };
}

async function checkOffice(ctx: QueryCtx, p: Office, lists: Lists, now: number) {
  const contact = await linkedBusiness(ctx, p);
  let reason = await callRestriction(ctx, p.phone, p, lists, contact);
  if (!reason && (p.status === "not_interested" || contact?.status === "not_interested" || contact?.email?.state === "opted_out"))
    reason = "This company declined or opted out.";
  if (!reason && !contact?.phones?.some(line => normalizePhone(line.number) === p.phone))
    reason = "This number is no longer on the company record.";
  if (!reason) {
    let listed = false;
    for (const id of contact?.listIds ?? []) {
      const list = await ctx.db.get(id);
      if (list?.organizationId === p.organizationId && list.prospectTrade === p.trade && !list.archivedAt && !list.removing) {
        listed = true;
        break;
      }
    }
    if (!listed) reason = "This office is no longer on its Outreach list.";
  }
  if (!reason && p.lastCalledAt && missesIn(await callsOf(ctx, p._id, MAX_TRIES), now) >= MAX_TRIES)
    reason = "This number has reached the unanswered call limit.";
  return { contact, reason };
}

function dealView(d: Deal) {
  return {
    stage: d.stage, nextAction: d.nextAction, nextAt: d.nextAt, note: d.note, updatedAt: d.updatedAt,
    pilotAmount: d.pilotCents / 100, pilotPaidAt: d.pilotPaidAt, monthlyAmount: d.monthlyCents / 100,
  };
}

// A newly imported morning brief wins over the undated backlog. Tomorrow
// an uncalled office returns to the normal order instead of piling up.
function priority(p: Office, date: string) {
  const mark = prospectGuide(p.notes)?.priority;
  if (mark && (mark.includes(date) || centralDay(Date.parse(p.createdAt)) === date)) return parseInt(mark, 10);
  return 100;
}

/** The signed-in caller's five offices and the company's shared sales pipeline. */
export const workspace = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { user } = await requireWebbSales(ctx, organizationId);
    const now = Date.now();
    const { date, start, end } = businessDay(now);
    const hours = callingHours(now);
    const [lists, deals, interested, callbacks, calls] = await Promise.all([
      listsState(ctx),
      ctx.db.query("webbSalesDeals").withIndex("by_organization", q => q.eq("organizationId", organizationId)).collect(),
      ctx.db.query("prospects").withIndex("by_status_and_place", q => q.eq("organizationId", organizationId)
        .eq("status", "interested")).filter(q => q.eq(q.field("webbDealId"), undefined)).collect(),
      ctx.db.query("prospects").withIndex("by_status_and_place", q => q.eq("organizationId", organizationId)
        .eq("status", "callback").lt("place", end)).take(SCREEN_LIMIT),
      ctx.db.query("prospectCalls").withIndex("by_organization_and_at", q => q.eq("organizationId", organizationId)
        .gte("at", iso(start)).lte("at", iso(now))).collect(),
    ]);
    const called = new Set(calls.map(c => c.prospectId));
    const mine = new Set(calls.filter(c => c.callerId === user._id).map(c => c.prospectId));
    const byOffice = new Map(deals.map(d => [d.prospectId, d]));
    const scheduled = (p: Office) => {
      const d = byOffice.get(p._id);
      return d?.nextAt ? Date.parse(d.nextAt) : p.status === "callback" ? p.place : undefined;
    };
    const read = async (p: Office) => {
      const { contact, reason } = await checkOffice(ctx, p, lists, now);
      const office = await shown(ctx, p, contact);
      const contactTitle = office.contactName === contact?.person?.name ? contact?.person?.title : undefined;
      const d = byOffice.get(p._id);
      const at = scheduled(p);
      const blocked = reason ?? (d?.stage === "closed" ? "This opportunity is closed."
        : !hours.open ? hours.reason : at && at > now ? "This follow-up is scheduled for later." : undefined);
      return {
        reason,
        row: {
          prospect: { ...office, id: p._id, contactTitle },
          deal: d && dealView(d), blocked, done: mine.has(p._id),
        },
      };
    };

    // Only fetch each office once when it's also in the pipeline.
    const cache = new Map<Id<"prospects">, ReturnType<typeof read>>();
    const forOffice = (p: Office) => {
      if (!cache.has(p._id)) cache.set(p._id, read(p));
      return cache.get(p._id)!;
    };
    const saved = await Promise.all(deals.map(d => ctx.db.get(d.prospectId)));
    const offices = saved.filter((p): p is Office => !!p && p.organizationId === organizationId && p.webbDealId === byOffice.get(p._id)?._id);
    const pipeline = await Promise.all([...offices, ...interested].map(async p => (await forOffice(p)).row));
    pipeline.sort((a, b) => (a.deal?.nextAt ?? "").localeCompare(b.deal?.nextAt ?? ""));
    const today: typeof pipeline = [];
    const taken = new Set(called);
    // Even after five dials, keep a callback promised for today in the five.
    const dueAgain = callbacks.filter(p => mine.has(p._id) && p.lastOutcome === "callback").map(p => p._id);
    const doneIds = [...new Set([...dueAgain, ...mine])].slice(0, TARGET);
    const done = await Promise.all(doneIds.map(id => ctx.db.get(id)));
    for (const p of done) {
      if (p?.organizationId === organizationId) today.push((await forOffice(p)).row);
    }
    const add = async (p: Office) => {
      if (taken.has(p._id) || byOffice.get(p._id)?.stage === "closed") return;
      taken.add(p._id);
      const { reason, row } = await forOffice(p);
      // Keep today's scheduled work visible for preparation outside calling hours.
      if (!reason) today.push(row);
    };
    const reminders = [...callbacks, ...offices].filter(p => (scheduled(p) ?? Infinity) < end);
    reminders.sort((a, b) => scheduled(a)! - scheduled(b)!);
    for (const p of reminders) {
      if (today.length === TARGET) break;
      await add(p);
    }
    if (today.length < TARGET) {
      // Look at the head of the queue and today's newest untiered imports.
      // The morning brief can arrive behind several hundred older offices.
      const hvac = () => ctx.db.query("prospects");
      const [first, latest] = await Promise.all([
        hvac().withIndex("by_trade_and_place", q => q.eq("organizationId", organizationId).eq("trade", HVAC)
          .eq("status", "to_call").lte("place", now)).take(SCREEN_LIMIT),
        hvac().withIndex("by_trade_and_place", q => q.eq("organizationId", organizationId).eq("trade", HVAC)
          .eq("status", "to_call").eq("place", -1)).order("desc").take(TARGET),
      ]);
      const eligible = [...first, ...latest].filter(p => !p.webbDealId);
      eligible.sort((a, b) => priority(a, date) - priority(b, date));
      for (const p of eligible) {
        if (today.length === TARGET) break;
        await add(p);
      }
    }
    if (today.length < TARGET) {
      const others = await ctx.db.query("prospects")
        .withIndex("by_status_and_place", q => q.eq("organizationId", organizationId).eq("status", "to_call").lte("place", now))
        .take(SCREEN_LIMIT);
      for (const p of others) {
        if (today.length === TARGET) break;
        if (!p.webbDealId && p.trade !== HVAC) await add(p);
      }
    }
    return {
      today, pipeline, callsDone: mine.size, hours,
      pilotCash: deals.reduce((sum, d) => sum + (d.pilotPaidAt ? d.pilotCents : 0), 0) / 100,
      activeMrr: deals.reduce((sum, d) => sum + (d.stage === "active" ? d.monthlyCents : 0), 0) / 100,
    };
  },
});

function cents(amount: number) {
  const value = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000 || value / 100 !== amount)
    fail("INVALID", "Use a dollar amount from 0 to 1,000,000 with at most two decimal places.");
  return value;
}

/** Record agreed terms only. No billing, calendar events, or automatic outreach. */
export const save = mutation({
  args: {
    organizationId: v.id("organizations"), id: v.id("prospects"), stage: webbSalesStage,
    nextAction: v.optional(v.string()), nextAt: v.optional(v.string()), note: v.optional(v.string()),
    pilotAmount: v.number(), monthlyAmount: v.number(), expectedUpdatedAt: v.optional(v.string()),
    logCall: v.optional(v.boolean()), clearPilotPayment: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { organizationId, id, stage } = args;
    const { user } = await requireWebbSales(ctx, organizationId);
    const p = await ctx.db.get(id);
    if (p?.organizationId !== organizationId) fail("NOT_FOUND", "Company not found in Webb Leads.");
    const prev = p.webbDealId ? await ctx.db.get(p.webbDealId) : null;
    if (p.webbDealId && (prev?.prospectId !== id || prev.organizationId !== organizationId))
      fail("NOT_FOUND", "Opportunity not found.");
    if (prev?.updatedAt !== args.expectedUpdatedAt) fail("INVALID", "This opportunity changed. Refresh and try again.");
    const now = Date.now();
    const updatedAt = iso(Math.max(now, prev ? Date.parse(prev.updatedAt) + 1 : 0));
    const closing = stage === "closed";
    const nextAction = !closing ? args.nextAction?.trim() : undefined;
    const due = args.nextAt ? Date.parse(args.nextAt) : NaN;
    if (!closing && (!nextAction || nextAction.length > 240 || !args.nextAt || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(args.nextAt) || !Number.isFinite(due)))
      fail("INVALID", "Add a next step of up to 240 characters and its date and time.");
    const note = args.note?.trim() || undefined;
    if (note && note.length > 1000) fail("INVALID", "Keep the note within 1,000 characters.");

    const pilotCents = cents(args.pilotAmount);
    const monthlyCents = cents(args.monthlyAmount);
    if (args.clearPilotPayment && (stage === "pilot_paid" || stage === "pilot_active"))
      fail("INVALID", "Change the pilot stage before clearing its payment.");
    const pilotPaidAt = args.clearPilotPayment ? undefined : prev?.pilotPaidAt ?? (stage === "pilot_paid" ? updatedAt : undefined);
    if (stage === "pilot_active" && !pilotPaidAt) fail("INVALID", "Record the pilot payment first.");
    if (pilotPaidAt && !pilotCents) fail("INVALID", "Enter the amount received for the pilot.");
    if (stage === "active" && !monthlyCents) fail("INVALID", "Enter the active monthly fee.");

    if (args.logCall || !prev || !closing) {
      const { reason } = await checkOffice(ctx, p, await listsState(ctx), now);
      if (reason) fail("INVALID", reason);
    }
    if (args.logCall) {
      if (closing) fail("INVALID", "Choose a call outcome to close this conversation.");
      const hours = callingHours(now);
      if (!hours.open) fail("INVALID", hours.reason!);
      await recordProspectCall(ctx, { organizationId, id, outcome: "interested", note });
    }
    const fields = {
      organizationId, prospectId: id, stage, nextAction,
      nextAt: !closing ? iso(due) : undefined,
      pilotCents, pilotPaidAt, monthlyCents, note, updatedBy: user._id, updatedAt,
    };
    if (prev) await ctx.db.replace(prev._id, fields);
    else {
      const webbDealId = await ctx.db.insert("webbSalesDeals", fields);
      await ctx.db.patch(id, { webbDealId, updatedAt });
    }
    return null;
  },
});
