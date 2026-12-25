// Owners who must not be contacted: a property of theirs is posted for an upcoming courthouse foreclosure sale
// (foreclosures.ts). The wholesale lists leave them out, and every way of reaching an owner (a lookup, an email, a
// text, Leads) asks here again, since a home can be posted after its owner joined a list.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { OwnerGrouper } from "./outreach";
import { looseKey } from "./parcels";
import { SELLER_COUNTIES } from "./signals";

export type Posted = {
  parcels: Set<string>;
  /** The owners of those properties, as Outreach keys them: whatever else they own, they are left alone. */
  owners: Set<string>;
  /** Posted addresses not found on the roll, by their short form. */
  addresses: Set<string>;
};

/** The most properties one posted address can be: a condo building's units share one. */
const AT_ADDRESS_MAX = 100;

/**
 * Every property a posted address could be. A notice gives an address, and the roll can have several properties under
 * one (a house and the land beside it), so all their owners are left alone, not only the first one found.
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

/** A home still marked posted this long after its sale: nobody has recorded what happened, so its owner is left alone. */
const UNRECORDED_DAYS = 35;

/** Everything posted for a coming sale, or for a recent one nobody has recorded yet. A month's sale is a few dozen homes. */
export async function postedNow(ctx: QueryCtx | MutationCtx, now = Date.now()): Promise<Posted> {
  const since = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(now - UNRECORDED_DAYS * 24 * 3600_000);
  const out: Posted = { parcels: new Set(), owners: new Set(), addresses: new Set() };
  for (const county of SELLER_COUNTIES) {
    const rows = await ctx.db.query("foreclosures").withIndex("by_county_and_sale", (q) => q.eq("county", county).gte("saleDate", since)).collect();
    for (const f of rows) {
      if (f.status !== "posted") continue;
      const here = await parcelsPosted(ctx, f);
      if (!here.length) {
        const key = looseKey(f.address);
        if (key) out.addresses.add(key);
      }
      for (const p of here) {
        out.parcels.add(p._id);
        const key = OwnerGrouper.keyFor(p);
        if (key) out.owners.add(key);
      }
    }
  }
  return out;
}

/** Whether an owner's own key or this property is posted. */
export const isPosted = (posted: Posted, key: string, property?: { parcelId: Id<"parcels"> | string; address: string }) =>
  posted.owners.has(key) || Boolean(property && (posted.parcels.has(property.parcelId) || posted.addresses.has(looseKey(property.address) ?? "")));

/** An owner found through a wholesale list whose property is posted now: not to be looked up, written to, texted or sent to Leads. */
export const isHeld = (posted: Posted, c: Pick<Doc<"outreachContacts">, "kinds" | "key" | "property">) => c.kinds.includes("wholesale") && isPosted(posted, c.key, c.property);

/** Reads what's posted only when one of these owners could be held. */
export async function heldAmong(ctx: QueryCtx | MutationCtx, contacts: Array<Pick<Doc<"outreachContacts">, "kinds" | "key" | "property"> | null>) {
  const posted = contacts.some((c) => c?.kinds.includes("wholesale")) ? await postedNow(ctx) : undefined;
  return (c: Pick<Doc<"outreachContacts">, "kinds" | "key" | "property">) => Boolean(posted && isHeld(posted, c));
}
export const HELD_TEXT = "This owner has a property posted for a foreclosure sale. Do not contact them.";
