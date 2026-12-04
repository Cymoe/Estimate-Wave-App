// A homeowner's conversation with the lead assistant: starting one when a
// lead comes in, their messages in, ours logged, visits booked, and the state
// the assistant, the follow-ups and the Intake screen read.

import { v } from "convex/values";
import { keepLead, ownCompany } from "../lib/keep";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { isAutoReply, replyText } from "../lib/emailOutreach";
import { intakeLabel } from "../lib/intake";
import { dayBeforeMorning, emailStopWord, isOurs, nextAllowed, openSlots, spokenTime } from "../lib/leadAgent";
import { randomToken } from "../lib/oauth";
import { consumerBrand } from "../lib/support";
import { tellOwner, tellStaff } from "../notify";
import { e164, keywordOf } from "../recruiting/lib/texts";
import { readSettings, simulating } from "./settings";
import { channel } from "./tables";

const nowIso = () => new Date().toISOString();
const INTAKE_TAB = "/ops?tab=intake";

const STOP_TEXT = "You're unsubscribed and won't get more texts from us. Reply START to opt back in.";
const START_TEXT = "You're opted back in. Reply STOP anytime to opt out.";
/** What the rules for business texting want the HELP reply to say: who we are and how to stop. */
const helpText = () => `${consumerBrand()}: texts about the painting request you sent us. Msg & data rates may apply. Reply STOP to opt out.`;

export async function phoneOptedOut(ctx: QueryCtx, phone: string | undefined): Promise<boolean> {
  if (!phone) return false;
  return (await ctx.db.query("leadOptOuts").withIndex("by_phone", (q) => q.eq("phone", phone)).first()) !== null;
}
export async function emailOptedOut(ctx: QueryCtx, email: string | undefined): Promise<boolean> {
  if (!email) return false;
  return (await ctx.db.query("leadOptOuts").withIndex("by_email", (q) => q.eq("email", email.toLowerCase())).first()) !== null;
}

/** Whether the form recorded the homeowner agreeing to be contacted (and not a "no"). */
export function hasConsent(lead: Pick<Doc<"intakeLeads">, "consent">): boolean {
  if (!lead.consent) return false;
  return !/^(no|false|0|unchecked|declined)$/i.test((lead.consent.value ?? "").trim());
}

/**
 * A lead has just come in (intake.receive): when the assistant is on and the
 * lead is one it may write to, its conversation is opened and the first
 * message is set to go a minute or two later, inside sending hours. Only ever
 * called for a lead as it arrives, so turning the assistant on never reaches
 * back to leads that were already there.
 */
export async function startFor(ctx: MutationCtx, intakeLeadId: Id<"intakeLeads">): Promise<Id<"leadThreads"> | null> {
  const settings = await readSettings(ctx);
  if (!settings.enabled) return null;
  const lead = await ctx.db.get(intakeLeadId);
  if (!lead || lead.duplicateOf || lead.isSample || !hasConsent(lead)) return null;
  if (lead.source !== "meta" && lead.source !== "api") return null;
  // The switch was turned on after this lead was taken in: leave it to staff.
  if (settings.enabledAt && lead.createdAt < settings.enabledAt) return null;
  const phone = lead.phone ? e164(lead.phone) : undefined;
  const email = lead.email?.includes("@") ? lead.email.trim().toLowerCase() : undefined;
  if (!phone && !email) return null;
  if (await ctx.db.query("leadThreads").withIndex("by_intake", (q) => q.eq("intakeLeadId", intakeLeadId)).first()) return null;
  const threadId = await ctx.db.insert("leadThreads", {
    intakeLeadId,
    status: "active",
    ours: isOurs(lead),
    nudges: 0,
    phone,
    email,
    replyToken: randomToken(12),
    learned: {},
    createdAt: nowIso(),
  });
  // A human-feeling pause of a minute or two, then the next moment messages may go out.
  const due = Date.now() + 60_000 + Math.floor(Math.random() * 60_000);
  await ctx.scheduler.runAt(nextAllowed(new Date(due), settings.timezone).getTime(), internal.leadAgent.agent.first, { threadId });
  return threadId;
}

/** The booked visit on a conversation, if there is one. */
export async function visitOf(ctx: QueryCtx, threadId: Id<"leadThreads">): Promise<Doc<"leadAppointments"> | null> {
  const all = await ctx.db.query("leadAppointments").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect();
  return all.filter((a) => a.status === "booked").sort((a, b) => b.start.localeCompare(a.start))[0] ?? null;
}

