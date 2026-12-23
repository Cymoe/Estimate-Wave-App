// Local attribution for a work mailbox. Never visit result URLs or guess a domain
// from a legal name. An officer can own a property through several entities.
import { brand, matchesBrand } from "./freeDiscovery";
import { businessDomain, type Page, type Portfolio } from "./investorDiscovery";
import { mentionsPlace, officerIdentity, officerPlan, sameOfficerName } from "./officerSearch";
import { norm } from "./ownerSearch";
import type { Person, TraceInput } from "./skipTrace";

export type WorkIdentity = {
  domain: string;
  company: string;
  profileUrl?: string;
  person: string;
};

const ineligible =
  /\b(?:agent|counsel|attorney|service of process|registered office|nominee|assistant|organizer|incorporator|trustee|deceased|retired|tenant|former(?:ly)?|previous(?:ly)?|past|resigned|inactive|ex|obituary)\b/i;

function eligible(person?: Person) {
  if (!person || ineligible.test(person.title ?? "") || ineligible.test(person.name)) return;
  const who = officerIdentity(person);
  if (who && [who.first, who.last].every((part) => /[a-z]{2}/.test(norm(part)))) return who;
}

export function workName(person?: Person) {
  const who = eligible(person);
  if (who) return { first: who.first, last: who.last };
}

export function qualifiedOfficer(person?: Person): boolean {
  return !!eligible(person);
}

// Only direct HTTPS profile results, never a search page, company page,
// redirect, arbitrary link embedded in a bio or unverified URL from a provider.
function profile(url: string, who: { first: string; last: string }) {
  const slug = url.match(/^https:\/\/(?:www\.)?linkedin\.com\/in\/([a-z\d][a-z\d-]{2,99})\/?(?:\?[^#\s]*)?$/i)?.[1];
  if (!slug) return;
  // A vanity handle or a contradictory name leaves the domain-only search.
  const handle = slug.toLowerCase().replaceAll("-", "");
  if ([who.first, who.last].every((part) => handle.includes(norm(part).replaceAll(" ", ""))))
    return "https://www.linkedin.com/in/" + slug.toLowerCase();
}

const role =
  "(?:owner|managing member|member|managing partner|general partner|partner|principal|founder|president|director|ceo|chief executive officer|manager)";
const connector = "(?:of |at |for |with )?";
const entityEnd = "(?: llc| inc| lp| llp| ltd| co| corp)?";
const clean = (text: string) => norm(text.replace(/https?:\/\/\S+|\S+@\S+/gi, " "));
const has = (words: string, term: string) => (" " + words + " ").includes(" " + term + " ");

// Only recorded company links can establish affiliation. A sign at the
// property could belong to a tenant. An employer on a namesake's profile
// must independently link that person back to a known company in one bio.
function businesses(input: TraceInput, portfolio: Portfolio, clues: string[]) {
  const known = new Map<string, string>(),
    possible = new Map<string, string>();
  function add(names: (string | undefined)[], target: Map<string, string>) {
    for (const value of names) {
      if (!value || value.length > 150 || /[@:\r\n]/.test(value)) continue;
      for (const company of value.split(/\b(?:d[./ ]*b[./ ]*a|doing business as)\b/i)) {
        if (company.includes("/")) continue;
        const key = norm(brand(company));
        if (key.length < 4 || /^(unknown|real estate|properties|investments|holdings|management|company)$/.test(key))
          continue;
        if (!known.has(key)) target.set(key, company.trim());
      }
    }
  }
  add([input.company, input.person?.via, ...portfolio.peers, ...(portfolio.aliases ?? [])], known);
  add([portfolio.alias, ...clues], possible);
  return { known, companies: new Map([...known, ...possible]) };
}

// The name and all keys are normalized to alphanumerics and spaces.
// Bind both roles to the same officer for a tentative employer. Separate
// mentions of two businesses in a directory are insufficient.
function supportsBusiness(
  line: string,
  name: string,
  key: string,
  known: Map<string, string>,
  boundary: string,
  linkedin: boolean,
) {
  const byline = `(?:${name} (?:is (?:the )?)?${role}(?: (?:and )?${role})?|${role} ${name})`;
  const prefix = `\\b${byline} ${connector}`;
  if (known.has(key))
    return new RegExp(prefix + key + boundary).test(line) || (!linkedin && new RegExp(`^${byline}$`).test(line));
  const both = `${entityEnd} and ${role} ${connector}`;
  return [...known.keys()].some((anchor) =>
    new RegExp(prefix + `(?:${key}${both}${anchor}|${anchor}${both}${key})` + boundary).test(line),
  );
}

export function resolveWorkIdentity(
  input: TraceInput,
  portfolio: Portfolio,
  pages: Page[],
  employerClues: string[] = [],
): WorkIdentity | undefined {
  const who = eligible(input.person);
  const plan = officerPlan(input, portfolio);
  if (!input.person || !who || !plan) return;
  const { known, companies } = businesses(input, portfolio, employerClues);
  if (!known.size) return;
  const sites = new Map<string, WorkIdentity>();
  const profiles = new Map<string, Set<string>>();
  const places = [...plan.places, ...(portfolio.officerPlaces ?? [])];
  const areas = places
    .map(({ city }) => norm(city))
    .filter(Boolean)
    .join("|");
  const boundary = entityEnd + "(?=$| (?:linkedin|and|in|based|" + areas + ")\\b)";
  for (const page of pages) {
    let url: URL;
    try {
      url = new URL(page.url);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port) continue;
    const linkedin = profile(page.url, who);
    const domain = url.hostname.replace(/^www\./, "");
    if (
      !linkedin &&
      (!businessDomain(domain) || /^(protonmail|proton|fastmail|gmx|ymail|me|pm|msn|zoho)\./.test(domain))
    )
      continue;
    const title = clean(page.title.slice(0, 200));
    if (ineligible.test(title) || (linkedin && !sameOfficerName(who, title))) continue;
    for (const part of page.text.slice(0, 4000).split(/\n\s*\n|…|\.{3}/)) {
      if (part.length > 850 || ineligible.test(part)) continue;
      const body = clean(part);
      const words = title + " " + body;
      if (!mentionsPlace(words, places)) continue;
      for (const [key, company] of companies) {
        if (!has(words, key) || [norm(who.short), norm(who.name)].includes(key)) continue;
        if (!linkedin && (!has(title, key) || !(matchesBrand(domain, company) || portfolio.domains.includes(domain))))
          continue;
        const supported = [body, title].some((line) => {
          const name = sameOfficerName(who, line);
          return name && supportsBusiness(line, name, key, known, boundary, !!linkedin);
        });
        if (!supported) continue;
        if (linkedin) {
          const urls = profiles.get(key) ?? new Set<string>();
          urls.add(linkedin);
          profiles.set(key, urls);
        } else {
          sites.set(domain + "|" + key, {
            domain,
            company,
            person: input.person.name,
          });
        }
      }
    }
  }
  if (sites.size !== 1) return;
  const [identity] = sites.values();
  const urls = profiles.get(norm(brand(identity.company)));
  if (urls?.size === 1) [identity.profileUrl] = urls;
  return identity;
}
