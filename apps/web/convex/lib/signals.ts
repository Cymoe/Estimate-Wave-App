// Motivated-seller lists, the way real-estate investors work them: public
// records that say an owner may want to sell, stacked per home. A home on
// several lists (an out-of-state owner with a deteriorated house and a stalled
// permit) ranks above one on a single list. Pure functions: signals.ts reads
// the city's layers and stores what these decide. Kept free of server imports.
//
// Besides the city's records: what the rolls say (an estate or heirs on the deed, the district's mail coming back,
// the owner's homestead gone, an over-65 owner of many years) and court and tax lists staff upload from records
// requests (tax-delinquent, probate, lis pendens, divorce, eviction, heirship, tax suits, liens, fires, unsafe buildings). Midland and Ector (Odessa) are scored.
import { parseCsv } from "./ads";

export const SIGNAL_LAYERS = {
  codeCases: "https://services.arcgis.com/0H6bQdxd9223gQB5/arcgis/rest/services/Code_Cases/FeatureServer/0",
  dilapidated: "https://services.arcgis.com/0H6bQdxd9223gQB5/arcgis/rest/services/Dilapidated_Buildings/FeatureServer/0",
  demolition: "https://services.arcgis.com/0H6bQdxd9223gQB5/arcgis/rest/services/Demolition/FeatureServer/1",
} as const;

export const SIGNALS_SOURCE = "midland-signals";

/** Bumped when what a stored signal holds changes: the next sync reads every code case again. */
export const SIGNALS_VERSION = 1;

/** The counties whose homes are scored: the city's records are Midland's; the rest is read from both rolls. */
export const SELLER_COUNTIES = ["Midland", "Ector"] as const;
export const isSellerCounty = (county: string) => (SELLER_COUNTIES as readonly string[]).includes(county);

/** Each list, its label, and how much it adds to a home's stack score. */
export const LISTS = {
  pre_foreclosure: { label: "Pre-foreclosure", weight: 3 },
  tax_delinquent: { label: "Tax-delinquent", weight: 3 },
  probate: { label: "Probate", weight: 3 },
  inherited: { label: "Inherited (estate or heirs)", weight: 3 },
  heirship: { label: "Heirship papers", weight: 3 },
  lis_pendens: { label: "Lis pendens", weight: 3 },
  tax_suit: { label: "Sued over back taxes", weight: 3 },
  fire: { label: "Fire damage", weight: 3 },
  unsafe_building: { label: "Unsafe building", weight: 3 },
  dilapidated: { label: "Dilapidated", weight: 3 },
  demolition: { label: "Demolition order", weight: 3 },
  serious_violation: { label: "Serious violation", weight: 3 },
  lien: { label: "Lien", weight: 2 },
  divorce: { label: "Divorce", weight: 2 },
  homestead_dropped: { label: "Moved out (homestead dropped)", weight: 2 },
  mail_returned: { label: "Mail returned", weight: 2 },
  repeat_violations: { label: "Repeat violations", weight: 2 },
  stalled_permit: { label: "Stalled permit", weight: 2 },
  out_of_state: { label: "Out-of-state owner", weight: 2 },
  code_violation: { label: "Code violation", weight: 1 },
  eviction: { label: "Eviction filed", weight: 1 },
  senior_long_owned: { label: "Over 65, owned 15+ years", weight: 1 },
  absentee: { label: "Absentee owner", weight: 1 },
  long_owned: { label: "Owned 20+ years", weight: 1 },
  landlord: { label: "Landlord (5+ homes)", weight: 1 },
} as const;
export type ListKey = keyof typeof LISTS;
export const LIST_KEYS = Object.keys(LISTS) as ListKey[];

