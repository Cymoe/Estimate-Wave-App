// The lead assistant's switches and open hours: one row, read by everything
// that might send. With no row saved, the assistant is off and texting is off.

import { v } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { mutation, query } from "../_generated/server";
import { fail, nowIso, requireStaff, requireSuperAdmin } from "../lib/access";
import { DEFAULT_HOURS, DEFAULT_TIMEZONE, DEFAULT_VISIT_MINUTES, hoursProblems, type OpenHours } from "../lib/leadAgent";
import { openHours } from "./tables";

export type Settings = {
  enabled: boolean;
  enabledAt?: string;
  smsEnabled: boolean;
  emailEnabled: boolean;
  hours: OpenHours[];
  visitMinutes: number;
  timezone: string;
};

/** What applies until the owner saves anything: off, texting off, email on, the starting hours. */
export const DEFAULTS: Settings = {
  enabled: false,
  smsEnabled: false,
  emailEnabled: true,
  hours: DEFAULT_HOURS,
  visitMinutes: DEFAULT_VISIT_MINUTES,
  timezone: DEFAULT_TIMEZONE,
};

export async function readSettings(ctx: QueryCtx | MutationCtx): Promise<Settings> {
  const row = (await ctx.db.query("leadAgentSettings").take(1))[0];
  if (!row) return DEFAULTS;
  return { enabled: row.enabled, enabledAt: row.enabledAt, smsEnabled: row.smsEnabled, emailEnabled: row.emailEnabled, hours: row.hours, visitMinutes: row.visitMinutes, timezone: row.timezone };
}

/** Whether texts are logged instead of sent (a dev deployment, the tests): LEAD_SMS_MODE=simulate. */
export const simulating = () => process.env.LEAD_SMS_MODE === "simulate";

/**
 * What is and isn't set up on the deployment, in plain words, so the owner
 * knows before turning anything on. Only whether each thing is set: never a value.
 */
function setupNotes(s: Settings): string[] {
  const notes: string[] = [];
  if (!process.env.ANTHROPIC_API_KEY) notes.push("The assistant can't write yet: its AI key isn't set up.");
  if (s.emailEnabled && !process.env.RESEND_API_KEY) notes.push("Email isn't set up yet, so no emails will go out.");
  if (s.emailEnabled && process.env.RESEND_API_KEY && !(process.env.REPLY_DOMAIN && process.env.RESEND_WEBHOOK_SECRET))
    notes.push("Emails will go out, but replies by email aren't set up yet, so the assistant won't see a homeowner's answer to an email.");
  if (s.smsEnabled && !simulating() && !(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM)) notes.push("Texting isn't set up yet, so no texts will go out.");
  if (s.smsEnabled && simulating()) notes.push("Texts are being written down, not sent (test mode).");
  if (!s.smsEnabled && !s.emailEnabled) notes.push("Texting and email are both off, so the assistant has no way to write to anyone.");
  return notes;
}

/** The settings as the Lead assistant panel shows them. Staff can look; only the owner changes them. */
export const get = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireStaff(ctx);
    const s = await readSettings(ctx);
    return { ...s, notes: setupNotes(s), canEdit: user.role === "super_admin" };
  },
});

/** The owner changes a switch, the open hours or the visit length. Only what is given changes. */
export const save = mutation({
  args: {
    enabled: v.optional(v.boolean()),
    smsEnabled: v.optional(v.boolean()),
    emailEnabled: v.optional(v.boolean()),
    hours: v.optional(openHours),
    visitMinutes: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireSuperAdmin(ctx);
    const row = (await ctx.db.query("leadAgentSettings").take(1))[0];
    const before = await readSettings(ctx);
    const next: Settings = {
      ...before,
      ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
      ...(args.smsEnabled !== undefined ? { smsEnabled: args.smsEnabled } : {}),
      ...(args.emailEnabled !== undefined ? { emailEnabled: args.emailEnabled } : {}),
      ...(args.hours !== undefined ? { hours: args.hours.map((h) => ({ day: h.day, from: h.from.trim(), to: h.to.trim() })) } : {}),
      ...(args.visitMinutes !== undefined ? { visitMinutes: args.visitMinutes } : {}),
    };
    const problems = hoursProblems(next.hours, next.visitMinutes);
    if (problems.length) fail("INVALID", problems[0]);
    const now = nowIso();
    // Turning it on stamps the moment: only leads that arrive after it are ever written to.
    if (next.enabled && !before.enabled) next.enabledAt = now;
    const doc = { ...next, updatedAt: now };
    if (row) await ctx.db.replace(row._id, doc);
    else await ctx.db.insert("leadAgentSettings", doc);
    return null;
  },
});
