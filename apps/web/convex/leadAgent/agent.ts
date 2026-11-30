// The lead assistant: Claude with the brief and the tools, one turn at a time,
// modelled on the recruiting screener (recruiting/agent.ts).
//
// A turn loads the conversation, asks Claude, runs whatever tools it calls
// (looping until it answers), checks the answer for anything it must never
// say, and sends it. If anything goes wrong mid-turn, or the answer breaks a
// rule, the conversation is handed to a person rather than sent.

import type Anthropic from "@anthropic-ai/sdk";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import { promisesIn } from "../lib/ads";
import { canSendAt, claimsHuman, nextAllowed, spokenTime } from "../lib/leadAgent";
import { consumerBrand } from "../lib/support";
import { brief, handOffLine } from "./brief";
import { createMessage } from "./claude";
import { channelsFor, deliver, type Channel } from "./send";
import { runTool, toolsFor, type TurnState } from "./tools";

/** Tool rounds in one turn before giving up and handing over. */
const MAX_ROUNDS = 8;

type Message = Pick<Doc<"leadMessages">, "direction" | "body" | "by" | "channel"> & { byName?: string; error?: string };

/** The conversation as Claude sees it: what we know first, then the messages, theirs as user turns and ours as assistant turns. */
export function conversation(
  lead: Doc<"intakeLeads">,
  thread: Doc<"leadThreads">,
  messages: Message[],
  opts: { visit?: { start: string; address: string } | null; timezone: string; channel: Channel; note?: string; now?: Date },
): Anthropic.MessageParam[] {
  const form = [
    lead.jobType ? `job type ${lead.jobType}` : "",
    lead.scope ? `kind of work ${lead.scope}` : "",
    lead.timeline ? `timing ${lead.timeline}` : "",
    lead.isOwner !== undefined ? (lead.isOwner ? "owns the home" : "said they don't own the home") : "",
    lead.address ? `address ${lead.address}` : "",
    lead.notes ? `notes "${lead.notes}"` : "",
  ].filter(Boolean);
  const known = [
    `[Homeowner: ${lead.name ?? "name not given"}${lead.city ? `, ${lead.city}` : ""}${lead.zip ? ` ${lead.zip}` : ""}.`,
    form.length ? `From the form: ${form.join("; ")}.` : "The form gave no details.",
    Object.keys(thread.learned).length ? `Saved so far: ${JSON.stringify(thread.learned)}.` : "",
    thread.ours ? "The home IS in our area: find out what they need, then offer open times and book an estimate visit." : "The home is NOT in our area: find out what they need, do not offer or book a visit, then tell them a local painting company will reach out.",
    opts.visit ? `Visit booked for ${spokenTime(new Date(opts.visit.start), opts.timezone)} at ${opts.visit.address}.` : "",
    `You are writing by ${opts.channel === "sms" ? "text message" : "email (a few short sentences, no subject line, no signature)"}.`,
    `It's ${spokenTime(opts.now ?? new Date(), opts.timezone)}.]`,
  ]
    .filter(Boolean)
    .join(" ");
  const turns: Anthropic.MessageParam[] = [{ role: "user", content: known }];
  for (const m of messages) {
    if (m.error) continue;
    const role = m.direction === "in" ? "user" : "assistant";
    const last = turns[turns.length - 1];
    // A person on the team wrote this one, not the assistant.
    const body = m.by === "person" ? `[${m.byName ?? "A person on the team"} wrote this while they had the conversation:] ${m.body}` : m.body;
    // Back-to-back messages from the same side read as one turn.
    if (last.role === role) last.content = `${last.content as string}\n${body}`;
    else turns.push({ role, content: body });
  }
  // Claude answers a user turn: when we spoke last (a first message, a follow-up), the note says what's wanted.
  const last = turns[turns.length - 1];
  if (opts.note || last.role === "assistant") {
    const ask = `[${opts.note ?? "Continue."}]`;
    if (last.role === "user") last.content = `${last.content as string}\n${ask}`;
    else turns.push({ role: "user", content: ask });
  }
  return turns;
}

/** Why a reply the assistant wrote can't be sent, in words for staff; empty when it can. */
export function replyProblems(text: string): string[] {
  return [...promisesIn(text), ...(claimsHuman(text) ? ["says it is a person"] : [])];
}

