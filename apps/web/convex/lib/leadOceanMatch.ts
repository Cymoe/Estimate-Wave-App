// LeadOcean person.v1. Link a filing locally; never use a name-only hit or
// trust a provider's "verified" label as permission to email or call.
import { brand } from "./freeDiscovery";
import { validEmail, validPhone } from "./individualProviders";
import { businessDomain, mailbox, personLocation, type Portfolio } from "./investorDiscovery";
import { officerPlan } from "./officerSearch";
import { norm, street } from "./ownerSearch";
import { plainName, STATE_NAMES, type Email, type Phone, type TraceInput } from "./skipTrace";

type Row = Record<string, unknown>;
const obj = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const list = (v: unknown): Row[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const intermediary = /\b(?:agent|service of process|attorney|counsel|assistant|deceased|tenant|nominee)\b/i;
const former = /\b(?:former(?:ly)?|previous(?:ly)?|retired|ex[- ](?:owner|manager|director|president))\b/i;

function flagged(row: Row) {
  return (
    Object.entries(row).some(
      ([key, value]) =>
        /^(?:is)?(?:dnc|donotcall|donotcontact|optout|optedout|litigator|suppressed|blocked|fax)$/i.test(
          key.replace(/_/g, ""),
        ) &&
        value != null &&
        !/^(false|0|no)$/i.test(String(value)),
    ) ||
    /\b(invalid|blocked|suppressed|dnc|do not call|opted out|litigator|fax|bounced|inactive|disconnected|derived|risky|spam|undeliverable)\b/.test(
      norm(str(row.status)),
    )
  );
}

export function isLeadOceanSuppressed(result: unknown) {
  const row = obj(result);
  return flagged(row) || flagged(obj(row.contact_data)) || flagged(obj(row.profile_data));
}

// Evidence strength, not a probability. Score each kind of evidence once per
// profile. Identity conflicts and competing people always override the score.
const weights = {
  fullName: 35,
  partialName: 25,
  weakName: 5,
  maskedName: 0,
  city: 10,
  state: 10,
  country: 5,
  officerPlace: 5,
  employer: 35,
  linkedEmployer: 35,
  filingAddress: 35,
};
type Signal = keyof typeof weights;
type Plan = NonNullable<ReturnType<typeof officerPlan>>;
type Decision = {
  confidence: "confirmed" | "probable" | "rejected";
  reason: string;
  score?: number;
  signals?: Signal[];
};
const reject = (reason: string): Decision => ({ confidence: "rejected", reason });

function parts(name: string) {
  const trailing = /(?:^|[ ,]+)(junior|senior|jr|sr|ii|iii|iv)\.?$/i;
  const [left, right, extra] = name
    .trim()
    .replace(trailing, "")
    .split(/\s*,\s*/);
  const generation = name.trim().match(trailing)?.[1] ?? left.match(trailing)?.[1];
  const suffix = generation?.toLowerCase().replace("junior", "jr").replace("senior", "sr");
  const full = right ? right + " " + left.replace(trailing, "") : left;
  const tokens =
    extra == null && /^[\p{L} .’'-]+$/u.test(full)
      ? norm(full)
          .replace(/^(mr|mrs|ms|dr) /, "")
          .split(" ")
      : [];
  return { first: tokens.shift(), last: tokens.pop(), middle: tokens, suffix };
}

// Missing middle names are common on professional profiles. Never accept a
// conflicting initial, mismatched generation or an initial-only first name.
function nameEvidence(expected: string, full: string) {
  const a = parts(expected),
    b = parts(full);
  if (!b.first || !b.last || a.last !== b.last || (a.suffix && b.suffix && a.suffix !== b.suffix)) return "conflict";
  if (a.first !== b.first && b.first !== a.first?.[0]) return "conflict";
  if (
    a.middle.length &&
    b.middle.length &&
    (a.middle.length !== b.middle.length ||
      a.middle.some(
        (m, i) => m !== b.middle[i] && (m[0] !== b.middle[i][0] || (m.length !== 1 && b.middle[i].length !== 1)),
      ))
  )
    return "conflict";
  if (a.first !== b.first || a.suffix !== b.suffix) return "weak";
  return a.middle.length === b.middle.length ? "full" : "partial";
}

function us(row: Row) {
  return [row.country_code, row.country].every(
    (v) => v == null || /^(us|usa|united states( of america)?)$/.test(norm(str(v))),
  );
}

// No guessed abbreviations, name substrings or fuzzy matches. Only explicit
// DBA forms from linked entities are alternate names for the filed business.
function businessNames(value?: string) {
  return (value ?? "")
    .split(/\b(?:d[./ ]*b[./ ]*a|doing business as)\b\.?/i)
    .map((n) => brand(n.replace(/&/g, " AND ")))
    .filter((n) => n.length >= 4 && !/^(?:REAL ESTATE|PROPERTIES|HOLDINGS|INVESTMENTS|MANAGEMENT|UNKNOWN)$/.test(n));
}
function affiliation(input: TraceInput, portfolio: Portfolio, plan: Plan, profile: Row, contact: Row) {
  const personal = new Set([input.person?.name, plan.name, plan.short].map(plainName));
  const direct = [input.company, input.name].flatMap(businessNames).filter((n) => !personal.has(n));
  const linked = [input.person?.via, portfolio.alias, ...(portfolio.aliases ?? []), ...portfolio.peers]
    .flatMap(businessNames)
    .filter((n) => !personal.has(n));
  const companies = [...direct, ...linked];
  const jobs = list(contact.contact_current_experiences).filter((job) =>
    businessNames(str(job.company_name)).some((n) => companies.includes(n)),
  );
  const headline = str(profile.profile_headline);
  if (intermediary.test(headline) || jobs.some((j) => intermediary.test(str(j.job_title)))) return "unsafe";
  // "Owner at Mesa Copper | Former CFO at Other Co" still describes an
  // active role. Do reject prior roles at the target or an unclear retirement.
  const past = headline.split(/[|;•,]/).some((segment) => {
    if (!former.test(segment)) return false;
    const named = plainName(segment.replace(/&/g, " AND "));
    if (companies.some((n) => (" " + named + " ").includes(" " + n + " "))) return true;
    if (/(?:\bat\b|@)\s+\S/i.test(segment)) return false;
    return (
      /\b(retired|owner|member|manager|partner|director|president|principal|founder|ceo)\b/i.test(segment) ||
      jobs.some((job) => str(job.job_title) && norm(segment).endsWith(" " + norm(str(job.job_title))))
    );
  });
  if (
    past ||
    /^(false|0|no|left|former|inactive|not at company)$/.test(norm(String(contact.contact_still_at_company_status))) ||
    jobs.some((j) => j.end_date || (j.current != null && j.current !== true) || former.test(str(j.job_title)))
  )
    return "former";
  if (!jobs.length) return "missing";
  return jobs.some((job) => businessNames(str(job.company_name)).some((n) => direct.includes(n)))
    ? "employer"
    : "linkedEmployer";
}

// Match only the person's filing to the person's own structured location.
// A portfolio street, business office, PO box or city alone cannot qualify.
function filedAddress(input: TraceInput, plan: Plan, location: Row) {
  const filed = personLocation(input, plan.short);
  if (!filed?.zip || !/^\d+\s+\S/.test(filed.street) || /\b(box|pmb|c o|care of|agent|mailbox)\b/.test(filed.street))
    return false;
  const address = str(location.street ?? location.street_address ?? location.address_line_1 ?? location.address);
  const postal = str(location.postal_code ?? location.zip_code ?? location.zip);
  const unit = str(location.address_line_2 ?? location.street_2 ?? location.unit);
  const state = norm(str(location.state));
  return (
    !!address &&
    street(address + " " + unit) === filed.street &&
    norm(str(location.city)) === filed.city &&
    (!state || state === filed.state || state === STATE_NAMES[filed.state.toUpperCase()]) &&
    /^\d{5}(-\d{4})?$/.test(postal) &&
    postal.slice(0, 5) === filed.zip
  );
}

function personId(row: Row, thin: boolean) {
  const id = obj(obj(row.meta).source_ids).person_id ?? (thin ? row.person_id : undefined);
  if (typeof id === "string" && /^\d{1,32}$/.test(id) && (row.person_id == null || row.person_id === id)) return id;
}

function decide(
  input: TraceInput,
  portfolio: Portfolio,
  plan: Plan | undefined,
  row: Row,
  thin: boolean,
  id?: string,
): Decision {
  if (!plan || intermediary.test(input.person?.title ?? "")) return reject("unsafe");
  if (former.test(input.person?.title ?? "")) return reject("former");
  if (!id) return reject("invalidId");
  const profile = obj(row.profile_data),
    contact = obj(row.contact_data),
    location = obj(profile.profile_address);
  if (isLeadOceanSuppressed(row)) return reject("suppressed");
  const masked = thin && !profile.profile_full_name;
  const evidence = nameEvidence(plan.name, str(profile.profile_full_name));
  const country = !!(location.country_code || location.country);
  if (masked) {
    const { first, last } = parts(plan.name),
      view = obj(row.meta).view;
    if (row.person_id !== id || (view != null && view !== "thin")) return reject("invalidId");
    if (
      (profile.profile_first_name != null && norm(str(profile.profile_first_name)) !== first) ||
      (profile.profile_last_name != null && norm(str(profile.profile_last_name)) !== last)
    )
      return reject("nameMismatch");
  } else if (evidence === "conflict") return reject("nameMismatch");
  const city = norm(str(location.city)),
    state = norm(str(location.state));
  // Match one complete place, never the city from one record and state
  // from another. Extra places are local evidence, not wider search terms.
  const places = (portfolio.officerPlaces ?? []).filter(
    (p) =>
      (p.source === "residence" || p.source === "business") &&
      /^[A-Z]{2}$/.test(p.state) &&
      STATE_NAMES[p.state] &&
      /^[\p{L} .'-]{2,55}$/u.test(p.city),
  );
  const agrees = (place: Plan["places"][number]) =>
    (!city || norm(place.city) === city) &&
    (!state || state === place.state.toLowerCase() || state === STATE_NAMES[place.state]);
  const matching = [...plan.places, ...places].filter(agrees);
  if (!us(location) || !matching.length) return reject("locationMismatch");
  const role = affiliation(input, portfolio, plan, profile, contact);
  if (role === "unsafe" || role === "former") return reject(role);
  const address = !masked && evidence === "full" && filedAddress(input, plan, location);
  const signals: Signal[] = [
    masked ? "maskedName" : evidence === "full" ? "fullName" : evidence === "partial" ? "partialName" : "weakName",
  ];
  if (city) signals.push("city");
  if (state) signals.push("state");
  if (country) signals.push("country");
  if (role !== "missing") signals.push(role);
  if (address) signals.push("filingAddress");

  // Without a reported state, only an independently verified residence can
  // supply the extra five points needed for a missing middle name. A firm's
  // own address cannot also act as independent residence evidence.
  const uniqueState = new Set(matching.map((p) => p.state)).size === 1;
  if (city && uniqueState && places.some((p) => agrees(p) && (state || p.source === "residence")))
    signals.push("officerPlace");
  const score = Math.min(
    100,
    signals.reduce((sum, key) => sum + weights[key], 0),
  );
  const probable = (reason: string): Decision => ({ confidence: "probable", reason, score, signals });
  if (!masked && evidence === "weak") return probable("weakName");
  if (
    !city ||
    (masked && !country) ||
    (!state && !address && (masked || role === "missing" || !country || !uniqueState))
  )
    return probable("weakLocation");
  if (role === "missing" && !address) return probable("weakAffiliation");
  if (!masked && score < 80) return probable("weakLocation");
  // A thin result can only qualify to request a full identity check. The
  // reveal must pass the same full-name and scoring rules independently.
  return {
    confidence: "confirmed",
    reason: masked ? "masked" : role !== "missing" ? "employer" : "address",
    score,
    signals,
  };
}

export function assessLeadOcean(
  input: TraceInput,
  portfolio: Portfolio,
  rows: unknown[],
  thin = false,
  need = { phone: true, email: true },
): { id?: string; decisions: Decision[]; selectedIndexes?: number[]; ambiguous?: boolean } {
  const plan = officerPlan(input, portfolio);
  const ids = new Set<string>(),
    blocked = new Set<string>();
  const candidates = rows.map((result) => {
    const row = obj(result),
      thinRow = thin || obj(row.meta).view === "thin",
      id = personId(row, thinRow),
      contact = obj(row.contact_data);
    const decision = decide(input, portfolio, plan, row, thinRow, id);
    if (id && decision.confidence === "confirmed") ids.add(id);
    if (id && decision.reason === "suppressed") blocked.add(id);
    const usable = (need.email && contact.has_email !== false) || (need.phone && contact.has_phone !== false);
    return { id, decision, usable };
  });
  // Resolve competing identities before checking which one has a contact.
  // Otherwise a missing field on a namesake could break a tie.
  let selected: string | undefined;
  const selectedIndexes: number[] = [];
  const decisions = candidates.map(({ id, decision, usable }, index) => {
    // A suppression on any copy vetoes retaining even a probable candidate.
    if (id && blocked.has(id)) return reject("suppressed");
    if (!id || decision.confidence !== "confirmed") return decision;
    if (ids.size > 1) return { ...decision, confidence: "probable" as const, reason: "ambiguous" };
    if (!usable) return reject("noFields");
    selected = id;
    selectedIndexes.push(index);
    return decision;
  });
  return {
    decisions,
    ...(selected ? { id: selected, selectedIndexes } : {}),
    ...(ids.size > 1 ? { ambiguous: true } : {}),
  };
}

export function matchLeadOcean(
  input: TraceInput,
  portfolio: Portfolio,
  rows: unknown[],
  thin = false,
  need = { phone: true, email: true },
): string | undefined {
  return assessLeadOcean(input, portfolio, rows, thin, need).id;
}

export function assessLeadOceanReveal(input: TraceInput, portfolio: Portfolio, id: string, person: unknown): Decision {
  const row = obj(person);
  if (!id || personId(row, false) !== id) return reject("invalidId");
  return decide(input, portfolio, officerPlan(input, portfolio), row, false, id);
}

const source = "LeadOcean";
// +1 includes countries outside the US. Exclude non-US, toll-free and
// premium-rate prefixes even on a US profile.
const excludedPrefix =
  /^(?:204|226|236|242|246|249|250|257|263|264|268|284|289|306|340|343|354|365|367|368|382|403|416|418|428|431|437|438|441|450|468|473|474|506|514|519|548|579|581|584|587|604|613|639|647|649|658|664|670|671|672|683|684|705|709|721|742|753|758|767|778|780|782|784|787|800|807|809|819|825|829|833|849|855|866|867|868|869|873|876|877|879|888|900|902|905|939|942)/;

export function leadOceanContacts(input: TraceInput, portfolio: Portfolio, id: string, person: unknown) {
  const phones: Phone[] = [],
    emails: Email[] = [];
  const plan = officerPlan(input, portfolio),
    row = obj(person),
    contact = obj(row.contact_data);
  if (!plan || assessLeadOceanReveal(input, portfolio, id, row).confidence !== "confirmed") return { phones, emails };
  const { first, last } = parts(plan.name);
  // A suppression wins even if the provider repeats the same contact point
  // in a different format without that flag.
  const addresses = list(contact.contact_emails),
    lines = list(contact.contact_phones);
  const badEmails = new Set(addresses.filter(flagged).map((item) => validEmail(str(item.email))));
  const badNumbers = new Set(lines.filter(flagged).map((item) => validPhone(str(item.phone))));
  for (const entry of addresses) {
    if (entry.type !== "work" || contact.has_email === false) continue;
    const email = validEmail(str(entry.email));
    if (!email || badEmails.has(email)) continue;
    const [local, domain] = email.split("@");
    const kind = mailbox(email, first + " " + last);
    if (!businessDomain(domain) || kind === "office" || (kind !== "named" && local !== first && local !== last))
      continue;
    if (!emails.some((x) => x.email === email)) emails.push({ email, source });
  }
  for (const entry of lines) {
    const type = norm(str(entry.type));
    if (
      contact.has_phone === false ||
      !us(entry) ||
      !/^(mobile|cell|cellular|direct|direct dial|direct line|work mobile)$/.test(type)
    )
      continue;
    const number = validPhone(str(entry.phone));
    if (number && !badNumbers.has(number) && !excludedPrefix.test(number) && !phones.some((x) => x.number === number))
      phones.push({ number, type: type.startsWith("direct") ? "unknown" : "mobile", source });
  }
  return { phones, emails };
}
