// Outreach: who's on the Midland roll, grouped into the people a contractor
// wants to reach. Pure functions: outreach.ts reads and writes, these decide
// what an owner is and what a list means.
//
// The roll holds one row per parcel. Grouped by owner and mailing address it
// becomes one row per owner, with how many properties they hold and of what
// kind. Grouped by mailing address alone it finds the offices that get the
// tax bills for several owners' properties: property managers, in practice.
import { HAZARDS, HAZARD_LABELS, matchesHazards, type HazardKey, type HazardRules, type Hazards } from "./landHazards";
import { kindOfBusiness } from "./outlets";
import { MIDLAND_PARCELS, addressKey, isCommercialUse, isCompanyOwner, isLandUse, isMultifamilyUse, isResidentialUse, landKind, ownerName, parcelKind, type ParcelKind, storageOperator, streetKey } from "./parcels";
import { tradesForPermit } from "./permits";
import { tradeLabel } from "./workTypes";
import { saleLabel } from "./foreclosures";
import { WHOLESALE, isWholesaleKey, keepWholesale, mergeWholesale, wholesaleFacet, wholesaleFacets, wholesaleKeyOf, wholesaleOn, type WholesaleFacet, type WholesaleKey, type WholesaleProperty } from "./wholesale";

export type Mailing = { address?: string; city?: string; state?: string; zip?: string };

/** One parcel as the rebuild reads it: just what grouping needs. */
export type Condensed = {
  id: string;
  /** Land: what the roll itself says that the wholesale lists go by ("inherited", "mail_returned"). Homes are scored apart. */
  signs?: string[];
  siteAddress: string;
  street?: string;
  useCode: string;
  /** The district's own land code, where the roll has one (lib/parcels.ts isStorageParcel). */
  landUse?: string;
  /** BatchData's land use code, where it has the parcel. */
  vendorUse?: string;
  owner: string;
  mailing: Mailing;
  ownerOccupied: boolean;
  companyOwned: boolean;
  marketValueCents?: number;
  deedDate?: string;
  /** Owner's recorded acres. A shared parcel can have a separate full legal size. */
  acres?: number;
  tractAcres?: number;
  legal?: string;
  improved?: boolean;
  /** Midland land: how much of it each flood zone and wetland covers. Absent: not checked. */
  hazards?: Hazards;
  /** Who the owner bought it from, where the deed history has been read (Midland's storage and industrial parcels). */
  boughtFrom?: string;
};

/** Kept on land owners so the filter can inspect parcels without scanning the county roll per preview. */
export type LandParcel = Property & { acres?: number; tractAcres?: number; deedDate?: string; improved?: boolean; legal?: string; hazards?: Hazards };
export const LAND_CACHE_MAX = 512;

/** A property as a row shows it; `owner` rides along only where a lookup from an address needs the deed holder (the tenant list). */
export type Property = { parcelId: string; address: string; useCode: string; valueCents?: number; owner?: string };

/** A public record on one of an owner's properties, as the rebuild attaches it (lib/signals.ts). */
export type OwnerSignal = { kind: "code_violation" | "dilapidated" | "demolition" | "stalled_permit"; detail: string; date: string };
/** A person named on a contractor's permits, with what the permit gave for them. */
export type OwnerContact = { role?: string; person?: string; phone?: string; email?: string };

export type OwnerRow = {
  key: string;
  /**
   * Contractor or designer: a company on the city's permits, not an owner on
   * the roll; its parcels are permits. A designer is the architect or
   * engineer applying. An occupant is a business in a space it doesn't own
   * (a tenant); its parcels are its locations. A realtor is a licensed
   * agent or broker (TREC), who owns nothing here: no parcels at all. A
   * seller is a past owner of a storage or industrial building, from the
   * deed history: its parcels are the ones it sold, `storage` and
   * `industrial` how many of each with the newest sale as their deed, and
   * its mailing address the roll's when it still holds something here.
   */
  kind: "owner" | "office" | "contractor" | "designer" | "occupant" | "realtor" | "seller";
  name: string;
  company: boolean;
  mailing: Mailing;
  parcels: number;
  residential: number;
  multifamily: number;
  commercial: number;
  totalValueCents: number;
  maxValueCents: number;
  homeValueCents?: number;
  rentalValueCents?: number;
  commercialValueCents?: number;
  multifamilyValueCents?: number;
  /**
   * Self-storage and industrial buildings, counted among the commercial ones too: how many, the most valuable, the
   * newest deed among them (roughly when they last bought one), and how many they bought within RECENT_BUY_YEARS.
   */
  storage?: number;
  storageValueCents?: number;
  storageDeed?: string;
  storageRecent?: number;
  industrial?: number;
  industrialValueCents?: number;
  industrialDeed?: string;
  industrialRecent?: number;
  /**
   * Land with no home or business on it (vacant lots, farm and ranch land, rural acreage, a builder's lots), counted
   * apart: never among `parcels`, the values or the deeds above, so adding land changed no other list. How many pieces,
   * how many of them lots and how many rural, the most valuable, the acres in all and of the rural land, and the
   * newest and the oldest deed among them.
   */
  land?: number;
  landParcels?: LandParcel[];
  lots?: number;
  rural?: number;
  landValueCents?: number;
  landAcres?: number;
  ruralAcres?: number;
  landDeed?: string;
  landSince?: string;
  /** Who they bought their storage or industrial buildings from, the newest purchases first (FROM_KEEP at most), where the deed history has been read. */
  storageFrom?: BoughtFrom[];
  industrialFrom?: BoughtFrom[];
  /** A storage owner's name on the sign ("KO Storage" for KOSF II MIDLAND LLC), from the known operators or the sales-tax permit at the address. */
  brand?: string;
  /** Seller: what they sold, newest first (SALES_KEEP at most), and how many properties they still hold on the roll here. */
  sales?: Sale[];
  holds?: number;
  /** Owner: what they sold before on any property with a deed history here, newest first (SOLD_BEFORE_KEEP at most). */
  soldBefore?: PastSale[];
  /** Owner: how many of what they hold they bought within ACTIVE_BUY_YEARS. */
  boughtRecent?: number;
  /** Owner: how many they resold within FLIP_MONTHS of buying, over the last FLIP_YEARS. */
  flips?: number;
  /** Seller: of the commercial buildings, apartment buildings and houses they sold within SELLER_YEARS, how many, the most valuable, and the newest sale. */
  sold?: Partial<Record<RecentSold, { count: number; valueCents: number; date?: string }>>;
  ownerOccupied: boolean;
  outOfState: boolean;
  latestDeed?: string;
  /** The deed on the home they live in. */
  homeDeed?: string;
  useCodes: string[];
  streets: string[];
  tops: Record<string, Property>;
  owners?: number;
  /** The newest public records on their properties (SIGNAL_KEEP at most), newest first. */
  signals?: OwnerSignal[];
  /** The trades whose work this is: what the violations call for, or what a contractor's permits are for. */
  trades?: string[];
  /** When the newest signal or permit was. */
  latestAt?: string;
  /** Contractor or occupant: the people its permits (or its sales-tax permit) name, free to use. */
  contacts?: OwnerContact[];
  /** Occupant: which sources named it (occupancy, permit, outlet), what kind of business the Comptroller says it is, and the taxpayer behind it. */
  sources?: OccupantSource[];
  businessKind?: string;
  taxpayer?: string;
  /** Realtor: the license, and the brokerage they hang it with. */
  license?: RealtorLicense;
  brokerage?: string;
  /** The seller lists their highest-scoring home is on (signals.ts, lib/signals.ts LISTS) and its score: how likely they are to sell. */
  seller?: SellerHint;
  /** Their properties with records the wholesale lists go by (lib/wholesale.ts): lots and company owners too. */
  wholesale?: WholesaleProperty[];
};

/** A home's motivated-seller score and the lists behind it, as signals.ts stacks them. */
export type SellerHint = { score: number; lists: string[] };
/** The least score that puts a homeowner on the likely-to-sell list: two signs at the least, or one strong one. */
export const LIKELY_SELLER_MIN = 2;

/** An earlier owner someone bought from, and the deed's date. */
export type BoughtFrom = { name: string; date?: string };
/** How many sellers a row keeps. */
export const FROM_KEEP = 4;
/**
 * What a past owner sold: a storage or industrial building (all of their history), or a commercial building, an
 * apartment building or a house (sales within SELLER_YEARS).
 */
export type SoldKind = ParcelKind | "commercial" | "multifamily" | "home";
/** The kinds of sale kept only within SELLER_YEARS, each its own list. */
export const RECENT_SOLD = ["commercial", "multifamily", "home"] as const;
export type RecentSold = (typeof RECENT_SOLD)[number];
/** How far back a commercial, apartment or house sale counts. */
export const SELLER_YEARS = 2;
/** The kind a parcel's sale is, by the state's use code: a storage or industrial building counts as commercial too. */
export function soldKindOf(useCode: string): RecentSold | undefined {
  if (isCommercialUse(useCode)) return "commercial";
  if (isMultifamilyUse(useCode)) return "multifamily";
  if (isResidentialUse(useCode)) return "home";
  return undefined;
}
/** A building a past owner sold: where, to whom (with the name on the sign when known), and when. */
export type Sale = { kind: SoldKind; parcelId: string; address: string; useCode: string; valueCents?: number; to: string; date?: string };
/** How many sales a past owner's row keeps. */
export const SALES_KEEP = 8;
/** One sale an owner made before, from any property's deed history: `kind` only for a storage or industrial building. */
export type PastSale = { kind?: "storage" | "industrial"; parcelId: string; address: string; useCode: string; valueCents?: number; to: string; date?: string; heldMonths?: number };
/** A property bought within this many years counts towards an active buyer; ACTIVE_BUYS or more make one. */
export const ACTIVE_BUY_YEARS = 2;
export const ACTIVE_BUYS = 2;
/** A resale this many months or fewer after buying is a flip, counted over the last FLIP_YEARS. */
export const FLIP_MONTHS = 24;
export const FLIP_YEARS = 3;
/** Whole months between two ISO dates. */
export function monthsBetween(from: string, to: string): number {
  const [a, b] = [new Date(`${from}T12:00:00Z`), new Date(`${to}T12:00:00Z`)];
  return Math.max(0, (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) - (b.getUTCDate() < a.getUTCDate() ? 1 : 0));
}
/** How many earlier sales an owner's row keeps. */
export const SOLD_BEFORE_KEEP = 25;

export type RealtorLicense = {
  number: string;
  type: "agent" | "broker";
  /** When first licensed, when the current license runs out, and since when they've been with the brokerage (ISO dates). */
  since?: string;
  expires?: string;
  withBrokerageSince?: string;
  /** A broker: how many agents hang their licenses with them. */
  sponsors?: number;
  supervisor: boolean;
};

export const FACETS = ["investor", "builder", "office", "commercial", "portfolio", "multifamily", "storage", "industrial", "homeowner", "absentee", "out_of_state", "buyer", "long_owned", "violation", "stalled", "contractor", "designer", "occupant", "realtor", "storage_seller", "industrial_seller", "commercial_seller", "multifamily_seller", "home_seller", "likely_seller", "active_buyer", "flipper", "land", "lot", "rural", "acres", "land_buyer", "land_long"] as const;
export type Facet = (typeof FACETS)[number] | WholesaleFacet;

export const WHO = ["investor", "builder", "manager", "commercial", "portfolio", "multifamily", "storage", "industrial", "wealthy", "recent_buyer", "absentee", "long_owned", "violation", "stalled", "contractor", "designer", "occupant", "realtor", "storage_seller", "industrial_seller", "commercial_seller", "multifamily_seller", "home_seller", "likely_seller", "active_buyer", "flipper", "land", "custom"] as const;
/** "wholesale" is kept out of WHO, which is what the assistant and connected tools may ask for: those lists are for staff, by hand. */
export type Who = (typeof WHO)[number] | "wholesale";

export type Definition = {
  county: string;
  who: Who;
  useCodes?: string[];
  minValueCents?: number;
  maxValueCents?: number;
  /** How many they hold at least: properties, or for portfolio owners commercial buildings, or for contractors and designers permits. */
  minParcels?: number;
  /** At least this many homes they rent out (their residential properties, less the one they live in): landlords, not commercial holders. */
  minRentals?: number;
  ownerOccupied?: boolean;
  companyOwned?: boolean;
  outOfState?: boolean;
  zips?: string[];
  streets?: string[];
  deedWithinDays?: number;
  /** long_owned: the home held at least this long (default LONG_OWNED_YEARS). land: a piece of land held at least this long. */
  ownedForDays?: number;
  /** land: only owners of lots (vacant lots, a builder's lots), or only of rural land (farm, ranch, acreage). */
  land?: "lot" | "rural";
  /** land: at least this many acres of land in all (of rural land, with land "rural"). */
  minAcres?: number;
  sellerLists?: string[];
  minSellerLists?: number;
  /** wholesale: which of the lists (lib/wholesale.ts WHOLESALE). */
  wholesale?: WholesaleKey;
  /** Land filters apply to each parcel before the qualifying holdings are counted. */
  minParcelAcres?: number;
  maxParcelAcres?: number;
  maxParcels?: number;
  landOwner?: "individual" | "company" | "trust";
  landMail?: "local" | "texas" | "outside";
  landArea?: string;
  unimproved?: boolean;
  exclusiveLand?: boolean;
  /** land: flood zones and wetlands to leave out or to require (each "only" must be there), per parcel. */
  landHazards?: HazardRules;
  /** With landHazards: one covering less than this percent of the parcel is ignored. */
  hazardMinPercent?: number;
  /** With landHazards: keep land the maps couldn't settle. Left out otherwise. */
  includeUnchecked?: boolean;
  /** violation, stalled, contractor: only owners whose records call for one of these trades. */
  trades?: string[];
  /** violation, stalled, contractor: the newest record within this many days. */
  withinDays?: number;
  limit?: number;
};

