import { v } from "convex/values";
import { textVia } from "./lib/keys";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalQuery, type MutationCtx } from "./_generated/server";
import { sendEmail, siteUrl } from "./delivery";
import { emailAuth } from "./leadAgent/email";

/**
 * Things that need a person at Webb Leads, by email, the moment they happen:
 * a lead to confirm, a company that has not said "Got it", an alert that
 * failed to send, a webhook hit that was turned away. One short email each,
 * to the owner and staff, with a link to the tab where the work is. Sent
 * through Resend like the lead alerts; skipped quietly without a key.
 */

/** Everyone who runs Ops: the owner and staff with an email. */
export const staffEmails = internalQuery({
  args: {},
  handler: async (ctx) => {
    const users = await ctx.db.query("users").take(5000);
    return [...new Set(users.filter((u) => u.role === "super_admin" || u.role === "staff").map((u) => u.email).filter((e): e is string => Boolean(e)))];
  },
});

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The owner's own mobile, for the few notices that are also texted (a lead
 * of ours, a visit booked, moved or cancelled). It is the number the owner
 * saved for themselves in Company settings → Notifications (users.mobile):
 * nothing is guessed, and with none saved no text goes. This is the one
 * place that decides who is texted.
 */
export const ownerMobiles = internalQuery({
  args: {},
  handler: async (ctx) => {
    const users = await ctx.db.query("users").take(5000);
    return [...new Set(users.filter((u) => u.role === "super_admin").map((u) => u.mobile).filter((m): m is string => Boolean(m)))];
  },
});

/** A text is kept to a few lines: the email carries the rest. */
const TEXT_CHARS = 480;

export const send = internalAction({
  // `text`: also texted to the owner's own mobile, when texting is set up (see ownerMobiles).
  args: { subject: v.string(), lines: v.array(v.string()), path: v.string(), text: v.optional(v.string()) },
  handler: async (ctx, { subject, lines, path, text: sms }) => {
    // Never in test mode (LEAD_SMS_MODE=simulate), where no real text goes to anyone. Without Twilio set up it is
    // skipped quietly, as the email is without a key.
    if (sms && process.env.LEAD_SMS_MODE !== "simulate") {
      for (const mobile of await ctx.runQuery(internal.notify.ownerMobiles, {})) await textVia(ctx, mobile, sms.slice(0, TEXT_CHARS));
    }
    const to = await ctx.runQuery(internal.notify.staffEmails, {});
    if (to.length === 0) return { status: "skipped" as const, error: "Nobody on staff has an email" };
    const link = `${siteUrl()}${path}`;
    const text = [...lines, "", link].join("\n");
    const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#111">
${lines.map((l) => `<p style="margin:0 0 8px">${esc(l)}</p>`).join("\n")}
<p style="margin:12px 0"><a href="${link}" style="display:inline-block;padding:10px 16px;background:#336699;color:#fff;text-decoration:none;border-radius:4px">Open Ops</a></p>
</div>`;
    // The deployment's email key, or the one the owner saved in the Lead assistant panel.
    return await sendEmail(to, { subject: `Webb Leads Ops: ${subject}`, text, html }, (await emailAuth(ctx)) ?? undefined);
  },
});

/** Queues one email to staff from inside a mutation; the send happens after the write commits. */
export async function tellStaff(ctx: MutationCtx, subject: string, lines: string[], path: string): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.notify.send, { subject, lines, path });
}

/**
 * The same email to staff, and the same words as a text to the owner's own
 * phone: for what the owner acts on himself (a lead of ours, a visit).
 * `lines` should say everything, so nothing has to be opened to act on it.
 */
export async function tellOwner(ctx: MutationCtx, subject: string, lines: string[], path: string): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.notify.send, { subject, lines, path, text: [subject, ...lines].join("\n") });
}

/** Who hears about money at a company: its own email and its owners' and admins'. */
export const companyEmails = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const organization = await ctx.db.get(organizationId);
    if (!organization || organization.isSample) return [];
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .take(50);
    const people = await Promise.all(memberships.filter((m) => m.role !== "member").map((m) => ctx.db.get(m.userId)));
    return [...new Set([organization.email, ...people.map((p) => p?.email)].filter((e): e is string => Boolean(e)))];
  },
});

/** One short email to a company (not to staff), with a button to the page that fixes it. */
export const company = internalAction({
  args: { organizationId: v.id("organizations"), subject: v.string(), lines: v.array(v.string()), path: v.string(), button: v.string() },
  handler: async (ctx, { organizationId, subject, lines, path, button }) => {
    const to = await ctx.runQuery(internal.notify.companyEmails, { organizationId });
    if (to.length === 0) return { status: "skipped" as const, error: "The company has no email" };
    const link = `${siteUrl()}${path}`;
    const text = [...lines, "", `${button}: ${link}`].join("\n");
    const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#111">
${lines.map((l) => `<p style="margin:0 0 8px">${esc(l)}</p>`).join("\n")}
<p style="margin:12px 0"><a href="${link}" style="display:inline-block;padding:10px 16px;background:#336699;color:#fff;text-decoration:none;border-radius:4px">${esc(button)}</a></p>
</div>`;
    // To other companies, under the platform's own name: only the deployment's email setup is used here, never the
    // sender saved in the Lead assistant panel (that one is the painting business's, and they must not see it).
    return await sendEmail(to, { subject: `Webb Leads: ${subject}`, text, html });
  },
});

/** Queues one email to a company from inside a mutation. */
export async function tellCompany(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  message: { subject: string; lines: string[]; path: string; button: string },
): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.notify.company, { organizationId, ...message });
}
