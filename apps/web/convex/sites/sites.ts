// Company websites: one app serves every company's site, chosen by the domain it is opened on (or /site/<slug> to
// preview). The site's words, trust facts, services and FAQs are kept here and edited in Ops → Website; its photos
// are the company's finished jobs and before-and-afters from the photo Library; its estimate form sends the lead into
// Intake, where the Dispatcher answers it like any other.
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "../_generated/server";
import { fail, nowIso, requireStaff } from "../lib/access";
import { isCollage, isDetailShot } from "../lib/ads";
import { ownCompany } from "../lib/keep";
import { GOODFIT_SAMPLE, SITE_CONSENT, SITE_SERVICES, hostOf, slugOf } from "../lib/sites";
import { siteFaq, siteReview } from "./tables";

const PERSON = /\b(person|people|man|woman|someone|reflect\w*|selfie|worker|painter)\b/i;
const NO_PEOPLE = /\bno (people|person|one)\b/i;
const PHOTOS_PER_SERVICE = 6;
const PAIRS_MAX = 6;

/** A finished photo fit for the site: tagged after, described, nobody in it, not a collage or a close detail. */
const finished = (a: Doc<"adAssets">) =>
  a.kind === "photo" &&
  a.tags.includes("after") &&
  !a.tags.includes("before") &&
  Boolean(a.description) &&
  !isCollage(a.description!) &&
  !isDetailShot(a.description!) &&
  !PERSON.test(a.description!.replace(NO_PEOPLE, ""));

const urlOf = async (ctx: QueryCtx, a: Doc<"adAssets">) => (await ctx.storage.getUrl(a.posterStorageId ?? a.storageId)) ?? undefined;

/**
 * The site's photos: for the company whose work is in the Library (our own company, or a site not yet tied to one),
 * its best finished jobs per service, starred shots first, and its before-and-after pairs. Other companies' sites
 * have none until they have a library of their own.
 */
async function photosFor(ctx: QueryCtx, site: Doc<"companySites">) {
  const own = await ownCompany(ctx);
  if (site.organizationId && site.organizationId !== own?._id) return { byService: {}, pairs: [] };
  const all = (await ctx.db.query("adAssets").take(1000)).filter((a) => a.kind === "photo");
  const byService: Record<string, Array<{ url: string; alt: string }>> = {};
  for (const slug of site.services) {
    const service = SITE_SERVICES.find((s) => s.slug === slug);
    if (!service) continue;
    const picks = all
      .filter((a) => finished(a) && a.tags.some((t) => (service.works as readonly string[]).includes(t)))
      .filter((a) => !("notIf" in service) || !service.notIf.test(a.description!))
      .sort((a, b) => Number(Boolean(b.best)) - Number(Boolean(a.best)) || (b.uses ?? 0) - (a.uses ?? 0))
      .slice(0, PHOTOS_PER_SERVICE);
    byService[slug] = (await Promise.all(picks.map(async (a) => ({ url: (await urlOf(ctx, a)) ?? "", alt: a.description ?? service.name })))).filter((p) => p.url);
  }
  const halves = new Map<string, Doc<"adAssets">[]>();
  for (const a of all) if (a.pairKey) halves.set(a.pairKey, [...(halves.get(a.pairKey) ?? []), a]);
  const pairs: Array<{ before: string; after: string; caption: string }> = [];
  for (const h of halves.values()) {
    if (pairs.length >= PAIRS_MAX) break;
    const before = h.find((a) => a.tags.includes("before") && !a.tags.includes("after"));
    const after = h.find((a) => finished(a));
    if (!before || !after) continue;
    const [b, a] = [await urlOf(ctx, before), await urlOf(ctx, after)];
    if (b && a) pairs.push({ before: b, after: a, caption: after.description ?? "" });
  }
  return { byService, pairs };
}

const publicView = async (ctx: QueryCtx, site: Doc<"companySites">) => ({
  id: site._id,
  slug: site.slug,
  name: site.name,
  phone: site.phone,
  city: site.city,
  state: site.state,
  serviceArea: site.serviceArea,
  eyebrow: site.eyebrow,
  headline: site.headline,
  headlineAccent: site.headlineAccent,
  about: site.about,
  rating: site.rating ?? null,
  reviewCount: site.reviewCount ?? null,
  trust: site.trust,
  services: site.services.flatMap((slug) => {
    const s = SITE_SERVICES.find((x) => x.slug === slug);
    return s ? [{ slug: s.slug, name: s.name, blurb: s.blurb }] : [];
  }),
  faqs: site.faqs,
  reviews: site.reviews,
  colors: site.colors,
  sample: site.sample,
  photos: await photosFor(ctx, site),
});

/** The site a domain shows: only a published one. */
export const byHost = query({
  args: { host: v.string() },
  handler: async (ctx, { host }) => {
    const h = hostOf(host);
    if (!h) return null;
    const site = (await ctx.db.query("companySites").take(500)).find((s) => s.published && s.domains.includes(h));
    return site ? await publicView(ctx, site) : null;
  },
});