/** Visits on the calendar that haven't ended yet. */
export async function bookedVisits(ctx: QueryCtx, now = Date.now()): Promise<Doc<"leadAppointments">[]> {
  const from = new Date(now - 24 * 3_600_000).toISOString();
  const rows = await ctx.db.query("leadAppointments").withIndex("by_status_start", (q) => q.eq("status", "booked").gte("start", from)).collect();
  return rows.filter((a) => Date.parse(a.end) > now);
}

/**
 * Every time that is taken, for working out what is still open: the visits the assistant booked, and the estimate
 * visits put on our own company's leads by hand or by talking ("book Dana for Tuesday at 5"), which never pass
 * through the assistant. Without the second, it could offer a homeowner a time the owner had already given away.
 * `except`: a visit being moved, which doesn't block the time it is moving to (nor does its own lead's copy of it).
 */
export async function takenTimes(ctx: QueryCtx, visitMinutes: number, except?: Doc<"leadAppointments"> | null): Promise<Array<{ start: string; end: string }>> {
  const mine = (await bookedVisits(ctx)).filter((a) => a._id !== except?._id);
  const taken: Array<{ start: string; end: string }> = mine.map((a) => ({ start: a.start, end: a.end }));
  const org = await ownCompany(ctx);
  if (!org) return taken;
  const now = Date.now();
  const leads = await ctx.db
    .query("leads")
    .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
    .take(2000);
  for (const l of leads) {
    if (!l.appointmentAt || ["won", "lost"].includes(l.status)) continue;
    const at = Date.parse(l.appointmentAt);
    if (!Number.isFinite(at) || at + visitMinutes * 60_000 <= now) continue;
    // The assistant's own booking is already counted, and the visit being moved doesn't block itself.
    if (mine.some((a) => a.start === l.appointmentAt)) continue;
    if (except && l.intakeLeadId === except.intakeLeadId) continue;
    taken.push({ start: new Date(at).toISOString(), end: new Date(at + visitMinutes * 60_000).toISOString() });
  }
  return taken;
}

async function cancelJobs(ctx: MutationCtx, thread: Doc<"leadThreads">) {
  for (const id of thread.jobIds ?? []) {
    const job = await ctx.db.system.get(id);
    if (job && job.state.kind === "pending") await ctx.scheduler.cancel(id);
  }
  if (thread.jobIds?.length) await ctx.db.patch(thread._id, { jobIds: [] });
}

/** One more line in the lead's "Calls and texts" on the Intake screen. */
export async function logAttempt(ctx: MutationCtx, intakeLeadId: Id<"intakeLeads">, outcome: string, note: string, by?: Id<"users">) {
  const lead = await ctx.db.get(intakeLeadId);
  if (!lead) return;
  const at = nowIso();
  await ctx.db.patch(intakeLeadId, {
    attempts: [...lead.attempts, { at, outcome, note, ...(by ? { by } : {}) }],
    status: lead.status === "new" ? "working" : lead.status,
    updatedAt: at,
  });
}

/** The last few messages, for an email to staff. */
async function tail(ctx: QueryCtx, threadId: Id<"leadThreads">, name: string): Promise<string[]> {
  const messages = await ctx.db.query("leadMessages").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect();
  return messages
    .filter((m) => !m.error)
    .slice(-6)
    .map((m) => `${m.by === "homeowner" ? name : m.by === "person" ? (m.byName ?? "Staff") : "Assistant"}: ${m.body.slice(0, 300)}`);
}

/** Everything a turn or a send needs: the conversation, its lead, the settings and who asked us to stop. */
export const context = internalQuery({
  args: { threadId: v.id("leadThreads") },
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread) return null;
    const lead = await ctx.db.get(thread.intakeLeadId);
    if (!lead) return null;
    const messages = await ctx.db.query("leadMessages").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect();
    return {
      thread,
      lead,
      messages,
      settings: await readSettings(ctx),
      phoneOptedOut: await phoneOptedOut(ctx, thread.phone),
      emailOptedOut: await emailOptedOut(ctx, thread.email),
      visit: await visitOf(ctx, threadId),
    };
  },
});

