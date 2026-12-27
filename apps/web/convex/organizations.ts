import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { fail, isSuperAdmin, nowIso, organizationIdsFor, pick, requireMember, requireUser } from "./lib/access";
import { fileType } from "./lib/contractDocs";
import { createOrganizationWithOwner, logoUrlOf, uniqueSlug } from "./lib/organizations";
import { organizationFields } from "./schema";
import { salesNavigation } from "./lib/webbLeads";
import { cleanLink } from "./lib/selections";

/** Organizations the signed-in user belongs to (all of them for super admins). */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const decorate = (orgs: Doc<"organizations">[]) => Promise.all(orgs.map(org => salesNavigation(ctx, user, org)));
    if (isSuperAdmin(user)) {
      // Deactivated companies (e.g. ones removed by their owner) stay hidden.
      return decorate((await ctx.db.query("organizations").order("desc").take(500)).filter((org) => org.isActive));
    }
    const ids = await organizationIdsFor(ctx, user._id);
    const orgs = await Promise.all(ids.map((id) => ctx.db.get(id)));
    return decorate(orgs
      .filter((org): org is Doc<"organizations"> => org !== null && org.isActive)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  },
});

/** The signed-in user's role in an organization (super admins count as owners). */
export const myRole = query({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    const { user } = await requireMember(ctx, id);
    if (isSuperAdmin(user)) return "owner";
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_organization_and_user", (q) => q.eq("organizationId", id).eq("userId", user._id))
      .unique();
    return membership?.role ?? "member";
  },
});

export const get = query({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    const { user, organization } = await requireMember(ctx, id);
    return { ...await salesNavigation(ctx, user, organization), logoUrl: await logoUrlOf(ctx, organization) };
  },
});

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/** Where the browser uploads a logo before setLogo attaches it. Owners and admins only. */
export const logoUploadUrl = mutation({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    await requireMember(ctx, id, "admin");
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Sets the company's logo (an image of 2MB or less) shown on estimates,
 * agreements and sign-offs, or removes it with null. The old file is deleted.
 */
export const setLogo = mutation({
  args: { id: v.id("organizations"), storageId: v.union(v.id("_storage"), v.null()), name: v.optional(v.string()) },
  handler: async (ctx, { id, storageId, name }) => {
    const { organization } = await requireMember(ctx, id, "admin");
    if (storageId !== null) {
      const file = await ctx.db.system.get(storageId);
      if (file === null) fail("NOT_FOUND", "The uploaded logo wasn't found");
      if (!fileType(file.contentType, name ?? "").startsWith("image/") || file.size > MAX_LOGO_BYTES) fail("INVALID", "The logo must be an image of 2MB or less");
    }
    const old = organization.logoStorageId;
    if (old && old !== storageId && (await ctx.db.system.get(old)) !== null) await ctx.storage.delete(old);
    await ctx.db.patch(id, { logoStorageId: storageId ?? undefined, updatedAt: nowIso() });
    return (await logoUrlOf(ctx, await ctx.db.get(id))) ?? null;
  },
});

export const create = mutation({
  args: { data: v.any() },
  handler: async (ctx, { data }) => {
    const user = await requireUser(ctx);
    const fields = pick(data, organizationFields);
    if (typeof fields.name !== "string" || fields.name.trim() === "") {
      fail("INVALID", "Organization name is required");
    }
    const id = await createOrganizationWithOwner(ctx, user._id, fields as { name: string });
    return await ctx.db.get(id);
  },
});

export const update = mutation({
  args: { id: v.id("organizations"), data: v.any() },
  handler: async (ctx, { id, data }) => {
    await requireMember(ctx, id, "admin");
    const patch = pick(data, organizationFields, { forPatch: true });
    if (patch.slug !== undefined) {
      const existing = await ctx.db
        .query("organizations")
        .withIndex("by_slug", (q) => q.eq("slug", patch.slug))
        .first();
      if (existing !== null && existing._id !== id) patch.slug = await uniqueSlug(ctx, patch.slug);
    }
    await ctx.db.patch(id, { ...patch, updatedAt: nowIso() });
    return await ctx.db.get(id);
  },
});

/**
 * The company's wording for the built-in agreement: default payment terms
 * and warranty (an estimate can still override them) and extra clauses of
 * the company's own. Blank means the Webb Leads default. Owners and admins only.
 */
export const setAgreement = mutation({
  args: {
    id: v.id("organizations"),
    paymentTerms: v.optional(v.string()),
    warranty: v.optional(v.string()),
    extraTerms: v.optional(v.string()),
    clientMessage: v.optional(v.string()),
  },
  handler: async (ctx, { id, paymentTerms, warranty, extraTerms, clientMessage }) => {
    await requireMember(ctx, id, "admin");
    const clean = (text: string | undefined, max: number) => text?.trim().slice(0, max) || undefined;
    const agreement = {
      paymentTerms: clean(paymentTerms, 1000),
      warranty: clean(warranty, 200),
      extraTerms: clean(extraTerms, 10000),
      clientMessage: clean(clientMessage, 2000),
    };
    await ctx.db.patch(id, { agreement, updatedAt: nowIso() });
    return agreement;
  },
});

/**
 * Sales mode, for companies with sales reps: the red line becomes a floor
 * no price or discount can go under, and the estimate shows the cap,
 * pricing options and commission. Off (the default), an owner prices freely.
 * Owners and admins only.
 */
export const setSalesMode = mutation({
  args: { id: v.id("organizations"), on: v.boolean() },
  handler: async (ctx, { id, on }) => {
    await requireMember(ctx, id, "admin");
    await ctx.db.patch(id, { salesMode: on || undefined, updatedAt: nowIso() });
    return on;
  },
});

/**
 * What clients get back once a job is done: the company's review page (Google,
 * Yelp, …) and the reward for a referral that becomes a signed job. Empty
 * clears it; each shows in the client portal only when set.
 */
export const setPerks = mutation({
  args: { id: v.id("organizations"), reviewUrl: v.optional(v.string()), referralReward: v.optional(v.string()) },
  handler: async (ctx, { id, reviewUrl, referralReward }) => {
    await requireMember(ctx, id, "admin");
    let review: string | undefined;
    if (reviewUrl?.trim()) {
      const link = cleanLink(reviewUrl);
      if (!link) fail("INVALID", "That review link doesn't look like a web address", "bad_link");
      review = link!;
    }
    const reward = referralReward?.trim().slice(0, 120) || undefined;
    const perks = review || reward ? { reviewUrl: review, referralReward: reward } : undefined;
    await ctx.db.patch(id, { perks, updatedAt: nowIso() });
    return perks ?? null;
  },
});

/** Reminder emails to clients who haven't signed: on or off, and how many days after sending. */
export const setFollowUps = mutation({
  args: { id: v.id("organizations"), enabled: v.boolean(), afterDays: v.number() },
  handler: async (ctx, { id, enabled, afterDays }) => {
    await requireMember(ctx, id, "admin");
    if (!Number.isInteger(afterDays) || afterDays < 1 || afterDays > 30) fail("INVALID", "Remind after 1 to 30 days");
    await ctx.db.patch(id, { followUps: { enabled, afterDays }, updatedAt: nowIso() });
    return { enabled, afterDays };
  },
});

/**
 * Deactivates the organization (owner only). Its data is kept so it can be
 * restored; it just stops appearing for its members.
 */
export const remove = mutation({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    await requireMember(ctx, id, "owner");
    await ctx.db.patch(id, { isActive: false, updatedAt: nowIso() });
    return { message: "Organization deleted successfully" };
  },
});
