// Optional paid contact sources. A key can be present for other features.
// Never borrow trial credentials, call global fetch or initiate another search
// from a candidate list. Every request goes through the queue's paid transport.
import { usaBase } from "./ageProviders";
import { validEmail, validPhone } from "./individualProviders";
import { norm, street } from "./ownerSearch";
import { isSkipmatchAnswer, skipmatchKey, skipmatchPerson, skipmatchSure } from "./skipmatch";
import { directOfficer, officerName } from "./personAlternatives";
import { qualifiedOfficer } from "./workIdentity";
import {
  dedupeEmails,
  mailingStreet,
  phoneType,
  rankPhones,
  STATE_NAMES,
  streetAddress,
  tregToken,
  tracerfyKey,
  ReceiptUnavailable,
  type Found,
  type TraceInput,
  type Vendor,
} from "./skipTrace";

type Env = Record<string, string | undefined>;
type Paid = (source: string, phone?: boolean, input?: TraceInput) => typeof fetch;
type Row = Record<string, unknown>;
type Wanted = { phone: boolean; email: boolean };
const row = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const excluded = (v: Row) =>
  Boolean(
    v.deceased ||
    v.opted_out ||
    v.suppressed ||
    v.litigator ||
    v.dnc ||
    v.do_not_call ||
    v.doNotCall ||
    v.isDNC ||
    v.tcpa,
  );

function officer(input: TraceInput) {
  const company = input.company?.trim();
  if (!company || company.length > 140 || !norm(company) || !directOfficer(input.person)) return;
  const who = officerName(input.person);
  // A sister entity's officer or a father and son sharing a name cannot
  // safely be identified by a first + last + company lookup.
  if (!who || who.generation) return;
  return { who, company };
}