export const INVESTOR_PARCELS = 3;
export const OFFICE_PARCELS = 5;
export const OFFICE_OWNERS = 2;
/** "Wealthy" unless the ask names a number: a home worth $1M or more. */
export const WEALTHY_DEFAULT_CENTS = 100_000_000;
export const BUYER_DEFAULT_DAYS = 90;
/** Deeds older than this don't make the buyer facet at all. */
export const BUYER_FACET_DAYS = 730;
/** A home held this long is on the long-owned list: its roof, windows and systems are due. */
export const LONG_OWNED_YEARS = 20;
/** Signals this old still put an owner on the violation and stalled lists (lib/signals.ts counts code cases for as long). */
export const SIGNAL_YEARS = 2;
/** Permits this recent make a company an active contractor. */
export const CONTRACTOR_DAYS = 180;
/** A business that arrived within this many days is on the tenant list: moved in, about to build out or just did. */
export const OCCUPANT_DAYS = 365;
/** The start of the permit window, fixed once per read: a page cursor only continues the very same query, so every page must ask from the same instant. */
/** The start of the arrivals window for tenants, fixed once per read like permitsSince. */
export const occupantsSince = (now = Date.now()) => new Date(now - OCCUPANT_DAYS * 24 * 3600_000).toISOString();
export const permitsSince = (now = Date.now()) => new Date(now - CONTRACTOR_DAYS * 24 * 3600_000).toISOString();
/** This many commercial buildings make a portfolio owner: the landlord with the storefronts, whose roofs and systems come up in turn. */
export const PORTFOLIO_BUILDINGS = 2;
/** A storage or industrial building bought within this many years marks its owner a recent buyer; two or more, an active one. */
export const RECENT_BUY_YEARS = 5;
/** How many signals an owner row keeps, newest first. */
export const SIGNAL_KEEP = 6;
/** How many permit contacts a contractor row keeps. */
export const CONTACT_KEEP = 5;
export const MAX_ROWS = 500;
/** A list holds up to this many at once; the rest load page by page. */
export const DEFAULT_ROWS = 500;
const MAX_STREETS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Homebuilders: dozens of spec homes and lots on the roll, but not investors. */
const BUILDER = /\b(HOMES|HOMEBUILDERS?|BUILDERS?|BUILDING CO|CONSTRUCTION|DEVELOPMENT|HORTON|LENNAR)\b/;
// The roll writes "MIDLAND COUNTY" and "MIDLAND COUNTY HOSPITAL DISTRICT", so a name
// ending in COUNTY or DISTRICT is a government too; "COUNTY LINE LLC" is not.
const NOT_INVESTOR = /\b(CITY OF|COUNTY OF|STATE OF|ISD|SCHOOL|COLLEGE|UNIVERSITY|CHURCH|MINISTRIES|CEMETERY|FOUNDATION|HOA|HOMEOWNERS|ASSOCIATION|ASSN|AUTHORITY|BANK|CREDIT UNION|MORTGAGE|HOUSING|HABITAT|UNITED STATES|USA)\b|\b(COUNTY|DISTRICT)$/;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** An owner's name upper-cased, without its periods, commas and quotes, a trailing "&" or "ET AL". Hyphens stay: a company's numbering ("ALPHA 1-54 LLC") reads off them (familyKey). */
function plainName(owner: string): string {
  return squash(
    owner
      .toUpperCase()
      .replace(/[.,'"]/g, " ")
      .replace(/\s*&\s*$/, "")
      .replace(/\s+(ET\s?AL|ETAL|ET\s?UX|ETUX|ET\s?VIR|ETVIR)\b.*$/, ""),
  );
}

/**
 * One spelling of an owner, so "SMITH JOHN &", "SMITH JOHN ET AL" and "Smith, John" group together; and with a
 * hyphen or a slash read as a space, so do "KOSF II MIDLAND LLC" and "KOSF II-MIDLAND LLC" (the district files KO
 * Storage's largest Midland property under the second).
 */
export function ownerKey(owner: string): string {
  return squash(plainName(owner).replace(/[-/]/g, " "));
}

/** Land lists exclude identifiable institutions. The investor list also screens out ordinary
 * names such as Church, USA Holdings LLC and Southwest Housing LLC, which can hold land. */
export function isInstitutionalLandOwner(name: string): boolean {
  const key = ownerKey(name);
  if (/\b(?:LLC|L L C|PLLC|LLP|LP|L P|LTD|PARTNERSHIP)\b/.test(key)) return false;
  if (/^(?:CITY OF|COUNTY OF|STATE OF|UNIVERSITY OF|TEXAS DEPT OF|TEXAS DEPARTMENT OF|CHURCH OF)\b/.test(key)) return true;
  if (/^(?:UNITED STATES(?: OF AMERICA)?|USA|U S A)$/.test(key)) return true;
  if (/\b(?:ISD|I S D|SCHOOLS?|COLLEGE|UNIVERSITY|DISTRICT|COUNTY|MINISTRIES|CEMETERY|FOUNDATION|HOA|HOMEOWNERS? (?:ASSOCIATION|ASSN)|HOUSING AUTHORITY|HABITAT FOR HUMANITY|CREDIT UNION|BANK)(?: INC| NA| N A)?$/.test(key)) return true;
  // The district also files people surname first, so "Church John" alone is ambiguous.
  return /\bCHURCH (?:OF|IN|INC)\b|\b(?:BAPTIST|METHODIST|EPISCOPAL|CATHOLIC|LUTHERAN|PRESBYTERIAN|CHRISTIAN|BIBLE|COMMUNITY|FELLOWSHIP|GRACE|TRINITY|FIRST) CHURCH\b/.test(key);
}

/**
 * A stored owner key as ownerKey would write it today, for the keys saved before hyphens and slashes were read as
 * spaces: an owner's ("NAME|where the bill goes") and a past owner's ("seller:NAME"). Every other kind of key (an
 * office, a contractor, a tenant, an agent) isn't made from an owner's name and is returned as it is.
 */
export function rekeyOwner(key: string): string {
  if (key.startsWith("seller:")) return `seller:${ownerKey(key.slice(7))}`;
  if (/^[a-z]+:/.test(key)) return key;
  const at = key.indexOf("|");
  return at < 0 ? ownerKey(key) : `${ownerKey(key.slice(0, at))}${key.slice(at)}`;
}

const LEGAL_WORDS = new Set(["LLC", "L", "C", "LP", "P", "LLP", "LLLP", "LTD", "INC", "CORP", "CORPORATION", "CO", "COMPANY", "PC", "PLLC"]);
const NUMBERING = /^(\d+(-\d+)?|#\d+|I|II|III|IV|V|VI|VII|VIII|IX|X)$/;

/**
 * One family for a company's sister entities: "NUKA HIVA ALPHA 1-54 LLC",
 * "Nuka Hiva Alpha 55-106, LLC" and "NUKA HIVA ALPHA LLC" all give
 * "NUKA HIVA ALPHA". Only the legal words and the numbering go, so
 * "MIDLAND TX PROPERTIES" and "MIDLAND HOLDINGS" stay apart. A stem too
 * short to tell companies apart ("SMITH", "MIDLAND") forms no family.
 */
export function familyKey(name: string): string | undefined {
  const words = plainName(name).replace(/[^A-Z0-9#\- ]/g, " ").split(/\s+/).filter(Boolean);
  while (words.length && (LEGAL_WORDS.has(words[words.length - 1]) || NUMBERING.test(words[words.length - 1]) || (words.length > 2 && words[words.length - 1].length === 1))) words.pop();
  const stem = words.filter((w) => !LEGAL_WORDS.has(w) && !NUMBERING.test(w)).join(" ");
  if (!stem || (stem.split(" ").length < 2 && stem.length < 8)) return undefined;
  return stem;
}

/** One spelling of a mailing address, with the zip, so two owners billed at one office share it. */
export function mailKey(mailing: Mailing): string | undefined {
  const line = addressKey(mailing.address);
  if (!line) return undefined;
  return `${line}|${(mailing.zip ?? "").slice(0, 5)}`;
}

/** The business named on a "C/O ACME MANAGEMENT" mailing line. */
export function careOf(address: string | undefined): string | undefined {
  const m = (address ?? "").trim().match(/^(?:C\/O|%|ATTN:?|C\s?O:?)\s+(.+)$/i);
  const name = m ? squash(m[1]).replace(/[.,]+$/, "") : undefined;
  return name && !/^\d/.test(name) ? name.toUpperCase() : undefined;
}

const TX = new Set(["TX", "TEXAS"]);
export const outOfState = (mailing: Mailing) => Boolean(mailing.state) && !TX.has(mailing.state!.trim().toUpperCase());

const KEEP_UPPER = new Set(["LLC", "LLP", "LP", "LTD", "INC", "PC", "PLLC", "II", "III", "IV", "DBA", "USA", "TX", "ISD", "HOA", "PO", "LLLP"]);
/** "OAK PLAZA LLC" → "Oak Plaza LLC"; a person as ownerName gives it. */
export function displayName(owner: string): string {
  return ownerName(owner)
    .split(" ")
    .map((w) => (KEEP_UPPER.has(w.toUpperCase()) ? w.toUpperCase() : w))
    .join(" ");
}

/** "A", "A and B", or with more than it names "A, B and others". */
const listOf = (names: string[], more = false) => (more ? `${names.join(", ")} and others` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));

/** The other side of a sale as a line names them: the name on the sign first, when the records have only the LLC behind it ("KO Storage (Kosf II Midland LLC)"). */
export const signedName = (owner: string) => {
  const sign = storageOperator(owner);
  return sign ? `${sign} (${displayName(owner)})` : displayName(owner);
};

/** "$4.2M", "$850K", "$52,674". */
export function shortMoney(cents: number): string {
  const dollars = cents / 100;
  if (dollars >= 1_000_000) return `$${(dollars / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (dollars >= 100_000) return `$${Math.round(dollars / 1_000)}K`;
  return `$${Math.round(dollars).toLocaleString("en-US")}`;
}

const monthYear = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "0.34 acres", "12.5 acres", "1,240 acres". */
export const acresText = (acres: number) => `${acres.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${acres === 1 ? "acre" : "acres"}`;

const value = (p: Condensed) => p.marketValueCents ?? 0;
const property = (p: Condensed): Property => ({ parcelId: p.id, address: p.siteAddress, useCode: p.useCode, valueCents: p.marketValueCents });
/** How many distinct owners an office remembers by name; past this only the count grows, and it's already well past OFFICE_OWNERS. */
const OFFICE_NAMES = 50;
/** Where the owners rebuild records how it went (permitSources). */
export const OWNERS_SOURCE = "midland-owners";
/** Where a county's owners build records how it went (and its facet counts): Midland's keeps its first name. */
export const ownersSource = (county: string) => (county === "Midland" ? OWNERS_SOURCE : `${county.toLowerCase()}-owners`);
/** Where the daily records pass (outreachRefresh.ts) records how it went. */
export const REFRESH_SOURCE = "midland-owners-records";
/** Bumped when the facets or rows change shape: the deploy rebuilds owners made by an older version. */
export const OWNERS_VERSION = 28;
/** A build id for the owners table: the instant it started, then a few random characters, so ids sort by time. */
export const newBuildId = () => `${new Date().toISOString()}|${Math.random().toString(36).slice(2, 8)}`;
/** What unlocking a contact's phone and email costs, charged only when the trace finds something. */
export const UNLOCK_CENTS = 100;
/** A company owner's phone: the person behind it is found in the filings first, then traced, so it costs more. */
export const COMPANY_UNLOCK_CENTS = 200;
/**
 * The most a batch of phones can charge once the free ones are used: the free lookups go to the cheapest first, so a
 * balance check never asks for less than the run could cost.
 */
export const phonesCost = (prices: number[], free: number) =>
  [...prices].sort((a, b) => a - b).slice(Math.max(0, free)).reduce((sum, c) => sum + c, 0);
/** Every company's first phones found are free, so a new one sees a real number before paying for any. */
export const FREE_LOOKUPS = 5;
/** How many of them a company has left. */
export const freeLookupsLeft = (organization: { outreachFreeUsed?: number }) => Math.max(0, FREE_LOOKUPS - (organization.outreachFreeUsed ?? 0));
/** What a research answer costs, charged only when the AI found something worth saying. */
export const RESEARCH_CENTS = 25;
/** The question the research column answers unless the company asks another. */
export const DEFAULT_RESEARCH_QUESTION =
  "Who is this owner, what do they do, and is there any sign of planned construction, renovation, expansion or a recent sale?";

/**
 * Pass one over the roll: how many parcels each mailing address gets the
 * bills for, and whether from more than one owner. Three small fields per
 * address, so 50,000 addresses are a few megabytes.
 */
export class AddressCounter {
  private counts = new Map<string, { n: number; first: string; multi: boolean }>();

  add(p: Condensed) {
    // Land isn't counted: an office is where the bills for buildings go.
    if (isLandUse(p.useCode)) return;
    const ok = ownerKey(p.owner);
    const mk = ok ? mailKey(p.mailing) : undefined;
    if (!ok || !mk) return;
    const c = this.counts.get(mk);
    if (!c) this.counts.set(mk, { n: 1, first: ok, multi: false });
    else {
      c.n++;
      if (!c.multi && c.first !== ok) c.multi = true;
    }
  }

  addAll(rows: Condensed[]) {
    for (const p of rows) this.add(p);
    return this;
  }

  /** The mailing addresses that might be offices: OFFICE_PARCELS or more parcels from more than one owner. */
  candidates(): Set<string> {
    const out = new Set<string>();
    for (const [mk, c] of this.counts) if (c.n >= OFFICE_PARCELS && c.multi) out.add(mk);
    return out;
  }
}

/** One owner (or office) as the roll is read: totals and the best of each kind, never the parcels themselves. Arrays, not Sets: smaller. */
type Acc = {
  key: string;
  kind: "owner" | "office";
  mailing: Mailing;
  owner: string;
  company: boolean;
  parcels: number;
  homes: number;
  rentals: number;
  commercial: number;
  multifamily: number;
  total: number;
  max: number;
  homeMax?: number;
  rentalMax?: number;
  commercialMax?: number;
  multifamilyMax?: number;
  storage?: number;
  storageMax?: number;
  storageDeed?: string;
  storageRecent?: number;
  industrial?: number;
  industrialMax?: number;
  industrialDeed?: string;
  industrialRecent?: number;
  storageFrom?: BoughtFrom[];
  industrialFrom?: BoughtFrom[];
  land?: number;
  lots?: number;
  rural?: number;
  landMax?: number;
  landParcels?: LandParcel[];
  landAcres?: number;
  ruralAcres?: number;
  landDeed?: string;
  landSince?: string;
  /** The acres of the rural tract kept as the row's "rural" property. */
  ruralTopAcres?: number;
  brand?: string;
  latestDeed?: string;
  boughtRecent?: number;
  /** The deed on the home they live in (the newest, when they own several). */
  homeDeed?: string;
  useCodes: string[];
  streets: string[];
  tops: Record<string, Property>;
  /** Office only: the distinct owners billed here with how often each (the most common names it when there's no c/o line), and any past OFFICE_NAMES. */
  names?: Array<[string, number]>;
  extraOwners?: number;
  signals?: OwnerSignal[];
  seller?: SellerHint;
  wholesale?: Map<string, WholesaleProperty>;
};

/**
 * What the grouping knows beyond the roll: the storage businesses with a sales-tax permit, by the address they sell
 * from; and of those, the addresses with a self-storage permit by its industry code (NAICS 531130), which make a
 * property storage even where the district codes it as a home (an RV and boat yard beside the owner's house).
 */
export type Hints = { storageAt?: Map<string, string>; selfStorageAt?: Set<string> };

function fold(acc: Acc, p: Condensed, hints: Hints = {}) {
  const v = value(p);
  const top = (k: string) => {
    const t = acc.tops[k];
    if (!t || v > (t.valueCents ?? 0)) acc.tops[k] = property(p);
  };
  // A storage or industrial building counted as its own kind too, with when it was bought and from whom.
  const countKind = (kind: ParcelKind) => {
    acc[kind] = (acc[kind] ?? 0) + 1;
    acc[`${kind}Max`] = Math.max(acc[`${kind}Max`] ?? 0, v);
    top(kind);
    if (p.deedDate) {
      if (!acc[`${kind}Deed`] || p.deedDate > acc[`${kind}Deed`]!) acc[`${kind}Deed`] = p.deedDate;
      if (Date.now() - Date.parse(`${p.deedDate}T12:00:00Z`) <= RECENT_BUY_YEARS * 365.25 * DAY_MS) acc[`${kind}Recent`] = (acc[`${kind}Recent`] ?? 0) + 1;
    }
    // Who they bought from: each seller once, at their newest deed, the newest FROM_KEEP kept.
    if (p.boughtFrom) {
      const name = signedName(p.boughtFrom);
      const from = (acc[`${kind}From`] ?? []).filter((f) => f.name !== name || (f.date ?? "") > (p.deedDate ?? ""));
      if (!from.some((f) => f.name === name)) from.push({ name, ...(p.deedDate ? { date: p.deedDate } : {}) });
      acc[`${kind}From`] = from.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.name.localeCompare(b.name)).slice(0, FROM_KEEP);
    }
  };
  // Land is counted on its own and nowhere else: not a property among `parcels`, not in the values or the deeds the
  // other lists read, so an owner's lots never make them an investor or their newest deed a home purchase.
  const land = landKind(p.useCode);
  if (land) {
    acc.land = (acc.land ?? 0) + 1;
    if (acc.kind === "owner" && acc.land <= LAND_CACHE_MAX) {
      (acc.landParcels ??= []).push({
        ...property(p), acres: p.acres, deedDate: p.deedDate, improved: p.improved, legal: p.legal,
        ...(p.tractAcres !== undefined ? { tractAcres: p.tractAcres } : {}),
        ...(p.hazards ? { hazards: p.hazards } : {}),
      });
    }
    acc.landMax = Math.max(acc.landMax ?? 0, v);
    acc.landAcres = (acc.landAcres ?? 0) + (p.acres ?? 0);
    top("land");
    if (land === "lot") {
      acc.lots = (acc.lots ?? 0) + 1;
      top("lot");
    } else {
      acc.rural = (acc.rural ?? 0) + 1;
      acc.ruralAcres = (acc.ruralAcres ?? 0) + (p.acres ?? 0);
      // The biggest tract, not the most valuable: acres are what a ranch is.
      if (!acc.tops.rural || (p.tractAcres ?? p.acres ?? 0) > (acc.ruralTopAcres ?? 0)) {
        acc.tops.rural = property(p);
        acc.ruralTopAcres = p.tractAcres ?? p.acres ?? 0;
      }
    }
    if (p.deedDate) {
      if (!acc.landDeed || p.deedDate > acc.landDeed) acc.landDeed = p.deedDate;
      if (!acc.landSince || p.deedDate < acc.landSince) acc.landSince = p.deedDate;
    }
    if (!acc.useCodes.includes(p.useCode)) acc.useCodes.push(p.useCode);
    const road = p.street ?? undefined;
    if (road && acc.streets.length < MAX_STREETS && !acc.streets.includes(road)) acc.streets.push(road);
    return;
  }
  acc.parcels++;
  acc.total += v;
  if (v > acc.max) acc.max = v;
  top("all");
  if (isResidentialUse(p.useCode)) {
    // A self-storage business on a property the district codes as a home (an RV and boat yard beside the house):
    // storage too, under the name on its permit.
    const key = addressKey(p.siteAddress);
    if (hints.selfStorageAt?.has(key)) {
      if (!acc.brand) acc.brand = hints.storageAt?.get(key);
      countKind("storage");
    }
    if (p.ownerOccupied) {
      acc.homes++;
      acc.homeMax = Math.max(acc.homeMax ?? 0, v);
      top("home");
      if (p.deedDate && (!acc.homeDeed || p.deedDate > acc.homeDeed)) acc.homeDeed = p.deedDate;
    } else {
      acc.rentals++;
      acc.rentalMax = Math.max(acc.rentalMax ?? 0, v);
      top("rental");
    }
  } else if (isCommercialUse(p.useCode)) {
    acc.commercial++;
    acc.commercialMax = Math.max(acc.commercialMax ?? 0, v);
    top("commercial");
    // A storage or industrial building is a commercial one too; it's also counted as its own kind, with when it was bought.
    // A storage business with a sales-tax permit at this address makes it storage whatever the land code says, and gives its name.
    const outlet = hints.storageAt?.get(addressKey(p.siteAddress));
    const kind = parcelKind(p, Boolean(outlet));
    if (kind === "storage" && !acc.brand) acc.brand = storageOperator(p.owner) ?? outlet;
    if (kind) countKind(kind);
  } else if (isMultifamilyUse(p.useCode)) {
    acc.multifamily++;
    acc.multifamilyMax = Math.max(acc.multifamilyMax ?? 0, v);
    top("multifamily");
  }
  if (p.deedDate && (!acc.latestDeed || p.deedDate > acc.latestDeed)) acc.latestDeed = p.deedDate;
  if (p.deedDate && Date.now() - Date.parse(`${p.deedDate}T12:00:00Z`) <= ACTIVE_BUY_YEARS * 365.25 * DAY_MS) acc.boughtRecent = (acc.boughtRecent ?? 0) + 1;
  if (!acc.useCodes.includes(p.useCode)) acc.useCodes.push(p.useCode);
  const street = p.street ?? streetKey(p.siteAddress);
  if (street && acc.streets.length < MAX_STREETS && !acc.streets.includes(street)) acc.streets.push(street);
}

const fresh = (key: string, kind: Acc["kind"], mailing: Mailing, owner: string, company: boolean): Acc => ({
  key, kind, mailing, owner, company, parcels: 0, homes: 0, rentals: 0, commercial: 0, multifamily: 0, total: 0, max: 0,
  useCodes: [], streets: [], tops: {},
});

// Keep the Midland roll's thousandths when totaling parcels or testing combined minimums.
const roundAcres = (acres: number) => Math.round(acres * 1000) / 1000;
/** Land held this long is on the long-held land list. */
export const LAND_LONG_YEARS = 20;

/** The owner row an accumulator has become. */
function rowFor(acc: Acc, name: string, company: boolean): OwnerRow {
  return {
    key: acc.key,
    kind: acc.kind,
    name,
    company,
    mailing: acc.mailing,
    parcels: acc.parcels,
    residential: acc.homes + acc.rentals,
    multifamily: acc.multifamily,
    commercial: acc.commercial,
    totalValueCents: acc.total,
    maxValueCents: acc.max,
    homeValueCents: acc.homeMax,
    rentalValueCents: acc.rentalMax,
    commercialValueCents: acc.commercialMax,
    multifamilyValueCents: acc.multifamilyMax,
    ...(acc.storage ? { storage: acc.storage, storageValueCents: acc.storageMax, storageDeed: acc.storageDeed, storageRecent: acc.storageRecent, ...(acc.storageFrom?.length ? { storageFrom: acc.storageFrom } : {}), ...(acc.brand ? { brand: acc.brand } : {}) } : {}),
    ...(acc.industrial ? { industrial: acc.industrial, industrialValueCents: acc.industrialMax, industrialDeed: acc.industrialDeed, industrialRecent: acc.industrialRecent, ...(acc.industrialFrom?.length ? { industrialFrom: acc.industrialFrom } : {}) } : {}),
    ...(acc.land
      ? {
          land: acc.land,
          // Very large holders are read from the roll's owner index instead of saving a partial portfolio.
          ...(acc.land === acc.landParcels?.length ? { landParcels: acc.landParcels } : {}),
          ...(acc.lots ? { lots: acc.lots } : {}),
          ...(acc.rural ? { rural: acc.rural } : {}),
          landValueCents: acc.landMax,
          ...(acc.landAcres ? { landAcres: roundAcres(acc.landAcres) } : {}),
          ...(acc.ruralAcres ? { ruralAcres: roundAcres(acc.ruralAcres) } : {}),
          ...(acc.landDeed ? { landDeed: acc.landDeed, landSince: acc.landSince } : {}),
        }
      : {}),
    ownerOccupied: acc.homes > 0,
    outOfState: outOfState(acc.mailing),
    latestDeed: acc.latestDeed,
    ...(acc.boughtRecent ? { boughtRecent: acc.boughtRecent } : {}),
    homeDeed: acc.homeDeed,
    useCodes: [...acc.useCodes].sort(),
    streets: acc.streets,
    tops: acc.tops,
    ...(acc.signals?.length ? { signals: acc.signals, trades: tradesForSignals(acc.signals), latestAt: acc.signals[0].date } : {}),
    owners: acc.kind === "office" ? (acc.names?.length ?? 0) + (acc.extraOwners ?? 0) : undefined,
    ...(acc.seller ? { seller: acc.seller } : {}),
    ...wholesaleOf(acc),
  };
}

const wholesaleOf = (acc: Acc) => {
  const kept = acc.wholesale ? keepWholesale(acc.wholesale.values()) : [];
  return kept.length ? { wholesale: kept } : {};
};

/** The facets an owner row is on, each with what it's sorted by. */
export function facetsOf(row: OwnerRow, now: number): Array<{ facet: Facet; sort: number }> {
  const out: Array<{ facet: Facet; sort: number }> = [];
  if (row.kind === "contractor" || row.kind === "designer") {
    // Most permits first, then the most work by value.
    out.push({ facet: row.kind, sort: row.parcels * 1e9 + Math.min(row.totalValueCents, 1e9 - 1) });
  } else if (row.kind === "occupant") {
    // Newest arrival first, within the window; a business of unknown date goes last.
    const at = row.latestAt ? Date.parse(row.latestAt) : NaN;
    if (!row.latestAt || now - at <= OCCUPANT_DAYS * DAY_MS) out.push({ facet: "occupant", sort: Number.isFinite(at) ? at : 0 });
  } else if (row.kind === "realtor") {
    // Brokers who sponsor agents first (an office's worth of referrals), then the longest licensed; one of unknown date goes last.
    const since = row.license?.since ? Date.parse(`${row.license.since}T12:00:00Z`) : NaN;
    out.push({ facet: "realtor", sort: (row.license?.sponsors ?? 0) * 1e13 + (Number.isFinite(since) ? 4e12 - since : 0) });
  } else if (row.kind === "seller") {
    // Newest sale first; one of unknown date goes last.
    for (const k of ["storage", "industrial"] as const) {
      const at = row[`${k}Deed`];
      if (row[k]) out.push({ facet: `${k}_seller`, sort: at ? Date.parse(`${at}T12:00:00Z`) : 0 });
    }
    for (const k of RECENT_SOLD) {
      const at = row.sold?.[k]?.date;
      if (row.sold?.[k]) out.push({ facet: `${k}_seller`, sort: at ? Date.parse(`${at}T12:00:00Z`) : 0 });
    }
  } else if (row.kind === "office") {
    out.push({ facet: "office", sort: row.parcels });
  } else {
    // Their own home for LONG_OWNED_YEARS or more: longest owned first.
    if (row.homeValueCents !== undefined && !row.company && row.homeDeed && now - Date.parse(`${row.homeDeed}T12:00:00Z`) >= LONG_OWNED_YEARS * 365.25 * DAY_MS) {
      out.push({ facet: "long_owned", sort: -Date.parse(`${row.homeDeed}T12:00:00Z`) });
    }
    // A record on one of their properties within SIGNAL_YEARS: newest first.
    const since = now - SIGNAL_YEARS * 365 * DAY_MS;
    const trouble = (row.signals ?? []).filter((s) => s.kind !== "stalled_permit" && Date.parse(s.date) >= since);
    if (trouble.length) out.push({ facet: "violation", sort: Date.parse(trouble[0].date) });
    const stalled = (row.signals ?? []).filter((s) => s.kind === "stalled_permit" && Date.parse(s.date) >= since);
    if (stalled.length) out.push({ facet: "stalled", sort: Date.parse(stalled[0].date) });
    // Three or more properties, or any company holding property: an LLC with one shopping center is an investor too.
    const upper = row.name.toUpperCase();
    // A company whose only holding is land isn't on these lists: land has its own.
    // A homebuilder's unsold lots are what they hold too: counted with their houses, on the builders' list only.
    const builder = BUILDER.test(upper);
    const held = builderHoldings(row, builder);
    const holder = held > 0 && (held >= INVESTOR_PARCELS || row.company) && !NOT_INVESTOR.test(upper);
    // Three or more properties, or any company holding property: an LLC with one shopping center is an investor too. Builders are their own list.
    if (holder) out.push({ facet: builder ? "builder" : "investor", sort: held * 1e9 + Math.min(row.totalValueCents, 1e9 - 1) });
    if (row.commercial > 0) out.push({ facet: "commercial", sort: row.commercialValueCents ?? 0 });
    // Several commercial buildings in private hands (the city and the districts bid their work): the most first, then by what they're worth.
    if (row.commercial >= PORTFOLIO_BUILDINGS && !NOT_INVESTOR.test(upper)) out.push({ facet: "portfolio", sort: row.commercial * 1e9 + Math.min(row.commercialValueCents ?? 0, 1e9 - 1) });
    if (row.multifamily > 0) out.push({ facet: "multifamily", sort: row.multifamilyValueCents ?? 0 });
    // Self-storage and industrial buildings, each its own list: whoever holds the most first (an operator's many small
    // parcels outrank one big one), then by what the biggest is worth.
    if (row.storage) out.push({ facet: "storage", sort: row.storage * 1e9 + Math.min(row.storageValueCents ?? 0, 1e9 - 1) });
    if (row.industrial) out.push({ facet: "industrial", sort: row.industrial * 1e9 + Math.min(row.industrialValueCents ?? 0, 1e9 - 1) });
    if (row.homeValueCents !== undefined && !row.company) out.push({ facet: "homeowner", sort: row.homeValueCents });
    if (row.rentalValueCents !== undefined && !row.company) {
      out.push({ facet: "absentee", sort: row.rentalValueCents });
      if (row.outOfState) out.push({ facet: "out_of_state", sort: row.rentalValueCents });
    }
    if (row.latestDeed && now - Date.parse(`${row.latestDeed}T12:00:00Z`) <= BUYER_FACET_DAYS * DAY_MS) {
      out.push({ facet: "buyer", sort: Date.parse(`${row.latestDeed}T12:00:00Z`) });
    }
    // A person (or an estate) whose home stacks enough seller signs: the highest score first, then the most valuable
    // home. Never a home posted for the foreclosure auction: its roll owner isn't called (schema.ts foreclosures).
    if ((row.boughtRecent ?? 0) >= ACTIVE_BUYS) out.push({ facet: "active_buyer", sort: row.boughtRecent! * 1e13 + (row.latestDeed ? Date.parse(`${row.latestDeed}T12:00:00Z`) : 0) });
    if (row.flips) out.push({ facet: "flipper", sort: row.flips * 1e13 + (row.soldBefore?.[0]?.date ? Date.parse(`${row.soldBefore[0].date}T12:00:00Z`) : 0) });
    if (row.land && !isInstitutionalLandOwner(row.name)) {
      const worth = Math.min(row.landValueCents ?? 0, 1e9 - 1);
      // Whoever holds the most pieces first, then by what the most valuable is worth.
      out.push({ facet: "land", sort: row.land * 1e9 + worth });
      if (row.lots) out.push({ facet: "lot", sort: row.lots * 1e9 + worth });
      // Rural land and the acres lists: the most acres first.
      if (row.rural) out.push({ facet: "rural", sort: row.ruralAcres ?? 0 });
      if (row.landAcres) out.push({ facet: "acres", sort: row.landAcres });
      if (row.landDeed && now - Date.parse(`${row.landDeed}T12:00:00Z`) <= BUYER_FACET_DAYS * DAY_MS) out.push({ facet: "land_buyer", sort: Date.parse(`${row.landDeed}T12:00:00Z`) });
      if (row.landSince && now - Date.parse(`${row.landSince}T12:00:00Z`) >= LAND_LONG_YEARS * 365.25 * DAY_MS) out.push({ facet: "land_long", sort: -Date.parse(`${row.landSince}T12:00:00Z`) });
    }
    if (likelySeller(row)) out.push({ facet: "likely_seller", sort: row.seller!.score * 1e10 + Math.min(row.tops.seller?.valueCents ?? 0, 1e10 - 1) });
    out.push(...wholesaleFacets(row));
  }
  return out;
}

/** What a holder list counts: their properties, and for a homebuilder the lots they hold too. */
export const builderHoldings = (row: Pick<OwnerRow, "parcels" | "lots">, builder: boolean) => row.parcels + (builder ? (row.lots ?? 0) : 0);

/** On the likely-to-sell list: a person or an estate, not a company, with a scored home not posted for auction. */
export const likelySeller = (row: Pick<OwnerRow, "company" | "seller">) =>
  Boolean(row.seller && !row.company && row.seller.score >= LIKELY_SELLER_MIN && !row.seller.lists.includes("pre_foreclosure"));

export type GroupedRow = { owner: OwnerRow; facets: Array<{ facet: Facet; sort: number }> };
export type Grouped = { owners: OwnerRow[]; facets: Map<string, Array<{ facet: Facet; sort: number }>> };

/**
 * Pass two over the roll: owner rows and office rows, folded in a parcel
 * at a time. An owner row is one owner at one mailing address; an office
 * row is one mailing address that pass one found getting the bills for
 * OFFICE_PARCELS or more parcels from OFFICE_OWNERS or more owners. Only
 * those addresses get an accumulator, so memory is the owners, not the
 * addresses.
 */
export class OwnerGrouper {
  private byOwner = new Map<string, Acc>();
  private byMail = new Map<string, Acc>();
  /** Which owner row each parcel went into, so a signal on the parcel finds its owner. */
  private parcelOwner = new Map<string, string>();
  seen = 0;

  constructor(private offices: Set<string>, private hints: Hints = {}) {}

  add(p: Condensed) {
    const ok = ownerKey(p.owner);
    if (!ok) return;
    this.seen++;
    const mk = mailKey(p.mailing);
    const key = `${ok}|${mk ?? ""}`;
    let g = this.byOwner.get(key);
    if (!g) {
      g = fresh(key, "owner", p.mailing, p.owner, p.companyOwned);
      this.byOwner.set(key, g);
    }
    this.parcelOwner.set(p.id, key);
    fold(g, p, this.hints);
    if (mk && this.offices.has(mk)) {
      let o = this.byMail.get(mk);
      if (!o) {
        o = fresh(`office:${mk}`, "office", p.mailing, p.owner, true);
        o.names = [];
        this.byMail.set(mk, o);
      }
      fold(o, p);
      const named = o.names!.find((n) => n[0] === ok);
      if (named) named[1]++;
      else if (o.names!.length < OFFICE_NAMES) o.names!.push([ok, 1]);
      else o.extraOwners = (o.extraOwners ?? 0) + 1;
    }
  }

  addAll(rows: Condensed[]) {
    for (const p of rows) this.add(p);
    return this;
  }

  /**
   * A public record on one of an owner's parcels, after the roll is in:
   * kept newest first, SIGNAL_KEEP at most, and the newest one's property
   * becomes the row's "signal" property. A parcel off the roll is ignored.
   */
  addSignal(parcelId: string, signal: OwnerSignal, property: Property): boolean {
    const key = this.parcelOwner.get(parcelId);
    const g = key ? this.byOwner.get(key) : undefined;
    if (!g) return false;
    const list = g.signals ?? [];
    list.push(signal);
    list.sort((a, b) => b.date.localeCompare(a.date));
    g.signals = list.slice(0, SIGNAL_KEEP);
    if (g.signals[0] === signal) g.tops.signal = property;
    return true;
  }

  addSignals(rows: Array<{ parcelId: string; signal: OwnerSignal; property: Property }>) {
    let attached = 0;
    for (const r of rows) if (this.addSignal(r.parcelId, r.signal, r.property)) attached++;
    return attached;
  }

  /**
   * The seller scores of the roll's homes (signals.ts distress), each onto the owner of its home: an owner keeps their
   * highest-scoring home, whose property becomes the row's "seller" property. A home off the roll is ignored.
   */
  addSellers(rows: Array<{ parcelId: string; score: number; lists: string[]; property: Property }>) {
    let attached = 0;
    for (const r of rows) {
      const key = this.parcelOwner.get(r.parcelId);
      const g = key ? this.byOwner.get(key) : undefined;
      if (!g) continue;
      attached++;
      if (g.seller && g.seller.score >= r.score) continue;
      g.seller = { score: r.score, lists: r.lists };
      g.tops.seller = r.property;
    }
    return attached;
  }

  /**
   * Properties with records the wholesale lists go by, each onto its owner: homes, lots and buildings, a company's too.
   * Not a government's, a school's or a church's.
   */
  addWholesale(rows: WholesaleProperty[]) {
    let attached = 0;
    for (const p of rows) {
      const key = this.parcelOwner.get(p.parcelId);
      const g = key ? this.byOwner.get(key) : undefined;
      if (!key || !g || isInstitutionalLandOwner(g.owner)) continue;
      g.wholesale ??= new Map();
      g.wholesale.set(p.parcelId, mergeWholesale(g.wholesale.get(p.parcelId), p));
      attached++;
    }
    return attached;
  }

  private holders?: Map<string, { mailing: Mailing; most: number; parcels: number }>;
  /**
   * What someone by this name holds on the roll now, and where their tax bill goes (the address with the most
   * parcels when there are several): how a past owner is still reached. Ask before `rows` empties the grouper.
   */
  holder(name: string): { mailing: Mailing; parcels: number } | undefined {
    if (!this.holders) {
      this.holders = new Map();
      for (const [key, g] of this.byOwner) {
        const ok = key.slice(0, key.indexOf("|"));
        const h = this.holders.get(ok);
        if (!h) this.holders.set(ok, { mailing: g.mailing, most: g.parcels, parcels: g.parcels });
        else {
          h.parcels += g.parcels;
          if (g.parcels > h.most) {
            h.most = g.parcels;
            h.mailing = g.mailing;
          }
        }
      }
    }
    const h = this.holders.get(ownerKey(name));
    return h ? { mailing: h.mailing, parcels: h.parcels } : undefined;
  }

  /** The owner-row key a parcel folds into, the same one `add` uses. */
  static keyFor(p: Pick<Condensed, "owner" | "mailing">): string | undefined {
    const ok = ownerKey(p.owner);
    return ok ? `${ok}|${mailKey(p.mailing) ?? ""}` : undefined;
  }

  /** The rows, one at a time, each dropped from memory as it goes out. */
  *rows(now = Date.now()): Generator<GroupedRow> {
    for (const [key, g] of this.byOwner) {
      this.byOwner.delete(key);
      const owner = rowFor(g, displayName(g.owner), g.company);
      yield { owner, facets: facetsOf(owner, now) };
    }
    for (const [key, o] of this.byMail) {
      this.byMail.delete(key);
      const distinct = o.names!.length + (o.extraOwners ?? 0);
      if (o.parcels < OFFICE_PARCELS || distinct < OFFICE_OWNERS) continue;
      const most = [...o.names!].sort((a, b) => b[1] - a[1])[0][0];
      const owner = rowFor(o, careOf(o.mailing.address) ?? displayName(most), true);
      yield { owner, facets: facetsOf(owner, now) };
    }
  }

  get size() {
    return this.byOwner.size + this.byMail.size;
  }

  finish(now = Date.now()): Grouped {
    const owners: OwnerRow[] = [];
    const facets = new Map<string, Array<{ facet: Facet; sort: number }>>();
    for (const r of this.rows(now)) {
      owners.push(r.owner);
      facets.set(r.owner.key, r.facets);
    }
    return { owners, facets };
  }
}

/** The whole roll at once (both passes), for tests and small reads. */
export const groupOwners = (rows: Condensed[], now = Date.now(), hints: Hints = {}): Grouped =>
  new OwnerGrouper(new AddressCounter().addAll(rows).candidates(), hints).addAll(rows).finish(now);

// ---- What the records call for ----

/** The trades Outreach knows, as the permit feed names them (lib/permits.ts). */
export const TRADES = ["general-construction", "roofing", "concrete", "drywall", "window-door", "handyman", "painting", "electrical", "plumbing", "hvac", "outdoor-construction"] as const;

/** What a code violation's wording says needs doing, and by whom. Unmatched violations (zoning, signs, parking) call for no trade. */
const VIOLATION_TRADES: Array<[RegExp, string[]]> = [
  [/\broof/i, ["roofing", "general-construction"]],
  [/deteriorat|structur|unsafe|substandard|minimum housing|collaps|dangerous building|unsecured/i, ["general-construction", "roofing"]],
  [/without (a )?permit|unpermitted|no permit/i, ["general-construction"]],
  [/\bfenc/i, ["outdoor-construction"]],
  [/weeds?|grass|vegetation|brush|\blawn|\btrees?\b|landscap/i, ["outdoor-construction"]],
  [/debris|trash|junk|rubbish|litter|refuse|accumulation|\bvehicles?\b|dumping/i, ["handyman", "general-construction"]],
  [/paint|graffiti|exterior (finish|surface)|siding|stucco|facade/i, ["painting"]],
  [/window|\bdoors?\b|glass|screen/i, ["window-door"]],
  [/electric|wiring/i, ["electrical"]],
  [/plumb|sewer|water (leak|line|heater)|septic|drain/i, ["plumbing"]],
  [/\bpool|\bspa\b/i, ["outdoor-construction"]],
  [/driveway|sidewalk|concrete|paving|curb|slab/i, ["concrete"]],
  [/demoli/i, ["general-construction"]],
];

/** The trades one record calls for. */
export function tradesForSignal(s: Pick<OwnerSignal, "kind" | "detail">): string[] {
  if (s.kind === "stalled_permit") return tradesForPermit(s.detail.split(":")[0]);
  if (s.kind === "demolition") return ["general-construction"];
  if (s.kind === "dilapidated") return ["general-construction", "roofing"];
  const out: string[] = [];
  for (const [re, trades] of VIOLATION_TRADES) if (re.test(s.detail)) for (const t of trades) if (!out.includes(t)) out.push(t);
  return out;
}

/** The trades an owner's records call for, in order of first mention. */
export function tradesForSignals(signals: OwnerSignal[]): string[] {
  const out: string[] = [];
  for (const s of signals) for (const t of tradesForSignal(s)) if (!out.includes(t)) out.push(t);
  return out;
}

/**
 * A stored owner row with one more of the city's records on it, the way the
 * weekly build would have folded it: newest first, SIGNAL_KEEP at most, the
 * newest one's property as the row's "signal" property, trades and latestAt
 * redone. Returns the row unchanged when the record is already on it, so the
 * daily pass can tell a real change from a repeat.
 */
export function withSignal<R extends Pick<OwnerRow, "signals" | "trades" | "latestAt" | "tops">>(row: R, signal: OwnerSignal, property: Property): R {
  const have = row.signals ?? [];
  if (have.some((s) => s.kind === signal.kind && s.date === signal.date && s.detail === signal.detail)) return row;
  const signals = [...have, signal].sort((a, b) => b.date.localeCompare(a.date)).slice(0, SIGNAL_KEEP);
  if (!signals.includes(signal)) return row;
  const tops = signals[0] === signal ? { ...row.tops, signal: property } : row.tops;
  return { ...row, signals, trades: tradesForSignals(signals), latestAt: signals[0].date, tops };
}

/** "OAK PLAZA LLC" and "Oak Plaza, L.L.C." are one company. */
export const companyKey = (name: string) =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\b(LLC|L L C|INC|LTD|LP|LLP|CORP|CORPORATION|CO|COMPANY|THE)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A company's part on a permit: the contractor building it, or the designer (architect, engineer) who applied for it. */
export type PermitKind = "contractor" | "designer";

/** One permit as the rebuild reads it: a company on it, and what it tells about them. */
export type CondensedPermit = {
  /** The company this row is about: the builder, or for a designer row the firm that applied. */
  builder: string;
  kind?: PermitKind;
  trades: string[];
  address?: string;
  addressKey?: string;
  appliedAt: string;
  valuationCents?: number;
  residential?: boolean;
  /** The permit's contacts for the builder's own company (the owner's and other contractors' are left out). */
  contacts?: OwnerContact[];
};

type ContractorAcc = {
  key: string;
  name: string;
  permits: number;
  residential: number;
  commercial: number;
  total: number;
  max: number;
  trades: string[];
  latestAt: string;
  /** Newest first, a few: the one on the roll becomes the row's property. */
  addressKeys: string[];
  contacts: OwnerContact[];
};

const digits10 = (phone: string | undefined) => {
  const d = (phone ?? "").replace(/\D/g, "");
  const n = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  return n.length === 10 ? n : undefined;
};

/** A contact's role that says they drew the plans. */
const DESIGNER_ROLE = /architect|engineer|design/i;
const APPLICANT_ROLE = /applicant/i;
const OWNER_ROLE = /owner|tenant/i;
/** A company name that says it builds rather than designs: an applicant with one of these is a contractor applying for itself. */
const TRADE_NAME = /\b(CONSTRUCTION|CONTRACTORS?|CONTRACTING|BUILDERS?|HOMES|ROOFING|ELECTRIC(AL)?|PLUMBING|HVAC|MECHANICAL|AIR|CONCRETE|PAINTING|REMODEL(ING)?|FENCE|POOLS?|SIGNS?)\b/;

export type PermitContact = { role?: string; company?: string; person?: string; phone?: string; email?: string };

/**
 * The design firms on a commercial permit: a contact whose role says
 * architect or engineer, or the applicant when it's a separate company
 * from the owner and the builder and isn't named like a trade. Each with
 * the permit's contacts for that company. Residential permits are left
 * alone: the applicant there is the homeowner or the builder.
 */
export function designersOn(permit: { builder?: string; residential?: boolean; contacts?: PermitContact[] }): Array<{ company: string; contacts: OwnerContact[] }> {
  if (permit.residential !== false) return [];
  const contacts = permit.contacts ?? [];
  const builder = permit.builder ? companyKey(permit.builder) : "";
  const owners = new Set(contacts.filter((c) => c.role && OWNER_ROLE.test(c.role)).map((c) => companyKey(c.company ?? "")).filter(Boolean));
  const firms = new Map<string, string>();
  for (const c of contacts) {
    if (!c.company || !c.role) continue;
    const key = companyKey(c.company);
    if (!key || key === builder || owners.has(key)) continue;
    const designer = DESIGNER_ROLE.test(c.role) || (APPLICANT_ROLE.test(c.role) && !TRADE_NAME.test(key));
    if (designer && !firms.has(key)) firms.set(key, c.company);
  }
  return [...firms].map(([key, company]) => ({
    company,
    contacts: contacts.filter((c) => companyKey(c.company ?? "") === key).map((c) => ({ role: c.role, person: c.person, phone: c.phone, email: c.email })),
  }));
}

// ---- Tenants: the business in a space it doesn't own ----

/**
 * Where a tenant's name comes from, in the order the list trusts them: the
 * certificate of occupancy a business needs to move in; the "owner" a
 * contractor put on a commercial permit when it isn't the deed holder (a
 * tenant paying for its own work); the Comptroller's sales-tax permit at the
 * address, for the businesses the city's records never named.
 */
export type OccupantSource = "occupancy" | "permit" | "outlet";

/** One sighting of a business at an address, from one of those sources. */
export type CondensedOccupant = {
  business: string;
  source: OccupantSource;
  address?: string;
  addressKey?: string;
  /** When they arrived: the certificate's date, the permit's, or when they started selling. */
  at?: string;
  contacts?: PermitContact[];
  mailing?: Mailing;
  taxpayer?: string;
  naics?: string;
};

/**
 * The businesses a permit names as being there: on a certificate of
 * occupancy, the applicant (or the "owner" contact; the description names
 * the business when the portal has no contacts). On a commercial building
 * permit, the owner-role contacts, which may be the deed holder; the
 * grouper settles that once it knows who owns the parcel.
 */
export function occupantsOn(permit: { name: string; detail?: string; residential?: boolean; appliedAt: string; address?: string; addressKey?: string; builder?: string; contacts?: PermitContact[] }): CondensedOccupant[] {
  const contacts = permit.contacts ?? [];
  const at = permit.appliedAt;
  const where = { address: permit.address, addressKey: permit.addressKey, at };
  const builder = permit.builder ? companyKey(permit.builder) : "";
  const forCompany = (company: string) => contacts.filter((c) => companyKey(c.company ?? "") === companyKey(company)).map((c) => ({ role: c.role, person: c.person, phone: c.phone, email: c.email }));
  if (permit.name === "Certificate of Occupancy") {
    const named = contacts.find((c) => c.company && c.role && APPLICANT_ROLE.test(c.role)) ?? contacts.find((c) => c.company && c.role && OWNER_ROLE.test(c.role)) ?? contacts.find((c) => c.company);
    const business = named?.company ?? permit.detail?.trim();
    if (!business || /^certificate of occupancy$/i.test(business)) return [];
    return [{ business, source: "occupancy", ...where, contacts: forCompany(business) }];
  }
  if (permit.residential !== false) return [];
  const out: CondensedOccupant[] = [];
  const seen = new Set<string>();
  for (const c of contacts) {
    if (!c.company || !c.role || !OWNER_ROLE.test(c.role)) continue;
    const key = companyKey(c.company);
    if (!key || key === builder || seen.has(key)) continue;
    seen.add(key);
    out.push({ business: c.company, source: "permit", ...where, contacts: forCompany(c.company) });
  }
  return out;
}

/**
 * Whether two names are the same party for the purpose of "is the business
 * the landlord": the same words in any order ("SMITH JOHN" and "John Smith"),
 * or one name's words all inside the other's ("OAK PLAZA" in "OAK PLAZA
 * HOLDINGS LLC").
 */
export function sameParty(a: string, b: string): boolean {
  const words = (s: string) => new Set(companyKey(s).split(" ").filter((w) => w.length > 1));
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  for (const w of small) if (!big.has(w)) return false;
  return true;
}

type OccupantAcc = {
  key: string;
  name: string;
  nameAt: string;
  locations: Map<string, { address: string; at: string; sources: Set<OccupantSource> }>;
  sources: Set<OccupantSource>;
  contacts: OwnerContact[];
  mailing?: Mailing;
  taxpayer?: string;
  naics?: string;
  latestAt: string;
};

/**
 * The businesses in spaces they don't own, grouped: every sighting of one
 * business, whichever source saw it, on one row. `grouped` gives each its
 * newest location that's a non-residential parcel on the roll, drops one
 * whose only evidence is a permit "owner" who turns out to be the deed
 * holder, and leaves out a business with no such location at all.
 */
export class OccupantGrouper {
  private byBusiness = new Map<string, OccupantAcc>();

  add(o: CondensedOccupant) {
    const key = companyKey(o.business);
    if (!key || !o.addressKey || !o.address) return;
    const at = o.at ?? "0000";
    let c = this.byBusiness.get(key);
    if (!c) {
      c = { key: `occupant:${key}`, name: o.business, nameAt: at, locations: new Map(), sources: new Set(), contacts: [], latestAt: at };
      this.byBusiness.set(key, c);
    }
    // The certificate's spelling of the name beats a permit's, which beats the Comptroller's all-caps.
    const rank = (s: OccupantSource) => (s === "occupancy" ? 2 : s === "permit" ? 1 : 0);
    const best = [...c.sources].reduce((m, s) => Math.max(m, rank(s)), -1);
    if (rank(o.source) > best || (rank(o.source) === best && at > c.nameAt)) {
      c.name = o.business;
      c.nameAt = at;
    }
    c.sources.add(o.source);
    const loc = c.locations.get(o.addressKey);
    if (loc) {
      if (at > loc.at) loc.at = at;
      loc.sources.add(o.source);
    } else c.locations.set(o.addressKey, { address: o.address, at, sources: new Set([o.source]) });
    if (at > c.latestAt) c.latestAt = at;
    if (o.mailing && !c.mailing) c.mailing = o.mailing;
    if (o.taxpayer && !c.taxpayer) c.taxpayer = o.taxpayer;
    if (o.naics && !c.naics) c.naics = o.naics;
    for (const x of o.contacts ?? []) {
      const phone = digits10(x.phone);
      const email = x.email?.trim().toLowerCase() || undefined;
      const person = x.person?.trim() || undefined;
      if (!phone && !email && !person) continue;
      const same = c.contacts.find((y) => (phone && y.phone === phone) || (email && y.email === email) || (person && y.person?.toUpperCase() === person.toUpperCase()));
      if (same) {
        if (!same.phone && phone) same.phone = phone;
        if (!same.email && email) same.email = email;
        if (!same.person && person) same.person = person;
        continue;
      }
      if (c.contacts.length < CONTACT_KEEP) c.contacts.push({ role: x.role, person, phone, email: email && email.includes("@") ? email : undefined });
    }
  }

  addAll(rows: CondensedOccupant[]) {
    for (const o of rows) this.add(o);
    return this;
  }

  get size() {
    return this.byBusiness.size;
  }

  async grouped(lookup: (addressKeys: string[]) => Promise<Record<string, Property>>, now = Date.now()): Promise<GroupedRow[]> {
    const all = [...this.byBusiness.values()];
    const keys = [...new Set(all.flatMap((c) => [...c.locations.keys()]))];
    const found = keys.length ? await lookup(keys) : {};
    const out: GroupedRow[] = [];
    for (const c of all) {
      // Newest location first; only parcels on the roll that aren't homes count as a storefront.
      const locations = [...c.locations].sort((a, b) => b[1].at.localeCompare(a[1].at)).filter(([k]) => found[k] && !isResidentialUse(found[k].useCode));
      const here = locations.find(([k, loc]) => !(loc.sources.size === 1 && loc.sources.has("permit") && found[k].owner && sameParty(c.name, found[k].owner!)));
      if (!here) continue;
      const [key, loc] = here;
      const property = found[key];
      // The taxpayer behind a sales-tax permit is often the owner by name: a person to ask for.
      const contacts = [...c.contacts];
      if (c.taxpayer && !isCompanyOwner(c.taxpayer) && !sameParty(c.taxpayer, c.name) && !contacts.some((x) => x.person) && contacts.length < CONTACT_KEEP) contacts.push({ role: "Sales-tax permit holder", person: displayName(c.taxpayer) });
      const owner: OwnerRow = {
        key: c.key,
        kind: "occupant",
        name: displayName(c.name),
        company: true,
        mailing: c.mailing ?? {},
        parcels: locations.length,
        residential: 0,
        multifamily: 0,
        commercial: locations.length,
        totalValueCents: property.valueCents ?? 0,
        maxValueCents: property.valueCents ?? 0,
        ownerOccupied: false,
        outOfState: outOfState(c.mailing ?? {}),
        useCodes: [property.useCode],
        streets: [],
        tops: { all: property },
        latestAt: loc.at === "0000" ? undefined : loc.at,
        sources: [...c.sources].sort(),
        ...(kindOfBusiness(c.naics) ? { businessKind: kindOfBusiness(c.naics) } : {}),
        ...(c.taxpayer ? { taxpayer: displayName(c.taxpayer) } : {}),
        ...(contacts.length ? { contacts } : {}),
      };
      out.push({ owner, facets: facetsOf(owner, now) });
    }
    return out;
  }
}

/**
 * The companies on the city's permits, grouped: how much they're building
 * (or, for designers, drawing), for whom, and the people the permits name.
 * Not owners on the roll, but who a sub or a supplier sells to. `rows`
 * leaves the property for the action to fill from the roll (`addressKeys`,
 * newest first).
 */
export class ContractorGrouper {
  private byCompany = new Map<string, ContractorAcc>();

  constructor(readonly kind: PermitKind = "contractor") {}

  add(p: CondensedPermit) {
    if ((p.kind ?? "contractor") !== this.kind) return;
    const key = companyKey(p.builder);
    if (!key) return;
    let c = this.byCompany.get(key);
    if (!c) {
      c = { key: `${this.kind}:${key}`, name: p.builder, permits: 0, residential: 0, commercial: 0, total: 0, max: 0, trades: [], latestAt: p.appliedAt, addressKeys: [], contacts: [] };
      this.byCompany.set(key, c);
    }
    c.permits++;
    if (p.residential === true) c.residential++;
    if (p.residential === false) c.commercial++;
    const v = p.valuationCents ?? 0;
    c.total += v;
    if (v > c.max) c.max = v;
    for (const t of p.trades) if (!c.trades.includes(t)) c.trades.push(t);
    if (p.appliedAt > c.latestAt) {
      c.latestAt = p.appliedAt;
      c.name = p.builder;
      if (p.addressKey) c.addressKeys.unshift(p.addressKey);
    } else if (p.addressKey) c.addressKeys.push(p.addressKey);
    c.addressKeys = c.addressKeys.slice(0, 3);
    for (const x of p.contacts ?? []) {
      const phone = digits10(x.phone);
      const email = x.email?.trim().toLowerCase() || undefined;
      const person = x.person?.trim() || undefined;
      if (!phone && !email && !person) continue;
      const same = c.contacts.find((y) => (phone && y.phone === phone) || (email && y.email === email) || (person && y.person?.toUpperCase() === person.toUpperCase()));
      if (same) {
        if (!same.phone && phone) same.phone = phone;
        if (!same.email && email) same.email = email;
        if (!same.person && person) same.person = person;
        continue;
      }
      if (c.contacts.length < CONTACT_KEEP) c.contacts.push({ role: x.role, person, phone, email: email && email.includes("@") ? email : undefined });
    }
  }

  addAll(rows: CondensedPermit[]) {
    for (const p of rows) this.add(p);
    return this;
  }

  get size() {
    return this.byCompany.size;
  }

  /**
   * Each company as an owner row with its property found through `lookup`
   * (the roll's parcel at each address key): the one at its newest permit
   * address that is on the roll. A company with none is left out.
   */
  async grouped(lookup: (addressKeys: string[]) => Promise<Record<string, Property>>, now = Date.now()): Promise<GroupedRow[]> {
    const rows = this.rows();
    const found = rows.length ? await lookup(rows.flatMap((r) => r.addressKeys)) : {};
    const out: GroupedRow[] = [];
    for (const { owner, addressKeys } of rows) {
      const key = addressKeys.find((k) => found[k]);
      if (!key) continue;
      owner.tops = { all: found[key] };
      out.push({ owner, facets: facetsOf(owner, now) });
    }
    return out;
  }

  /** Each company as an owner row without its property, and where to look for one. */
  rows(): Array<{ owner: OwnerRow; addressKeys: string[] }> {
    return [...this.byCompany.values()].map((c) => ({
      owner: {
        key: c.key,
        kind: this.kind,
        name: displayName(c.name),
        company: true,
        mailing: {},
        parcels: c.permits,
        residential: c.residential,
        multifamily: 0,
        commercial: c.commercial,
        totalValueCents: c.total,
        maxValueCents: c.max,
        ownerOccupied: false,
        outOfState: false,
        useCodes: [],
        streets: [],
        tops: {},
        trades: [...c.trades].sort(),
        latestAt: c.latestAt,
        ...(c.contacts.length ? { contacts: c.contacts } : {}),
      },
      addressKeys: c.addressKeys,
    }));
  }
}

// ---- Past owners: who sold a storage or industrial building, or (lately) a commercial building, apartments or a house ----

/** A recent sellers' list. */
export const isRecentSeller = (facet: Facet): facet is "commercial_seller" | "multifamily_seller" | "home_seller" =>
  facet === "commercial_seller" || facet === "multifamily_seller" || facet === "home_seller";
/** The kind of sale a recent sellers' list is about. */
export const sellerKind = (facet: "commercial_seller" | "multifamily_seller" | "home_seller"): RecentSold =>
  facet === "commercial_seller" ? "commercial" : facet === "multifamily_seller" ? "multifamily" : "home";
const SOLD_WORDS: Record<RecentSold, [string, string]> = {
  commercial: ["commercial building", "commercial buildings"],
  multifamily: ["apartment building", "apartment buildings"],
  home: ["house", "houses"],
};

/** The sales within the window on a parcel's deed history (newest first): the deeds up to the first one older than `since`. */
export function recentDeeds<T extends { date?: string }>(deeds: T[], since: string): T[] {
  const out: T[] = [];
  for (const d of deeds) {
    if (!d.date || d.date < since) break;
    out.push(d);
  }
  return out;
}

/** One storage or industrial parcel with the owners before it, as the rebuild reads it (parcels.deeds, newest first). */
export type CondensedSold = { parcelId: string; address: string; useCode: string; valueCents?: number; kind: SoldKind; owner: string; deeds: Array<{ seller: string; date?: string }> };


/**
 * One row per past owner, from the deed history of storage and industrial parcels: each deed row is someone who
 * conveyed the parcel, to today's owner (the first row) or to the seller above it. Their sales come newest first.
 * A row with the same name on both sides (a deed said twice, a transfer to oneself) is no sale.
 */
export class SellerGrouper {
  private bySeller = new Map<string, { name: string; sales: Sale[] }>();

  add(p: CondensedSold) {
    let buyer = p.owner;
    for (const d of p.deeds) {
      const sk = ownerKey(d.seller);
      if (!sk) continue;
      if (sk !== ownerKey(buyer)) {
        let s = this.bySeller.get(sk);
        if (!s) {
          s = { name: d.seller, sales: [] };
          this.bySeller.set(sk, s);
        }
        // The same parcel sold twice by the same owner (bought back between) is two sales; the same deed twice is one.
        if (!s.sales.some((x) => x.parcelId === p.parcelId && x.date === d.date)) {
          s.sales.push({ kind: p.kind, parcelId: p.parcelId, address: p.address, useCode: p.useCode, ...(p.valueCents ? { valueCents: p.valueCents } : {}), to: signedName(buyer), ...(d.date ? { date: d.date } : {}) });
        }
      }
      buyer = d.seller;
    }
  }

  addAll(rows: CondensedSold[]) {
    for (const p of rows) this.add(p);
    return this;
  }

  get size() {
    return this.bySeller.size;
  }

  /** Each past owner as a row; `holder` says what they hold on the roll now and where their mail goes (OwnerGrouper.holder). */
  grouped(holder: (name: string) => { mailing: Mailing; parcels: number } | undefined, now = Date.now()): GroupedRow[] {
    const out: GroupedRow[] = [];
    for (const [sk, s] of this.bySeller) {
      const sales = [...s.sales].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.address.localeCompare(b.address));
      const of = (kind: SoldKind) => sales.filter((x) => x.kind === kind);
      const sold = new Map(sales.map((x) => [x.parcelId, x]));
      const holds = holder(s.name);
      const mailing = holds?.mailing ?? {};
      const top = (x: Sale | undefined): Property | undefined => (x ? { parcelId: x.parcelId, address: x.address, useCode: x.useCode, valueCents: x.valueCents } : undefined);
      const [storage, industrial] = [of("storage"), of("industrial")];
      const recent = RECENT_SOLD.map((k) => [k, of(k)] as const).filter(([, xs]) => xs.length > 0);
      const values = [...sold.values()].map((x) => x.valueCents ?? 0);
      const owner: OwnerRow = {
        key: `seller:${sk}`,
        kind: "seller",
        name: displayName(s.name),
        company: isCompanyOwner(s.name),
        mailing,
        parcels: sold.size,
        residential: new Set(sales.filter((x) => x.kind === "home").map((x) => x.parcelId)).size,
        multifamily: new Set(sales.filter((x) => x.kind === "multifamily").map((x) => x.parcelId)).size,
        commercial: new Set(sales.filter((x) => x.kind !== "multifamily" && x.kind !== "home").map((x) => x.parcelId)).size,
        totalValueCents: values.reduce((a, b) => a + b, 0),
        maxValueCents: Math.max(0, ...values),
        ...(storage.length ? { storage: new Set(storage.map((x) => x.parcelId)).size, storageValueCents: Math.max(0, ...storage.map((x) => x.valueCents ?? 0)), storageDeed: storage[0].date } : {}),
        ...(industrial.length ? { industrial: new Set(industrial.map((x) => x.parcelId)).size, industrialValueCents: Math.max(0, ...industrial.map((x) => x.valueCents ?? 0)), industrialDeed: industrial[0].date } : {}),
        ownerOccupied: false,
        outOfState: outOfState(mailing),
        useCodes: [...new Set(sales.map((x) => x.useCode))].sort(),
        streets: [],
        tops: {
          all: top(sales[0])!,
          ...(storage.length ? { storage: top(storage[0])! } : {}),
          ...(industrial.length ? { industrial: top(industrial[0])! } : {}),
          ...Object.fromEntries(recent.map(([k, xs]) => [k, top(xs[0])!])),
        },
        ...(recent.length
          ? { sold: Object.fromEntries(recent.map(([k, xs]) => [k, { count: new Set(xs.map((x) => x.parcelId)).size, valueCents: Math.max(0, ...xs.map((x) => x.valueCents ?? 0)), ...(xs[0].date ? { date: xs[0].date } : {}) }])) }
          : {}),
        ...(sales[0].date ? { latestAt: sales[0].date } : {}),
        sales: sales.slice(0, SALES_KEEP),
        ...(holds ? { holds: holds.parcels } : {}),
        // The name people knew them by, where it's one of the operators known ("Atlas Self Storage" for Property Renegades LLC).
        ...(storageOperator(s.name) ? { brand: storageOperator(s.name) } : {}),
      };
      out.push({ owner, facets: facetsOf(owner, now) });
    }
    return out;
  }
}

/** One parcel with its whole deed history, newest first, as the rebuild reads it for the owners' past sales. */
export type DealParcel = { parcelId: string; address: string; useCode: string; valueCents?: number; kind?: "storage" | "industrial"; owner: string; deeds: Array<{ seller: string; date?: string }> };

/**
 * Every sale on every deed history, by who sold, for the names `wanted` (today's owners): each deed row is someone who
 * conveyed the parcel, to today's owner (the first row) or to the seller above it, as SellerGrouper reads it. A row with
 * the same name on both sides (a deed said twice, a transfer to oneself) is no sale, and the same deed twice is one.
 */
export class DealIndex {
  private bySeller = new Map<string, PastSale[]>();

  constructor(private wanted: (sellerKey: string, seller: string) => boolean) {}

  add(p: DealParcel) {
    let buyer = p.owner;
    p.deeds.forEach((d, i) => {
      const sk = ownerKey(d.seller);
      if (sk && sk !== ownerKey(buyer) && this.wanted(sk, d.seller)) {
        let xs = this.bySeller.get(sk);
        if (!xs) this.bySeller.set(sk, (xs = []));
        // The deed below this one is the sale to this seller: how long they held it.
        const bought = p.deeds[i + 1]?.date;
        const heldMonths = bought && d.date && ownerKey(p.deeds[i + 1].seller) !== sk ? monthsBetween(bought, d.date) : undefined;
        if (!xs.some((x) => x.parcelId === p.parcelId && x.date === d.date)) {
          xs.push({ ...(p.kind ? { kind: p.kind } : {}), parcelId: p.parcelId, address: p.address, useCode: p.useCode, ...(p.valueCents ? { valueCents: p.valueCents } : {}), to: signedName(buyer), ...(d.date ? { date: d.date } : {}), ...(heldMonths !== undefined ? { heldMonths } : {}) });
        }
      }
      buyer = d.seller;
    });
  }

  addAll(rows: DealParcel[]) {
    for (const p of rows) this.add(p);
    return this;
  }

  /** How many the owner under this key resold within FLIP_MONTHS of buying, over the last FLIP_YEARS. */
  flips(sellerKey: string, now = Date.now()): number {
    const since = new Date(now - FLIP_YEARS * 365.25 * DAY_MS).toISOString().slice(0, 10);
    return (this.bySeller.get(sellerKey) ?? []).filter((x) => x.heldMonths !== undefined && x.heldMonths <= FLIP_MONTHS && (x.date ?? "") >= since).length;
  }

  /** What the owner under this key sold, newest first, SOLD_BEFORE_KEEP at most. */
  for(sellerKey: string): PastSale[] {
    const xs = this.bySeller.get(sellerKey) ?? [];
    return [...xs].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.address.localeCompare(b.address)).slice(0, SOLD_BEFORE_KEEP);
  }
}

// ---- Realtors: the agents and brokers who refer work ----

/** One active license holder, as the rebuild reads it (lib/realtors.ts). */
export type CondensedRealtor = {
  licenseNumber: string;
  type: "agent" | "broker" | "brokerage";
  name: string;
  first?: string;
  last?: string;
  licensedAt?: string;
  expiresAt?: string;
  brokerage?: { licenseNumber: string; name: string; type: "agent" | "broker" | "brokerage" };
  brokerageSince?: string;
  supervisor: boolean;
};

/** "TERRY LANCE MARKER" with first and last given → "Terry Marker"; else the name as printed, title-cased. */
export const realtorName = (r: Pick<CondensedRealtor, "name" | "first" | "last">) => displayName(r.first && r.last ? `${r.first} ${r.last}` : r.name);

/**
 * One row per agent and per individual broker; a brokerage company is the
 * `brokerage` on its agents' rows, not a row of its own. A broker's row
 * counts the agents who hang their licenses with them. No parcels: a
 * realtor owns nothing here, and the lookups work from the name and the
 * brokerage.
 */
export class RealtorGrouper {
  private rows = new Map<string, CondensedRealtor>();

  add(r: CondensedRealtor) {
    if (!r.licenseNumber || !r.name) return;
    this.rows.set(r.licenseNumber, r);
  }

  addAll(rows: CondensedRealtor[]) {
    for (const r of rows) this.add(r);
    return this;
  }

  get size() {
    return this.rows.size;
  }

  *grouped(now: number): Generator<GroupedRow> {
    const sponsors = new Map<string, number>();
    for (const r of this.rows.values()) if (r.brokerage) sponsors.set(r.brokerage.licenseNumber, (sponsors.get(r.brokerage.licenseNumber) ?? 0) + 1);
    for (const r of this.rows.values()) {
      if (r.type === "brokerage") continue;
      const sponsored = sponsors.get(r.licenseNumber);
      const owner: OwnerRow = {
        key: `realtor:${r.licenseNumber}`,
        kind: "realtor",
        name: realtorName(r),
        company: false,
        // Where they work from, as far as the state says: the county.
        mailing: { city: MIDLAND_PARCELS.county, state: "TX" },
        parcels: 0,
        residential: 0,
        multifamily: 0,
        commercial: 0,
        totalValueCents: 0,
        maxValueCents: 0,
        ownerOccupied: false,
        outOfState: false,
        useCodes: [],
        streets: [],
        tops: {},
        license: {
          number: r.licenseNumber,
          type: r.type,
          ...(r.licensedAt ? { since: r.licensedAt } : {}),
          ...(r.expiresAt ? { expires: r.expiresAt } : {}),
          ...(r.brokerageSince ? { withBrokerageSince: r.brokerageSince } : {}),
          ...(sponsored ? { sponsors: sponsored } : {}),
          supervisor: r.supervisor,
        },
        ...(r.brokerage ? { brokerage: displayName(r.brokerage.name) } : {}),
      };
      yield { owner, facets: facetsOf(owner, now) };
    }
  }
}

// ---- Lists ----

/** The facet a definition reads, and what its value filters compare against. */
export function facetFor(def: Definition): Facet {
  switch (def.who) {
    case "investor":
      return "investor";
    case "builder":
      return "builder";
    case "manager":
      return "office";
    case "commercial":
      return "commercial";
    case "portfolio":
      return "portfolio";
    case "multifamily":
      return "multifamily";
    case "storage":
      return "storage";
    case "industrial":
      return "industrial";
    case "wealthy":
      return "homeowner";
    case "recent_buyer":
      return "buyer";
    case "absentee":
      return def.outOfState === false ? "absentee" : "out_of_state";
    case "long_owned":
      // Under the facet's own threshold, the whole homeowner facet has to be read.
      return def.ownedForDays !== undefined && def.ownedForDays < LONG_OWNED_YEARS * 365.25 ? "homeowner" : "long_owned";
    case "violation":
      return "violation";
    case "stalled":
      return "stalled";
    case "contractor":
      return "contractor";
    case "designer":
      return "designer";
    case "occupant":
      return "occupant";
    case "realtor":
      return "realtor";
    case "storage_seller":
      return "storage_seller";
    case "industrial_seller":
      return "industrial_seller";
    case "commercial_seller":
    case "multifamily_seller":
    case "home_seller":
      return def.who;
    case "likely_seller":
      return "likely_seller";
    case "wholesale":
      if (!isWholesaleKey(def.wholesale)) throw new Error("Pick one of the wholesale lists");
      if (def.county !== "Midland" && def.county !== "Ector") throw new Error("Wholesale lists are kept for Midland and Ector only");
      return wholesaleFacet(def.wholesale);
    case "active_buyer":
      return "active_buyer";
    case "flipper":
      return "flipper";
    case "land":
      // Each cut is read from the facet sorted the way it filters, so the read can stop early.
      if (def.county !== "Midland") throw new Error("Land records are available in Midland County only.");
      for (const [min, max] of [[def.minParcelAcres, def.maxParcelAcres], [def.minParcels, def.maxParcels], [def.minValueCents, def.maxValueCents], [def.ownedForDays, def.deedWithinDays]]) {
        if ([min, max].some((v) => v !== undefined && (!Number.isFinite(v) || v < 0))) throw new Error("Use a nonnegative number for land filters.");
        if (min !== undefined && max !== undefined && min > max) throw new Error("Check your land filters. A minimum exceeds the maximum.");
      }
      if (def.hazardMinPercent !== undefined && !(def.hazardMinPercent >= 0 && def.hazardMinPercent <= 100)) throw new Error("Use a percent from 0 to 100 for flood zones and wetlands.");
      if (def.deedWithinDays !== undefined && def.deedWithinDays <= BUYER_FACET_DAYS) return "land_buyer";
      if (def.ownedForDays !== undefined && def.ownedForDays >= LAND_LONG_YEARS * 365.25) return "land_long";
      if (def.land === "rural") return "rural";
      if (def.minAcres !== undefined) return "acres";
      return def.land === "lot" ? "lot" : "land";
    case "custom": {
      const codes = def.useCodes ?? [];
      if (codes.some((c) => c.startsWith("F"))) return "commercial";
      if (codes.some((c) => c.startsWith("B"))) return "multifamily";
      if (codes.some((c) => c.startsWith("A"))) return def.ownerOccupied === false ? "absentee" : "homeowner";
      throw new Error("A custom list needs a use code: A for homes, B for apartments, F1 or F2 for commercial");
    }
  }
}

/** The value a facet is sorted and filtered by: the home for homeowners, the rental for absentee owners, and so on. */
export function facetValue(row: OwnerRow, facet: Facet): number {
  const list = wholesaleKeyOf(facet);
  if (list) return wholesaleOn(row, list)[0]?.valueCents ?? 0;
  switch (facet) {
    case "homeowner":
    case "long_owned":
      return row.homeValueCents ?? 0;
    case "violation":
    case "stalled":
      return row.tops.signal?.valueCents ?? row.maxValueCents;
    case "likely_seller":
      return row.tops.seller?.valueCents ?? row.homeValueCents ?? row.maxValueCents;
    case "contractor":
    case "designer":
      return row.totalValueCents;
    case "occupant":
    case "realtor":
      return row.maxValueCents;
    case "absentee":
    case "out_of_state":
      return row.rentalValueCents ?? 0;
    case "commercial":
    case "portfolio":
      return row.commercialValueCents ?? 0;
    case "multifamily":
      return row.multifamilyValueCents ?? 0;
    case "storage":
    case "storage_seller":
      return row.storageValueCents ?? 0;
    case "industrial":
    case "industrial_seller":
      return row.industrialValueCents ?? 0;
    case "commercial_seller":
    case "multifamily_seller":
    case "home_seller":
      return row.sold?.[sellerKind(facet)]?.valueCents ?? 0;
    case "land":
    case "lot":
    case "rural":
    case "acres":
    case "land_buyer":
    case "land_long":
      return row.landValueCents ?? 0;
    default:
      return row.maxValueCents;
  }
}

/** The property shown for a row on a list: the one the facet is about. */
export function propertyFor(row: OwnerRow, facet: Facet): Property | undefined {
  const list = wholesaleKeyOf(facet);
  if (list) {
    const p = wholesaleOn(row, list)[0];
    return p && { parcelId: p.parcelId, address: p.address, useCode: p.useCode, valueCents: p.valueCents };
  }
  const pick = { homeowner: "home", long_owned: "home", absentee: "rental", out_of_state: "rental", commercial: "commercial", portfolio: "commercial", multifamily: "multifamily", storage: "storage", industrial: "industrial", storage_seller: "storage", industrial_seller: "industrial", commercial_seller: "commercial", multifamily_seller: "multifamily", home_seller: "home", violation: "signal", stalled: "signal", likely_seller: "seller", land: "land", lot: "lot", rural: "rural", acres: "land", land_buyer: "land", land_long: "land" } as Partial<Record<Facet, string>>;
  const chosen = row.tops[pick[facet] ?? "all"];
  if (isLandFacet(facet)) return chosen && isLandUse(chosen.useCode) ? chosen : undefined;
  return chosen ?? row.tops.land ?? row.tops.all;
}

/** The records a facet is about: violations (and the dilapidated and demolition listings), or stalled permits. */
export const signalsFor = (row: OwnerRow, facet: Facet): OwnerSignal[] =>
  (row.signals ?? []).filter((s) => (facet === "stalled" ? s.kind === "stalled_permit" : s.kind !== "stalled_permit"));

/** When the newest record a facet is about was: the newest signal of its kind, or a contractor's newest permit. */
export function recordDate(row: OwnerRow, facet: Facet): string | undefined {
  if (facet === "contractor" || facet === "designer" || facet === "occupant") return row.latestAt;
  if (facet === "violation" || facet === "stalled") return signalsFor(row, facet)[0]?.date;
  // A past owner's newest sale of that kind.
  if (facet === "storage_seller") return row.storageDeed;
  if (facet === "industrial_seller") return row.industrialDeed;
  if (isRecentSeller(facet)) return row.sold?.[sellerKind(facet)]?.date;
  return undefined;
}

/**
 * A facet is read top-down by what it's sorted on, so once a row is under
 * the definition's floor on that measure, nothing after it can match and
 * the read can stop: holdings for investors, builders and offices, value
 * for the rest. Buyers are sorted by deed date, which has no floor here.
 */
export function underFloor(row: OwnerRow, def: Definition, facet: Facet): boolean {
  if (isLandFacet(facet)) {
    if (facet === "land" || facet === "lot") return def.minParcels !== undefined && holdings(row, facet) < def.minParcels;
    if (facet === "rural" || facet === "acres") return def.minAcres !== undefined && landAcresOf(row, facet) < def.minAcres;
    // Longest held first: once a piece was bought after the cutoff, every one after it was too.
    if (facet === "land_long") return def.ownedForDays !== undefined && Boolean(row.landSince) && Date.parse(`${row.landSince}T12:00:00Z`) > Date.now() - def.ownedForDays * DAY_MS;
    // Newest deed first: once one is older than the window, the rest are too.
    return def.deedWithinDays !== undefined && Boolean(row.landDeed) && Date.parse(`${row.landDeed}T12:00:00Z`) < Date.now() - def.deedWithinDays * DAY_MS;
  }
  if (facet === "investor" || facet === "builder" || facet === "office" || facet === "contractor" || facet === "designer" || facet === "portfolio" || facet === "storage" || facet === "industrial") return def.minParcels !== undefined && holdings(row, facet) < def.minParcels;
  // Sorted by deed date, licence or seller score, not by value: no floor to stop at.
  if (facet === "buyer" || facet === "realtor" || facet === "likely_seller" || facet === "active_buyer" || facet === "flipper" || wholesaleKeyOf(facet)) return false;
  // Longest owned first: once a home was bought after the cutoff, every one after it was too.
  if (facet === "long_owned") return def.ownedForDays !== undefined && Boolean(row.homeDeed) && Date.parse(`${row.homeDeed}T12:00:00Z`) > Date.now() - def.ownedForDays * DAY_MS;
  // Newest record first: once one is older than the window, the rest are too.
  if (facet === "violation" || facet === "stalled" || facet === "occupant" || facet === "storage_seller" || facet === "industrial_seller" || isRecentSeller(facet)) {
    const at = recordDate(row, facet);
    return def.withinDays !== undefined && at !== undefined && Date.parse(at) < Date.now() - def.withinDays * DAY_MS;
  }
  const minValue = def.minValueCents ?? (def.who === "wealthy" ? WEALTHY_DEFAULT_CENTS : undefined);
  return minValue !== undefined && facetValue(row, facet) < minValue;
}

const LAND_FACETS: readonly Facet[] = ["land", "lot", "rural", "acres", "land_buyer", "land_long"];
/** A facet of the land lists: its rows are read by their land, not their buildings. */
export const isLandFacet = (facet: Facet) => LAND_FACETS.includes(facet);
/** The acres a land list filters on: of the rural land on that list, else of all their land. */
export const landAcresOf = (row: Pick<OwnerRow, "landAcres" | "ruralAcres">, facet: Facet) => (facet === "rural" ? (row.ruralAcres ?? 0) : (row.landAcres ?? 0));

/** The homes an owner rents out: their residential properties, less the one they live in. */
export const rentalHomes = (row: Pick<OwnerRow, "residential" | "ownerOccupied">) => Math.max(0, row.residential - (row.ownerOccupied ? 1 : 0));

/** What minParcels counts on a facet: commercial buildings for portfolio owners, storage or industrial ones on those lists, else the row's parcels (permits for a contractor or designer). */
export const holdings = (row: OwnerRow, facet: Facet) =>
  facet === "portfolio" ? row.commercial : facet === "storage" || facet === "storage_seller" ? (row.storage ?? 0) : facet === "industrial" || facet === "industrial_seller" ? (row.industrial ?? 0) : isRecentSeller(facet) ? (row.sold?.[sellerKind(facet)]?.count ?? 0) : facet === "lot" ? (row.lots ?? 0) : facet === "rural" ? (row.rural ?? 0) : isLandFacet(facet) ? (row.land ?? 0) : builderHoldings(row, facet === "builder");
/** The deed a "bought within" filter reads: on the storage and industrial lists, the newest of those buildings; else the owner's newest of all. */
export const buyDeed = (row: OwnerRow, facet: Facet) => (facet === "storage" ? row.storageDeed : facet === "industrial" ? row.industrialDeed : isLandFacet(facet) ? row.landDeed : row.latestDeed);

const between = (n: number | undefined, min?: number, max?: number) =>
  (min === undefined || (n !== undefined && n >= min)) && (max === undefined || (n !== undefined && n <= max));

/** The same size, land type and improvement tests apply to the compact facet and the parcel. */
export function matchesTract(p: Pick<LandParcel, "acres" | "tractAcres" | "useCode" | "improved">, def: Definition) {
  const kind = landKind(p.useCode);
  return Boolean(kind && (!def.land || def.land === kind) && !(def.unimproved && p.improved) &&
    between(p.tractAcres ?? p.acres, def.minParcelAcres, def.maxParcelAcres) &&
    (!def.useCodes?.length || def.useCodes.some((code) => p.useCode.startsWith(code))));
}

/** A live parcel and one from the owner index must meet the same criteria. */
export function landParcelFilter(def: Definition, now: number) {
  const area = def.landArea?.trim().toUpperCase();
  const streets = def.streets?.map((s) => streetKey("1 " + s)).filter(Boolean);
  return (p: Pick<LandParcel, "useCode"> & Partial<LandParcel>) => {
    if (!matchesTract(p, def) || !between(p.valueCents, def.minValueCents, def.maxValueCents) || !matchesHazards(p.hazards, def)) return false;
    if (area && !p.address?.toUpperCase().includes(area) && !p.legal?.toUpperCase().includes(area)) return false;
    if (streets?.length && !streets.includes(streetKey(p.address))) return false;
    const days = p.deedDate ? (now - Date.parse(p.deedDate + "T12:00:00Z")) / DAY_MS : undefined;
    return between(days, def.ownedForDays, def.deedWithinDays);
  };
}

export function qualifyingAcres(parcels: Pick<LandParcel, "acres">[], def: Definition) {
  if (!parcels.length || !between(parcels.length, def.minParcels, def.maxParcels)) return;
  const acres = roundAcres(parcels.reduce((sum, p) => sum + (p.acres ?? 0), 0));
  if (def.minAcres === undefined || acres >= def.minAcres) return acres;
}

/** The search index needs the owner's filter values, without the name or street address. */
export type LandOwnerFacts = {
  company: boolean;
  exclusive: boolean;
  owner: NonNullable<Definition["landOwner"]>;
  region?: Definition["landMail"];
  zip?: string;
};

export function landOwnerFacts(row: Pick<OwnerRow, "name" | "parcels" | "company" | "mailing" | "outOfState">): LandOwnerFacts {
  const city = row.mailing.city?.trim().toUpperCase();
  // The roll treats Church as a company indicator. An individual's surname alone isn't enough.
  const company = row.company && (!/\bchurch\b/i.test(row.name) || isCompanyOwner(row.name.replace(/\bchurch\b/gi, "")));
  return {
    company,
    exclusive: row.parcels === 0,
    owner: /\b(?:trust|trustee|trustees|trst|living tr|family tr)\b/i.test(row.name) ? "trust" : company ? "company" : "individual",
    region: row.outOfState ? "outside" : !row.mailing.state?.trim() || !city ? undefined : city === "MIDLAND" ? "local" : "texas",
    zip: row.mailing.zip?.slice(0, 5),
  };
}

export function matchesLandOwner(facts: LandOwnerFacts, def: Definition): boolean {
  return (!def.exclusiveLand || facts.exclusive) &&
    (def.companyOwned === undefined || facts.company === def.companyOwned) &&
    (def.outOfState === undefined || (facts.region === "outside") === def.outOfState) &&
    (!def.zips?.length || def.zips.includes(facts.zip ?? "")) &&
    (!def.landOwner || def.landOwner === facts.owner) &&
    (!def.landMail || def.landMail === facts.region);
}

/** Match every property condition on one tract before testing how many pieces the owner holds. */
export function selectLand(row: OwnerRow, def: Definition, now: number) {
  if (!row.landParcels?.length || row.kind !== "owner" || def.county !== "Midland" || isInstitutionalLandOwner(row.name)) return;
  if (!matchesLandOwner(landOwnerFacts(row), def)) return;
  const parcels = row.landParcels.filter(landParcelFilter(def, now));
  const acres = qualifyingAcres(parcels, def);
  if (acres === undefined) return;
  const totalValueCents = parcels.reduce((sum, p) => sum + (p.valueCents ?? 0), 0);
  const best = parcels.reduce((a, b) => (b.valueCents ?? 0) > (a.valueCents ?? 0) ? b : a);
  const largest = parcels.reduce((a, b) => (b.tractAcres ?? b.acres ?? 0) > (a.tractAcres ?? a.acres ?? 0) ? b : a);
  const dates = parcels.flatMap((p) => p.deedDate ? [p.deedDate] : []).sort();
  const side = def.land ?? (def.ownedForDays !== undefined ? "land_long" : "land");
  const selected = {
    ...row, landParcels: parcels, land: parcels.length, lots: parcels.length, rural: parcels.length,
    landAcres: acres, ruralAcres: acres, landValueCents: best.valueCents, landSince: dates[0], landDeed: dates.at(-1),
  };
  return {
    parcels, totalValueCents, property: def.land === "rural" ? largest : best,
    why: why(selected, side, def.county),
  };
}

/** The filters a definition adds on top of its facet, plus the wealthy and buyer defaults. */
export function matches(row: OwnerRow, def: Definition, facet: Facet, now: number): boolean {
  if (isLandFacet(facet) && row.landParcels) return Boolean(selectLand(row, def, now));
  const list = wholesaleKeyOf(facet);
  if (list && !wholesaleOn(row, list).length) return false;
  if (facet === "likely_seller") {
    const lists = row.seller?.lists ?? [];
    if (!likelySeller(row) || lists.length < (def.minSellerLists ?? 1) || def.sellerLists?.some((key) => !lists.includes(key))) return false;
  }
  const minValue = def.minValueCents ?? (def.who === "wealthy" ? WEALTHY_DEFAULT_CENTS : undefined);
  const v = facetValue(row, facet);
  if (minValue !== undefined && v < minValue) return false;
  if (def.maxValueCents !== undefined && v > def.maxValueCents) return false;
  if (def.minParcels !== undefined && holdings(row, facet) < def.minParcels) return false;
  if (def.minRentals !== undefined && rentalHomes(row) < def.minRentals) return false;
  if (def.ownerOccupied !== undefined && row.ownerOccupied !== def.ownerOccupied) return false;
  if (def.companyOwned !== undefined && row.company !== def.companyOwned) return false;
  if (def.outOfState !== undefined && row.outOfState !== def.outOfState) return false;
  if (def.useCodes?.length && !def.useCodes.some((c) => row.useCodes.some((u) => u.startsWith(c)))) return false;
  if (def.zips?.length && !def.zips.includes((row.mailing.zip ?? "").slice(0, 5))) return false;
  if (def.streets?.length) {
    const wanted = def.streets.map((s) => streetKey(`1 ${s}`)).filter(Boolean);
    if (!wanted.some((s) => row.streets.includes(s!))) return false;
  }
  const days = def.deedWithinDays ?? (def.who === "recent_buyer" ? BUYER_DEFAULT_DAYS : undefined);
  if (days !== undefined) {
    const deed = buyDeed(row, facet);
    if (!deed) return false;
    if (now - Date.parse(`${deed}T12:00:00Z`) > days * DAY_MS) return false;
  }
  if (isLandFacet(facet)) {
    if (def.land === "lot" && !row.lots) return false;
    if (def.land === "rural" && !row.rural) return false;
    if (def.minAcres !== undefined && landAcresOf(row, def.land === "rural" ? "rural" : facet) < def.minAcres) return false;
    if (def.ownedForDays !== undefined && (!row.landSince || now - Date.parse(`${row.landSince}T12:00:00Z`) < def.ownedForDays * DAY_MS)) return false;
  }
  const owned = isLandFacet(facet) ? undefined : (def.ownedForDays ?? (def.who === "long_owned" ? LONG_OWNED_YEARS * 365.25 : undefined));
  if (owned !== undefined) {
    if (!row.homeDeed || row.homeValueCents === undefined || row.company) return false;
    if (now - Date.parse(`${row.homeDeed}T12:00:00Z`) < owned * DAY_MS) return false;
  }
  if (def.trades?.length && !(row.trades ?? []).some((t) => def.trades!.includes(t))) return false;
  if (def.withinDays !== undefined) {
    const at = recordDate(row, facet);
    if (!at || now - Date.parse(at) > def.withinDays * DAY_MS) return false;
  }
  return true;
}

/**
 * The order a list's rows come in, the same one its facet is read in: the
 * biggest holders first for investors, builders and managers; the most
 * valuable property first for the rest. Recent buyers come as pulled,
 * newest deed first. `key` ranks a saved row; higher comes first.
 */
export function listOrder(def: Definition): { label: string; key: (row: { properties: number; totalValueCents: number; property?: { valueCents?: number } }) => number } {
  // Fixed research lists have no parcel filter. Equal keys use the existing name tie-breaker.
  // Keep facetFor strict when building a property search.
  if (def.who === "custom" && !def.useCodes?.length) return { label: "name A to Z", key: () => 0 };
  const facet = facetFor(def);
  if (facet === "investor" || facet === "builder") return { label: "most properties first", key: (r) => r.properties * 1e9 + Math.min(r.totalValueCents, 1e9 - 1) };
  if (facet === "contractor" || facet === "designer") return { label: "most permits first", key: (r) => r.properties * 1e9 + Math.min(r.totalValueCents, 1e9 - 1) };
  if (facet === "office") return { label: "most properties first", key: (r) => r.properties };
  if (facet === "portfolio") return { label: "most buildings first", key: () => 0 };
  if (facet === "storage" || facet === "industrial") return { label: "most properties first", key: () => 0 };
  if (facet === "buyer" || facet === "land_buyer") return { label: "newest deed first", key: () => 0 };
  if (facet === "land" || facet === "lot") return { label: "most land parcels first", key: () => 0 };
  if (facet === "rural" || facet === "acres") return { label: "most acres first", key: () => 0 };
  if (facet === "land_long") return { label: "longest held first", key: () => 0 };
  if (facet === "long_owned") return { label: "longest owned first", key: () => 0 };
  if (facet === "violation" || facet === "stalled") return { label: "newest record first", key: () => 0 };
  if (facet === "occupant") return { label: "newest arrival first", key: () => 0 };
  if (facet === "realtor") return { label: "sponsoring brokers first, then longest licensed", key: () => 0 };
  if (facet === "storage_seller" || facet === "industrial_seller" || isRecentSeller(facet)) return { label: "newest sale first", key: () => 0 };
  if (facet === "likely_seller") return { label: "most signs of selling first", key: () => 0 };
  const list = wholesaleKeyOf(facet);
  if (list) return { label: list === "tax" || list === "tax_land" ? "most owed first" : list === "best" ? "most records first" : list === "vacant" || list === "rundown" || list === "out_of_state" || list === "out_of_county" || list === "high_equity" ? "highest value first" : list === "pre_foreclosure" ? "soonest sale first" : "newest record first", key: () => 0 };
  if (facet === "active_buyer") return { label: "most bought first", key: () => 0 };
  if (facet === "flipper") return { label: "most resales first", key: () => 0 };
  return { label: "highest value first", key: (r) => r.property?.valueCents ?? r.totalValueCents };
}

/** "4407 Erie Dr: Tax-delinquent, owes $12,400 over 3 years · Mail returned; 2 more properties on this list". */
/** "2026-08-06" → "Aug 6, 2026". */
const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
function wholesaleWhy(row: OwnerRow, key: WholesaleKey): string {
  const [p, ...more] = wholesaleOn(row, key);
  if (!p) return WHOLESALE[key].label;
  const words = p.lists.map((l) => {
    if (l === "tax_delinquent" && p.owedCents) return `Tax-delinquent, owes ${shortMoney(p.owedCents)}${p.yearsOwed ? ` over ${plural(p.yearsOwed, "year")}` : ""}${p.owedAsOf ? ` as of ${shortDay(p.owedAsOf)}` : ", balance date unknown"}`;
    if (l === "pre_foreclosure" && p.saleDate) return `Pre-foreclosure, sale ${saleLabel(p.saleDate)}`;
    if (l === "probate" && p.contactName) return `Probate, executor ${p.contactName}`;
    return SELLER_WORDS[l] ?? l.replace(/_/g, " ");
  });
  const newest = p.date && p.lists.some((l) => l !== "tax_delinquent" && (WHOLESALE_DATED as readonly string[]).includes(l)) ? `, newest record ${monthYear(p.date)}` : "";
  return `${ownerName(p.address)}: ${words.join(" · ")}${newest}${more.length ? `; ${plural(more.length, "more property", "more properties")} on this list` : ""}`;
}
const WHOLESALE_DATED = ["probate", "lis_pendens", "divorce", "eviction", "heirship", "tax_suit", "lien", "fire", "unsafe_building"] as const;

/** Why someone is on the list, in a line. */
export function why(row: OwnerRow, facet: Facet, county = "Midland"): string {
  const kinds = [
    row.commercial ? plural(row.commercial, "commercial building") : "",
    row.multifamily ? plural(row.multifamily, "apartment building") : "",
  ].filter(Boolean);
  const list = wholesaleKeyOf(facet);
  if (list) return wholesaleWhy(row, list);
  switch (facet) {
    case "investor":
      return `Owns ${plural(row.parcels, `${county} property`, `${county} properties`)}${kinds.length ? ` (${kinds.join(", ")})` : ""}, ${shortMoney(row.totalValueCents)} on the roll`;
    case "builder":
      return `Homebuilder with ${plural(row.parcels, `${county} property`, `${county} properties`)} on the roll${row.lots ? ` and ${plural(row.lots, "lot")}` : ""}, ${shortMoney(row.totalValueCents)} in all`;
    case "office":
      return `Gets the tax bills for ${plural(row.parcels, "property", "properties")} from ${plural(row.owners ?? 0, "owner")}`;
    case "commercial":
      return `${row.commercial === 1 ? "Commercial building" : plural(row.commercial, "commercial building")} worth ${shortMoney(row.commercialValueCents ?? 0)}`;
    case "portfolio":
      return `Owns ${plural(row.commercial, "commercial building")}, the biggest worth ${shortMoney(row.commercialValueCents ?? 0)}${row.parcels > row.commercial ? `; ${plural(row.parcels, "property", "properties")} in all` : ""}`;
    case "multifamily":
      return `${row.multifamily === 1 ? "Apartment building" : plural(row.multifamily, "apartment building")} worth ${shortMoney(row.multifamilyValueCents ?? 0)}`;
    case "storage":
    case "industrial": {
      const n = row[facet] ?? 0;
      const what = facet === "storage" ? "storage property" : "industrial building";
      const many = facet === "storage" ? "storage properties" : "industrial buildings";
      const deed = row[`${facet}Deed`];
      const recent = row[`${facet}Recent`] ?? 0;
      // "Bought 3 in the last 5 years" is an active buyer; one is a recent buyer; else just when they last bought.
      // Who from, where the deed history says: the sellers of the purchases the line is about.
      const since = new Date(Date.now() - RECENT_BUY_YEARS * 365.25 * DAY_MS).toISOString().slice(0, 10);
      const sellers = (row[`${facet}From`] ?? []).filter((f) => (recent >= 2 ? (f.date ?? "") >= since : f.date === deed)).map((f) => f.name);
      const from = sellers.length ? `${recent >= 2 ? "," : ""} from ${listOf(sellers.slice(0, 2), sellers.length > 2)}` : "";
      const bought = recent >= 2 ? `; bought ${recent} in the last ${RECENT_BUY_YEARS} years, the newest ${monthYear(deed!)}${from}` : deed ? `; ${recent === 1 ? "bought" : "last bought"} ${monthYear(deed)}${from}` : "";
      const worth = shortMoney(row[`${facet}ValueCents`] ?? 0);
      // The name on the sign first, when the roll's is only the LLC behind it.
      const sign = facet === "storage" && row.brand ? `${row.brand} · ` : "";
      return `${sign}${n === 1 ? `${what.replace(/^./, (c) => c.toUpperCase())} worth ${worth}` : `${plural(n, what, many)}, the biggest worth ${worth}`}${bought}`;
    }
    case "homeowner":
      return `Home worth ${shortMoney(row.homeValueCents ?? 0)}, owner-occupied`;
    case "absentee":
    case "out_of_state": {
      const where = [row.mailing.city && ownerName(row.mailing.city), row.mailing.state?.toUpperCase()].filter(Boolean).join(", ");
      return `Owns ${row.residential === 1 ? "a home" : plural(row.residential, "home")} here${where ? `, mail goes to ${where}` : ""}`;
    }
    case "buyer":
      return `Bought ${monthYear(row.latestDeed!)}`;
    case "land":
    case "lot":
    case "rural":
    case "acres":
    case "land_buyer":
    case "land_long": {
      // "3 vacant lots, 1.2 acres in all, the most valuable worth $85K; last bought Mar 2021"
      const n = facet === "lot" ? (row.lots ?? 0) : facet === "rural" ? (row.rural ?? 0) : (row.land ?? 0);
      const acres = landAcresOf(row, facet);
      const [one, many] = facet === "lot" ? ["Vacant lot", "vacant lots"] : facet === "rural" ? ["Rural tract", "rural tracts"] : ["Piece of land", "pieces of land"];
      const shared = row.landParcels?.find((p) => p.tractAcres !== undefined && p.tractAcres !== p.acres &&
        ((facet !== "lot" && facet !== "rural") || landKind(p.useCode) === facet));
      let size = acres ? `, ${acresText(acres)}${n > 1 ? " in all" : ""}` : "";
      if (shared?.tractAcres) {
        size = n === 1 ? `, ${acresText(shared.tractAcres)} total, ${acres ? acresText(acres) + " owned" : "share unknown"}`
          : `, ${acresText(acres)} owned across all parcels, including shared land`;
      }
      const worth = row.landValueCents ? (n === 1 ? `, ${shared ? "share " : ""}worth ${shortMoney(row.landValueCents)}` : `, the most valuable worth ${shortMoney(row.landValueCents)}`) : "";
      const when =
        facet === "land_long" && row.landSince
          ? `; held since ${monthYear(row.landSince)}`
          : row.landDeed
            ? `; ${n === 1 ? "bought" : "last bought"} ${monthYear(row.landDeed)}`
            : "";
      const where = row.outOfState ? [row.mailing.city && ownerName(row.mailing.city), row.mailing.state?.toUpperCase()].filter(Boolean).join(", ") : "";
      return `${n === 1 ? one : `${n} ${many}`}${size}${worth}${when}${where ? `; mail goes to ${where}` : ""}`;
    }
    case "long_owned":
      return `Owner-occupied since ${row.homeDeed ? monthYear(row.homeDeed) : "before the roll"}, home worth ${shortMoney(row.homeValueCents ?? 0)}`;
    case "violation": {
      const records = signalsFor(row, facet);
      const newest = records[0];
      if (!newest) return "Code violation";
      const more = records.length > 1 ? `; ${plural(records.length, "record")} since ${monthYear(records[records.length - 1].date)}` : "";
      return `${SIGNAL_TEXT[newest.kind]} ${monthYear(newest.date)}: ${newest.detail}${more}`;
    }
    case "stalled": {
      const newest = signalsFor(row, facet)[0];
      return newest ? `Permit stalled ${monthYear(newest.date)}: ${newest.detail.replace(": ", ", ")}` : "Stalled permit";
    }
    case "storage_seller":
    case "industrial_seller": {
      const kind = facet === "storage_seller" ? "storage" : "industrial";
      const what = kind === "storage" ? "storage property" : "industrial building";
      const sales = (row.sales ?? []).filter((x) => x.kind === kind);
      const n = row[kind] ?? sales.length;
      const last = sales[0];
      const sold = !last
        ? `Sold ${plural(n, what, kind === "storage" ? "storage properties" : "industrial buildings")}`
        : `${n === 1 ? `Sold the ${what}` : `Sold ${n} ${kind === "storage" ? "storage properties" : "industrial buildings"}, the newest`} at ${ownerName(last.address)} to ${last.to}${last.date ? `, ${monthYear(last.date)}` : ""}`;
      // How they're reached: someone still on the roll has an address; someone who isn't is a name to look up.
      return `${sold}; ${row.holds ? `still owns ${plural(row.holds, "property", "properties")} in ${county} County` : `owns nothing in ${county} County now`}`;
    }
    case "commercial_seller":
    case "multifamily_seller":
    case "home_seller": {
      const kind = sellerKind(facet);
      const [one, many] = SOLD_WORDS[kind];
      const sales = (row.sales ?? []).filter((x) => x.kind === kind);
      const n = row.sold?.[kind]?.count ?? sales.length;
      const last = sales[0];
      const sold = !last
        ? `Sold ${plural(n, one, many)}`
        : `${n === 1 ? `Sold the ${one}` : `Sold ${n} ${many}, the newest`} at ${ownerName(last.address)} to ${last.to}${last.date ? `, ${monthYear(last.date)}` : ""}`;
      return `${sold}; ${row.holds ? `still owns ${plural(row.holds, "property", "properties")} in ${county} County` : `owns nothing in ${county} County now`}`;
    }
    case "contractor": {
      const mix = [row.residential ? plural(row.residential, "residential") : "", row.commercial ? plural(row.commercial, "commercial") : ""].filter(Boolean).join(", ");
      const trades = row.trades?.length ? `; ${row.trades.map(tradeLabel).join(", ")}` : "";
      return `Pulled ${plural(row.parcels, "permit")} in the last ${CONTRACTOR_DAYS} days${mix ? ` (${mix})` : ""}${row.totalValueCents ? `, ${shortMoney(row.totalValueCents)} of work` : ""}${trades}`;
    }
    case "designer": {
      const trades = row.trades?.length ? `; ${row.trades.map(tradeLabel).join(", ")}` : "";
      return `Applied for ${plural(row.parcels, "commercial permit")} in the last ${CONTRACTOR_DAYS} days${row.totalValueCents ? `, ${shortMoney(row.totalValueCents)} of work` : ""}${trades}`;
    }
    case "realtor": {
      const l = row.license;
      if (!l) return "Licensed real estate agent";
      const what = l.type === "broker" ? "Broker" : "Sales agent";
      const where = row.brokerage ? ` with ${row.brokerage}${l.withBrokerageSince ? ` since ${monthYear(l.withBrokerageSince)}` : ""}` : "";
      const since = l.since ? `, licensed since ${l.since.slice(0, 4)}` : "";
      const sponsors = l.sponsors ? `; sponsors ${plural(l.sponsors, "agent")}` : l.supervisor ? "; runs an office" : "";
      const through = l.expires ? `; license through ${monthYear(l.expires)}` : "";
      return `${what}${where}${since}${sponsors}${through}`;
    }
    case "active_buyer":
      return `Bought ${plural(row.boughtRecent ?? 0, "property", "properties")} in the last ${ACTIVE_BUY_YEARS} years${row.latestDeed ? `, the newest ${monthYear(row.latestDeed)}` : ""}`;
    case "flipper": {
      const flip = (row.soldBefore ?? []).find((x) => x.heldMonths !== undefined && x.heldMonths <= FLIP_MONTHS);
      const one = flip ? `: sold ${ownerName(flip.address)}${flip.date ? ` ${monthYear(flip.date)}` : ""}, ${plural(flip.heldMonths!, "month")} after buying it` : "";
      return `Resold ${plural(row.flips ?? 0, "property", "properties")} within ${FLIP_MONTHS / 12} years of buying${one}`;
    }
    case "likely_seller": {
      // The lists behind the score, strongest first, as plain words: "Inherited · moved out · owned since 1998".
      const words = (row.seller?.lists ?? []).map((l) => SELLER_WORDS[l] ?? l.replace(/_/g, " "));
      const since = row.homeDeed && (row.seller?.lists ?? []).some((l) => l === "long_owned" || l === "senior_long_owned") ? `; owned since ${row.homeDeed.slice(0, 4)}` : "";
      const home = row.tops.seller ? `${ownerName(row.tops.seller.address)}: ` : "";
      return `${home}${words.join(" · ") || "Signs of selling"}${since}`;
    }
    case "occupant": {
      const here = row.tops.all;
      const seen = (row.sources ?? []).map((x) => SOURCE_TEXT[x]).join(", ");
      const more = row.parcels > 1 ? `; ${plural(row.parcels, "location")} here` : "";
      const what = [row.businessKind, row.taxpayer && !sameParty(row.taxpayer, row.name) ? `run by ${row.taxpayer}` : ""].filter(Boolean).join(", ");
      return `${row.latestAt ? `Moved into ${ownerName(here.address)} ${monthYear(row.latestAt)}` : `In ${ownerName(here.address)}`}, a space they don't own${seen ? ` (${seen})` : ""}${more}${what ? `; ${what}` : ""}`;
    }
    default:
      return "";
  }
}

/** The seller lists as a likely-to-sell row says them (lib/signals.ts LISTS). */
const SELLER_WORDS: Record<string, string> = {
  pre_foreclosure: "Pre-foreclosure",
  tax_delinquent: "Tax-delinquent",
  probate: "In probate",
  inherited: "Inherited (estate or heirs)",
  lis_pendens: "Lis pendens",
  dilapidated: "Listed dilapidated",
  demolition: "Demolition order",
  serious_violation: "Serious code violation",
  divorce: "Divorce filed",
  homestead_dropped: "Moved out",
  mail_returned: "Mail returned",
  repeat_violations: "Repeat code violations",
  stalled_permit: "Stalled permit",
  out_of_state: "Owner out of state",
  code_violation: "Code violation",
  eviction: "Eviction filed",
  heirship: "Heirship papers filed",
  tax_suit: "Sued over back taxes",
  lien: "Lien recorded",
  fire: "Building fire",
  unsafe_building: "Unsafe building",
  far_long_owned: "Owner out of state, owned 20+ years",
  texas_long_owned: "Owner elsewhere in Texas, owned 20+ years",
  likely_equity: "Likely high equity",
  senior_long_owned: "Over 65",
  absentee: "Owner lives elsewhere",
  long_owned: "Owned 20+ years",
  landlord: "Landlord (5+ homes)",
};

const SOURCE_TEXT: Record<OccupantSource, string> = { occupancy: "certificate of occupancy", permit: "named on a permit", outlet: "sales-tax permit" };

const SIGNAL_TEXT: Record<OwnerSignal["kind"], string> = { code_violation: "Code violation", dilapidated: "Listed dilapidated", demolition: "Demolition order", stalled_permit: "Permit stalled" };

// ---- What the assistant and the tool take ----

/** The `who` guide, as the interpreter's system prompt and the tool's description both state it. */
export const WHO_GUIDE = `Pick exactly one who:
- investor: owns 3 or more Midland properties, or a company (LLC, LP, trust company) that owns any; homebuilders are left out. "Investors", "landlords", "flippers", "people who own rentals".
- builder: a homebuilder (Betenbough, D R Horton, names with Homes, Builders, Construction or Development) holding spec homes and lots. "Builders", "homebuilders", "developers".
- manager: an office whose mailing address receives the tax bills for 5+ properties from 2+ different owners. "Property managers", "management companies".
- commercial: owns a commercial (F1: shops, offices, shopping centers, restaurants' buildings) or industrial (F2: warehouses, yards) building. "Shopping center owners", "strip malls", "commercial property owners", "building owners".
- portfolio: owns ${PORTFOLIO_BUILDINGS} or more commercial buildings (storefronts, shops, offices), most buildings first: the landlord whose roofs and systems come due in turn; min_parcels is how many buildings. "Retail owners", "shop owners", "storefront owners", "owners of several buildings", "commercial portfolios", "one owner with many stores".
- multifamily: owns an apartment building or duplex (B codes). "Apartment owners", "complexes".
- storage: owns a self-storage property (mini-storage, self-storage, RV and boat storage), whoever holds the most first; min_parcels is how many storage properties. "Storage unit owners", "self storage", "mini storage", "storage facilities". For who has been buying them, set deed_within_days (e.g. 1826 for the last 5 years).
- storage_seller: NOT today's owners: everyone who used to own a self-storage property and sold it, from the deed history (Midland only so far), with what they sold, to whom and when, the newest sale first. "Past storage owners", "who sold a storage facility", "previous owners of storage units". within_days keeps sales that recent.
- industrial_seller: the same for industrial buildings and warehouses. "Past industrial owners", "who sold a warehouse".
- commercial_seller: NOT today's owners: who sold a commercial building (shops, offices, warehouses) in the last ${SELLER_YEARS} years (Midland only), newest sale first: people with cash from a sale. "Past commercial owners", "who sold a building", "recent commercial sellers".
- multifamily_seller: the same for apartment buildings and duplexes. "Past apartment owners", "who sold apartments".
- home_seller: the same for houses. "Recent home sellers", "who sold their house", "people who just sold".
- active_buyer: owners who bought ${ACTIVE_BUYS} or more properties in the last ${ACTIVE_BUY_YEARS} years (Midland's deeds), most bought first: investors renovating one after another. "Active buyers", "who's buying the most", "busiest investors", "buying a lot".
- flipper: owners who resold a property within ${FLIP_MONTHS / 12} years of buying it, in the last ${FLIP_YEARS} years (Midland only), most resales first: fix-and-flip investors who need fast work every time. "Flippers", "fix and flip", "house flippers", "who flips houses".
- likely_seller: NOT people who already sold: homeowners likely to sell soon (Midland and Odessa), scored on public signs: an estate or heirs on the deed, probate, tax-delinquent, divorce or lis pendens filings, moved out (homestead dropped), the district's mail returned, code violations and dilapidated houses, an out-of-state or absentee owner, over 65 and owned for years, a landlord with 5+ homes. Most signs first; homes posted for foreclosure are left out. "Likely to sell", "motivated sellers", "might sell", "thinking of selling", "distressed homes", "inherited homes", "probate", "pre-listing", "tired landlords".
- industrial: owns an industrial building or warehouse (the state's F2, and the appraisal district's industrial and warehouse land codes), whoever holds the most first; min_parcels is how many. "Industrial buildings", "warehouses", "shops and yards", "industrial parks". For who has been buying them, set deed_within_days.
- wealthy: owner-occupied homes worth at least min_value (default $1,000,000). "Wealthy", "rich", "luxury", "high-end homes", "homes worth over $X".
- recent_buyer: deed within deed_within_days (default 90). "Just bought", "new homeowners", "recently moved".
- absentee: a home whose owner's mail goes elsewhere; out of state unless out_of_state is false. "Absentee owners", "out-of-town owners".
- long_owned: people in their own home for owned_for_years or more (default ${LONG_OWNED_YEARS}), whose roof, windows and systems are due. "Long-time homeowners", "owned 20+ years", "older homes", "empty nesters".
- violation: owners of a property with a code violation, a dilapidated-building listing or a demolition order from the city in the last ${SIGNAL_YEARS} years, newest first; set trades to keep only violations that call for that work (a roofer wants roof and deteriorated-structure cases). "Code violations", "fix-it list", "condemned", "dilapidated", "blighted".
- stalled: owners whose building permit stopped (expired, stop-work order, denied) in the last ${SIGNAL_YEARS} years: a job somebody never finished. "Stalled permits", "expired permits", "unfinished jobs".
- contractor: NOT owners: the companies that pulled city permits in the last ${CONTRACTOR_DAYS} days, with the people the permits name, for a sub or supplier who sells to builders and GCs; set trades to the work they pull permits for. "Contractors", "GCs", "builders pulling permits", "who's building right now", "roofing contractors".
- designer: NOT owners: the architects, engineers and design firms named on commercial permits in the last ${CONTRACTOR_DAYS} days (the applicant when it's neither the owner nor the builder), with the people the permits name; they spec the work before a contractor is picked. "Architects", "engineers", "design firms", "who's drawing the plans".
- occupant: NOT owners: the businesses that moved into a space they don't own in the last ${OCCUPANT_DAYS} days (tenants on a lease who pay for their own build-outs), newest first, from the city's certificates of occupancy, the "owner" a commercial permit names when it isn't the landlord, and the state's sales-tax permits; within_days narrows the window. "New businesses", "tenants", "stores opening", "who just moved in", "restaurants opening", "retail tenants".
- realtor: NOT owners: the real estate agents and brokers holding an active Texas license in the county (TREC), each with the brokerage they hang it with; brokers who sponsor agents first, then the longest licensed. They refer make-ready work, inspections' repairs and remodels to contractors they trust. The state withholds their phones and emails, so the lookups find those. "Realtors", "real estate agents", "brokers", "agents who refer work", "listing agents".
- land: owners of land with no home or business on it (Midland only so far). Set land to "lot" for vacant or unsold developer lots, or "rural" for farm and ranch land. Leave land unspecified when the only criterion is size. For "5 to 10 acres", "5–10 acre tracts" or "between 5 and 10 acres", set min_parcel_acres to 5 and max_parcel_acres to 10. Both bounds are inclusive and apply to the same parcel. "Up to .5 acres" means max_parcel_acres 0.5. "At least 10 acres per parcel" means min_parcel_acres 10. Reserve min_acres for the owner's combined qualifying acreage, including "land owners with 10+ acres". A maximum on combined acreage is unsupported. min_parcels counts matching pieces. Use deed_within_days for recent buyers, owned_for_years for long-held land and out_of_state for owners who receive tax mail outside Texas. Governments, schools and churches are left out.
- custom: only with explicit use_codes (A homes, B apartments, F1 commercial, F2 industrial).
Filters: min_value and max_value are dollars of the property the list is about; min_parcels is how many properties they own ("5 or more properties" is 5; for portfolio, how many commercial buildings; for contractor and designer, how many permits); min_rentals is how many homes they rent out, for investor ("landlords with 3 or more rental homes" is 3); company_owned true keeps companies only ("company investors", "LLCs"), false keeps people; out_of_state true keeps owners whose mail goes outside Texas; zips filter the owner's MAILING zip (where letters go); streets filter the PROPERTY's street; owned_for_years is for long_owned; trades (${TRADES.join(", ")}) is for violation, stalled, contractor and designer; within_days keeps only records newer than that for violation, stalled, contractor, designer and occupant; limit caps the rows a list holds at once (up to 500, the default; the rest load page by page).`;

/** The definition as JSON schema, in the words the assistant and the tool use (dollars, snake_case). */
export const DEFINITION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["who"],
  properties: {
    who: { type: "string", enum: [...WHO], description: "Who the list is of." },
    use_codes: { type: "array", items: { type: "string" }, description: "Only with who custom, or to narrow commercial to F2: appraisal use codes." },
    min_value: { type: "number", description: "Lowest value, in dollars, of the property the list is about." },
    max_value: { type: "number", description: "Highest value, in dollars." },
    min_parcels: { type: "integer", description: "At least this many properties owned (portfolio: commercial buildings; contractor and designer: permits)." },
    min_rentals: { type: "integer", description: "At least this many homes they rent out (houses, not commercial buildings): landlords." },
    owner_occupied: { type: "boolean", description: "True: the owner lives in one of their homes. False: none." },
    company_owned: { type: "boolean", description: "True: only companies. False: only people." },
    out_of_state: { type: "boolean", description: "True: mailing address outside Texas. False: inside." },
    zips: { type: "array", items: { type: "string" }, description: "Mailing zip codes to keep." },
    streets: { type: "array", items: { type: "string" }, description: "Property streets to keep, e.g. 'Midkiff Rd'." },
    deed_within_days: { type: "integer", description: "Bought within this many days." },
    owned_for_years: { type: "number", description: "With who long_owned: in their home at least this many years. With who land: a piece of land held at least this many years." },
    land: { type: "string", enum: ["lot", "rural"], description: "Only with who land: lot keeps owners of vacant lots, rural keeps owners of farm, ranch and rural acreage." },
    min_acres: { type: "number", description: "Minimum combined acres of qualifying land per owner." },
    min_parcel_acres: { type: "number", description: "Minimum acreage per individual land parcel." },
    max_parcel_acres: { type: "number", description: "Maximum acreage per individual land parcel." },
    max_parcels: { type: "integer", description: "Maximum number of matching land parcels per owner." },
    land_owner: { type: "string", enum: ["individual", "company", "trust"] },
    land_mail: { type: "string", enum: ["local", "texas", "outside"], description: "Tax mail to Midland, elsewhere in Texas, or outside Texas." },
    land_area: { type: "string", description: "Text in the parcel address or legal description, including a subdivision." },
    unimproved: { type: "boolean", description: "Land only. Exclude all recorded improvements including barns." },
    exclusive_land: { type: "boolean", description: "Only when asked to exclude owners also holding homes or commercial buildings in the county." },
    leave_out_hazards: { type: "array", items: { type: "string", enum: [...HAZARDS] }, description: "Land only. Leave out parcels touched by these: floodway, flood100 (100-year flood zone), flood500 (500-year), playa (playa lake), wetland. 'Not in a flood zone' means floodway and flood100." },
    only_hazards: { type: "array", items: { type: "string", enum: [...HAZARDS] }, description: "Land only. Keep only parcels touched by every one of these." },
    hazard_min_percent: { type: "number", description: "With leave_out_hazards or only_hazards: ignore a hazard covering less than this percent of the parcel." },
    include_unchecked: { type: "boolean", description: "With leave_out_hazards or only_hazards: also keep land the flood and wetland maps couldn't settle. Only when asked." },
    trades: { type: "array", items: { type: "string", enum: [...TRADES] }, description: "Only with who violation, stalled, contractor or designer: the trades the work calls for." },
    within_days: { type: "integer", description: "Only with who violation, stalled, contractor or designer: the newest record within this many days." },
    limit: { type: "integer", description: "How many rows at most (1 to 500)." },
  },
} as const;

/** What the interpreter returns: a list, or why it can't make one and the closest it can. */
export const OUTREACH_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "explanation"],
  properties: {
    kind: { type: "string", enum: ["list", "cannot"] },
    title: { type: "string", description: "A name for the list, 50 characters or fewer." },
    explanation: { type: "string", description: "One sentence: what the list is and what it leaves out, or why it can't be made." },
    definition: DEFINITION_SCHEMA,
    closest: {
      type: "object",
      additionalProperties: false,
      required: ["definition", "title"],
      properties: { definition: DEFINITION_SCHEMA, title: { type: "string" } },
    },
  },
} as const;

