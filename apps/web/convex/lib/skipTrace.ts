import { texasOfficers } from "./personAlternatives";
// Enrichment: a property owner in, the person behind the company, their
// phones and emails out. Sources are tried in order (the waterfall) for
// each field until one has it; each adapter is a plain function over fetch
// so it can be tested without the vendor. Nothing here touches the
// database or the wallet.

import type { Id } from "../_generated/dataModel";
import { validEmail } from "./individualProviders";

export type Field = "phone" | "email" | "person" | "research";
export type PhoneType = "mobile" | "landline" | "voip" | "unknown";
/** Whose line it is: the person's own (personal) or the business's (work). */
export type PhoneLine = "personal" | "work";
export type Phone = {
  receiptId?: Id<"outreachReceipts">;
  matchedOfficer?: string;
  number: string;
  type: PhoneType;
  /**
   * Personal or work. A skip trace finds the person's own numbers; a permit
   * carries the office line; a mobile finder gives a personal cell. The line
   * check overrides with the carrier's word when it has one: who the line is
   * registered to, and whether that's a business.
   */
  line?: PhoneLine;
  dnc?: boolean;
  verified?: boolean;
  score?: number;
  source: string;
  name?: string;
  /** The Do Not Call check did not go through. */
  unchecked?: boolean;
  /** What a search company said about this person or number ("opted out"). Shown, never used on its own. */
  marked?: string;
  /** The subscriber is a known TCPA litigator (from the scrub or the line check). */
  litigator?: boolean;
  /** The checker's A to F grade for reaching someone on this line. */
  grade?: string;
};
export type Email = {
  receiptId?: Id<"outreachReceipts">;
  matchedOfficer?: string;
  email: string;
  source: string;
  verified?: boolean;
  /** Whether the address belongs to the named person, by the contact check. */
  nameMatch?: boolean;
  /** The contact check's A to F grade for reaching someone at this address. */
  grade?: string;
  /** A deliverability check that couldn't say either way ("catch-all", "unknown"). */
  checked?: string;
  /** What a search company said about this person or address ("opted out"). Shown, never used on its own. */
  marked?: string;
};
export type Person = {
  name: string;
  title?: string;
  address?: string;
  source: string;
  /** Other free sources that named the same person. */
  confirmedBy?: string[];
  /** Where the person was filed, when not on the owner itself: a sister company of the same family. */
  via?: string;
};

export type TraceInput = {
  /** Asked for by the platform's owner, who sees everything found for this person, with its labels. */
  atCost?: boolean;
  requestedFields?: Field[];
  /** Present only for a finder with independently confirmed employer evidence. */
  workEmail?: { first: string; last: string; domain: string; company: string; profileUrl?: string };
  name: string;
  /** For research: what to find out. */
  question?: string;
  /** Set when the owner is a company: vendors match people, so the person found first (or the name's words) is traced. */
  company?: string;
  person?: Person;
  /** Absent when the owner owns nothing here (a realtor): sources that trace from an address skip. */
  property?: { address: string; city: string; state: string; zip?: string };
  mailing: { address?: string; city?: string; state?: string; zip?: string };
  /** The business's own site, when it's known. */
  website?: string;
  /** A past owner (a recent sellers' list): the property is the one they sold, so they're looked for where their mail goes. */
  seller?: boolean;
  /** Addresses already on the contact or found earlier in this lookup: a mobile finder keys off one. */
  emails?: string[];
};

/** Found, but no mailbox check could be made yet. Shown with this label, never emailed, and checked again by the next Find. */
export const NOT_VERIFIED = "not verified yet";

/** Why an address-bound source can't take this owner, or nothing when it can. */
export const needsProperty = (input: TraceInput): string | undefined => (input.property ? undefined : "No property address on file");

export type Found = { officers?: Person[]; phones?: Phone[]; emails?: Email[]; person?: Person };

export type Vendor = {
  name: string;
  /** What this source can answer; it's only called for those. */
  fields: Field[];
  /** True when the deployment holds its key. */
  connected: boolean;
  /** Not asked on this lookup, with why ("Missed before"): an owner tried again for a newly connected source only. */
  skipNote?: string;
  /** Check a held account for free only if this lookup actually reaches it. */
  creditReady?: () => Promise<boolean>;
  /** Costs nothing per call: still asked for the person after a hit, so two sources naming the same one can be shown. */
  free?: boolean;
  /** How much a free source's word on the person counts: a filed record (3) outranks a permit's applicant (2), which outranks a guess from the roll (1). A higher one that disagrees takes over. */
  authority?: number;
  /** Why this owner can't be asked about here (a reason for the ledger), or nothing when it can. */
  applies?: (input: TraceInput) => string | undefined;
  /** Only ever a second step, working from what another source found (an email); it doesn't make a field "connected" on its own. */
  followUp?: boolean;
  /** A paid source still asked in practice mode (no phone source yet): the owner chose to pay for it there too. */
  practiceOk?: boolean;
  /** Free business discovery answers only the requested field. It never displaces an existing hit. */
  discovery?: boolean;
  trace: (input: TraceInput, field?: Field) => Promise<Found>;
};

type Fetch = typeof fetch;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type PaidTransport = (source: string, phone?: boolean, input?: TraceInput) => Fetch;
export const WORK_ALREADY_CHECKED = "Already checked this person at this business";
class BudgetDenied extends Error {}

// Losing the receipt for a possibly billed reply is terminal for this job.
// Never expose the underlying encryption or database error to a contact cell.
export const IDENTITY_REVIEW = "The returned identity needs review. Check Lookup costs before retrying.";
export class ReceiptUnavailable extends Error {
  readonly review: boolean;
  constructor(reason?: "review") {
    super(reason === "review" ? IDENTITY_REVIEW
      : "Private lookup storage unavailable. Check the provider's billing before trying again.");
    this.review = reason === "review";
  }
}

/** Install *inside* guarded so every attempt (including a retry or poll)
 * must reserve its own allowance. A denial never reaches the network. */
export function budgetedFetch(source: string, spend: (source: string) => Promise<void>, send: Fetch = fetch): Fetch {
  let denied: BudgetDenied | undefined;
  return async (url, init) => {
    if (denied) throw denied;
    try {
      await spend(source);
    } catch (error) {
      denied = new BudgetDenied(error instanceof Error ? error.message : "Provider budget unavailable");
      throw denied;
    }
    // Following a redirect would issue a second, unmetered request.
    return send(url, { ...init, redirect: "error" });
  };
}

/** Keep the billing ID and the adapter's ledger name identical, including
 * when a deployment overrides the endpoint or two adapters share a host. */
function paidProvider<T extends { name: string }>(build: (send: Fetch) => T, fallback: Fetch, paid?: PaidTransport, phone = false): T {
  const provider = build(fallback);
  return paid ? build(paid(provider.name, phone)) : provider;
}

// A bundled trace can be purchased for an unresolved email even when
// screening isn't available. Only a phone-driven purchase requires DNC
// headroom. Use the field that first caused the request, not the cache hit.
function paidVendor(build: (send: Fetch) => Vendor, fallback: Fetch, paid?: PaidTransport): Vendor {
  const provider = build(fallback);
  if (!paid) return provider;
  return {
    ...provider,
    trace: (input, field) => build(paid(provider.name, field === "phone", input)).trace(input, field),
  };
}

/** How long one call to a source may take before it counts as an error and the next source gets its turn. */
export const CALL_TIMEOUT_MS = 20_000;
/** A source that reads a registry live (OpenSOSData) takes minutes; it says to allow five. */
export const SLOW_CALL_TIMEOUT_MS = 300_000;
/** The longest a source's "retry after" is honored. */
const RETRY_WAIT_AT_MOST_MS = 5_000;
/** Answers worth one more try: rate limits and the server's own trouble. */
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

/** A call that ran out of time, headers or body. */
export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`No answer after ${Math.round(ms / 1000)} seconds`);
    this.name = "TimeoutError";
  }
}

/**
 * A fetch with one clock over the whole answer: the headers and the body
 * both have to arrive within `timeoutMs`, or the call fails with a
 * TimeoutError. The body is read here, so a vendor that sends headers and
 * then stalls can't hold the caller's `.json()` open.
 */
