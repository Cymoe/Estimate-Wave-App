// One candidate is one officer at one supported street. Never construct a
// cross-product of the company roster, properties and mailing addresses.
import { sha256 } from "./oauth";
import { officerIdentity } from "./officerSearch";
import { norm, street } from "./ownerSearch";
import { personalRequest } from "./personalSources";
import {
  fullTitle,
  mailingStreet,
  plainName,
  splitName,
  streetAddress,
  type Person,
  type TraceInput,
} from "./skipTrace";
import { qualifiedOfficer } from "./workIdentity";

export type PersonEvidence = {
  blocked?: boolean;
  officers?: Person[];
  residences?: { name: string; address: string }[];
};
export type PersonAlternative = {
  input: TraceInput & { person: Person };
  key: string;
  alternate: boolean;
  addressSource: "residence" | "filing";
};
type Address = TraceInput["mailing"];

export function sameEntity(a?: string, b?: string) {
  // companyKey omits LLC, Inc., etc. A family or address match alone is
  // insufficient to attribute a second company's officers to this one.
  const legal = (s?: string) =>
    plainName(s?.split(/\b(?:d[./ ]*b[./ ]*a|doing business as)\b/i, 1)[0].replace(/&/g, " AND "));
  const key = legal(a);
  return !!key && key === legal(b);
}

export function officerName(person?: Person) {
  if (!person || !qualifiedOfficer(person)) return;
  // A comma marks surname-first except for a trailing generation. Do not
  // turn "De La Cruz, Dana" into a paid search for "Dana Cruz".
  const left = person.name
    .trim()
    .replace(/(?:[ ,]+)(?:jr|sr|ii|iii|iv)\.?$/i, "")
    .split(",");
  if (left.length > 1 && (!left[1].trim() || /\s/.test(left[0].trim().replace(/ (jr|sr|ii|iii|iv)\.?$/i, "")))) return;
  return officerIdentity(person);
}

const priority = [
  /\b(?:managing (?:member|partner)|sole member|owner|general partner|chief executive officer|principal)\b/i,
  /\b(?:president|manager|director|chairman)\b/i,
  /\b(?:member|partner|officer|governing person|treasurer|secretary)\b/i,
];
function rank(title?: string) {
  const i = priority.findIndex((re) => re.test(title ?? ""));
  return i < 0 ? priority.length : i;
}

export function directOfficer(person?: Person): person is Person {
  return (
    !!person &&
    !person.via &&
    /^(?:tx-comptroller|comptroller|cobalt|opensosdata)$/i.test(person.source) &&
    (!person.title || rank(fullTitle(person.title)) < priority.length) &&
    !!officerName(person)
  );
}

type Filed = { name: string; title?: string; street?: string; city?: string; state?: string; zip?: string };

export function texasOfficers(company: string, filed: string | undefined, roster: readonly Filed[]): Person[] {
  if (!sameEntity(company, filed)) return [];
  const unique = new Map<string, Person>();
  for (const row of roster) {
    const person: Person = { name: row.name, source: "tx-comptroller" };
    if (row.title) person.title = fullTitle(row.title);
    if (!directOfficer(person)) continue;
    person.name = officerName(person)!.name;
    // Preserve a locality even when it can't drive an address-based lookup.
    const address = [row.street, row.city, row.state, row.zip?.slice(0, 5)].filter(Boolean).join(", ");
    if (address) person.address = address;
    const key = JSON.stringify([norm(person.name), street(address)]);
    if (!unique.has(key) || rank(person.title) < rank(unique.get(key)?.title)) unique.set(key, person);
  }
  return [...unique.values()].sort((a, b) => rank(a.title) - rank(b.title));
}

function addressParts(at: Address) {
  // ZIP+4 and missing ZIP on the same street should never incur a second
  // charge. Keep units, street numbers and city/state distinct.
  const line = street(at.address ?? "");
  return [line, norm(at.city ?? ""), norm(at.state ?? ""), line ? "" : (at.zip ?? "").slice(0, 5)];
}

function parts(first: string, last: string, at: Address) {
  return [norm(first), norm(last), ...addressParts(at)];
}

export async function personRequestKey(source: string, first?: string, last?: string, at?: Address) {
  if (!first || !last || !at || !norm(first) || !norm(last)) return;
  return sha256(JSON.stringify([source, ...parts(first, last, at)]));
}

