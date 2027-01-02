// The county offices that keep the records the wholesale lists go by, what each is asked for, and how the app tells
// an answer from them from anyone else's email. Plain data and words: no Convex, so the page uses it too.
//
// Emails and phones are the offices' own published ones (co.midland.tx.us department pages and midcad.org, read Dec 24,
// 2026). One left out wasn't published: staff add it when they ask.
import type { RecordKind } from "./signals";

export type Office = {
  key: string;
  county: "Midland" | "Ector";
  kind: RecordKind;
  /** The list, in plain words. */
  label: string;
  /** Who is asked. */
  office: string;
  email?: string;
  phone?: string;
  /** The appraisal district's tax roll is kept apart from the county's (schema.ts sellerRecords.source). */
  source?: "cad";
  /** Email domains the office answers from, besides the one asked. */
  domains?: string[];
  /** Where a person can look the same records up. */
  lookup?: { url: string; how: string };
  /** A city's records, not the county's: the city, as its letter names it. */
  city?: "Midland" | "Odessa";
  /** Where this office wants requests made, instead of by email. */
  portal?: string;
};

const MIDLAND_DOMAINS = ["co.midland.tx.us", "mcounty.com"];
const MIDLAND_COURTS = { url: "https://portal.mcounty.com/portal", how: "County court search. Needs an account." };
const MIDLAND_LAND = { url: "https://midland.tx.publicsearch.us", how: "County records search. Look for lis pendens by recorded date." };
const ECTOR_COURTS = { url: "https://portal-txector.tylertech.cloud/PortalProd", how: "Odessa court search. The case list is free." };
const ECTOR_LAND = "http://ectorcountytx-web.tylerhost.net/web";

export const OFFICES: Office[] = [
  { key: "midland_tax", county: "Midland", kind: "tax_delinquent", label: "Behind on county taxes", office: "Midland County tax office", email: "tax101@co.midland.tx.us", phone: "432-688-4810", domains: MIDLAND_DOMAINS },
  { key: "midland_cad", county: "Midland", kind: "tax_delinquent", label: "Behind on property taxes (all offices)", office: "Midland Central Appraisal District", email: "recordsrequest@midcad.org", phone: "432-699-4991", source: "cad" },
  { key: "midland_probate", county: "Midland", kind: "probate", label: "Passed away (probate)", office: "Midland County Clerk, probate", email: "CCcrtcopy@co.midland.tx.us", phone: "432-688-4402", domains: MIDLAND_DOMAINS, lookup: MIDLAND_COURTS },
  { key: "midland_lis_pendens", county: "Midland", kind: "lis_pendens", label: "Lawsuit over the property (lis pendens)", office: "Midland County Clerk, land records", email: "ccland@co.midland.tx.us", phone: "432-688-4401", domains: MIDLAND_DOMAINS, lookup: MIDLAND_LAND },
  { key: "midland_divorce", county: "Midland", kind: "divorce", label: "Divorce", office: "Midland County District Clerk", phone: "432-688-4500", domains: MIDLAND_DOMAINS },
  { key: "midland_eviction", county: "Midland", kind: "eviction", label: "Evictions (landlords)", office: "Midland County Justice of the Peace", phone: "432-688-4721", domains: MIDLAND_DOMAINS },
  { key: "ector_tax", county: "Ector", kind: "tax_delinquent", label: "Behind on taxes", office: "Ector County tax office" },
  { key: "ector_probate", county: "Ector", kind: "probate", label: "Passed away (probate)", office: "Ector County Clerk, probate", lookup: ECTOR_COURTS },
  { key: "ector_lis_pendens", county: "Ector", kind: "lis_pendens", label: "Lawsuit over the property (lis pendens)", office: "Ector County Clerk, land records", lookup: { url: ECTOR_LAND, how: "Odessa land records. Look for lis pendens by recorded date." } },
  { key: "ector_divorce", county: "Ector", kind: "divorce", label: "Divorce", office: "Ector County District Clerk", lookup: ECTOR_COURTS },
  { key: "ector_eviction", county: "Ector", kind: "eviction", label: "Evictions (landlords)", office: "Ector County Justice of the Peace" },
  // Midland's request page and city line are on midlandtexas.gov/460 (read Jan 2, 2027). Odessa's weren't found.
  { key: "midland_heirship", county: "Midland", kind: "heirship", label: "Inherited without probate (heirship papers)", office: "Midland County Clerk, land records", email: "ccland@co.midland.tx.us", phone: "432-688-4401", domains: MIDLAND_DOMAINS, lookup: { ...MIDLAND_LAND, how: "County records search. Look for affidavit of heirship by recorded date." } },
  { key: "midland_lien", county: "Midland", kind: "lien", label: "Liens", office: "Midland County Clerk, land records", email: "ccland@co.midland.tx.us", phone: "432-688-4401", domains: MIDLAND_DOMAINS, lookup: { ...MIDLAND_LAND, how: "County records search. Look for liens and abstracts of judgment by recorded date." } },
  { key: "midland_tax_suit", county: "Midland", kind: "tax_suit", label: "Sued over back taxes", office: "Midland County District Clerk", phone: "432-688-4500", domains: MIDLAND_DOMAINS, lookup: MIDLAND_COURTS },
  { key: "midland_fire", county: "Midland", city: "Midland", kind: "fire", label: "Fire damage", office: "City of Midland, public records", phone: "432-685-7100", domains: ["midlandtexas.gov"], portal: "https://midlandtx.mycusthelp.com/WEBAPP/_rs/SupportHome.aspx" },
  { key: "ector_heirship", county: "Ector", kind: "heirship", label: "Inherited without probate (heirship papers)", office: "Ector County Clerk, land records", lookup: { url: ECTOR_LAND, how: "Odessa land records. Look for affidavit of heirship by recorded date." } },
  { key: "ector_lien", county: "Ector", kind: "lien", label: "Liens", office: "Ector County Clerk, land records", lookup: { url: ECTOR_LAND, how: "Odessa land records. Look for liens and abstracts of judgment by recorded date." } },
  { key: "ector_tax_suit", county: "Ector", kind: "tax_suit", label: "Sued over back taxes", office: "Ector County District Clerk", lookup: ECTOR_COURTS },
  { key: "ector_fire", county: "Ector", city: "Odessa", kind: "fire", label: "Fire damage", office: "City of Odessa, public records" },
  // Midland's are read from the city's map every day (signals.ts).
  { key: "ector_unsafe", county: "Ector", city: "Odessa", kind: "unsafe_building", label: "Unsafe and run-down buildings", office: "City of Odessa, public records" },
];
export const officeOf = (key: string) => OFFICES.find((o) => o.key === key);

