// Which properties a posted foreclosure is about (foreclosures.ts): an entry is an address, typed or pasted by hand.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/** The most properties one posted address can be: a condo building's units share one. */
const AT_ADDRESS_MAX = 100;

/**
 * Every property a posted address could be. A notice gives an address, and the roll can have several properties under
 * one (a house and the land beside it), so all their owners count, not only the first one found.
 */
export async function parcelsPosted(ctx: QueryCtx | MutationCtx, f: Pick<Doc<"foreclosures">, "county" | "addressKey" | "parcelId">): Promise<Doc<"parcels">[]> {
  const here = (await ctx.db.query("parcels").withIndex("by_county_and_address_key", (q) => q.eq("county", f.county).eq("addressKey", f.addressKey)).take(AT_ADDRESS_MAX)).filter(
    (p) => !p.retiredAt,
  );
  const first = f.parcelId ? await ctx.db.get(f.parcelId) : null;
  // The one it was matched to leads, unless the roll has dropped it for another at the address.
  return first && (!first.retiredAt || here.length === 0) ? [first, ...here.filter((p) => p._id !== first._id)] : here;
}

/** The auction entries about a property: the ones matched to it, and any other for its address. */
export async function foreclosuresOn(ctx: QueryCtx | MutationCtx, parcel: Pick<Doc<"parcels">, "_id" | "county" | "addressKey">): Promise<Doc<"foreclosures">[]> {
  const matched = await ctx.db.query("foreclosures").withIndex("by_parcel", (q) => q.eq("parcelId", parcel._id)).collect();
  const here = await ctx.db.query("foreclosures").withIndex("by_county_and_address_key", (q) => q.eq("county", parcel.county).eq("addressKey", parcel.addressKey)).collect();
  return [...new Map([...matched, ...here].map((f) => [f._id, f])).values()];
}