// A property address only ties the parcel to the business. For a company,
// use the officer's own filed or independently corroborated street.
function personalIdentity(input: TraceInput) {
  const at = input.company ? streetAddress(input.person?.address) : mailingStreet(input.mailing);
  if (
    !at?.zip ||
    !/^\d{5}$/.test(at.zip) ||
    !STATE_NAMES[at.state.toUpperCase()] ||
    !/^[\p{L} .’'-]{2,55}$/u.test(at.city) ||
    !/\p{L}/u.test(at.address) ||
    at.address.length > 175 ||
    /\b(?:pmb|mailbox|c[ /]o|care of)\b/i.test(at.address)
  )
    return;
  const who = input.company ? officer(input)?.who : rollName(input);
  if (!who) return;
  return {
    who,
    address: { street: at.address, city: at.city.trim(), state: at.state.toUpperCase(), zip: at.zip },
  };
}

const SPOUSE = /\s*(?:&|\b(?:and|et\s?ux|et\s?vir)\b)/i;
const GENERATION = /[\s,]+(jr|sr|ii|iii|iv)\b\.?/i;
/** Two owners on one line, or a Jr or Sr: searched for the platform's owner only. */
export const unusualName = (input: Pick<TraceInput, "name" | "company" | "person">) =>
  !input.company && !input.person && (SPOUSE.test(input.name) || GENERATION.test(input.name));

/** The person an owner's line on the roll names, surname first. Of a couple, the first one named. */
function rollName(input: TraceInput) {
  if (input.person || /\/|\bet\s?al\b/i.test(input.name)) return;
  const first = input.name.split(SPOUSE)[0].trim();
  // The suffix is kept apart: an answer is only sure when it names the same one.
  const generation = GENERATION.exec(first)?.[1];
  const match = /^([^,\s]+),?\s+([^,]+)$/.exec(first.replace(GENERATION, "").trim());
  if (!match || GENERATION.test(match[0])) return;
  const who = officerName({ name: match[1] + ", " + match[2], source: "roll" });
  return who && { ...who, generation };
}

// The rental's address stands in when we have no home address. Skipmatch says
// whether the name matched, so an officer with no home address can be asked about.
function skipmatchTarget(input: TraceInput) {
  const who = input.company ? officerName(input.person) : rollName(input);
  if (input.company && who?.generation) return;
  // Someone else lives at a home that was sold.
  return skipmatchPerson(who ?? undefined, (input.company && streetAddress(input.person?.address)) || input.mailing, input.seller ? undefined : input.property);
}

// Use the same city key even if a street is later added to the record.
// A company owning property in a city is not proof the officer lives there.
function localCandidate(input: TraceInput) {
  const who = input.company ? officer(input)?.who : rollName(input);
  if (!who) return;
  const place = input.company ? who.place : input.mailing;
  const city = place?.city?.trim(),
    state = place?.state?.trim().toUpperCase();
  if (!city || !/^[\p{L} .’'-]{2,55}$/u.test(city) || !state || !STATE_NAMES[state]) return;
  return { first: who.first, last: who.last, city, state };
}

// Used by the request ledger. Only include identity fields sent to the source.
export function personalRequest(
  name: string,
  input: TraceInput,
):
  | {
      first: string;
      last: string;
      address?: string;
      city?: string;
      state?: string;
      zip?: string;
      company?: string;
    }
  | undefined {
  if (name === "millionphones") {
    const target = officer(input);
    if (target) return { first: target.who.first, last: target.who.last, company: target.company };
    return;
  }
  if (name === "skipmatch") {
    const target = skipmatchTarget(input);
    return target && { first: target.first, last: target.last, ...(target.mailing ?? target.property) };
  }
  if (name === "usaskips-search" || (name === "fastappend" && !personalIdentity(input))) return localCandidate(input);
  if (!["usaskips", "skipreach", "fastappend"].includes(name)) return;
  const target = personalIdentity(input);
  if (!target) return;
  const {
    who,
    address: { street: address, city, state, zip },
  } = target;
  return { first: who.first, last: who.last, city, state, address, zip };
}

type Identity = NonNullable<ReturnType<typeof personalIdentity>>;
function sameIdentity({ who, address }: Identity, result: Row) {
  const returned = officerName({ name: text(result.name), source: "contact" });
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  const generation = plain(who.generation ?? "");
  const said = [returned?.generation ?? "", text(result.suffix)].map(plain).filter(Boolean);
  if (
    !returned ||
    (result.suffix && !text(result.suffix)) ||
    said.some(s => s !== generation) ||
    (generation && !said.length) ||
    (result.first_name && norm(text(result.first_name)) !== norm(who.first)) ||
    (result.last_name && norm(text(result.last_name)) !== norm(who.last)) ||
    norm(returned.first) !== norm(who.first) ||
    norm(returned.last) !== norm(who.last)
  )
    return false;
  if (who.middle.length && returned.middle.length && norm(who.middle.join(" ")) !== norm(returned.middle.join(" ")))
    return false;
  const line = [address.street, address.city, address.state, address.zip].join(" ");
  return street(text(result.current_address)) === street(line);
}

// Keep returned channels as candidates. The normal email verification and
// phone screening rules still apply, even if a supplier marked a line clean.
function candidates(source: string, wanted: Wanted, numbers: unknown[], addresses: unknown[]): Found {
  // Not this person's to use, or not a working phone.
  const unusable = new Set<string>();
  const phones = rankPhones(
    (wanted.phone ? numbers : []).flatMap((p) => {
      const number = validPhone(text(row(p) ? p.number : p));
      if (!number) return [];
      if (row(p) && (p.deceased || p.opted_out || p.suppressed || p.disconnected || p.isConnected === false ||
          p.verified === false || /fax/i.test(text(p.type)))) unusable.add(number);
      return [
        {
          number,
          source,
          line: "personal" as const,
          type: phoneType(row(p) ? p.type : undefined),
          ...(row(p) && excluded(p) ? { dnc: true } : {}),
          ...(row(p) && (p.litigator || p.tcpa) ? { litigator: true } : {}),
          ...(row(p) && text(p.marked) ? { marked: text(p.marked) } : {}),
        },
      ];
    }),
  ).filter((p) => !unusable.has(p.number));
  const blocked = new Set<string>();
  const emails = dedupeEmails(
    (wanted.email ? addresses : []).flatMap((e) => {
      const email = validEmail(text(row(e) ? e.email : e));
      if (!email) return [];
      if (row(e) && (excluded(e) || e.verified === false || /invalid|bounce|risky|spam/i.test(text(e.status))))
        blocked.add(email);
      return [{ email, source, ...(row(e) && text(e.marked) ? { marked: text(e.marked) } : {}) }];
    }),
  ).filter((e) => !blocked.has(e.email));
  return { ...(phones.length ? { phones } : {}), ...(emails.length ? { emails } : {}) };
}

// A live answer offers only numbers that may be OK to call, so the search goes on
// past a Do Not Call number. The receipt keeps the flagged ones (parseAddressLookup).
function withoutFlagged(found: Found): Found {
  const phones = found.phones?.filter(p => !p.dnc && !p.litigator && !p.marked);
  const emails = found.emails?.filter(e => !e.marked);
  return { ...(phones?.length && { phones }), ...(emails?.length && { emails }) };
}

async function read(res: Response): Promise<Row> {
  if (!res.ok || res.redirected) throw Error("Contact source HTTP " + res.status);
  if (Number(res.headers.get("Content-Length")) > 1_000_000) throw Error("Contact source reply too large");
  const data: unknown = await res.json().catch(() => undefined);
  if (!row(data) || data.error || data.success === false || list(data.errors).length)
    throw Error("Contact source did not return a usable reply");
  return data;
}

function source<T>(
  name: string,
  connected: boolean,
  paid: Paid | undefined,
  identify: (input: TraceInput) => T | undefined,
  reason: string,
  lookup: (who: T, wanted: Wanted, send: typeof fetch, input: TraceInput) => Promise<Found>,
): Vendor {
  return {
    name,
    fields: ["phone", "email"],
    connected,
    applies: (input) => (identify(input) ? undefined : reason),
    async trace(input, field) {
      if (!connected || !paid) return {};
      const fields = input.requestedFields ?? (field ? [field] : []);
      const wanted = { phone: fields.includes("phone"), email: fields.includes("email") };
      if (!wanted.phone && !wanted.email) return {};
      if (field && ((field !== "phone" && field !== "email") || !wanted[field])) return {};
      const who = identify(input);
      if (!who) return {};
      return lookup(who, wanted, paid(name, field === "phone" || (!field && wanted.phone), input), input);
    },
  };
}

const route = "millionphones.people.contact.get";
function millionPhones(env: Env, paid?: Paid) {
  const token = tregToken(env);
  return source(
    "millionphones",
    env.OUTREACH_MILLIONPHONES_ENABLED === "true" && !!token,
    paid,
    officer,
    "Needs a named officer of this company",
    async ({ who, company }, wanted, send, input) => {
      const url = new URL("https://treg.to/call/" + route);
      url.search = new URLSearchParams({
        first_name: who.first,
        last_name: who.last,
        company,
        phone: String(wanted.phone),
        email: String(wanted.email),
        verified_only: "true",
      }).toString();
      const res = await send(url.href, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        headers: { "X-Treg-Token": token!, "X-Treg-Route-Max-Cost": wanted.phone ? "0.075" : "0.0075" },
      });
      const data = await read(res);
      const h = res.headers;
      const cost = h.get("X-Treg-Cost-Micro") ?? "";
      const by = h.get("X-Treg-Served-By");
      if (
        !/^\d+$/.test(cost) ||
        +cost > (wanted.phone ? 75_000 : 7_500) ||
        (data.credits_charged !== undefined &&
          (typeof data.credits_charged !== "number" ||
            data.credits_charged < 0 ||
            data.credits_charged > (wanted.phone ? 10 : 1))) ||
        (by && by !== "millionphones" && by !== route) ||
        h.has("X-Treg-Served-Via") ||
        h.has("X-Treg-Error") ||
        h.has("X-Treg-Ignored-Filters") ||
        h.get("X-Treg-Route-Incomplete") === "true"
      )
        throw Error("MillionPhones route or price could not be confirmed");
      const p = data.person;
      if (
        h.get("X-Treg-Result-State") === "empty" ||
        data._treg ||
        excluded(data) ||
        data.candidates ||
        (data.total_matches !== undefined && data.total_matches !== 1) ||
        !row(p) ||
        excluded(p) ||
        p.suffix ||
        norm(text(p.first_name)) !== norm(who.first) ||
        norm(text(p.last_name)) !== norm(who.last) ||
        norm(text(p.company_name)) !== norm(company) ||
        (p.middle_name && norm(text(p.middle_name)) !== norm(who.middle.join(" "))) ||
        !qualifiedOfficer({ name: who.name, source: "millionphones", title: text(p.title) })
      )
        return {};
      // Its receipt holds no candidates, so the plan sorts the flagged ones for the platform's owner.
      const keep = input.atCost ? (found: Found) => found : withoutFlagged;
      return keep(candidates(
        "millionphones",
        wanted,
        Array.isArray(data.phones) ? data.phones : list(data.phone_numbers),
        data.email_status === "verified" ? [data.email] : [],
      ));
    },
  );
}

// USASkips documents up to 120 seconds for one synchronous trace.
// Leave the transport enough time to receive and archive the response.
export const USA_TRACE_TIMEOUT_MS = 135_000;
/** The shared one-at-a-time line was too long for this worker. Nothing was sent or reserved. */
export const TURN_MISSED = "Too little time left to start a USASkips lookup safely.";

type Bundled = "usaskips" | "skipreach" | "fastappend";
const both = { phone: true, email: true };

// The same attribution rules apply to a live lookup and a private replay.
// No current identity or conflicting evidence means review, never a guess.
// Only the live caller limits channels to those authorized in this request.
function addressReply(name: Bundled, id: Identity, body: Row, wanted: Wanted): Found | undefined {
  if (
    body.error || body.success === false || list(body.errors).length ||
    body.candidates || body.results || body.persons || body.person || body.rows || body.job_id ||
    body.has_more || body.next_page ||
    (body.total_matches !== undefined && body.total_matches !== (body.found === false ? 0 : 1)) ||
    (body.found !== undefined && typeof body.found !== "boolean") ||
    (body.phones !== undefined && !Array.isArray(body.phones)) ||
    (body.emails !== undefined && !Array.isArray(body.emails))
  ) return;
  const phones = list(body.phones), emails = list(body.emails);
  if (name === "usaskips") {
    // Only POST /trace returns a single final result with an explicit charge.
    if (typeof body.found !== "boolean" || body.credits_charged !== (body.found ? 1 : 0) ||
        phones.length > 5 || emails.length > 4) return;
  }
  if (body.found === false) return phones.length || emails.length ? undefined : {};
  if ((!phones.length && !emails.length) || excluded(body) || !sameIdentity(id, body)) return;
  const numbers = phones.map(p => row(p) && p.line_type
    ? { ...p, type: p.line_type, suppressed: p.suppressed || /fax/i.test(text(p.type)) } : p);
  const found = candidates(name, both, numbers, emails);
  if (!found.phones?.length && !found.emails?.length) return;
  return {
    ...(wanted.phone && found.phones && { phones: found.phones }),
    ...(wanted.email && found.emails && { emails: found.emails }),
  };
}

export function parseAddressLookup(name: Bundled, input: TraceInput, body: Row) {
  const id = personalIdentity(input);
  return id && addressReply(name, id, body, both);
}

function usaKey(env: Env) {
  const key = env.USASKIPS_API_KEY?.trim();
  return key && /^usk_[\w-]+$/.test(key) && key !== env.OUTREACH_USASKIPS_TRIAL_KEY?.trim() ? key : undefined;
}

// Use the single-person endpoint. It returns the answer inline, so there
// is no background job to lose, poll or accidentally pay to submit twice.
function usaSkips(env: Env, submitted: Set<string>, paid?: Paid) {
  const key = usaKey(env);
  return source(
    "usaskips",
    env.OUTREACH_USASKIPS_ENABLED === "true" && !!key,
    paid,
    personalIdentity,
    "Requires a named individual with a supported street and ZIP",
    async (id, wanted, send) => {
      const { who, address } = id;
      submitted.add(norm(who.short));
      const response = await send(usaBase + "/trace", {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({ first_name: who.first, last_name: who.last, ...address }),
      });
      if (!response.ok) throw Error("USASkips HTTP " + response.status);
      const body = response.status === 200 ? await read(response).catch(() => undefined) : undefined;
      const answer = body && addressReply("usaskips", id, body, wanted);
      if (!answer) throw new ReceiptUnavailable("review");
      return withoutFlagged(answer);
    },
  );
}

// Opt-in contract for a synchronous, single-person POST. Unlike the existing
// age trial, this must never open an asynchronous job, import or buy credits.
// Do not invent endpoint paths or assume an account supports this contract.
// Supply a validated URL, auth and response shape only after confirming the
// provider's current API and tariff. A key or enabled flag alone cannot send.
type AddressSource = "fastappend" | "usaskips-search" | "skipreach";
function contract(raw: string | undefined, name: AddressSource) {
  if (!raw) return;
  try {
    const v: unknown = JSON.parse(raw);
    if (
      !row(v) ||
      v.format !== (name === "usaskips-search" ? "search-v1" : "lookup-v1") ||
      (v.auth !== "bearer" && v.auth !== "x-api-key") ||
      typeof v.url !== "string"
    )
      return;
    const url = new URL(v.url);
    if (
      url.href !== v.url ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/[\w/-]+$/.test(url.pathname) ||
      /(?:^|\/)(?:bulk|jobs?|billing|credits?|orders?|purchase|recharge|import)(?:\/|$)/i.test(url.pathname)
    )
      return;
    if (name === "skipreach") {
      if (url.origin !== "https://skipreach.com" && url.origin !== "https://api.skipreach.com") return;
    } else if (name === "fastappend") {
      if (
        !url.href.startsWith("https://tracerfy.com/v1/api/") ||
        v.auth !== "bearer" ||
        !/(?:^|\/)fast[-_]?append(?:\/|$)/i.test(url.pathname)
      )
        return;
    } else if (!url.href.startsWith(usaBase + "/") || v.auth !== "bearer") return;
    return { url: url.href, auth: v.auth };
  } catch {
    return;
  }
}

function usaSearch(env: Env, submitted: Set<string>, paid?: Paid) {
  const key = usaKey(env);
  const config = contract(env.OUTREACH_USASKIPS_SEARCH_CONTRACT, "usaskips-search");
  const enabled = env.OUTREACH_USASKIPS_SEARCH_ENABLED === "true" && !!config && !!key;
  return source(
    "usaskips-search",
    enabled,
    paid,
    (input) => {
      if (input.company ? streetAddress(input.person?.address) : mailingStreet(input.mailing)) return;
      const target = localCandidate(input);
      if (target && !submitted.has(norm(target.first + " " + target.last))) return target;
    },
    "Only for a named individual with a known city and no street lookup",
    async (target, _wanted, send) => {
      if (!config || !key) return {};
      const { first, last, city, state } = target;
      submitted.add(norm(first + " " + last));
      const response = await send(config.url, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ first_name: first, last_name: last, city, state }),
      });
      const body = await read(response);
      if (body.found === false || excluded(body)) return {};
      if (
        !Array.isArray(body.results) ||
        !body.results.every(row) ||
        body.total !== body.results.length ||
        body.has_more ||
        body.next_page
      )
        throw Error("Incomplete personal contact response");
      // A city and name alone can never establish identity. Even one matching
      // result stays private in the receipt. No reveal, second page or import.
      if (body.results.some((v) => !excluded(v) && v.found !== false)) throw new ReceiptUnavailable("review");
      return {};
    },
  );
}

