// Server-only. A receipt answers two separate questions: what did the source
// bill, and can we attribute any candidates to this specific lookup?
import { validEmail, validPhone } from "./individualProviders";
import { dedupeEmails, rankPhones, sameCompany, splitName, vendors, type Found, type TraceInput } from "./skipTrace";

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

// Narrow a multi-person response *before* passing it to a source adapter.
// A last name by itself could belong to someone else at the same address.
const target = (input: TraceInput) => input.workEmail ? input.workEmail : input.person ? splitName(input.person.name, "person") : input.company ? {} : splitName(input.name);
function matchPerson(input: TraceInput, records: RecordValue[]) {
  const who = target(input);
  const first = word(who.first), last = word(who.last);
  if (!first || !last || first.length < 2) return;
  const matches = records.filter(p => {
    const nested = object(p.name) ? p.name : {};
    return word(p.first_name ?? p.firstName ?? nested.first) === first &&
      word(p.last_name ?? p.lastName ?? nested.last) === last;
  });
  if (matches.length === 1 && !matches[0].deceased) return matches[0];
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
    if (!people.some(p => p.first_name || p.last_name || p.firstName || p.lastName || p.full_name || p.name)) return false;
    const match = matchPerson(input, people);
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
    const response: unknown = JSON.parse(body);
    if (!object(response)) return problem(unparsed);
    const metaId = object(response.meta) && safeId(response.meta.request_id);
    if (metaId && !id) result.requestId = metaId;

    // Only the instant trace documents this per-hit billing contract. A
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

    let payload = response;
    let blocked = false;
    if (source === "tracerfy" || source === "batchdata" || source === "enformion") {
      const persons = source === "tracerfy" ? response.persons :
        source === "batchdata" && object(response.results) ? response.results.persons : [response.person];
      if (source === "batchdata" && Array.isArray(persons) && !persons.length) return result;
      if (source === "enformion" && !response.isError && response.person === null) return result;
      const person = matchPerson(input, rows(persons));
      if (!person) return problem(identity);
      blocked = Boolean(person.litigator || person.dnc || person.tcpa);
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
    const phones = rankPhones((found.phones ?? []).filter(p => validPhone(p.number)).map(p => ({
      number: p.number, type: p.type, source, ...(p.line && { line: p.line }),
      ...((blocked || p.dnc || p.litigator) && { dnc: true }),
      ...(p.litigator && { litigator: true }),
    })));
    const emails = dedupeEmails((found.emails ?? []).filter(e => validEmail(e.email)).map(e => ({ email: e.email, source })));
    if (!phones.length && !emails.length) return problem(missing);
    return { ...result, found: { phones, emails } };
  } catch {
    // Provider exceptions may echo private data. Only expose fixed reasons.
    return problem(unparsed);
  }
}