/** The conversation a number belongs to while it is still going: the newest one that isn't closed. */
async function openThread(ctx: QueryCtx, phone: string): Promise<Doc<"leadThreads"> | null> {
  const all = await ctx.db.query("leadThreads").withIndex("by_phone", (q) => q.eq("phone", phone)).collect();
  return all.filter((t) => t.status !== "closed").sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

/** Whether a text from this number belongs to the lead assistant rather than the office line (http.ts). */
export const hasOpenThread = internalQuery({
  args: { from: v.string() },
  handler: async (ctx, { from }): Promise<boolean> => {
    const phone = e164(from);
    return phone ? (await openThread(ctx, phone)) !== null : false;
  },
});

/** Their message is in: the assistant answers, unless a person has the conversation, in which case staff hear about it. */
async function afterInbound(ctx: MutationCtx, thread: Doc<"leadThreads">, body: string, at: string) {
  const settings = await readSettings(ctx);
  const lead = await ctx.db.get(thread.intakeLeadId);
  const name = lead ? intakeLabel(lead) : "A homeowner";
  const answering = settings.enabled && !thread.paused && (thread.status === "active" || thread.status === "booked");
  await ctx.db.patch(thread._id, { lastInboundAt: at, nudges: 0, nudgePending: false });
  if (!answering) {
    await tellStaff(ctx, `${name} replied`, [`${name} wrote: "${body.slice(0, 600)}"`, "The assistant isn't answering this one. Open the lead in Intake to reply."], INTAKE_TAB);
    return;
  }
  if (!thread.replying) {
    await ctx.db.patch(thread._id, { replying: true });
    // Stored at any hour; the answer waits for sending hours.
    await ctx.scheduler.runAt(nextAllowed(new Date(), settings.timezone).getTime(), internal.leadAgent.agent.reply, { threadId: thread._id });
  }
}

/** Marks every conversation on a phone or email as stopped, and remembers the phone or email for good. */
async function stop(ctx: MutationCtx, by: { phone?: string; email?: string }, at: string) {
  if (by.phone && !(await phoneOptedOut(ctx, by.phone))) await ctx.db.insert("leadOptOuts", { phone: by.phone, at });
  if (by.email && !(await emailOptedOut(ctx, by.email))) await ctx.db.insert("leadOptOuts", { email: by.email.toLowerCase(), at });
  const threads = by.phone
    ? await ctx.db.query("leadThreads").withIndex("by_phone", (q) => q.eq("phone", by.phone)).collect()
    : await ctx.db.query("leadThreads").withIndex("by_email", (q) => q.eq("email", by.email?.toLowerCase())).collect();
  for (const t of threads) {
    await ctx.db.patch(t._id, { status: "opted_out", replying: false, nudgePending: false });
    if (await visitOf(ctx, t._id)) {
      const lead = await ctx.db.get(t.intakeLeadId);
      await tellStaff(ctx, `${lead ? intakeLabel(lead) : "A homeowner"} asked us to stop, and has a visit booked`, ["They asked not to be contacted again. Their visit is still on the calendar: call them or cancel it."], INTAKE_TAB);
    }
  }
}

/**
 * A text from a homeowner's number. STOP, START and HELP are answered here by
 * the rules, never by the assistant; anything else is saved and the assistant
 * is asked to reply (once, however many texts arrive while it's writing).
 * Returns the text to answer with right away, if any.
 */
export const inboundSms = internalMutation({
  args: { from: v.string(), body: v.string(), sid: v.optional(v.string()) },
  handler: async (ctx, { from, body, sid }): Promise<{ reply?: string }> => {
    const phone = e164(from) ?? from;
    const optedOut = await phoneOptedOut(ctx, phone);
    const keyword = keywordOf(body, optedOut);
    const thread = await openThread(ctx, phone);
    const at = nowIso();
    const sim = simulating() ? { simulated: true } : {};
    if (thread) await ctx.db.insert("leadMessages", { threadId: thread._id, direction: "in", channel: "sms", body, at, by: "homeowner", providerId: sid, ...sim });
    const answer = async (text: string) => {
      if (thread) await ctx.db.insert("leadMessages", { threadId: thread._id, direction: "out", channel: "sms", body: text, at: nowIso(), by: "agent", ...sim });
      return { reply: text };
    };
    if (keyword === "stop") {
      await stop(ctx, { phone }, at);
      return await answer(STOP_TEXT);
    }
    if (keyword === "start") {
      for (const o of await ctx.db.query("leadOptOuts").withIndex("by_phone", (q) => q.eq("phone", phone)).collect()) await ctx.db.delete(o._id);
      // Back in the conversation; the assistant picks up when they text next.
      if (thread?.status === "opted_out") await ctx.db.patch(thread._id, { status: (await visitOf(ctx, thread._id)) ? "booked" : "active", lastInboundAt: at });
      return await answer(START_TEXT);
    }
    if (keyword === "help") return await answer(helpText());
    if (!thread || optedOut || thread.status === "opted_out") return {};
    await afterInbound(ctx, thread, body, at);
    return {};
  },
});

/**
 * A reply to a conversation's own address (r-<token>@REPLY_DOMAIN), from the
 * /email/inbound webhook. `known` is false when the token isn't one of ours,
 * so the webhook can try email outreach's.
 */
export const inboundEmail = internalMutation({
  args: { token: v.string(), from: v.string(), subject: v.optional(v.string()), text: v.string(), headers: v.optional(v.record(v.string(), v.string())) },
  handler: async (ctx, { token, from, subject, text, headers }): Promise<{ known: boolean }> => {
    const thread = await ctx.db.query("leadThreads").withIndex("by_reply_token", (q) => q.eq("replyToken", token)).first();
    if (!thread) return { known: false };
    // An out-of-office isn't an answer.
    if (isAutoReply(subject, headers)) return { known: true };
    const words = replyText(text) || "(no text)";
    const at = nowIso();
    await ctx.db.insert("leadMessages", { threadId: thread._id, direction: "in", channel: "email", body: words, at, by: "homeowner" });
    const sender = /<([^>]+)>/.exec(from)?.[1] ?? from;
    if (emailStopWord(words)) {
      await stop(ctx, { email: (thread.email ?? sender).toLowerCase() }, at);
      // The stop above finds conversations by their email; this one is stopped whatever address the reply came from.
      await ctx.db.patch(thread._id, { status: "opted_out", replying: false, nudgePending: false });
      return { known: true };
    }
    if (thread.status === "opted_out" || (await emailOptedOut(ctx, thread.email))) return { known: true };
    await afterInbound(ctx, thread, words, at);
    return { known: true };
  },
});

/** One message out, kept on the conversation and on the lead's "Calls and texts". A failed one is kept with its reason. */
export const logOutbound = internalMutation({
  args: {
    threadId: v.id("leadThreads"),
    channel,
    body: v.string(),
    by: v.union(v.literal("agent"), v.literal("person")),
    byName: v.optional(v.string()),
    byUserId: v.optional(v.id("users")),
    providerId: v.optional(v.string()),
    simulated: v.optional(v.boolean()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { threadId, channel, body, by, byName, byUserId, providerId, simulated, error }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread) return null;
    const at = nowIso();
    await ctx.db.insert("leadMessages", {
      threadId,
      direction: "out",
      channel,
      body,
      at,
      by,
      ...(byName ? { byName } : {}),
      ...(providerId ? { providerId } : {}),
      ...(simulated ? { simulated: true } : {}),
      ...(error ? { error } : {}),
    });
    if (error) return null;
    await ctx.db.patch(threadId, { lastOutboundAt: at });
    await logAttempt(ctx, thread.intakeLeadId, channel === "sms" ? "texted" : "emailed", `${by === "agent" ? "Lead assistant" : (byName ?? "Staff")}: ${body.slice(0, 200)}`, byUserId);
    return null;
  },
});

/** The assistant's turn is over. Another starts if they wrote again while it was writing. */
export const finishReply = internalMutation({
  args: { threadId: v.id("leadThreads"), startedAt: v.string() },
  handler: async (ctx, { threadId, startedAt }) => {
    const t = await ctx.db.get(threadId);
    if (!t) return;
    const newer = await ctx.db
      .query("leadMessages")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId).gt("at", startedAt))
      .filter((q) => q.eq(q.field("direction"), "in"))
      .first();
    const settings = await readSettings(ctx);
    if (newer && settings.enabled && !t.paused && (t.status === "active" || t.status === "booked")) {
      await ctx.scheduler.runAt(nextAllowed(new Date(), settings.timezone).getTime(), internal.leadAgent.agent.reply, { threadId });
      return;
    }
    await ctx.db.patch(threadId, { replying: false });
  },
});