const USE_CODE = /^[ABF]\d?$/;
const ZIP = /^\d{5}/;

/**
 * A definition from what the assistant or a tool sent (dollars, snake_case),
 * checked: unknown who, bad codes or a limit over MAX_ROWS are errors.
 */
export function definitionFromArgs(args: Record<string, unknown>, county = "Midland"): Definition {
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string).trim() : undefined);
  const num = (k: string) => {
    const v = args[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${k} must be a number of 0 or more`);
    return v;
  };
  const bool = (k: string) => {
    const v = args[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "boolean") throw new Error(`${k} must be true or false`);
    return v;
  };
  const list = (k: string) => {
    const v = args[k];
    if (v === undefined || v === null) return undefined;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Error(`${k} must be a list of text`);
    const items = (v as string[]).map((x) => x.trim()).filter(Boolean);
    return items.length ? items.slice(0, 20) : undefined;
  };
  const who = str("who");
  if (!who || !(WHO as readonly string[]).includes(who)) throw new Error(`who must be one of ${WHO.join(", ")}`);
  const useCodes = list("use_codes")?.map((c) => c.toUpperCase());
  if (useCodes?.some((c) => !USE_CODE.test(c))) throw new Error("use_codes must be appraisal codes like A1, B1, F1 or F2");
  const zips = list("zips")?.map((z) => z.slice(0, 5));
  if (zips?.some((z) => !ZIP.test(z))) throw new Error("zips must be 5-digit zip codes");
  const dollars = (k: string) => {
    const v = num(k);
    return v === undefined ? undefined : Math.round(v * 100);
  };
  const limit = num("limit");
  const trades = list("trades")?.map((t) => t.toLowerCase().replace(/\s+/g, "-"));
  if (trades?.some((t) => !(TRADES as readonly string[]).includes(t))) throw new Error(`trades must be among ${TRADES.join(", ")}`);
  const ownedYears = num("owned_for_years");
  const land = str("land");
  if (land !== undefined && land !== "lot" && land !== "rural") throw new Error("land must be lot or rural");
  const landFields = ["land", "min_acres", "min_parcel_acres", "max_parcel_acres", "max_parcels", "land_owner", "land_mail", "land_area", "unimproved", "exclusive_land", "leave_out_hazards", "only_hazards", "hazard_min_percent", "include_unchecked"];
  if (who !== "land" && landFields.some((name) => args[name] != null)) throw new Error("Land filters go with who land");
  const landOwner = str("land_owner");
  const landMail = str("land_mail");
  if (landOwner !== undefined && landOwner !== "individual" && landOwner !== "company" && landOwner !== "trust") throw new Error("Unknown land owner type");
  if (landMail !== undefined && landMail !== "local" && landMail !== "texas" && landMail !== "outside") throw new Error("Unknown tax mailing location");
  const landHazards: HazardRules = {};
  for (const [name, rule] of [["leave_out_hazards", "out"], ["only_hazards", "only"]] as const) {
    for (const key of list(name) ?? []) {
      if (!(HAZARDS as readonly string[]).includes(key)) throw new Error(`${name} must be among ${HAZARDS.join(", ")}`);
      if (landHazards[key as HazardKey]) throw new Error(`${key} can't be both left out and required`);
      landHazards[key as HazardKey] = rule;
    }
  }
  const hazardous = Object.keys(landHazards).length > 0;
  const def: Definition = {
    county,
    who: who as Who,
    useCodes,
    minValueCents: dollars("min_value"),
    maxValueCents: dollars("max_value"),
    minParcels: num("min_parcels"),
    minRentals: num("min_rentals"),
    ownerOccupied: bool("owner_occupied"),
    companyOwned: bool("company_owned"),
    outOfState: bool("out_of_state"),
    zips,
    streets: list("streets"),
    deedWithinDays: num("deed_within_days"),
    ownedForDays: ownedYears === undefined ? undefined : Math.round(ownedYears * 365.25),
    land,
    minAcres: num("min_acres"),
    minParcelAcres: num("min_parcel_acres"),
    maxParcelAcres: num("max_parcel_acres"),
    maxParcels: num("max_parcels"),
    landArea: str("land_area"),
    landOwner, landMail,
    unimproved: bool("unimproved"),
    exclusiveLand: bool("exclusive_land"),
    // The percent and the unchecked land mean nothing without a hazard to apply them to.
    ...(hazardous ? { landHazards, hazardMinPercent: num("hazard_min_percent"), includeUnchecked: bool("include_unchecked") } : {}),
    trades,
    withinDays: num("within_days"),
    limit: limit === undefined ? undefined : Math.max(1, Math.min(MAX_ROWS, Math.round(limit))),
  };
  if (def.minValueCents !== undefined && def.maxValueCents !== undefined && def.minValueCents > def.maxValueCents) throw new Error("min_value is above max_value");
  facetFor(def); // throws when custom has no usable code
  // Drop the undefined keys so the stored definition is exactly what was asked.
  return Object.fromEntries(Object.entries(def).filter(([, v]) => v !== undefined)) as Definition;
}

