import type { MutationCtx } from "../_generated/server";
// Only public search snippets. Never follow result URLs or query a contact-data API.
// Names on the appraisal roll are surname first. Keep the street, ZIP and parcel
// local: we use them to reject namesakes, not as search terms.
import { splitName, STATE_NAMES, isCompanyName } from "./skipTrace";
import { birthEvidence, validBirthYear, combineBands, reportedAges, years, type AgeHints } from "./ownerAge";
import { validEmail, validPhone } from "./individualProviders";

export function individual(c: { name: string; company?: string; kinds: string[] }) {
  return (
    // A license holder's company is their brokerage. Other company rows
    // represent the entity, even if a decision maker has been found.
    c.kinds.length > 0 &&
    (c.company === undefined || c.kinds.includes("realtor")) &&
    !!c.name.trim() &&
    !isCompanyName(c.name) &&
    !/\b(?:ESTATE|HEIRS?|TRUSTEES?|BANK|FOUNDATION|DECEASED|ET AL|DECD|CHURCH|ASSOCIATION)\b/i.test(c.name)
  );
}

const FORMAL = /\b(?:REVOCABLE|IRREVOCABLE|REVO|REV|IRREV|LIVING|FAMILY|TESTAMENTARY|MARITAL|BYPASS|RESIDENCE|TRUST|TRUSTEES?|ESTATE|DECEASED|DECD|THE|OF)\b\.?/gi;
/** Whose estate it is: the person named may have died, so what is found carries a label. */
export const isEstate = (name: string) => /\b(?:ESTATE|DECEASED|DECD)\b/i.test(name) && !/\bREAL ESTATE\b/i.test(name);
/** The person a trust or estate is named for, surname first as on the roll. "Kung Family Trust" names nobody to search. */
export function trustPerson(c: { name: string; company?: string }) {
  if (c.company !== undefined || !/\bTRUST\b/i.test(c.name) && !isEstate(c.name)) return;
  const words = c.name.replace(FORMAL, " ").replace(/,/g, " ").trim().split(/\s+/).filter(Boolean);
  const suffix = /^(?:JR|SR|II|III|IV)\.?$/i.test(words.at(-1) ?? "") ? words.pop() : undefined;
  if (words.length < 2 || words.length > 3 || words.some(w => !/^[\p{L}'’.-]+$/u.test(w) || /^(?:AND|DE|LA|DEL|VAN|VON|BANK|CHURCH|HEIRS?|FOUNDATION|ASSOCIATION|LAND)$/i.test(w))) return;
  const initial = words.map(w => w.replace(/\./g, "").length === 1);
  if (initial.filter(x => !x).length < 2 || isCompanyName(words.join(" "))) return;
  // "Matson Ginger T" is surname first. "Martin C Meissner" is not, nor is the formal name of a living trust.
  const spoken = !initial.at(-1) && (words.length === 3 && initial[1] || /\bLIVING\b/i.test(c.name));
  const ordered = spoken ? [words.at(-1)!, ...words.slice(0, -1)] : words;
  return [...ordered, ...(suffix ? [suffix] : [])].join(" ");
}
/** The name the sources are asked for. */
export const searchName = (c: { name: string; company?: string }) => trustPerson(c) ?? c.name;

/**
 * Who gets the full source order, saved replies and labeled answers: investors, and on every other list the owners a
 * search can name, when the platform's owner asks. One whose name names nobody (heirs, a bank) keeps the ordinary
 * lookup by address. So do realtors and imported people, whose names aren't written surname first as the roll's are.
 */
export const fullPlan = (c: { name: string; company?: string; kinds: string[] }, atCost: boolean) =>
  c.kinds.includes("investor") ||
  (atCost && !c.kinds.includes("realtor") &&
    (c.company !== undefined || (c.kinds.some(k => k !== "custom") && (individual(c) || !!trustPerson(c)))));

type Owner = { name: string; kinds?: string[]; mailing: { city?: string; state?: string; address?: string; zip?: string } };
export const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export const street = (s: string) =>
  norm(s)
    .replace(
      /\b(street|road|avenue|drive|lane|boulevard|court|north|south|west|east|place|highway|parkway|suite|apartment)\b/g,
      (word) =>
        ({
          street: "st",
          road: "rd",
          avenue: "ave",
          drive: "dr",
          lane: "ln",
          boulevard: "blvd",
          court: "ct",
          north: "n",
          south: "s",
          west: "w",
          east: "e",
          place: "pl",
          highway: "hwy",
          parkway: "pkwy",
          suite: "ste",
          apartment: "apt",
        })[word] ?? word,
    )
    .replace(/\bp o box\b/g, "po box");
export function searchIdentity(owner: Owner, order?: "person"|"roll") {
  const { first, last } = splitName(owner.name, order ?? (owner.kinds?.includes("realtor") ? "person" : "roll"));
  const { address, city, state, zip } = owner.mailing;
  const st = state?.trim().toUpperCase();
  const word = /^\p{L}[\p{L}'’.-]{1,44}$/u;
  if (
    !first ||
    !last ||
    !word.test(first) ||
    !word.test(last) ||
    !city ||
    !/^[\p{L} .'-]{2,55}$/u.test(city) ||
    !st ||
    !/^[A-Z]{2}$/.test(st) ||
    !STATE_NAMES[st] ||
    !address ||
    !/\d/.test(address) ||
    street(address).length < 5
  )
    return;
  const name = norm(first + " " + last);
  if (norm(first).length < 2 || norm(last).length < 2) return;
  return {
    name,
    first: norm(first),
    last: norm(last),
    street: street(address),
    city: norm(city),
    state: st.toLowerCase(),
    zip: zip?.trim().match(/^\d{5}/)?.[0],
    query: '"' + first + " " + last + '" "' + city.trim() + ", " + st + '" contact phone email',
  };
}
type SearchIdentity = NonNullable<ReturnType<typeof searchIdentity>>;
type Page = { title: string; text: string; url: string; publishedDate?: string };
const has = (text: string, phrase: string) => (" " + text + " ").includes(" " + phrase + " ");
export function ownerMatch(
  owner: SearchIdentity,
  pages: Page[],
  includeAge = false,
): {
  phone?: string;
  email?: string;
  birth?: { year: number; domain: string };
  band?: AgeHints["band"];
  ageConflict?: boolean;
} {
  let hints: AgeHints = {};
  const birthYears = new Map<number, string>();
  const phones = new Set<string>(),
    emails = new Set<string>();
  for (const page of pages) {
    // Never combine identity signals across pages or across unrelated snippets.
    for (const snippet of page.text.split(/\n\s*\n|…|\.{3}/)) {
      if (
        snippet.length > 850 ||
        /\b(?:relatives?|associates?|neighbors?|previous address|other residents?|deceased|fax|obituary|litigator|do not call|opted out|dnc)\b/i.test(
          snippet,
        )
      )
        continue;
      // A name inside an email address must never count as identity evidence.
      const evidence = snippet.replace(/https?:\/\/\S+|\S+@\S+/gi, " ");
      const line = norm(evidence);
      if (
        !has(line, owner.name) &&
        !has(line, owner.last + " " + owner.first) &&
        !new RegExp("\\b" + owner.first + " [a-z] " + owner.last + "\\b").test(line)
      )
        continue;
      if (
        !has(street(evidence), owner.street) ||
        !(
          has(line, owner.city + " " + owner.state) ||
          has(line, owner.city + " " + norm(STATE_NAMES[owner.state.toUpperCase()])) ||
          (owner.zip && has(line, owner.zip))
        )
      )
        continue;
      if (includeAge) {
        for (const b of reportedAges(line, owner.first, owner.last, new URL(page.url).hostname, page.publishedDate))
          hints = combineBands(hints, b);
        for (const year of birthEvidence(line, owner.first, owner.last)) {
          const domain = new URL(page.url).hostname;
          birthYears.set(year, domain);
        }
      }
      for (const match of snippet.matchAll(/[\w.+%'-]+@[\w.-]+\.[a-z]{2,63}/gi)) {
        const email = validEmail(match[0]);
        if (!email) continue;
        const local = norm(email.split("@")[0]).replace(/ /g, "");
        if (
          local.includes(owner.last) &&
          (local.includes(owner.first) || local.startsWith(owner.first[0] + owner.last))
        )
          emails.add(email);
      }
      for (const match of snippet.matchAll(
        /(?<!\d)(?:\+?1[ .-]?)?\(?[2-9]\d\d\)?[ .-]?[2-9]\d\d[ .-]?\d{4}(?!\d)/g,
      )) {
        const phone = validPhone(match[0]);
        if (phone && !/^8(?:00|33|44|55|66|77|88)/.test(phone)) phones.add(phone);
      }
    }
  }
  const [year] = birthYears.keys();
  const domain = birthYears.get(year);
  const conflict =
    hints.conflict ||
    birthYears.size > 1 ||
    (hints.band && year && (years(hints.band)[0] > year || years(hints.band)[1] < year));
  const birth = !conflict && birthYears.size === 1 && validBirthYear(year) && domain ? { year, domain } : undefined;
  return {
    ...(birth ? { birth } : conflict ? { ageConflict: true } : hints.band ? { band: hints.band } : {}),
    phone: phones.size === 1 ? [...phones][0] : undefined,
    email: emails.size === 1 ? [...emails][0] : undefined,
  };
}

// Never borrow EXA_API_KEY or a general billing account. The explicit flag
// certifies that the dedicated team has no paid credits or payment method.
// Once the owner's own key is set this one is off: both may belong to the same
// Exa account, and shared searches must never reach the owner's card.
export const starterKey = (env: Record<string, string | undefined>) =>
  !ownerSearchKey(env) && env.OUTREACH_EXA_STARTER_ONLY === "true" ? env.OUTREACH_EXA_STARTER_KEY?.trim() || undefined : undefined;
/** The platform owner's own Exa account. It may be billed, so only the owner's lookups use it. */
export const ownerSearchKey = (env: Record<string, string | undefined>) => env.OUTREACH_EXA_KEY?.trim() || undefined;
/** Exa gives an account this much each calendar month before it charges. */
const EXA_FREE_MICROS = 10_000_000;
/** The older key counted each search before asking, answered or not, so one took less of the credit than its price. */
const OLDER_KEY_MICROS = 2_900;
/** Adds one search to the month's total and says how much of it the monthly credit covered. */
export async function countOwnerSearch(ctx: MutationCtx, micros: number) {
  const now = new Date().toISOString().slice(0, 7);
  const month = "owner-" + now;
  const usage = (key: string) => ctx.db.query("outreachLiteUsage").withIndex("by_month", q => q.eq("month", key)).unique();
  const row = await usage(month);
  // The older key's searches this month came out of the same credit.
  const before = (row?.reserved ?? 0) + ((await usage(now))?.reserved ?? 0) * OLDER_KEY_MICROS;
  if (row) await ctx.db.patch(row._id, { reserved: row.reserved + micros });
  else await ctx.db.insert("outreachLiteUsage", { month, reserved: micros });
  return Math.min(micros, Math.max(0, EXA_FREE_MICROS - before));
}
export const monthAfter = (time: number) => {
  const d = new Date(time);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 5);
};

// 2,500 x $0.004 in Starter credit across all organizations. No refund
// on network failures, and a provider-side exhaustion response always wins.
export async function reserveLite(ctx: MutationCtx) {
  const month = new Date().toISOString().slice(0, 7);
  const row = await ctx.db.query("outreachLiteUsage").withIndex("by_month", q => q.eq("month", month)).unique();
  if (row && row.reserved >= 2500) return false;
  if (row) await ctx.db.patch(row._id, { reserved: row.reserved + 1 });
  else await ctx.db.insert("outreachLiteUsage", { month, reserved: 1 });
  return true;
}
