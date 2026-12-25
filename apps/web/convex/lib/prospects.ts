// Prospects: the businesses a company sells to by phone. How a row of a
// spreadsheet becomes one, the order they are called in, and what the caller
// says. Pure, so the page reads files with the same rules the server keeps.

import { parseCsv } from "./ads";
import { normalizePhone } from "./intake";

export const PROSPECT_STATUSES = ["to_call", "callback", "interested", "not_interested", "wrong_number", "do_not_call"] as const;
export type ProspectStatus = (typeof PROSPECT_STATUSES)[number];

export const PROSPECT_OUTCOMES = ["no_answer", "voicemail", "callback", "interested", "not_interested", "wrong_number", "do_not_call"] as const;
export type ProspectOutcome = (typeof PROSPECT_OUTCOMES)[number];

export const PROSPECT_OUTCOME_LABEL: Record<ProspectOutcome, string> = {
  no_answer: "No answer",
  voicemail: "Left voicemail",
  callback: "Call back",
  interested: "Interested",
  not_interested: "Not interested",
  wrong_number: "Wrong number",
  do_not_call: "Don't call again",
};

/** Outcomes where nobody picked up: the company stays on the list to call. */
export const MISSED: ReadonlySet<ProspectOutcome> = new Set(["no_answer", "voicemail"]);
/** Outcomes where someone at the company picked up. */
export const ANSWERED: ReadonlySet<ProspectOutcome> = new Set(["callback", "interested", "not_interested", "do_not_call"]);

export interface ProspectRow {
  company: string;
  phone: string;
  trade: string;
  tier?: string;
  email?: string;
  website?: string;
  city?: string;
  address?: string;
  market?: string;
  rating?: number;
  reviews?: number;
  notes?: string;
}

/** Rows sent to the server at a time. */
export const IMPORT_CHUNK = 200;
export const MAX_IMPORT_ROWS = 5000;

const LIMITS = { company: 160, trade: 40, tier: 1, email: 254, website: 300, city: 80, address: 200, market: 80, notes: 500 } as const;

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) || undefined : undefined);
const amount = (value: unknown, max: number) => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value.replace(/,/g, "")) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= max ? n : undefined;
};

/** "Pest_Control, solar" is filed under "pest control". */
export const tradeOf = (value: unknown) => clip(typeof value === "string" ? value.split(",")[0].replace(/_/g, " ").toLowerCase() : undefined, LIMITS.trade) ?? "other";

/** A row as it is kept, or nothing when it has no company name or no number to call. */
export function cleanProspect(row: Record<string, unknown>): ProspectRow | undefined {
  const company = clip(row.company, LIMITS.company);
  const phone = normalizePhone(typeof row.phone === "string" ? row.phone : undefined);
  if (!company || !phone) return undefined;
  const email = clip(row.email, LIMITS.email)?.toLowerCase();
  const website = clip(row.website, LIMITS.website);
  const tier = clip(row.tier, LIMITS.tier)?.toUpperCase();
  const cleaned: ProspectRow = {
    company,
    phone,
    trade: tradeOf(row.trade),
    tier: tier && /^[A-C]$/.test(tier) ? tier : undefined,
    email: email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : undefined,
    website: website && /^https?:\/\/[^\s]+$/i.test(website) ? website : undefined,
    city: clip(row.city, LIMITS.city),
    address: clip(row.address, LIMITS.address),
    market: clip(row.market, LIMITS.market),
    rating: amount(row.rating, 5),
    reviews: amount(row.reviews, 10_000_000),
    notes: clip(row.notes, LIMITS.notes),
  };
  for (const key of Object.keys(cleaned) as Array<keyof ProspectRow>) if (cleaned[key] === undefined) delete cleaned[key];
  return cleaned;
}

/** Column names each field is read from; the first match wins. */
const COLUMNS: Record<keyof ProspectRow, string[]> = {
  company: ["company", "companyname", "business", "businessname", "name"],
  phone: ["phone", "phonenumber", "businessphone", "mainphone"],
  trade: ["vertical", "trade", "industry", "category"],
  tier: ["tier"],
  email: ["email", "emailaddress"],
  website: ["website", "url", "site"],
  city: ["city"],
  address: ["address", "streetaddress"],
  market: ["market", "region"],
  rating: ["googlerating", "rating"],
  reviews: ["googlereviews", "reviews", "reviewcount"],
  notes: ["notes", "signals"],
};

