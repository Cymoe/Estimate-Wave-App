import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { fail, requireSuperAdmin } from "./access";
import { toolsUnlocked } from "./tools";

// One privately pinned tenant. Never infer access from an editable name, a
// sender address, a browser flag, or the platform owner's cross-company role.
export async function enabledFor(ctx: QueryCtx, organizationId: Id<"organizations">, requireMembership = false) {
  if (!organizationId || organizationId !== process.env.OUTREACH_INBOX_ORG_ID) return false;
  return !!(await inboxOwner(ctx, organizationId, requireMembership));
}

// The deployment check can verify eligibility before setting the private pin.
// Only enabledFor / requireInbox grant runtime access.
export async function inboxOwner(ctx: QueryCtx, organizationId: Id<"organizations">, requireMembership = false) {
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
  if (membership?.role === "owner") return owners[0];
  // Platform Ops also manages research for a company whose company owner
  // has a separate login. Only the platform owner who connected the sole
  // active mailbox may review it. The legacy environment line still needs company ownership.
  if (requireMembership) return null;
  const mailboxes = await ctx.db
    .query("mailboxes")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .filter((q) => q.eq(q.field("revokedAt"), undefined))
    .take(2);
  if (mailboxes.length !== 1 || mailboxes[0].userId !== owners[0]._id) return null;
  return owners[0];
}

export async function requireInbox(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const user = await requireSuperAdmin(ctx);
  if ((await ctx.auth.getUserIdentity())?.issuer === "fieldquote-assistant" || !(await enabledFor(ctx, organizationId))) {
    fail("FORBIDDEN", "Communications is unavailable for this account.");
  }
  return user;
}

// New incoming connections require the exact organization pin AND the sole
// platform owner who connected that company's only current sending account.
export async function connectionOwner(ctx: QueryCtx, organizationId: Id<"organizations">) {
  if (!organizationId || organizationId !== process.env.OUTREACH_INBOX_ORG_ID) return null;
  const owner = await inboxOwner(ctx, organizationId);
  if (!owner) return null;
  const boxes = await ctx.db.query("mailboxes")
    .withIndex("by_organization", q => q.eq("organizationId", organizationId))
    .filter(q => q.eq(q.field("revokedAt"), undefined)).take(2);
  return boxes.length === 1 && boxes[0].userId === owner._id ? owner : null;
}