/** Violations that are about the house itself, not the yard. */
export const SERIOUS = new Set(["Deteriorated Structure", "Building Without Permit", "Heavy Accumulation of Debris"]);
/** Permits that stopped: the money, a dispute, or the owner gave up. */
export const STALLED = new Set(["Stop Work Order", "Expired - after 6 month", "No More Work", "Denied"]);
/** Code cases count for this long; repeat means this many separate cases. */
export const CODE_YEARS = 2;
export const REPEAT_CASES = 3;
export const LANDLORD_HOMES = 5;
/** Court and tax records count for this long from their date; a dropped homestead for this long from when it went. */
export const RECORD_YEARS = 2;
/** An over-65 owner counts once they've owned it this long. */
export const SENIOR_YEARS = 15;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The records staff upload from records requests, each a list of its own. */
export const RECORD_KINDS = ["tax_delinquent", "probate", "lis_pendens", "divorce", "eviction", "heirship", "tax_suit", "lien", "fire", "unsafe_building"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export type SignalRow = {
  sourceId: string;
  kind: "code_violation" | "dilapidated" | "demolition" | "stalled_permit";
  address: string;
  detail: string;
  status?: string;
  caseNumber?: string;
  date: string;
};

type Feature = { attributes?: Record<string, unknown> };

const text = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed || undefined;
};
const epoch = (value: unknown): string | undefined =>
  typeof value === "number" && Number.isFinite(value) ? new Date(value).toISOString() : undefined;
