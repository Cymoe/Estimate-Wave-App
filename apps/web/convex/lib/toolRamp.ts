// How much each mailbox in the sending tool may send a day: two weeks of warm-up alone, then a little more each week.
// Cautious numbers of our own, not the tool's. Shared with the page; no database or network here.

/** Real emails a working day, week by week from the day a mailbox joins. */
export const RAMP = [0, 0, 5, 10, 15, 20, 25, 30] as const;
/** The first week that sends real emails: where a mailbox that is warmed up already begins. */
export const FIRST_SENDING = 2;
/** Warm-up emails a day: more while that's all a mailbox does. */
export const warmupAt = (step: number) => (step < FIRST_SENDING ? 20 : 10);
/** The tool's own daily limit counts the warm-up emails too, so it is set to both together. */
export const toolLimit = (step: number) => warmupAt(step) + RAMP[step];

const WEEK_MS = 7 * 86_400_000;
/** Fewer emails than this in a week say nothing either way. */
export const ENOUGH = 20;

export type Health = { reached: number; bounced: number };
export type RampMove = { step: number; note: string } | null;

/** When the window the week's sends are judged by begins. */
export const judgedFrom = (stepAt: string, now: number) => new Date(Math.max(Date.parse(stepAt), now - WEEK_MS)).toISOString();

/**
 * Where a mailbox goes today: up a step after a week that went well, down one as soon as too many bounce, or nowhere
 * (null, or the same step with why). Held, it only ever goes down.
 */
export function nextMove(row: { step: number; stepAt: string; held?: boolean }, health: Health, now: number): RampMove {
  const { step } = row;
  const rate = health.reached ? health.bounced / health.reached : 0;
  if (step >= FIRST_SENDING && health.reached >= ENOUGH && rate > 0.05)
    return step > FIRST_SENDING ? { step: step - 1, note: `Down a step: ${health.bounced} of ${health.reached} bounced` } : { step, note: `Staying low: ${health.bounced} of ${health.reached} bounced` };
  if (row.held || step >= RAMP.length - 1 || now - Date.parse(row.stepAt) < WEEK_MS) return null;
  if (step < FIRST_SENDING) return { step: step + 1, note: "" };
  if (health.reached < ENOUGH) return { step, note: "Not enough sent this week to go up yet" };
  if (rate >= 0.03) return { step, note: `Not going up yet: ${health.bounced} of ${health.reached} bounced` };
  return { step: step + 1, note: "" };
}

/** The day a mailbox could next send more, and its step then: for one warming up, the day it starts. Nothing at the top, or while it's held. */
export function nextUp(row: { step: number; stepAt: string; held?: boolean }): { at: string; step: number } | undefined {
  if (row.held || row.step >= RAMP.length - 1) return undefined;
  const step = Math.max(row.step + 1, FIRST_SENDING);
  return { at: new Date(Date.parse(row.stepAt) + (step - row.step) * WEEK_MS).toISOString(), step };
}
