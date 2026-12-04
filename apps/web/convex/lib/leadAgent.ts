// The lead assistant's rules that need no database: which leads are ours,
// which visit times are open, when a message may go out, and how a
// conversation's state reads to staff. Pure functions, so the tests and the
// mutations in ../leadAgent/ use the same ones.

import { atWallClock, wallClock } from "../recruiting/lib/time";

// ---- Which leads the business takes itself ----

/** ZIP codes of the two towns the business works in itself, first to last. Change these to change the area. */
export const MIDLAND_ZIPS: [number, number] = [79701, 79712];
export const ODESSA_ZIPS: [number, number] = [79760, 79769];
const OUR_TOWNS = ["midland", "odessa"];

/**
 * Whether a lead is one the business visits itself: the city says Midland or
 * Odessa, or the ZIP is one of theirs. Everything else is qualified and
 * passed to staff to sell.
 */
export function isOurs(lead: { city?: string | null; zip?: string | null }): boolean {
  const city = (lead.city ?? "").toLowerCase();
  if (OUR_TOWNS.some((town) => city.includes(town))) return true;
  const zip = Number((lead.zip ?? "").trim().slice(0, 5));
  if (!Number.isInteger(zip) || zip === 0) return false;
  return [MIDLAND_ZIPS, ODESSA_ZIPS].some(([from, to]) => zip >= from && zip <= to);
}

// ---- Open hours and visit times ----

/** One open stretch on a day of the week (0 is Sunday), in 24-hour "HH:MM". A day with none is closed. */
export type OpenHours = { day: number; from: string; to: string };

export const DEFAULT_TIMEZONE = "America/Chicago";
export const DEFAULT_VISIT_MINUTES = 60;
/** Weekday evenings and Saturday: when the owner can get to a home. */
export const DEFAULT_HOURS: OpenHours[] = [
  ...[1, 2, 3, 4, 5].map((day) => ({ day, from: "17:00", to: "19:00" })),
  { day: 6, from: "09:00", to: "15:00" },
];

/** A visit is never offered sooner than this, so nobody is surprised by one. */
export const MIN_LEAD_HOURS = 18;
/** How far ahead times are offered. */
export const LOOK_AHEAD_DAYS = 14;

const HOUR = 3_600_000;
const MINUTE = 60_000;

/** "17:30" → 1050 minutes; undefined when it isn't a time. */
export function minutesOf(hhmm: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 24 && min < 60 ? h * 60 + min : undefined;
}

/** What is wrong with a set of open hours, in words for the person editing them; empty when they are fine. */
export function hoursProblems(hours: OpenHours[], visitMinutes: number): string[] {
  const out: string[] = [];
  if (!Number.isInteger(visitMinutes) || visitMinutes < 15 || visitMinutes > 240) out.push("A visit is between 15 minutes and 4 hours");
  for (const h of hours) {
    const from = minutesOf(h.from);
    const to = minutesOf(h.to);
    if (!Number.isInteger(h.day) || h.day < 0 || h.day > 6) out.push("That isn't a day of the week");
    else if (from === undefined || to === undefined) out.push("Times look like 17:00");
    else if (to <= from) out.push("Each day has to close after it opens");
  }
  return out;
}

export type Slot = { start: string; end: string };

/**
 * The next open visit times: inside the weekly hours, one visit long, not
 * overlapping a visit already booked, starting no sooner than 18 hours from
 * now and no later than two weeks out. Earliest first.
 */
export function openSlots(opts: {
  hours: OpenHours[];
  visitMinutes: number;
  timezone: string;
  booked: Array<{ start: string; end: string }>;
  now: number;
  minLeadHours?: number;
  days?: number;
  limit?: number;
}): Slot[] {
  const { hours, visitMinutes, timezone, now } = opts;
  if (!(visitMinutes > 0)) return [];
  const earliest = now + (opts.minLeadHours ?? MIN_LEAD_HOURS) * HOUR;
  const days = opts.days ?? LOOK_AHEAD_DAYS;
  const latest = now + days * 24 * HOUR;
  const taken = opts.booked.map((b) => [Date.parse(b.start), Date.parse(b.end)] as const);
  const today = wallClock(new Date(now), timezone);
  const out: Slot[] = [];
  for (let d = 0; d <= days; d++) {
    // The calendar day, d days on from today where the business is.
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + d));
    const dayHours = hours.filter((h) => h.day === date.getUTCDay()).sort((a, b) => a.from.localeCompare(b.from));
    for (const h of dayHours) {
      const from = minutesOf(h.from);
      const to = minutesOf(h.to);
      if (from === undefined || to === undefined) continue;
      for (let at = from; at + visitMinutes <= to; at += visitMinutes) {
        const start = atWallClock({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: Math.floor(at / 60), minute: at % 60 }, timezone).getTime();
        const end = start + visitMinutes * MINUTE;
        if (start < earliest || start > latest) continue;
        if (taken.some(([s, e]) => start < e && s < end)) continue;
        out.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
      }
    }
  }
  out.sort((a, b) => a.start.localeCompare(b.start));
  return opts.limit ? out.slice(0, opts.limit) : out;
}