/** A follow-up went out (or didn't): the next sweep may plan another. */
export const clearNudge = internalMutation({
  args: { threadId: v.id("leadThreads") },
  handler: async (ctx, { threadId }) => {
    if (await ctx.db.get(threadId)) await ctx.db.patch(threadId, { nudgePending: false });
  },
});

/** What the assistant has learned, merged with what was saved before. An address or "they own it" also fills a blank on the lead. */
export const save = internalMutation({
  args: {
    threadId: v.id("leadThreads"),
    scope: v.optional(v.string()),
    size: v.optional(v.string()),
    ownsHome: v.optional(v.string()),
    address: v.optional(v.string()),
    timeline: v.optional(v.string()),
    summary: v.optional(v.string()),
  },
  handler: async (ctx, { threadId, summary, ...learned }) => {
    const t = await ctx.db.get(threadId);
    if (!t) return null;
    const given = Object.fromEntries(Object.entries(learned).filter(([, val]) => typeof val === "string" && val.trim()).map(([k, val]) => [k, (val as string).trim().slice(0, 500)]));
    await ctx.db.patch(threadId, { learned: { ...t.learned, ...given }, ...(summary?.trim() ? { summary: summary.trim().slice(0, 600) } : {}) });
    const lead = await ctx.db.get(t.intakeLeadId);
    if (lead && lead.status !== "confirmed") {
      const owns = typeof given.ownsHome === "string" ? /^(yes|y|own|owner|they own|true)/i.test(given.ownsHome) : undefined;
      await ctx.db.patch(lead._id, {
        ...(given.address && !lead.address ? { address: given.address } : {}),
        ...(owns !== undefined && lead.isOwner === undefined ? { isOwner: owns } : {}),
      });
    }
    return null;
  },
});

