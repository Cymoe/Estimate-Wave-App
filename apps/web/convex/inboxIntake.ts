import { v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { connectionOwner, enabledFor } from "./lib/inboxAccess";
import { recordIncoming } from "./lib/inboxEvents";
import { separateLine, setupOrigin } from "./lib/inboxPhone";
import { lineConfigured } from "./lib/inboxLine";

// Both the initial signature check and the write must still point at the
// exact connected number, owner, mailbox and organization at execution time.
async function managedLine(ctx: QueryCtx) {
  const org = ctx.db.normalizeId("organizations", process.env.OUTREACH_INBOX_ORG_ID || "");
  if (!org) return null;
  const line = await ctx.db.query("inboxPhoneConnections").withIndex("by_organization", q => q.eq("organizationId", org)).unique();
  if (!line || line.status !== "connected" || line.origin !== setupOrigin() || !separateLine(line)) return null;
  const owner = await connectionOwner(ctx, org);
  return owner && owner._id === line.userId ? line : null;
}

export const line = internalQuery({
  args: {},
  handler: async ctx => {
    const row = await managedLine(ctx);
    if (!row) return null;
    const { organizationId, number, forwardTo, origin, accountSid, tokenEnc, _id: connectionId } = row;
    return { organizationId, number, forwardTo, origin, accountSid, tokenEnc, connectionId };
  },
});

// Private to the signed hooks. The web app cannot inject a provider activity or
// choose a tenant. Ingestion and provider ID deduplication share one transaction.
export const receive = internalMutation({
  args: {
    organizationId: v.string(),
    connectionId: v.optional(v.id("inboxPhoneConnections")),
    providerId: v.string(),
    phone: v.string(),
    channel: v.union(v.literal("call"), v.literal("text")),
    body: v.string(),
    status: v.string(),
    stop: v.boolean(),
  },
  handler: async (ctx, args): Promise<boolean> => {
    const organizationId = ctx.db.normalizeId("organizations", args.organizationId);
    if (!organizationId) return false;
    const { connectionId, ...event } = args;
    if (connectionId) {
      const row = await managedLine(ctx);
      if (!row || row._id !== connectionId || row.organizationId !== organizationId) return false;
    } else if (!lineConfigured(organizationId) || !(await enabledFor(ctx, organizationId, true))) return false;
    await recordIncoming(ctx, { ...event, organizationId });
    return true;
  },
});
