// The public growth page (/growth): the owner's story, GoodFit's ad numbers when he switches them on, his latest
// videos, and a short form for painting company owners who want the service. Applications land in Ops → Content.
import { v } from "convex/values";
import { adTotals } from "../ads";
import type { Doc } from "../_generated/dataModel";
import { mutation, query, type QueryCtx } from "../_generated/server";
import { fail, nowIso, requireStaff } from "../lib/access";
import { tellOwner } from "../notify";
import { growthStatus } from "./tables";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const digits = (phone: string) => phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
const clean = (s: string | undefined, max: number) => (s ?? "").trim().replace(/\s+/g, " ").slice(0, max);
/** "@goodfitpainting", "goodfitpainting" or a profile link: kept as the bare handle. */
export const handleOf = (s: string | undefined) =>
  clean(s, 200)
    .replace(/^https?:\/\/(www\.)?(instagram\.com|tiktok\.com)\/@?/i, "")
    .replace(/^@/, "")
    .replace(/[/?#].*$/, "")
    .slice(0, 40);

async function settings(ctx: QueryCtx): Promise<Doc<"contentSettings"> | null> {
  return (await ctx.db.query("contentSettings").take(1))[0] ?? null;
}

/** What the public page shows. GoodFit's numbers only when the owner has switched them on, and only as totals. */
export const page = query({
  args: {},
  handler: async (ctx) => {
    const s = await settings(ctx);
    const posted = (await ctx.db.query("contentIdeas").order("desc").take(500))
      .filter((i) => i.status === "posted" && i.postUrl)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 3)
      .map((i) => ({ title: i.title, url: i.postUrl! }));
    return {
      instagram: s?.instagram ?? null,
      tiktok: s?.tiktok ?? null,
      videos: posted,
      numbers: s?.showNumbers ? await adTotals(ctx) : null,
    };
  },
});

/** The form on the page: no login, once per email or phone, and the owner is told. */
export const apply = mutation({
  args: {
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
  },
  handler: async (ctx, args) => {
    const name = clean(args.name, 120);
    const company = clean(args.company, 120);
    const email = args.email.trim().toLowerCase().slice(0, 200);
    const phone = digits(args.phone);
    const town = clean(args.town, 80);
    const state = clean(args.state, 40);
    if (!name) fail("INVALID", "Your name is required");
    if (!company) fail("INVALID", "Your company's name is required");
    if (!EMAIL.test(email)) fail("INVALID", "Enter a valid email");
    if (phone.length !== 10) fail("INVALID", "Enter a 10-digit phone number");
    if (!town || !state) fail("INVALID", "Enter your town and state");
    const seen =
      (await ctx.db.query("growthApplications").withIndex("by_email", (q) => q.eq("email", email)).first()) ??
      (await ctx.db.query("growthApplications").withIndex("by_phone", (q) => q.eq("phone", phone)).first());
    if (seen) return { duplicate: true as const };
    const row = {
      name,
      company,
      email,
      phone,
      town,
      state,
      jobsPerMonth: clean(args.jobsPerMonth, 40) || undefined,
      adSpend: clean(args.adSpend, 40) || undefined,
      instagram: handleOf(args.instagram) || undefined,
      notes: clean(args.notes, 1000) || undefined,
      status: "new" as const,
      createdAt: nowIso(),
    };
    await ctx.db.insert("growthApplications", row);
    await tellOwner(
      ctx,
      `Growth application: ${company}`,
      [
        `${name}, ${company} (${town}, ${state})`,
        `${phone} · ${email}`,
        ...(row.jobsPerMonth ? [`Jobs a month: ${row.jobsPerMonth}`] : []),
        ...(row.adSpend ? [`Ad spend a month: ${row.adSpend}`] : []),
        ...(row.instagram ? [`Instagram: @${row.instagram}`] : []),
        ...(row.notes ? [row.notes] : []),
      ],
      "/ops?tab=content",
    );
    return { duplicate: false as const };
  },
});

/** Staff: the applications, newest first, and the page's settings. */
export const admin = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const s = await settings(ctx);
    const rows = await ctx.db.query("growthApplications").order("desc").take(300);
    return {
      settings: { instagram: s?.instagram ?? "", tiktok: s?.tiktok ?? "", showNumbers: s?.showNumbers ?? false },
      applications: rows.map((r) => ({
        id: r._id,
        name: r.name,
        company: r.company,
        email: r.email,
        phone: r.phone,
        town: r.town,
        state: r.state,
        jobsPerMonth: r.jobsPerMonth ?? null,
        adSpend: r.adSpend ?? null,
        instagram: r.instagram ?? null,
        notes: r.notes ?? null,
        status: r.status,
        createdAt: r.createdAt,
      })),
    };
  },
});

export const saveSettings = mutation({
  args: { instagram: v.optional(v.string()), tiktok: v.optional(v.string()), showNumbers: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    await requireStaff(ctx);
    const s = await settings(ctx);
    const patch = {
      ...(args.instagram !== undefined ? { instagram: handleOf(args.instagram) || undefined } : {}),
      ...(args.tiktok !== undefined ? { tiktok: handleOf(args.tiktok) || undefined } : {}),
      ...(args.showNumbers !== undefined ? { showNumbers: args.showNumbers } : {}),
      updatedAt: nowIso(),
    };
    if (s) await ctx.db.patch(s._id, patch);
    else await ctx.db.insert("contentSettings", { showNumbers: false, ...patch });
    return null;
  },
});

export const setStatus = mutation({
  args: { id: v.id("growthApplications"), status: growthStatus },
  handler: async (ctx, { id, status }) => {
    await requireStaff(ctx);
    if (!(await ctx.db.get(id))) fail("NOT_FOUND", "That application is gone");
    await ctx.db.patch(id, { status });
    return null;
  },
});

export const remove = mutation({
  args: { id: v.id("growthApplications") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    await ctx.db.delete(id);
    return null;
  },
});
