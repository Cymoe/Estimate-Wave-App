// Only fixed, zero-cost discovery routes and the free email waterfall. A blocked allowance delays that route,
// never the rest of today's owners and never by switching to a paid endpoint.
import {
  businessDomain,
  evidence,
  mailbox,
  note,
  officeLines,
  personLocation,
  type Portfolio,
  type Report,
  type Page,
} from "./investorDiscovery";
import { brand, companySite, fromSite, location, matchesBrand } from "./freeDiscovery";
import { checkTreg, type Check } from "./freeEmail";
import { free, tregDomain, tregPerson, tregEmailCandidate, tregPhone } from "./treg";
import { validEmail, validPhone } from "./individualProviders";
import {
  isCompanyName,
  samePerson,
  normalizePhone,
  phoneType,
  plainName,
  STATE_NAMES,
  type Email,
  type Phone,
  type TraceInput,
} from "./skipTrace";

const discover = [
  "akta.companies.search",
  "companyenrich.companies.autocomplete",
  "forager.companies.autocomplete",
  "jobspipe.companies.suggest",
] as const;
type Direct =
  | (typeof discover)[number]
  | "dropleads.people.search"
  | "hunter.domain-finder"
  | "crustdata.companies.identify"
  | "quickenrich.people.search"
  | "hlrlookup.people.phone.validate";
type Row = Record<string, unknown>;
const record = (x: unknown): Row => (x != null && typeof x === "object" && !Array.isArray(x) ? (x as Row) : {});
const rows = (x: unknown) => (Array.isArray(x) ? x.map(record) : []);
const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");
type Place = NonNullable<ReturnType<typeof location>>;

async function direct(token: string, id: Direct, data: Row, request: typeof fetch): Promise<unknown> {
  const url = new URL("https://treg.to/call/" + id + ":free");
  const get = id === "hunter.domain-finder" || discover.some((x) => x === id);
  if (get) for (const [key, value] of Object.entries(data)) url.searchParams.set(key, String(value));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), id === "forager.companies.autocomplete" ? 18_000 : 8_000);
  try {
    const res = await request(url.href, {
      method: get ? "GET" : "POST",
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
      headers: { "X-Treg-Token": token, "X-Treg-Route-Max-Cost": "0", "Content-Type": "application/json" },
      ...(get ? {} : { body: JSON.stringify(data) }),
    });
    if (
      res.status !== 200 ||
      res.redirected ||
      res.headers.get("X-Treg-Cost-Micro") !== "0" ||
      res.headers.has("X-Treg-Error") ||
      res.headers.has("X-Treg-Served-Via")
    )
      return;
    return await res.json();
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}

const sameBrand = (place: Place, name: unknown) => brand(str(name)) === brand(place.company);
const hostOf = (x: unknown) =>
  str(x)
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "");
const unique = (hosts: string[]) => (new Set(hosts).size === 1 ? hosts[0] : undefined);
function samePlace(p: Place, city: unknown, state: unknown) {
  return (
    plainName(str(city)) === plainName(p.city) &&
    [p.state, STATE_NAMES[p.state].toUpperCase()].includes(plainName(str(state)))
  );
}

async function website(token: string, place: Place, request: typeof fetch) {
  const hunter = record(
    await direct(token, "hunter.domain-finder", { company: place.company, limit: 3, perfect_match: true }, request),
  );
  const found = unique(
    rows(hunter.data)
      .filter((r) => sameBrand(place, r.company_name))
      .map((r) => hostOf(r.domain)),
  );
  if (found && matchesBrand(found, place.company)) return found;
  const crust = await direct(token, "crustdata.companies.identify", { names: [place.company] }, request);
  const hosts = rows(crust)
    .flatMap((r) => rows(r.matches))
    .filter((r) => typeof r.confidence_score === "number" && r.confidence_score >= 0.95)
    .map((r) => record(record(r.company_data).basic_info))
    .filter((r) => sameBrand(place, r.name))
    .map((r) => hostOf(r.primary_domain));
  const candidate = unique(hosts);
  if (candidate && matchesBrand(candidate, place.company)) return candidate;
}

