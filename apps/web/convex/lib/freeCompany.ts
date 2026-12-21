// Only fixed, zero-cost discovery routes and the free email waterfall. A blocked allowance delays that route,
// never the rest of today's owners and never by switching to a paid endpoint.
import { brand, companySite, fromSite, location, matchesBrand } from "./freeDiscovery";
import { checkTreg, type Check } from "./freeEmail";
import { free, tregDomain, tregPerson, tregEmailCandidate, tregPhone } from "./treg";
import { validEmail, validPhone } from "./individualProviders";
import { isCompanyName, samePerson, normalizePhone, phoneType, plainName, STATE_NAMES, type Email, type Phone, type TraceInput } from "./skipTrace";

type Direct = "hunter.domain-finder" | "crustdata.companies.identify" | "quickenrich.people.search" | "hlrlookup.people.phone.validate";
type Row = Record<string, unknown>;
const record = (x: unknown): Row => x != null && typeof x === "object" && !Array.isArray(x) ? x as Row : {};
const rows = (x: unknown) => Array.isArray(x) ? x.map(record) : [];
const str = (x: unknown) => typeof x === "string" ? x.trim() : "";
type Place = NonNullable<ReturnType<typeof location>>;

async function direct(token: string, id: Direct, data: Row, request: typeof fetch): Promise<unknown> {
  const url = new URL("https://treg.to/call/" + id + ":free");
  const get = id === "hunter.domain-finder";
  if (get) for (const [key, value] of Object.entries(data)) url.searchParams.set(key, String(value));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await request(url.href, {
      method: get ? "GET" : "POST", credentials: "omit", redirect: "error", signal: controller.signal,
      headers: { "X-Treg-Token": token, "X-Treg-Route-Max-Cost": "0", "Content-Type": "application/json" },
      ...(get ? {} : { body: JSON.stringify(data) }),
    });
    if (res.status !== 200 || res.redirected || res.headers.get("X-Treg-Cost-Micro") !== "0" ||
        res.headers.has("X-Treg-Error") || res.headers.has("X-Treg-Served-Via")) return;
    return await res.json();
  } catch { return; } finally { clearTimeout(timer); }
}

const sameBrand = (place: Place, name: unknown) => brand(str(name)) === brand(place.company);
const hostOf = (x: unknown) => str(x).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
const unique = (hosts: string[]) => new Set(hosts).size === 1 ? hosts[0] : undefined;
function samePlace(p: Place, city: unknown, state: unknown) {
  return plainName(str(city)) === plainName(p.city) && [p.state, STATE_NAMES[p.state].toUpperCase()].includes(plainName(str(state)));
}

async function website(token: string, place: Place, request: typeof fetch) {
  const hunter = record(await direct(token, "hunter.domain-finder", { company: place.company, limit: 3, perfect_match: true }, request));
  const found = unique(rows(hunter.data).filter(r => sameBrand(place, r.company_name)).map(r => hostOf(r.domain)));
  if (found && matchesBrand(found, place.company)) return found;
  const crust = await direct(token, "crustdata.companies.identify", { names: [place.company] }, request);
  const hosts = rows(crust).flatMap(r => rows(r.matches)).filter(r => typeof r.confidence_score === "number" && r.confidence_score >= 0.95)
    .map(r => record(record(r.company_data).basic_info)).filter(r => sameBrand(place, r.name)).map(r => hostOf(r.primary_domain));
  const candidate = unique(hosts);
  if (candidate && matchesBrand(candidate, place.company)) return candidate;
}

// No employee's private data or availability flag is used as a company contact.
const office = (raw: unknown, source: string): Phone | undefined => {
  const number = normalizePhone(str(raw));
  if (number && /^[2-9]\d{2}[2-9]\d{6}$/.test(number) && /^\+?[\d ().-]+$/.test(str(raw)))
    return { number, line: "work", type: "unknown", source };
};
function inbox(host: string, values: unknown[], who: TraceInput, source: string) {
  const emails = values.map(v => str(v).toLowerCase()).filter(e => /^[a-z0-9][a-z0-9._-]{0,63}@[^@]+$/.test(e) && e.split("@")[1] === host);
  const hit = fromSite({ domain: host, emails, phones: [] }, who, "email").emails?.[0];
  if (hit) return { ...hit, source };
}

