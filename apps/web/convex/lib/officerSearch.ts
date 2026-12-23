// Discovery is per person, with the filing used locally to disambiguate.
// A search result is never itself clearance to call or email.
import { brand } from "./freeDiscovery";
import { validEmail, validPhone } from "./individualProviders";
import { mailbox, note, type Page, type Portfolio, type Report } from "./investorDiscovery";
import { norm, ownerMatch, searchIdentity } from "./ownerSearch";
import { isCompanyName, plainName, streetAddress, STATE_NAMES, type Email, type Phone, type TraceInput } from "./skipTrace";

const suffix = /(?:^|[ ,]+)(jr|sr|ii|iii|iv)\.?$/i;
const cityPattern = /^[\p{L} .'-]{2,55}$/u;
const has = (text: string, term: string) => !!term && (" " + text + " ").includes(" " + term + " ");

export function officerIdentity(p: TraceInput["person"]) {
  if (!p || /^\s*agent\s*$|\b(?:registered agent|agent for service|attorney|counsel)\b/i.test(p.title ?? ""))
    return;
  const raw = p.name.trim().replace(/\s+/g, " ");
  if (
    raw.length > 100 ||
    isCompanyName(raw) ||
    /\b(?:unknown|redacted|deceased|trustee|heirs?|estate|et al|and|agent|nominee)\b/i.test(raw)
  )
    return;
  // Filings use both "Reyes, Dana M., Jr." and "Dana M Reyes Jr.".
  const [left, right, extra] = raw.replace(suffix, "").split(/\s*,\s*/);
  if (extra !== undefined) return;
  const full = right ? right + " " + left.replace(suffix, "") : left;
  const generation = raw.match(suffix)?.[1] ?? left.match(suffix)?.[1];
  const parts = full.replace(/^(?:mr|mrs|ms|dr)\.? /i, "").split(" ");
  if (parts.length < 2 || parts.length > 5 || parts.some((w) => !/^\p{L}[\p{L}'’.-]{0,44}$/u.test(w))) return;
  // Initial-only names cannot safely be resolved to a first name.
  const first = parts[0],
    last = parts[parts.length - 1];
  if (norm(first).length < 2 || norm(last).length < 2 || parts.some((w) => !norm(w))) return;
  const name = [...parts, generation].filter(Boolean).join(" ");
  const short = first + " " + last;
  // A city or PO box can narrow a search but cannot establish a street match.
  const filed = streetAddress(p.address);
  const locality = p.address?.trim().match(/(?:^|,\s*)([\p{L} .'-]{2,55}?)(?:,\s*|\s+)([a-z]{2})(?:,?\s+\d{5}(?:-\d{4})?)?$/iu);
  const place = filed ?? (locality && STATE_NAMES[locality[2].toUpperCase()]
    ? { city: locality[1].trim(), state: locality[2].toUpperCase() }
    : undefined);
  const location = filed && searchIdentity({ name: short, mailing: filed }, "person");
  return { name, short, first, last, middle: parts.slice(1, -1), generation, place, location };
}

function towns(input: TraceInput, portfolio: Portfolio, place?: TraceInput["mailing"]) {
  return [place, input.mailing, { city: portfolio.city, state: "TX" }].flatMap((p) => {
    const st = p?.state?.toUpperCase(),
      city = p?.city?.trim();
    return st && STATE_NAMES[st] && city && cityPattern.test(city) ? [{ city, state: st }] : [];
  });
}
function affiliations(input: TraceInput, portfolio: Portfolio) {
  return [input.company, input.person?.via, portfolio.alias, ...portfolio.peers].filter(
    (v): v is string => !!v && /^[\p{L} .,'’&()-]{3,110}$/u.test(v) && brand(v).length >= 4,
  );
}

export function officerPlan(input: TraceInput, portfolio: Portfolio) {
  const who = input.company ? officerIdentity(input.person) : undefined;
  if (!who) return;
  const places = towns(input, portfolio, who.place);
  const local = places[0];
  if (!local) return;
  const town = local.city + ", " + local.state;
  const company = affiliations(input, portfolio)[0];
  const queries = [
    '"' + who.short + '" "' + town + '" directory phone number',
    '"' +
      who.name +
      '" ' +
      local.city +
      " " +
      STATE_NAMES[local.state] +
      " professional profile real estate direct email contact",
    company
      ? '"' + who.short + '" "' + company + '" owner manager office phone email'
      : '"' + who.short + '" ' + town + " real estate broker investor contact",
  ];
  return { name: who.name, queries, short: who.short, places };
}

const ignored =
  /\b(?:registered agent|service of process|attorney|counsel|fax|facsimile|deceased|obituary|relatives?|associates?|neighbors?|other residents?|former|previous|litigator|do not call|dnc|opted out|contractor|architect|tenant|assistant)\b/i;
const number = /(?<!\d)(?:\+?1[ .-]?)?\(?[2-9]\d{2}\)?[ .-]?[2-9]\d{2}[ .-]?\d{4}(?!\d)/g;
const role =
  "(?:owner|managing member|member|managing partner|partner|founder|principal|broker|president|manager|director|ceo)";
type Officer = NonNullable<ReturnType<typeof officerIdentity>>;

// Never combine unrelated snippets. An initial that contradicts a filing,
// or a different suffix, disqualifies a name even at the same address.
export function sameOfficerName(who: Officer, words: string) {
  const first = norm(who.first),
    last = norm(who.last);
  const variants = new Set([first + " " + last, last + " " + first]);
  if (who.middle.length) {
    const middle = norm(who.middle.join(" "));
    for (const m of [middle, middle[0]]) {
      variants.add(first + " " + m + " " + last);
      variants.add(last + " " + first + " " + m);
    }
  } else if (first && last) {
    const possible = words.match(new RegExp("\\b" + first + " [a-z] " + last + "\\b"));
    if (possible) variants.add(possible[0]);
  }
  for (const v of variants) {
    const found = words.match(new RegExp("\\b" + v + "\\b(?: (jr|sr|ii|iii|iv)\\b)?"));
    if (found && found[1] === who.generation?.toLowerCase()) return found[0];
  }
}

export function mentionsPlace(words: string, places: { city: string; state: string }[]) {
  return places.some(
    (p) => has(words, norm(p.city + " " + p.state)) || has(words, norm(p.city + " " + STATE_NAMES[p.state])),
  );
}

export function officerEvidence(input: TraceInput, portfolio: Portfolio, pages: Page[], stats: Report) {
  const who = input.company ? officerIdentity(input.person) : undefined;
  const phones = new Map<string, Phone>(),
    emails = new Map<string, Email>();
  if (!who) return { phones: [], emails: [] };
  const places = towns(input, portfolio, who.place);
  const businesses = affiliations(input, portfolio)
    .map(brand)
    .filter((b) => b !== plainName(who.short) && b !== plainName(who.name));
  for (const page of pages) {
    let url: URL;
    try {
      url = new URL(page.url);
    } catch {
      continue;
    }
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      /(^|\.)tdlr\.texas\.gov$/.test(url.hostname)
    )
      continue;
    for (const text of page.text.split(/\n\s*\n|…|\.{3}/)) {
      if (text.length > 850 || ignored.test(text)) continue;
      const stripped = text.replace(/https?:\/\/\S+|\S+@\S+/gi, " ");
      const words = norm(stripped);
      const name = sameOfficerName(who, words);
      if (!name) continue;
      const found = who.location && ownerMatch(who.location, [{ ...page, text }]);
      const linked =
        businesses.some((b) => has(plainName(stripped), b)) &&
        mentionsPlace(words, places) &&
        new RegExp("\\b(?:" + name + " (?:is (?:the )?)?" + role + "|" + role + " " + name + ")\\b").test(words);
      if (!linked && !found?.email && !found?.phone) continue;
      const source = linked ? "officer-affiliation" : "officer-address";
      const numbers = [...text.matchAll(number)];
      const ambiguous = new Set(numbers.map((m) => validPhone(m[0])).filter(Boolean)).size > 1;
      if (ambiguous) note(stats, "officerAmbiguousPhone");
      for (const match of ambiguous ? [] : numbers) {
        const n = validPhone(match[0]);
        if (!n || /^8(?:00|33|44|55|66|77|88)/.test(n)) continue;
        if (
          found?.phone !== n &&
          !(
            linked && /\b(?:phone|mobile|direct|cell|tel|call|office)\b\s*[:.-]?\s*$/i.test(text.slice(0, match.index))
          )
        )
          continue;
        phones.set(n, { number: n, type: "unknown", source });
      }
      for (const match of text.matchAll(/[\w.+%'-]+@[\w.-]+\.[a-z]{2,63}/gi)) {
        const email = validEmail(match[0]);
        if (email && (found?.email === email || (linked && mailbox(email, who.short) === "named")))
          emails.set(email, { email, source });
      }
    }
  }
  if (phones.size > 1) note(stats, "officerAmbiguousPhone");
  if (emails.size > 1) note(stats, "officerAmbiguousEmail");
  if (phones.size !== 1 && emails.size !== 1) note(stats, "officerNoMatch");
  return {
    phones: phones.size === 1 ? [...phones.values()] : [],
    emails: emails.size === 1 ? [...emails.values()] : [],
  };
}