// Autocomplete is a lead, never proof of affiliation. Retain only an exact
// legal name match and require a second signal before using a domain.
async function suggestions(token: string, company: string, request: typeof fetch) {
  const results = await Promise.all(
    discover.map(async (id, i) => {
      const q = brand(company);
      const raw = record(
        await direct(
          token,
          id,
          i === 0 ? { query: company } : i === 1 ? { query: q } : { q, ...(i === 3 ? { limit: 5 } : {}) },
          request,
        ),
      );
      const matches = rows(raw.data ?? raw.items ?? raw.results ?? raw.candidates)
        .slice(0, 20)
        .flatMap((x) => {
          const [label, domain] = str(x.text).split(" - ");
          const host = hostOf(x.domain ?? x.website ?? domain);
          return brand(str(x.name) || label) === q && businessDomain(host) ? [host] : [];
        });
      return unique(matches);
    }),
  );
  return unique(results.filter((x): x is string => !!x));
}

// No employee's private data or availability flag is used as a company contact.
const office = (raw: unknown, source: string): Phone | undefined => {
  const number = normalizePhone(str(raw));
  if (number && /^[2-9]\d{2}[2-9]\d{6}$/.test(number) && /^\+?[\d ().-]+$/.test(str(raw)))
    return { number, line: "work", type: "unknown", source };
};
function inbox(host: string, values: unknown[], who: TraceInput, source: string) {
  const emails = values
    .map((v) => str(v).toLowerCase())
    .filter((e) => /^[a-z0-9][a-z0-9._-]{0,63}@[^@]+$/.test(e) && e.split("@")[1] === host);
  const hit = fromSite({ domain: host, emails, phones: [] }, who, "email").emails?.[0];
  if (hit) return { ...hit, source };
}