/** "$1.5M", "$1,500,000" or "1.5 million" in an ask, in cents. */
export function dollarsIn(ask: string): number | undefined {
  const m = ask.match(/\$\s?(\d[\d,]*(?:\.\d+)?)\s?(m|k|million|thousand)?\b/i) ?? ask.match(/\b(\d[\d,]*(?:\.\d+)?)\s?(m|million|k|thousand)\b/i);
  if (!m) return undefined;
  const n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = (m[2] ?? "").toLowerCase();
  const dollars = unit.startsWith("m") ? n * 1_000_000 : unit.startsWith("k") || unit === "thousand" ? n * 1_000 : n;
  return Math.round(dollars * 100);
}

/** "Lots not in a flood zone", "no wetlands", "land in the floodway": which to leave out, or to keep only. */
export function hazardsIn(words: string): HazardRules | undefined {
  const rules: HazardRules = {};
  const thing = /(?<year>\b[15]00[- ]?year )?(?:\bflood ?(?<way>way)s?\b|\bflood(?:[- ]?(?:zones?|plains?|prone))?\b)|\b(?<playa>playas?)\b|\b(?<wet>wetlands?)\b/g;
  // A "no" or a "not in" carries over the hazards joined to it: "no flood zones or wetlands".
  let out = false;
  let end = 0;
  for (const m of words.matchAll(thing)) {
    const before = words.slice(end, m.index);
    if (/\b(no|not|non|without|outside|out of|exclud\w*|except|avoid\w*|free of|away from|leave out|leaving out|isn't|aren't|never)\b/.test(before)) out = true;
    else if (end && !/^\s*(?:,|\/|&|or|and|nor)?\s*(?:or|and)?\s*(?:the |a |any )?$/.test(before)) out = false;
    end = m.index + m[0].length;
    if (/^[- ]free\b/.test(words.slice(end))) out = true;
    const { year, way, playa, wet } = m.groups ?? {};
    const keys: HazardKey[] = playa ? ["playa"] : wet ? ["wetland"] : way ? ["floodway"] : year?.startsWith("5") ? ["flood500"] : year ? ["flood100"] : out ? ["floodway", "flood100"] : ["flood100"];
    for (const key of keys) rules[key] = out ? "out" : "only";
  }
  return end ? rules : undefined;
}