/**
 * Hands the conversation to a person: the assistant stops answering on it and
 * staff get an email saying why, with the end of the conversation.
 */
export const handOff = internalMutation({
  args: { threadId: v.id("leadThreads"), reason: v.string() },
  handler: async (ctx, { threadId, reason }) => {
    const t = await ctx.db.get(threadId);
    if (!t) return null;
    const why = reason.trim().slice(0, 300) || "the assistant stopped";
    if (t.status !== "opted_out") await ctx.db.patch(threadId, { status: "handed_off", handoffReason: why, replying: false, nudgePending: false });
    const lead = await ctx.db.get(t.intakeLeadId);
    const name = lead ? intakeLabel(lead) : "A homeowner";
    const visit = await visitOf(ctx, threadId);
    const settings = await readSettings(ctx);
    await tellStaff(
      ctx,
      `The lead assistant handed you ${name}: ${why}`,
      [
        `${name}${lead?.phone ? `, ${lead.phone}` : ""}${lead?.city ? `, ${lead.city}` : ""}. Why: ${why}.`,
        ...(t.summary ? [`So far: ${t.summary}`] : []),
        ...(visit ? [`Visit booked ${spokenTime(new Date(visit.start), settings.timezone)} at ${visit.address}.`] : []),
        ...(await tail(ctx, threadId, name)),
        "The assistant has stopped writing to them. Open the lead in Intake to reply.",
      ],
      INTAKE_TAB,
    );
    return null;
  },
});

/** Asked to stop in their own words (hand_off with stop_requested): stopped for good by text and by email, as STOP would. */
export const optOut = internalMutation({
  args: { threadId: v.id("leadThreads") },
  handler: async (ctx, { threadId }) => {
    const t = await ctx.db.get(threadId);
    if (!t) return null;
    const at = nowIso();
    if (t.phone) await stop(ctx, { phone: t.phone }, at);
    if (t.email) await stop(ctx, { email: t.email }, at);
    await ctx.db.patch(threadId, { status: "opted_out", replying: false, nudgePending: false });
    return null;
  },
});

/** They don't want it after all, or never answered: the conversation ends and the lead's history says so. */
export const close = internalMutation({
  args: { threadId: v.id("leadThreads"), reason: v.string(), outcome: v.string() },
  handler: async (ctx, { threadId, reason, outcome }) => {
    const t = await ctx.db.get(threadId);
    if (!t || t.status === "opted_out") return null;
    await ctx.db.patch(threadId, { status: "closed", closedReason: reason, replying: false, nudgePending: false });
    await logAttempt(ctx, t.intakeLeadId, outcome, `Lead assistant: ${reason}`);
    return null;
  },
});