export function timedFetch(fetchFn: Fetch = fetch, timeoutMs = CALL_TIMEOUT_MS): Fetch {
  return async (url, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(url, { ...init, signal: controller.signal });
      const text = await response.text();
      return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (e) {
      if (e instanceof ReceiptUnavailable) throw e;
      if (controller.signal.aborted) throw new TimeoutError(timeoutMs);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * A fetch that gives up on a call after CALL_TIMEOUT_MS and tries once more
 * after a rate limit, waiting as long as the source asks (capped). A read
 * (GET) is also tried again after a server error or a dropped connection;
 * a POST is not, because a paid trace the vendor already ran and billed
 * would be run and billed twice. A hung vendor becomes an ordinary error
 * instead of holding the whole lookup.
 */
export function guarded(fetchFn: Fetch = fetch, timeoutMs = CALL_TIMEOUT_MS, wait: (ms: number) => Promise<void> = pause): Fetch {
  const once = timedFetch(fetchFn, timeoutMs);
  const retryAfter = async (response: Response): Promise<number> => {
    const header = Number(response.headers.get("retry-after"));
    let seconds = Number.isFinite(header) && header > 0 ? header : undefined;
    if (seconds === undefined && response.status === 429) {
      try {
        const body = (await response.clone().json()) as { retry_after_seconds?: unknown };
        seconds = num(body.retry_after_seconds);
      } catch {
        // No JSON body: the default wait.
      }
    }
    return Math.min(RETRY_WAIT_AT_MOST_MS, (seconds ?? 1) * 1000);
  };
  return async (url, init) => {
    // Only a read is safe to repeat after the vendor may have done the work.
    const read = !init?.method || /^(GET|HEAD)$/i.test(init.method);
    try {
      const response = await once(url, init);
      if (response.status === 429 || (read && RETRY_STATUS.has(response.status))) {
        await wait(await retryAfter(response));
      } else return response;
    } catch (e) {
      // A timeout isn't retried: a vendor that hung once would hold the lookup twice as long.
      if (e instanceof TimeoutError || e instanceof BudgetDenied || e instanceof ReceiptUnavailable || !read) throw e;
      await wait(1000);
    }
    return once(url, init);
  };
}

/** The hosts whose calls are spaced out across every lookup running at once, and the gap between two calls. */
export const PACED_HOSTS: Record<string, { source: string; gapMs: (env: Record<string, string | undefined>) => number }> = {
  // The Comptroller turns away a crowd ("Too Many Requests") and publishes no rate. One a second was still turned away
  // now and then: one search every second and a half, everywhere.
  "api.comptroller.texas.gov": { source: "tx-comptroller", gapMs: (env) => (env.TX_COMPTROLLER_GAP_MS ? Math.max(0, Number(env.TX_COMPTROLLER_GAP_MS) || 0) : 1500) },
  // The state's open data site cuts off a quick run of searches from one place: one a second.
  // OpenSOSData allows 10 a minute on its plan: one every 6 seconds, everywhere.
  "api.opensosdata.com": { source: "opensosdata", gapMs: () => 6000 },
  "data.texas.gov": { source: "tx-open-data", gapMs: (env) => (env.TX_COMPTROLLER_GAP_MS ? Math.max(0, Number(env.TX_COMPTROLLER_GAP_MS) || 0) : 1000) },
  // EnformionGO turned away a third of a 216-owner run at full speed ("HTTP 429") and publishes no rate: one search a
  // second, everywhere.
  "devapi.enformion.com": { source: "enformion", gapMs: (env) => enformionGap(env) },
  "api.enformion.com": { source: "enformion", gapMs: (env) => enformionGap(env) },
};

function enformionGap(env: Record<string, string | undefined>) {
  return env.ENFORMION_GAP_MS ? Math.max(0, Number(env.ENFORMION_GAP_MS) || 0) : 1000;
}

/**
 * A fetch whose calls to a paced host each wait for their own moment: `reserve` hands out the next free one (a Convex
 * mutation, so every lookup running at once shares one line) and says how long to wait for it. Other hosts go straight
 * through.
 */
export function paced(
  fetchFn: Fetch,
  reserve: (source: string, gapMs: number) => Promise<number>,
  env: Record<string, string | undefined> = {},
  wait: (ms: number) => Promise<void> = pause,
): Fetch {
  return async (url, init) => {
    let host = "";
    try {
      host = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url).host;
    } catch {
      // Not a URL we can read: sent as is.
    }
    const pace = PACED_HOSTS[host];
    if (pace) {
      const ms = await reserve(pace.source, pace.gapMs(env));
      if (ms > 0) await wait(ms);
    }
    return fetchFn(url, init);
  };
}

/** How long a lookup turned away with "slow down" waits before it's asked again, each time; past the last, it fails. */
export const BUSY_RETRY_MS = [2, 10, 30].map((m) => m * 60 * 1000);

/** A source said "slow down" (or its monthly allowance ran out), or didn't answer in time: worth asking again later rather than calling it a miss. */
export const isBusy = (errors: string[]) => errors.some((e) => /HTTP 429\b|No answer after/.test(e));

/**
 * The sources' fetch: a call to a paced host first waits its turn in the shared line, and only then is timed and retried
 * (`guarded`). The wait in line never counts against the call's time: counted, a lookup's second search sat behind
 * every other lookup's first and ran out of time before it was sent.
 */
export function sourceFetch(
  reserve: (source: string, gapMs: number) => Promise<number>,
  env: Record<string, string | undefined> = {},
  fetchFn: Fetch = fetch,
  opts: { timeoutMs?: number; wait?: (ms: number) => Promise<void> } = {},
): Fetch {
  return paced(guarded(fetchFn, opts.timeoutMs ?? CALL_TIMEOUT_MS), reserve, env, opts.wait);
}

/** "SMITH JOHN & MARY" → first "John", last "Smith"; the roll writes last name first. A person found by name is "First Last". */
export function splitName(name: string, order: "roll" | "person" = "roll"): { first?: string; last?: string } {
  const clean = name
    .replace(/\b(ET ?AL|ETUX|ET ?VIR|TRUSTEES?|JR|SR|II|III)\b\.?/gi, " ")
    .replace(/[&,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = clean.split(" ").filter(Boolean);
  if (words.length === 0) return {};
  if (words.length === 1) return { last: words[0] };
  return order === "person" ? { first: words[0], last: words[words.length - 1] } : { last: words[0], first: words[1] };
}

const digits = (s: string) => s.replace(/\D/g, "");
/** "(432) 555-0100" and "+1 432 555 0100" are one number. */
export function normalizePhone(raw: string): string | undefined {
  const d = digits(raw);
  const n = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  return n.length === 10 ? n : undefined;
}

const TYPE_RANK: Record<PhoneType, number> = { mobile: 0, landline: 1, voip: 2, unknown: 3 };
/** "Mobile", "cell", "wireless" → mobile; "Land Line" → landline; the rest unknown. */
export function phoneType(raw: unknown): PhoneType {
  const t = typeof raw === "string" ? raw.toLowerCase() : "";
  if (/mobile|cell|wireless/.test(t)) return "mobile";
  if (/land/.test(t)) return "landline";
  if (/voip/.test(t)) return "voip";
  return "unknown";
}

/** One of each number, best first: the vendor's score, then mobile before landline before VoIP. */
export function rankPhones(phones: Phone[]): Phone[] {
  const seen = new Map<string, Phone>();
  for (const p of phones) {
    const n = normalizePhone(p.number);
    if (!n) continue;
    const prior = seen.get(n);
    if (!prior) seen.set(n, { ...p, number: n });
    else {
      // A differently formatted duplicate must never erase a positive block.
      if (p.dnc) prior.dnc = true;
      if (p.litigator) prior.litigator = true;
      if (p.marked) prior.marked ??= p.marked;
    }
  }
  return [...seen.values()].sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || TYPE_RANK[a.type] - TYPE_RANK[b.type]);
}

/** One of each email, lower-cased. */
export function dedupeEmails(emails: Email[]): Email[] {
  const seen = new Map<string, Email>();
  for (const e of emails) {
    const k = e.email.trim().toLowerCase();
    const prior = seen.get(k);
    if (prior && e.marked) prior.marked ??= e.marked;
    if (k.includes("@") && !prior) seen.set(k, { ...e, email: k });
  }
  return [...seen.values()];
}

const asArray = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? x.trim() : undefined);
const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const titleCase = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

/**
 * BatchData's property skip trace (v1): one request per property, the
 * person's name alongside it. Phones come back under persons[].phoneNumbers
 * (v3 says phones), each with a type, a DNC flag, whether the carrier says
 * it's live, and a score.
 */
export function batchData(key: string | undefined, fetchFn: Fetch = fetch, base = "https://api.batchdata.com/api/v1"): Vendor {
  return {
    name: "batchdata",
    fields: ["phone", "email"],
    connected: Boolean(key),
    applies: needsProperty,
    trace: async (input) => {
      const who = input.person ? splitName(input.person.name, "person") : splitName(input.company ?? input.name);
      const response = await fetchFn(`${base}/property/skip-trace`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          requests: [
            {
              propertyAddress: { street: input.property!.address, city: input.property!.city, state: input.property!.state, zip: input.property!.zip },
              ...(input.mailing.address && input.mailing.city && input.mailing.state
                ? { mailingAddress: { street: input.mailing.address, city: input.mailing.city, state: input.mailing.state, zip: input.mailing.zip } }
                : {}),
              ...(who.first || who.last ? { name: { first: who.first, last: who.last } } : {}),
            },
          ],
          options: { skipTrace: true },
        }),
      });
      if (!response.ok) throw new Error(`BatchData: HTTP ${response.status}`);
      const body = (await response.json()) as { results?: { persons?: unknown[] } };
      const persons = asArray(body.results?.persons) as Array<Record<string, unknown>>;
      const phones: Phone[] = [];
      const emails: Email[] = [];
      for (const person of persons) {
        for (const p of asArray(person.phoneNumbers ?? person.phones) as Array<Record<string, unknown>>) {
          const number = str(p.number) ?? str(p.phone);
          if (!number) continue;
          phones.push({
            number,
            type: phoneType(p.type),
            line: "personal",
            dnc: p.dnc === true || p.tcpa === true ? true : undefined,
            verified: p.reachable === true ? true : undefined,
            score: num(p.score),
            source: "batchdata",
          });
        }
        for (const e of asArray(person.emails) as Array<Record<string, unknown> | string>) {
          const email = typeof e === "string" ? str(e) : str(e.email) ?? str(e.address);
          if (email) emails.push({ email, source: "batchdata", verified: typeof e === "object" && e.verified === true ? true : undefined });
        }
      }
      return { phones, emails };
    },
  };
}