/**
 * The list an ask most likely means, from its words alone: what the page
 * builds while the assistant isn't connected. Conservative: a wrong guess
 * is worse than none.
 */
/**
 * The counties a company's lists can be of, with the city an owner's property
 * address is given in (the county seat: the roll gives the street, not the
 * town). Lists are built where the owners are in; the page marks the others
 * Coming soon.
 */
export const COUNTY_PLACES: Record<string, { label: string; city: string }> = {
  Midland: { label: "Midland County", city: "Midland" },
  Ector: { label: "Ector County", city: "Odessa" },
  Lubbock: { label: "Lubbock County", city: "Lubbock" },
  Taylor: { label: "Taylor County", city: "Abilene" },
};
/** A county the page knows, or Midland. */
export const knownCounty = (county: string | undefined) => (county && COUNTY_PLACES[county] ? county : "Midland");
/** The city a property in the county is addressed in. */
export const cityOf = (county: string | undefined) => COUNTY_PLACES[knownCounty(county)].city;

/** A tract's size and an owner's combined holdings are separate filters. */
function acreageIn(words: string): Pick<Definition, "minAcres" | "minParcelAcres" | "maxParcelAcres"> | undefined {
  const bounds: Pick<Definition, "minAcres" | "minParcelAcres" | "maxParcelAcres"> = {};
  let text = words
    .replace(/[–—−]/g, "-")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/(\d)\s*-\s*(?=acres?\b)/g, "$1 ")
    .replace(/\bno (?:less|fewer) than\b/g, "at least")
    .replace(/\b(min(?:imum)?(?: of)?|at least)\s+(\d+(?:\.\d+)?|\.\d+)\s*(?:,|and)?\s+(?=(?:max(?:imum)?|at most|up to|no more than)\b)/g, "$1 $2 acres and ");
  const combined = (before: string, after: string) =>
    /\b(?:combined|total|totaling|totalling)(?: of)?\s*$/.test(before) || /^\s*(?:combined|total|in all|in total|per owner)\b/.test(after);
  const range = text.match(/(\d+(?:\.\d+)?|\.\d+)\s*(?:acres?\s*)?(?:-|to|through|and)\s*(\d+(?:\.\d+)?|\.\d+)\s*((?:combined|total)\s+)?acres?\b/);
  if (range) {
    const index = range.index!;
    // A maximum across several holdings has no matching filter. Don't suggest a different list.
    if (range[3] || combined(text.slice(0, index), text.slice(index + range[0].length))) return;
    bounds.minParcelAcres = Number(range[1]);
    bounds.maxParcelAcres = Number(range[2]);
    text = text.replace(range[0], " ");
  }
  for (const amount of text.matchAll(/(\d+(?:\.\d+)?|\.\d+)\s*(\+|or more|or less)?\s*((?:combined|total)\s+)?acres?\b/g)) {
    const n = Number(amount[1]);
    const before = text.slice(0, amount.index);
    const after = text.slice(amount.index! + amount[0].length);
    const total = amount[3] || combined(before, after);
    const upper = /(?:\b(?:max(?:imum)?(?: of)?|at most|up to|no more than|under|less than)|<=|≤)\s*$/.test(before) ||
      amount[2] === "or less" || /^\s*(?:max(?:imum)?|or less|or fewer)\b/.test(after);
    const lower = /(?:\b(?:min(?:imum)?(?: of)?|at least|over|more than)|>=|≥)\s*$/.test(before) ||
      /^\s*(?:min(?:imum)?|or more|and up)\b/.test(after);
    const each = /\b(?:tracts?|parcels?)\b/.test(before) || /^\s*(?:each|per (?:parcel|tract|lot)|tracts?|parcels?|lots?)\b/.test(after);
    if (upper) {
      if (total) return;
      bounds.maxParcelAcres = n;
    } else if (total || (!each && !lower && !/\bexactly\s*$/.test(before))) {
      bounds.minAcres = n;
    } else {
      bounds.minParcelAcres = n;
      if (!amount[2] && !lower) bounds.maxParcelAcres = n;
    }
  }
  return bounds;
}

