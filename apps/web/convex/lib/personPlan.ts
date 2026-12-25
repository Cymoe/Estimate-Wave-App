// Coordinates one confirmed lookup. A company may have several real people,
// but a lookup result belongs to exactly one of them, never to the whole roster.
import { receiptFor, type Held } from "../outreachReceipts";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { savedContactEvidence, type SavedEvidenceCache } from "../savedContactEvidence";
import { validEmail, validPhone } from "./individualProviders";
import { unusualName } from "./personalSources";
import { companyAlternatives, officerName, personAlternatives, personAttemptKey } from "./personAlternatives";
import { personalSource } from "./fieldPlan";
import { doubt } from "./lookupReceipt";
import { dedupeEmails, rankPhones, type TraceInput, type Field, type Found, type Person, type Vendor } from "./skipTrace";

type Job = { contactId: Id<"outreachContacts">; queueId: Id<"outreachQueue">; listId?: Id<"outreachLists"> };
type Target = { input: TraceInput; note?: string };
export type ContactPlan = {
  reuse: Vendor[];
  /** A saved reply said not to pursue this person. A doubtful reply only skips its own source, in targets. */
  stop?: boolean;
  targets: (vendor: Vendor) => Target[];
  accept: (input: TraceInput, result: Found, fields: Field[]) => Promise<Found>;
};