/** Months between asks when "Ask again" is on. */
export const REPEAT_MONTHS = 3;

const ACT = "Under the Texas Public Information Act (Texas Government Code, Chapter 552), I am asking for";
const COURT = "Under the public's right of access to court records, I am asking for";

const ASK: Record<RecordKind, (place: string, since: string) => { subject: string; ask: string }> = {
  tax_delinquent: (place) => ({
    subject: `Public information request: delinquent property tax list, ${place}`,
    ask: `${ACT} your most recent list of ${place} properties with unpaid, past-due property taxes.

For each property, please include:
- Account or property ID
- Property address
- Owner's name and mailing address
- Tax years owed
- Total amount owed

Please send the full list, including vacant land and property owned by companies. Please also tell me the date of the list.`,
  }),
  probate: (place, since) => ({
    subject: `Records request: probate case list, ${place}`,
    ask: `${COURT} a list of the probate cases filed in ${place} since ${since}.

For each case, please include:
- Case number and date filed
- Name of the person who died
- Name and mailing address of the executor or applicant, if the case index has them

I only need the list, not copies of the filings.`,
  }),
  lis_pendens: (place, since) => ({
    subject: `Public information request: lis pendens list, ${place}`,
    ask: `${ACT} a list of the lis pendens recorded in ${place} since ${since}.

For each one, please include:
- Document number and date recorded
- Names of the parties
- Property address or legal description

I only need the list, not copies of the documents.`,
  }),
  divorce: (place, since) => ({
    subject: `Records request: divorce case list, ${place}`,
    ask: `${COURT} a list of the divorce cases filed in ${place} since ${since}.

For each case, please include:
- Case number and date filed
- Names of both parties

I only need the list, not copies of the filings, and nothing about children or protective orders.`,
  }),
  eviction: (place, since) => ({
    subject: `Records request: eviction case list, ${place}`,
    ask: `${COURT} a list of the eviction cases filed in ${place} since ${since}.

For each case, please include:
- Case number and date filed
- Name of the landlord who filed
- Property address

I only need the list, not copies of the filings.`,
  }),
  heirship: (place, since) => ({
    subject: `Public information request: affidavits of heirship, ${place}`,
    ask: `${ACT} a list of the affidavits of heirship recorded in ${place} since ${since}.

For each one, please include:
- Document number and date recorded
- Name of the person who died, in a column of its own
- Property address or legal description, if your index has it

I only need the list, not copies of the documents.`,
  }),
  tax_suit: (place, since) => ({
    subject: `Records request: delinquent property tax lawsuits, ${place}`,
    ask: `${COURT} a list of the delinquent property tax lawsuits filed in ${place} since ${since}.

For each case, please include:
- Case number and date filed
- Name of the defendant who owns the property
- Property address or tax account number, if the case index has it
- Whether the case is open, decided or dismissed

I only need the list, not copies of the filings.`,
  }),
  lien: (place, since) => ({
    subject: `Public information request: recorded liens, ${place}`,
    ask: `${ACT} a list of the liens recorded in ${place} since ${since}: abstracts of judgment, federal and state tax liens, mechanic's liens, city liens and homeowner association liens. Please leave out mortgages and deeds of trust.

For each one, please include:
- Document number, type and date recorded
- Name of the person who owes, in a column called "Debtor"
- Name of who is owed, in a column called "Creditor"
- Property address, if your index has it

If your index shows a lien has been released, please leave it out. I only need the list, not copies of the documents.`,
  }),
  fire: (place, since) => ({
    subject: `Public information request: building fires, ${place}`,
    ask: `${ACT} a list of the building fires the ${place} fire department answered since ${since}.

For each one, please include:
- Incident number and date
- Street address
- Type of incident
- Amount of damage, if you record it

Please leave out medical calls, vehicle and grass fires, and any fire that was set or is under investigation. I don't need anyone's name.`,
  }),
  unsafe_building: (place, since) => ({
    subject: `Public information request: unsafe buildings, ${place}`,
    ask: `${ACT} a list of the buildings the ${place} has found substandard, dangerous or ordered repaired or torn down since ${since}, and any older cases still open.

For each one, please include:
- Case number and date
- Property address
- Status of the case

I only need the list, not copies of the case files.`,
  }),
};

