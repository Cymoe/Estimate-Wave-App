import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { enabledFor } from "./lib/inboxAccess";
import { recordIncoming } from "./lib/inboxEvents";
import { lineConfigured } from "./lib/inboxLine";

// Private to the signed hooks. The web app cannot inject a provider activity or
// choose a tenant. Ingestion and provider ID deduplication share one transaction.
export const receive = internalMutation({
  args: {
    organizationId: v.string(),
    providerId: v.string(),
    phone: v.string(),
    channel: v.union(v.literal("call"), v.literal("text")),
    body: v.string(),
    status: v.string(),
    stop: v.boolean(),
  },
  handler: async (ctx, args): Promise<boolean> => {
    const organizationId = ctx.db.normalizeId("organizations", args.organizationId);
    if (!organizationId || !lineConfigured(organizationId) || !(await enabledFor(ctx, organizationId, true))) return false;
    await recordIncoming(ctx, { ...args, organizationId });
    return true;
  },
});