// ---- When a message may go out ----

/** Messages to homeowners go out from 8am to 8pm where the business is. */
export const SEND_FROM = 8;
export const SEND_UNTIL = 20;

export function canSendAt(at: Date, timezone: string): boolean {
  const { hour } = wallClock(at, timezone);
  return hour >= SEND_FROM && hour < SEND_UNTIL;
}

/** `at`, or 8am the next allowed morning when `at` is outside 8am to 8pm. */
export function nextAllowed(at: Date, timezone: string): Date {
  if (canSendAt(at, timezone)) return at;
  const now = wallClock(at, timezone);
  // Before 8am: this morning. After 8pm: tomorrow morning.
  const day = new Date(Date.UTC(now.year, now.month - 1, now.day + (now.hour < SEND_FROM ? 0 : 1)));
  return atWallClock({ year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: SEND_FROM, minute: 0 }, timezone);
}

/** 9am the day before a visit, for its reminder. */
export function dayBeforeMorning(visitStart: Date, timezone: string): Date {
  const day = wallClock(visitStart, timezone);
  const prev = new Date(Date.UTC(day.year, day.month - 1, day.day - 1));
  return atWallClock({ year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1, day: prev.getUTCDate(), hour: 9, minute: 0 }, timezone);
}

// ---- Silence ----

/**
 * How long a homeowner is left quiet before each follow-up (4 hours, a day,
 * three days after our last message), then how long after the third before
 * the conversation is closed as "no reply".
 */
export const NUDGE_LADDER = [4 * HOUR, 24 * HOUR, 72 * HOUR];
export const MAX_NUDGES = NUDGE_LADDER.length;
export const CLOSE_AFTER_LAST_NUDGE = 72 * HOUR;

// ---- Words ----

/** Whether an email reply is asking us to stop: "unsubscribe", "stop", "remove me" as the message or its first line. */
export function emailStopWord(text: string): boolean {
  const first = (text.trim().split("\n")[0] ?? "").trim().replace(/[.!]+$/, "").toLowerCase();
  return /^(unsubscribe|stop|stop emailing me|stop emails|remove me|opt out|optout)$/.test(first);
}

/** Whether a reply says it comes from a person. The assistant never says so; a reply that does isn't sent. */
export function claimsHuman(text: string): boolean {
  return /\b(i am|i'm|this is) (a |an )?(real |actual )?(person|human|live agent)\b/i.test(text) || /\bnot (a |an )?(bot|robot|ai|assistant)\b/i.test(text);
}

/** "Sat, Nov 14 at 10:00 AM" where the business is. */
export function spokenTime(at: Date, timezone: string): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric" }).format(at);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(at);
  return `${day} at ${time}`;
}

export type ThreadStatus = "active" | "booked" | "handed_off" | "opted_out" | "closed";

/** Where a conversation stands, in words staff read at a glance. */
export function stateInWords(
  thread: { status: ThreadStatus; paused?: boolean; handoffReason?: string; closedReason?: string; messages?: number },
  visit: { start: string } | null,
  timezone: string,
): string {
  const booked = visit ? `Visit booked ${spokenTime(new Date(visit.start), timezone)}` : null;
  if (thread.status === "opted_out") return "They asked us to stop. Nothing more will be sent.";
  if (thread.status === "handed_off") return `Handed to you: ${thread.handoffReason ?? "the assistant stopped"}${booked ? `. ${booked}` : ""}`;
  if (thread.status === "closed") return `Closed: ${thread.closedReason ?? "finished"}`;
  if (thread.paused) return `Assistant paused: you have this one${booked ? `. ${booked}` : ""}`;
  if (thread.status === "booked" && booked) return booked;
  return thread.messages ? "Assistant is talking to them" : "Assistant is about to write to them";
}