/** Hands the conversation to staff and tells the homeowner, once, that someone will be in touch. */
async function handOffNow(ctx: ActionCtx, threadId: Id<"leadThreads">, reason: string) {
  await ctx.runMutation(internal.leadAgent.threads.handOff, { threadId, reason });
  await sayHandOff(ctx, threadId);
}

/** The one line a homeowner gets after a hand-off. If it can't go (they asked us to stop, nothing is set up), staff still have the conversation. */
async function sayHandOff(ctx: ActionCtx, threadId: Id<"leadThreads">) {
  try {
    await deliver(ctx, threadId, handOffLine(consumerBrand()), { by: "agent" });
  } catch (err) {
    console.error(`Hand-off note for ${threadId} not sent: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** One turn: Claude, the tools, the reply. Returns the words sent, if any. */
export async function runTurn(ctx: ActionCtx, threadId: Id<"leadThreads">, note?: string, opts: { channel?: Channel } = {}): Promise<string | undefined> {
  const now = await ctx.runQuery(internal.leadAgent.threads.context, { threadId });
  // Switched off, a person has it, they asked us to stop, or it's over: the assistant stays quiet.
  if (!now || !now.settings.enabled || now.thread.paused) return;
  const { thread, lead, settings } = now;
  if (thread.status !== "active" && thread.status !== "booked") return;
  const ways = channelsFor(now, opts.channel);
  if (ways.length === 0) {
    // Nobody asked us to stop, yet there is no way to write: a person should know.
    if (!now.phoneOptedOut && !now.emailOptedOut) await ctx.runMutation(internal.leadAgent.threads.handOff, { threadId, reason: "there is no way to write to them (texting and email are off, or they gave neither)" });
    return;
  }
  const state: TurnState = { thread, timezone: settings.timezone, sentThisTurn: false, handedOff: false, stopped: false, qualified: false };
  const messages = conversation(lead, thread, now.messages, { visit: now.visit, timezone: settings.timezone, channel: ways[0], note });
  const system = brief(consumerBrand());
  const tools = toolsFor(thread.ours);
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const response = await createMessage({ system, messages, tools });
      messages.push({ role: "assistant", content: response.content });
      const calls = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || calls.length === 0) {
        const text = response.content
          .filter((b): b is Anthropic.TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
        // Handed off this turn: whatever the assistant wrote is dropped for the one fixed line.
        if (state.handedOff) {
          if (!state.stopped) await sayHandOff(ctx, threadId);
          return;
        }
        if (!text || state.sentThisTurn) {
          if (state.qualified) await ctx.runMutation(internal.leadAgent.threads.handOff, { threadId, reason: "answered the questions: ready for you to confirm" });
          return;
        }
        // A price, a guarantee, a promise about timing, or a claim to be a person never reaches the homeowner.
        const problems = replyProblems(text);
        if (problems.length) {
          state.handedOff = true;
          await handOffNow(ctx, threadId, `the assistant's reply wasn't sent because it ${problems.join(" and ")}`);
          return;
        }
        const sent = await deliver(ctx, threadId, text, { by: "agent", channel: opts.channel });
        if (state.qualified) await ctx.runMutation(internal.leadAgent.threads.handOff, { threadId, reason: "answered the questions: ready for you to confirm" });
        return sent.sent ? text : undefined;
      }
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const call of calls) {
        let content: string;
        let isError = false;
        try {
          content = await runTool(ctx, state, call.name, (call.input ?? {}) as Record<string, unknown>);
        } catch (err) {
          content = err instanceof Error ? err.message : String(err);
          isError = true;
        }
        results.push({ type: "tool_result", tool_use_id: call.id, content, ...(isError ? { is_error: true } : {}) });
      }
      messages.push({ role: "user", content: results });
    }
    throw new Error(`No reply after ${MAX_ROUNDS} rounds of tools`);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    console.error(`Lead assistant turn failed for ${threadId}: ${why}`);
    if (!state.handedOff) await handOffNow(ctx, threadId, `the assistant hit a problem (${why.slice(0, 200)})`);
  }
}

/** Whether now is inside sending hours; when it isn't, `again` is set for the next allowed time. */
async function withinHours(timezone: string, again: (at: number) => Promise<unknown>): Promise<boolean> {
  const now = new Date();
  if (canSendAt(now, timezone)) return true;
  await again(nextAllowed(now, timezone).getTime());
  return false;
}

/** The opener, a minute or two after the form (or at 8am, for a form filled in at night). */
export const first = internalAction({
  args: { threadId: v.id("leadThreads") },
  handler: async (ctx, { threadId }) => {
    const now = await ctx.runQuery(internal.leadAgent.threads.context, { threadId });
    // Only once: a reply that beat it, or a person who already wrote, leaves nothing to open.
    if (!now || !now.settings.enabled || now.thread.status !== "active" || now.messages.length > 0) return;
    if (!(await withinHours(now.settings.timezone, (at) => ctx.scheduler.runAt(at, internal.leadAgent.agent.first, { threadId })))) return;
    await runTurn(ctx, threadId, "They just filled in the form. Send your first message now: say you are the business's assistant, thank them, and ask your first question.");
  },
});

/** Their message (or messages) in; ours out. */
export const reply = internalAction({
  args: { threadId: v.id("leadThreads") },
  handler: async (ctx, { threadId }) => {
    const now = await ctx.runQuery(internal.leadAgent.threads.context, { threadId });
    // Outside sending hours the answer waits; the conversation stays marked as being answered.
    if (now && !(await withinHours(now.settings.timezone, (at) => ctx.scheduler.runAt(at, internal.leadAgent.agent.reply, { threadId })))) return;
    const startedAt = new Date().toISOString();
    try {
      await runTurn(ctx, threadId);
    } finally {
      await ctx.runMutation(internal.leadAgent.threads.finishReply, { threadId, startedAt });
    }
  },
});

/**
 * A follow-up after silence (1, 2 or 3). The first one, when all we have sent
 * is a text nobody answered, goes by email instead: the email backup.
 */
export const nudge = internalAction({
  args: { threadId: v.id("leadThreads"), n: v.number() },
  handler: async (ctx, { threadId, n }) => {
    const now = await ctx.runQuery(internal.leadAgent.threads.context, { threadId });
    // They answered (or left) since this was scheduled: nothing to follow up.
    if (!now || !now.thread.nudgePending || now.thread.status !== "active") return;
    if (!(await withinHours(now.settings.timezone, (at) => ctx.scheduler.runAt(at, internal.leadAgent.agent.nudge, { threadId, n })))) return;
    const sent = now.messages.filter((m) => m.direction === "out" && !m.error);
    const neverAnswered = !now.messages.some((m) => m.direction === "in");
    const byEmail = n === 1 && neverAnswered && sent.length > 0 && sent.every((m) => m.channel === "sms") && channelsFor(now, "email")[0] === "email";
    const wait = n === 1 ? "a few hours" : n === 2 ? "a day" : "a few days";
    try {
      await runTurn(
        ctx,
        threadId,
        byEmail
          ? "They haven't answered your text in a few hours. Send one short, friendly email that says who you are and asks your question again in new words."
          : `They haven't replied in ${wait}. Send follow-up ${n} of 3: one short, friendly line that picks up where you left off. Don't repeat your last message.${n === 3 ? " This is the last one: say they can reply any time." : ""}`,
        byEmail ? { channel: "email" } : {},
      );
    } finally {
      await ctx.runMutation(internal.leadAgent.threads.clearNudge, { threadId });
    }
  },
});

/** The day-before reminder: fixed words, so it's right every time. Skipped if the visit moved or was cancelled. */
export const remind = internalAction({
  args: { appointmentId: v.id("leadAppointments") },
  handler: async (ctx, { appointmentId }) => {
    const now = await ctx.runQuery(internal.leadAgent.threads.visitContext, { appointmentId });
    if (!now || now.visit.reminderSentAt) return;
    if (!(await withinHours(now.timezone, (at) => ctx.scheduler.runAt(at, internal.leadAgent.agent.remind, { appointmentId })))) return;
    // The visit has come and gone while this waited: nothing to remind.
    if (Date.parse(now.visit.start) <= Date.now()) return;
    try {
      const sent = await deliver(ctx, now.visit.threadId, `Reminder from ${consumerBrand()}: your estimate visit is ${spokenTime(new Date(now.visit.start), now.timezone)} at ${now.visit.address}. Reply here if you need to change it.`, { by: "agent" });
      if (sent.sent) await ctx.runMutation(internal.leadAgent.threads.reminded, { appointmentId });
    } catch (err) {
      console.error(`Visit reminder for ${appointmentId} not sent: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
});
