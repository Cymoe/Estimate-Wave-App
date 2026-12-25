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
      const p = f.parcelId ? await ctx.db.get(f.parcelId) : null;
      if (!p) {
        const key = looseKey(f.address);
        if (key) out.addresses.add(key);
        continue;
      }
      out.parcels.add(p._id);
      const key = OwnerGrouper.keyFor(p);
      if (key) out.owners.add(key);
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