/** The companies in a spreadsheet saved as CSV, once per phone number, and how many rows couldn't be called. */
export function readProspects(csv: string): { rows: ProspectRow[]; noPhone: number; repeats: number } {
  const [header, ...body] = parseCsv(csv).filter((r) => r.some((c) => c.trim()));
  if (!header) throw new Error("That file is empty.");
  const names = header.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const at = Object.fromEntries(
    Object.entries(COLUMNS).map(([field, options]) => [field, options.map((o) => names.indexOf(o)).find((i) => i >= 0) ?? -1]),
  ) as Record<keyof ProspectRow, number>;
  if (at.company < 0 || at.phone < 0) throw new Error("The file needs a Company column and a Phone column.");
  if (body.length > MAX_IMPORT_ROWS) throw new Error(`Choose a file with ${MAX_IMPORT_ROWS.toLocaleString("en-US")} companies or fewer.`);
  const byPhone = new Map<string, ProspectRow>();
  let noPhone = 0;
  let repeats = 0;
  for (const cells of body) {
    const row = cleanProspect(Object.fromEntries(Object.entries(at).map(([field, i]) => [field, i < 0 ? undefined : cells[i]])));
    if (!row) noPhone++;
    else if (byPhone.has(row.phone)) repeats++;
    else byPhone.set(row.phone, row);
  }
  return { rows: [...byPhone.values()], noPhone, repeats };
}

const HOUR = 60 * 60 * 1000;
/** A company that didn't pick up comes back the next day. */
export const RETRY_MS = 20 * HOUR;

/**
 * Where a company nobody has called yet sits: best first (tier, then
 * reviews). Below zero, so new companies come before anyone being retried,
 * whose place is the time they're due.
 */
export function freshPlace(row: Pick<ProspectRow, "tier" | "reviews">): number {
  const tier = row.tier === "A" ? 3 : row.tier === "B" ? 2 : row.tier === "C" ? 1 : 0;
  return -(tier * 100_000_000 + (row.reviews ?? 0)) - 1;
}

export const MAX_SCRIPT = 3000;
export const DEFAULT_SCRIPT = `Hi, this is {caller} with {us}. Is the owner around?

I'm calling {trade} companies in Texas. We help them answer every new lead in minutes and get the estimate on the calendar.

Who handles your new leads right now?

What happens when one comes in after hours, or while everyone is on a job?

If it's a problem worth fixing: could I show you how it works? It takes 15 minutes. What day is good?`;

/** The script with this call's names in it. */
export const fillScript = (script: string, names: { caller: string; us: string; company: string; trade: string; city?: string }) =>
  script.replace(/\{(caller|us|company|trade|city)\}/g, (_, key: keyof typeof names) => names[key] || (key === "city" ? "your area" : ""));

// ---- The same business in Outreach ----

/** "roofing" is the list "Roofing companies". */
export const listTitle = (trade: string) => (trade === "other" ? "Other companies" : `${trade[0].toUpperCase()}${trade.slice(1)} companies`);

/** The company's name without what a map listing adds for searches: "Bondoc Roofing: San Antonio Roofing Company" is Bondoc Roofing. */
export const searchable = (company: string) => company.split(/\s*[|:]\s*|\s+[-\u2013\u2014]\s+/)[0].trim() || company;

/** Its site's address alone: "https://www.peak.example/?utm=1" is peak.example. */
export const siteOf = (website?: string) =>
  website?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0] || undefined;

/** Why it's on the list, in a line. */
export const whyCall = (p: Pick<ProspectRow, "trade" | "city" | "rating" | "reviews">) =>
  `${p.trade === "other" ? "Company" : `${p.trade[0].toUpperCase()}${p.trade.slice(1)} company`}${p.city ? ` in ${p.city}` : ""}${p.reviews ? `, ${p.reviews.toLocaleString("en-US")} Google reviews` : ""}${p.reviews && p.rating ? ` at ${p.rating} stars` : ""}`;

/** Where it is, from the one-line address a map listing gives: "12 Main St, Dallas, TX 75201". */
export function mailingOf({ address, city }: Pick<ProspectRow, "address" | "city">) {
  const m = address?.match(/^(.+?),\s*([^,]+),\s*([A-Z]{2})\b\s*(\d{5})?/);
  return m ? { address: m[1], city: m[2].trim(), state: m[3], ...(m[4] ? { zip: m[4] } : {}) } : { ...(address ? { address } : {}), ...(city ? { city } : {}), state: "TX" };
}
