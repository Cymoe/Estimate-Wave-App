// What staff see and do from the Intake screen: a lead's conversation with the
// assistant, pausing it to take over, writing to the homeowner themselves, and
// the visits on the calendar. Staff can do all of this; only the owner changes
// the switches and hours (settings.ts).

import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import { fail, requireStaff } from "../lib/access";
import { intakeLabel } from "../lib/intake";
import { canSendAt, nextAllowed, stateInWords } from "../lib/leadAgent";
import { readSettings } from "./settings";
import { deliver, type Delivered } from "./send";
import { channel } from "./tables";
import { bookedVisits, cancelVisitIn, emailOptedOut, phoneOptedOut, visitOf } from "./threads";

/** A lead's conversation with the assistant, for its panel in Intake. Null when the assistant never wrote to this lead. */
export const conversation = query({
  args: { intakeLeadId: v.id("intakeLeads") },
  handler: async (ctx, { intakeLeadId }) => {
    await requireStaff(ctx);
    const thread = await ctx.db.query("leadThreads").withIndex("by_intake", (q) => q.eq("intakeLeadId", intakeLeadId)).first();
    if (!thread) return null;
    const settings = await readSettings(ctx);
    const messages = await ctx.db.query("leadMessages").withIndex("by_thread", (q) => q.eq("threadId", thread._id)).collect();
    const visit = await visitOf(ctx, thread._id);
    const noText = await phoneOptedOut(ctx, thread.phone);
    const noEmail = await emailOptedOut(ctx, thread.email);
    return {
      status: thread.status,
      state: stateInWords({ ...thread, messages: messages.length }, visit, settings.timezone),
      paused: thread.paused === true,
      // Whether the assistant would answer their next message.
      answering: settings.enabled && !thread.paused && (thread.status === "active" || thread.status === "booked"),
      inOurArea: thread.ours,
      learned: thread.learned,
      summary: thread.summary,
      // The ways a person can write to them right now.
      canText: settings.smsEnabled && Boolean(thread.phone) && !noText,
      canEmail: settings.emailEnabled && Boolean(thread.email) && !noEmail,
      visit: visit ? { id: visit._id, start: visit.start, end: visit.end, address: visit.address } : null,
      timezone: settings.timezone,
      messages: messages.map((m) => ({ id: m._id, direction: m.direction, channel: m.channel, body: m.body, at: m.at, by: m.by, byName: m.byName, error: m.error })),
    };
  },
});

/**
 * Pause: a person takes the conversation and the assistant stops answering.
 * Resume: the assistant picks it back up, and answers now if the homeowner's
 * message is the latest.
 */
export const setPaused = mutation({
  args: { intakeLeadId: v.id("intakeLeads"), paused: v.boolean() },
  handler: async (ctx, { intakeLeadId, paused }) => {
    await requireStaff(ctx);
    const t = await ctx.db.query("leadThreads").withIndex("by_intake", (q) => q.eq("intakeLeadId", intakeLeadId)).first();
    if (!t) fail("NOT_FOUND", "The assistant isn't talking to this lead");
    if (t.status === "opted_out") fail("INVALID", "They asked us to stop: nothing can be sent to them.");
    if (paused) {
      await ctx.db.patch(t._id, { paused: true, replying: false, nudgePending: false });
      return null;
    }
    const settings = await readSettings(ctx);
    const status = t.status === "handed_off" || t.status === "closed" ? ((await visitOf(ctx, t._id)) ? "booked" : "active") : t.status;
    const theirTurnDone = t.lastInboundAt !== undefined && (!t.lastOutboundAt || t.lastInboundAt >= t.lastOutboundAt);
    const answer = theirTurnDone && settings.enabled;
    await ctx.db.patch(t._id, { paused: false, status, handoffReason: undefined, closedReason: undefined, nudges: 0, ...(answer ? { replying: true } : {}) });
    if (answer) await ctx.scheduler.runAt(nextAllowed(new Date(), settings.timezone).getTime(), internal.leadAgent.agent.reply, { threadId: t._id });
    return null;
  },
});

/** Who is sending, and on which conversation; the assistant is paused so it doesn't answer over them. */
export const takeOver = internalMutation({
  args: { intakeLeadId: v.id("intakeLeads") },
  handler: async (ctx, { intakeLeadId }): Promise<{ threadId: Id<"leadThreads">; byName: string; byUserId: Id<"users">; timezone: string }> => {
    const user = await requireStaff(ctx);
    const t = await ctx.db.query("leadThreads").withIndex("by_intake", (q) => q.eq("intakeLeadId", intakeLeadId)).first();
    if (!t) fail("NOT_FOUND", "The assistant isn't talking to this lead");
    if (!t.paused) await ctx.db.patch(t._id, { paused: true, replying: false, nudgePending: false });
    return { threadId: t._id, byName: (user.name ?? user.email ?? "Staff").trim().split(/[\s@]+/)[0] || "Staff", byUserId: user._id, timezone: (await readSettings(ctx)).timezone };
  },
});

/**
 * A person writes to the homeowner on the same conversation, by text or by
 * email. The same rules as the assistant: nothing to anyone who asked us to
 * stop, and nothing outside 8am to 8pm (a message written at night goes out
 * at 8am). Kept on the conversation under the person's name.
 */
