// Independent, read-only consent. Never touch send credentials or campaign state.
import { v } from "convex/values";
import { internalMutation, mutation, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { fail, nowIso } from "./lib/access";
import { authUrl, setupMissing } from "./lib/gmail";
import { connectionOwner, requireInbox } from "./lib/inboxAccess";
import { randomToken, sha256 } from "./lib/oauth";

export const REPLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

async function selected(ctx: QueryCtx, org: Id<"organizations">, user: Id<"users">) {
  const owner = await connectionOwner(ctx, org);
  if (!owner || owner._id !== user) return null;
  return ctx.db.query("mailboxes").withIndex("by_organization", q => q.eq("organizationId", org))
    .filter(q => q.eq(q.field("revokedAt"), undefined)).unique();
}

const orgArgs = { organizationId: v.id("organizations") };
export const start = mutation({
  args: orgArgs,
  handler: async (ctx, { organizationId }) => {
    const user = await requireInbox(ctx, organizationId);
    const box = await selected(ctx, organizationId, user._id);
    if (!box || setupMissing().length) fail("FORBIDDEN", "Check your existing company mailbox first.");
    const prior = await ctx.db.query("inboxGmailStates").withIndex("by_organization", q => q.eq("organizationId", organizationId)).collect();
    for (const s of prior) await ctx.db.delete(s._id);
    const state = "replies." + randomToken();
    await ctx.db.insert("inboxGmailStates", {
      organizationId, mailboxId: box._id, userId: user._id,
      stateHash: await sha256(state), expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const url = new URL(authUrl(state));
    url.searchParams.set("scope", "openid email " + REPLY_SCOPE);
    url.searchParams.set("include_granted_scopes", "false");
    url.searchParams.set("login_hint", box.email);
    return { url: url.toString() };
  },
});

// Claim once. Keep the row until the exchange finishes so disconnecting, or
// starting another connection during the redirect, invalidates an old callback.
export const claim = internalMutation({
  args: { hash: v.string() },
  handler: async (ctx, { hash }) => {
    if (!hash) return null;
    const state = await ctx.db.query("inboxGmailStates").withIndex("by_state", q => q.eq("stateHash", hash)).unique();
    if (!state) return null;
    const box = await selected(ctx, state.organizationId, state.userId);
    if (!box || box._id !== state.mailboxId || state.expiresAt <= Date.now()) {
      await ctx.db.delete(state._id);
      return null;
    }
    await ctx.db.patch(state._id, { stateHash: "" });
    return state._id;
  },
});

export const complete = internalMutation({
  args: { id: v.id("inboxGmailStates"), email: v.string(), refreshTokenEnc: v.string() },
  handler: async (ctx, { id, email, refreshTokenEnc }) => {
    const state = await ctx.db.get(id);
    if (!state || state.stateHash) return "expired";
    await ctx.db.delete(state._id);
    const { userId, organizationId, mailboxId } = state;
    const box = await selected(ctx, organizationId, userId);
    if (!box || box._id !== mailboxId || state.expiresAt <= Date.now()) return "expired";
    if (!email || box.email.toLowerCase() !== email.toLowerCase()) return "wrong";
    if (!refreshTokenEnc) return "failed";
    const old = await ctx.db.query("inboxGmailConnections").withIndex("by_organization", q => q.eq("organizationId", organizationId)).unique();
    if (old) await ctx.db.delete(old._id);
    await ctx.db.insert("inboxGmailConnections", {
      userId, organizationId, mailboxId, email: box.email.toLowerCase(), refreshTokenEnc, connectedAt: nowIso(),
    });
    return "connected";
  },
});

export const disconnect = mutation({
  args: orgArgs,
  handler: async (ctx, { organizationId }) => {
    await requireInbox(ctx, organizationId);
    const states = await ctx.db.query("inboxGmailStates").withIndex("by_organization", q => q.eq("organizationId", organizationId)).collect();
    for (const state of states) await ctx.db.delete(state._id);
    const current = await ctx.db.query("inboxGmailConnections").withIndex("by_organization", q => q.eq("organizationId", organizationId)).unique();
    // A Google grant revocation can also revoke the existing send-only connection.
    // Destroy only this feature's encrypted token. No API calls or campaign changes.
    if (current) await ctx.db.delete(current._id);
  },
});