/** Parse an officer's filed street and locality. Never guess where an undelimited street ends. */
export function streetAddress(line: string | undefined): { address: string; city: string; state: string; zip?: string } | undefined {
  if (!line || line.length > 300 || /\b(?:p\.?\s*o\.?\s*box|box|pmb|c\/o|care of)\b/i.test(line)) return;
  const [street, ...parts] = line.split(/[,\r\n]/).map((p) => p.trim().replace(/\s+/g, " ")).filter(Boolean);
  if (!street || !/^\d/.test(street) || !/\p{L}/u.test(street)) return;
  // A separate suite belongs with the street. Don't turn other extra fields into city names.
  const unit = /^(?:(?:apt|apartment|ste|suite|unit|bldg|building|floor|fl)\.? #?|#) ?[a-z\d-]+$/i;
  const address = parts.length > 1 && unit.test(parts[0]) ? street + " " + parts.shift() : street;
  const locality = parts.join(", ");
  const postal = locality.match(/,? (\d{5})(?:-\d{4})?$/);
  const zip = postal?.[1];
  const cityState = postal ? locality.slice(0, postal.index) : locality;
  const code = cityState.match(/,? ([a-z]{2})$/i);
  // Accept a spelled-out state only as its own comma-separated field.
  const full = !code && cityState.includes(", ")
    ? Object.entries(STATE_NAMES).find(([, name]) => cityState.toLowerCase().endsWith(", " + name))
    : undefined;
  const state = code?.[1].toUpperCase() ?? full?.[0] ?? (zip && /^(7[5-9]|885)/.test(zip) ? "TX" : undefined);
  if (!state || !STATE_NAMES[state]) return;
  const city = code ? cityState.slice(0, code.index) : full ? cityState.slice(0, -(full[1].length + 2)) : cityState;
  if (!/^\p{L}[\p{L} .’'-]{1,54}$/u.test(city) || (!code && STATE_NAMES[city.toUpperCase()])) return;
  return { address, city, state, ...(zip ? { zip } : {}) };
}

/** A mailing address that is a street one (not a PO box), in parts. */
export function mailingStreet(m: TraceInput["mailing"]): { address: string; city: string; state: string; zip?: string } | undefined {
  if (!m.address || !m.city || !m.state || !/^\d/.test(m.address.trim()) || /\b(P\.?\s?O\.?\s?BOX|BOX)\b/i.test(m.address)) return undefined;
  return { address: m.address.trim(), city: m.city, state: m.state, ...(m.zip ? { zip: m.zip.slice(0, 5) } : {}) };
}

/**
 * Tracerfy's instant lookup: one address, the person to find when we know
 * one (the Comptroller's officer, or the roll's personal name), else the
 * owner. Up to 8 phones ranked 1 first, each with a type and DNC/TCPA
 * flags; 5 credits (about 10¢) a lookup. TRACERFY_API_BASE can point at the
 * sandbox (mock.tracerfy.com) for a free dry run.
 */
export function tracerfy(key: string | undefined, fetchFn: Fetch = fetch, base = "https://tracerfy.com/v1/api"): Vendor {
  // A company's decision maker is looked for where they live or work, as the state's filings give it, rather than at a
  // building the company owns: nobody lives at a strip center. The property when the filings give no street address.
  // A past owner who's a person is looked for at their own mailing address when it's a street one: where they live, not
  // the building they sold.
  const where = (input: TraceInput) =>
    (input.person ? streetAddress(input.person.address) : undefined) ?? (input.seller && !input.company && !input.person ? mailingStreet(input.mailing) : undefined) ?? input.property;
  return {
    name: "tracerfy",
    fields: ["phone", "email"],
    connected: Boolean(key),
    applies: (input) => (where(input) ? undefined : "No property address on file"),
    trace: async (input) => {
      const who = input.person ? splitName(input.person.name, "person") : input.company ? {} : splitName(input.name);
      const byName = Boolean(who.first && who.last);
      const at = where(input)!;
      const response = await fetchFn(`${base.replace(/\/$/, "")}/trace/lookup/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          address: at.address,
          city: at.city,
          state: at.state,
          ...(at.zip ? { zip: at.zip } : {}),
          find_owner: !byName,
          ...(byName ? { first_name: who.first, last_name: who.last } : {}),
        }),
      });
      if (!response.ok) {
        let detail = "";
        try {
          const body = (await response.json()) as { error?: unknown; detail?: unknown; retry_after_seconds?: unknown };
          detail = str(body.error) ?? str(body.detail) ?? (num(body.retry_after_seconds) !== undefined ? `retry after ${num(body.retry_after_seconds)}s` : "");
        } catch {
          // No JSON body: the status is the message.
        }
        throw new Error(`Tracerfy: HTTP ${response.status}${detail ? ` (${detail})` : ""}`);
      }
      const body = (await response.json()) as { hit?: boolean; persons?: unknown[] };
      if (body.hit === false) return { phones: [], emails: [] };
      let persons = asArray(body.persons) as Array<Record<string, unknown>>;
      // Several people at the address: the one with the name we asked for, when any has it.
      if (who.last) {
        const same = persons.filter((p) => (str(p.last_name) ?? "").toUpperCase() === who.last!.toUpperCase());
        if (same.length) persons = same;
      }
      const phones: Phone[] = [];
      const emails: Email[] = [];
      for (const person of persons) {
        for (const p of asArray(person.phones) as Array<Record<string, unknown>>) {
          const number = str(p.number);
          if (!number) continue;
          const rank = num(p.rank);
          phones.push({
            number,
            type: phoneType(p.type),
            line: "personal",
            dnc: p.dnc === true || p.tcpa === true ? true : undefined,
            ...(person.litigator === true || p.litigator === true ? { litigator: true } : {}),
            score: rank !== undefined ? Math.max(0, 100 - rank) : undefined,
            source: "tracerfy",
          });
        }
        for (const e of asArray(person.emails) as Array<Record<string, unknown> | string>) {
          const email = typeof e === "string" ? str(e) : str(e.email);
          if (email) emails.push({ email, source: "tracerfy" });
        }
      }
      return { phones, emails };
    },
  };
}

/**
 * The Comptroller's filings cut an officer's title at ten letters ("MANAGING M"). The titles filed, in full: a cut one
 * is read as the first of these it starts. Anything else is kept as filed.
 */
const FULL_TITLES = [
  "Managing Member", "Managing Partner", "Managing Director", "Manager", "Member", "Sole Member",
  "President", "Vice President", "Executive Vice President", "Senior Vice President", "Secretary", "Treasurer",
  "Secretary/Treasurer", "Director", "Chairman", "Chief Executive Officer", "Chief Financial Officer",
  "Chief Operating Officer", "Chief Manager", "General Partner", "Limited Partner", "Partner", "Owner", "Principal",
  "Trustee", "Officer", "Authorized Person", "Authorized Representative", "Organizer", "Registered Agent", "Governing Person",
];
/** Titles filed as letters. */
const SHORT_TITLES: Record<string, string> = {
  VP: "Vice President", EVP: "Executive Vice President", SVP: "Senior Vice President", CEO: "Chief Executive Officer",
  CFO: "Chief Financial Officer", COO: "Chief Operating Officer", MGR: "Manager", MGMR: "Managing Member", MM: "Managing Member",
  PRES: "President", SEC: "Secretary", TREAS: "Treasurer", DIR: "Director", GP: "General Partner", MBR: "Member", MEM: "Member", P: "President",
};
/** "MANAGING M" → "Managing Member"; "VICE PRESI" → "Vice President"; a full title or one not on the list, in title case. */
export function fullTitle(title: string): string {
  const filed = title.replace(/\s+/g, " ").trim();
  const upper = filed.toUpperCase();
  const exact = FULL_TITLES.find((t) => t.toUpperCase() === upper) ?? SHORT_TITLES[upper.replace(/\./g, "")];
  if (exact) return exact;
  // Only a cut one: the Comptroller's limit is ten letters, so a shorter title is as filed.
  const cut = filed.length >= 9 ? FULL_TITLES.find((t) => t.toUpperCase().startsWith(upper)) : undefined;
  return cut ?? titleCase(filed);
}

/** How many sister companies are read for their people when the owner's own filing lists nobody. */
const SISTERS_ASKED = 3;
/** Words that say what kind of entity a name is, not which one: left out of a search by words. */
const ENTITY_WORDS = new Set(["LLC", "LP", "LTD", "INC", "CO", "CORP", "CORPORATION", "COMPANY", "THE", "LLP", "PLLC", "PC", "PA", "L", "C", "P"]);
/** What the Comptroller files in an officer's place when it names nobody. */
const NOT_A_NAME = /DETAILS? AVAIL|UPON REQUEST|NOT APPLICABLE|^N\/?A$|^NONE$|^UNKNOWN$/i;
/** How many filings of the same name are opened, at most, before giving up on finding its officers. */
const FILINGS_ASKED = 3;

/**
 * A company's name reduced to compare it with another's: letters and numbers only, periods dropped so "L.P." is "LP",
 * the usual long and short forms made one ("LIMITED" is "LTD", "CORPORATION" "CORP"), and "THE" left out.
 */
const SAME_WORD: Record<string, string> = { LIMITED: "LTD", COMPANY: "CO", CORPORATION: "CORP", INCORPORATED: "INC" };
export const plainName = (s?: string) =>
  (s ?? "")
    .toUpperCase()
    .replace(/\./g, "")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w && w !== "THE")
    .map((w) => SAME_WORD[w] ?? w)
    .join(" ");

/**
 * The roll's name with what isn't the company's name taken off: a "DBA …" tail ("MOMENTUM AUTO GROUP LLC DBA MIDLAND
 * MITSUBISHI"), a "MANAGING MEMBER OF" head, an "ETAL" tail, and a nonprofit's "A TEXAS NON PROFIT CORPORATION".
 */
export function cleanCompany(name: string): string {
  return name
    .toUpperCase()
    .replace(/[’']/g, "")
    .replace(/\s+D\/?B\/?A\b.*$/, "")
    .replace(/^MANAGING MEMBER OF\s+/, "")
    .replace(/[\s,]+ET\s?AL\b.*$/, "")
    .replace(/,?\s+AN? [A-Z]+ (NON[- ]?PROFIT )?CORPORATION$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words that only say what kind of company it is: taken off the end of a name before names are compared. */
const KIND_WORDS = new Set(["LLC", "LC", "LP", "LTD", "LIMITED", "LIABILITY", "PARTNERSHIP", "INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY", "LLP", "PLLC", "PC", "PA", "L", "C", "P"]);
/** How the roll shortens a word, and how a filing spells it. */
const LONG_WORD: Record<string, string> = {
  RD: "ROAD", APTS: "APARTMENTS", APT: "APARTMENTS", MGMT: "MANAGEMENT", MGT: "MANAGEMENT", INVS: "INVESTMENTS", INV: "INVESTMENTS", PROPS: "PROPERTIES",
  AVE: "AVENUE", HWY: "HIGHWAY", BLVD: "BOULEVARD", MTN: "MOUNTAIN", NATL: "NATIONAL", SVCS: "SERVICES", SVC: "SERVICE", INTL: "INTERNATIONAL",
  ASSOC: "ASSOCIATES", BROS: "BROTHERS", CTR: "CENTER", DEV: "DEVELOPMENT", ENTS: "ENTERPRISES",
};
const ROMAN: Record<string, string> = { I: "1", II: "2", III: "3", IV: "4", V: "5", VI: "6", VII: "7", VIII: "8", IX: "9", X: "10" };

/** A company name's own words, in order: cleaned, "&" as AND, the kind of company off the end, short forms spelled out. */
export function nameWords(name: string): string[] {
  const words = cleanCompany(name).replace(/&/g, " AND ").replace(/\./g, "").split(/[^A-Z0-9]+/).filter(Boolean);
  if (words[0] === "THE") words.shift();
  while (words.length > 1 && KIND_WORDS.has(words[words.length - 1])) words.pop();
  if (words[words.length - 1] === "THE") words.pop();
  return words.map((w) => LONG_WORD[w] ?? ROMAN[w] ?? w);
}

/** Two words close enough to be the same one on a roll: one cut short ("DIST" for "DISTRIBUTORS"), or one letter off ("CATTE"). */
function closeWords(a: string, b: string): boolean {
  if (a === b) return true;
  if (/\d/.test(a) || /\d/.test(b)) return false;
  if (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  // One letter added, dropped or changed.
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

/**
 * How sure two names are the same company: 3 the same words, 2 the same words in another order (the roll puts a
 * person's last name first: "CARRILLO LEO REALTY" for "LEO CARRILLO REALTY"), 1 the same words with one cut short or
 * a letter off; 0 not the same. A word more or less, or a different one ("SOLAR US TARGET A" and "… B"), is never the
 * same company, and single letters ("D J K", "K D J") only ever count in their own order.
 */
export function sameCompany(roll: string, filed: string): 0 | 1 | 2 | 3 {
  const a = nameWords(roll);
  const b = nameWords(filed);
  if (a.length === 0 || a.length !== b.length) return 0;
  if (a.every((w, i) => w === b[i])) return 3;
  if (a.every((w) => w.length > 1) && [...a].sort().join(" ") === [...b].sort().join(" ")) return 2;
  if (a.every((w, i) => closeWords(w, b[i]))) return 1;
  return 0;
}

/** An officer filed by a company's name rather than a person's: "TEXAS PACIFIC LAND CORPORATION", "M. P. SHIPTON XIV, L.L.C.", "GLATNER PROPERTIES". */
export const isCompanyName = (name: string) =>
  /\b(L\.?\s?L\.?\s?C|L\.?\s?L\.?\s?P|INC|LTD|L\.?P|CORP(ORATION)?|COMPANY|CO|TRUST|PROP(ERTY|ERTIES)?|HOLD(ING|INGS)?|PARTNERS(HIP)?|INVEST(MENT|MENTS)?|ENTERPRISES|MANAGEMENT|GROUP|FUND|CAPITAL|VENTURES|REALTY|REAL ESTATE|ASSOCIATES)\b\.?/i.test(name);

/** Who runs a company first (RUNS_IT), for picking one officer of several. */
const rankOf = (title?: string) => {
  const i = RUNS_IT.findIndex((re) => title && re.test(title));
  return i === -1 ? RUNS_IT.length : i;
};

/** The officer titles that run a company, most useful first. */
const RUNS_IT = [/MANAG/i, /GOVERN/i, /PRESIDENT/i, /\bCEO\b/i, /OWNER/i, /MEMBER/i, /PARTNER/i, /DIRECTOR/i, /PRINCIPAL/i, /SECRETARY|TREASURER/i];

/**
 * The Texas Comptroller's public franchise-tax data: an entity by name,
 * then its officers and managers from the latest Public Information
 * Report. Free with a registered key, so it runs first and gives the paid
 * trace a person to find.
 */
/** The state's open list of every active franchise taxpayer (data.texas.gov, "Active Franchise Taxpayers"): free, no key. */
export const TX_TAXPAYER_LIST = "https://data.texas.gov/resource/9cir-efmm.json";

export function comptrollerTexas(
  key: string | undefined,
  fetchFn: Fetch = fetch,
  base = "https://api.comptroller.texas.gov/public-data/v1/public",
  taxpayerList: string | undefined = TX_TAXPAYER_LIST,
): Vendor {
  const headers = { Accept: "application/json", "x-api-key": key ?? "" };
  return {
    name: "tx-comptroller",
    fields: ["person"],
    connected: Boolean(key),
    free: true,
    authority: 3,
    trace: async (input) => {
      if (!input.company) return {};
      const name = cleanCompany(input.company).replace(/[<>]/g, "").replace(/\s*&\s*$/, "").trim().slice(0, 50);
      if (name.length < 2) return {};
      type Entity = { name?: string; taxpayerId?: string; mailingAddressZip?: string };
      // "too many": the start of a name so common ("TEXAS", "PERMIAN") that the Comptroller won't list its matches (413),
      // or a search it can't take (400). Neither is a failure of the lookup: that search just finds nothing.
      const search = async (term: string): Promise<Entity[] | "too many"> => {
        const list = await fetchFn(`${base}/franchise-tax-list?name=${encodeURIComponent(term)}`, { headers });
        if (list.status === 413 || list.status === 400) return "too many";
        if (!list.ok) throw new Error(`Texas Comptroller: HTTP ${list.status}`);
        const found = (await list.json()) as { data?: Entity[] };
        return asArray(found.data) as Entity[];
      };
      const listed = (found: Entity[] | "too many") => (found === "too many" ? [] : found);
      // The state's whole list of taxpayers, searched by the name's words in any order and with any punctuation: the
      // Comptroller's own search only finds a name by its exact start ("PARK AT 1788" misses "THE PARK AT 1788 SOUTH,
      // LLC"). undefined when the list can't be read: the Comptroller's search is used alone, as before.
      const fromList = async (term: string): Promise<Entity[] | undefined> => {
        if (!taxpayerList) return undefined;
        const words = term.replace(/[^A-Z0-9&'-]+/g, " ").split(" ").filter((w) => w && !ENTITY_WORDS.has(w) && w !== "&");
        if (words.length === 0) return undefined;
        try {
          const params = new URLSearchParams({ $q: words.join(" "), $limit: "50", $select: "taxpayer_number,taxpayer_name,taxpayer_zip" });
          const res = await fetchFn(`${taxpayerList}?${params}`, { headers: { Accept: "application/json" } });
          if (!res.ok) return undefined;
          const rows = asArray(await res.json()) as Array<Record<string, unknown>>;
          return rows.map((r) => ({ name: str(r.taxpayer_name), taxpayerId: str(r.taxpayer_number), mailingAddressZip: str(r.taxpayer_zip) }));
        } catch {
          return undefined;
        }
      };
      // The name as filed may be punctuated differently from the roll's ("KOSF II - MIDLAND, LLC" for "KOSF II MIDLAND
      // LLC"): names are compared by their letters and numbers alone, and only the same name is ever taken.
      const plain = plainName;
      const wanted = plain(name);
      // The roll puts "THE" last ("GRAHAM BUILDING LLC THE"); the name is filed, and searched, with it first.
      const asFiled = /\sTHE$/.test(name) ? `THE ${name.replace(/\s+THE$/, "")}` : name;
      // A roll name cut short at the county's width ("GREENWOOD COUNTRY MESQUITE PROPERTIES, L") is the start of the
      // filed name; it's taken only from the list, where the other words have to match too.
      const cut = name.length >= 38;
      const fromTheList = await fromList(asFiled);
      let same = (fromTheList ?? []).filter((e) => plain(e.name) === wanted || (cut && plain(e.name).startsWith(wanted)));
      if (same.length === 0) same = listed(await search(asFiled)).filter((e) => plain(e.name) === wanted);
      // Not found as written: asked again by its first words (the search matches a name's start), longest first. The
      // words keep their own marks ("HINCKLEY & SCHMITT", "N & T PAREDES"), as names are filed, but a mark isn't a word
      // of its own when counting them; only a trailing comma or period goes. Once a start is too common to list, a
      // shorter one would be too: the asking stops there.
      const words = asFiled.split(/\s+/).map((w) => w.replace(/[,.]+$/, "")).filter(Boolean);
      const real = words.flatMap((w, i) => (/[A-Z0-9]/.test(w) ? [i] : []));
      let asked = asFiled;
      const shorter = async (enough: (matches: Entity[]) => boolean): Promise<Entity[]> => {
        for (let n = Math.min(real.length - 1, 3); n >= 1; n--) {
          const term = words.slice(0, real[n - 1] + 1).join(" ");
          if (term.length < 3) break;
          if (term === asked) continue;
          asked = term;
          const found = await search(term);
          if (found === "too many") break;
          const matches = found.filter((e) => plain(e.name) === wanted);
          if (enough(matches)) return matches;
        }
        return [];
      };
      if (same.length === 0) same = await shorter((m) => m.length > 0);
      const zip = input.mailing.zip?.slice(0, 5);
      const atZip = (e: Entity) => Boolean(zip) && e.mailingAddressZip?.slice(0, 5) === zip;
      // Not filed as the roll spells it: filed with the words in another order, a word spelled out ("ROAD" for "RD"), or a
      // letter off. The list is asked by the name's own words, then by all but one of them in turn (a misspelled word
      // finds nothing). Only the surest matches are taken, and only when they name one company, or one at the owner's zip.
      if (same.length === 0 && taxpayerList) {
        const words = nameWords(name).filter((w) => w !== "AND");
        const terms = [words, ...(words.length >= 3 ? words.map((_, i) => words.filter((__, j) => j !== i)) : [])].slice(0, 5);
        let best: Array<{ e: Entity; score: number }> = [];
        for (const term of terms) {
          const rows = await fromList(term.join(" "));
          // The list can't be read: asking it more ways won't help.
          if (rows === undefined) break;
          const scored = rows.map((e) => ({ e, score: sameCompany(name, e.name ?? "") })).filter((x) => x.score > 0);
          if (scored.length) {
            const top = Math.max(...scored.map((x) => x.score));
            best = scored.filter((x) => x.score === top);
            break;
          }
        }
        const names = new Set(best.map((x) => plain(x.e.name)));
        const here = best.filter((x) => atZip(x.e));
        same = names.size === 1 ? best.map((x) => x.e) : here.length ? here.map((x) => x.e) : [];
      }
      // null: a filing whose details the Comptroller won't open (400, 404); the next filing of the same name is tried.
      const officersOf = async (taxpayerId: string) => {
        const details = await fetchFn(`${base}/franchise-tax/${encodeURIComponent(taxpayerId)}`, { headers });
        if (details.status === 400 || details.status === 404) return null;
        if (!details.ok) throw new Error(`Texas Comptroller: HTTP ${details.status}`);
        const body = (await details.json()) as { data?: { officerInfo?: unknown[] } };
        return (asArray(body.data?.officerInfo) as Array<Record<string, unknown>>)
          .map((o) => ({ name: str(o.AGNT_NM), title: str(o.AGNT_TITL_TX), street: str(o.AD_STR_POB_TX), city: str(o.CITY_NM), state: str(o.ST_CD), zip: str(o.AD_ZP) }))
          .filter((o): o is typeof o & { name: string } => Boolean(o.name) && !NOT_A_NAME.test(o.name!));
      };
      const split = (all: Awaited<ReturnType<typeof officersOf>>) => ({ people: (all ?? []).filter((o) => !isCompanyName(o.name)), companies: (all ?? []).filter((o) => isCompanyName(o.name)) });
      const peopleOf = async (taxpayerId: string) => split(await officersOf(taxpayerId));
      // The same name can be filed more than once ("FASKEN OIL AND RANCH LTD" and "FASKEN OIL AND RANCH, LTD."): the one
      // at the owner's zip first, then the rest; the first that opens and names someone.
      const tried = new Set<string>();
      const openFirst = async (list: Entity[]) => {
        const ordered = [...list.filter(atZip), ...list.filter((e) => !atZip(e))].filter((e): e is Entity & { taxpayerId: string } => Boolean(e.taxpayerId) && !tried.has(e.taxpayerId!));
        let opened: { entity: Entity & { taxpayerId: string }; all: NonNullable<Awaited<ReturnType<typeof officersOf>>> } | undefined;
        for (const candidate of ordered.slice(0, FILINGS_ASKED)) {
          tried.add(candidate.taxpayerId);
          const all = await officersOf(candidate.taxpayerId);
          if (!all) continue;
          opened ??= { entity: candidate, all };
          if (all.length > 0) return { entity: candidate, all };
        }
        return opened;
      };
      let opened = await openFirst(same);
      // Found as written, but no filing of it would open ("NNN REIT LP"): the name's other filings ("NNN REIT, LP") are
      // asked for by its first words.
      if (!opened && same.length > 0 && asked === asFiled) opened = await openFirst(await shorter((m) => m.some((e) => e.taxpayerId && !tried.has(e.taxpayerId))));
      if (!opened) return {};
      const entity = opened.entity;
      const first = split(opened.all);
      let officers = first.people;
      let via: string | undefined;
      // Run by another company (its member or general partner is "TEXAS PACIFIC LAND CORPORATION", "M. P. SHIPTON XIV,
      // L.L.C."): the people that company files are the ones to talk to, and the lookup says whose they are.
      if (officers.length === 0 && first.companies.length > 0) {
        const parent = [...first.companies].sort((a, b) => rankOf(a.title) - rankOf(b.title))[0];
        // An officer's name is cut at the Comptroller's width ("GF ELITE REAL ESTATE HOLD" for "G F ELITE REAL ESTATE
        // HOLDINGS, LTD."): then the cut word isn't searched for, and the filed name only has to start with the letters.
        const squash = (n?: string) => plain(n).replace(/ /g, "");
        const lastWord = plain(parent.name.split(/\s+/).pop()).replace(/ /g, "");
        const parentCut = parent.name.length >= 24 && !ENTITY_WORDS.has(lastWord);
        const parentTerm = (parentCut ? parent.name.replace(/\s+\S+$/, "") : parent.name).toUpperCase().replace(/[<>]/g, "").slice(0, 50);
        const isParent = (e: Entity) => Boolean(e.taxpayerId) && (squash(e.name) === squash(parent.name) || (parentCut && squash(e.name).startsWith(squash(parent.name))));
        const found = ((await fromList(parentTerm)) ?? []).find(isParent) ?? listed(await search(parentTerm)).find(isParent);
        if (found?.taxpayerId) {
          officers = (await peopleOf(found.taxpayerId)).people;
          if (officers.length > 0) via = found.name ?? parent.name;
        }
      }
      // A fund's property companies are filed as one family ("KOSF II - MIDLAND, LLC", "KOSF II - SAN ANGELO, LLC"), and
      // the one that owns here may list nobody: the people a sister company lists run it too, and say where they're from.
      const family = entity.name?.match(/^(.+?)\s+-\s+\S/)?.[1];
      if (officers.length === 0 && family) {
        const sisters = listed(await search(family)).filter((e) => e.taxpayerId && e.taxpayerId !== entity.taxpayerId && e.name?.toUpperCase().startsWith(`${family.toUpperCase()} - `));
        for (const sister of sisters.slice(0, SISTERS_ASKED)) {
          officers = (await peopleOf(sister.taxpayerId!)).people;
          if (officers.length > 0) {
            via = sister.name!;
            break;
          }
        }
      }
      if (officers.length === 0) return {};
      const best = [...officers].sort((a, b) => rankOf(a.title) - rankOf(b.title))[0];
      const address = [best.street, [best.city, best.state].filter(Boolean).join(", "), best.zip?.slice(0, 5)].filter(Boolean).join(", ");
      return {
        officers: texasOfficers(input.company, entity.name, first.people),
        person: {
          name: titleCase(best.name),
          title: best.title ? fullTitle(best.title) : undefined,
          address: address || undefined,
          source: "tx-comptroller",
          ...(via ? { via } : {}),
        },
      };
    },
  };
}

export const STATE_NAMES: Record<string, string> = {
  AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california", CO: "colorado", CT: "connecticut", DE: "delaware", DC: "district of columbia", FL: "florida",
  GA: "georgia", HI: "hawaii", ID: "idaho", IL: "illinois", IN: "indiana", IA: "iowa", KS: "kansas", KY: "kentucky", LA: "louisiana", ME: "maine",
  MD: "maryland", MA: "massachusetts", MI: "michigan", MN: "minnesota", MS: "mississippi", MO: "missouri", MT: "montana", NE: "nebraska", NV: "nevada", NH: "new hampshire",
  NJ: "new jersey", NM: "new mexico", NY: "new york", NC: "north carolina", ND: "north dakota", OH: "ohio", OK: "oklahoma", OR: "oregon", PA: "pennsylvania", RI: "rhode island",
  SC: "south carolina", SD: "south dakota", TN: "tennessee", TX: "texas", UT: "utah", VT: "vermont", VA: "virginia", WA: "washington", WV: "west virginia", WI: "wisconsin", WY: "wyoming",
};
const ENTITY = /\b(LLC|L L C|INC|LTD|LP|LLP|CORP|CORPORATION|COMPANY|CO|TRUST|SYSTEM|SERVICES?)\b/i;
/** How many times a slow state's registry is polled, 5 seconds apart, before Cobalt counts as an error. */
const COBALT_POLLS = 4;

/**
 * Cobalt Intelligence's Secretary of State search: one call reaches every
 * state's registry, for the companies the Texas Comptroller doesn't list
 * (registered elsewhere, or newer than the last report). GET
 * /v1/search?searchQuery=&state= with x-api-key; the state is where the
 * company gets its mail, else where the property is. A slow state hands
 * back a retryId, polled a few times. Officers come back as {name, title,
 * address}; with none, a registered agent who is a person stands in.
 */
export function cobaltSos(key: string | undefined, fetchFn: Fetch = fetch, base = "https://apigateway.cobaltintelligence.com", wait: (ms: number) => Promise<void> = pause): Vendor {
  const headers = { Accept: "application/json", "x-api-key": key ?? "" };
  type Result = { title?: string; officers?: Array<{ name?: string; title?: string; address?: string }>; registeredAgent?: { name?: string; address?: string } };
  type Body = { status?: string; results?: Result[]; retryId?: string | null; message?: string };
  return {
    name: "cobalt",
    fields: ["person"],
    connected: Boolean(key),
    trace: async (input) => {
      if (!input.company) return {};
      const query = input.company.replace(/[<>]/g, "").trim();
      const code = (input.mailing.state ?? input.property?.state ?? "TX").toUpperCase().slice(0, 2);
      const state = STATE_NAMES[code] ?? code.toLowerCase();
      const get = async (params: string) => {
        const response = await fetchFn(`${base}/v1/search?${params}`, { headers });
        if (!response.ok) throw new Error(`Cobalt: HTTP ${response.status}`);
        return (await response.json()) as Body;
      };
      let body = await get(`searchQuery=${encodeURIComponent(query)}&state=${encodeURIComponent(state)}`);
      for (let tries = 0; body.retryId && !(body.results?.length) && tries < COBALT_POLLS; tries++) {
        await wait(5000);
        body = await get(`retryId=${encodeURIComponent(body.retryId)}&state=${encodeURIComponent(state)}`);
      }
      // Still searching when we stop asking: an error (not a miss), so a retry asks again.
      if (body.retryId && !(body.results?.length)) throw new Error(`Cobalt: the ${titleCase(state)} registry was still searching after ${COBALT_POLLS * 5} seconds`);
      const results = asArray(body.results) as Result[];
      if (results.length === 0) return {};
      const wanted = query.toUpperCase().replace(/[^A-Z0-9 ]/g, "").replace(/\s+/g, " ");
      const clean = (t?: string) => (t ?? "").toUpperCase().replace(/[^A-Z0-9 ]/g, "").replace(/\s+/g, " ").trim();
      const result = results.find((r) => clean(r.title) === wanted) ?? results[0];
      const officers = (asArray(result.officers) as Array<{ name?: string; title?: string; address?: string }>).filter((o) => o.name && !ENTITY.test(o.name));
      const rank = (title?: string) => {
        const i = RUNS_IT.findIndex((re) => title && re.test(title));
        return i === -1 ? RUNS_IT.length : i;
      };
      const best = [...officers].sort((a, b) => rank(a.title) - rank(b.title))[0];
      const agent = result.registeredAgent;
      const pick = best ?? (agent?.name && !ENTITY.test(agent.name) ? { name: agent.name, title: "Registered agent", address: agent.address } : undefined);
      if (!pick?.name) return {};
      return { person: { name: titleCase(pick.name), title: pick.title ? fullTitle(pick.title) : undefined, address: pick.address || undefined, source: "cobalt" } };
    },
  };
}

/** An agent company that files for others ("CT CORPORATION SYSTEM", "NORTHWEST REGISTERED AGENT"): never a decision maker. */
const AGENT_COMPANY = /REGISTERED AGENT|AGENT SERVICE|AGENTS? INC|CORPORATE CREATIONS|INCORP SERVICES|CORPORATION SERVICE|COGENCY|NATIONAL REGISTERED/i;
/** "LINDER, HARVEY R." as filed: "Harvey R. Linder". */
const personName = (name: string) => {
  const [last, first] = name.split(/\s*,\s*/);
  return titleCase(first && !/\b(JR|SR|II|III|IV)\b\.?$/i.test(first) ? `${first} ${last}` : name);
};
/** A registered agent who is a person, in an officer's place when nobody else is filed: maybe the owner, maybe their lawyer. */
export const agentAsPerson = (name?: string) => (name && !isCompanyName(name) && !ENTITY.test(name) && !AGENT_COMPANY.test(name) && !NOT_A_NAME.test(name) ? personName(name) : undefined);

/**
 * OpenSOSData: the state's own business registry, read live, for any state. POST /v1/lookup with the company's name
 * and a state; the filed name, officers where the state lists them, and the registered agent. Slow (up to a few
 * minutes) and paid per lookup (charged by OpenSOSData, not from the company's balance). Asked only once the free
 * sources have named nobody, and, by the owner's choice, in practice mode too. The state asked is the one the mail
 * goes to when that's outside Texas, else Texas; a foreign address isn't asked about.
 */
export function openSosData(key: string | undefined, fetchFn: Fetch = fetch, base = "https://api.opensosdata.com"): Vendor {
  type Officer = { name?: string; title?: string };
  type Body = { success?: boolean; total_results?: number; error?: string; message?: string; data?: { entityName?: string; officers?: Officer[]; registeredAgentName?: string; registeredAgentCity?: string; registeredAgentState?: string; principalCity?: string; principalState?: string; jurisdiction?: string } };
  const stateOf = (input: TraceInput) => {
    const code = (input.mailing.state ?? "TX").toUpperCase().trim().slice(0, 2);
    return STATE_NAMES[code] ? code : undefined;
  };
  return {
    name: "opensosdata",
    fields: ["person"],
    connected: Boolean(key),
    authority: 2,
    practiceOk: true,
    applies: (input) => (!input.company ? "Not a company" : stateOf(input) ? undefined : "The mail goes outside the US"),
    trace: async (input) => {
      const state = stateOf(input);
      if (!input.company || !state) return {};
      const name = cleanCompany(input.company).replace(/[<>]/g, "").trim();
      const response = await fetchFn(`${base}/v1/lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "x-api-key": key ?? "" },
        body: JSON.stringify({ entity_name: name, state }),
      });
      if (response.status === 402) throw new Error("OpenSOSData: out of credit (add funds on opensosdata.com)");
      if (response.status === 404) return {};
      if (!response.ok) throw new Error(`OpenSOSData: HTTP ${response.status}`);
      const body = (await response.json()) as Body;
      const data = body.data;
      // Only the same company: the registry's nearest name is another one more often than not.
      if (!body.success || !data?.entityName || sameCompany(name, data.entityName) === 0) return {};
      const officers = (asArray(data.officers) as Officer[]).filter((o): o is Officer & { name: string } => Boolean(o.name) && !isCompanyName(o.name!) && !ENTITY.test(o.name!) && !NOT_A_NAME.test(o.name!));
      const best = [...officers].sort((a, b) => rankOf(a.title) - rankOf(b.title))[0];
      const agent = agentAsPerson(data.registeredAgentName);
      const where = (city?: string, st?: string) => [city, st].filter(Boolean).join(", ") || undefined;
      if (best) return { person: { name: personName(best.name), title: best.title ? fullTitle(best.title) : undefined, address: where(data.principalCity, data.principalState), source: "opensosdata" } };
      if (agent) return { person: { name: agent, title: "Registered agent", address: where(data.registeredAgentCity, data.registeredAgentState), source: "opensosdata" } };
      return {};
    },
  };
}

/**
 * EnformionGO (Endato): POST /Contact/Enrich with a name and an address
 * answers with the best-matching person's phones (typed, with whether the
 * line is connected) and emails. It needs a person's name, so a company
 * waits for the state records to name one.
 */
export function enformion(apName: string | undefined, apPassword: string | undefined, fetchFn: Fetch = fetch, base = "https://devapi.enformion.com"): Vendor {
  const who = (input: TraceInput) => (input.person ? splitName(input.person.name, "person") : input.company ? {} : splitName(input.name));
  return {
    name: "enformion",
    fields: ["phone", "email"],
    connected: Boolean(apName && apPassword),
    applies: (input) => (who(input).first && who(input).last ? undefined : "Needs a person's name"),
    trace: async (input) => {
      const name = who(input);
      if (!name.first || !name.last) return {};
      // Where they are: a decision maker where the state's filings put them (their own street address, usually home), as
      // Tracerfy does; else the mailing address when whole, else the property, else the town alone. A company's mailing
      // address is its office or the building it owns, where a people search finds no one.
      const own = input.person ? streetAddress(input.person.address) : undefined;
      const at = own ?? (input.mailing.address && input.mailing.city && input.mailing.state ? input.mailing : (input.property ?? { address: undefined, city: input.mailing.city, state: input.mailing.state ?? "TX", zip: input.mailing.zip }));
      const response = await fetchFn(`${base}/Contact/Enrich`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "galaxy-ap-name": apName ?? "",
          "galaxy-ap-password": apPassword ?? "",
          "galaxy-search-type": "DevAPIContactEnrich",
        },
        body: JSON.stringify({
          FirstName: titleCase(name.first),
          LastName: titleCase(name.last),
          Address: { ...(at.address ? { addressLine1: at.address } : {}), addressLine2: [at.city, at.state].filter(Boolean).join(", ") + (at.zip ? ` ${at.zip.slice(0, 5)}` : "") },
        }),
      });
      if (!response.ok) throw new Error(`EnformionGO: HTTP ${response.status}`);
      const body = (await response.json()) as {
        isError?: boolean;
        error?: { warnings?: string[]; inputErrors?: string[] };
        message?: string;
        person?: { phones?: unknown[]; emails?: unknown[] };
      };
      if (body.isError) throw new Error(`EnformionGO: ${[...(body.error?.inputErrors ?? []), ...(body.error?.warnings ?? []), body.message].filter(Boolean).join("; ") || "error"}`);
      const phones: Phone[] = [];
      const emails: Email[] = [];
      for (const p of asArray(body.person?.phones) as Array<Record<string, unknown>>) {
        const number = str(p.number);
        if (!number) continue;
        phones.push({ number, type: phoneType(p.type), line: "personal", verified: p.isConnected === true ? true : undefined, score: p.isConnected === true ? 80 : p.isConnected === false ? 20 : undefined, source: "enformion" });
      }
      for (const e of asArray(body.person?.emails) as Array<Record<string, unknown>>) {
        const email = str(e.email);
        if (email) emails.push({ email, source: "enformion" });
      }
      return { phones, emails };
    },
  };
}

