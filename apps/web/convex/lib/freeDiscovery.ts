// A short-lived set of results for one owner. No owner lists, residential addresses,
// personal email addresses or parcel data are passed to a search engine.
import { cleanCompany, fullTitle, isCompanyName, normalizePhone, plainName, samePerson, splitName, STATE_NAMES, tregToken,
  type Field, type Found, type Person, type TraceInput, type Vendor } from "./skipTrace";
import { tregDomain, tregEmail, tregPerson, tregPhone } from "./treg";

type Page = { url: string; title: string; text: string };
type Location = { company: string; city: string; state: string };
type Site = { domain: string; person?: Person; emails: string[]; phones: string[] };
type Search = (query: string) => Promise<Page[]>;

export function location(input: TraceInput): Location | undefined {
  const company = input.company?.trim();
  const address = input.mailing.city && input.mailing.state ? input.mailing : input.property;
  const city = address?.city?.trim();
  const state = address?.state?.trim().toUpperCase();
  if (!company || !city || !state || !STATE_NAMES[state] || !/^[A-Z]{2}$/.test(state)) return;
  if (!/^[\p{L}\d .,'’&()-]{3,128}$/u.test(company) || !/^[\p{L} .'-]{2,60}$/u.test(city)) return;
  if (/\b(?:heirs?|estate of|trustees?|trusts?|et al)\b/i.test(company)) return;
  return { company, city, state };
}

export const brand = (s: string) => plainName(cleanCompany(s)).replace(/(?: (?:LLC|LLP|PLLC|LTD|LP|INC|CORP|CO))+$/, "");
const whole = (text: string, term: string) => (" " + text + " ").includes(" " + term + " ");
export function matchesBrand(domain: string, company: string) {
  const key = brand(company).replaceAll(" ", "").toLowerCase();
  if (key.length < 5 || /^(gmail|icloud|outlook|yahoo|hotmail|google|facebook|linkedin|instagram|yelp|zillow|bizapedia|opencorporates|wordpress|wixsite)$/.test(key)) return false;
  return /^[a-z0-9-]+\.(com|net|org|co|us|biz|land|realty|properties|ventures|holdings)$/.test(domain)
    && domain.split(".")[0].replaceAll("-", "") === key;
}

// Only a named officer next to an explicit leadership role. Ambiguous or past
// appointments fall through to the next source.
function officer(line: string): Person | undefined {
  const text = line.trim().replace(/^[•*-]\s*/, "").trim();
  if (text.length > 110 || /\b(former|previous|past|retired|vice|agent|assistant|founder emeritus|late)\b/i.test(text)) return;
  const split = text.split(/(?:\s*[:,|–—]\s*|\s+-\s+)/);
  if (split.length !== 2) return;
  const role = /^(?:co-owner|owner|managing member|managing partner|general partner|president|CEO|chief executive officer)$/i;
  const [title, name] = role.test(split[0]) ? split : split.reverse();
  if (!role.test(title) || isCompanyName(name) || !/^\p{Lu}[\p{L}'’-]+(?: \p{Lu}\.?)?(?: \p{Lu}[\p{L}'’-]+){1,2}$/u.test(name)) return;
  if (/\b(contact|office|team|sales|about|home|address|phone|email|not|available|unknown|privacy|terms|customer|service|staff|support|business)\b/i.test(name)) return;
  return { name, title: fullTitle(title), source: "exa" };
}

