// Treg's :free variant admits sponsored capacity or zero-priced providers only.
// Never strip the suffix, follow a redirect, retry, or buy verification as an add-on.
// https://treg.to/skill.md  https://treg.to/routing.md
import type { Email, Person, Phone } from "./skipTrace";

type Route = "companies.enrich" | "companies.search" | "people.search" | "people.email.find" | "people.email.verify" | "people.phone.find";
type Row = Record<string, unknown>;
const row = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown) => typeof x === "string" ? x.trim() : "";
const rows = (x: unknown) => Array.isArray(x) ? x.filter(row) : [];
const origin = "https://treg.to/call/treg.";

export async function free(token: string, route: Route, input: Row, request: typeof fetch): Promise<Row | undefined> {
  if (!token.trim()) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await request(origin + route + ":free", {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: {
        "Content-Type": "application/json", "X-Treg-Token": token.trim(), "X-Treg-Route-Max-Cost": "0",
        "X-Treg-Route-Strict-Filters": "1",
        ...(route === "people.email.find" ? { "X-Treg-Route-Domain-Match": "strict" } : {}),
      },
      body: JSON.stringify(input),
    });
    const h = response.headers;
    // The charge header is authoritative. Its absence can mean a connected paid key.
    if (response.status !== 200 || response.redirected || h.get("X-Treg-Cost-Micro") !== "0" ||
        h.has("X-Treg-Served-Via") || h.has("X-Treg-Error") || h.has("X-Treg-Ignored-Filters") ||
        h.get("X-Treg-Result-State") === "empty" || h.get("X-Treg-Route-Incomplete") === "true") return;
    const answer: unknown = await response.json();
    if (!row(answer) || !row(answer.output) || !row(answer._treg)) return;
    const meta = answer._treg;
    const provider = h.get("X-Treg-Served-By");
    if (!provider || meta.served_by !== provider || meta.charged_micro !== 0 ||
        meta.outcome !== "hit" || meta.incomplete || (Array.isArray(meta.ignored_filters) && meta.ignored_filters.length)) return;
    if (route === "people.email.find" && meta.domain_match !== true) return;
    return answer.output;
  } catch {
    // A refused, timed-out, or malformed lookup contributes no data. No token or raw response in the ledger.
    return;
  } finally {
    clearTimeout(timeout);
  }
}

const key = (s: unknown) => str(s).toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ");
const personName = (s: string) => s.length <= 100 && /^\p{L}[\p{L}.'’-]*(?: +\p{L}[\p{L}.'’-]*)+$/u.test(s)
  && !/\b(?:llc|inc|ltd|company|corp|unknown|redacted)\b/i.test(s);
function domainOf(value: unknown): string | undefined {
  const name = str(value).toLowerCase().replace(/^www\./, "");
  if (name.length > 253 || !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/.test(name)) return;
  if (/(^|\.)(gmail|yahoo|outlook|hotmail|icloud|aol|linkedin|facebook|instagram|yelp|google|wixsite|wordpress)\.com$/.test(name)) return;
  return name;
}
function website(value: unknown) {
  try {
    const url = new URL(str(value));
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password && !url.port) return domainOf(url.hostname);
  } catch {
    return domainOf(value);
  }
}
const us = (x: unknown) => /^(?:us|usa|united states(?: of america)?)$/.test(key(x));

// Company search returns provider-native rows. Require exact legal name and headquarters,
// and never infer the site from email, a profile URL, or a near match in another town.
export async function tregDomain(token: string, company: string, city: string, state: string, fetchFn = fetch): Promise<string | undefined> {
  if (!key(company) || !key(city) || !/^[A-Z]{2}$/i.test(state)) return;
  const result = await free(token, "companies.search", { name: company, city, state, country: "US", limit: 3 }, fetchFn);
  const domains = new Set<string>();
  for (const r of rows(result?.companies)) {
    const place = row(r.location) ? r.location : r;
    if (key(r.name) !== key(company) || key(place.city) !== key(city) || key(place.state) !== key(state) ||
        (place.country && !us(place.country)) || (r.country && !us(r.country))) continue;
    const domain = domainOf(r.domain) ?? website(r.website);
    if (!domain || (r.domain && domainOf(r.domain) !== domain) || (r.website && website(r.website) !== domain)) return;
    domains.add(domain);
  }
  return domains.size === 1 ? [...domains][0] : undefined;
}

const titles = ["Owner", "Co-Owner", "Managing Member", "Managing Partner", "General Partner", "President", "CEO", "Chief Executive Officer"];
export async function tregPerson(token: string, domain: string, fetchFn = fetch): Promise<Person | undefined> {
  const company = domainOf(domain);
  if (!company) return;
  const result = await free(token, "people.search", { company_domain: company, title: titles, country: "US", limit: 3 }, fetchFn);
  let match: Person | undefined;
  for (const r of rows(result?.people)) {
    const name = str(r.name ?? r.full_name);
    const title = str(r.title);
    const country = r.country ?? str(r.location).split(",").at(-1);
    if (domainOf(r.company_domain) === company && us(country) && personName(name) && titles.some((t) => key(t) === key(title))) {
      if (match && key(match.name) !== key(name)) return;
      match = { name, title, source: "treg" };
    }
  }
  return match;
}

export async function tregEmailCandidate(token: string, domain: string, fullName: string, fetchFn = fetch): Promise<Email | undefined> {
  const company = domainOf(domain);
  if (!company || !personName(fullName)) return;
  const result = await free(token, "people.email.find", { domain: company, full_name: fullName }, fetchFn);
  const email = str(result?.email).toLowerCase();
  const [local, host] = email.split("@");
  if (!/^[a-z\d!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z\d!#$%&'*+/=?^_`{|}~-]+)*@[^@]+$/.test(email) ||
      host !== company || local.length > 64 || /^(info|contact|support|admin|sales|office|hello|noreply)$/.test(local)) return;
  return { email, source: "treg" };
}

export async function tregEmail(token: string, domain: string, fullName: string, fetchFn = fetch): Promise<Email | undefined> {
  const candidate = await tregEmailCandidate(token, domain, fullName, fetchFn);
  if (!candidate) return;
  const { email } = candidate;
  const check = await free(token, "people.email.verify", { email }, fetchFn);
  if (check?.valid === true && /^(valid|deliverable)$/i.test(str(check.status))) return { email, verified: true, source: "treg" };
}

export async function tregPhone(token: string, domain: string, fullName: string, fetchFn = fetch): Promise<Phone | undefined> {
  const company = domainOf(domain);
  if (!company || !personName(fullName)) return;
  const result = await free(token, "people.phone.find", { domain: company, full_name: fullName }, fetchFn);
  const raw = str(result?.phone);
  if (!/^\+?[\d ().-]+$/.test(raw) || (raw.startsWith("+") && !raw.startsWith("+1"))) return;
  const number = raw.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(number) || !result || result.valid === false || result.verified === false) return;
  // A phone finder is not a line or DNC check. Leave verification to the normal Outreach steps.
  return { number, type: "unknown", source: "treg", ...(result.dnc === true ? { dnc: true } : {}),
    ...(result.litigator === true || result.tcpa === true ? { litigator: true } : {}) };
}