// Mirror what the legacy adapters really sent, including surname-first
// mistakes and address fallbacks. For new searches pass the corrected input.
export async function personAttemptKey(source: string, input: TraceInput) {
  if (source !== "tracerfy" && source !== "enformion") {
    const target = personalRequest(source, input);
    if (!target) return;
    const { first, last, company } = target;
    if (!company) return personRequestKey(source, first, last, target);
    // MillionPhones bills the selected channels. Street variants and field
    // order do not change this request, but a phone vs an email does.
    const phone = !!input.requestedFields?.includes("phone");
    const email = !!input.requestedFields?.includes("email");
    if (!phone && !email) return;
    return sha256(
      JSON.stringify([source, norm(first), norm(last), plainName(company.replace(/&/g, " AND ")), phone, email]),
    );
  }
  const who = input.person ? splitName(input.person.name, "person") : input.company ? {} : splitName(input.name);
  const own = streetAddress(input.person?.address);
  const m = input.mailing;
  const at =
    own ??
    (source === "tracerfy"
      ? ((input.seller && !input.company && !input.person ? mailingStreet(m) : undefined) ?? input.property)
      : m.address && m.city && m.state
        ? m
        : (input.property ?? { city: m.city, state: m.state ?? "TX", zip: m.zip }));
  return personRequestKey(source, who.first, who.last, at);
}

function candidates(input: TraceInput, evidence: PersonEvidence) {
  if (!input.company || evidence.blocked) return [];
  const primary = directOfficer(input.person) ? officerName(input.person) : undefined;
  const officers = (evidence.officers ?? []).filter(directOfficer).sort((a, b) => rank(a.title) - rank(b.title));
  if (primary && input.person) officers.unshift(input.person);
  return officers.map((person) => {
    const who = officerName(person)!;
    const alternate = !primary || norm(who.name) !== norm(primary.name);
    const next = { ...input, person: { ...person, name: who.name } };
    if (alternate) {
      delete next.emails;
      delete next.workEmail;
    }
    return { who, input: next, alternate };
  });
}

// Track the most specific middle names even when a shorter primary appeared
// first. "Dana Reyes" cannot resolve "Dana Mae" vs "Dana Sue". The wire
// payload omits these distinctions, so neither record is safe to request.
function ambiguityCheck() {
  const conflicts = new Set<string>();
  const seen = new Map<string, { generation: string; middle: string[] }>();
  function record(key: string, who: NonNullable<ReturnType<typeof officerName>>) {
    const generation = norm(who.generation ?? "");
    const prior = seen.get(key) ?? { generation, middle: [] };
    if (prior.generation !== generation) conflicts.add(key);
    for (const [i, part] of who.middle.entries()) {
      const a = norm(part),
        b = prior.middle[i];
      if (b && (a.length === 1 || b.length === 1 ? a[0] !== b[0] : a !== b)) conflicts.add(key);
      if (!b || a.length > b.length) prior.middle[i] = a;
    }
    seen.set(key, prior);
  }
  return { conflicts, record };
}

// Company-only sources use no street and should pay at most once for all
// of a person's supported addresses. A contact's missing address is fine.
export function companyAlternatives(input: TraceInput, evidence: PersonEvidence = {}): PersonAlternative["input"][] {
  const options = new Map<string, PersonAlternative["input"]>();
  const { conflicts, record } = ambiguityCheck();
  for (const option of candidates(input, evidence)) {
    const { who } = option;
    const key = JSON.stringify([norm(who.first), norm(who.last)]);
    record(key, who);
    if (who.generation) continue;
    // A newer filing can supply the town missing from the saved record. A
    // supported street takes priority over the optional city-only search.
    const prior = options.get(key)?.person;
    if (
      !prior ||
      (who.place && !officerName(prior)?.place) ||
      (streetAddress(option.input.person.address) && !streetAddress(prior.address))
    )
      options.set(key, option.input);
  }
  return [...options].flatMap(([key, option]) => (conflicts.has(key) ? [] : [option]));
}

export function personAlternatives(input: TraceInput, evidence: PersonEvidence = {}): PersonAlternative[] {
  const options = new Map<string, PersonAlternative>();
  const { conflicts, record } = ambiguityCheck();
  for (const { who, input: next, alternate } of candidates(input, evidence)) {
    const names = splitName(who.name, "person");
    if (names.first !== who.first || names.last !== who.last) continue;
    const add = (address: string | undefined, addressSource: PersonAlternative["addressSource"]) => {
      const at = streetAddress(address);
      if (!at || !address || /\b(?:care of|mailbox|c[ /]o)\b/i.test(address)) return;
      const key = JSON.stringify(parts(who.first, who.last, at));
      record(key, who);
      const old = options.get(key);
      if (old && (old.addressSource === "residence" || addressSource === "filing")) return;
      const candidate = { ...next, person: { ...next.person, address } };
      options.set(key, { key, input: candidate, alternate, addressSource });
    };
    for (const residence of evidence.residences ?? []) {
      if (norm(residence.name) === norm(who.name)) add(residence.address, "residence");
    }
    add(next.person.address, "filing");
  }
  return [...options.values()]
    .filter((option) => !conflicts.has(option.key))
    .sort(
      (a, b) =>
        Number(a.alternate) - Number(b.alternate) ||
        Number(b.addressSource === "residence") - Number(a.addressSource === "residence"),
    );
}