// A deliverable mailbox alone does not show that the person works there.
// Preserve interpretation of legacy receipts captured without a domain.
type WorkReply = {
  first_name?: unknown; last_name?: unknown; domain?: unknown; company_name?: unknown;
  domain_mismatch?: unknown; employment_verified?: unknown; has_mx?: unknown; profile_url?: unknown;
};
function fitsWorkTarget(target: TraceInput["workEmail"], email: string, body: WorkReply) {
  if (!target) return true;
  const address = validEmail(email);
  if (!address || !address.endsWith("@" + target.domain) || body.employment_verified === false ||
      body.domain_mismatch === true || body.has_mx === false) return false;
  if (/^(admin|contact|help|hello|info|office|support|sales|leasing|rentals|inquiries|management|team|noreply)@/i.test(address)) return false;
  const agrees = (reported: unknown, expected: string) =>
    reported == null || str(reported)?.toLowerCase() === expected.toLowerCase();
  if (target.profileUrl) {
    // With a profile-only request, require corroboration in the reply.
    // Ignore harmless tracking parameters, never a different profile.
    const profile = str(body.profile_url)?.split(/[?#]/, 1)[0].replace(/\/$/, "").toLowerCase()
      .replace("https://linkedin.com/", "https://www.linkedin.com/");
    if (body.profile_url != null && profile !== target.profileUrl) return false;
    if (!profile && (!str(body.first_name) || !str(body.last_name))) return false;
  }
  return agrees(body.domain, target.domain) && agrees(body.first_name, target.first) && agrees(body.last_name, target.last) &&
    (body.company_name == null || !!str(body.company_name) && sameCompany(target.company, str(body.company_name)!) >= 2);
}

/** Use the confirmed domain for work email. Name-only parsing is retained for archived replies. */
export function hunter(key: string | undefined, fetchFn: Fetch = fetch, base = "https://api.hunter.io/v2"): Vendor {
  return {
    name: "hunter",
    fields: ["email"],
    connected: Boolean(key),
    applies: (input) => {
      const who = input.workEmail ?? (input.person ? splitName(input.person.name, "person") : {});
      return input.company && who.first && who.last ? undefined : "Needs a named person at a company";
    },
    trace: async (input) => {
      const who = input.workEmail ?? (input.person ? splitName(input.person.name, "person") : {});
      if (!input.company || !who.first || !who.last) return {};
      const business = input.workEmail ? "domain=" + encodeURIComponent(input.workEmail.domain) : "company=" + encodeURIComponent(input.company);
      const params = `${business}&first_name=${encodeURIComponent(who.first)}&last_name=${encodeURIComponent(who.last)}&api_key=${encodeURIComponent(key ?? "")}`;
      const response = await fetchFn(`${base}/email-finder?${params}`, { headers: { Accept: "application/json" } });
      if (response.status === 404 || response.status === 451) return {};
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { errors?: Array<{ details?: string }> };
        throw new Error(`Hunter: HTTP ${response.status}${body.errors?.[0]?.details ? ` (${body.errors[0].details})` : ""}`);
      }
      const body = (await response.json()) as { data?: WorkReply & { email?: string | null; verification?: { status?: string } } };
      const email = str(body.data?.email);
      if (!email || !fitsWorkTarget(input.workEmail, email, body.data!)) return {};
      return { emails: [{ email, source: "hunter", verified: body.data?.verification?.status === "valid" ? true : undefined }] };
    },
  };
}

/** A confirmed profile can replace the name, never the business domain. */
export function leadMagic(key: string | undefined, fetchFn: Fetch = fetch, base = "https://api.leadmagic.io/v1"): Vendor {
  return {
    name: "leadmagic",
    fields: ["email"],
    connected: Boolean(key),
    applies: (input) => {
      const who = input.workEmail ?? (input.person ? splitName(input.person.name, "person") : {});
      return input.company && who.first && who.last ? undefined : "Needs a named person at a company";
    },
    trace: async (input) => {
      const who = input.workEmail ?? (input.person ? splitName(input.person.name, "person") : {});
      if (!input.company || !who.first || !who.last) return {};
      const response = await fetchFn(`${base}/people/email-finder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-API-Key": key ?? "" },
        body: JSON.stringify(input.workEmail?.profileUrl
          ? { profile_url: input.workEmail.profileUrl, domain: input.workEmail.domain }
          : { first_name: titleCase(who.first), last_name: titleCase(who.last),
              ...(input.workEmail ? { domain: input.workEmail.domain } : { company_name: input.company }) }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: unknown; error?: unknown };
        const detail = str(body.message) ?? str(body.error);
        throw new Error(`LeadMagic: HTTP ${response.status}${detail ? ` (${detail})` : ""}`);
      }
      const body = (await response.json()) as WorkReply & { email?: string | null; status?: string | null };
      const email = str(body.email ?? undefined);
      // Nothing found, or only an address on some other company's domain: no email.
      if (!email || body.status !== "valid" || body.domain_mismatch === true || !fitsWorkTarget(input.workEmail, email, body)) return {};
      return { emails: [{ email, source: "leadmagic", verified: true }] };
    },
  };
}

/** Mailboxes anyone can open: an address there is a personal one, not a work one. */
const FREE_MAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|proton|protonmail|att|sbcglobal|suddenlink|comcast|verizon)\./i;

/**
 * LeadMagic's mobile finder: POST /v1/people/mobile-finder with X-API-Key
 * and an email as the identifier (a work one when there is one) answers
 * the person's own cell. 5 credits (about 10¢) when found, a miss free.
 * It only works from an email, so it's a second step: after the skip
 * traces, with whatever address the contact already has or this lookup
 * found. The number is a personal line by definition.
 */
export function leadMagicMobile(key: string | undefined, fetchFn: Fetch = fetch, base = "https://api.leadmagic.io/v1"): Vendor {
  const pick = (input: TraceInput) => {
    const emails = (input.emails ?? []).map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"));
    return emails.find((e) => !FREE_MAIL.test(e)) ?? emails[0];
  };
  return {
    name: "leadmagic-mobile",
    fields: ["phone"],
    connected: Boolean(key),
    followUp: true,
    applies: (input) => (pick(input) ? undefined : "Needs an email to find the mobile by"),
    trace: async (input) => {
      const email = pick(input);
      if (!email) return {};
      const response = await fetchFn(`${base}/people/mobile-finder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-API-Key": key ?? "" },
        body: JSON.stringify(FREE_MAIL.test(email) ? { personal_email: email } : { work_email: email }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: unknown; error?: unknown };
        const detail = str(body.message) ?? str(body.error);
        throw new Error(`LeadMagic: HTTP ${response.status}${detail ? ` (${detail})` : ""}`);
      }
      const body = (await response.json()) as { mobile_number?: string | null };
      const number = str(body.mobile_number ?? undefined);
      const n = number ? normalizePhone(number) : undefined;
      if (!n) return {};
      return { phones: [{ number: n, type: "mobile", line: "personal", source: "leadmagic-mobile" }] };
    },
  };
}

/**
 * The stack, in the order it's tried: free state records first, then the
 * paid registry; the skip traces by price, then the mobile finder that
 * works from an email; a work-email finder last.
 */
/** The OpenSOSData key, under the name the owner saved it ("Sosdata") or a conventional one. */
export const sosDataKey = (env: Record<string, string | undefined>) => env.Sosdata || env.SOSDATA_API_KEY || env.OPENSOSDATA_API_KEY || undefined;
/** The Tracerfy key, under the name the owner saved it ("Tracerfy") or the conventional one. */
export const tracerfyKey = (env: Record<string, string | undefined>) => env.Tracerfy || env.TRACERFY_API_KEY || undefined;

// These two sources are attached only to explicit company lookups. They do not
// count as standalone phone vendors or trigger the hourly new-source backfill.
export const tregToken = (env: Record<string, string | undefined>) =>
  env.TREG_TOKEN?.trim() || env.TREG_API_KEY?.trim() || env.TREG_TEAM_TOKEN?.trim();
export function freeDiscoveryStatus(env: Record<string, string | undefined>) {
  const enabled = env.OUTREACH_FREE_DISCOVERY !== "off";
  return { exa: enabled, treg: enabled && Boolean(tregToken(env)) };
}
export function withDiscovery<T extends { name: string }>(stack: T[], extra: T[]): T[] {
  const firstPaid = stack.findIndex((v) => v.name === "tx-comptroller") + 1;
  return [...stack.slice(0, firstPaid), ...extra, ...stack.slice(firstPaid)];
}

/** slowFetch: for a source that can take minutes to answer (OpenSOSData reads a state's site live). */
export function vendors(env: Record<string, string | undefined>, fetchFn: Fetch = guarded(), slowFetch: Fetch = guarded(fetch, SLOW_CALL_TIMEOUT_MS), paid?: PaidTransport): Vendor[] {
  return [
    comptrollerTexas(env.TX_COMPTROLLER_API_KEY, fetchFn),
    paidVendor(send => openSosData(sosDataKey(env), send), slowFetch, paid),
    paidVendor(send => cobaltSos(env.COBALT_API_KEY, send, env.COBALT_API_BASE || undefined), fetchFn, paid),
    paidVendor(send => batchData(env.BATCHDATA_API_KEY, send), fetchFn, paid),
    paidVendor(send => tracerfy(tracerfyKey(env), send, env.TRACERFY_API_BASE || undefined), fetchFn, paid),
    paidVendor(send => enformion(env.ENFORMION_AP_NAME, env.ENFORMION_AP_PASSWORD, send, env.ENFORMION_API_BASE || undefined), fetchFn, paid),
    paidVendor(send => leadMagicMobile(env.LEADMAGIC_API_KEY, send), fetchFn, paid),
    paidVendor(send => hunter(env.HUNTER_API_KEY, send), fetchFn, paid),
    paidVendor(send => leadMagic(env.LEADMAGIC_API_KEY, send), fetchFn, paid),
  ];
}

/** Why a paid source isn't asked in practice mode (no phone source connected yet): only the free ones run for real. */
export const PRACTICE_SKIP = "Paid source: not asked until a phone source is connected";

/** The sources that make a field answerable on their own: a follow-up step (the mobile finder) doesn't count. */
export const standsAlone = (vendor: Vendor, field: Field): boolean => vendor.connected && vendor.fields.includes(field) && !vendor.followUp;

// ---- Email deliverability ----

/** What a checker says about one address. */
export type Verdict = "valid" | "invalid" | "catch-all" | "unknown";
export type Verifier = {
  name: string;
  /** True when the deployment holds its key. */
  connected: boolean;
  verify: (email: string) => Promise<Verdict>;
};

/**
 * ZeroBounce: GET /v2/validate?api_key=&email= answers {status, sub_status}.
 * valid is a mailbox that exists and accepts mail; invalid, spam traps,
 * abuse reporters and do-not-mail addresses are dropped; catch-all and
 * unknown are kept, unverified. An error in the body (a bad key, no
 * credits) throws, so the check is skipped and the emails stay as found.
 */
export function zeroBounce(key: string | undefined, fetchFn: Fetch = fetch, base = "https://api.zerobounce.net"): Verifier {
  return {
    name: "zerobounce",
    connected: Boolean(key),
    verify: async (email) => {
      const response = await fetchFn(`${base}/v2/validate?api_key=${encodeURIComponent(key ?? "")}&email=${encodeURIComponent(email)}&ip_address=`, { headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`ZeroBounce: HTTP ${response.status}`);
      const body = (await response.json()) as { status?: string; error?: string };
      if (body.error) throw new Error(`ZeroBounce: ${body.error}`);
      switch (body.status) {
        case "valid":
          return "valid";
        case "invalid":
        case "spamtrap":
        case "abuse":
        case "do_not_mail":
          return "invalid";
        case "catch-all":
          return "catch-all";
        default:
          return "unknown";
      }
    },
  };
}

export function verifier(env: Record<string, string | undefined>, fetchFn: Fetch = guarded(), paid?: PaidTransport): Verifier {
  return paidProvider(send => zeroBounce(env.ZEROBOUNCE_API_KEY, send), fetchFn, paid);
}

/** How many of a contact's emails get checked; the rest stay as found. */
export const CHECK_AT_MOST = 3;

/**
 * Runs the found emails through the checker: deliverable ones are marked
 * verified, dead ones dropped, the rest kept as they were. Returns the
 * emails to keep and the checker's turn for the ledger.
 */
export async function checkEmails(emails: Email[], checker: Verifier): Promise<{ emails: Email[]; try: Try }> {
  if (emails.length === 0) return { emails, try: { source: checker.name, outcome: "skipped", note: "Nothing to check" } };
  if (!checker.connected) return { emails, try: { source: checker.name, outcome: "skipped", note: "Not connected" } };
  const kept: Email[] = [];
  let valid = 0;
  let dropped = 0;
  let checked = 0;
  try {
    for (const e of emails) {
      if (checked >= CHECK_AT_MOST) {
        kept.push(e);
        continue;
      }
      checked++;
      const verdict = await checker.verify(e.email);
      if (verdict === "valid") {
        valid++;
        kept.push({ ...e, verified: true });
      } else if (verdict === "invalid") dropped++;
      else kept.push(e);
    }
  } catch (e) {
    if (e instanceof ReceiptUnavailable) throw e;
    // A cap reached partway through must not restore rejected mailboxes or erase prior verdicts.
    const remaining = e instanceof BudgetDenied ? [...kept, ...emails.slice(checked - 1)] : emails;
    return { emails: remaining, try: { source: checker.name, outcome: "error", note: e instanceof Error ? e.message : String(e) } };
  }
  const note = [`${valid} of ${checked} deliverable`, dropped ? `${dropped} dropped` : ""].filter(Boolean).join(" · ");
  return { emails: kept, try: { source: checker.name, outcome: valid > 0 ? "hit" : "miss", note } };
}

// ---- Phone line check ----

/** What the checker says about one number: live or not, its type, the name on it (or whether ours matches), and how reachable. */
export type LineCheck = {
  valid: boolean;
  /** The checker had nothing on this number: it is left as it was, neither live nor dropped. */
  unknown?: boolean;
  type?: PhoneType;
  name?: string;
  /** The carrier's word on who holds the line: a business (true), a consumer (false), or nothing said. */
  business?: boolean;
  nameMatch?: boolean;
  grade?: string;
  activity?: number;
  litigator?: boolean;
  email?: EmailCheck;
};
/** What the contact check says about an email sent along with the phone: whose it is, and how reachable. */
export type EmailCheck = { valid?: boolean; nameMatch?: boolean; grade?: string };
/** Whose number it should be: the person when known, else the owner; the company for the business line. */
export type LineOwner = { name: string; business?: string };
export type PhoneChecker = {
  name: string;
  /** True when the deployment holds its keys. */
  connected: boolean;
  /** An email sent along rides on the same call, for checkers that can say whose it is. */
  check: (number: string, who: LineOwner, email?: string) => Promise<LineCheck>;
};

/** A to F from the checker, as a score when the vendor gave none. */
const GRADE_SCORE: Record<string, number> = { A: 95, B: 80, C: 60, D: 40, F: 10 };

/** The words of a company's name a line's registered name can be matched against. */
const companyWords = (company: string): string[] => company.toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length >= 4 && !ENTITY.test(w));

/**
 * Personal or work, from what the checker said: the carrier's business
 * flag settles it; else a line in the person's name is personal and one
 * in the company's name is work (when the owner is the company itself, a
 * match is the company's line). Nothing said leaves the source's word.
 */
export function lineFrom(check: Pick<LineCheck, "business" | "name" | "nameMatch">, who: LineOwner): PhoneLine | undefined {
  if (check.business === true) return "work";
  if (check.business === false) return "personal";
  const isPerson = !who.business || who.name !== who.business;
  if (check.name) {
    const name = check.name.toUpperCase();
    if (who.business && companyWords(who.business).some((w) => name.includes(w))) return "work";
    const own = splitName(who.name, "person");
    if (isPerson && own.last && name.includes(own.last.toUpperCase())) return "personal";
  }
  if (check.nameMatch === true) return isPerson ? "personal" : "work";
  return undefined;
}

/**
 * Trestle's Real Contact API: GET /2.0/real_contact?name=&phone= with
 * x-api-key grades the line A to F for reaching this person, says whether
 * the name matches the subscriber, whether the line is active, its type,
 * and (an add-on) whether the subscriber is a known TCPA litigator. One
 * call answers what the carrier lookup and a name match answer separately.
 */
export function trestleRealContact(key: string | undefined, fetchFn: Fetch = fetch, base = "https://api.trestleiq.com/2.0"): PhoneChecker {
  return {
    name: "trestle",
    connected: Boolean(key),
    check: async (number, who, email) => {
      const params = new URLSearchParams({ name: who.name, phone: number, add_ons: "litigator_checks" });
      if (who.business) params.set("business.name", who.business);
      if (email) params.set("email", email);
      const response = await fetchFn(`${base}/real_contact?${params.toString()}`, { headers: { Accept: "application/json", "x-api-key": key ?? "" } });
      if (!response.ok) throw new Error(`Trestle: HTTP ${response.status}`);
      const body = (await response.json()) as {
        phone?: { contact_grade?: string | null; is_valid?: boolean | null; activity_score?: number | null; line_type?: string | null; name_match?: boolean | null } | null;
        email?: { contact_grade?: string | null; is_valid?: boolean | null; name_match?: boolean | null } | null;
        add_ons?: { litigator_checks?: { phone_is_litigator_risk?: boolean | null } | null } | null;
      };
      const kind = (body.phone?.line_type ?? "").toLowerCase();
      const type: PhoneType | undefined = kind === "mobile" ? "mobile" : kind === "landline" ? "landline" : /voip/.test(kind) ? "voip" : undefined;
      const bool = (x: unknown) => (typeof x === "boolean" ? x : undefined);
      const emailCheck = email && body.email ? { valid: bool(body.email.is_valid), nameMatch: bool(body.email.name_match), grade: str(body.email.contact_grade ?? undefined)?.toUpperCase() } : undefined;
      // Nothing said about the line: not a live one, not a dead one.
      if (!body.phone || typeof body.phone.is_valid !== "boolean") return { valid: true, unknown: true, email: emailCheck };
      return {
        valid: body.phone.is_valid,
        type,
        nameMatch: bool(body.phone?.name_match),
        grade: str(body.phone?.contact_grade ?? undefined)?.toUpperCase(),
        activity: num(body.phone?.activity_score),
        litigator: body.add_ons?.litigator_checks?.phone_is_litigator_risk === true ? true : undefined,
        email: emailCheck,
      };
    },
  };
}

/**
 * Twilio Lookup: GET /v2/PhoneNumbers/+1<number>?Fields=line_type_intelligence,caller_name
 * with the account's basic auth. The carrier's line type (mobile, landline,
 * VoIP) and, for US numbers, the name on the account. A number Twilio
 * doesn't know is a 404: not a live line.
 */
export function twilioLookup(sid: string | undefined, token: string | undefined, fetchFn: Fetch = fetch, base = "https://lookups.twilio.com/v2"): PhoneChecker {
  const auth = typeof btoa === "function" ? btoa(`${sid ?? ""}:${token ?? ""}`) : Buffer.from(`${sid ?? ""}:${token ?? ""}`).toString("base64");
  return {
    name: "twilio",
    connected: Boolean(sid && token),
    check: async (number) => {
      const response = await fetchFn(`${base}/PhoneNumbers/${encodeURIComponent(`+1${number}`)}?Fields=line_type_intelligence,caller_name`, {
        headers: { Accept: "application/json", Authorization: `Basic ${auth}` },
      });
      if (response.status === 404) return { valid: false };
      if (!response.ok) throw new Error(`Twilio: HTTP ${response.status}`);
      const body = (await response.json()) as {
        valid?: boolean;
        line_type_intelligence?: { type?: string | null } | null;
        caller_name?: { caller_name?: string | null; caller_type?: string | null } | null;
      };
      const kind = (body.line_type_intelligence?.type ?? "").toLowerCase();
      const type: PhoneType | undefined = kind === "mobile" ? "mobile" : kind === "landline" ? "landline" : /voip/.test(kind) ? "voip" : undefined;
      const name = str(body.caller_name?.caller_name ?? undefined);
      const callerType = body.caller_name?.caller_type;
      return { valid: body.valid !== false, type, name, business: callerType === "BUSINESS" ? true : callerType === "CONSUMER" ? false : undefined };
    },
  };
}

/** The line checkers in order: Trestle first, the carrier lookup as the fallback. */
export function phoneCheckers(env: Record<string, string | undefined>, fetchFn: Fetch = guarded(), paid?: PaidTransport): PhoneChecker[] {
  return [
    paidProvider(send => trestleRealContact(env.TRESTLE_API_KEY, send), fetchFn, paid, true),
    paidProvider(send => twilioLookup(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, send), fetchFn, paid, true),
  ];
}

// ---- Do Not Call scrub ----

/** One number against the Do Not Call lists: the federal registry, the states' own, and the known litigators. */
export type Scrub = { national: boolean; states: string[]; litigator: boolean };
export type PhoneScrub = {
  name: string;
  /** True when the deployment holds its key. */
  connected: boolean;
  scrub: (numbers: string[]) => Promise<Map<string, Scrub>>;
};

/**
 * Tracerfy's DNC lookup: POST /v2/api/dnc/lookup/ with up to 15 phones
 * answers national_dnc, state_dnc (with the states' codes) and litigator
 * for each. Same key as the skip trace.
 */
export function tracerfyDnc(key: string | undefined, fetchFn: Fetch = fetch, base = "https://www.tracerfy.com/v2/api"): PhoneScrub {
  return {
    name: "tracerfy-dnc",
    connected: Boolean(key),
    scrub: async (numbers) => {
      const out = new Map<string, Scrub>();
      for (let i = 0; i < numbers.length; i += 15) {
        const batch = numbers.slice(i, i + 15);
        const response = await fetchFn(`${base.replace(/\/$/, "")}/dnc/lookup/`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify(batch.map((phone) => ({ phone }))),
        });
        if (!response.ok) throw new Error(`Tracerfy DNC: HTTP ${response.status}`);
        const body = (await response.json()) as { results?: unknown[] };
        for (const r of asArray(body.results) as Array<Record<string, unknown>>) {
          const n = typeof r.phone === "string" ? normalizePhone(r.phone) : undefined;
          if (!n) continue;
          out.set(n, { national: r.national_dnc === true, states: (asArray(r.state_dnc_list) as unknown[]).filter((s): s is string => typeof s === "string"), litigator: r.litigator === true });
        }
      }
      return out;
    },
  };
}