/** A site by its slug, for /site/<slug>: published ones for anyone, any one for staff (a preview). */
export const bySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const site = await ctx.db.query("companySites").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
    if (!site) return null;
    if (!site.published) {
      try {
        await requireStaff(ctx);
      } catch {
        return null;
      }
    }
    return await publicView(ctx, site);
  },
});

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** The estimate form: into Intake as a lead from the company's website, so the Dispatcher answers it. */
export const requestEstimate = mutation({
  args: {
    siteId: v.id("companySites"),
    name: v.string(),
    phone: v.string(),
    email: v.string(),
    address: v.string(),
    service: v.optional(v.string()),
    timing: v.optional(v.string()),
    details: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const site = await ctx.db.get(args.siteId);
    if (!site) fail("NOT_FOUND", "This site isn't taking requests right now");
    const name = args.name.trim().slice(0, 120);
    const phone = args.phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    const email = args.email.trim().toLowerCase().slice(0, 200);
    const address = args.address.trim().slice(0, 200);
    if (!name) fail("INVALID", "Enter your name");
    if (phone.length !== 10) fail("INVALID", "Enter a 10-digit phone number");
    if (!EMAIL.test(email)) fail("INVALID", "Enter a valid email");
    if (!address) fail("INVALID", "Enter the property address");
    const service = SITE_SERVICES.find((s) => s.slug === args.service);
    await ctx.scheduler.runAfter(0, internal.intake.receive, {
      source: "api",
      payload: {
        full_name: name,
        phone,
        email,
        street_address: address,
        city: site!.city,
        job_type: "painting",
        what_would_you_like_painted: service?.name ?? args.service?.slice(0, 80),
        timeline: args.timing?.slice(0, 80),
        details: [`From ${site!.domains[0] ?? site!.name}'s website.`, args.details?.trim().slice(0, 800)].filter(Boolean).join(" "),
        consent: SITE_CONSENT,
      },
    });
    return null;
  },
});

/** Staff: every site, for Ops → Website. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const rows = await ctx.db.query("companySites").take(200);
    return rows.map((s) => ({ ...s, id: s._id }));
  },
});

/** Staff: a site for GoodFit made from sample details (unpublished, marked sample), or the one already made. */
export const startSample = mutation({
  args: {},
  handler: async (ctx): Promise<Id<"companySites">> => {
    await requireStaff(ctx);
    const own = await ownCompany(ctx);
    const slug = slugOf(GOODFIT_SAMPLE.name);
    const seen = await ctx.db.query("companySites").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
    if (seen) return seen._id;
    const now = nowIso();
    return await ctx.db.insert("companySites", {
      ...GOODFIT_SAMPLE,
      organizationId: own?._id,
      slug,
      domains: ["goodfitpainting.com"],
      published: false,
      sample: true,
      createdAt: now,
      updatedAt: now,
    });
  },
});

/** Staff: changes to a site's words, facts, services, domains and FAQs. */
export const save = mutation({
  args: {
    id: v.id("companySites"),
    name: v.optional(v.string()),
    phone: v.optional(v.string()),
    city: v.optional(v.string()),
    state: v.optional(v.string()),
    serviceArea: v.optional(v.array(v.string())),
    eyebrow: v.optional(v.string()),
    headline: v.optional(v.string()),
    headlineAccent: v.optional(v.string()),
    about: v.optional(v.string()),
    rating: v.optional(v.union(v.number(), v.null())),
    reviewCount: v.optional(v.union(v.number(), v.null())),
    trust: v.optional(v.array(v.string())),
    services: v.optional(v.array(v.string())),
    faqs: v.optional(v.array(siteFaq)),
    reviews: v.optional(v.array(siteReview)),
    domains: v.optional(v.array(v.string())),
    colors: v.optional(v.object({ primary: v.string(), accent: v.string() })),
  },
  handler: async (ctx, { id, rating, reviewCount, domains, services, ...rest }) => {
    await requireStaff(ctx);
    if (!(await ctx.db.get(id))) fail("NOT_FOUND", "That site is gone");
    if (rating !== undefined && rating !== null && (rating < 1 || rating > 5)) fail("INVALID", "A rating is between 1 and 5");
    const patch: Record<string, unknown> = { ...rest, updatedAt: nowIso() };
    if (rating !== undefined) patch.rating = rating ?? undefined;
    if (reviewCount !== undefined) patch.reviewCount = reviewCount ?? undefined;
    if (domains !== undefined) patch.domains = [...new Set(domains.map(hostOf).filter(Boolean))];
    if (services !== undefined) patch.services = services.filter((s) => SITE_SERVICES.some((x) => x.slug === s));
    await ctx.db.patch(id, patch);
    return null;
  },
});

/** Staff: the owner has replaced or confirmed every sample detail; only then can the site be published. */
export const confirm = mutation({
  args: { id: v.id("companySites") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    await ctx.db.patch(id, { sample: false, updatedAt: nowIso() });
    return null;
  },
});

export const setPublished = mutation({
  args: { id: v.id("companySites"), published: v.boolean() },
  handler: async (ctx, { id, published }) => {
    await requireStaff(ctx);
    const site = await ctx.db.get(id);
    if (!site) fail("NOT_FOUND", "That site is gone");
    if (published && site!.sample) fail("INVALID", "This site still has sample details. Replace or confirm them first, then publish.");
    await ctx.db.patch(id, { published, updatedAt: nowIso() });
    return null;
  },
});

/** Run from the deploy workflow to make GoodFit's sample site without signing in. */
export const startSampleOutside = internalMutation({
  args: {},
  handler: async (ctx) => {
    const own = await ownCompany(ctx);
    const slug = slugOf(GOODFIT_SAMPLE.name);
    const seen = await ctx.db.query("companySites").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
    if (seen) return { id: seen._id, made: false };
    const now = nowIso();
    const id = await ctx.db.insert("companySites", { ...GOODFIT_SAMPLE, organizationId: own?._id, slug, domains: ["goodfitpainting.com"], published: false, sample: true, createdAt: now, updatedAt: now });
    return { id, made: true };
  },
});

/** Run from the deploy workflow: a site as its pages show it, published or not, to check a preview. */
export const previewOutside = internalQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const site = await ctx.db.query("companySites").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
    return site ? await publicView(ctx, site) : null;
  },
});
