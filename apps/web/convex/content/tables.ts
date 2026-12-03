// The Content tab (content/content.ts): videos worth copying the shape of, the owner's own video ideas with their
// scripts, and how each did once posted. Its own tables, spread into schema.ts, the way the lead assistant's are.
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const contentStatus = v.union(v.literal("idea"), v.literal("filmed"), v.literal("posted"));

export const growthStatus = v.union(v.literal("new"), v.literal("talking"), v.literal("signed"), v.literal("declined"));

export const contentTables = {
  // A painting company owner asking to work with us, from the public growth page (content/growth.ts).
  growthApplications: defineTable({
    name: v.string(),
    company: v.string(),
    email: v.string(),
    phone: v.string(),
    town: v.string(),
    state: v.string(),
    jobsPerMonth: v.optional(v.string()),
    adSpend: v.optional(v.string()),
    instagram: v.optional(v.string()),
    notes: v.optional(v.string()),
    status: growthStatus,
    createdAt: v.string(),
  })
    .index("by_email", ["email"])
    .index("by_phone", ["phone"]),
  // The growth page's settings: where the owner posts, and whether GoodFit's ad numbers show on it.
  contentSettings: defineTable({
    instagram: v.optional(v.string()),
    tiktok: v.optional(v.string()),
    showNumbers: v.boolean(),
    updatedAt: v.string(),
  }),
  // A video someone else made that is worth copying the shape of: pasted in by hand (no platform lets us search them).
  contentExamples: defineTable({
    url: v.string(),
    platform: v.string(),
    hook: v.string(),
    why: v.optional(v.string()),
    addedBy: v.id("users"),
    createdAt: v.string(),
  }),
  // One video of the owner's own: what it's about, its script, and how it did once posted.
  contentIdeas: defineTable({
    title: v.string(),
    notes: v.optional(v.string()),
    script: v.optional(v.string()),
    // Lines in the script the checks didn't like (a number the app can't back, a promise): shown, for the owner to fix.
    scriptProblems: v.optional(v.array(v.string())),
    exampleId: v.optional(v.id("contentExamples")),
    status: contentStatus,
    postUrl: v.optional(v.string()),
    // How many "GROWTH" DMs it brought, counted by the owner.
    dms: v.optional(v.number()),
    // Added by the first-run seed (the tactics already done in the app), so it runs once.
    seeded: v.optional(v.boolean()),
    createdAt: v.string(),
    updatedAt: v.string(),
  }),
};
