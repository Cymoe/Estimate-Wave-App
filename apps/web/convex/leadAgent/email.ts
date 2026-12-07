// Email setup, typed into the Lead assistant panel instead of the deployment:
// the email service's key (Resend), who emails come from, and what lets
// replies come back. The key and the reply secret are sealed before they are
// stored (lib/secretBox.ts) and never leave the server again: no query
// returns them, only whether each is set and its last four characters.
//
// The deployment's own settings (RESEND_API_KEY, RESEND_FROM, REPLY_DOMAIN,
// RESEND_WEBHOOK_SECRET) still win where they are set, so nothing changes
// for a deployment already set up that way.

import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import { action, internalMutation, internalQuery, mutation } from "../_generated/server";
import { fail, nowIso, requireSuperAdmin } from "../lib/access";
import { sendEmail } from "../lib/email";
import { hasKey, open as openSealed, seal } from "../lib/secretBox";
import { consumerBrand } from "../lib/support";
import { DEFAULTS } from "./settings";

/** What sendEmail needs in place of the deployment's own key and sender. */
export type EmailAuth = { key: string; from?: string };

/** The stored email setup, the key and the secret still sealed. Internal: never returned to a browser. */
export const sealed = internalQuery({
  args: {},
  handler: async (ctx) => {
    const row = (await ctx.db.query("leadAgentSettings").take(1))[0];
    return { emailKeyEnc: row?.emailKeyEnc ?? null, emailFrom: row?.emailFrom ?? null, replyDomain: row?.replyDomain ?? null, replySecretEnc: row?.replySecretEnc ?? null };
  },
});

/**
 * The key and sender the Dispatcher's emails go out with: what the owner saved
 * in the app (the company's own domain, e.g. goodfitpainting.com) first, else
 * the deployment's. The deployment's RESEND_API_KEY and RESEND_FROM are Webb
 * Leads' own (sign-in codes, applications, lead alerts), so they must never
 * replace the company's sender. Null when there is no key anywhere.
 */
export async function emailAuth(ctx: Pick<ActionCtx, "runQuery">): Promise<EmailAuth | null> {
  const envKey = process.env.RESEND_API_KEY;
  const envFrom = process.env.RESEND_FROM;
  const saved = await ctx.runQuery(internal.leadAgent.email.sealed, {});
  if (saved.emailKeyEnc) return { key: await openSealed(saved.emailKeyEnc), from: saved.emailFrom || envFrom || undefined };
  if (!envKey) return null;
  return { key: envKey, from: saved.emailFrom || envFrom || undefined };
}

/** What lets replies come back: the domain reply addresses are on, and the secret the email service signs with. The deployment's first, else the app's. */
export async function replySetup(ctx: Pick<ActionCtx, "runQuery">): Promise<{ domain?: string; secret?: string }> {
  const envDomain = process.env.REPLY_DOMAIN;
  const envSecret = process.env.RESEND_WEBHOOK_SECRET;
  if (envDomain && envSecret) return { domain: envDomain, secret: envSecret };
  const saved = await ctx.runQuery(internal.leadAgent.email.sealed, {});
  return {
    domain: envDomain || saved.replyDomain || undefined,
    secret: envSecret || (saved.replySecretEnc ? await openSealed(saved.replySecretEnc) : undefined),
  };
}

/** Only the owner sets up email. Gives back their own address, for the test email. */
export const owner = internalQuery({
  args: {},
  handler: async (ctx) => ({ email: (await requireSuperAdmin(ctx)).email ?? null }),
});

type Stored = Partial<Record<"emailKeyEnc" | "emailKeyLast4" | "emailFrom" | "replyDomain" | "replySecretEnc" | "replySecretLast4", string | null>>;

/** Writes the fields given onto the settings row (null takes one away), making the row when there is none yet. */
async function put(ctx: MutationCtx, args: Stored) {
  const fields = Object.fromEntries(Object.entries(args).map(([k, val]) => [k, val ?? undefined]));
  const row = (await ctx.db.query("leadAgentSettings").take(1))[0];
  if (row) await ctx.db.patch(row._id, { ...fields, updatedAt: nowIso() });
  else await ctx.db.insert("leadAgentSettings", { ...DEFAULTS, ...fields, updatedAt: nowIso() });
}

/** The sealed key or secret an action has just made, written down. */
export const store = internalMutation({
  args: {
    emailKeyEnc: v.optional(v.string()),
    emailKeyLast4: v.optional(v.string()),
    replySecretEnc: v.optional(v.string()),
    replySecretLast4: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await put(ctx, args);
    return null;
  },
});

/** A pasted key or secret, tidied: no spaces around it, no "Bearer " in front. */
const tidy = (pasted: string) => pasted.trim().replace(/^Bearer\s+/i, "");