export function buildPersonPlan(ctx: ActionCtx, job: Job, requested: Field[], held: Held = { phones: [], emails: [], marks: new Map() }, ordinary = false) {
  const mark = (item: { marked?: string }, key: string) => {
    const marked = item.marked ?? held.marks.get(key);
    return marked ? { marked } : {};
  };
  const fields = requested.filter((f): f is "phone" | "email" => f === "phone" || f === "email");
  const cache: SavedEvidenceCache = new Map();
  let identity: string | undefined;
  let stopped = false;
  // Suppressions apply equally to local, shared, web and paid evidence.
  async function permitted(candidate: { number?: string; address?: string; labeled?: boolean }) {
    if (!identity) {
      const context = await ctx.runQuery(internal.waterfallDiscovery.context, { job, fields });
      if (!context) return false;
      identity = context.identity;
    }
    return ctx.runQuery(internal.waterfallDiscovery.allowed, { job, fields, identity, ...candidate });
  }
  async function guard(result: Found): Promise<Found> {
    const clean = { ...result };
    if (result.phones?.length) {
      clean.phones = [];
      for (const p of result.phones.slice(0, 12)) {
        const number = validPhone(p.number);
        if (!number || p.grade === "F") continue;
        const line = {...p, number, ...mark(p, number)};
        if (!p.dnc && !p.litigator && !line.marked && await permitted({number})) clean.phones.push(line);
        else held.phones.push(line);
      }
    }
    if (result.emails?.length) {
      clean.emails = [];
      for (const e of result.emails.slice(0, 12)) {
        const address = validEmail(e.email);
        if (!address || e.nameMatch === false || e.grade === "F") continue;
        const inbox = {...e, email:address, ...mark(e, address)};
        if (!inbox.marked && await permitted({address})) clean.emails.push(inbox);
        else held.emails.push(inbox);
      }
    }
    return clean;
  }
  async function attempt(source: string, input: TraceInput) {
    if (!personalSource(source)) return;
    const fingerprint = await personAttemptKey(source, input);
    if (!identity || !fingerprint) throw Error("No confirmed person for this search.");
    return { identity, fingerprint };
  }
  async function prepare(input: TraceInput, roster: Person[]): Promise<ContactPlan> {
    const evidence = input.company
      ? await ctx.runQuery(internal.alternatePeople.records, { job, fields, officers: roster, identity })
      : await ctx.runQuery(internal.waterfallDiscovery.context, { job, fields });
    if (!evidence || (identity && evidence.identity !== identity))
      throw Error("Contact is no longer eligible. No new lookup was approved.");
    identity = evidence.identity;
    const options = "officers" in evidence ? evidence : {};
    const streets = input.company ? personAlternatives(input, options).map(t => t.input) : [input];
    const people = input.company ? companyAlternatives(input, options) : [input];
    const reuse: Vendor[] = [];
    const targets: {input: TraceInput; covered: string[]; review: string[]}[] = [];
    // The archived reply cache is local to this one org, list and queue row.
    // Even a missing or outdated address must not prevent the earlier
    // receipt from being inspected. Never import based on a city alone.
    const historical = !streets.length ? await savedContactEvidence(ctx, job, input, fields, cache, held) : undefined;
    let stop = !!historical?.stop;
    for (const who of streets) {
      const saved = await savedContactEvidence(ctx, job, who, fields, cache, held);
      if (saved.vendor) {
        const vendor = saved.vendor;
        reuse.push({ ...vendor, trace: (_, f) => vendor.trace(who, f) });
      }
      stop ||= !!saved.stop;
      targets.push({input:who, covered:saved.covered, review:saved.review});
    }
    // One person, once: the officer at their own street if we have it, else by the rental's address.
    const named = people[0];
    const last = named && (streets.find(s => s.person?.name === named.person?.name) ?? named);
    let lastTarget = targets.find(t => t.input === last);
    if (last && !lastTarget && await personAttemptKey("skipmatch", last)) {
      const saved = await savedContactEvidence(ctx, job, last, fields, cache, held);
      if (saved.vendor) reuse.push({ ...saved.vendor, trace: (_, f) => saved.vendor!.trace(last, f) });
      stop ||= !!saved.stop;
      lastTarget = { input: last, covered: saved.covered, review: saved.review };
    }
    // Off the investor lists, an officer with no home address is still asked about at the company's, as before.
    let atCompany: (typeof targets)[number] | undefined;
    if (ordinary && input.company && !streets.length && officerName(input.person)) {
      const saved = await savedContactEvidence(ctx, job, input, fields, cache, held);
      if (saved.vendor) reuse.push({ ...saved.vendor, trace: (_, f) => saved.vendor!.trace(input, f) });
      stop ||= !!saved.stop;
      atCompany = { input, covered: saved.covered, review: saved.review };
    }
    stopped ||= stop;
    return {
      reuse,
      stop,
      targets(v) {
        if (!personalSource(v.name)) return [{input}];
        const traced = v.name === "tracerfy" || v.name === "enformion";
        // Two names on one line, or a Jr or Sr, may be answered with someone else. Only the platform's owner sees those labels.
        if (!input.atCost && !traced && unusualName(input)) return [];
        if (v.name === "millionphones") return people.map(input => ({input}));
        if (v.name === "usaskips-search" || v.name === "fastappend") {
          if (!input.company) return [{input}];
          const key = (x: TraceInput) => {
            const p = officerName(x.person);
            return p && JSON.stringify([p.first.toLowerCase(), p.last.toLowerCase()]);
          };
          const withStreet = new Set(streets.map(key));
          const cityOnly = people.filter(x => !withStreet.has(key(x)));
          return [...(v.name === "fastappend" ? streets : []), ...cityOnly].map(input => ({input}));
        }
        return (v.name === "skipmatch" ? lastTarget ? [lastTarget] : [] : traced && atCompany ? [atCompany] : targets).map(({input, covered, review}) => ({ input,
          note: review.includes(v.name) ? "Earlier reply needs identity review" :
            covered.includes(v.name) ? "Already checked this person and address" : undefined }));
      },
      async accept(who, result, open) {
        const found: Found = {};
        const owner = who.company && who.person ? { matchedOfficer: who.person.name } : {};
        const checked = await guard({
          phones: open.includes("phone") ? result.phones : undefined,
          emails: open.includes("email") ? result.emails : undefined,
        });
        if (checked.phones?.length) found.phones = checked.phones.map(p => ({...p, ...owner, ...receiptFor(who, p.source)}));
        if (checked.emails?.length) found.emails = checked.emails.map(e => ({...e, ...owner, ...receiptFor(who, e.source)}));
        return found;
      },
    };
  }
  /** What carries a mark, for the platform's owner: shown with its label when nothing better was found. */
  async function labeled(): Promise<Found> {
    const phones: Held["phones"] = [], emails: Held["emails"] = [];
    if (stopped) return {};
    // Surest first. A doubtful copy never puts its label on something known to be this person's.
    const bySure = <T extends { marked?: string }>(items: T[], tidy: (items: T[]) => T[]) =>
      [0, 1, 2].flatMap(n => tidy(items.filter(i => doubt(i.marked) === n).map(i => ({ ...i }))));
    for (const p of bySure(held.phones, rankPhones)) {
      if (phones.some(x => x.number === p.number)) continue;
      if (phones.length < 3 && await permitted({ number: p.number, labeled: true })) phones.push({ ...p, ...mark(p, p.number) });
    }
    for (const e of bySure(held.emails, dedupeEmails)) {
      if (emails.some(x => x.email === e.email)) continue;
      if (emails.length >= 3 || !await permitted({ address: e.email, labeled: true })) continue;
      const { marked = await permitted({ address: e.email }) ? undefined : "asked not to be emailed" } = { ...e, ...mark(e, e.email) };
      emails.push({ ...e, ...(marked && { marked }) });
    }
    return { phones, emails };
  }
  return { attempt, prepare, guard, labeled };
}