export function guessDefinition(ask: string, county = "Midland"): { definition: Definition; title: string } | undefined {
  const words = ask.toLowerCase();
  const has = (re: RegExp) => re.test(words);
  const amount = dollarsIn(ask);
  let definition: Definition | undefined;
  // The records lists first: their words are the most specific.
  if (has(/code (violation|case|enforcement)|\bviolations?\b|fix-?it|dilapidated|condemned|demolition|blight/)) definition = { county, who: "violation" };
  else if (has(/stalled|expired permit|stop[- ]work|unfinished (job|project|work)|abandoned (job|permit|project)/)) definition = { county, who: "stalled" };
  else if (has(/\bcontractors?\b|\bgcs?\b|\bsubs\b|pull(ing|ed|s)? permits|permit activity|active builders|who('s| is) building/)) definition = { county, who: "contractor" };
  else if (has(/architect|\bengineers?\b|\bengineering\b|design(er|ers| firms?| build)\b|drawing (the )?plans|\bplans\b/)) definition = { county, who: "designer" };
  // Land before everything its words could also mean ("lots", "acres", "ranch"): no other list is about it.
  else if (has(/\b(vacant|empty|raw|undeveloped|unimproved) (land|lots?|tracts?|parcels?)\b|\bland ?owners?\b|(?:\b|\d)acre(?:s|age)?\b|\b(ranch|ranches|farm ?land|farms?|pasture) owners?\b|\bowners? of (land|lots|ranch|farm)|\bland\b/))
    definition = { county, who: "land" };
  else if (has(/long[- ]?time|long[- ]owned|owned (for |their home(s)? (for )?)?\d+\+? ?years|\d+\+ years|empty[- ]nest|older homes|aging (homes|roofs?)|since (19|20)\d\d/)) definition = { county, who: "long_owned" };
  else if (has(/\bmanag(er|ers|ement)\b/)) definition = { county, who: "manager" };
  else if (has(/\b(home)?builders?\b|\bdevelopers?\b/)) definition = { county, who: "builder" };
  // Who used to own them, before who owns them: "past storage owners", "who sold a warehouse".
  else if (has(/\b(past|previous|former|prior|earlier)\b|\bsellers?\b|\bsold\b|owned (it |them )?before/) && has(/storage|warehouse|industrial/))
    definition = { county, who: has(/storage/) ? "storage_seller" : "industrial_seller" };
  // Who sold a building, apartments or a house lately: people with cash from a sale.
  else if (has(/\b(past|previous|former|prior|recent)\b|\bsellers?\b|\bsold\b/) && has(/apartment|multi-?family|duplex|fourplex|complex/)) definition = { county, who: "multifamily_seller" };
  else if (has(/\b(past|previous|former|prior|recent)\b|\bsellers?\b|\bsold\b/) && has(/commercial|retail|office|shopping|strip|building/)) definition = { county, who: "commercial_seller" };
  // Who may sell soon, before who already sold: "likely to sell", "motivated sellers", "inherited homes".
  else if (has(/likely to sell|motivated sellers?|might sell|thinking (of|about) selling|ready to sell|could sell|distressed|probate|inherit|pre-?listing|tired landlords?/))
    definition = { county, who: "likely_seller" };
  else if (has(/\bsellers?\b|\bsold\b|\b(past|previous|former|prior) (home|house)/) && has(/\bhomes?\b|\bhouses?\b|homeowners?/)) definition = { county, who: "home_seller" };
  // Storage comes before the warehouses it would otherwise read as ("mini warehouse" is storage).
  else if (has(/self[- ]?storage|mini[- ]?(storage|warehouse)|storage (unit|facilit|propert|building|owner)|\bstorage\b/)) definition = { county, who: "storage" };
  else if (has(/\bwarehouse|industrial\b/)) definition = { county, who: "industrial" };
  // The people who sell the homes: realtors, agents, brokers.
  else if (has(/\brealtors?\b|real[- ]?estate (agents?|brokers?|professionals?)|\bbrokers?\b|\bbrokerages?\b|listing agents?|\bagents who\b/)) definition = { county, who: "realtor" };
  // The business in the space, not the landlord: tenants, new businesses, who moved in or is opening.
  else if (has(/\btenants?\b|\blease|new business|business(es)? (opening|moving|that (just )?moved)|moved in|moving in|\bopening\b|certificate of occupancy|\boccupants?\b|restaurant/)) definition = { county, who: "occupant" };
  // Several buildings in one owner's hands: retail, storefronts, "owners with 3+ buildings". A shopping center is still the commercial list.
  else if (has(/shopping|strip (mall|center)/)) definition = { county, who: "commercial" };
  else if (has(/portfolio|retail|storefront|\bshops?\b|\bstores?\b|\bchains?\b|several (commercial )?buildings|multiple (commercial )?buildings|\d+\+? ?(or more )?(commercial )?buildings/)) definition = { county, who: "portfolio" };
  else if (has(/commercial|office building|plaza|\bcenters?\b/)) definition = { county, who: "commercial" };
  else if (has(/apartment|multi-?family|complex|duplex/)) definition = { county, who: "multifamily" };
  else if (has(/\bflip(per|pers|ping|s)?\b|fix[- ]and[- ]flip/)) definition = { county, who: "flipper" };
  else if (has(/active buyers?|most active|buying (a lot|the most|up)|who('s| is) buying|busiest (investors|buyers)/)) definition = { county, who: "active_buyer" };
  else if (has(/investor|landlord|rental/)) definition = { county, who: "investor" };
  else if (has(/absentee|out[- ]of[- ](state|town)/)) definition = { county, who: "absentee" };
  else if (has(/\bbought\b|new (home)?owners?|recent|just moved/)) definition = { county, who: "recent_buyer" };
  else if (has(/wealthy|\brich\b|luxury|high-end|expensive|million|\bover \$|worth/) || amount !== undefined) definition = { county, who: "wealthy" };
  if (!definition) return undefined;
  if (amount !== undefined && (definition.who === "wealthy" || definition.who === "commercial" || definition.who === "portfolio")) definition.minValueCents = amount;
  if (definition.who === "long_owned") {
    const years = yearsIn(words);
    if (years !== undefined) definition.ownedForDays = Math.round(years * 365.25);
  }
  if (definition.who === "land") {
    if (has(/\blots?\b/)) definition.land = "lot";
    else if (has(/\branch|\bfarm|pasture|rural|\bacreage\b/)) definition.land = "rural";
    const acres = acreageIn(words);
    if (!acres) return undefined;
    Object.assign(definition, acres);
    const pieces = words.match(/\b(\d{1,4})\s*(?:\+|or more|and up|plus)?\s*(?:(?:land|vacant|rural) )?(?:parcels|lots|tracts)\b/);
    if (pieces) definition.minParcels = Number(pieces[1]);
    if (has(/\bunimproved\b|\bno (?:buildings|improvements)\b/)) definition.unimproved = true;
    const landHazards = hazardsIn(words);
    if (landHazards) definition.landHazards = landHazards;
    if (has(/out[- ]of[- ](state|town)|outside (of )?(texas|the state|tx)\b/)) definition.outOfState = true;
    if (has(/\b(compan(y|ies)|llcs?|corporations?)\b/)) definition.companyOwned = true;
    const years = yearsIn(words);
    if (years !== undefined) definition.ownedForDays = Math.round(years * 365.25);
    else if (has(/\b(recent(ly)?|just|new(ly)?) (bought|buyers?|purchased)|\bbought\b|\bbuyers?\b/)) definition.deedWithinDays = 365;
  }
  if (definition.who === "occupant") {
    const days = daysIn(words);
    if (days !== undefined) definition.withinDays = days;
  }
  if (["violation", "stalled", "contractor", "designer"].includes(definition.who)) {
    const trades = tradesIn(words);
    if (trades.length) definition.trades = trades;
    if (definition.who === "contractor" || definition.who === "designer") {
      const floor = parcelsIn(words);
      if (floor !== undefined) definition.minParcels = floor;
    }
  }
  // The cuts a holder list takes: companies only, a floor on how many they own, mail outside Texas.
  if (["investor", "builder", "commercial", "portfolio", "multifamily"].includes(definition.who)) {
    if (has(/\b(compan(y|ies)|llcs?|corporations?|corporate|entities|businesses)\b/)) definition.companyOwned = true;
    else if (has(/\b(individuals?|private owners?|not compan(y|ies))\b/)) definition.companyOwned = false;
    const floor = parcelsIn(words);
    if (floor !== undefined) definition.minParcels = floor;
    if (has(/out[- ]of[- ](state|town)|outside (of )?(texas|the state|tx)\b/)) definition.outOfState = true;
  }
  return { definition, title: defaultTitle(definition) };
}

/** The trade words an ask uses, as the trades they mean. */
const TRADE_WORDS: Array<[RegExp, (typeof TRADES)[number]]> = [
  [/\broof/, "roofing"],
  [/electric/, "electrical"],
  [/plumb/, "plumbing"],
  [/\bhvac\b|air[- ]?condition|heating|\ba\/c\b|\bac\b/, "hvac"],
  [/concrete|driveway|sidewalk|foundation|slab/, "concrete"],
  [/fenc|landscap|\bpool|irrigation|sprinkler|\bdeck|patio|outdoor/, "outdoor-construction"],
  [/\bpaint/, "painting"],
  [/drywall|sheetrock/, "drywall"],
  [/window|\bdoors?\b/, "window-door"],
  [/handyman|handymen/, "handyman"],
  [/general contractor|\bgcs?\b|remodel|structur|deteriorat/, "general-construction"],
];
export function tradesIn(words: string): string[] {
  return TRADE_WORDS.filter(([re]) => re.test(words)).map(([, t]) => t);
}

/** "20+ years", "owned 15 years", "more than 25 years" → the years. */
/** "in the last 90 days", "within 30 days", "past 6 months" → days. */
export function daysIn(words: string): number | undefined {
  const m = words.match(/\b(?:last|past|within|in)\s+(?:the\s+)?(\d{1,3})\s*(days?|weeks?|months?)\b/);
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2].startsWith("day") ? n : m[2].startsWith("week") ? n * 7 : Math.round(n * 30.44);
}

export function yearsIn(words: string): number | undefined {
  const m = words.match(/\b(\d{1,2})\s*\+?\s*(?:or more\s+)?years?\b/);
  return m ? Number(m[1]) : undefined;
}

const HOLDINGS = "(?:properties|parcels|buildings|homes|houses|rentals|units|doors|permits|jobs)";
/** "5 or more properties", "5+ properties", "at least 5 properties", "more than 4 properties" → 5. */
export function parcelsIn(words: string): number | undefined {
  const atLeast = words.match(new RegExp(`\\b(\\d{1,3})\\s*(?:\\+|or more|and up|plus|or greater)\\s*${HOLDINGS}?`)) ?? words.match(new RegExp(`\\b(?:at least|minimum of|a minimum of|no fewer than)\\s*(\\d{1,3})\\s*${HOLDINGS}`));
  if (atLeast) return Number(atLeast[1]);
  const moreThan = words.match(new RegExp(`\\b(?:more than|over|above)\\s*(\\d{1,3})\\s*${HOLDINGS}`));
  if (moreThan) return Number(moreThan[1]) + 1;
  return undefined;
}

/** Keep the county visible in the editable 50-character title field. */
function titleInCounty(name: string, county: string) {
  const room = 50 - county.length - 2;
  if (name.length > room) name = name.replace("Ranch and farm land owners", "Ranch and farm owners");
  if (name.length > room) {
    const cut = name.slice(0, room - 1);
    name = (cut.slice(0, cut.lastIndexOf(" ")) || cut).replace(/[, ]+$/, "") + "…";
  }
  return `${name}, ${county}`;
}

/** A list's title when the asker gave none. */
export function defaultTitle(def: Definition): string {
  const base: Record<Who, string> = {
    investor: "Real estate investors",
    builder: "Homebuilders",
    manager: "Property managers",
    commercial: "Commercial property owners",
    portfolio: "Commercial portfolio owners",
    multifamily: "Apartment owners",
    storage: "Storage facility owners",
    industrial: "Industrial building owners",
    storage_seller: "Past storage owners",
    industrial_seller: "Past industrial owners",
    commercial_seller: "Past commercial owners",
    multifamily_seller: "Past apartment owners",
    home_seller: "Recent home sellers",
    likely_seller: "Likely to sell",
    wholesale: WHOLESALE[def.wholesale ?? "best"].label,
    active_buyer: "Most active buyers",
    flipper: "Flippers",
    wealthy: "Wealthy homeowners",
    recent_buyer: "Recent buyers",
    absentee: "Absentee owners",
    long_owned: "Long-time homeowners",
    violation: "Code violations",
    stalled: "Stalled permits",
    contractor: "Active contractors",
    designer: "Architects and engineers",
    occupant: "New businesses moving in",
    realtor: "Realtors",
    land: def.land === "lot" ? "Vacant lot owners" : def.land === "rural" ? "Ranch and farm land owners" : "Land owners",
    custom: "Property owners",
  };
  // "Company investors with 5+ properties", "Out-of-state investors", "Commercial property owners (companies)".
  let name = base[def.who];
  if (def.who === "likely_seller" && (def.sellerLists?.length || def.minSellerLists)) {
    const filters = def.sellerLists?.map((key) => key.replace(/_/g, " ")).join(", ");
    const threshold = (def.minSellerLists ?? 1) > 1 ? ` (${def.minSellerLists}+ lists)` : "";
    return titleInCounty(`Likely sellers${threshold}${filters ? ", " + filters : ""}`, def.county);
  }
  if (def.companyOwned === true) name = def.who === "investor" ? "Company investors" : `${name} (companies)`;
  if (def.companyOwned === false) name = def.who === "investor" ? "Individual investors" : `${name} (individuals)`;
  if (def.outOfState === true && def.who !== "absentee") name = `Out-of-state ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
  // "Roofing contractors", "Code violations for roofing", "Homes owned 30+ years".
  if (def.trades?.length) {
    const labels = def.trades.map(tradeLabel).join(", ");
    name = def.who === "contractor" && def.trades.length === 1 ? `${labels} contractors` : `${name} for ${labels.toLowerCase()}`;
  }
  if (def.who === "land") {
    if (def.deedWithinDays !== undefined) name = `Recent ${def.land === "lot" ? "lot" : "land"} buyers`;
    if (def.ownedForDays !== undefined) name = `${def.land === "lot" ? "Lots" : "Land"} held ${Math.round(def.ownedForDays / 365.25)}+ years`;
    if (def.minAcres !== undefined) name = `${name} with ${def.minAcres}+ acres`;
    const span = (min?: number, max?: number, show = (n: number) => String(n)) =>
      min === undefined ? `up to ${show(max!)}` : max === undefined ? `${show(min)}+` : `${show(min)}–${show(max)}`;
    if (def.minParcels !== undefined || def.maxParcels !== undefined) name += ` (${span(def.minParcels, def.maxParcels)} parcels)`;
    if (def.minParcelAcres !== undefined || def.maxParcelAcres !== undefined) name += `, ${span(def.minParcelAcres, def.maxParcelAcres)} acres each`;
    if (def.minValueCents !== undefined || def.maxValueCents !== undefined) name += `, ${span(def.minValueCents, def.maxValueCents, shortMoney)} each`;
    if (def.landArea) name += `, ${def.landArea}`;
    if (def.landOwner) name += `, ${def.landOwner}`;
    if (def.landMail) name += `, ${({ local: "Midland mail", texas: "other Texas mail", outside: "out-of-state mail" })[def.landMail]}`;
    if (def.zips?.length) name += `, mail to ${def.zips.join(", ")}`;
    if (def.unimproved) name += ", unimproved";
    if (def.exclusiveLand) name += ", land-only owners";
    for (const [rule, word] of [["out", "no"], ["only", "with"]] as const) {
      const which = HAZARDS.filter((k) => def.landHazards?.[k] === rule).map((k) => HAZARD_LABELS[k].toLowerCase());
      if (which.length) name += `, ${word} ${which.join(rule === "out" ? " or " : " and ")}`;
    }
    return titleInCounty(name, def.county);
  }
  if (def.who === "long_owned" && def.ownedForDays !== undefined) name = `Homes owned ${Math.round(def.ownedForDays / 365.25)}+ years`;
  // "Landlords with 3+ rental homes": the rentals say it; the properties floor under them doesn't need saying too.
  if (def.minRentals) return `${def.who === "investor" && def.companyOwned === undefined ? "Landlords" : name} with ${def.minRentals}+ rental homes${def.minValueCents ? ` over ${shortMoney(def.minValueCents)}` : ""}, ${def.county}`;
  if (def.who === "occupant" && def.withinDays !== undefined) name = `Businesses moved in within ${def.withinDays} days`;
  const unit = def.who === "contractor" || def.who === "designer" ? "permits" : def.who === "portfolio" ? "buildings" : "properties";
  const parcels = def.minParcels ? ` with ${def.minParcels}+ ${unit}` : "";
  const extra = def.minValueCents ? ` over ${shortMoney(def.minValueCents)}` : "";
  return `${name}${parcels}${extra}, ${def.county}`;
}

/** The short label a list shows for its who. */
export const WHO_LABEL: Record<Who, string> = {
  investor: "Investors",
  builder: "Homebuilders",
  manager: "Property managers",
  commercial: "Commercial owners",
  portfolio: "Portfolio owners",
  multifamily: "Apartment owners",
  storage: "Storage owners",
  industrial: "Industrial owners",
  storage_seller: "Past storage owners",
  industrial_seller: "Past industrial owners",
  commercial_seller: "Past commercial owners",
  multifamily_seller: "Past apartment owners",
  home_seller: "Recent home sellers",
  likely_seller: "Likely to sell",
  wholesale: "Wholesale leads",
  active_buyer: "Active buyers",
  flipper: "Flippers",
  wealthy: "Wealthy homeowners",
  recent_buyer: "Recent buyers",
  absentee: "Absentee owners",
  long_owned: "Long-time homeowners",
  violation: "Code violations",
  stalled: "Stalled permits",
  contractor: "Contractors",
  designer: "Architects & engineers",
  occupant: "New businesses",
  realtor: "Realtors",
  land: "Land owners",
  custom: "Custom",
};