export type CompanyRequest = {
  input: TraceInput;
  token?: string;
  needPhone: boolean;
  needEmail: boolean;
  phone?: Phone;
  email?: Email;
  blocked: string[];
  byField?: boolean;
  portfolio?: Portfolio;
  stats?: Report;
  otherEmails?: Email[];
  otherPhones?: Phone[];
  acceptPhone?: (number: string) => Promise<boolean>;
  verify?: (email: string, send: typeof fetch) => Promise<Check>;
  search: (q: string) => Promise<Array<{ title: string; text: string; url: string }>>;
};
export async function freeCompany(job: CompanyRequest, fetchFn = fetch) {
  const { input, token, needPhone, needEmail } = job;
  let phone: Phone | undefined, email: Email | undefined, pending: Email | undefined;
  let verifier: Check["provider"];
  let usedName = false;
  let person = input.person;
  const { portfolio, stats } = job;
  const home = portfolio ? { city: portfolio.city, state: "TX", address: "" } : undefined;
  const place = location(input) ?? (home && location({ ...input, mailing: home }));
  if (!place) note(stats, "locationMissing");
  const blocked = new Set(job.blocked),
    limited = new Set<string>();
  let unavailable = false;
  // Treg enforces the shared daily allowance. Stop asking an exhausted
  // route for this round, even if other routes are still usable.
  const request: typeof fetch = async (url, options) => {
    const route = String(url).split("/call/")[1]?.split(":")[0];
    if (
      !route ||
      !/^https:\/\/treg\.to\/call\/[a-z0-9.-]+:free(?:\?|$)/.test(String(url)) ||
      new Headers(options?.headers).get("X-Treg-Route-Max-Cost") !== "0"
    )
      throw new Error("Free endpoint required");
    const label = route.split(".")[0] === "treg" ? route.split(".").join("-") : route.split(".")[0];
    if (blocked.has(route)) {
      note(stats, "limited-" + label);
      limited.add(route);
      throw new Error("Daily limit");
    }
    try {
      note(stats, "attempt-" + label);
      const response = await fetchFn(url, options);
      if (response.status === 429 || response.status === 402) {
        note(stats, "limited-" + label);
        blocked.add(route);
        limited.add(route);
      } else if (
        !response.ok ||
        response.headers.get("X-Treg-Cost-Micro") !== "0" ||
        response.headers.has("X-Treg-Served-Via")
      ) {
        note(stats, "error-" + label);
        if ([401, 403].includes(response.status) || response.status >= 500) unavailable = true;
      }
      return response;
    } catch {
      note(stats, (options?.signal?.aborted ? "timeout-" : "error-") + label);
      unavailable = true;
      throw new Error("Unavailable");
    }
  };
  const wantPhone = () => needPhone && !phone;
  const wantEmail = () => needEmail && !email && !pending;
  const missing = () => wantPhone() || wantEmail();
  const seenEmails = new Set<string>(),
    seenPhones = new Set<string>();
  async function tryPhone(candidate?: Phone) {
    if (!candidate || !wantPhone()) return;
    if (candidate.dnc || candidate.litigator || candidate.grade === "F") {
      note(stats, "phoneFlagged");
      return;
    }
    const number = validPhone(candidate.number);
    if (!number) {
      note(stats, "phoneMalformed");
      return;
    }
    if (seenPhones.has(number)) return;
    note(stats, "phoneCandidate");
    seenPhones.add(number);
    if (!job.acceptPhone || (await job.acceptPhone(number))) {
      phone = { ...candidate, number };
      note(stats, "held-" + candidate.source.replace(/[^a-z0-9-]/gi, ""));
    } else note(stats, "phoneDuplicateOrBlocked");
  }
  async function tryEmail(candidate?: Email) {
    if (
      !candidate ||
      !wantEmail() ||
      candidate.verified === false ||
      candidate.nameMatch === false ||
      candidate.grade === "F" ||
      candidate.checked
    )
      return;
    const address = validEmail(candidate.email);
    if (!address || seenEmails.has(address)) return;
    seenEmails.add(address);
    note(stats, "emailCandidate");
    const next = { ...candidate, email: address };
    // The legacy combined pass verifies after discovery. A company list
    // advances immediately to the next distinct candidate after a miss.
    if (!job.byField) {
      email = next;
      return;
    }
    await verify(next);
  }
  async function verify(candidate: Email) {
    const address = candidate.email;
    const result = job.verify ? await job.verify(address, request) : await checkTreg(address, token, request);
    if (result.verdict === "valid") {
      verifier = result.provider;
      email = { ...candidate, verified: true };
      note(stats, "verified-" + candidate.source.replace(/[^a-z0-9-]/gi, ""));
    } else if (result.verdict === "pause" && (job.verify || limited.has("treg.people.email.verify"))) {
      pending = candidate;
      note(stats, "pendingEmail");
    } else note(stats, result.verdict === "invalid" ? "invalidEmail" : "inconclusiveEmail");
  }
  function manager() {
    if (!job.byField || !person?.name) return;
    const name = person.name
      .trim()
      .replace(/^([^,]+),\s*(.+)$/, "$2 $1")
      .replace(/\s+/g, " ");
    if (
      name.length <= 100 &&
      !isCompanyName(name) &&
      !/\b(?:unknown|redacted|trustee|deceased|estate|heirs)\b/i.test(name) &&
      /^\p{L}[\p{L}.'’-]+(?: [\p{L}.'’-]+){1,4}$/u.test(name)
    )
      return name;
  }
  for (const candidate of [job.phone, ...(job.otherPhones ?? [])]) await tryPhone(candidate);
  for (const candidate of [job.email, ...(job.otherEmails ?? [])]) await tryEmail(candidate);
  if (place && (missing() || !person)) {
    // Its own site, when we were given it: nothing to guess from the name.
    const own = hostOf(input.website).split(/[/?#]/)[0];
    let domain = businessDomain(own) ? own : undefined,
      confirmed = Boolean(domain);
    async function acceptSite(site: ReturnType<typeof companySite>, pages: Page[] = []) {
      if (!site || (domain && domain !== site.domain)) return;
      domain = site.domain;
      confirmed = true;
      person ??= site.person;
      if (portfolio) {
        for (const line of officeLines(pages, domain)) await tryPhone(office(line, "exa"));
        if (site.phones.length > 1 && !phone && needPhone) note(stats, "ambiguousPhone");
      }
      await tryPhone(fromSite(site, input, "phone").phones?.[0]);
      const who = { ...input, person: person && { ...person, name: manager() ?? person.name } };
      const remaining = site.emails.slice();
      while (wantEmail() && remaining.length) {
        const e = fromSite({ ...site, emails: remaining }, who, "email").emails?.[0];
        if (!e) break;
        await tryEmail(e);
        remaining.splice(remaining.indexOf(e.email), 1);
      }
      if (portfolio && (!site.person || !manager() || samePerson(site.person, { name: manager()! }))) {
        for (const address of remaining) {
          if (!wantEmail()) break;
          if (mailbox(address, manager())) await tryEmail({ email: address, source: "exa" });
          else note(stats, "mailboxMismatch");
        }
      }
    }
    async function search(query: string) {
      try {
        return await job.search(query);
      } catch {
        unavailable = true;
        return [];
      }
    }
    const name = manager();
    const locationMatch = place;
    const company = place.company;
    const city = place.city + ", " + place.state;
    const officer = name && portfolio && personLocation(input, name);
    if (domain && wantEmail()) {
      const pages = (await search("site:" + own + ' "' + company + '" contact email')).filter((p) => {
        try {
          return hostOf(new URL(p.url).hostname) === own;
        } catch {
          return false;
        }
      });
      const found = pages.flatMap((p) => p.text.match(/[a-z0-9][a-z0-9._-]{0,63}@[a-z0-9.-]+\.[a-z]{2,16}/gi) ?? []);
      await tryEmail(inbox(own, [...new Set(found)], input, "exa"));
    }
    async function inspect(pages: Page[], candidate?: string) {
      const site = companySite(locationMatch, pages, name);
      if (site && (!name || !site.person || samePerson(site.person, { name }))) await acceptSite(site, pages);
      if (!portfolio || !missing()) return;
      const extra = evidence(
        input,
        candidate ? { ...portfolio, domains: [...portfolio.domains, candidate] } : portfolio,
        name,
        pages,
        stats,
      );
      if (!domain && extra.domain) {
        domain = extra.domain;
        confirmed = true;
      }
      for (const c of extra.contacts) {
        if (c.number)
          await tryPhone(
            c.source === "officer-address"
              ? { number: c.number, type: "unknown", source: c.source }
              : office(c.number, c.source),
          );
        if (c.email) await tryEmail({ email: c.email, source: c.source });
      }
      // Accept a directory-suggested host only when its own page independently
      // names the legal company and town or the matching manager.
      if (candidate && !domain && businessDomain(candidate)) {
        for (const page of pages) {
          let u: URL;
          try {
            u = new URL(page.url);
          } catch {
            continue;
          }
          if (
            u.protocol !== "https:" ||
            u.hostname.replace(/^www\./, "") !== candidate ||
            u.port ||
            u.username ||
            u.password
          )
            continue;
          const text = " " + plainName(page.title + " " + page.text) + " ";
          if (
            !text.includes(" " + brand(company) + " ") ||
            !(text.includes(" " + plainName(city) + " ") || (name && text.includes(" " + plainName(name) + " ")))
          )
            continue;
          domain = candidate;
          confirmed = true;
          for (const n of officeLines([page], candidate)) await tryPhone(office(n, "exa"));
          for (const e of page.text.toLowerCase().match(/[\w.+%'-]+@[\w.-]+\.[a-z]{2,63}/g) ?? [])
            if (e.endsWith("@" + candidate) && mailbox(e, name)) await tryEmail({ email: e, source: "exa" });
          break;
        }
      }
    }
    if (name && missing()) {
      usedName = true;
      await inspect(
        await search(officer ? officer.query : '"' + name + '" ' + city + " business owner office contact phone email"),
      );
    }
    if (missing() || !person)
      await inspect(
        await search(
          '"' + company + '" ' + city + " official company website owner managing member contact office phone email",
        ),
      );
    // Only start on unresolved portfolios. Overlap the slow autocomplete
    // routes with the remaining public-record searches. Never trust a hint
    // over a domain independently confirmed while the searches run.
    const hints =
      portfolio && token && !domain && (missing() || !person)
        ? suggestions(token, company, request).catch(() => undefined)
        : undefined;
    if (portfolio && missing()) {
      const alt = [portfolio.alias, ...portfolio.peers]
        .filter((x): x is string => !!x && /^[\p{L}\d .,'’&()-]{3,100}$/u.test(x))
        .slice(0, 2);
      if (name)
        await inspect(
          await search(
            '"' + name + '" "' + company + '" ' + portfolio.city + " Texas " + alt.join(" ") + " contact phone email",
          ),
        );
      if (wantPhone()) {
        note(stats, "attempt-tdlr");
        await inspect(await search('site:tdlr.texas.gov/TABS/ "' + company + '" "Owner Phone" ' + portfolio.city));
      }
      if (missing() && portfolio.county === "Midland") {
        note(stats, "attempt-chamber");
        await inspect(await search('site:business.midlandtxchamber.com/list/member/ "' + company + '" Midland phone'));
      }
    }
    const suggested = await hints;
    if (token && (missing() || !person)) {
      if (portfolio && !domain) {
        const hint = suggested ?? portfolio.domains.find((d) => matchesBrand(d, company));
        if (hint) {
          note(stats, "domainHint");
          await inspect(await search("site:" + hint + ' "' + company + '" ' + city + " contact"), hint);
        }
      }
      if (!missing() && person)
        return { person, phone, email, pending, retry: !!pending, verifier, blocked: [...blocked], unavailable, usedName };
      domain ??= await website(token, place, request);
      if (!domain) {
        const candidate = await tregDomain(token, place.company, place.city, place.state, request);
        if (candidate && matchesBrand(candidate, place.company)) {
          domain = candidate;
          confirmed = true;
        }
      }
      const quick = record(
        await direct(
          token,
          "quickenrich.people.search",
          {
            ...(domain ? { company_url: { include: [domain] } } : { company_name: { include: [place.company] } }),
            city: { include: [place.city] },
            country_code: { include: ["US"] },
            per_page: 5,
          },
          request,
        ),
      );
      const trustedHost = (host: string) =>
        (!domain || domain === host) && (matchesBrand(host, place.company) || (confirmed && domain === host));
      const matches = rows(quick.data).filter(
        (r) =>
          sameBrand(place, r.company_name) &&
          samePlace(place, r.city, r.region_code) &&
          str(r.country_code).toUpperCase() === "US" &&
          trustedHost(hostOf(r.company_url)),
      );
      const host = unique(matches.map((r) => hostOf(r.company_url)));
      if (host) {
        domain = host;
        confirmed = true;
        await tryPhone(
          office(unique(matches.map((r) => normalizePhone(str(r.company_phone)) ?? "").filter(Boolean)), "quickenrich"),
        );
        for (const r of matches) await tryEmail(inbox(host, [r.home_page_email], { ...input, person }, "quickenrich"));
      }
      if (missing()) {
        const result = await free(token, "companies.enrich", domain ? { domain } : { name: place.company }, request);
        const host = hostOf(result?.domain);
        const address = record(result?.address),
          where = record(result?.location);
        const here =
          samePlace(place, address.city ?? where.city, address.state ?? where.state) ||
          [place.state, STATE_NAMES[place.state]].some((s) =>
            (" " + plainName(str(result?.location) || str(result?.address)) + " ").includes(
              " " + plainName(place.city + " " + s) + " ",
            ),
          );
        if (
          result &&
          sameBrand(place, result.name) &&
          trustedHost(host) &&
          (here || (confirmed && !address.city && !where.city && !str(result.location)))
        ) {
          domain = host;
          confirmed = true;
          await tryPhone(office(result.phone, "treg-company"));
          if (Array.isArray(result.emails))
            for (const value of result.emails.slice(0, 12)) {
              await tryEmail(inbox(host, [value], { ...input, person }, "treg-company"));
            }
        }
      }
      if (portfolio && domain && (!confirmed || !person)) {
        const leads = record(
          await direct(
            token,
            "dropleads.people.search",
            { filters: { companyDomains: [domain] }, pagination: { page: 1, limit: 10 } },
            request,
          ),
        );
        const affiliated = rows(record(leads.data).leads).filter(
          (r) =>
            sameBrand(place, r.companyName) && str(r.fullName) && (!r.companyDomain || hostOf(r.companyDomain) === domain),
        );
        if (name && affiliated.some((r) => samePerson({ name: str(r.fullName) }, { name }))) {
          confirmed = true;
          note(stats, "affiliationConfirmed");
        }
        if (!person && confirmed) {
          const officers = affiliated.filter(
            (r) =>
              /^(owner|president|managing member|ceo|managing partner)$/i.test(str(r.title)) &&
              /^[\p{L}.'’-]+(?: [\p{L}.'’-]+){1,3}$/u.test(str(r.fullName)) &&
              !isCompanyName(str(r.fullName)),
          );
          if (officers.length === 1)
            person = { name: str(officers[0].fullName), source: "dropleads", title: str(officers[0].title) };
        }
      }
      if (portfolio && !confirmed && missing()) note(stats, "noConfirmedDomain");
      if (domain && confirmed) {
        person ??= await tregPerson(token, domain, request);
        const fullName = manager();
        if (fullName && missing()) {
          usedName = true;
          if (wantPhone()) await tryPhone(await tregPhone(token, domain, fullName, request));
          if (wantEmail()) await tryEmail(await tregEmailCandidate(token, domain, fullName, request));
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
  const retry = Boolean(
    pending || (missing() && [...limited].some((x) => x !== "treg.people.email.verify" && !x.startsWith("hlrlookup."))),
  );
  return { person, phone, email, pending, retry, verifier, blocked: [...blocked], unavailable, usedName };
}