export type CompanyRequest = {
  input: TraceInput; token?: string; needPhone: boolean; needEmail: boolean;
  phone?: Phone; email?: Email; blocked: string[];
  byField?: boolean;
  otherEmails?: Email[];
  otherPhones?: Phone[];
  acceptPhone?: (number:string) => Promise<boolean>;
  verify?: (email:string, send:typeof fetch) => Promise<Check>;
  search: (q: string) => Promise<Array<{ title: string; text: string; url: string }>>;
};
export async function freeCompany(job: CompanyRequest, fetchFn = fetch) {
  const { input, token, needPhone, needEmail } = job;
  let phone: Phone | undefined, email: Email | undefined, pending: Email | undefined;
  let verifier: Check["provider"];
  let usedName = false;
  let person = input.person;
  const place = location(input);
  const blocked = new Set(job.blocked), limited = new Set<string>();
  let unavailable = false;
  // Treg enforces the shared daily allowance. Stop asking an exhausted
  // route for this round, even if other routes are still usable.
  const request: typeof fetch = async (url, options) => {
    const route = String(url).split("/call/")[1]?.split(":")[0];
    if (!route || !String(url).startsWith("https://treg.to/call/" + route + ":free")) throw new Error("Free endpoint required");
    if (blocked.has(route)) {
      limited.add(route);
      throw new Error("Daily limit");
    }
    try {
      const response = await fetchFn(url, options);
      if (response.status === 429 || response.status === 402) {
        blocked.add(route);
        limited.add(route);
      } else if ([401, 403].includes(response.status) || response.status >= 500) unavailable = true;
      return response;
    } catch { unavailable = true; throw new Error("Unavailable"); }
  };
  const wantPhone = () => needPhone && !phone;
  const wantEmail = () => needEmail && !email && !pending;
  const missing = () => wantPhone() || wantEmail();
  const seenEmails = new Set<string>(), seenPhones = new Set<string>();
  async function tryPhone(candidate?: Phone) {
    if (!candidate || !wantPhone() || candidate.dnc || candidate.litigator || candidate.grade === "F") return;
    const number = validPhone(candidate.number);
    if (!number || seenPhones.has(number)) return;
    seenPhones.add(number);
    if (!job.acceptPhone || await job.acceptPhone(number)) phone = {...candidate, number};
  }
  async function tryEmail(candidate?: Email) {
    if (!candidate || !wantEmail() || candidate.verified === false || candidate.nameMatch === false ||
        candidate.grade === "F" || candidate.checked) return;
    const address = validEmail(candidate.email);
    if (!address || seenEmails.has(address)) return;
    seenEmails.add(address);
    const next = {...candidate,email:address};
    // The legacy combined pass verifies after discovery. A company list
    // advances immediately to the next distinct candidate after a miss.
    if (!job.byField) { email = next; return; }
    await verify(next);
  }
  async function verify(candidate: Email) {
    const address = candidate.email;
    const result = job.verify ? await job.verify(address,request) : await checkTreg(address,token,request);
    if (result.verdict === "valid") {
      verifier = result.provider;
      email = {...candidate,verified:true};
    } else if (result.verdict === "pause" && (job.verify || limited.has("treg.people.email.verify"))) {
      pending = candidate;
    }
  }
  function manager() {
    if (!job.byField || !person?.name) return;
    const name = person.name.trim().replace(/^([^,]+),\s*(.+)$/, "$2 $1").replace(/\s+/g," ");
    if (name.length <= 100 && !isCompanyName(name) && !/\b(?:unknown|redacted|trustee|deceased|estate|heirs)\b/i.test(name)
        && /^\p{L}[\p{L}.'’-]+(?: [\p{L}.'’-]+){1,4}$/u.test(name)) return name;
  }
  for (const candidate of [job.phone,...job.otherPhones??[]]) await tryPhone(candidate);
  for (const candidate of [job.email,...job.otherEmails??[]]) await tryEmail(candidate);
  if (place && (missing() || !person)) {
    let domain: string | undefined, confirmed = false;
    async function acceptSite(site: ReturnType<typeof companySite>) {
      if (!site || (domain && domain!==site.domain)) return;
      domain = site.domain;
      confirmed = true;
      person ??= site.person;
      await tryPhone(fromSite(site,input,"phone").phones?.[0]);
      const who = {...input, person:person && {...person,name:manager()??person.name}};
      const remaining = site.emails.slice();
      while (wantEmail() && remaining.length) {
        const e = fromSite({...site,emails:remaining},who,"email").emails?.[0];
        if (!e) break;
        await tryEmail(e);
        remaining.splice(remaining.indexOf(e.email),1);
      }
    }
    async function search(query:string) {
      try {return await job.search(query);} catch {unavailable=true;return [];}
    }
    // A separate search by the officer's name works even without a known
    // company website. Require affiliation locally before using any results.
    const name = manager();
    if (name && missing()) {
      usedName = true;
      const pages = await search('"'+name+'" '+place.city+', '+place.state+' business owner office contact phone email');
      const site = companySite(place,pages,name);
      if (site && (!site.person || samePerson(site.person,{name}))) await acceptSite(site);
    }
    if (missing() || !person) {
      await acceptSite(companySite(place, await search('"'+place.company+'" '+place.city+', '+place.state+
        " official company website owner managing member contact office phone email"),manager()));
    }
    if (token && (missing() || !person)) {
      domain ??= await website(token,place,request);
      if (!domain) {
        const candidate = await tregDomain(token,place.company,place.city,place.state,request);
        if (candidate && matchesBrand(candidate,place.company)) {
          domain = candidate;
          confirmed = true;
        }
      }
      const quick = record(await direct(token, "quickenrich.people.search", {
        ...(domain ? { company_url: { include: [domain] } } : { company_name: { include: [place.company] } }),
        city: { include: [place.city] }, country_code: { include: ["US"] }, per_page: 5,
      }, request));
      const trustedHost = (host:string) => (!domain || domain===host) && (matchesBrand(host,place.company) || (confirmed && domain===host));
      const matches = rows(quick.data).filter(r => sameBrand(place, r.company_name) && samePlace(place, r.city, r.region_code) &&
        str(r.country_code).toUpperCase() === "US" && trustedHost(hostOf(r.company_url)));
      const host = unique(matches.map(r => hostOf(r.company_url)));
      if (host) {
        domain = host;
        confirmed = true;
        await tryPhone(office(unique(matches.map(r => normalizePhone(str(r.company_phone)) ?? "").filter(Boolean)), "quickenrich"));
        for (const r of matches) await tryEmail(inbox(host,[r.home_page_email],{...input,person},"quickenrich"));
      }
      if (missing()) {
        const result = await free(token,"companies.enrich",domain ? {domain} : {name:place.company},request);
        const host = hostOf(result?.domain);
        const address = record(result?.address), where = record(result?.location);
        const here = samePlace(place, address.city ?? where.city, address.state ?? where.state) ||
          [place.state, STATE_NAMES[place.state]].some(s => (" " + plainName(str(result?.location) || str(result?.address)) + " ")
            .includes(" " + plainName(place.city + " " + s) + " "));
        if (result && sameBrand(place,result.name) && trustedHost(host) &&
            (here || (confirmed && !address.city && !where.city && !str(result.location)))) {
          domain = host;
          confirmed = true;
          await tryPhone(office(result.phone,"treg-company"));
          if (Array.isArray(result.emails)) for (const value of result.emails.slice(0,12)) {
            await tryEmail(inbox(host,[value],{...input,person},"treg-company"));
          }
        }
      }
      if (domain && confirmed) {
        person ??= await tregPerson(token,domain,request);
        const fullName = manager();
        if (fullName && missing()) {
          usedName = true;
          if (wantPhone()) await tryPhone(await tregPhone(token,domain,fullName,request));
          if (wantEmail()) await tryEmail(await tregEmailCandidate(token,domain,fullName,request));
        }
      }
    }
  }
  // An HLR format check is never a DNC clearance or evidence of live service.
  if (token && phone && phone.type === "unknown") {
    const number = "1" + phone.number;
    const data = record(await direct(token, "hlrlookup.people.phone.validate", { telephone_number: number }, request));
    const result = rows(data.results)[0];
    if (result?.error === "NONE" && result.credits_spent === 0 && str(result.detected_telephone_number) === number)
      phone = { ...phone, type: phoneType(result.telephone_number_type) };
  }
  if (!job.byField && email && !email.verified) {
    const candidate = email;
    email = undefined;
    await verify(candidate);
  }
  const retry = Boolean(pending || (missing() && [...limited].some(x => x !== "treg.people.email.verify" && !x.startsWith("hlrlookup."))));
  return { person, phone, email, pending, retry, verifier, blocked: [...blocked], unavailable, usedName };
}
