import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { fail, isStaff, requireMember } from "./access";
import { toolsUnlocked } from "./tools";

/** An editable company name alone isn't proof that the account belongs to the platform owner. */
export async function dailyAccount(ctx: QueryCtx, company: string) {
  if (company !== "Webb Leads") fail("INVALID", "Only Webb Leads has a daily call brief");
  const owners = await ctx.db.query("users").withIndex("by_role", q => q.eq("role", "super_admin")).take(2);
  if (owners.length !== 1) fail("INVALID", "Couldn't identify a single platform owner");
  const matches = await ctx.db.query("organizations")
    .withIndex("by_name_active", q => q.eq("name", company).eq("isActive", true))
    .take(2);
  if (matches.length !== 1 || matches[0].isSample) fail("INVALID", "Couldn't identify a single active Webb Leads account");
  const organizationId = matches[0]._id;
  const callerId = owners[0]._id;
  const membership = await ctx.db.query("memberships")
    .withIndex("by_organization_and_user", (q) => q.eq("organizationId", organizationId).eq("userId", callerId))
    .unique();
  if (membership?.role !== "owner") fail("FORBIDDEN", "The platform owner must own this account");
  return { organizationId, callerId, owner: owners[0], listsEnabled: toolsUnlocked(matches[0]) };
}

/** Only decorate the owner's actual account. Ambiguity leaves ordinary navigation intact. */
async function eligible(ctx: QueryCtx, user: Doc<"users">, org: Doc<"organizations">) {
  if (!isStaff(user) || org.name !== "Webb Leads" || !org.isActive || org.isSample || !toolsUnlocked(org)) return false;
  try {
    return (await dailyAccount(ctx, org.name)).organizationId === org._id;
  } catch (err) {
    if (err instanceof ConvexError) return false;
    throw err;
  }
}

/** Called only after checking membership. Never store this flag in company settings. */
export async function salesNavigation(ctx: QueryCtx, user: Doc<"users">, org: Doc<"organizations">) {
  return await eligible(ctx, user, org) ? { ...org, webbSales: true as const } : org;
}

export async function requireWebbSales(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const member = await requireMember(ctx, organizationId);
  if (!await eligible(ctx, member.user, member.organization)) fail("FORBIDDEN", "This sales workspace is only available in Webb Leads.");
  return member;
}
