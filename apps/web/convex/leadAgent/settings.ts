// The lead assistant's switches and open hours: one row, read by everything
// that might send. With no row saved, the assistant is off and texting is off.

import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internalQuery, mutation, query } from "../_generated/server";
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
 * Where email stands, for the panel and the checks below: whether a key is
 * set and where it comes from (for the key and sender, what was typed into
 * the app wins over the deployment's), the sender, and whether replies can come back.
 * Never the key or the reply secret: only that each is set, and its last four.
 */
export function emailStatus(row: Doc<"leadAgentSettings"> | null | undefined) {
  const envKey = Boolean(process.env.RESEND_API_KEY);
  const keySet = envKey || Boolean(row?.emailKeyEnc);
  const replyDomain = process.env.REPLY_DOMAIN || row?.replyDomain || null;
  const replySecretSet = Boolean(process.env.RESEND_WEBHOOK_SECRET || row?.replySecretEnc);
  return {
    keySet,
    // The deployment's key is never shown, not even its end.
    // The key and sender saved here win: the deployment's are Webb Leads' own (leadAgent/email.ts emailAuth).
    keyLast4: row?.emailKeyEnc ? (row?.emailKeyLast4 ?? null) : null,
    keyFrom: row?.emailKeyEnc ? ("app" as const) : envKey ? ("deployment" as const) : null,
    from: row?.emailFrom || process.env.RESEND_FROM || null,
    fromFrom: row?.emailFrom ? ("app" as const) : process.env.RESEND_FROM ? ("deployment" as const) : null,
    replyDomain,
    replyDomainFrom: process.env.REPLY_DOMAIN ? ("deployment" as const) : row?.replyDomain ? ("app" as const) : null,
    replySecretSet,
    replySecretLast4: process.env.RESEND_WEBHOOK_SECRET ? null : (row?.replySecretLast4 ?? null),
    replySecretFrom: process.env.RESEND_WEBHOOK_SECRET ? ("deployment" as const) : row?.replySecretEnc ? ("app" as const) : null,
    canSend: keySet,
    // A reply is read back from the email service with the same key, so receiving needs all three.
    canReceive: keySet && Boolean(replyDomain) && replySecretSet,
    // The web address the email service sends replies to (lib/emailRoutes.ts), for the owner to copy into it.
    inboundUrl: process.env.CONVEX_SITE_URL ? `${process.env.CONVEX_SITE_URL.replace(/\/$/, "")}/email/inbound` : null,
  };
}
export type EmailStatus = ReturnType<typeof emailStatus>;

const textingReady = () => simulating() || Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);

/**
 * Whether the assistant has at least one way to both write to a homeowner
 * and hear back: texting switched on and set up, or email switched on with
 * a key and replies set up. Without one it must not be turned on.
 */
export function canTalk(s: Settings, email: EmailStatus): boolean {
  return (s.smsEnabled && textingReady()) || (s.emailEnabled && email.canSend && email.canReceive);
}

/**
 * What is and isn't set up, in plain words, so the owner knows before
 * turning anything on. Only whether each thing is set: never a value.
 */
function setupNotes(s: Settings, email: EmailStatus): string[] {
  const notes: string[] = [];
  if (!process.env.ANTHROPIC_API_KEY) notes.push("The assistant can't write yet: its AI key isn't set up.");
  if (s.emailEnabled && !email.canSend) notes.push("Email isn't set up yet, so no emails will go out.");
  if (s.emailEnabled && email.canSend && !email.canReceive)
    notes.push("Emails will go out, but replies by email aren't set up yet, so the assistant won't see a homeowner's answer to an email.");
  if (s.smsEnabled && !textingReady()) notes.push("Texting isn't set up yet, so no texts will go out.");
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
    const email = emailStatus((await ctx.db.query("leadAgentSettings").take(1))[0]);
    const canEdit = user.role === "super_admin";
    const own = s.ownOrganizationId ? await ctx.db.get(s.ownOrganizationId) : null;
    const notes = setupNotes(s, email);
    if (!own || !own.isActive) notes.push("No company of your own is chosen yet, so a lead you keep, and a visit the assistant books, has no Leads list to go into.");
    // The real companies to choose our own from (demo ones aside), for the owner only.
    const companies = canEdit
      ? (await ctx.db.query("organizations").take(500)).filter((o) => o.isActive && !o.isSample).map((o) => ({ id: o._id, name: o.name })).sort((a, b) => a.name.localeCompare(b.name))
      : [];
    return { ...s, email, ownCompany: own && own.isActive ? { id: own._id, name: own.name } : null, companies, notes, canEdit };
  },
});

/**
 * Where the Dispatcher stands, for a cloud session to check before a test: its switches, what isn't set up
 * (the panel's own notes), and how much it has done. Only whether each thing is set: never a key, a number or a name.
 */
export const status = internalQuery({
  args: {},
  handler: async (ctx) => {
    const s = await readSettings(ctx);
    const email = emailStatus((await ctx.db.query("leadAgentSettings").take(1))[0]);
    const own = s.ownOrganizationId ? await ctx.db.get(s.ownOrganizationId) : null;
    const threads = await ctx.db.query("leadThreads").order("desc").take(200);
    const messages = await ctx.db.query("leadMessages").order("desc").take(200);
    const byStatus: Record<string, number> = {};
    for (const t of threads) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
    return {
      on: s.enabled,
      onSince: s.enabledAt ?? null,
      texting: { switchedOn: s.smsEnabled, ready: textingReady(), testMode: simulating() },
      email: { switchedOn: s.emailEnabled, canSend: email.canSend, canReceive: email.canReceive },
      aiKey: Boolean(process.env.ANTHROPIC_API_KEY),
      ownCompanyChosen: Boolean(own && own.isActive),
      canTalk: canTalk(s, email),
      openDays: s.hours.length,
      notes: setupNotes(s, email),
      conversations: byStatus,
      lastMessages: messages.slice(0, 5).map((m) => ({ at: m.at, direction: m.direction, channel: m.channel, failed: Boolean(m.error) })),
      failedOfLast200: messages.filter((m) => m.error).length,
    };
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
    // It is never turned on with no way to write to a homeowner and hear back: it would take leads and say nothing.
    if (next.enabled && !before.enabled && !canTalk(next, emailStatus(row)))
      fail("INVALID", "The assistant can't be turned on yet: it has no way to write to a homeowner and hear back. Set up email with replies, or texting, first.");
    // Turning it on stamps the moment: only leads that arrive after it are ever written to.
    if (next.enabled && !before.enabled) next.enabledAt = now;
    const doc = { ...next, updatedAt: now };
    // A patch, not a replace: the row also holds the email setup (leadAgent/email.ts), which a change here must
    // keep. Every field of `next` is named (undefined where empty), so one taken away is still removed.
    if (row) await ctx.db.patch(row._id, doc);
    else await ctx.db.insert("leadAgentSettings", doc);
    return null;
  },
});
