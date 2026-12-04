// The tools the lead assistant has, as its brief names them, and what each
// one does. No Convex functions here: agent.ts calls runTool inside its action.

import type Anthropic from "@anthropic-ai/sdk";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { spokenTime } from "../lib/leadAgent";
import { consumerBrand } from "../lib/support";
import { deliver } from "./send";

const str = { type: "string" as const };

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "save_lead",
    description:
      "Save what you've learned about the job (merged with what's saved). Call it whenever they tell you something new. Set qualified to true only for a home outside our area, once you have all the answers: the team is told the lead is ready, and you stop after this turn.",
    input_schema: {
      type: "object",
      properties: {
        scope: { ...str, description: "What they want painted, e.g. \"kitchen cabinets\", \"three bedrooms and the hallway\", \"whole exterior\"." },
        size: { ...str, description: "Roughly how much: number of rooms, number of cabinet doors, or the whole outside." },
        owns_home: { ...str, description: "\"yes\" or \"no\", or what they said (renting, landlord, buying)." },
        address: { ...str, description: "The street address of the home." },
        timeline: { ...str, description: "When they want it done." },
        summary: { ...str, description: "One or two lines for the team about this lead." },
        qualified: { type: "boolean", description: "True when a home outside our area has answered everything." },
      },
    },
  },
  {
    name: "get_open_times",
    description: "The next open times for an estimate visit. Offer two or three of them, in the words given in `says`. Only for a home in our area.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "book_visit",
    description: "Book the estimate visit at a time from get_open_times. The confirmation with the date, time and address is sent to the homeowner for you: write nothing more this turn.",
    input_schema: {
      type: "object",
      properties: { start: { ...str, description: "The time's `start`, copied exactly from get_open_times." }, address: { ...str, description: "The street address of the home." } },
      required: ["start", "address"],
    },
  },
  {
    name: "reschedule_visit",
    description: "Move the visit already booked to another time from get_open_times. The new confirmation is sent for you: write nothing more this turn.",
    input_schema: { type: "object", properties: { start: { ...str, description: "The new time's `start`, copied exactly from get_open_times." } }, required: ["start"] },
  },
  {
    name: "cancel_visit",
    description: "Cancel the visit already booked, when they ask to. Then tell them it's cancelled.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "hand_off",
    description:
      "Hand the conversation to a person on the team. Use it when they ask about price, want to talk to a person, are upset, mention a complaint, a lawyer or an injury, or when you are unsure. A short note that someone will be in touch is sent for you, and you stop writing to them.",
    input_schema: {
      type: "object",
      properties: {
        reason: { ...str, description: "Why, in a few plain words, e.g. \"asked for a price\"." },
        stop_requested: { type: "boolean", description: "True when they asked not to be contacted again, in their own words. Nothing more is sent to them." },
      },
      required: ["reason"],
    },
  },
  {
    name: "not_interested",
    description: "They said they don't want this after all. The conversation is closed; say a short, polite goodbye.",
    input_schema: { type: "object", properties: { reason: { ...str, description: "What they said, in a few words." } } },
  },
];

const BOOKING = ["get_open_times", "book_visit", "reschedule_visit", "cancel_visit"];
/** The tools for one lead: a home outside our area gets none of the booking ones. */
export const toolsFor = (ours: boolean) => (ours ? TOOLS : TOOLS.filter((t) => !BOOKING.includes(t.name)));

/** What a turn keeps track of across its tool calls. */
export type TurnState = {
  thread: Doc<"leadThreads">;
  timezone: string;
  /** A message already went out this turn (a booking confirmation): the final words aren't sent on top of it. */
  sentThisTurn: boolean;
  handedOff: boolean;
  /** They asked us to stop: nothing more goes out, not even the hand-off line. */
  stopped: boolean;
  /** A home outside our area has answered everything: after the thank-you, staff take it. */
  qualified: boolean;
};

const text = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);

/** "You're booked…": fixed words, so the date, time and address are right every time. */
export const confirmation = (when: string, address: string, moved: boolean) =>
  `${moved ? "Done, your visit is moved." : "You're booked!"} ${consumerBrand()} estimate visit: ${when} at ${address}. Reply here if you need to change it.`;

export async function runTool(ctx: ActionCtx, state: TurnState, name: string, input: Record<string, unknown>): Promise<string> {
  const threadId = state.thread._id;
  if (!state.thread.ours && BOOKING.includes(name)) return "This home is outside the area we visit: no visit can be offered or booked.";
  switch (name) {
    case "save_lead": {
      await ctx.runMutation(internal.leadAgent.threads.save, {
        threadId,
        scope: text(input.scope),
        size: text(input.size),
        ownsHome: text(input.owns_home),
        address: text(input.address),
        timeline: text(input.timeline),
        summary: text(input.summary),
      });
      if (input.qualified === true) {
        if (state.thread.ours) return "Saved. This home is in our area: offer open times and book the visit rather than marking it qualified.";
        state.qualified = true;
        return "Saved, and the team will be told. Thank them and say a local painting company will reach out; this is your last message.";
      }
      return "Saved.";
    }
    case "get_open_times": {
      const times = await ctx.runQuery(internal.leadAgent.threads.openTimes, { threadId });
      if (times.length === 0) return "There are no open times in the next two weeks. Hand off so a person can find one.";
      return JSON.stringify(times);
    }
    case "book_visit":
    case "reschedule_visit": {
      const start = text(input.start);
      if (!start) return "Give the start of the time they picked, copied from get_open_times.";
      const booked = await ctx.runMutation(internal.leadAgent.threads.book, { threadId, start, address: text(input.address) });
      if (!booked.ok) return booked.error;
      const sent = await deliver(ctx, threadId, confirmation(spokenTime(new Date(booked.start), state.timezone), booked.address, booked.moved), { by: "agent" });
      if (sent.sent) state.sentThisTurn = true;
      return sent.sent ? "Booked, and the confirmation has been sent to them. Write nothing more this turn." : "Booked. Confirm the date, time and address back to them now.";
    }
    case "cancel_visit": {
      const done = await ctx.runMutation(internal.leadAgent.threads.cancelVisit, { threadId });
      return done ? "Cancelled. Tell them it's cancelled." : "There is no visit booked to cancel.";
    }
    case "hand_off": {
      const stop = input.stop_requested === true;
      await ctx.runMutation(internal.leadAgent.threads.handOff, { threadId, reason: text(input.reason) ?? "the assistant wasn't sure what to do" });
      if (stop) await ctx.runMutation(internal.leadAgent.threads.optOut, { threadId });
      state.handedOff = true;
      state.stopped = stop;
      return stop ? "Handed off, and nothing more can be sent to them, this turn included." : "Handed off. A person will follow up; the note to the homeowner is sent for you.";
    }
    case "not_interested": {
      await ctx.runMutation(internal.leadAgent.threads.close, { threadId, reason: `not interested${text(input.reason) ? `: ${text(input.reason)}` : ""}`, outcome: "reached" });
      return "Closed. Say a short, polite goodbye.";
    }
    default:
      return `There's no tool called ${name}.`;
  }
}
