// Optional paid contact sources. A key can be present for other features.
// Never borrow trial credentials, call global fetch or initiate another search
// from a candidate list. Every request goes through the queue's paid transport.
import { usaBase } from "./ageProviders";
import { validEmail, validPhone } from "./individualProviders";
import { norm, street } from "./ownerSearch";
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
  if (!who || who.generation) return;
  return {
    who,
    address: { street: at.address, city: at.city.trim(), state: at.state.toUpperCase(), zip: at.zip },
  };
}

function rollName(input: TraceInput) {
  // The appraisal roll is surname first. Don't drop an unknown second owner
  // or silently strip a generational suffix before the vendor is asked.
  if (input.person || /[&/]|\b(?:and|et\s?(?:ux|vir|al)|jr|sr|ii|iii|iv)\b/i.test(input.name)) return;
  const match = /^([^,\s]+),?\s+([^,]+)$/.exec(input.name.trim());
  return match && officerName({ name: match[1] + ", " + match[2], source: "roll" });
}

// Use the same city key even if a street is later added to the record.
// A company owning property in a city is not proof the officer lives there.
function localCandidate(input: TraceInput) {
  const who = input.company ? officer(input)?.who : rollName(input);
  if (!who || who.generation) return;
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
  if (
    !returned ||
    returned.generation ||
    result.suffix ||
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
  const phones = rankPhones(
    (wanted.phone ? numbers : []).flatMap((p) => {
      const number = validPhone(text(row(p) ? p.number : p));
      if (!number) return [];
      return [
        {
          number,
          source,
          line: "personal" as const,
          type: phoneType(row(p) ? p.type : undefined),
          ...(row(p) &&
          (excluded(p) ||
            p.disconnected ||
            p.isConnected === false ||
            p.verified === false ||
            /fax/i.test(text(p.type)))
            ? { dnc: true }
            : {}),
        },
      ];
    }),
  ).filter((p) => !p.dnc);
  const blocked = new Set<string>();
  const emails = dedupeEmails(
    (wanted.email ? addresses : []).flatMap((e) => {
      const email = validEmail(text(row(e) ? e.email : e));
      if (!email) return [];
      if (row(e) && (excluded(e) || e.verified === false || /invalid|bounce|risky|spam/i.test(text(e.status))))
        blocked.add(email);
      return [{ email, source }];
    }),
  ).filter((e) => !blocked.has(e.email));
  return { ...(phones.length ? { phones } : {}), ...(emails.length ? { emails } : {}) };
}

async function read(res: Response, acceptRows = false): Promise<Row> {
  if (!res.ok || res.redirected) throw Error("Contact source HTTP " + res.status);
  if (Number(res.headers.get("Content-Length")) > 1_000_000) throw Error("Contact source reply too large");
  const data: unknown = await res.json().catch(() => undefined);
  if (acceptRows && Array.isArray(data)) return { rows: data };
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
  lookup: (who: T, wanted: Wanted, send: typeof fetch) => Promise<Found>,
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
      return lookup(who, wanted, paid(name, field === "phone" || (!field && wanted.phone), input));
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
    async ({ who, company }, wanted, send) => {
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
      return candidates(
        "millionphones",
        wanted,
        Array.isArray(data.phones) ? data.phones : list(data.phone_numbers),
        data.email_status === "verified" ? [data.email] : [],
      );
    },
  );
}

const usaJob = /^[a-zA-Z0-9_-]{1,80}$/;
// The only calls exempt from another reservation are reads of an existing
// USASkips job. Require a literal request URL, never an arbitrary Request.
export function isUsaSkipsRead(url: Parameters<typeof fetch>[0], init?: RequestInit) {
  return (
    typeof url === "string" &&
    init?.method === "GET" &&
    !init.body &&
    /^https:\/\/usaskips\.com\/api\/public\/v1\/jobs\/[a-zA-Z0-9_-]{1,80}(?:\/results\?page=1&size=500)?$/.test(url)
  );
}

function usaKey(env: Env) {
  const key = env.USASKIPS_API_KEY?.trim();
  return key && /^usk_[\w-]+$/.test(key) && key !== env.OUTREACH_USASKIPS_TRIAL_KEY?.trim() ? key : undefined;
}

// Same job API as the age importer, separately enabled, with exactly one
// name/address and a reference unconnected to the contact's database ID.
function usaSkips(env: Env, submitted: Set<string>, paid?: Paid) {
  const key = usaKey(env);
  return source(
    "usaskips",
    env.OUTREACH_USASKIPS_ENABLED === "true" && !!key,
    paid,
    personalIdentity,
    "Requires a named individual with a supported street and ZIP",
    async ({ who, address }, wanted, send) => {
      submitted.add(norm(who.short));
      const ref = crypto.randomUUID();
      const headers = { Authorization: "Bearer " + key };
      const jobs = usaBase + "/jobs";
      const response = await send(jobs, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        headers: { ...headers, "Content-Type": "application/json", "Idempotency-Key": ref },
        body: JSON.stringify({
          name: "Individual contact lookup",
          rows: [{ id: ref, first_name: who.first, last_name: who.last, ...address }],
        }),
      });
      // The metered transport archives the acknowledgement before this point.
      // An uncertain or delayed job must stay in review, never resubmit.
      if (!response.ok) throw Error("USASkips HTTP " + response.status);
      const review = () => new ReceiptUnavailable("review");
      const ack = await read(response).catch(() => {
        throw review();
      });
      if (typeof ack.job_id !== "string" || !usaJob.test(ack.job_id) || ack.credits_held !== 1) throw review();
      const path = jobs + "/" + ack.job_id;
      const get = async (url: string) => {
        const init = { method: "GET", credentials: "omit", redirect: "error", headers } as const;
        if (!isUsaSkipsRead(url, init)) throw review();
        let res: Response;
        try {
          res = await send(url, init);
        } catch (error) {
          if (error instanceof ReceiptUnavailable) throw error;
          throw review();
        }
        return read(res, url !== path).catch(() => {
          throw review();
        });
      };
      for (const delay of [0, 1000, 2000]) {
        if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
        const state = await get(path);
        if (state.job_id !== undefined && state.job_id !== ack.job_id) throw review();
        if (state.status === "pending" || state.status === "processing") continue;
        if (state.status !== "completed") throw review();
        const reply = await get(path + "/results?page=1&size=500");
        const results = reply.results ?? reply.rows;
        if (
          (reply.job_id !== undefined && reply.job_id !== ack.job_id) ||
          (reply.total !== undefined && reply.total !== 1) ||
          reply.has_more ||
          reply.next_page ||
          !Array.isArray(results) ||
          results.length !== 1 ||
          !row(results[0])
        )
          throw review();
        const result = results[0];
        const refIn = row(result.input) ? result.input.id : undefined;
        if ((result.id ?? refIn) !== ref || (refIn !== undefined && refIn !== ref)) throw review();
        const v = result.result ?? result;
        if (!row(v) || v.error) throw review();
        if (v.found === false || excluded(v) || excluded(result)) return {};
        if (!sameIdentity({ who, address }, v)) throw review();
        return candidates("usaskips", wanted, list(v.phones), list(v.emails));
      }
      throw review();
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
      if (!sameIdentity(id, body) || body.candidates || body.results || body.persons) return {};
      return candidates(name, wanted, list(body.phones), list(body.emails));
    },
  );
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
  ];
}
