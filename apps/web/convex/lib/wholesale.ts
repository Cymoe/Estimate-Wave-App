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
  probate: { label: "Probate and inherited", blurb: "Probate or heirship papers filed, or an estate or heirs on the deed", lists: ["probate", "heirship", "inherited"] },
  lis_pendens: { label: "Lis pendens", blurb: "A lawsuit recorded against the property", lists: ["lis_pendens"] },
  divorce: { label: "Divorce", blurb: "A divorce filed by or against the owner", lists: ["divorce"] },
  eviction: { label: "Evictions (landlords)", blurb: "Landlords who filed to evict a tenant", lists: ["eviction"] },
  vacant: { label: "Vacant or moved out", blurb: "Homestead dropped, or the district's mail came back", lists: ["homestead_dropped", "mail_returned"] },
  rundown: { label: "Run-down houses", blurb: "Dilapidated, a demolition order, or serious or repeat code violations", lists: ["dilapidated", "demolition", "unsafe_building", "serious_violation", "repeat_violations"] },
  fire: { label: "Fire damage", blurb: "A building fire at the property", lists: ["fire"] },
  lien: { label: "Liens", blurb: "A debt recorded against the owner or the property", lists: ["lien"] },
  tax_suit: { label: "Sued over back taxes", blurb: "A lawsuit filed to collect property taxes", lists: ["tax_suit"] },
  out_of_state: { label: "Out-of-state, owned 20+ years", blurb: "Long-time home owners who live outside Texas", lists: ["far_long_owned"] },
  out_of_county: { label: "In Texas, out of county, owned 20+ years", blurb: "Long-time home owners whose mail goes elsewhere in Texas", lists: ["texas_long_owned"] },
  high_equity: { label: "Likely high equity", blurb: "Homes owned 20+ years, or 15+ by an owner over 65. An estimate: loans aren't checked", lists: ["likely_equity"] },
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

/** Lists that aren't a kind of record of their own: a tax suit is the same debt, and living far away or having owned it for years is no record at all. */
const NOT_A_KIND: ReadonlySet<WholesaleKey> = new Set(["best", "tax", "tax_land", "tax_suit", "out_of_state", "out_of_county", "high_equity"]);
const KINDS: ReadonlyArray<readonly string[]> = [["tax_delinquent", "tax_suit"], ...WHOLESALE_KEYS.filter((k) => !NOT_A_KIND.has(k)).map((k) => WHOLESALE[k].lists)];
const SIGNS = new Set<string>(WHOLESALE_KEYS.flatMap((k) => [...WHOLESALE[k].lists]));
/** Ranked by value: these go by the roll or the city's standing lists, not by a dated filing. */
const UNDATED: ReadonlySet<WholesaleKey> = new Set(["vacant", "rundown", "out_of_state", "out_of_county", "high_equity"]);

/** One property with records, as the owners rebuild attaches it to its owner. */
export type WholesaleProperty = Property & {
  lists: string[];
  /** When the newest court or tax record on it is from. */
  date?: string;
  owedCents?: number;
  /** The day it was owed, when the office said. */
  owedAsOf?: string;
  yearsOwed?: number;
  /** The foreclosure sale it's posted for. */
  saleDate?: string;
  /** The executor or administrator a probate names. */
  contactName?: string;
};
/** How many of an owner's properties with records a row keeps. */
export const WHOLESALE_KEEP = 20;

/**
 * Signs worked out from a home's seller score. Out of state and owned 20+ years count only together. Nothing the app
 * reads says what is owed on a home, so likely equity goes by how long they've owned it.
 */
const DERIVED: Record<string, (lists: string[]) => boolean> = {
  far_long_owned: (lists) => lists.includes("out_of_state") && lists.includes("long_owned"),
  likely_equity: (lists) => lists.includes("long_owned") || lists.includes("senior_long_owned"),
};
/** Only the records these lists go by, in a fixed order. */
export const wholesaleSigns = (lists: string[]) => [...SIGNS].filter((l) => lists.includes(l) || DERIVED[l]?.(lists));
/** How many different kinds of record a property has: probate and an estate on the deed are one kind, as are back taxes and a suit for them. */
export const kindsOn = (p: Pick<WholesaleProperty, "lists">) => KINDS.filter((k) => k.some((l) => p.lists.includes(l))).length;
export const onWholesale = (p: Pick<WholesaleProperty, "lists" | "useCode">, key: WholesaleKey) =>
  key === "best"
    ? kindsOn(p) >= 2
    : (key !== "tax_land" || isLandUse(p.useCode)) && (WHOLESALE[key].lists as readonly string[]).some((l) => p.lists.includes(l));

const DOLLAR_CAP = 1e12 - 1;
/** What a property ranks by on a list: the most owed, the most kinds of record (likely equity first among equals), else the newest record, then the value. */
function rank(p: WholesaleProperty, key: WholesaleKey): number {
  const worth = Math.min(p.valueCents ?? 0, 1e11);
  if (key === "tax" || key === "tax_land") return Math.min(p.owedCents ?? 0, DOLLAR_CAP);
  // The soonest sale first, the most valuable first within one.
  if (key === "pre_foreclosure") return 1e13 - (p.saleDate ? Date.parse(p.saleDate) : 9e12) + worth / 1e4;
  if (key === "best") return kindsOn(p) * 2e12 + (p.lists.includes("likely_equity") ? 1e12 : 0) + Math.min((p.owedCents ?? 0) + worth, DOLLAR_CAP);
  // A dated court record outranks what the roll alone says (an estate's name on the deed).
  const at = p.date && !(key === "probate" && !p.lists.includes("probate") && !p.lists.includes("heirship")) && !UNDATED.has(key) ? Date.parse(p.date) : NaN;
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
    ...(p.owedCents !== undefined ? { owedCents: p.owedCents, owedAsOf: p.owedAsOf } : {}),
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
