import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { fail, requireSuperAdmin } from "./access";
import { toolsUnlocked } from "./tools";

// One privately pinned tenant. Never infer access from an editable name, a
// sender address, a browser flag, or the platform owner's cross-company role.
export async function enabledFor(ctx: QueryCtx, organizationId: Id<"organizations">) {
  if (!organizationId || organizationId !== process.env.OUTREACH_INBOX_ORG_ID) return false;
  return !!(await inboxOwner(ctx, organizationId));
}

// The deployment check can verify eligibility before setting the private pin.
// Only enabledFor / requireInbox grant runtime access.
export async function inboxOwner(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const org = await ctx.db.get(organizationId);
  if (!org?.isActive || org.isSample || org.accountType || !toolsUnlocked(org)) return false;
  const owners = await ctx.db
    .query("users")
    .withIndex("by_role", (q) => q.eq("role", "super_admin"))
    .take(2);
  if (owners.length !== 1) return false;
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_organization_and_user", (q) => q.eq("organizationId", organizationId).eq("userId", owners[0]._id))
    .unique();
  return membership?.role === "owner" ? owners[0] : null;
}

export async function requireInbox(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const user = await requireSuperAdmin(ctx);
  if ((await ctx.auth.getUserIdentity())?.issuer === "fieldquote-assistant" || !(await enabledFor(ctx, organizationId))) {
    fail("FORBIDDEN", "Communications is unavailable for this account.");
  }
  return user;
}
