// Midland's monthly courthouse foreclosure auction, kept by hand: staff
// paste the homes posted for a sale (from the county clerk's public search,
// which doesn't allow automated reading), then record what happened and who
// bought. Rules for the dates: lib/foreclosures.ts.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, nowIso, requireStaff } from "./lib/access";
import { parcelsPosted } from "./lib/foreclosureHold";
import { isAuctionDay, nextAuction, parseAddresses, recentAuctions } from "./lib/foreclosures";
import { normalizePhone } from "./lib/intake";
import { MIDLAND_PARCELS, addressKey, ownerName } from "./lib/parcels";

const kind = v.union(v.literal("mortgage"), v.literal("tax"));
const status = v.union(v.literal("posted"), v.literal("sold"), v.literal("back_to_lender"), v.literal("cancelled"));

/** Works out again the lists of every property at a posted address. */
async function rescore(ctx: MutationCtx, ids: Id<"parcels">[]) {
  const all = [...new Set(ids)];
  for (let i = 0; i < all.length; i += 100) await ctx.scheduler.runAfter(0, internal.signals.recomputeParcels, { ids: all.slice(i, i + 100) });
}
const idsAt = async (ctx: MutationCtx, f: Pick<Doc<"foreclosures">, "county" | "addressKey" | "parcelId">) => (await parcelsPosted(ctx, f)).map((p) => p._id);

/** Who the roll says owns the property at a posted address: usually one, and every one of them when it has several there. */
async function ownersAt(ctx: QueryCtx, f: Doc<"foreclosures">) {
  const here = await parcelsPosted(ctx, f);
  return { parcel: here[0] as Doc<"parcels"> | undefined, owners: [...new Set(here.map((p) => ownerName(p.owner)))] };
}

/**
 * Adds the homes posted for one sale, one address a line. Ones already on that sale are skipped, except that a home
 * still posted takes the kind of sale given now: pasting a list again is how a wrong kind is put right.
 */
export const addMany = mutation({
  args: { saleDate: v.string(), kind, addresses: v.string() },
  handler: async (ctx, args) => {
    const user = await requireStaff(ctx);
    if (!isAuctionDay(args.saleDate)) fail("INVALID", "That isn't an auction day: sales are the first Tuesday of the month");
    const lines = parseAddresses(args.addresses);
    if (lines.length === 0) fail("INVALID", "Paste at least one address");
    if (lines.length > 200) fail("INVALID", "Add at most 200 at a time");
    const existing = new Map<string, Doc<"foreclosures"> | null>(
      (
        await ctx.db
          .query("foreclosures")
          .withIndex("by_county_and_sale", (q) => q.eq("county", MIDLAND_PARCELS.county).eq("saleDate", args.saleDate))
          .collect()
      ).map((f) => [f.addressKey, f]),
    );
    const now = nowIso();
    let added = 0;
    let skipped = 0;
    let changed = 0;
    const unmatched: string[] = [];
    const homes: Id<"parcels">[] = [];
    for (const address of lines) {
      const key = addressKey(address);
      if (!key || existing.has(key)) {
        const had = existing.get(key);
        if (had) {
          homes.push(...(await idsAt(ctx, had)));
          existing.set(key, null);
        }
        if (had?.status === "posted" && had.kind !== args.kind) {
          await ctx.db.patch(had._id, { kind: args.kind, updatedAt: now });
          changed++;
        } else skipped++;
        continue;
      }
      existing.set(key, null);
      const here = await idsAt(ctx, { county: MIDLAND_PARCELS.county, addressKey: key });
      if (!here.length) unmatched.push(address);
      homes.push(...here);
      await ctx.db.insert("foreclosures", {
        county: MIDLAND_PARCELS.county,
        saleDate: args.saleDate,
        kind: args.kind,
        address: address.slice(0, 200),
        addressKey: key,
        parcelId: here[0],
        status: "posted",
        addedBy: user._id,
        addedAt: now,
        updatedAt: now,
      });
      added++;
    }
    // Posted homes go on the Pre-foreclosure list.
    await rescore(ctx, homes);
    return { added, skipped, changed, unmatched };
  },
});

