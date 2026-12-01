// The lead assistant's switches and open hours: one row, read by everything
// that might send. With no row saved, the assistant is off and texting is off.

import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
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
  /** Our own company: the leads we keep go into its Leads. */
  ownOrganizationId?: Id<"organizations">;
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
  return { enabled: row.enabled, enabledAt: row.enabledAt, smsEnabled: row.smsEnabled, emailEnabled: row.emailEnabled, ownOrganizationId: row.ownOrganizationId, hours: row.hours, visitMinutes: row.visitMinutes, timezone: row.timezone };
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
    const canEdit = user.role === "super_admin";
    const own = s.ownOrganizationId ? await ctx.db.get(s.ownOrganizationId) : null;
    const notes = setupNotes(s);
    if (!own || !own.isActive) notes.push("No company of your own is chosen yet, so a lead you keep, and a visit the assistant books, has no Leads list to go into.");
    // The real companies to choose our own from (demo ones aside), for the owner only.
    const companies = canEdit
      ? (await ctx.db.query("organizations").take(500)).filter((o) => o.isActive && !o.isSample).map((o) => ({ id: o._id, name: o.name })).sort((a, b) => a.name.localeCompare(b.name))
      : [];
    return { ...s, ownCompany: own && own.isActive ? { id: own._id, name: own.name } : null, companies, notes, canEdit };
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
    // Our own company; null to choose none.
    ownOrganizationId: v.optional(v.union(v.id("organizations"), v.null())),
  },
  handler: async (ctx, args) => {
    await requireSuperAdmin(ctx);
    if (args.ownOrganizationId) {
      const org = await ctx.db.get(args.ownOrganizationId);
      if (!org || !org.isActive || org.isSample) fail("INVALID", "Choose one of your real companies");
    }
    const row = (await ctx.db.query("leadAgentSettings").take(1))[0];
    const before = await readSettings(ctx);
    const next: Settings = {
      ...before,
      ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
      ...(args.smsEnabled !== undefined ? { smsEnabled: args.smsEnabled } : {}),
      ...(args.emailEnabled !== undefined ? { emailEnabled: args.emailEnabled } : {}),
      ...(args.hours !== undefined ? { hours: args.hours.map((h) => ({ day: h.day, from: h.from.trim(), to: h.to.trim() })) } : {}),
      ...(args.visitMinutes !== undefined ? { visitMinutes: args.visitMinutes } : {}),
      ...(args.ownOrganizationId !== undefined ? { ownOrganizationId: args.ownOrganizationId ?? undefined } : {}),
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
