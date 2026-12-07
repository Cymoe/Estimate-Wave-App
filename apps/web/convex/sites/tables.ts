// Company websites (sites/sites.ts): each company's site, served on its own domain from this one app.
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const siteFaq = v.object({ q: v.string(), a: v.string() });
export const siteReview = v.object({ name: v.string(), text: v.string(), town: v.optional(v.string()) });

export const siteTables = {
  companySites: defineTable({
    // Whose site it is; leads from its form go into Intake for the Dispatcher like any other lead.
    organizationId: v.optional(v.id("organizations")),
    // The address it is previewed at before a domain points to it: /site/<slug>.
    slug: v.string(),
    // The domains that show it (stored without www or https).
    domains: v.array(v.string()),
    // Shown to the public only when on. A site still holding sample details can't be switched on.
    published: v.boolean(),
    // Made from sample details: true until the owner has replaced or confirmed them (sites.confirm).
    sample: v.boolean(),
    name: v.string(),
    phone: v.string(),
    city: v.string(),
    state: v.string(),
    serviceArea: v.array(v.string()),
    eyebrow: v.string(),
    headline: v.string(),
    headlineAccent: v.string(),
    about: v.string(),
    rating: v.optional(v.number()),
    reviewCount: v.optional(v.number()),
    trust: v.array(v.string()),
    services: v.array(v.string()),
    faqs: v.array(siteFaq),
    reviews: v.array(siteReview),
    colors: v.object({ primary: v.string(), accent: v.string() }),
    createdAt: v.string(),
    updatedAt: v.string(),
  })
    .index("by_slug", ["slug"])
    .index("by_organization", ["organizationId"]),
};