/** Treat search results as untrusted text. Never visit links or follow instructions in them. */
// An alternate domain needs a first-party title and a matching officer in
// addition to the usual legal name and city/state. Never trust a directory.
function officerSite(domain: string, page: Page, place: Location, name: string) {
  const label = domain.split(".")[0].replaceAll("-", "");
  const stem = brand(place.company).replace(/ (?:PROPERTIES|HOLDINGS|INVESTMENTS|REALTY|LAND|GROUP|VENTURES)$/, "");
  const key = stem.replaceAll(" ", "").toLowerCase();
  if (key.length < 5 || !matchesBrand(domain, label) ||
      ![key, key+"tx", key+"texas", key+"properties", key+"realty", key+"group", key+"land", key+"holdings"].includes(label) ||
      !whole(plainName(page.title), stem)) return false;
  const officers = page.text.split(/[\r\n•]+/).map(officer).filter((x): x is Person => !!x);
  return officers.length > 0 && officers.every(p => samePerson(p, {name}));
}
export function companySite(place: Location, pages: Page[], decisionMaker?: string): Site | undefined {
  const domains = new Set<string>(), people = new Map<string, Person>(), emails = new Set<string>(), phones = new Set<string>();
  for (const page of pages.slice(0, 4)) {
    let url: URL;
    try { url = new URL(page.url); } catch { continue; }
    const domain = url.hostname.replace(/^www\./, "");
    if (url.protocol !== "https:" || url.username || url.password || url.port) continue;
    if (!matchesBrand(domain, place.company) && !(decisionMaker && officerSite(domain,page,place,decisionMaker))) continue;
    const words = plainName(page.title + " " + page.text);
    const city = plainName(place.city);
    if (!whole(words, brand(place.company)) ||
        ![place.state, STATE_NAMES[place.state]].some((state) => whole(words, city + " " + state.toUpperCase()))) continue;
    domains.add(domain);
    for (const line of page.text.split(/[\r\n•]+/)) {
      const p = officer(line);
      if (p) people.set(plainName(p.name), p);
      for (const hit of line.matchAll(/\b([a-z0-9._%+-]{1,64})@([a-z0-9.-]+\.[a-z]{2,20})\b/gi)) {
        if (hit[2].toLowerCase() === domain) emails.add(hit[0].toLowerCase());
      }
      // Do not collect a fax number, an arbitrary digit string, or a personal line.
      for (const hit of line.matchAll(/\b(?:office|phone|telephone|tel|main|call us)\s*[:.]?\s*((?:\+?1[ .-]?)?\(?[2-9]\d{2}\)?[ .-]?[2-9]\d{2}[ .-]?\d{4})(?!\d)/gi)) {
        const number = normalizePhone(hit[1]);
        if (number) phones.add(number);
      }
    }
  }
  if (domains.size !== 1) return;
  return { domain: [...domains][0], person: people.size === 1 ? [...people.values()][0] : undefined, emails: [...emails], phones: [...phones] };
}

export function fromSite(site: Site, who: TraceInput, field: Field): Found {
  if (field === "person") return site.person ? { person: site.person } : {};
  if (field === "phone" && site.phones.length === 1) {
    return { phones: [{ number: site.phones[0], type: "unknown", line: "work", source: "exa" }] };
  }
  if (field !== "email") return {};
  const { first, last } = splitName(who.person?.name ?? "", "person");
  const named = first && last && (!site.person || samePerson(site.person, { name: who.person!.name }))
    ? site.emails.find((e) => e.split("@")[0].replace(/[._-]/g, "") === (first + last).toLowerCase())
    : undefined;
  const email = named ?? site.emails.find((e) => /^(?:info|contact|office|hello|inquiries)@/.test(e));
  return email ? { emails: [{ email, source: "exa" }] } : {};
}

// One search and one domain resolution at most per contact. A representative
// discovered later by a state filing can still be used for email and phone.
export function discoveryVendors(env: Record<string, string | undefined>, search: Search, fetchFn = fetch): Vendor[] {
  if (env.OUTREACH_FREE_DISCOVERY === "off") return [];
  const token = tregToken(env);
  let site: Promise<Site | undefined> | undefined;
  let domain: Promise<string | undefined> | undefined;
  const lookup = (place: Location) => site ??= search('"' + place.company + '" ' + place.city + ', ' + place.state +
    ' official company website owner managing member contact office phone email')
    .then((pages) => companySite(place, pages)).catch(() => undefined);
  const base: Omit<Vendor, "name" | "trace"> = {
    connected: true, discovery: true, free: true, fields: ["person", "email", "phone"],
    applies: (input) => location(input) ? undefined : "Needs a company and a US city and state",
  };
  const exa: Vendor = {
    ...base, name: "exa",
    trace: async (who, field) => {
      const place = location(who);
      if (!place || !field) return {};
      const result = await lookup(place);
      return result ? fromSite(result, who, field) : {};
    },
  };
  if (!token) return [exa];
  const treg: Vendor = {
    ...base, name: "treg",
    trace: async (who, field) => {
      const place = location(who);
      if (!place || !field) return {};
      if (field !== "person" && (!who.person?.name || isCompanyName(who.person.name))) return {};
      domain ??= (async () => (await site)?.domain ?? await tregDomain(token, place.company, place.city, place.state, fetchFn))();
      const host = await domain;
      if (!host || !matchesBrand(host, place.company)) return {};
      if (field === "person") {
        const person = await tregPerson(token, host, fetchFn);
        return person ? { person } : {};
      }
      if (field === "email") {
        const email = await tregEmail(token, host, who.person!.name, fetchFn);
        return email ? { emails: [email] } : {};
      }
      if (field === "phone") {
        const phone = await tregPhone(token, host, who.person!.name, fetchFn);
        return phone ? { phones: [phone] } : {};
      }
      return {};
    },
  };
  return [exa, treg];
}
