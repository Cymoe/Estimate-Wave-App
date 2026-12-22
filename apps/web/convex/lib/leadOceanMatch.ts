// LeadOcean person.v1. Link a filing locally; never use a name-only hit or
// trust a provider's "verified" label as permission to email or call.
import { brand } from "./freeDiscovery";
import { validEmail, validPhone } from "./individualProviders";
import { businessDomain, mailbox, type Portfolio } from "./investorDiscovery";
import { officerPlan } from "./officerSearch";
import { norm } from "./ownerSearch";
import { plainName, STATE_NAMES, type Email, type Phone, type TraceInput } from "./skipTrace";

type Row = Record<string, unknown>;
const obj = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const list = (v: unknown): Row[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const excluded =
  /\b(?:registered agent|service of process|attorney|counsel|former|previous|retired|assistant|deceased|tenant)\b/i;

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

function parts(name: string) {
  const tokens = norm(name).split(" ");
  const suffix = /^(jr|sr|ii|iii|iv)$/.test(tokens.at(-1)!) ? tokens.pop() : undefined;
  return { first: tokens.shift(), last: tokens.pop(), middle: tokens, suffix };
}

function sameName(expected: string, full: string) {
  const a = parts(expected),
    b = parts(full);
  if (!a.last || a.first !== b.first || a.last !== b.last || a.suffix !== b.suffix) return false;
  if (!a.middle.length || !b.middle.length) return true;
  return (
    a.middle.length === b.middle.length &&
    a.middle.every(
      (m, i) => m === b.middle[i] || (m[0] === b.middle[i][0] && (m.length === 1 || b.middle[i].length === 1)),
    )
  );
}

type Plan = NonNullable<ReturnType<typeof officerPlan>>;
function local(plan: Plan, location: Row) {
  const city = norm(str(location.city)),
    state = norm(str(location.state));
  if (!city || !state || !us(location)) return false;
  return plan.places.some(
    (p) => norm(p.city) === city && (state === p.state.toLowerCase() || state === STATE_NAMES[p.state]),
  );
}

function us(row: Row) {
  return [row.country_code, row.country].every(
    (v) => v == null || /^(us|usa|united states( of america)?)$/.test(norm(str(v))),
  );
}

function corroborated(input: TraceInput, portfolio: Portfolio, plan: Plan, person: Row, thin = false) {
  const { name } = plan;
  const profile = obj(person.profile_data),
    contact = obj(person.contact_data);
  const meta = obj(person.meta),
    location = obj(profile.profile_address);
  const id = obj(meta.source_ids).person_id ?? (thin ? person.person_id : undefined);
  if (typeof id !== "string" || !/^\d{1,32}$/.test(id) || (person.person_id != null && person.person_id !== id)) return;
  if (!local(plan, location)) return;
  // A masked search can select an ID for enrichment only. The enriched
  // record is always rechecked in full, including its name, before use.
  if (thin && !profile.profile_full_name) {
    if (
      person.person_id !== id ||
      (meta.view != null && meta.view !== "thin") ||
      !(location.country_code || location.country)
    )
      return;
    const { first, last } = parts(name);
    if (profile.profile_first_name != null && norm(str(profile.profile_first_name)) !== first) return;
    if (profile.profile_last_name != null && norm(str(profile.profile_last_name)) !== last) return;
  } else if (!sameName(name, str(profile.profile_full_name))) return;
  if (
    flagged(person) ||
    flagged(contact) ||
    flagged(profile) ||
    excluded.test(str(profile.profile_headline)) ||
    /^(false|0|no|left|former|inactive|not_at_company)$/i.test(String(contact.contact_still_at_company_status))
  )
    return;
  const companies = [input.company, input.person?.via, portfolio.alias, ...portfolio.peers]
    .map((s) => brand(s ?? ""))
    .filter((s) => s.length >= 4 && s !== plainName(name));
  if (
    !list(contact.contact_current_experiences).some(
      (job) =>
        !job.end_date &&
        (job.current == null || job.current === true) &&
        !excluded.test(str(job.job_title)) &&
        companies.includes(brand(str(job.company_name))),
    )
  )
    return;
  return id;
}

export function matchLeadOcean(
  input: TraceInput,
  portfolio: Portfolio,
  rows: unknown[],
  thin = false,
  need = { phone: true, email: true },
): string | undefined {
  const plan = officerPlan(input, portfolio);
  if (!plan) return;
  const ids = new Set<string>();
  let usable: string | undefined;
  for (const result of rows) {
    const row = obj(result),
      contact = obj(row.contact_data);
    const id = corroborated(input, portfolio, plan, row, thin);
    if (!id) continue;
    ids.add(id);
    if ((need.email && contact.has_email !== false) || (need.phone && contact.has_phone !== false)) usable = id;
  }
  return ids.size === 1 ? usable : undefined;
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
  if (!id || !plan || corroborated(input, portfolio, plan, row) !== id) return { phones, emails };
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
