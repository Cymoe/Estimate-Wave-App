// Land deals belong to one company, one owner and one parcel, independently of
// which saved Outreach list led to the conversation.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { fail, nowIso } from "./lib/access";
import { tidyCase } from "./lib/addressCase";
import { dealError, type LandDeal, type LandDealSummary } from "./lib/landDeals";
import { OwnerGrouper } from "./lib/outreach";
import { isLandUse, MIDLAND_PARCELS } from "./lib/parcels";
import { requirePro, rollUse } from "./outreach";
import { seenAs } from "./lib/ownersSeen";
import { landDealInput } from "./schema";

const target = {
  organizationId: v.id("organizations"),
  contactId: v.id("outreachContacts"),
  parcelId: v.id("parcels"),
};
type Target = Pick<Doc<"landDeals">, keyof typeof target>;

// Saved lists are snapshots. Recheck both ownership and use on the current roll,
// including coded dwellings or businesses on parcels with agricultural use codes.
async function currentPair(ctx: QueryCtx, key: Target) {
  const [owner, parcel] = await Promise.all([ctx.db.get(key.contactId), ctx.db.get(key.parcelId)]);
  if (!owner || owner.organizationId !== key.organizationId || !parcel || parcel.retiredAt ||
      parcel.county !== MIDLAND_PARCELS.county || !isLandUse(rollUse(parcel)) ||
      OwnerGrouper.keyFor(parcel) !== owner.key) return null;
  return { owner, parcel };
}

async function requireTarget(ctx: QueryCtx, key: Target) {
  const { user } = await requirePro(ctx, key.organizationId);
  const current = await currentPair(ctx, key);
  if (!current || !seenAs(user, current.owner)) fail("NOT_FOUND", "This tract is no longer available for this owner. Refresh the land list.");
  return { ...current, user };
}

function find(ctx: QueryCtx, key: Target) {
  return ctx.db.query("landDeals").withIndex("by_owner_parcel", (q) =>
    q.eq("organizationId", key.organizationId).eq("contactId", key.contactId).eq("parcelId", key.parcelId),
  ).unique();
}

// Resolve the district ID server-side so the mapping action only looks up
// real tracts belonging to a contact in this organization.
export const mapParcel = internalQuery({
  args: target,
  handler: async (ctx, key) => {
    const { parcel } = await requireTarget(ctx, key);
    return { cadId: parcel.cadId, accounts: parcel.accounts };
  },
});

/** Use the live, verified pair when reopening a deal, including from another list. */
export const tract = query({
  args: target,
  handler: async (ctx, key) => {
    const { owner, parcel } = await requireTarget(ctx, key);
    const phone = owner.enrichment?.phone?.simulated ? undefined :
      owner.phones?.find((p) => !p.dnc && !p.litigator && !p.unchecked && !p.marked && /^\d{10}$/.test(p.number))?.number;
    return {
      cadId: parcel.cadId, acres: parcel.acres, tractAcres: parcel.tractAcres, address: tidyCase(parcel.siteAddress) ?? parcel.siteAddress,
      deedDate: parcel.deedDate, legal: parcel.legal, owner: owner.name, mailing: parcel.mailing, hazards: parcel.hazards,
      returnedMail: parcel.returnedMail, phone,
    };
  },
});

export const get = query({
  args: target,
  handler: async (ctx, key): Promise<LandDeal | null> => {
    await requireTarget(ctx, key);
    const deal = await find(ctx, key);
    return deal && { ...deal.input, version: deal.version, updatedAt: deal.updatedAt, history: deal.history };
  },
});

export const save = mutation({
  args: { ...target, version: v.number(), input: landDealInput, note: v.optional(v.string()) },
  handler: async (ctx, { version, input, note, ...key }): Promise<LandDeal> => {
    const { owner, user } = await requireTarget(ctx, key);
    const error = dealError(input, note);
    if (error) fail("INVALID", error);
    const previous = await find(ctx, key);
    if (version !== (previous?.version ?? 0)) {
      fail("INVALID", "Someone updated this deal. Reload it before saving again.", "STALE_LAND_DEAL");
    }
    const updatedAt = nowIso();
    const { stage, askingCents, offerCents, followUp } = input;
    const event = { at: updatedAt, stage, askingCents, offerCents, followUp, note: note?.trim() || undefined };
    const history = [event, ...(previous?.history ?? [])].slice(0, 25);
    const data = {
      input, history, version: version + 1, updatedAt, updatedBy: user._id,
      // Scheduled conversations first, then undated deals, then passes.
      followUpOrder: stage === "passed" ? "Z" : followUp ?? "Y",
    };
    if (previous) await ctx.db.patch(previous._id, data);
    else await ctx.db.insert("landDeals", { ...key, ...data });
    if (!owner.hasLandDeal) await ctx.db.patch(owner._id, { hasLandDeal: true, updatedAt });
    return { ...input, version: data.version, updatedAt, history };
  },
});

export const list = query({
  args: { organizationId: target.organizationId, cursor: v.optional(v.string()) },
  handler: async (ctx, { organizationId, cursor }) => {
    const { user } = await requirePro(ctx, organizationId);
    const page = await ctx.db.query("landDeals")
      .withIndex("by_follow_up", (q) => q.eq("organizationId", organizationId))
      .paginate({ cursor: cursor ?? null, numItems: 50 });
    const summaries = await Promise.all(page.page.map(async (deal): Promise<LandDealSummary | null> => {
      const pair = await currentPair(ctx, deal);
      if (!pair || !seenAs(user, pair.owner)) return null;
      const { owner, parcel } = pair;
      const { stage, askingCents, offerCents, followUp } = deal.input;
      return {
        id: deal._id, contactId: owner._id, parcelId: parcel._id, cadId: parcel.cadId,
        owner: owner.name, address: tidyCase(parcel.siteAddress) ?? parcel.siteAddress, acres: parcel.acres, tractAcres: parcel.tractAcres,
        stage, askingCents, offerCents, followUp, updatedAt: deal.updatedAt,
      };
    }));
    return { rows: summaries.filter((row): row is LandDealSummary => row !== null), cursor: page.isDone ? null : page.continueCursor };
  },
});
