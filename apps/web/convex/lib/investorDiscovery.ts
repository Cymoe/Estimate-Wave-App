// Public search results are evidence only. Never open a result URL or include
// a street, parcel, phone, or mailbox in a query.
import { brand, matchesBrand } from "./freeDiscovery";
import { ownerMatch, searchIdentity, street } from "./ownerSearch";
import { validEmail, validPhone } from "./individualProviders";
import { plainName, splitName, STATE_NAMES, type TraceInput } from "./skipTrace";

export type Page = { url: string; title: string; text: string };
export type Report = Record<string, number>;
export function note(stats: Report | undefined, key: string, n = 1) {
  if (stats && n > 0) stats[key] = (stats[key] ?? 0) + n;
}
// Corroboration for the local identity check only. Never send these
// locations, or any record used to derive them, to search providers.
export type OfficerPlace = { city: string; state: string; source: "residence" | "business" };
export type Portfolio = {
  city: string;
  county: string;
  alias?: string;
  aliases?: string[];
  officerPlaces?: OfficerPlace[];
  peers: string[];
  streets: string[];
  domains: string[];
};
export function personLocation(input: TraceInput, name: string) {
  // State filings use "street, city, TX, ZIP". The roll omits the ZIP.
  const raw = input.person?.address?.trim();
  const m = raw?.match(/^(.+?),\s*([\p{L} .’'-]+),?\s+([A-Z]{2})(?:,?\s+(\d{5})(?:-\d{4})?)?$/iu);
  if (!m || /\bP\.?\s*O\.?\s*BOX\b/i.test(m[1])) return;
  return searchIdentity({ name, mailing: { address: m[1], city: m[2].trim(), state: m[3], zip: m[4] } }, "person");
}
const whole = (s: string, t: string) => !!t && (" " + s + " ").includes(" " + t + " ");
const digits = /(?:\+?1[ .-]?)?\(?[2-9]\d{2}\)?[ .-][2-9]\d{2}[ .-]\d{4}\b/g;
const excluded = /\b(?:fax|facsimile|previous|former|obituary|deceased|relatives?|do not call|dnc|litigator|opted out)\b/i;
export function businessDomain(domain: string) {
  return (
    /^[a-z0-9][a-z0-9-]*\.[a-z]{2,16}$/.test(domain) &&
    !/^(gmail|hotmail|aol|mail|msn|att|icloud|live|sbcglobal|yahoo|outlook|google|facebook|linkedin|instagram|yelp|bizapedia|opencorporates|zillow|wordpress|wixsite)\./.test(
      domain,
    )
  );
}
export function mailbox(email: string, name?: string) {
  const local = email.split("@")[0].toLowerCase().replace(/[._-]/g, "");
  if (/^(office|leasing|rentals|management|info|contact|inquiries|hello|properties|propertymanagement)$/.test(local))
    return "office";
  const { first, last } = splitName(name ?? "", "person");
  if (!first || !last || last.length < 2) return;
  const f = first.toLowerCase(),
    l = last.toLowerCase();
  if ([f + l, f[0] + l, l + f, l + f[0]].includes(local)) return "named";
}
export function evidence(input: TraceInput, portfolio: Portfolio, name: string | undefined, pages: Page[], stats?: Report) {
  const company = brand(input.company ?? "");
  const key = plainName(name);
  const location = name && personLocation(input, name);
  const contacts: { number?: string; email?: string; source: string }[] = [];
  const places = [
    [input.mailing.city, input.mailing.state],
    [portfolio.city, "TX"],
  ];
  const sites = new Set<string>();
  if (location) {
    const found = ownerMatch(
      location,
      pages.filter((p) => p.url.startsWith("https://") && !/tdlr\.texas\.gov\//i.test(p.url)),
    );
    if (found.phone || found.email) contacts.push({ source: "officer-address", number: found.phone, email: found.email });
  }
  for (const page of pages) {
    let url: URL;
    try {
      url = new URL(page.url);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.port || url.username || url.password) continue;
    const host = url.hostname.replace(/^www\./, "");
    const data = page.text.slice(0, 4000);
    const words = plainName((page.title + " " + data).replace(/\S+@\S+|https?:\/\/\S+/g, " "));
    const town = places.some(
      ([city, state]) =>
        city &&
        state &&
        [state, STATE_NAMES[state.toUpperCase()]].some((st) => st && whole(words, plainName(city + " " + st))),
    );
    const exact = company.length >= 4 && whole(words, company);
    const officer = !!name && whole(words, key);
    const alias = portfolio.alias && whole(words, brand(portfolio.alias));
    const linked = portfolio.peers.some((p) => whole(words, brand(p)));
    const atAddress = location && whole(street(data), location.street);
    const source = host === "tdlr.texas.gov" ? "tdlr" : host === "business.midlandtxchamber.com" ? "chamber" : "business";
    if (source === "tdlr") {
      // Never use the architect, tenant, consultant or RAS contact.
      if (!/^\/tabs\/(projects|search\/project|search\/print)\//i.test(url.pathname)) continue;
      const owner = data.match(/owner name\s*:\s*([^\n]{2,120}?)(?=\s*owner address|\n)/i);
      const number = data.match(/owner phone\s*:\s*([+()\d. -]{10,24})/i)?.[1];
      const site = portfolio.streets.some((s) => s.length >= 6 && whole(street(data), street(s)));
      if (owner && brand(owner[1]) === company && (site || town) && number && validPhone(number.trim()))
        contacts.push({ source, number: validPhone(number.trim()) });
      continue;
    }
    if (source === "chamber") {
      if (
        !url.pathname.startsWith("/list/member/") ||
        brand(page.title.split("|")[0]) !== company ||
        portfolio.county !== "Midland"
      )
        continue;
    } else {
      // A public biography needs the full officer name plus a business link
      // and location. A directory name alone never identifies a person.
      if (!officer || (!exact && !alias && !linked) || (!town && !atAddress) || excluded.test(data)) continue;
      if (!/\b(owner|member|president|partner|founder|principal|broker|director|manager|ceo)\b/i.test(data)) continue;
      if (
        exact &&
        businessDomain(host) &&
        whole(plainName(page.title), company) &&
        (matchesBrand(host, company) || portfolio.domains.includes(host))
      )
        sites.add(host);
    }
    const namedOnly = source === "business" && !exact && !alias;
    for (const line of data.split(/[\r\n]+/)) {
      if (line.length > 440 || excluded.test(line)) continue;
      for (const e of line.match(/[\w.+%'-]+@[\w.-]+\.[a-z]{2,63}/gi) ?? []) {
        const email = validEmail(e),
          kind = email && mailbox(email, name);
        if (email && kind && (kind === "named" || (!namedOnly && email.endsWith("@" + host) && businessDomain(host))))
          contacts.push({ source, email });
      }
      if (namedOnly && !whole(plainName(line), key)) continue;
      if (source === "business" && !/\b(?:office|phone|tel|direct|main|contact|mobile|call)\b/i.test(line)) continue;
      for (const number of line.match(digits) ?? [])
        if (validPhone(number)) contacts.push({ source, number: validPhone(number) });
    }
  }
  if (pages.length && !contacts.length && !sites.size) note(stats, "noCorroboration");
  return { contacts, domain: sites.size === 1 ? [...sites][0] : undefined };
}

// Additional office formats on an already authenticated first-party site.
// Prefer labeled office lines, then a single standalone formatted number.
export function officeLines(pages: Page[], domain: string) {
  const preferred = new Set<string>(),
    other = new Set<string>();
  for (const p of pages) {
    let u: URL;
    try {
      u = new URL(p.url);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" || u.hostname.replace(/^www\./, "") !== domain || u.port || u.username || u.password)
      continue;
    for (const line of p.text.split(/[\r\n]+/)) {
      if (excluded.test(line) || line.length > 140) continue;
      const hits = line.match(digits) ?? [];
      if (hits.length !== 1) continue;
      const n = validPhone(hits[0]);
      if (!n) continue;
      if (/\b(?:office|main|leasing|reception|rentals)\b/i.test(line)) preferred.add(n);
      else if (line.replace(hits[0], "").trim().length === 0) other.add(n);
    }
  }
  return preferred.size ? [...preferred] : other.size === 1 ? [...other] : [];
}
