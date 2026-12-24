// Coordinates one confirmed lookup. A company may have several real people,
// but a lookup result belongs to exactly one of them, never to the whole roster.
import { receiptFor } from "../outreachReceipts";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { savedContactEvidence, type SavedEvidenceCache } from "../savedContactEvidence";
import { validEmail, validPhone } from "./individualProviders";
import { companyAlternatives, officerName, personAlternatives, personAttemptKey } from "./personAlternatives";
import { personalRequest } from "./personalSources";
import { personalSource } from "./fieldPlan";
import { type TraceInput, type Field, type Found, type Person, type Vendor } from "./skipTrace";

type Job = { contactId: Id<"outreachContacts">; queueId: Id<"outreachQueue">; listId?: Id<"outreachLists"> };
type Target = { input: TraceInput; note?: string };
export type ContactPlan = {
  reuse: Vendor[];
  review?: boolean;
  independentSource?: "usaskips";
  targets: (vendor: Vendor) => Target[];
  accept: (input: TraceInput, result: Found, fields: Field[]) => Promise<Found>;
};

export function buildPersonPlan(ctx: ActionCtx, job: Job, requested: Field[], reviewedRetry = false) {
  const fields = requested.filter((f): f is "phone" | "email" => f === "phone" || f === "email");
  const cache: SavedEvidenceCache = new Map();
  let identity: string | undefined;
  // Suppressions apply equally to local, shared, web and paid evidence.
  async function permitted(candidate: { number?: string; address?: string }) {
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
        if (number && !p.dnc && !p.litigator && p.grade !== "F" && await permitted({number}))
          clean.phones.push({...p, number});
      }
    }
    if (result.emails?.length) {
      clean.emails = [];
      for (const e of result.emails.slice(0, 12)) {
        const address = validEmail(e.email);
        if (address && e.nameMatch !== false && e.grade !== "F" && await permitted({address}))
          clean.emails.push({...e, email:address});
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
    const targets: {input: TraceInput; covered: string[]; review: string[]; independentRetry?: boolean}[] = [];
    // The archived reply cache is local to this one org, list and queue row.
    // Even a missing or outdated address must not prevent the earlier
    // receipt from being inspected. Never import based on a city alone.
    const historical = !streets.length ? await savedContactEvidence(ctx, job, input, fields, cache) : undefined;
    for (const who of streets) {
      const saved = await savedContactEvidence(ctx, job, who, fields, cache);
      if (saved.vendor) {
        const vendor = saved.vendor;
        reuse.push({ ...vendor, trace: (_, f) => vendor.trace(who, f) });
      }
      targets.push({input:who, covered:saved.covered, review:saved.review, independentRetry:saved.independentRetry});
    }
    // An explicit, single-source retry covers the primary filed officer only.
    // Resolve conflicts across the entire roster first. An old suggestion
    // supplies neither a name nor an address for the independent request.
    const primary = reviewedRetry && input.company ? personalRequest("usaskips", input) : undefined;
    const exact = primary && targets.find(t =>
      officerName(t.input.person)?.name === officerName(input.person)?.name &&
      JSON.stringify(personalRequest("usaskips", t.input)) === JSON.stringify(primary));
    const independent = exact?.independentRetry && !exact.covered.includes("usaskips") &&
      targets.every(t => !t.review.length || t === exact);
    return {
      reuse,
      independentSource: independent ? "usaskips" : undefined,
      review: reviewedRetry || !!historical?.review.length || targets.some(t => t.review.length > 0),
      targets(v) {
        if (!personalSource(v.name)) return [{input}];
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
        const selected = reviewedRetry && input.company && v.name === "usaskips" ? (exact ? [exact] : []) : targets;
        return selected.map(({input, covered, review}) => ({ input,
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
  return { attempt, prepare, guard };
}