/** "5/8/2025" → ISO. */
const slashDate = (value: unknown): string | undefined => {
  const m = typeof value === "string" ? value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/) : null;
  return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}T12:00:00.000Z` : undefined;
};

/** The code case layer's inspections as signals. */
export function codeCaseSignals(features: Feature[]): SignalRow[] {
  const rows: SignalRow[] = [];
  for (const f of features) {
    const a = f.attributes ?? {};
    const id = text(a.IMINSPECTIONID);
    const address = text(a.ADDRESS);
    const date = epoch(a.CREATED_DATE);
    if (!id || !address || !date) continue;
    rows.push({
      sourceId: `code:${id}`,
      kind: "code_violation",
      address,
      detail: text(a.VIOLATION) ?? "Code violation",
      status: text(a.STATUS),
      caseNumber: text(a.CASE_NUMBER),
      date,
    });
  }
  return rows;
}

/** The dilapidated buildings layer as signals. */
export function dilapidatedSignals(features: Feature[]): SignalRow[] {
  return features.flatMap((f) => {
    const a = f.attributes ?? {};
    const address = text(a.Address);
    const id = text(a.ID) ?? (typeof a.OBJECTID === "number" ? String(a.OBJECTID) : undefined);
    const date = epoch(a.Date) ?? epoch(a.CreationDate);
    if (!address || !id || !date) return [];
    return [{ sourceId: `dilapidated:${id}`, kind: "dilapidated" as const, address, detail: text(a.Zone) ?? "Dilapidated building", date }];
  });
}

/** The demolition layer as signals. */
export function demolitionSignals(features: Feature[]): SignalRow[] {
  return features.flatMap((f) => {
    const a = f.attributes ?? {};
    const address = text(a.Address);
    const id = typeof a.ObjectID === "number" ? String(a.ObjectID) : undefined;
    const date = slashDate(a.Issue_Approval_Date) ?? (typeof a.Year === "number" ? `${a.Year}-01-01T12:00:00.000Z` : undefined);
    if (!address || !id || !date) return [];
    const detail = [text(a.Work_Class), text(a.Abatement_Type)].filter(Boolean).join(", ") || "Demolition";
    return [{ sourceId: `demolition:${id}`, kind: "demolition" as const, address, detail, status: text(a.Status_1), date }];
  });
}

/** A stored permit that stopped, as a signal. */
export function stalledPermitSignal(p: { permitNumber: string; status?: string; address?: string; issuedAt?: string; appliedAt: string; name: string }): SignalRow | null {
  if (!p.status || !STALLED.has(p.status) || !p.address) return null;
  return { sourceId: `permit:${p.permitNumber}`, kind: "stalled_permit", address: p.address, detail: `${p.name}: ${p.status}`, status: p.status, date: p.issuedAt ?? p.appliedAt };
}

export type Stack = { lists: ListKey[]; score: number; codeCases: number; seriousCases: number; lastSignalAt?: string };

/** Which lists a home is on, and its stack score. */
export function stackFor(
  parcel: {
    ownerOccupied: boolean;
    mailing: { state?: string };
    deedDate?: string;
    owner?: string;
    owner2?: string;
    homestead?: boolean;
    over65?: boolean;
    homesteadDroppedAt?: string;
    returnedMail?: boolean;
  },
  signals: Array<Pick<SignalRow, "detail" | "caseNumber" | "date" | "sourceId"> & { kind: SignalRow["kind"] | RecordKind }>,
  extra: { preForeclosure: boolean; landlord: boolean },
  now = Date.now(),
): Stack {
  const lists = new Set<ListKey>();
  const codeFrom = new Date(now - CODE_YEARS * 365 * DAY_MS).toISOString();
  const recordFrom = new Date(now - RECORD_YEARS * 365 * DAY_MS).toISOString();
  for (const kind of RECORD_KINDS) if (signals.some((s) => s.kind === kind && s.date >= recordFrom)) lists.add(kind);
  if (isEstateName(parcel.owner) || isEstateName(parcel.owner2)) lists.add("inherited");
  if (parcel.returnedMail) lists.add("mail_returned");
  if (parcel.homestead === false && parcel.homesteadDroppedAt && parcel.homesteadDroppedAt >= recordFrom) lists.add("homestead_dropped");
  if (parcel.over65 && parcel.deedDate && parcel.deedDate <= new Date(now - SENIOR_YEARS * 365.25 * DAY_MS).toISOString().slice(0, 10)) lists.add("senior_long_owned");
  const code = signals.filter((s) => s.kind === "code_violation" && s.date >= codeFrom);
  const cases = new Set(code.map((s) => s.caseNumber ?? s.sourceId));
  const serious = new Set(code.filter((s) => SERIOUS.has(s.detail)).map((s) => s.caseNumber ?? s.sourceId));
  if (cases.size) lists.add("code_violation");
  if (serious.size) lists.add("serious_violation");
  if (cases.size >= REPEAT_CASES) lists.add("repeat_violations");
  if (signals.some((s) => s.kind === "dilapidated")) lists.add("dilapidated");
  if (signals.some((s) => s.kind === "demolition")) lists.add("demolition");
  if (signals.some((s) => s.kind === "stalled_permit")) lists.add("stalled_permit");
  if (extra.preForeclosure) lists.add("pre_foreclosure");
  if (!parcel.ownerOccupied) lists.add("absentee");
  const state = parcel.mailing.state?.toUpperCase();
  if (state && state !== "TX" && state !== "TEXAS") lists.add("out_of_state");
  if (parcel.deedDate && parcel.deedDate <= new Date(now - 20 * 365.25 * DAY_MS).toISOString().slice(0, 10)) lists.add("long_owned");
  if (extra.landlord) lists.add("landlord");
  const ordered = LIST_KEYS.filter((k) => lists.has(k));
  const dates = signals.map((s) => s.date).sort();
  return {
    lists: ordered,
    score: ordered.reduce((sum, k) => sum + LISTS[k].weight, 0),
    codeCases: cases.size,
    seriousCases: serious.size,
    lastSignalAt: dates[dates.length - 1],
  };
}

const csvCell = (value: unknown) => {
  const s = value === undefined || value === null ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Rows as CSV text, header first. */
export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\n");
}

/**
 * An estate or heirs on the roll (lib/parcels.ts isEstateOwner, repeated here to keep this file free of other
 * imports' weight): "ESTATE OF …", "… EST", "HEIRS OF …", "… DECD". "REAL ESTATE" is a business.
 */
export function isEstateName(owner: string | undefined): boolean {
  if (!owner) return false;
  const name = owner.toUpperCase().replace(/[.,]/g, " ").replace(/\bREAL\s+ESTATE\b/g, " ");
  // "PREMIUM ESTATE PROPERTIES LLC" and "AMERICAN ESTATE & TRUST LC" are businesses named for estates, not one.
  if (ESTATE_BUSINESS.test(name)) return false;
  return /\b(ESTATE|EST|HEIRS?|DECEASED|DEC'?D|DECD)\b/.test(name);
}

/** A business word on the roll (lib/parcels.ts isCompanyOwner's, plus LC and PLLC): such a name is never an estate. */
const ESTATE_BUSINESS =
  /\b(LLC|L L C|LC|PLLC|INC|LTD|LP|L P|CORP|CORPORATION|CO|COMPANY|HOMES?|BUILDERS?|PROPERTIES|PROPERTY|INVESTMENTS?|HOLDINGS|PARTNERS|PARTNERSHIP|CHURCH|MINISTRIES|BANK|MORTGAGE|AUTHORITY|ASSOCIATION|ASSN|REALTY|DEVELOPMENT|RENTALS?|ESTATES)\b/;

/** One row of an uploaded court or tax list: where, whose, when and which case; what is owed; who speaks for an estate. */
export type RecordLine = {
  line: number;
  address?: string;
  owner?: string;
  date?: string;
  caseNumber?: string;
  detail?: string;
  /** Tax-delinquent: the taxes owed in all, and over how many years. */
  owedCents?: number;
  yearsOwed?: number;
  /** Probate: the executor or administrator, who is the one to talk to. */
  contactName?: string;
};

type Column = { want: RegExp[]; not?: RegExp };
type ColumnKey = "contactName" | "style" | "yearsOwed" | "year" | "owed" | "address" | "owner" | "date" | "caseNumber";
const OWNER_NOT = /\b(mail(ing)?|address|executor|executrix|administrator|representative|applicant|attorney|plaintiff|tenant|city|state|zip|id|number|no|phone|street|company code)\b/i;
/**
 * The columns county offices send, best name first: "Property Address" is taken over a bare "Address", and an
 * owner's mailing address is never read as the property. Each column is taken once, in this order.
 */
const COLUMNS: Record<ColumnKey, Column> = {
  contactName: { want: [/\b(executor|executrix|administrator|administratrix|personal representative|representative|applicant)\b/i], not: /\b(address|phone|e-?mail|city|state|zip|attorney)\b/i },
  // How a court names a case: "In the Estate of John Doe, Deceased". Read by namesInStyle, never as a name itself.
  style: { want: [/^(case |cause )?(style|caption)( of (the )?(case|cause))?$/i, /^(case|cause) (name|title|description)$/i] },
  yearsOwed: { want: [/\byears? (owed|delinquent|due|past due)\b/i, /(\bnumber|\bno\.?|#)\s*(of\s+)?years\b/i] },
  year: { want: [/^(tax |delinquent )?years?$/i, /\btax years?\b/i] },
  owed: { want: [/\b(total|amount|amt|balance)\b.*\b(due|owed|owing|delinquent)\b/i, /\b(balance|owed|amount|amt|total)\b/i, /\b(due|levy|taxes)\b/i], not: /\b(dates?|years?|value|by|market|appraised)\b/i },
  address: {
    want: [/\b(property address|situs|site address|physical address|premises|property location)\b/i, /^(address|property|location|street|street address)$/i, /\b(address|location)\b/i],
    not: /\b(mail(ing)?|owner'?s?|executor|executrix|administrator|representative|applicant|attorney|plaintiff|creditor|claimant|lienholder|e-?mail|city|state|zip)\b/i,
  },
  owner: { want: [/^owner'?s?( ?name)?( ?1)?$/i, /\b(owner|decedent|deceased|taxpayer|grantor)\b/i, /\b(defendant|respondent|petitioner|name)\b/i], not: OWNER_NOT },
  date: { want: [/\b(filed|filing date|date filed|file date|recorded|recording date)\b/i, /\bdate\b/i], not: /\b(birth|death|dob|due|paid|printed)\b/i },
  caseNumber: { want: [/\b(case|cause|instrument|account|acct|docket)\b/i, /(\b(number|no|id|geo ?id)\b|#)/i], not: /\b(phone|street|zip|style|type|status)\b/i },
};
/** In an eviction the owner is whoever filed it; the defendant is the tenant, who must never be taken for the owner. */
const EVICTION_OWNER: Column = { want: [/\b(plaintiff|landlord)\b/i, /\bowner\b/i], not: /\b(address|attorney|phone|city|state|zip|tenant|defendant)\b/i };

/** Columns read differently on some lists: each names more than one person, and only one of them is the owner. */
const KIND_COLUMNS: Partial<Record<RecordKind, Partial<Record<ColumnKey, Column>>>> = {
  eviction: { owner: EVICTION_OWNER },
  // Whoever owes, never whoever is owed. Clerks don't agree on which of the two is the grantor, so that isn't guessed.
  lien: { owner: { want: [/\b(debtor|defendant|taxpayer)\b/i, /\bowner\b/i], not: /\b(creditor|claimant|lienholder|plaintiff|address|attorney|phone|city|state|zip|id|number|no)\b/i } },
  // Who died, never the heir or witness who signed.
  heirship: { owner: { want: [/\b(decedent|deceased)\b/i, /\bowner\b/i], not: /\b(heirs?|affiant|witness|address|phone|city|state|zip|id|number|no|date)\b/i } },
  // "Name" on a fire report can be whoever called it in, and its "Cause" is how the fire started, not a case number.
  fire: {
    owner: { want: [/\bowner\b/i], not: OWNER_NOT },
    caseNumber: { want: [/\b(incident|case|run|report|alarm)\b.*(\b(number|num|no|id)\b|#)/i, /(\b(number|no|id)\b|#)/i, /^(incident|case)$/i], not: /\b(cause|phone|street|zip|type|status|station|unit)\b/i },
  },
  unsafe_building: { owner: { want: [/\bowner\b/i], not: OWNER_NOT } },
};

/** "5/8/2025", "2025-05-08", "May 8, 2025" → "2025-05-08", or nothing. */
export function recordDate(value: string | undefined): string | undefined {
  const v = (value ?? "").trim();
  let m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${year}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  const t = Date.parse(v);
  return Number.isFinite(t) && /[a-z]/i.test(v) ? new Date(t).toISOString().slice(0, 10) : undefined;
}

/** "$1,234.56" → 123456; a credit "(12.00)" is negative; nothing when it isn't an amount. */
export function moneyCents(value: string | undefined): number | undefined {
  const v = (value ?? "").replace(/[$,\s]/g, "");
  const m = v.match(/^(\()?(-)?(\d+(?:\.\d+)?|\.\d+)\)?$/);
  return m ? Math.round(Number(m[3]) * 100) * (m[1] || m[2] ? -1 : 1) : undefined;
}

/** The tax years a cell names: "2023", "2021, 2022" and "2019-2023" (every year between). */
function taxYears(value: string | undefined): string[] {
  const years = new Set<string>();
  for (const [, from, to] of (value ?? "").matchAll(/\b((?:19|20)\d{2})(?:\s*(?:-|to|thru|through)\s*((?:19|20)\d{2}))?\b/gi)) {
    const last = Math.min(Number(to ?? from), Number(from) + 60);
    for (let y = Number(from); y <= last; y++) years.add(String(y));
  }
  return [...years];
}

type ReadLine = RecordLine & { years?: string[]; raw: string; /** The cells that aren't the address, owner, date or number. */ cells: string[] };

/** Rows of cells: commas or, when copied out of a spreadsheet, tabs. */
const cellsOfText = (text: string) => {
  const first = text.split(/\r?\n/, 10).join("\n");
  return first.includes("\t") ? text.replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.split("\t").map((c) => c.replace(/^"(.*)"$/, "$1"))) : parseCsv(text);
};

/** Aliases and "et al" off a name in a case title. */
const caseName = (s: string) =>
  s.replace(/[,;]?\s*\b(et\s+(al|ux|vir)|a\/?k\/?a|f\/?k\/?a|also known as|formerly known as|individually|as (trustee|executor|administrator))\b.*$/i, "").replace(/^[\s,;:]+|[\s,;:.]+$/g, "").trim();

/**
 * Whose property a court case is about, from its title: who died (probate), both spouses (divorce), the landlord who
 * filed (eviction, never the tenant), or the one sued (lis pendens). Nothing when the title doesn't say so plainly.
 */
export function namesInStyle(style: string, kind: RecordKind): string[] {
  const s = style.replace(/\s+/g, " ").trim();
  const sides = s.split(/\s+v(?:s|ersus)?\.?\s+/i);
  let names: string[] = [];
  if (kind === "probate" || kind === "heirship") {
    const m = s.match(/\bestate of:?\s+(.+)$/i);
    if (m && !/\b(incapacitated|ward|minor|guardianship)\b/i.test(s)) names = [m[1].replace(/[,(]?\s*\b(deceased|decedent|dec'?d)\b.*$/i, "")];
  } else if (kind === "divorce") {
    const m = s.match(/\bmarriage of:?\s+(.+)$/i);
    if (m) names = m[1].replace(/[,;]?\s*\band in the interests? of\b.*$/i, "").split(/\s+(?:and|&)\s+/i);
    else if (sides.length === 2) names = sides;
    if (names.length !== 2) names = [];
  } else if (kind === "eviction" && sides.length === 2) names = [sides[0]];
  else if ((kind === "lis_pendens" || kind === "tax_suit" || kind === "lien") && sides.length === 2) names = [sides[1]];
  return names.map(caseName).filter((n) => n.includes(" ") && n.length <= 120);
}

/** A notice of a foreclosure sale, filed among other records: its home goes in the auction list, and its owner isn't contacted. */
const FORECLOSURE_NOTICE = /\b(trustee'?s'? sale|pre-?foreclosure|foreclosure (sale|notice)|notice of (foreclosure|default|(substitute )?trustee|sale))\b/i;

/** A fire that isn't a building's, or a call that wasn't a fire. */
const OTHER_FIRE = /\b(vehicle|automobile|car|truck|grass|brush|wildland|vegetation|crop|trash|rubbish|refuse|dumpster)\b.*\bfire\b|^(vehicle|automobile|car|truck|grass|brush|trash|rubbish|dumpster)$|\bconfined to (container|cooking|chimney|flue|object)|\b(medical|ems call|false alarm|false call|good intent|smoke scare|accident|collision)\b/i;
const A_BUILDING = /\b(building|structure|house|home|dwelling|apartment)\b/i;
/** Its owner may be the victim of a crime, whom Texas doesn't let anyone solicit from these reports (Bus. & Com. Code 504.002). */
const SET_FIRE = /\b(arson|incendiary|intentional(ly)?|suspicious|under investigation)\b/i;
const LIEN_GONE = /\b(releases?|released|satisfaction|satisfied|discharged?|withdrawn|withdrawal|cancell?ed|cancellation)\b/i;
const SUIT_OVER = /\b(dismiss(ed|al)|non-?suit(ed)?|paid in full)\b/i;
/** A row that doesn't put a property on the list, though the office sent it. */
function skips(r: ReadLine, kind: RecordKind): boolean {
  if (kind === "lien") return r.cells.some((c) => LIEN_GONE.test(c));
  if (kind === "tax_suit") return r.cells.some((c) => SUIT_OVER.test(c));
  return kind === "fire" && (SET_FIRE.test(r.raw) || r.cells.some((c) => OTHER_FIRE.test(c) && !(A_BUILDING.test(c) && !/\bconfined to (container|cooking|chimney|flue|object)/i.test(c))));
}

/** Which column is which, by its name in the header; undefined when this row isn't a header. */
function columnsOf(row: string[], kind?: RecordKind): Partial<Record<ColumnKey, number>> | undefined {
  const at: Partial<Record<ColumnKey, number>> = {};
  const taken = new Set<number>();
  const heads = row.map((h) => h.replace(/[_\s]+/g, " ").trim());
  for (const key of Object.keys(COLUMNS) as ColumnKey[]) {
    if (key === "style" && kind === "tax_delinquent") continue;
    if ((key === "contactName" && kind && kind !== "probate") || ((key === "owed" || key === "year" || key === "yearsOwed") && kind && kind !== "tax_delinquent")) continue;
    const { want, not } = (kind && KIND_COLUMNS[kind]?.[key]) ?? COLUMNS[key];
    for (const re of want) {
      // A heading has no house number in it: "100 MAIN STREET" is a row, not the heading "Street".
      const i = heads.findIndex((h, n) => !taken.has(n) && h.length <= 60 && !/^\d/.test(h) && re.test(h) && !not?.test(h));
      if (i < 0) continue;
      at[key] = i;
      taken.add(i);
      break;
    }
  }
  return at.address !== undefined || at.owner !== undefined || (kind !== undefined && at.style !== undefined) || (kind === "tax_delinquent" && at.caseNumber !== undefined && at.owed !== undefined) ? at : undefined;
}

function readLines(text: string, kind?: RecordKind): ReadLine[] {
  const rows = cellsOfText(text.trim()).filter((r) => r.some((c) => c.trim())).map((cells, i) => ({ cells, line: i + 1 }));
  if (rows.length === 0) return [];
  // The office's own title lines can come before the header; a one-column list has its heading on the first line.
  let head = rows.slice(0, 10).findIndex((r) => r.cells.filter((c) => c.trim()).length > 1 && columnsOf(r.cells, kind));
  if (head < 0 && columnsOf(rows[0].cells, kind)) head = 0;
  const at = head >= 0 ? columnsOf(rows[head].cells, kind)! : undefined;
  // Names and no word on whose: said, rather than each line read as an address.
  if (!at && (kind === "lien" || kind === "heirship") && rows.slice(0, 10).some((r) => r.cells.some((c) => /^\W*(grantors?|grantees?)\b/i.test(c)))) return [];
  const cell = (r: string[], i: number | undefined) => (i === undefined ? undefined : r[i]?.replace(/\s+/g, " ").trim() || undefined);
  const heading = head >= 0 ? rows[head].cells.join("|") : undefined;
  return rows.slice(head + 1).flatMap(({ cells: r, line }): ReadLine[] => {
    const raw = r.join("|");
    if (!at) return [{ line, raw, cells: [], address: r.join(" ").replace(/\s+/g, " ").trim() || undefined }];
    // The heading repeated on each printed page, and the totals line at the end.
    if (raw === heading || /^(grand |sub ?|report )?totals?\b/i.test(r.find((c) => c.trim())?.trim() ?? "")) return [];
    const taken = new Set(Object.values(at));
    const rest = r.filter((_, i) => !taken.has(i)).map((c) => c.trim()).filter(Boolean);
    const years = taxYears(cell(r, at.year));
    const count = Number(cell(r, at.yearsOwed));
    const style = cell(r, at.style);
    const named = cell(r, at.owner);
    // A divorce is about both of them: a line each, the same case.
    const owners = named ? [named] : style && kind ? namesInStyle(style, kind) : [];
    return (owners.length ? owners : [undefined]).map((owner) => ({
      line,
      raw,
      cells: rest,
      address: cell(r, at.address),
      owner,
      date: recordDate(cell(r, at.date)),
      caseNumber: cell(r, at.caseNumber),
      detail: rest.join(" · ").slice(0, 200) || undefined,
      ...(at.owed !== undefined ? { owedCents: moneyCents(cell(r, at.owed)) } : {}),
      ...(years.length ? { years } : {}),
      ...(Number.isInteger(count) && count > 0 && count < 100 ? { yearsOwed: count } : {}),
      ...(at.contactName !== undefined ? { contactName: cell(r, at.contactName)?.slice(0, 120) } : {}),
    }));
  });
}

/** A line without what it was read from. */
function asRecord(line: ReadLine): RecordLine {
  const r: RecordLine & Partial<ReadLine> = { ...line };
  delete r.raw;
  delete r.cells;
  delete r.years;
  return r;
}

/**
 * Pasted or uploaded records, as rows. With a header, its columns are found by name (address, owner/decedent/
 * defendant, date/filed, case/cause/account); without one, each line is an address. Blank lines are skipped.
 */
export function parseRecords(text: string, kind?: RecordKind): RecordLine[] {
  return readLines(text, kind).map(asRecord);
}

export type RecordFile = {
  rows: RecordLine[];
  /** Lines in the file, before a tax roll's lines were added up by account. */
  read: number;
  /** Lines with no address, owner or account to go by. */
  empty: number;
  /** Tax accounts whose lines come to nothing owed: left out. */
  paid: number;
  /** Notices of a foreclosure sale among the lis pendens: left out, since those owners are never contacted. */
  foreclosures: number;
  /** Rows that don't put a property on the list: released liens, car fires, dropped suits. */
  skipped?: number;
};

/**
 * A whole county file, ready to send: nothing cut off, and on a tax roll (which has a line per account per year, or
 * per taxing office) each account once, with its lines added up and its years counted.
 */
export function readRecordFile(text: string, kind: RecordKind): RecordFile {
  const all = readLines(text, kind);
  const lines = kind === "lis_pendens" ? all.filter((r) => !FORECLOSURE_NOTICE.test(r.raw)) : all;
  const foreclosures = all.length - lines.length;
  const kept = lines.filter((r) => !skips(r, kind));
  const skipped = lines.length - kept.length;
  const read = new Set(all.map((r) => r.line)).size;
  const usable = kept.filter((r) => r.address || (r.owner && kind !== "fire" && kind !== "unsafe_building") || (kind === "tax_delinquent" && r.caseNumber));
  const empty = kept.length - usable.length;
  if (kind !== "tax_delinquent") return { rows: usable.map(asRecord), read, empty, paid: 0, foreclosures, ...(skipped ? { skipped } : {}) };
  const accounts = new Map<string, ReadLine & { allYears: Set<string> }>();
  const seen = new Set<string>();
  for (const r of usable) {
    // The very same line twice is one line printed twice, not twice the debt.
    if (seen.has(r.raw)) continue;
    seen.add(r.raw);
    const key = (r.caseNumber ?? `${r.address ?? ""}|${r.owner ?? ""}`).toUpperCase();
    const had = accounts.get(key);
    if (!had) {
      accounts.set(key, { ...r, allYears: new Set(r.years) });
      continue;
    }
    for (const y of r.years ?? []) had.allYears.add(y);
    if (r.owedCents !== undefined) had.owedCents = (had.owedCents ?? 0) + r.owedCents;
    had.yearsOwed = Math.max(had.yearsOwed ?? 0, r.yearsOwed ?? 0) || undefined;
    had.address ??= r.address;
    had.owner ??= r.owner;
  }
  const rows: RecordLine[] = [];
  let paid = 0;
  for (const { allYears, ...line } of accounts.values()) {
    const r = asRecord(line);
    if (r.owedCents !== undefined && r.owedCents <= 0) paid++;
    else {
      const yearsOwed = Math.max(allYears.size, r.yearsOwed ?? 0);
      rows.push({ ...r, ...(yearsOwed ? { yearsOwed } : {}) });
    }
  }
  return { rows, read, empty, paid, foreclosures };
}

/** A person's name as written on a court list ("John A Smith") the roll's way round too ("SMITH JOHN A"). */
export function nameOrders(name: string): string[] {
  const words = name.toUpperCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length < 2) return words.length ? [words.join(" ")] : [];
  const rollOrder = [words[words.length - 1], ...words.slice(0, -1)].join(" ");
  return [...new Set([words.join(" "), rollOrder])];
}
