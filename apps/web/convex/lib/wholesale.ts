// The wholesale lists (Outreach, Webb Leads staff only): owners of a property with a record that often comes before a
// sale. Each list is one kind of record; "best" is a property on two kinds or more. Unlike the likely-to-sell list
// these take lots, commercial buildings and company owners too. An owner with a property posted for the courthouse
// foreclosure sale is listed like any other.
// Pure functions, free of server imports.
import type { Property } from "./outreach";
import { isLandUse } from "./parcels";

/** Each list, what the page calls it, and the records (lib/signals.ts LISTS) that put a property on it. */
export const WHOLESALE = {
  best: { label: "Best bets", blurb: "On two or more of these lists", lists: [] },
  tax: { label: "Tax-delinquent", blurb: "Behind on property taxes, most owed first", lists: ["tax_delinquent"] },
  tax_land: { label: "Tax-delinquent land", blurb: "Empty lots and rural land behind on property taxes", lists: ["tax_delinquent"] },
  pre_foreclosure: { label: "Pre-foreclosure", blurb: "Posted for the courthouse foreclosure auction", lists: ["pre_foreclosure"] },
  probate: { label: "Probate and inherited", blurb: "Probate filed, or an estate or heirs on the deed", lists: ["probate", "inherited"] },
  lis_pendens: { label: "Lis pendens", blurb: "A lawsuit recorded against the property", lists: ["lis_pendens"] },
  divorce: { label: "Divorce", blurb: "A divorce filed by or against the owner", lists: ["divorce"] },
  eviction: { label: "Evictions (landlords)", blurb: "Landlords who filed to evict a tenant", lists: ["eviction"] },
  vacant: { label: "Vacant or moved out", blurb: "Homestead dropped, or the district's mail came back", lists: ["homestead_dropped", "mail_returned"] },
} as const satisfies Record<string, { label: string; blurb: string; lists: readonly string[] }>;
export type WholesaleKey = keyof typeof WHOLESALE;
export const WHOLESALE_KEYS = Object.keys(WHOLESALE) as WholesaleKey[];
export const isWholesaleKey = (key: string | undefined): key is WholesaleKey => key !== undefined && Object.hasOwn(WHOLESALE, key);
export type WholesaleFacet = `wholesale_${WholesaleKey}`;
export const wholesaleFacet = (key: WholesaleKey): WholesaleFacet => `wholesale_${key}`;
/** The list a facet is of, or undefined for any other facet. */
export const wholesaleKeyOf = (facet: string): WholesaleKey | undefined => {
  const key = facet.startsWith("wholesale_") ? facet.slice(10) : undefined;
  return isWholesaleKey(key) ? key : undefined;
};

/** A house in bad shape: no list of its own, but it counts toward the best bets. */
const CONDITION = ["dilapidated", "demolition", "serious_violation"];
/** Kinds of record. Land behind on taxes is the tax list's own, not a second kind. */
const KINDS: ReadonlyArray<readonly string[]> = [...WHOLESALE_KEYS.filter((k) => k !== "best" && k !== "tax_land").map((k) => WHOLESALE[k].lists), CONDITION];
const SIGNS = new Set(KINDS.flat());

/** One property with records, as the owners rebuild attaches it to its owner. */
export type WholesaleProperty = Property & {
  lists: string[];
  /** When the newest court or tax record on it is from. */
  date?: string;
  owedCents?: number;
  yearsOwed?: number;
  /** The foreclosure sale it's posted for. */
  saleDate?: string;
  /** The executor or administrator a probate names. */
  contactName?: string;
};
/** How many of an owner's properties with records a row keeps. */
export const WHOLESALE_KEEP = 20;

/** Only the records these lists go by, in a fixed order. */
export const wholesaleSigns = (lists: string[]) => [...SIGNS].filter((l) => lists.includes(l));
/** How many different kinds of record a property has: probate and an estate on the deed are one kind. */
export const kindsOn = (p: Pick<WholesaleProperty, "lists">) => KINDS.filter((k) => k.some((l) => p.lists.includes(l))).length;
export const onWholesale = (p: Pick<WholesaleProperty, "lists" | "useCode">, key: WholesaleKey) =>
  key === "best"
    ? kindsOn(p) >= 2
    : (key !== "tax_land" || isLandUse(p.useCode)) && (WHOLESALE[key].lists as readonly string[]).some((l) => p.lists.includes(l));

const DOLLAR_CAP = 1e12 - 1;
/** What a property ranks by on a list: the most owed, the most kinds of record, else the newest record, then the value. */
function rank(p: WholesaleProperty, key: WholesaleKey): number {
  const worth = Math.min(p.valueCents ?? 0, 1e11);
  if (key === "tax" || key === "tax_land") return Math.min(p.owedCents ?? 0, DOLLAR_CAP);
  // The soonest sale first, the most valuable first within one.
  if (key === "pre_foreclosure") return 1e13 - (p.saleDate ? Date.parse(p.saleDate) : 9e12) + worth / 1e4;
  if (key === "best") return kindsOn(p) * 1e12 + Math.min((p.owedCents ?? 0) + worth, DOLLAR_CAP);
  // A dated court record outranks what the roll alone says (an estate's name on the deed).
  const at = p.date && !(key === "probate" && !p.lists.includes("probate")) && key !== "vacant" ? Date.parse(p.date) : NaN;
  return Number.isFinite(at) ? at : worth;
}

/** An owner's properties on a list, the strongest first. */
export const wholesaleOn = (row: { wholesale?: WholesaleProperty[] }, key: WholesaleKey): WholesaleProperty[] =>
  (row.wholesale ?? []).filter((p) => onWholesale(p, key)).sort((a, b) => rank(b, key) - rank(a, key) || a.parcelId.localeCompare(b.parcelId));

/** The wholesale lists an owner is on, each with what it's sorted by. */
export function wholesaleFacets(row: { wholesale?: WholesaleProperty[] }): Array<{ facet: WholesaleFacet; sort: number }> {
  if (!row.wholesale?.length) return [];
  return WHOLESALE_KEYS.flatMap((key) => {
    const [top] = wholesaleOn(row, key);
    return top ? [{ facet: wholesaleFacet(key), sort: rank(top, key) }] : [];
  });
}

/** Two reads of the same property (the roll's and the records') as one. */
export function mergeWholesale(had: WholesaleProperty | undefined, p: WholesaleProperty): WholesaleProperty {
  if (!had) return { ...p, lists: wholesaleSigns(p.lists) };
  return {
    ...had,
    lists: wholesaleSigns([...had.lists, ...p.lists]),
    ...(p.date && (!had.date || p.date > had.date) ? { date: p.date } : {}),
    ...(p.owedCents !== undefined ? { owedCents: p.owedCents } : {}),
    ...(p.yearsOwed !== undefined ? { yearsOwed: p.yearsOwed } : {}),
    ...(p.saleDate && (!had.saleDate || p.saleDate < had.saleDate) ? { saleDate: p.saleDate } : {}),
    ...(p.contactName ? { contactName: p.contactName } : {}),
  };
}

/** An owner's properties worth keeping on the row: on at least one list, the most kinds of record first. */
export const keepWholesale = (all: Iterable<WholesaleProperty>): WholesaleProperty[] =>
  [...all]
    .filter((p) => WHOLESALE_KEYS.some((k) => onWholesale(p, k)))
    .sort((a, b) => rank(b, "best") - rank(a, "best") || a.parcelId.localeCompare(b.parcelId))
    .slice(0, WHOLESALE_KEEP);