export const send = action({
  args: { intakeLeadId: v.id("intakeLeads"), body: v.string(), channel: v.optional(channel) },
  handler: async (ctx, { intakeLeadId, body, channel }): Promise<{ sent: boolean; scheduledFor?: string }> => {
    const text = body.trim();
    if (!text) fail("INVALID", "Write the message first.");
    if (text.length > 1000) fail("INVALID", "That's too long: keep it under 1,000 characters.");
    const who = await ctx.runMutation(internal.leadAgent.staff.takeOver, { intakeLeadId });
    const blocked = await ctx.runQuery(internal.leadAgent.staff.blocked, { threadId: who.threadId, channel });
    if (blocked) fail("INVALID", blocked);
    const args = { threadId: who.threadId, body: text, channel, byName: who.byName, byUserId: who.byUserId };
    if (!canSendAt(new Date(), who.timezone)) {
      const at = nextAllowed(new Date(), who.timezone);
      await ctx.runMutation(internal.leadAgent.staff.sendLater, { ...args, at: at.getTime() });
      return { sent: false, scheduledFor: at.toISOString() };
    }
    let result: Delivered;
    try {
      result = await deliver(ctx, who.threadId, text, { by: "person", byName: who.byName, byUserId: who.byUserId, only: channel });
    } catch (err) {
      fail("INVALID", err instanceof Error ? err.message : String(err));
    }
    if (!result.sent) fail("INVALID", `Not sent. ${result.why}`);
    return { sent: true };
  },
});

/** Why a person's message can't go at all (they asked us to stop, or that way of writing is off), so they hear it before anything is queued. */
export const blocked = internalQuery({
  args: { threadId: v.id("leadThreads"), channel: v.optional(channel) },
  handler: async (ctx, { threadId, channel }): Promise<string | null> => {
    const t = await ctx.db.get(threadId);
    if (!t) return "The conversation is gone.";
    const settings = await readSettings(ctx);
    const noText = await phoneOptedOut(ctx, t.phone);
    const noEmail = await emailOptedOut(ctx, t.email);
    const text = settings.smsEnabled && Boolean(t.phone) && !noText;
    const email = settings.emailEnabled && Boolean(t.email) && !noEmail;
    if (channel === "sms" ? text : channel === "email" ? email : text || email) return null;
    if ((channel !== "email" && noText) || (channel !== "sms" && noEmail)) return "Not sent. They asked us to stop: nothing can be sent to them that way.";
    if (channel === "sms") return settings.smsEnabled ? "Not sent. There is no mobile number for them." : "Not sent. Texting is switched off.";
    if (channel === "email") return settings.emailEnabled ? "Not sent. There is no email for them." : "Not sent. Email is switched off.";
    return "Not sent. There is no way to write to them right now.";
  },
});

export const sendLater = internalMutation({
  args: { threadId: v.id("leadThreads"), body: v.string(), channel: v.optional(channel), byName: v.string(), byUserId: v.id("users"), at: v.number() },
  handler: async (ctx, { at, ...args }) => {
    await ctx.scheduler.runAt(at, internal.leadAgent.staff.sendAsPerson, args);
  },
});

/** A person's message that waited for 8am. Who asked us to stop is checked again as it goes. */
export const sendAsPerson = internalAction({
  args: { threadId: v.id("leadThreads"), body: v.string(), channel: v.optional(channel), byName: v.string(), byUserId: v.id("users") },
  handler: async (ctx, { threadId, body, channel, byName, byUserId }) => {
    try {
      const r = await deliver(ctx, threadId, body, { by: "person", byName, byUserId, only: channel });
      if (!r.sent) console.error(`${byName}'s message on ${threadId} not sent: ${r.why}`);
    } catch (err) {
      console.error(`${byName}'s message on ${threadId} not sent: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
});

/** The visits coming up, soonest first, for the Lead assistant panel. */
export const upcoming = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const settings = await readSettings(ctx);
    const visits = (await bookedVisits(ctx)).sort((a, b) => a.start.localeCompare(b.start));
    return await Promise.all(
      visits.map(async (a) => {
        const lead = await ctx.db.get(a.intakeLeadId);
        const thread = await ctx.db.get(a.threadId);
        return {
          id: a._id,
          intakeLeadId: a.intakeLeadId,
          start: a.start,
          end: a.end,
          address: a.address,
          name: lead ? intakeLabel(lead) : "No name",
          phone: lead?.phone,
          what: [thread?.learned.scope, thread?.learned.size].filter(Boolean).join(", ") || thread?.summary || lead?.notes || undefined,
          timezone: settings.timezone,
        };
      }),
    );
  },
});

/** Staff take a visit off the calendar. The homeowner isn't told by the assistant: the person cancelling lets them know. */
export const cancelVisit = mutation({
  args: { appointmentId: v.id("leadAppointments") },
  handler: async (ctx, { appointmentId }) => {
    const user = await requireStaff(ctx);
    const visit = await ctx.db.get(appointmentId);
    if (!visit || visit.status !== "booked") fail("NOT_FOUND", "That visit isn't on the calendar any more");
    await cancelVisitIn(ctx, appointmentId, (user.name ?? user.email ?? "Staff").trim().split(/[\s@]+/)[0] || "Staff", user._id);
    // The person who cancelled has the conversation now, so the assistant doesn't chase them about it.
    await ctx.db.patch(visit.threadId, { paused: true, nudgePending: false });
    return null;
  },
});