function addressSource(name: "skipreach" | "fastappend", env: Env, paid?: Paid) {
  const prefix = "OUTREACH_" + name.replace("-", "_").toUpperCase();
  const key = name === "skipreach" ? env.SKIPREACH_API_KEY?.trim() : tracerfyKey(env)?.trim();
  const config = contract(env[prefix + "_CONTRACT"], name);
  const enabled = env[prefix + "_ENABLED"] === "true" && !!key && !!config;
  return source(
    name,
    enabled,
    paid,
    (input) => personalIdentity(input) ?? (name === "fastappend" ? localCandidate(input) : undefined),
    name === "fastappend" ? "Needs an officer with a known city" : "Requires a named individual with a supported street and ZIP",
    async (id, wanted, send) => {
      if (!config || !key) return {};
      const query = "who" in id
        ? { first_name: id.who.first, last_name: id.who.last, ...id.address }
        : { first_name: id.first, last_name: id.last, city: id.city, state: id.state };
      const res = await send(config.url, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(config.auth === "bearer" ? { Authorization: "Bearer " + key } : { "X-API-Key": key }),
        },
        body: JSON.stringify(query),
      });
      const body = await read(res);
      if (body.found === false || excluded(body)) return {};
      // A name and city are only candidate evidence, never authority to
      // attribute a phone or email. Stop here for review of the receipt.
      if (!("who" in id)) throw new ReceiptUnavailable("review");
      return withoutFlagged(addressReply(name, id, body, wanted) ?? {});
    },
  );
}

