// Webb Leads' own sales desk. Prospects and their existing call history remain
// the source of truth. Opening Today never changes a contact or places a call.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { listsState } from "./calls";
import { fail } from "./lib/access";
import { callingHours, centralMidnight } from "./lib/calls";
import { centralDay } from "./lib/emailOutreach";
import { checkOffice, HVAC, officeKey, remainingHvac, todayPlan, uncontacted } from "./lib/hvacPool";
import { dailyAccount, requireWebbSales } from "./lib/webbLeads";
import { linkedBusiness, recordProspectCall, shown } from "./prospects";
import { webbSalesStage } from "./schema";

type Office = Doc<"prospects">;
type Deal = Doc<"webbSalesDeals">;
type Day = Doc<"webbSalesDays">;
const TARGET = 5;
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

function dealView(d: Deal) {
  return {
    stage: d.stage, nextAction: d.nextAction, nextAt: d.nextAt, note: d.note, updatedAt: d.updatedAt,
    pilotAmount: d.pilotCents / 100, pilotPaidAt: d.pilotPaidAt, monthlyAmount: d.monthlyCents / 100,
  };
}

// Only the initial selection is frozen. Calls, opt-outs, notes and next steps
// stay current on every read. The same ordered IDs drive all three surfaces.
async function readWorkspace(ctx: QueryCtx, organizationId: Id<"organizations">, callerId: Id<"users">, plan: Day | null) {
  const now = Date.now();
  const { start, end } = businessDay(now);
  const hours = callingHours(now);
  const [lists, deals, interested, callbacks, calls] = await Promise.all([
    listsState(ctx),
    ctx.db.query("webbSalesDeals").withIndex("by_organization", q => q.eq("organizationId", organizationId)).collect(),
    ctx.db.query("prospects").withIndex("by_status_and_place", q => q.eq("organizationId", organizationId)
      .eq("status", "interested")).filter(q => q.eq(q.field("webbDealId"), undefined)).collect(),
    plan ? [] : ctx.db.query("prospects").withIndex("by_status_and_place", q => q.eq("organizationId", organizationId)
      .eq("status", "callback").lt("place", end)).take(SCREEN_LIMIT),
    ctx.db.query("prospectCalls").withIndex("by_organization_and_at", q => q.eq("organizationId", organizationId)
      .gte("at", iso(start)).lte("at", iso(now))).collect(),
  ]);
  const called = new Set(calls.map(c => c.prospectId));
  const myCalls = calls.filter(c => c.callerId === callerId);
  const mine = new Set(myCalls.map(c => c.prospectId));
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
      : called.has(p._id) && !mine.has(p._id) ? "Already called today by a teammate."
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
  const forReview: typeof pipeline = [];
  if (plan) {
    for (const id of plan.prospectIds) {
      const p = await ctx.db.get(id);
      // A removal shortens the list. Never silently substitute another company.
      if (p?.organizationId !== organizationId) continue;
      const { reason, row } = await forOffice(p);
      today.push(row);
      // A time restriction allows prep. A refusal, removal, completed call
      // or other restriction must also withdraw the Platform Ops draft.
      if (!reason && !called.has(id) && row.deal?.stage !== "closed") forReview.push(row);
    }
  } else {
    const names = new Set<string>();
    const phones = new Set<string>();
    const add = async (p: Office, completed = false) => {
      if (today.length >= TARGET || names.has(officeKey(p)) || phones.has(p.phone)) return;
      if (!completed && (called.has(p._id) || byOffice.get(p._id)?.stage === "closed")) return;
      const { reason, row } = await forOffice(p);
      if (!completed && reason) return;
      names.add(officeKey(p));
      phones.add(p.phone);
      today.push(row);
    };
    // Honor work done before the first open, including a promised callback.
    const dueAgain = callbacks.filter(p => mine.has(p._id) && p.lastOutcome === "callback").map(p => p._id);
    for (const id of new Set([...dueAgain, ...mine])) {
      if (today.length === TARGET) break;
      const p = await ctx.db.get(id);
      if (p?.organizationId === organizationId && (p.trade === HVAC || p.webbDealId || p.status === "callback")) {
        await add(p, true);
      }
    }
    const reminders = [...callbacks, ...offices].filter(p => (scheduled(p) ?? Infinity) < end);
    reminders.sort((a, b) => scheduled(a)! - scheduled(b)!);
    for (const p of reminders) {
      if (today.length === TARGET) break;
      await add(p);
    }
    if (today.length < TARGET) {
      for (const p of await uncontacted(ctx, organizationId, TARGET - today.length, lists, names)) await add(p);
    }
    // Retries only after untouched HVAC companies. Never use a different
    // trade as filler or move a new import to the front of today's list.
    if (today.length < TARGET) {
      const retries = await ctx.db.query("prospects").withIndex("by_trade_and_place", q =>
        q.eq("organizationId", organizationId).eq("trade", HVAC).eq("status", "to_call")
          .gte("place", 0).lte("place", now)).take(SCREEN_LIMIT);
      for (const p of retries) {
        if (today.length === TARGET) break;
        if (p.lastCalledAt && !p.webbDealId) await add(p);
      }
    }
  }
  return {
    myCalls, forReview,
    view: {
      today, pipeline, callsDone: today.filter(row => row.done).length, hours,
      pilotCash: deals.reduce((sum, d) => sum + (d.pilotPaidAt ? d.pilotCents : 0), 0) / 100,
      activeMrr: deals.reduce((sum, d) => sum + (d.stage === "active" ? d.monthlyCents : 0), 0) / 100,
    },
  };
}