/** The email to an office, ready to read over and send. Court lists go back a year the first time. */
export function letterFor(office: Office, who: { name: string; phone: string }, now = Date.now()): { subject: string; body: string } {
  const from = new Date(now);
  from.setUTCFullYear(from.getUTCFullYear() - 1);
  const since = from.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const { subject, ask } = ASK[office.kind](office.city ? `City of ${office.city}` : `${office.county} County`, since);
  return {
    subject,
    body: `Hello,

${ask}

An Excel or CSV file attached to your reply is best. If you already have a file like this, please send it as is.

I don't need any confidential information. If there will be a charge, please send me the cost before you start.

Thank you,
${who.name.trim()}
${who.phone.trim()}`,
  };
}

/** What to say to a file the app can't read: a PDF, most often. */
export const ASK_FOR_SHEET = (name: string) =>
  `Hello,

Thank you for sending this. Could you please send the same list as an Excel or CSV file instead of ${/\.pdf$/i.test(name) ? "a PDF" : `"${name}"`}?

If you don't have it that way, please let me know.

Thank you,`;

export const isEmail = (s: string) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i.test(s.trim());
/** "Jane Doe <jane@co.midland.tx.us>" → "jane@co.midland.tx.us". The last bracketed address: a display name can hold one too. */
export const addressOf = (from: string) => (from.match(/<([^<>]+)>\s*$/)?.[1] ?? from).trim().toLowerCase();
const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1);
/** Anyone can have an address here, so only the very one asked counts. */
const SHARED = /^(gmail|googlemail|yahoo|outlook|hotmail|live|msn|icloud|me|aol|proton|protonmail|att|sbcglobal|suddenlink)\.(com|net|me)$/i;

export type MailChecks = { spf?: unknown; dkim?: unknown; dmarc?: unknown };
const said = (x: unknown): string => (typeof x === "string" ? x : x && typeof x === "object" ? String((x as { result?: unknown; status?: unknown }).result ?? (x as { status?: unknown }).status ?? "") : "").toLowerCase();

/** Whether an email is from the office that was asked: its address or its domain, and not one that failed the mail checks. */
export function fromOffice(from: string, asked: string, office: Pick<Office, "domains"> | undefined, checks?: MailChecks): boolean {
  if (said(checks?.dmarc) === "fail") return false;
  if (/fail/.test(said(checks?.spf)) && /fail/.test(said(checks?.dkim))) return false;
  const sender = addressOf(from);
  if (!isEmail(sender)) return false;
  if (sender === asked.trim().toLowerCase()) return true;
  const at = domainOf(sender);
  const ours = [...(SHARED.test(domainOf(asked.trim())) ? [] : [domainOf(asked.trim().toLowerCase())]), ...(office?.domains ?? [])];
  return ours.some((d) => at === d || at.endsWith(`.${d}`));
}