function needSealing() {
  if (!hasKey()) fail("INVALID", "Keys can't be stored safely on this app yet (its storage lock isn't set up). Nothing was saved.");
}

/**
 * The owner pastes the email key: it is sealed and stored, and only its last
 * four characters are ever shown. It isn't tried here (a key that may only
 * send can't be checked without sending): "Send me a test" does that.
 */
export const saveKey = action({
  args: { key: v.string() },
  handler: async (ctx, { key }): Promise<{ last4: string }> => {
    await ctx.runQuery(internal.leadAgent.email.owner, {});
    const clean = tidy(key);
    if (clean.length < 12 || clean.length > 300 || /\s/.test(clean)) fail("INVALID", "That doesn't look like an email key. Copy the whole key and paste it again.");
    needSealing();
    await ctx.runMutation(internal.leadAgent.email.store, { emailKeyEnc: await seal(clean), emailKeyLast4: clean.slice(-4) });
    return { last4: clean.slice(-4) };
  },
});

/** The owner pastes the reply secret (the email service's signing secret for replies): sealed and stored like the key. */
export const saveReplySecret = action({
  args: { secret: v.string() },
  handler: async (ctx, { secret }): Promise<{ last4: string }> => {
    await ctx.runQuery(internal.leadAgent.email.owner, {});
    const clean = tidy(secret);
    // It is base64 after an optional "whsec_": anything else could never check a reply.
    if (clean.length < 12 || clean.length > 300 || !/^(whsec_)?[A-Za-z0-9+/_=-]+$/.test(clean)) fail("INVALID", "That doesn't look like a reply secret. Copy the whole secret and paste it again.");
    needSealing();
    await ctx.runMutation(internal.leadAgent.email.store, { replySecretEnc: await seal(clean), replySecretLast4: clean.slice(-4) });
    return { last4: clean.slice(-4) };
  },
});

/** Who emails come from: "GoodFit Painting <hello@goodfitpainting.com>", or just the address. Empty takes it away. */
export const saveSender = mutation({
  args: { from: v.string() },
  handler: async (ctx, { from }) => {
    await requireSuperAdmin(ctx);
    const clean = from.trim().replace(/\s+/g, " ");
    if (clean && !/^([^<>@]+ )?<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>$|^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(clean))
      fail("INVALID", 'A sender address looks like "GoodFit Painting <hello@goodfitpainting.com>" or just hello@goodfitpainting.com');
    await put(ctx, { emailFrom: clean || null });
    return null;
  },
});

/** The domain replies come back to, e.g. "reply.goodfitpainting.com". Empty takes it away. */
export const saveReplyDomain = mutation({
  args: { domain: v.string() },
  handler: async (ctx, { domain }) => {
    await requireSuperAdmin(ctx);
    const clean = domain.trim().toLowerCase().replace(/^@/, "");
    if (clean && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(clean)) fail("INVALID", 'A reply domain looks like "reply.goodfitpainting.com": no @, no spaces');
    await put(ctx, { replyDomain: clean || null });
    return null;
  },
});

/** Takes the saved email key away. */
export const removeKey = mutation({
  args: {},
  handler: async (ctx) => {
    await requireSuperAdmin(ctx);
    await put(ctx, { emailKeyEnc: null, emailKeyLast4: null });
    return null;
  },
});

/** Takes the saved reply secret away. */
export const removeReplySecret = mutation({
  args: {},
  handler: async (ctx) => {
    await requireSuperAdmin(ctx);
    await put(ctx, { replySecretEnc: null, replySecretLast4: null });
    return null;
  },
});

export type TestResult = { status: "sent"; to: string } | { status: "failed"; to: string; error: string } | { status: "no_key" } | { status: "no_address" };

/**
 * One short email to the owner's own address, with the key and sender emails
 * really go out with, so "is email working?" has an answer: sent, or the
 * email service's own reason it wasn't.
 */
export const sendTest = action({
  args: {},
  handler: async (ctx): Promise<TestResult> => {
    const { email: to } = await ctx.runQuery(internal.leadAgent.email.owner, {});
    if (!to) return { status: "no_address" };
    const auth = await emailAuth(ctx);
    if (!auth) return { status: "no_key" };
    const line = `This is a test from ${consumerBrand()}'s lead assistant. If you are reading it, email is set up and going out.`;
    const r = await sendEmail([to], { subject: "Test email: it works", text: line, html: `<p style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;color:#111">${line}</p>` }, auth);
    return r.status === "sent" ? { status: "sent", to } : { status: "failed", to, error: r.error ?? "The email service gave no reason" };
  },
});