/** What happened at the sale. A buyer is only kept on a home that sold. */
export const update = mutation({
  args: {
    id: v.id("foreclosures"),
    status: v.optional(status),
    buyer: v.optional(
      v.object({ name: v.string(), company: v.boolean(), phone: v.optional(v.string()), email: v.optional(v.string()) }),
    ),
    salePriceCents: v.optional(v.number()),
    instrument: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { id, ...args }) => {
    await requireStaff(ctx);
    const row = await ctx.db.get(id);
    if (!row) fail("NOT_FOUND", "That home isn't on the list");
    const next = args.status ?? row.status;
    let buyer = args.buyer ?? row.buyer;
    if (buyer) {
      const name = buyer.name.trim();
      const phone = buyer.phone?.trim() ? normalizePhone(buyer.phone) : undefined;
      if (buyer.phone?.trim() && !phone) fail("INVALID", "Enter the buyer's 10-digit phone number");
      buyer = name ? { name: name.slice(0, 120), company: buyer.company, phone, email: buyer.email?.trim() || undefined } : undefined;
    }
    if (args.salePriceCents !== undefined && (!Number.isInteger(args.salePriceCents) || args.salePriceCents < 0))
      fail("INVALID", "Enter the price in dollars");
    await ctx.db.patch(id, {
      status: next,
      buyer: next === "sold" ? buyer : undefined,
      salePriceCents: next === "sold" ? (args.salePriceCents ?? row.salePriceCents) : undefined,
      instrument: args.instrument !== undefined ? args.instrument.trim() || undefined : row.instrument,
      note: args.note !== undefined ? args.note.trim().slice(0, 300) || undefined : row.note,
      updatedAt: nowIso(),
    });
    await rescore(ctx, await idsAt(ctx, row));
    return null;
  },
});

export const remove = mutation({
  args: { id: v.id("foreclosures") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const row = await ctx.db.get(id);
    if (!row) return null;
    await ctx.db.delete(id);
    await rescore(ctx, await idsAt(ctx, row));
    return null;
  },
});

/** One sale's homes (the next one by default), with the owner on the roll and its value, and the sale days to pick from. */
export const sale = query({
  args: { saleDate: v.optional(v.string()) },
  handler: async (ctx, { saleDate }) => {
    await requireStaff(ctx);
    const date = saleDate ?? nextAuction();
    const rows = await ctx.db
      .query("foreclosures")
      .withIndex("by_county_and_sale", (q) => q.eq("county", MIDLAND_PARCELS.county).eq("saleDate", date))
      .collect();
    const homes = [];
    for (const f of rows.sort((a, b) => a.address.localeCompare(b.address))) {
      const { parcel, owners } = await ownersAt(ctx, f);
      homes.push({
        id: f._id,
        address: f.address,
        kind: f.kind,
        status: f.status,
        instrument: f.instrument,
        buyer: f.buyer,
        salePriceCents: f.salePriceCents,
        note: f.note,
        matched: Boolean(parcel),
        ownerOnRoll: parcel ? ownerName(parcel.owner) : undefined,
        owners,
        marketValueCents: parcel?.marketValueCents,
      });
    }
    return { saleDate: date, saleDates: recentAuctions(), homes };
  },
});

/**
 * Every home posted for a sale still to come, soonest first: the pre-foreclosure list. To look at only: it carries no
 * phone, email or mailing address, and nothing on it leads to one, since these owners are not contacted.
 */
export const upcoming = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now());
    const rows = await ctx.db
      .query("foreclosures")
      .withIndex("by_county_and_sale", (q) => q.eq("county", MIDLAND_PARCELS.county).gte("saleDate", today))
      .take(1000);
    const homes = [];
    for (const f of rows.filter((r) => r.status === "posted").sort((a, b) => a.saleDate.localeCompare(b.saleDate) || a.address.localeCompare(b.address))) {
      const { parcel: p, owners } = await ownersAt(ctx, f);
      homes.push({
        id: f._id,
        address: f.address,
        kind: f.kind,
        saleDate: f.saleDate,
        daysLeft: Math.round((Date.parse(f.saleDate) - Date.parse(today)) / 86_400_000),
        owner: p ? ownerName(p.owner) : undefined,
        owners,
        marketValueCents: p?.marketValueCents,
        deedDate: p?.deedDate,
      });
    }
    return { homes, nextSale: nextAuction() };
  },
});