/** What a finished Skipmatch search says about the person asked for. Undefined when it may be someone else. */
export function parseSkipmatch(body: Row, input: TraceInput, wanted: Wanted = both): Found | undefined {
  if (!isSkipmatchAnswer(body)) return;
  if (!body.found) return body.phones.length || body.emails.length ? undefined : {};
  // It never says Jr or Sr, so a father and son can't be told apart.
  return skipmatchSure(body) && !(!input.company && rollName(input)?.generation) ? candidates("skipmatch", wanted, body.phones, body.emails) : undefined;
}
function skipMatch(env: Env, paid?: Paid) {
  return source("skipmatch", !!skipmatchKey(env), paid, skipmatchTarget, "Needs a full name and an address",
    async (person, wanted, send, input) => {
      const res = await send("https://skipmatch.com/api/v1/searches", { method: "POST", body: JSON.stringify(person) });
      if (res.status === 504) throw Error("Skipmatch is still working on this one. The next Find picks it up.");
      if (res.status === 403) throw Error("Skipmatch refused. Check the key's permissions, its daily limit and the terms on skipmatch.com.");
      if (!res.ok) throw Error("Skipmatch HTTP " + res.status);
      const found = parseSkipmatch(await read(res), input, wanted);
      if (!found) throw new ReceiptUnavailable("review");
      return found;
    });
}

export function personalSources(env: Env, paid?: Paid): Vendor[] {
  // This stack belongs to a single workflow. A later alternate for the same
  // person cannot turn an earlier exact request into another paid city search.
  const submitted = new Set<string>();
  return [
    usaSkips(env, submitted, paid),
    usaSearch(env, submitted, paid),
    addressSource("skipreach", env, paid),
    millionPhones(env, paid),
    addressSource("fastappend", env, paid),
    skipMatch(env, paid),
  ];
}