export type Booked = { ok: true; start: string; end: string; address: string; moved: boolean } | { ok: false; error: string };

/**
 * Books a visit, or moves the one already booked. The time is checked here,
 * inside the write, against the open hours and every visit on the calendar,
 * so two homeowners offered the same time can't both get it.
 */
export async function bookIn(ctx: MutationCtx, threadId: Id<"leadThreads">, start: string, address: string | undefined, createdBy: "agent" | "person"): Promise<Booked> {
  const t = await ctx.db.get(threadId);
  if (!t) return { ok: false, error: "No such conversation." };
  if (!t.ours) return { ok: false, error: "This home is outside the area we visit: no visit can be booked." };
  const at = Date.parse(start);
  if (Number.isNaN(at)) return { ok: false, error: "That start isn't a time. Use one of the open times exactly." };
  const existing = await visitOf(ctx, threadId);
  const where = (address ?? existing?.address ?? t.learned.address ?? (await ctx.db.get(t.intakeLeadId))?.address ?? "").trim();
  if (!where) return { ok: false, error: "Ask for the address of the home first, then book." };
  const settings = await readSettings(ctx);
  // Their own visit doesn't block the time they are moving to.
  const booked = await takenTimes(ctx, settings.visitMinutes, existing);
  const slot = openSlots({ hours: settings.hours, visitMinutes: settings.visitMinutes, timezone: settings.timezone, booked, now: Date.now() }).find((s) => Date.parse(s.start) === at);
  if (!slot) return { ok: false, error: "That time isn't open any more. Get the open times again and offer those." };
  await cancelJobs(ctx, t);
  if (existing) await ctx.db.patch(existing._id, { status: "cancelled" });
  const appointmentId = await ctx.db.insert("leadAppointments", { intakeLeadId: t.intakeLeadId, threadId, start: slot.start, end: slot.end, address: where, status: "booked", createdBy, createdAt: nowIso() });
  // A lead we book a visit for is ours: it goes into our own company's Leads, with the visit on it, so the app's own
  // Leads and Estimates carry it from here and the ad it came from is counted by them (Ops → Ads → Live). With no
  // company chosen yet the visit is still booked here; the lead can be kept by hand afterwards.
  if (await ownCompany(ctx)) {
    const mine = await ctx.db.get(await keepLead(ctx, t.intakeLeadId));
    if (mine) await ctx.db.patch(mine._id, { appointmentAt: slot.start, ...(["new", "no_answer", "contacted"].includes(mine.status) ? { status: "scheduled" as const } : {}), updatedAt: nowIso() });
  }
  // One reminder, the morning of the day before; none when that morning has already gone.
  const remindAt = dayBeforeMorning(new Date(at), settings.timezone).getTime();
  const jobIds = remindAt > Date.now() ? [await ctx.scheduler.runAt(remindAt, internal.leadAgent.agent.remind, { appointmentId })] : [];
  await ctx.db.patch(threadId, { status: t.status === "handed_off" || t.status === "opted_out" ? t.status : "booked", jobIds, nudgePending: false, learned: { ...t.learned, address: t.learned.address ?? where } });
  const lead = await ctx.db.get(t.intakeLeadId);
  await logAttempt(ctx, t.intakeLeadId, "reached", `Lead assistant: visit ${existing ? "moved to" : "booked for"} ${spokenTime(new Date(at), settings.timezone)} at ${where}`);
  const when = spokenTime(new Date(at), settings.timezone);
  await tellOwner(
    ctx,
    `Visit ${existing ? "moved" : "booked"}: ${lead ? intakeLabel(lead) : "a homeowner"}, ${when}`,
    [
      existing ? `Moved to ${when}. It was ${spokenTime(new Date(existing.start), settings.timezone)}: that time is open again.` : `When: ${when}`,
      ...visitLines(lead, t, where),
    ],
    INTAKE_TAB,
  );
  return { ok: true, start: slot.start, end: slot.end, address: where, moved: existing !== null };
}