// The indexed read and insert share a transaction. Racing opens or reruns
// resolve to the first assignment, including an intentionally short list.
export async function ensurePlan(ctx: MutationCtx, organizationId: Id<"organizations">, callerId: Id<"users">, date: string) {
  const existing = await todayPlan(ctx, organizationId, date);
  if (existing) return existing;
  const { view } = await readWorkspace(ctx, organizationId, callerId, null);
  const id = await ctx.db.insert("webbSalesDays", {
    organizationId, date, prospectIds: view.today.map(row => row.prospect.id), replenished: 0,
  });
  return (await ctx.db.get(id))!;
}

/** Internal helper only. Never build a second assignment from the remaining pool. */
export async function reviewToday(ctx: QueryCtx, plan: Day, callerId: Id<"users">) {
  return (await readWorkspace(ctx, plan.organizationId, callerId, plan)).forReview;
}

export const startToday = mutation({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, { organizationId }) => {
    await requireWebbSales(ctx, organizationId);
    const { callerId } = await dailyAccount(ctx, "Webb Leads");
    await ensurePlan(ctx, organizationId, callerId, centralDay(Date.now()));
    return null;
  },
});

export const workspace = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { user } = await requireWebbSales(ctx, organizationId);
    const plan = await todayPlan(ctx, organizationId, centralDay(Date.now()));
    return (await readWorkspace(ctx, organizationId, user._id, plan)).view;
  },
});

const dailyArgs = { company: v.string(), date: v.string() };
async function ownerForDate(ctx: QueryCtx, company: string, date: string) {
  if (date !== centralDay(Date.now())) fail("INVALID", "Use today's Central date.");
  const account = await dailyAccount(ctx, company);
  if (!account.listsEnabled) fail("FORBIDDEN", "Outreach must be enabled.");
  return account;
}

export function publicSource(value?: string) {
  if (!value || value.length > 400 || !/^https:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return value;
  } catch { return; }
}

const line = (value: string | undefined, max: number) =>
  value?.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, max).trim() || undefined;

// Narrow, sealed responses only. Never return other callers, internal IDs,
// pipeline amounts, private call notes, or the full contact inventory.
async function brief(ctx: QueryCtx, plan: Day, callerId: Id<"users">) {
  const { organizationId, date, replenished } = plan;
  const { view, myCalls } = await readWorkspace(ctx, organizationId, callerId, plan);
  const rows = await Promise.all(view.today.map(async ({ prospect: p, deal, blocked }) => {
    const attempts = myCalls.filter(c => c.prospectId === p.id);
    const c = await linkedBusiness(ctx, p);
    const source = (key: "person" | "email") =>
      c?.enrichment?.[key]?.tries?.slice().reverse().find(t => t.source === "csv" && t.outcome === "hit")?.note;
    const personNote = c?.person?.name === p.contactName ? source("person") : undefined;
    const emailNote = c?.emails?.[0]?.email === p.email ? source("email") : undefined;
    const emailSource = publicSource(emailNote?.match(/^(?:Company inbox|Work address) at (.+)$/)?.[1]);
    const email = p.email && p.email.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(p.email) ? p.email : undefined;
    return {
      company: line(p.company, 160)!, phone: p.phone, city: line(p.city, 80), trade: line(p.trade, 40),
      contactName: line(p.contactName, 160), contactTitle: line(p.contactTitle, 120),
      notes: line(p.notes, 500), website: publicSource(p.website), blocked: line(blocked, 240),
      personSource: publicSource(personNote?.match(/^Published role at (.+)$/)?.[1]),
      email, emailSource: email && emailSource,
      emailKind: email && emailSource ? (emailNote?.startsWith("Company inbox") ? "company" : "direct") : undefined,
      nextAction: line(deal?.nextAction, 240), nextAt: deal?.nextAt,
      callbackAt: p.status === "callback" ? iso(p.place) : undefined,
      attempts: attempts.length, outcome: attempts.at(-1)?.outcome,
    };
  }));
  return { date, remaining: await remainingHvac(ctx, organizationId), replenished, rows };
}

export const dailyBrief = internalMutation({
  args: dailyArgs,
  handler: async (ctx, { company, date }) => {
    const { organizationId, callerId } = await ownerForDate(ctx, company, date);
    return brief(ctx, await ensurePlan(ctx, organizationId, callerId, date), callerId);
  },
});

export const dailyCheck = internalQuery({
  args: dailyArgs,
  handler: async (ctx, { company, date }) => {
    const { organizationId, callerId } = await ownerForDate(ctx, company, date);
    const plan = await todayPlan(ctx, organizationId, date);
    if (!plan) fail("NOT_FOUND", "Today has no assignment yet.");
    return brief(ctx, plan, callerId);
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
