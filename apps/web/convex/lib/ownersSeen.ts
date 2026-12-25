// Who in a company sees which Outreach owners. Its own file, free of outreach.ts, so anything that reads owners can ask.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isStaff } from "./access";

type Who = Doc<"outreachLists">["definition"]["who"];

/**
 * An owner as this person may see them. The wholesale lists are for Webb Leads staff, and a company can have people who
 * aren't: for them an owner only those lists brought in isn't here (null), and one on an ordinary list too shows without
 * what the wholesale list said. `shown` is the owner as the open list has them, when that differs.
 */
export function seenAs(user: Doc<"users">, c: Doc<"outreachContacts">, shown: Doc<"outreachContacts"> = c): Doc<"outreachContacts"> | null {
  if (isStaff(user) || !c.kinds.includes("wholesale")) return shown;
  const kinds = c.kinds.filter((k) => k !== "wholesale");
  if (!kinds.length) return null;
  return {
    ...shown,
    kinds: shown.kinds.filter((k) => k !== "wholesale"),
    // The first list an owner came from gave them their reason.
    ...(broughtByWholesale(c) && shown.why === c.why ? { why: "On one of your lists" } : {}),
    ...(shown.person?.source === "probate" ? { person: undefined } : {}),
  };
}
export const seenBy = (user: Doc<"users">, rows: Doc<"outreachContacts">[]) => rows.map((c) => seenAs(user, c)).filter((c): c is Doc<"outreachContacts"> => c !== null);
/** A wholesale list is there only for staff. */
export const seesList = (user: Doc<"users">, list: Doc<"outreachLists">) => list.definition.who !== "wholesale" || isStaff(user);
export const broughtByWholesale = (c: Pick<Doc<"outreachContacts">, "kinds">) => c.kinds[0] === "wholesale";

/** Of these owners, the ones this person may act on. */
export async function seenIds(ctx: QueryCtx | MutationCtx, user: Doc<"users">, ids: Id<"outreachContacts">[]): Promise<Id<"outreachContacts">[]> {
  if (isStaff(user)) return ids;
  const owners = await Promise.all(ids.map((id) => ctx.db.get(id)));
  return ids.filter((_, i) => !owners[i] || seenAs(user, owners[i]!) !== null);
}

/**
 * The kinds left when an owner comes off a list. One a wholesale list brought in stays marked: the reason saved with
 * them is still that list's, private to staff and never written to them about.
 */
export const kindsLeft = (c: Doc<"outreachContacts">, whos: Array<Who | undefined>): Doc<"outreachContacts">["kinds"] =>
  [...new Set([...(broughtByWholesale(c) ? ["wholesale" as const] : []), ...whos.filter((w): w is Who => w !== undefined)])];
