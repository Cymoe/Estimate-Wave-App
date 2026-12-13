// One-tap sign-in for an approved lead buyer: the approval email (and the "you haven't signed in" reminder) carry a
// link that signs that address in, with no password and no code. The link works once, for a week. Only its hash is
// kept, so nothing in the database can be used to sign in.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, mutation } from "./_generated/server";
import { nowIso } from "./lib/access";
import { claimInvites } from "./lib/organizations";
import { randomToken, sha256 } from "./lib/oauth";
import { sendEmail, siteUrl } from "./delivery";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a link works. */
export const LINK_DAYS = 7;
/** How many new links one address can ask for in a day from the "expired" page. */
export const RESENDS_A_DAY = 3;

const linkFor = (token: string, site = siteUrl()) => `${site}/enter?t=${encodeURIComponent(token)}&next=%2Fleads`;

/** A fresh link for an address. The address must already be one we chose to write to (an approved applicant). */
export const create = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<string> => {
    const token = randomToken();
    const now = Date.now();
    await ctx.db.insert("signInLinks", {
      tokenHash: await sha256(token),
      email: email.trim().toLowerCase(),
      expiresAt: new Date(now + LINK_DAYS * DAY_MS).toISOString(),
      createdAt: new Date(now).toISOString(),
    });
    return linkFor(token);
  },
});

/** Uses a link up: the address it signs in, or null for one that is unknown, used or expired. */
export const redeem = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<string | null> => {
    const tokenHash = await sha256(token);
    const row = await ctx.db
      .query("signInLinks")
      .withIndex("by_token", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (row === null || row.usedAt !== undefined || row.expiresAt <= nowIso()) return null;
    await ctx.db.patch(row._id, { usedAt: nowIso() });
    return row.email;
  },
});

/** After the link signed someone in: their waiting company becomes theirs, as after a code or Google sign-in. */
export const finish = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    await claimInvites(ctx, userId as Id<"users">);
  },
});

/**
 * "Email me a new link", from a link that is used or expired. A new one goes to the same address, a few times a day
 * at most. The answer is the same whatever the token, so it says nothing about which links or addresses exist.
 */
export const resend = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const tokenHash = await sha256(token);
    const row = await ctx.db
      .query("signInLinks")
      .withIndex("by_token", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (row !== null) {
      const since = new Date(Date.now() - DAY_MS).toISOString();
      const recent = (
        await ctx.db
          .query("signInLinks")
          .withIndex("by_email", (q) => q.eq("email", row.email).gte("createdAt", since))
          .take(RESENDS_A_DAY + 5)
      ).filter((l) => l.resent);
      if (recent.length < RESENDS_A_DAY) await ctx.scheduler.runAfter(0, internal.signInLinks.sendNew, { email: row.email });
    }
    return { sent: true as const };
  },
});

export const createResent = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<string> => {
    const token = randomToken();
    const now = Date.now();
    await ctx.db.insert("signInLinks", {
      tokenHash: await sha256(token),
      email,
      expiresAt: new Date(now + LINK_DAYS * DAY_MS).toISOString(),
      createdAt: new Date(now).toISOString(),
      resent: true,
    });
    return linkFor(token);
  },
});

/** The email a new link goes out in. */
export const sendNew = internalAction({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const link: string = await ctx.runMutation(internal.signInLinks.createResent, { email });
    const lines = ["Here is a new sign-in link for Webb Leads.", `Tap it and you're in, with no password. It works once, for ${LINK_DAYS} days.`];
    return await sendEmail([email], {
      subject: "Your Webb Leads sign-in link",
      text: [...lines, link, "If you did not ask for it, ignore this email."].join("\n\n"),
      html: `<div style="font-family:sans-serif;font-size:15px;line-height:1.5">${lines.map((l) => `<p style="margin:0 0 10px">${l}</p>`).join("")}<p style="margin:14px 0"><a href="${link}" style="display:inline-block;padding:10px 16px;background:#336699;color:#fff;text-decoration:none;border-radius:4px">Sign in</a></p><p style="color:#666">If you did not ask for it, ignore this email.</p></div>`,
    });
  },
});
