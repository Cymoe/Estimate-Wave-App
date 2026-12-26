// Server-only. A receipt answers two separate questions: what did the source
// bill, and can we attribute any candidates to this specific lookup?
import { parseAddressLookup, parseSkipmatch } from "./personalSources";
import { street } from "./ownerSearch";
import { officerName } from "./personAlternatives";
import { validEmail, validPhone } from "./individualProviders";
import { dedupeEmails, phoneType, rankPhones, sameCompany, splitName, streetAddress, vendors, type Found, type TraceInput } from "./skipTrace";

export type ReceiptAnalysis = {
  billed: "hit" | "miss" | "unknown";
  credits?: number;
  requestId?: string;
  reason?: string;
  /** Private candidates only. Never a screening or verification decision. */
  found: Found;
};

type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue => !!value && typeof value === "object" && !Array.isArray(value);
const rows = (value: unknown) => Array.isArray(value) ? value.filter(object) : [];
const word = (value: unknown) => typeof value === "string" ? value.trim().toUpperCase() : "";
const safeId = (value: unknown) => typeof value === "string" &&
  /^(?:req[_-][a-z0-9_-]{1,90}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(value) ? value : undefined;

const identity = "The response did not identify a single matching person.";
const unparsed = "The saved response could not be read.";
const missing = "No usable phone or email was returned for the matching person.";
const doNotCall = (r: RecordValue) => Boolean(r.dnc || r.doNotCall || r.do_not_call || r.isDNC || r.litigator || r.tcpa);

// Narrow a multi-person response *before* passing it to a source adapter.
// A last name by itself could belong to someone else at the same address.
const target = (input: TraceInput) => input.workEmail ? input.workEmail : input.person ? splitName(input.person.name, "person") : input.company ? {} : splitName(input.name);
// A conflicting alias must not be hidden by the first spelling present.
function nameFields(row: RecordValue, part: string) {
  const nested = object(row.name) ? row.name : {};
  return [row, nested].flatMap(n => [n[part + "_name"], n[part + "Name"], n[part]])
    .filter(value => value != null && value !== "").map(word);
}
function matchPerson(input: TraceInput, records: RecordValue[], strict = false) {
  const who = target(input);
  const first = word(who.first), last = word(who.last);
  if (first.length < 2 || last.length < 2) return;
  const matches = records.filter(p => nameFields(p, "first").includes(first) && nameFields(p, "last").includes(last));
  if (matches.length !== 1) return;
  const person = matches[0];
  if (person.deceased || person.isDeceased || person.is_deceased || person.opted_out || person.suppressed ||
    nameFields(person, "first").some(v => v !== first) || nameFields(person, "last").some(v => v !== last))
    return;
  if (strict) {
    if (input.workEmail) return;
    const requested = officerName(input.person);
    if (input.person && (!requested || word(requested.first) !== first || word(requested.last) !== last)) return;
    const nested = object(person.name) ? person.name : {};
    const suffixes = [person.suffix, nested.suffix, person.nameSuffix, nested.nameSuffix].filter(Boolean).map(word);
    const generation = word(requested?.generation);
    if ((generation && !suffixes.length) || suffixes.some(v => v.replace(/\.$/, "") !== generation)) return;
    const middle = word(requested?.middle[0]).replace(/\.$/, "");
    if (middle && nameFields(person, "middle").some(value => {
      const observed = value.replace(/\.$/, "");
      return middle.length === 1 || observed.length === 1 ? middle[0] !== observed[0] : middle !== observed;
    })) return;
  }
  return person;
}

/** Contact/Enrich found nobody: it says so, and nothing in the reply names or reaches anyone. Only matches are billed. */
function noEnformionMatch(response: RecordValue) {
  const { person, isError, message, error } = response;
  if (response.suppressed || response.opted_out) return false;
  const holds = (v: unknown): boolean => Array.isArray(v) ? v.some(holds) : object(v) ? Object.values(v).some(holds) : v != null && v !== "" && v !== false && v !== 0;
  if (holds(person) || records(response).some(r => ["persons", "people", "results", "candidates", "phones", "emails"].some(key => holds(r[key])))) return false;
  if (isError) return /\bno\b[^.]*\bmatch/i.test(JSON.stringify([message, object(error) && error.warnings])) && !(object(error) && holds(error.inputErrors));
  return isError === false || person === null;
}

// Contact/Enrich returns its best suggestion. A name-free or conflicted
// suggestion is not enough evidence to publish the contact on this owner.
export function isAmbiguousEnformion(input: TraceInput, body: unknown): boolean {
  try {
    const response: unknown = typeof body === "string" ? JSON.parse(body) : body;
    if (object(response) && noEnformionMatch(response)) return false;
    if (!object(response) || response.isError || response.persons != null || response.suppressed || response.opted_out)
      return true;
    return response.person !== null && !matchPerson(input, rows([response.person]), true);
  } catch {
    return true;
  }
}

// A reply saying this person has died or must not be contacted ends the
// lookup everywhere. The mark must be on the person asked for, or on a reply
// that names nobody else. One on a relative, a neighbor or a single number
// does not count. Any other doubtful reply only rules out its own source.
const marked = (r: RecordValue) => Object.entries(r).some(([key, v]) =>
  !!v && /^(?:is)?(?:deceased|suppressed|optedout|optout|litigator|tcpa|donotcontact)$/i.test(key.replace(/[_-]/g, "")));
function records(value: unknown): RecordValue[] {
  if (Array.isArray(value)) return value.flatMap(records);
  return object(value) ? [value, ...Object.entries(value).filter(([key]) => key !== "name").flatMap(([, v]) => records(v))] : [];
}
function whose(input: TraceInput) {
  const who = target(input);
  const first = word(who.first), last = word(who.last);
  const named = (r: RecordValue) => typeof r.name === "string" && r.name.trim() !== "" || nameFields(r, "first").length > 0 || nameFields(r, "last").length > 0;
  const asked = (r: RecordValue) => {
    if (!first || !last) return false;
    if (nameFields(r, "first").includes(first) && nameFields(r, "last").includes(last)) return true;
    const full = splitName(typeof r.name === "string" ? r.name : "", "person");
    return word(full.first) === first && word(full.last) === last;
  };
  return { asked, named };
}
export function doNotPursue(input: TraceInput, body: string): boolean {
  try {
    const all = records(JSON.parse(body));
    if (!all.length) return false;
    const { asked, named } = whose(input);
    if (all.some(r => marked(r) && asked(r))) return true;
    return marked(all[0]) && !all.some(r => named(r) && !asked(r));
  } catch {
    return false;
  }
}

// The platform's owner sees everything found for the person asked for. A mark
// on that person moves onto each of their numbers and addresses as a label,
// so the reply can still be read. Someone else's records are left alone.
const MARKS: Record<string, string> = { deceased: "reported deceased", suppressed: "suppressed", optedout: "opted out", optout: "opted out", donotcontact: "do not contact" };
const plain = (key: string) => key.replace(/[_-]/g, "").toLowerCase().replace(/^is(?=deceased|suppressed|optedout|optout|litigator|tcpa|donotcontact|dnc)/, "");
type Said = { marked?: string; dnc?: boolean; litigator?: boolean };
/** Takes the marks off a record and says what they were. */
function lift(r: RecordValue): Said {
  const said: Said = {};
  for (const [key, v] of Object.entries(r)) {
    const name = plain(key);
    if (!v) continue;
    if (MARKS[name]) said.marked ??= MARKS[name];
    else if (name === "litigator" || name === "tcpa") said.litigator = true;
    else if (name === "dnc" || name === "donotcall") said.dnc = true;
    else continue;
    delete r[key];
  }
  return said;
}
export function labelMarks(input: TraceInput, body: string): { body: string; marks: Map<string, string> } {
  const marks = new Map<string, string>();
  try {
    const root: unknown = JSON.parse(body);
    const all = records(root);
    if (!all.length) return { body, marks };
    const { asked, named } = whose(input);
    const others = all.some(r => named(r) && !asked(r));
    const people = all.filter(r => asked(r) || (r === all[0] && (!others || object(r.person) && asked(r.person) || rows(r.persons).some(asked))));
    if (!people.length) return { body, marks };
    const person: Said = Object.assign({}, ...people.map(lift));
    const note = (value: unknown, label?: string) => {
      if (!label || typeof value !== "string") return;
      const key = validPhone(value) ?? validEmail(value);
      if (key) marks.set(key, label);
    };
    for (const r of people) {
      for (const list of ["phones", "phoneNumbers", "phone_numbers", "emails"]) {
        if (!Array.isArray(r[list])) continue;
        r[list] = r[list].map(value => {
          const own = object(value) ? lift(value) : {};
          const { marked, dnc, litigator } = { ...person, ...own };
          note(object(value) ? value.number ?? value.phone ?? value.email ?? value.address : value, marked);
          const line = list !== "emails";
          if (!marked && !(line && (dnc || litigator))) return value;
          return { ...(object(value) ? value : line ? { number: value } : { email: value }),
            ...(marked && { marked }), ...(line && dnc && { dnc }), ...(line && litigator && { litigator }) };
        });
      }
      for (const key of ["email", "phone", "mobile_number"]) note(r[key], person.marked);
    }
    return { body: JSON.stringify(root), marks };
  } catch {
    return { body, marks };
  }
}
/** Puts the labels back on what an adapter kept. */
export function withMarks(found: Found, marks: Map<string, string>): Found {
  return { ...found,
    ...(found.phones && { phones: found.phones.map(p => marks.has(p.number) ? { ...p, marked: marks.get(p.number) } : p) }),
    ...(found.emails && { emails: found.emails.map(e => marks.has(e.email) ? { ...e, marked: marks.get(e.email) } : e) }) };
}

const DOUBT = "may be someone else";
const ELSEWHERE = "address doesn't match, " + DOUBT;
const OTHER_NAME = "listed under another name, " + DOUBT;
/** How sure we are that a labeled phone or email is this person's: 0 is theirs, 2 is the least sure. */
export const doubt = (marked?: string) => marked === OTHER_NAME ? 2 : marked?.endsWith(DOUBT) ? 1 : 0;

/** What a reply held in the identity check contains, each with the reason in its label. Only for the platform's owner. */
export function mismatched(source: string, input: TraceInput, body: string): Found {
  try {
    const root: unknown = JSON.parse(body);
    if (!object(root) || root.error || root.isError || root.found === false || root.hit === false) return {};
    const people = source === "usaskips" || source === "skipmatch" ? rows([root]) : source === "tracerfy" ? rows(root.persons) :
      source === "enformion" ? rows([root.person]) : [];
    const { asked, named } = whose(input);
    const from = streetAddress(input.person?.address) ?? input.mailing;
    const label = (p: RecordValue) => {
      if (source === "skipmatch") return p.name_check ? OTHER_NAME : DOUBT;
      if (!asked(p)) return named(p) ? OTHER_NAME : DOUBT;
      const at = source === "usaskips" && typeof p.current_address === "string" && p.current_address;
      return at && street(at) !== street([from.address, from.city, from.state, from.zip].filter(Boolean).join(" ")) ? ELSEWHERE : DOUBT;
    };
    // labelMarks has already moved "deceased" and the like onto the phones and emails.
    const already = (r: RecordValue) => typeof r.marked === "string" && r.marked ? r.marked : undefined;
    const found = people.map(p => {
      const reason = label(p);
      const { marked = reason, dnc, litigator } = lift(p);
      const phones = (Array.isArray(p.phones) ? p.phones : []).flatMap((value: unknown) => {
        const own = object(value) ? value : { number: value };
        const said = lift(own);
        const number = validPhone(String(own.number ?? own.phone ?? ""));
        if (!number || own.disconnected || own.isConnected === false || own.verified === false || /fax/i.test(String(own.type ?? ""))) return [];
        return [{ number, source, type: phoneType(own.line_type ?? own.type), marked: said.marked ?? already(own) ?? marked,
          ...((dnc || said.dnc) && { dnc: true }), ...((litigator || said.litigator) && { litigator: true }) }];
      });
      const emails = (Array.isArray(p.emails) ? p.emails : []).flatMap((value: unknown) => {
        const own = object(value) ? value : { email: value };
        const said = lift(own);
        const email = validEmail(String(own.email ?? own.address ?? ""));
        if (!email || own.invalid || own.verified === false || /invalid|bounce|risky|spam/i.test(String(own.status ?? ""))) return [];
        return [{ email, source, marked: said.marked ?? already(own) ?? marked }];
      });
      return { phones, emails, order: doubt(reason) };
    }).sort((a, b) => a.order - b.order);
    return { phones: found.flatMap(f => f.phones), emails: found.flatMap(f => f.emails) };
  } catch {
    return {};
  }
}

// The live adapter takes everyone with the requested surname, falling back
// to the entire response. Flag any explicitly named reply where that could
// add a different person's fields. Older nameless payloads keep their
// existing behavior in the live adapter, but never qualify for recovery.
export function isAmbiguousTrace(input: TraceInput, body: unknown): boolean {
  try {
    const response: unknown = typeof body === "string" ? JSON.parse(body) : body;
    if (!object(response) || response.hit === false) return false;
    const people = rows(response.persons);
    if (!people.some(p => p.first_name || p.last_name || p.firstName || p.lastName || p.full_name || p.name || p.first || p.last)) return !!input.requestedFields;
    const match = matchPerson(input, people, true);
    if (!match) return true;
    const last = word(target(input).last);
    const same = people.filter(p => word(p.last_name) === last);
    const retained = same.length ? same : people;
    return retained.length !== 1 || retained[0] !== match;
  } catch {
    return true;
  }
}

// A few field variants can be interpreted safely *after* identity checks.
// Never collect loose strings from other people or arbitrary nested fields.
function traceFields(person: RecordValue) {
  const phones = Array.isArray(person.phones) ? person.phones.map(p => {
    if (typeof p === "string") return { number: p };
    if (!object(p)) return {};
    return { ...p, number: p.number ?? p.phone, dnc: Boolean(p.dnc || p.tcpa || p.litigator) };
  }) : [];
  const emails = Array.isArray(person.emails) ? person.emails.map(e => object(e) ? e.email ?? e.address : e) : [];
  return { ...person, phones, emails: emails.filter(e => typeof e === "string") };
}

export async function analyzeReceipt(
  source: string, body: string, status: number, input: TraceInput, requestId?: string,
): Promise<ReceiptAnalysis> {
  const result: ReceiptAnalysis = { billed: "unknown", found: {} };
  const problem = (reason: string): ReceiptAnalysis => ({ ...result, reason });
  const id = safeId(requestId);
  if (id) result.requestId = id;
  if (!(status >= 200 && status < 300)) return problem("The provider did not return a successful response.");
  try {
    const raw: unknown = JSON.parse(body);
    const response = source === "usaskips" && Array.isArray(raw) ? { rows: raw } : raw;
    if (!object(response)) return problem(unparsed);
    const metaId = object(response.meta) && safeId(response.meta.request_id);
    if (metaId && !id) result.requestId = metaId;

    // The instant trace documents this per-hit billing contract. A
    // DNC hit, HTTP 200, or a usable field is never evidence of a charge.
    if (source === "tracerfy") {
      const { credits_deducted: credits, hit, persons, persons_count: count } = response;
      if (typeof credits === "number" && Number.isSafeInteger(credits) && credits >= 0) {
        result.credits = credits;
        if (credits > 0) result.billed = "hit";
      }
      if (hit === false && (credits === 0 || credits === undefined)) result.billed = "miss";
      if (hit === true && credits === undefined) result.reason = "The source reported a hit without confirming the credit charge.";
      if (typeof hit !== "boolean" || (credits !== undefined && (result.credits === undefined || hit !== (result.credits > 0))))
        return problem("The hit and credit details are incomplete or inconsistent.");
      if (id && metaId && metaId !== id) return problem("The request identifiers disagree.");
      if ((count !== undefined && count !== (Array.isArray(persons) ? persons.length : 0)) ||
          (persons !== undefined && !Array.isArray(persons)) || (!hit && rows(persons).length))
        return problem("The returned person count is inconsistent.");
      if (!hit) return result;
      if (!rows(persons).length) return problem("The source reported a hit without a person record.");
    }

    // A candidate list and the old batch responses do not establish
    // identity. Direct address lookups below must pass the live adapter's
    // attribution rules before either field can be considered for reuse.
    if (source === "usaskips-search") {
      if (response.total === 0 && Array.isArray(response.results) && !response.results.length &&
          !response.has_more && !response.next_page) return result;
      return problem(rows(response.results).length
        ? "A name and locality alone cannot confirm identity. Verify the street before using these results."
        : unparsed);
    }
    if (source === "usaskips" && ("found" in response || "credits_charged" in response) && !response.job_id) {
      if (status !== 200) return problem(unparsed);
      // A reported charge can be genuine even for a wrong person. Keep
      // the evidence separate from permission to reuse either channel.
      if (response.credits_charged === 1) {
        result.credits = 1;
        result.billed = "hit";
      }
      const found = parseAddressLookup(source, input, response);
      if (!found) return problem(identity);
      return response.found === false
        ? { ...result, billed: "miss", credits: 0 }
        : { ...result, found };
    }
    if (source === "usaskips") {
      // Legacy job receipts lack the live row reference used for validation.
      // Keep them for review. They must never supply replay candidates.
      const entries = response.results ?? response.rows;
      if (!Array.isArray(entries) || entries.length !== 1 || !object(entries[0]) ||
          response.has_more || response.next_page || (response.total !== undefined && response.total !== 1))
        return problem("USASkips has no confirmed final result. Check job status before retrying.");
      const value = entries[0].result ?? entries[0];
      if (!object(value) || value.error) return problem(unparsed);
      return result;
    }
    if (source === "skipmatch") {
      const { charged_cents: cents } = response;
      if (typeof cents === "number") result.billed = cents > 0 ? "hit" : "miss";
      const found = parseSkipmatch(response, input);
      return found ? { ...result, found } : problem(identity);
    }
    if (source === "skipreach" || source === "fastappend") {
      const found = status === 200 && parseAddressLookup(source, input, response);
      return found ? { ...result, found } : problem(identity);
    }
    if (source === "millionphones") {
      if (response.found === false) return result;
      if (response.error || response.candidates || response.results || response.persons ||
          !object(response.person)) return problem(unparsed);
      return result;
    }
    let payload = response;
    let blocked = false;
    const blockedNumbers = new Set<string>();
    const unusableNumbers = new Set<string>();
    const unusableEmails = new Set<string>();
    if (source === "tracerfy" || source === "batchdata" || source === "enformion") {
      const persons = source === "tracerfy" ? response.persons :
        source === "batchdata" && object(response.results) ? response.results.persons : [response.person];
      if (source === "batchdata" && Array.isArray(persons) && !persons.length) return result;
      if (source === "enformion") {
        if (isAmbiguousEnformion(input, response)) return problem(identity);
        if (noEnformionMatch(response)) return { ...result, billed: "miss" };
      }
      const person = matchPerson(input, rows(persons), source !== "batchdata");
      if (!person) return problem(identity);
      blocked = doNotCall(person) || doNotCall(response);
      for (const phone of rows(person.phones)) {
        const raw = phone.number ?? phone.phone;
        const number = typeof raw === "string" ? validPhone(raw) : undefined;
        if (number && doNotCall(phone)) blockedNumbers.add(number);
        if (number && (phone.isConnected === false || phone.suppressed || phone.opted_out)) unusableNumbers.add(number);
      }
      for (const contact of rows(person.emails)) {
        const raw = contact.email ?? contact.address;
        const email = typeof raw === "string" ? validEmail(raw) : undefined;
        if (email && (contact.suppressed || contact.opted_out || contact.invalid ||
            /^(invalid|bounced|spam)$/i.test(word(contact.status)))) unusableEmails.add(email);
      }
      payload = source === "tracerfy" ? { persons: [traceFields(person)] } :
        source === "batchdata" ? { results: { persons: [person] } } : response;
    } else if (source === "hunter" || source === "leadmagic" || source === "leadmagic-mobile") {
      const record = source === "hunter" ? response.data : response;
      if (record === null || (object(record) && record[source === "leadmagic-mobile" ? "mobile_number" : "email"] === null)) return result;
      if (!object(record) || !matchPerson(input, [record])) return problem(identity);
    } else if (source === "cobalt" || source === "opensosdata") {
      if (source === "cobalt" && Array.isArray(response.results) && !response.results.length && !response.retryId) return result;
      if (source === "opensosdata" && response.success === true && !response.data && response.total_results === 0) return result;
      const matches = rows(source === "cobalt" ? response.results : [response.data])
        .filter(row => input.company && sameCompany(input.company, word(row.title ?? row.entityName)) === 3);
      if (matches.length !== 1) return problem("The response did not identify a single matching company.");
      // Never re-enter Cobalt's polling loop for a partial receipt.
      if (source === "cobalt") payload = { results: matches };
    } else {
      // Carrier checks, email verification and DNC receipts do not discover
      // contacts. Replaying them must never mark a candidate safe.
      return result;
    }

    // Both transport slots are local and the environment contains no keys.
    // No live request, retry, verifier, screening or wallet path is available.
    const read: typeof fetch = async () => new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
    const vendor = vendors({}, read, read).find(v => v.name === source);
    if (!vendor || vendor.applies?.(input)) return problem("The original lookup is missing required details.");
    const found = await vendor.trace(input);
    if (source === "cobalt" || source === "opensosdata") {
      if (!found.person) return problem("No officer was returned for the matching company.");
      return { ...result, found: { person: found.person } };
    }

    // Keep blocks and merge duplicates. Do not carry over any positive
    // verification, connected status, or clearance from the provider.
    const phones = rankPhones((found.phones ?? []).filter(p => validPhone(p.number) && !unusableNumbers.has(validPhone(p.number)!)).map(p => ({
      number: p.number, type: p.type, source, ...(p.line && { line: p.line }),
      ...((blocked || p.dnc || p.litigator || blockedNumbers.has(validPhone(p.number)!)) && { dnc: true }),
      ...(p.litigator && { litigator: true }),
    })));
    const emails = dedupeEmails((found.emails ?? []).filter(e => validEmail(e.email) && !unusableEmails.has(validEmail(e.email)!)).map(e => ({ email: e.email, source })));
    if (!phones.length && !emails.length) return problem(missing);
    return { ...result, found: { phones, emails } };
  } catch {
    // Provider exceptions may echo private data. Only expose fixed reasons.
    return problem(unparsed);
  }
}