/** What the owner needs to go to a visit without opening anything: who, their phone, where, and what is being painted. */
function visitLines(lead: Doc<"intakeLeads"> | null, t: Doc<"leadThreads">, where: string): string[] {
  const what = [t.learned.scope ?? lead?.scope, t.learned.size].filter((x) => x?.trim()).join(", ");
  return [
    `Who: ${lead ? intakeLabel(lead) : "A homeowner"}${lead?.phone ? `, ${lead.phone}` : ""}`,
    `Where: ${where}`,
    ...(what ? [`What: ${what}`] : []),
    ...(t.summary ? [`Notes: ${t.summary}`] : []),
  ];
}

export const book = internalMutation({
  args: { threadId: v.id("leadThreads"), start: v.string(), address: v.optional(v.string()) },
  handler: async (ctx, { threadId, start, address }): Promise<Booked> => bookIn(ctx, threadId, start, address, "agent"),
});

/** Takes a visit off the calendar and its reminder with it. `by`: who cancelled, for the lead's history. */
export async function cancelVisitIn(ctx: MutationCtx, appointmentId: Id<"leadAppointments">, by: string, userId?: Id<"users">): Promise<boolean> {
  const a = await ctx.db.get(appointmentId);
  if (!a || a.status !== "booked") return false;
  await ctx.db.patch(appointmentId, { status: "cancelled" });
  // The company's lead no longer has a visit booked, unless staff have since set another time on it by hand.
  const of = await ctx.db.get(a.intakeLeadId);
  const mine = of?.keptLeadId ? await ctx.db.get(of.keptLeadId) : null;
  if (mine && mine.appointmentAt === a.start) await ctx.db.patch(mine._id, { appointmentAt: undefined, ...(mine.status === "scheduled" ? { status: "contacted" as const } : {}), updatedAt: nowIso() });
  const t = await ctx.db.get(a.threadId);
  const settings = await readSettings(ctx);
  if (t) {
    await cancelJobs(ctx, t);
    if (t.status === "booked") await ctx.db.patch(t._id, { status: "active" });
  }
  const when = spokenTime(new Date(a.start), settings.timezone);
  await logAttempt(ctx, a.intakeLeadId, "reached", `${by}: visit on ${when} cancelled`, userId);
  // The owner hears whoever cancelled it, the homeowner through the assistant or someone on staff from the list.
  await tellOwner(
    ctx,
    `Visit cancelled: ${of ? intakeLabel(of) : "a homeowner"}, ${when}`,
    [
      `${userId ? `${by} cancelled it from the visits list` : "The homeowner cancelled it"}. It was ${when}: that time is open again.`,
      ...(t ? visitLines(of, t, a.address) : [`Where: ${a.address}`]),
    ],
    INTAKE_TAB,
  );
  return true;
}

export const cancelVisit = internalMutation({
  args: { threadId: v.id("leadThreads") },
  handler: async (ctx, { threadId }): Promise<boolean> => {
    const visit = await visitOf(ctx, threadId);
    if (!visit) return false;
    // cancelVisitIn tells the owner.
    return await cancelVisitIn(ctx, visit._id, "Lead assistant");
  },
});

/** The open times the assistant may offer right now. */
export const openTimes = internalQuery({
  args: { threadId: v.id("leadThreads"), limit: v.optional(v.number()) },
  handler: async (ctx, { threadId, limit }) => {
    const settings = await readSettings(ctx);
    const own = await visitOf(ctx, threadId);
    const booked = await takenTimes(ctx, settings.visitMinutes, own);
    return openSlots({ hours: settings.hours, visitMinutes: settings.visitMinutes, timezone: settings.timezone, booked, now: Date.now(), limit: limit ?? 6 }).map((s) => ({
      start: s.start,
      says: spokenTime(new Date(s.start), settings.timezone),
    }));
  },
});

/** The visit a reminder is for, with its conversation, if it is still on. */
export const visitContext = internalQuery({
  args: { appointmentId: v.id("leadAppointments") },
  handler: async (ctx, { appointmentId }) => {
    const visit = await ctx.db.get(appointmentId);
    if (!visit || visit.status !== "booked") return null;
    return { visit, timezone: (await readSettings(ctx)).timezone };
  },
});

export const reminded = internalMutation({
  args: { appointmentId: v.id("leadAppointments") },
  handler: async (ctx, { appointmentId }) => {
    if (await ctx.db.get(appointmentId)) await ctx.db.patch(appointmentId, { reminderSentAt: nowIso() });
  },
});