export function phoneScrub(env: Record<string, string | undefined>, fetchFn: Fetch = guarded()): PhoneScrub {
  return tracerfyDnc(tracerfyKey(env), fetchFn, env.TRACERFY_DNC_API_BASE || undefined);
}

/**
 * Runs the kept numbers past the Do Not Call scrub: a number on the federal
 * or a state list is flagged DNC (kept, so the sheet can say why not to
 * call), a known litigator is flagged as one. The ledger says how many are
 * clear. Nothing is dropped: the flags decide what Call and Text offer.
 */
export async function scrubPhones(phones: Phone[], scrub: PhoneScrub): Promise<{ phones: Phone[]; try: Try }> {
  if (phones.length === 0) return { phones, try: { source: scrub.name, outcome: "skipped", note: "Nothing to check" } };
  if (!scrub.connected) return { phones, try: { source: scrub.name, outcome: "skipped", note: "Not connected" } };
  let found: Map<string, Scrub>;
  try {
    // The best few only (the same ones the line check saw): the scrub is paid per number, and the rest aren't the ones anyone calls.
    found = await scrub.scrub(phones.slice(0, CHECK_AT_MOST).map((p) => p.number));
  } catch (e) {
    return { phones, try: { source: scrub.name, outcome: "error", note: e instanceof Error ? e.message : String(e) } };
  }
  let clear = 0;
  let listed = 0;
  let litigators = 0;
  const states = new Set<string>();
  const out = phones.map((p) => {
    const s = found.get(p.number);
    if (!s) return p;
    const onList = s.national || s.states.length > 0;
    if (onList) listed++;
    if (s.litigator) litigators++;
    if (!onList && !s.litigator) clear++;
    for (const st of s.states) states.add(st);
    return { ...p, dnc: onList ? true : p.dnc, litigator: s.litigator ? true : p.litigator };
  });
  const checked = phones.filter((p) => found.has(p.number)).length;
  const note = [
    `${clear} of ${checked} clear`,
    listed ? `${listed} on the Do Not Call list${states.size ? ` (${[...states].sort().join(", ")})` : ""}` : "",
    litigators ? `${litigators} known ${litigators === 1 ? "litigator" : "litigators"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return { phones: out, try: { source: scrub.name, outcome: clear > 0 ? "hit" : "miss", note } };
}

/**
 * A source's answer that means its account needs a hand, not a retry: the
 * key was refused, or the account is out of credits. The Sources page shows
 * it so one bad key doesn't go unnoticed across a whole list.
 */
export const needsAttention = (note: string | undefined): boolean => Boolean(note && /HTTP 40[123]\b|credits|api[ _-]?key|unauthori[sz]ed|forbidden/i.test(note));

/** The surnames and company words a line's registered name can be matched against. */
export function expectedNames(input: Pick<TraceInput, "name" | "company" | "person">): string[] {
  const out = new Set<string>();
  if (input.person) {
    const who = splitName(input.person.name, "person");
    if (who.last) out.add(who.last.toUpperCase());
  }
  if (!input.company) {
    const who = splitName(input.name);
    if (who.last) out.add(who.last.toUpperCase());
  } else {
    for (const w of input.company.toUpperCase().split(/[^A-Z0-9]+/)) if (w.length >= 4 && !ENTITY.test(w)) out.add(w);
  }
  return [...out];
}

/** Whose line it should be, for the checker: the person when known, else the owner; the company alongside. */
export function lineOwner(input: Pick<TraceInput, "name" | "company" | "person">): LineOwner {
  if (input.person) return { name: input.person.name, business: input.company };
  if (input.company) return { name: input.company, business: input.company };
  const who = splitName(input.name);
  return { name: titleCase([who.first, who.last].filter(Boolean).join(" ") || input.name) };
}

/**
 * Runs the found numbers (up to three) past the checker: a dead line is
 * dropped, a live one is marked verified with the line type and the name
 * on the account or the checker's word that the name matches; a name that
 * matches the owner's is the nail in the coffin, and the ledger says how
 * many did. A checker's grade stands in for a score the vendor didn't give.
 */
export async function checkPhones(phones: Phone[], checker: PhoneChecker, expected: string[], who: LineOwner = { name: expected[0] ?? "" }, email?: string): Promise<{ phones: Phone[]; try: Try; email?: EmailCheck }> {
  if (phones.length === 0) return { phones, try: { source: checker.name, outcome: "skipped", note: "Nothing to check" } };
  if (!checker.connected) return { phones, try: { source: checker.name, outcome: "skipped", note: "Not connected" } };
  const kept: Phone[] = [];
  let live = 0;
  let named = 0;
  let checked = 0;
  let litigators = 0;
  let unknown = 0;
  let personal = 0;
  let work = 0;
  let emailCheck: EmailCheck | undefined;
  try {
    for (const p of phones) {
      if (checked >= CHECK_AT_MOST) {
        kept.push(p);
        continue;
      }
      checked++;
      // The email rides on the first call only; one answer is all that's needed.
      const line = await checker.check(p.number, who, checked === 1 ? email : undefined);
      emailCheck ??= line.email;
      if (line.unknown) {
        unknown++;
        kept.push(p);
        continue;
      }
      if (!line.valid) continue;
      live++;
      const matches = line.nameMatch ?? (line.name ? expected.some((n) => line.name!.toUpperCase().includes(n)) : false);
      if (matches) named++;
      if (line.litigator) litigators++;
      const score = matches ? Math.max(p.score ?? 0, 100) : (p.score ?? (line.grade ? GRADE_SCORE[line.grade] : undefined));
      const owner = lineFrom(line, who);
      if (owner === "personal") personal++;
      else if (owner === "work") work++;
      kept.push({ ...p, type: line.type ?? p.type, line: owner ?? p.line, verified: true, name: line.name ?? p.name, score, grade: line.grade ?? p.grade, litigator: line.litigator ? true : p.litigator });
    }
  } catch (e) {
    if (e instanceof ReceiptUnavailable) throw e;
    if (e instanceof BudgetDenied && checked - 1 > unknown) {
      // Keep completed checks and leave the remaining candidates unchecked.
      // A second checker must not buy the same answers all over again.
      return {
        phones: rankPhones([...kept, ...phones.slice(checked - 1)]),
        try: { source: checker.name, outcome: live ? "hit" : "miss", note: `${live} of ${checked - 1 - unknown} live · ${e.message}` },
        email: emailCheck,
      };
    }
    return { phones, try: { source: checker.name, outcome: "error", note: e instanceof Error ? e.message : String(e) } };
  }
  // Nothing said about any number: an error, so the next checker gets its turn.
  if (unknown === checked) return { phones, try: { source: checker.name, outcome: "error", note: `Nothing on ${checked === 1 ? "the number" : "any of the numbers"}` }, email: emailCheck };
  const known = checked - unknown;
  const note = [
    `${live} of ${known} live`,
    named ? `${named} in the owner's name` : "",
    known - live ? `${known - live} dropped` : "",
    personal || work ? [personal ? `${personal} personal` : "", work ? `${work} work` : ""].filter(Boolean).join(", ") : "",
    litigators ? `${litigators} known ${litigators === 1 ? "litigator" : "litigators"}` : "",
    unknown ? `${unknown} unchecked` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return { phones: rankPhones(kept), try: { source: checker.name, outcome: live > 0 ? "hit" : "miss", note }, email: emailCheck };
}

/**
 * The checkers in order: the first connected one answers; one that errors
 * hands over to the next, and the ledger shows every turn. The rest are
 * "not needed" once one has answered. An email sent along comes back with
 * the checker's word on it, and which checker said so.
 */
export async function checkPhonesWith(phones: Phone[], checkers: PhoneChecker[], expected: string[], who: LineOwner, email?: string): Promise<{ phones: Phone[]; tries: Try[]; email?: EmailCheck & { source: string } }> {
  const tries: Try[] = [];
  let done = false;
  let out = phones;
  let emailCheck: (EmailCheck & { source: string }) | undefined;
  for (const checker of checkers) {
    if (done) {
      tries.push({ source: checker.name, outcome: "skipped", note: "Not needed, already checked" });
      continue;
    }
    const r = await checkPhones(out, checker, expected, who, email);
    tries.push(r.try);
    if (r.try.outcome === "hit" || r.try.outcome === "miss") {
      out = r.phones;
      done = true;
      if (r.email) emailCheck = { ...r.email, source: checker.name };
    }
  }
  return { phones: out, tries, email: emailCheck };
}

/**
 * Puts the contact check's word on the email it was about: whose it is and
 * its grade. Kept either way (ZeroBounce decides what's dead); the ledger
 * says whether it's in the owner's name.
 */
export function applyEmailCheck(emails: Email[], address: string, check: EmailCheck & { source: string }): { emails: Email[]; try: Try } {
  const key = address.trim().toLowerCase();
  const out = emails.map((e) => (e.email === key ? { ...e, nameMatch: check.nameMatch ?? e.nameMatch, grade: check.grade ?? e.grade } : e));
  const note = check.nameMatch === true ? "In the owner's name" : check.nameMatch === false ? "Not in the owner's name" : "Couldn't say whose it is";
  return { emails: out, try: { source: check.source, outcome: check.nameMatch === true ? "hit" : "miss", note: check.grade ? `${note} · grade ${check.grade}` : note } };
}

/** The keys a field's sources need, for the "not connected" note. */
export const KEY_FOR: Record<Field, string> = {
  person: "TX_COMPTROLLER_API_KEY, Sosdata (OpenSOSData) or COBALT_API_KEY",
  phone: "BATCHDATA_API_KEY, Tracerfy (TRACERFY_API_KEY) or ENFORMION_AP_NAME with ENFORMION_AP_PASSWORD",
  email: "BATCHDATA_API_KEY, Tracerfy (TRACERFY_API_KEY), ENFORMION_AP_NAME with ENFORMION_AP_PASSWORD, HUNTER_API_KEY or LEADMAGIC_API_KEY",
  research: "ANTHROPIC_API_KEY",
};

/** One source's turn for a field: what it said, or why it wasn't asked. */
export type Try = { source: string; outcome: "hit" | "miss" | "error" | "skipped"; note?: string };
export type Outcome = { field: Field; found: Found; source?: string; errors: string[]; tries: Try[] };

/** "Dana Reyes" and "REYES, DANA M" are one person: same first and last name once the order and the middle are set aside. */
export function samePerson(a: Pick<Person, "name">, b: Pick<Person, "name">): boolean {
  const clean = (s: string) => s.toUpperCase().replace(/[^A-Z ]/g, " ").replace(/\s+/g, " ").trim();
  if (clean(a.name) === clean(b.name)) return true;
  const x = splitName(a.name, "person");
  const y = splitName(b.name, "person");
  const yr = splitName(b.name);
  const same = (p: { first?: string; last?: string }, q: { first?: string; last?: string }) => Boolean(p.first && p.last && q.first && q.last && p.first.toUpperCase() === q.first.toUpperCase() && p.last.toUpperCase() === q.last.toUpperCase());
  return same(x, y) || same(x, yr);
}

/** What a hit says in the ledger: the person's name and title, or how many numbers or addresses. */
const hitNote = (field: Field, found: Found) => {
  if (field === "person") return `${found.person!.name}${found.person!.title ? `, ${found.person!.title}` : ""}${found.person!.via ? ` (filed on ${found.person!.via})` : ""}`;
  const n = field === "phone" ? rankPhones(found.phones!).length : dedupeEmails(found.emails!).length;
  const what = field === "phone" ? "number" : "email";
  return `${n} ${what}${n === 1 ? "" : "s"}`;
};

/**
 * Resolve the company representative, then the email, then the phone.
 * Traditional skip traces answer both contact fields in one paid request.
 * Discovery uses the resolved identity and only looks up missing fields.
 */
/** A phone or email already paid for on a related owner with the same decision maker: copied, so no source is asked. */
export type Reuse = (field: "phone" | "email", input: TraceInput) => Promise<{ found: Found; note: string } | undefined>;

/** Told before each source is asked, with the field's turns so far, so the page can say what the lookup is doing. */
export type Progress = (field: Field, tries: Try[], asking?: string) => Promise<void>;

/** A source's note when the deployment holds no key for it. */
export const NOT_CONNECTED = "Not connected";
/** A source's note when an owner is tried again for a newly connected source: the sources that missed before aren't paid again. */
export const MISSED_BEFORE = "Missed before; not asked again";
// Historical attempts may still have the old, automatic-retry wording.
const OLD_CREDIT_WAIT = "Out of credit; asked again once topped up";
export const CREDIT_WAIT = "Credit hold. Manual retry required.";
/** A source's answer that says its account is out of credit or funds (Tracerfy's 402 "Insufficient credits.", OpenSOSData's "out of credit"). */
export const isOutOfCredit = (note?: string) => /HTTP 402\b|out of credit|insufficient (credit|fund|balance)|no (credits|funds) (left|remaining)|credits? (exhausted|used up)/i.test(note ?? "");
const CREDIT_LABEL: Record<string, string> = { tracerfy: "Tracerfy", usaskips: "USASkips", enformion: "EnformionGO", batchdata: "BatchData", opensosdata: "OpenSOSData", leadmagic: "LeadMagic", "leadmagic-mobile": "LeadMagic", hunter: "Hunter", cobalt: "Cobalt", skipmatch: "Skipmatch" };
/** The cell's error while it waits for a source's credit. */
export const creditWaitError = (source: string) => source === "tracerfy"
  ? "Tracerfy is out of credit. This lookup waits for your approval. Check the balance before retrying."
  : `${CREDIT_LABEL[source] ?? source} is out of credit. This lookup waits for your approval.`;
/** The source a field's tries say it's waiting on for credit, if any. */
export const waitingOnCredit = (tries: Array<{ source: string; outcome: string; note?: string }>) =>
  tries.find((t) => (t.outcome === "skipped" && (t.note === CREDIT_WAIT || t.note === OLD_CREDIT_WAIT)) || (t.outcome === "error" && isOutOfCredit(t.note)))?.source;

export async function waterfall(
  input: TraceInput, vendors: Vendor[], fields: Field[], reuse?: Reuse, progress?: Progress, bulkDnc = false,
  acceptEmails?: (emails: Email[], vendor: Vendor) => Promise<Email[]>,
): Promise<Outcome[]> {
  const answers = new Map<string, Promise<Found>>();
  const ask = (vendor: Vendor, field: Field) => {
    if (vendor.discovery) return vendor.trace(input, field);
    let p = answers.get(vendor.name);
    if (!p) {
      p = vendor.trace(input, field);
      answers.set(vendor.name, p);
    }
    return p;
  };
  const has = (field: Field, found: Found) =>
    field === "person" ? Boolean(found.person) : field === "phone" ? (found.phones?.length ?? 0) > 0 : (found.emails?.length ?? 0) > 0;
  const out: Outcome[] = [];
  // The email before the phone: the mobile finder works from an address this lookup finds.
  const order: Field[] = ["person", "email", "phone"];
  for (const field of order) {
    if (!fields.includes(field)) continue;
    const errors: string[] = [];
    const tries: Try[] = [];
    let result: Outcome | undefined;
    let authority = 0;
    const copied = (field === "phone" || field === "email") && reuse && input.person ? await reuse(field, input) : undefined;
    if (copied && has(field, copied.found)) {
      tries.push({ source: "shared", outcome: "hit", note: copied.note });
      for (const vendor of vendors) if (vendor.fields.includes(field)) tries.push({ source: vendor.name, outcome: "skipped", note: "Not needed, already found" });
      out.push({ field, found: copied.found, source: "shared", errors, tries });
      if (field === "email") input = withEmails(input, copied.found.emails);
      continue;
    }
    for (const vendor of vendors) {
      if (!vendor.fields.includes(field)) continue;
      // A Tracerfy hold also blocks its DNC service. Don't spend on a paid
      // fallback while the list's phone results cannot be released.
      if (bulkDnc && !result && !vendor.free && waitingOnCredit(tries) === "tracerfy") {
        tries.push({ source: vendor.name, outcome: "skipped", note: "Waiting for Tracerfy screening credit" });
        continue;
      }
      if (vendor.skipNote) {
        tries.push({ source: vendor.name, outcome: "skipped", note: vendor.skipNote });
        continue;
      }
      if (!vendor.connected) {
        tries.push({ source: vendor.name, outcome: "skipped", note: NOT_CONNECTED });
        continue;
      }
      // A free source is still asked for the person once one is found: two sources naming the same one is the best confidence there is.
      const corroborating = Boolean(result) && field === "person" && vendor.free === true && !vendor.discovery;
      if (result && !corroborating) {
        tries.push({ source: vendor.name, outcome: "skipped", note: "Not needed, already found" });
        continue;
      }
      const why = vendor.applies?.(input);
      if (why) {
        tries.push({ source: vendor.name, outcome: "skipped", note: why });
        continue;
      }
      if (vendor.creditReady && !(await vendor.creditReady())) {
        tries.push({ source: vendor.name, outcome: "skipped", note: CREDIT_WAIT });
        continue;
      }
      if (progress) await progress(field, [...tries], vendor.name).catch(() => {});
      try {
        // Verification can reject an address. Keep looking in this field and
        // keep the cached vendor response intact for a later phone lookup.
        const raw = await ask(vendor, field);
        const found = field === "email" && raw.emails?.length && acceptEmails
          ? { ...raw, emails: await acceptEmails(raw.emails, vendor) }
          : raw;
        if (corroborating) {
          const first = result!.found.person!;
          if (!found.person) tries.push({ source: vendor.name, outcome: "miss", note: "No match" });
          else if (samePerson(first, found.person)) {
            result!.found = { ...result!.found, person: { ...first, confirmedBy: [...(first.confirmedBy ?? []), vendor.name] } };
            tries.push({ source: vendor.name, outcome: "hit", note: `Also names ${first.name}` });
          } else if ((vendor.authority ?? 0) > authority) {
            // A filed record outranks a guess: the stronger source's person takes over.
            result = { field, found, source: vendor.name, errors, tries };
            authority = vendor.authority ?? 0;
            tries.push({ source: vendor.name, outcome: "hit", note: `Names ${found.person.name} instead, and outranks the earlier source` });
          } else tries.push({ source: vendor.name, outcome: "hit", note: `Names ${found.person.name} instead` });
        } else if (has(field, found)) {
          result = { field, found, source: vendor.name, errors, tries };
          authority = vendor.authority ?? 0;
          tries.push({ source: vendor.name, outcome: "hit", note: hitNote(field, found) });
        } else {
          tries.push({ source: vendor.name, outcome: "miss", note: "No match" });
        }
      } catch (e) {
        // Keep earlier successes (including an officer found on this pass)
        // when a later reply was held for identity review.
        if (e instanceof ReceiptUnavailable && !e.review) throw e;
        const text = e instanceof Error ? e.message : String(e);
        if (e instanceof BudgetDenied && (text === WORK_ALREADY_CHECKED || text === "This person and address were already checked")) {
          tries.push({ source: vendor.name, outcome: "skipped", note: text });
          continue;
        }
        const message = `${vendor.name}: ${text}`;
        if (!errors.includes(message)) errors.push(message);
        tries.push({ source: vendor.name, outcome: "error", note: text });
      }
    }
    result ??= { field, found: {}, errors, tries };
    if (field === "person" && result.found.person) input = { ...input, person: result.found.person };
    if (field === "email") input = withEmails(input, result.found.emails);
    out.push(result);
  }
  // In the order the page reads them.
  const place: Record<Field, number> = { person: 0, phone: 1, email: 2, research: 3 };
  return out.sort((a, b) => place[a.field] - place[b.field]);
}

/** The input with the addresses found so far added, for the steps after the email's. */
const withEmails = (input: TraceInput, emails: Email[] | undefined): TraceInput => {
  const found = (emails ?? []).map((e) => e.email);
  return found.length ? { ...input, emails: [...(input.emails ?? []), ...found] } : input;
};
