// One explicit queue item. Reuse the original field waterfall in stages so a
// bundled paid trace cannot race a still-unchecked free phone or mailbox.
import {
  CHECK_AT_MOST,
  CREDIT_WAIT,
  ReceiptUnavailable,
  dedupeEmails,
  waterfall,
  type Email,
  type Field,
  type Found,
  type Outcome,
  type Progress,
  type Person,
  type Reuse,
  type TraceInput,
  type Try,
  type Vendor,
  type Verifier,
} from "./skipTrace";
import type { ContactPlan } from "./personPlan";
import { SAVED_REPLY_HOLD, type SourceRetries } from "./sourceRetries";
import { orderedContacts } from "./fieldPlan";
import type { Check } from "./freeEmail";

type Needs = { person: boolean; phone: boolean; email: boolean };
type Discovery = (input: TraceInput, needs: Needs) => Promise<Found & { note?: string }>;

/**
 * Both dispatch paths use vendor.fields, including for bundled replies.
 * An absent restriction leaves the field alone. An empty array blocks
 * every paid search for the field. Reuse, verification and DNC stay separate.
 */
export function scopeRetryVendors(vendors: Vendor[], retry?: SourceRetries): Vendor[] {
  if (!retry) return vendors;
  return vendors.flatMap(vendor => {
    if (vendor.free) return [vendor];
    const fields = vendor.fields.filter(field =>
      (field !== "phone" && field !== "email") || !retry[field] || retry[field].includes(vendor.name));
    if (!fields.length) return [];
    return fields.length === vendor.fields.length ? [vendor] : [{ ...vendor, fields }];
  });
}

type Options = {
  input: TraceInput;
  fields: Field[];
  vendors: Vendor[];
  prepare?: (who: TraceInput, roster: Person[]) => Promise<ContactPlan>;
  hold?: () => string | undefined;
  reuse?: Reuse;
  progress?: Progress;
  bulkDnc: boolean;
  linked: Discovery;
  ocean?: Discovery;
  freeCheck: (email: string) => Promise<Check>;
  verifier: Verifier;
  current: () => Promise<boolean>;
};

export function mailboxChecks(free: Options["freeCheck"], paid: Verifier, current: Options["current"]) {
  // One decision per address, including negative decisions. Never buy a
  // second opinion for a bad/risky address or verify a confirmed one again.
  const cache = new Map<string, Promise<Check>>();
  const tries: Try[] = [];
  function verify(address: string) {
    const key = address.trim().toLowerCase();
    let prior = cache.get(key);
    if (!prior) {
      prior = free(key).then((check) => {
        if (check.provider) {
          const source =
            check.provider === "treg"
              ? "treg-verify"
              : check.provider === "zerobounce"
                ? "zerobounce-free"
                : check.provider;
          tries.push({ source, outcome: check.verdict === "valid" ? "hit" : "miss", note: check.verdict });
        }
        return check;
      });
      cache.set(key, prior);
    }
    return prior;
  }
  const deferred = new Set<string>();
  const paidCache = new Map<string, Promise<Check>>();
  async function checkPaid(address: string): Promise<Check> {
    const key = address.trim().toLowerCase();
    const prior = paidCache.get(key);
    if (prior) return prior;
    if (!paid.connected || paidCache.size >= CHECK_AT_MOST || !(await current())) return { verdict: "pause" };
    const checked = paid
      .verify(key)
      .then((answer): Check => {
        const verdict = answer === "invalid" || answer === "valid" ? answer : "unsure";
        tries.push({ source: paid.name, outcome: verdict === "valid" ? "hit" : "miss", note: answer });
        return { verdict };
      })
      .catch((error): Check => {
        if (error instanceof ReceiptUnavailable) throw error;
        tries.push({ source: paid.name, outcome: "error", note: "Verification unavailable" });
        return { verdict: "pause" };
      });
    paidCache.set(key, checked);
    return checked;
  }
  async function check(emails: Email[], requireValid: boolean, allowPaid: boolean) {
    const kept: Email[] = [];
    for (const [i, e] of dedupeEmails(emails).entries()) {
      if (e.verified) {
        kept.push(e);
        continue;
      }
      if (i >= CHECK_AT_MOST) {
        if (!requireValid) kept.push(e);
        continue;
      }
      let answer = await verify(e.email);
      if (answer.verdict === "pause" && allowPaid) answer = await checkPaid(e.email);
      if (allowPaid && answer.verdict === "pause") deferred.add(e.email.trim().toLowerCase());
      if (answer.verdict === "valid") kept.push({ ...e, verified: true });
      else if (!requireValid && answer.verdict !== "invalid") kept.push(e);
      if (requireValid && kept.length) break;
    }
    return kept;
  }
  return { verify, check, tries, deferred };
}

export async function contactWaterfall(
  options: Options,
  checks = mailboxChecks(options.freeCheck, options.verifier, options.current),
) {
  const { fields, vendors, progress, reuse, current, bulkDnc } = options;
  let who = options.input;
  let plan: ContactPlan | undefined;
  let roster: Person[] = [];
  const hold = (source?: string) => options.hold?.() ??
    (plan?.review && (!source || source !== plan.independentSource) ? SAVED_REPLY_HOLD : undefined);
  const held = new Set<Field>();
  const outcomes = new Map<Field, Outcome>();
  const need = (f: Field) => fields.includes(f) && !held.has(f) && !outcomes.get(f)?.source;
  const gaps = (): Needs => ({ person: need("person"), phone: need("phone"), email: need("email") });
  const pending = new Map<string, { email: Email; source: string }>();
  function remember(o: Outcome) {
    const prior = outcomes.get(o.field);
    if (prior) {
      o.tries = [...prior.tries, ...o.tries];
      o.errors = [...prior.errors, ...o.errors];
    }
    outcomes.set(o.field, o);
    if (o.field === "person" && o.found.officers?.length) roster = o.found.officers;
    if (o.found.person && o.field === "person") who = { ...who, person: o.found.person };
    if (o.field === "email" && o.found.emails?.length)
      who = { ...who, emails: [...new Set([...(who.emails ?? []), ...o.found.emails.map((e) => e.email)])] };
  }
  async function confirmed(emails: Email[], source: string) {
    const valid = await checks.check(emails, true, false);
    if (valid.length) return valid;
    // Defer only unavailable checks. Use the same normalized, bounded set as
    // the free verifier and keep the original source across duplicate hits.
    for (const email of dedupeEmails(emails).slice(0, CHECK_AT_MOST)) {
      if (!pending.has(email.email) && (await checks.verify(email.email)).verdict === "pause")
        pending.set(email.email, { email, source });
    }
    return valid;
  }
  const stage = async (stack: Vendor[], wanted: Field[], target?: TraceInput) => {
    const open = wanted.filter(need);
    if (!open.length) return;
    if (!(await current())) throw new Error("Lookup is no longer active.");
    // A permit can answer the phone field while its mailbox still needs
    // verification. Only a confirmed mailbox closes email discovery.
    const answers = await waterfall(target ?? who, stack, open, target ? undefined : reuse, progress, bulkDnc, async (emails, vendor) => {
      if (vendor.free) return confirmed(emails, vendor.name);
      const valid = await checks.check(emails, !!plan, true);
      if (plan && !valid.length && checks.deferred.size) held.add("email");
      return valid;
    });
    for (const o of answers) remember(o);
  };
  async function extend(source: string, search: Discovery) {
    const needs = gaps();
    if (!needs.phone && !needs.email && (!needs.person || source === "leadocean")) return;
    if (!(await current())) throw new Error("Lookup is no longer active.");
    const open = fields.filter(need).filter((f) => f !== "person" || source !== "leadocean");
    if (open.length) await progress?.(open[0], outcomes.get(open[0])?.tries ?? [], source).catch(() => {});
    const found = await search(who, needs);
    for (const field of open) {
      const value: Found = {};
      if (field === "person" && found.person) value.person = found.person;
      if (field === "phone" && found.phones?.length) value.phones = found.phones;
      if (field === "email" && found.emails?.length) {
        const emails = await confirmed(found.emails, source);
        if (emails.length) value.emails = emails;
      }
      const hit = Boolean(value.person || value.phones || value.emails);
      remember({
        field,
        found: value,
        source: hit ? source : undefined,
        errors: [],
        tries: [{ source, outcome: hit ? "hit" : found.note ? "skipped" : "miss", note: found.note }],
      });
    }
  }

  const local = vendors.filter((v) => v.free && !v.discovery);
  const publicSources = vendors.filter((v) => v.free && v.discovery);
  const paid = vendors.filter((v) => !v.free);
  await stage(local, fields);
  // A saved primary officer must not hide other officers on the same filing.
  // Keep this read separate so it cannot replace the saved decision maker.
  if (options.prepare && who.company && !fields.includes("person") && (need("phone") || need("email"))) {
    const registry = local.find(v => v.name === "tx-comptroller" && v.connected && !v.skipNote && !v.applies?.(who));
    if (registry && await current()) {
      try {
        roster = (await registry.trace(who, "person")).officers ?? [];
      } catch (error) {
        if (/429|rate limit/i.test(String(error))) {
          for (const f of ["phone", "email"] as const) if (need(f)) {
            held.add(f);
            outcomes.get(f)?.errors.push("Registry rate limit. Retry later.");
          }
        }
      }
    }
  }
  // Load historical answers before any new discovery or paid purchase.
  const replay = async () => {
    if (!options.prepare || !(need("email") || need("phone"))) return;
    plan = await options.prepare(who, roster);
    for (const previous of plan.reuse) {
      if (!need("email") && !need("phone")) break;
      await stage([previous], ["email", "phone"], who);
    }
  };
  await replay();
  const initialPerson = who.person;
  // When we know the officer, try the person directly before domain-based fallbacks.
  const personFirst = Boolean(who.person || !who.company);
  if (personFirst && !plan?.review) await extend("linked", options.linked);
  if (who.company && !plan?.review) await stage(publicSources, fields);
  if (!personFirst && !plan?.review) await extend("linked", options.linked);
  // A manager first found by the extended search can also unlock shared records.
  if (!personFirst && who.person && (need("phone") || need("email"))) await stage([], ["email", "phone"]);
  const officer = who.person;
  if (officer && options.ocean && !hold()) await extend("leadocean", options.ocean);

  // A registry can identify a previously unknown officer. That creates a
  // fresh opportunity for shared records and person searches before paid tracing.
  if (!plan && !hold()) await stage(paid, ["person"]);
  if (plan && who.person !== initialPerson) await replay();
  if (!officer && who.person && (need("phone") || need("email"))) {
    await stage([], ["email", "phone"]);
    await extend("linked", options.linked);
    if (options.ocean) await extend("leadocean", options.ocean);
  }
  for (const { email, source } of pending.values()) {
    if (hold()) break;
    if (!need("email")) break;
    const emails = await checks.check([email], true, true);
    if (emails.length)
      remember({
        field: "email",
        found: { emails },
        source,
        errors: [],
        tries: [{ source, outcome: "hit", note: "Confirmed by email check" }],
      });
  }
  if (plan && need("email") && checks.deferred.size) held.add("email");
  if (!plan && !hold()) await stage(paid, ["email", "phone"]);
  if (plan) {
    const active = plan;
    // Finish evaluating BOTH fields of a bundled response before choosing
    // the next source. Retain the successful field through a later hold.
    let stop: string | undefined;
    for (const vendor of orderedContacts(paid)) {
      const open = () => (["email","phone"] as const).filter(f => need(f) && vendor.fields.includes(f));
      if (!open().length || hold(vendor.name) || stop) continue;
      const choices = active.targets(vendor);
      if (!vendor.connected || vendor.skipNote || !choices.length) {
        await stage([!choices.length && vendor.connected && !vendor.skipNote
          ? { ...vendor, skipNote: "No eligible identity for this source" } : vendor], open(), who);
        if (vendor.skipNote === CREDIT_WAIT) stop = CREDIT_WAIT;
        continue;
      }
      for (const target of choices) {
        const missing = open();
        if (!missing.length || hold(vendor.name) || stop) break;
        const input = {...target.input, requestedFields: missing};
        const step: Vendor = { ...vendor, skipNote: target.note, trace: async (query, field) => {
          const reply = await vendor.trace(query, field);
          return active.accept(query, reply, missing);
        }};
        await stage([step], missing, input);
        for (const field of missing) {
          const last = outcomes.get(field)?.tries.at(-1);
          if (last?.outcome === "error" || last?.note === CREDIT_WAIT) {
            stop = last.note ?? "Review this lookup before continuing.";
          }
        }
      }
    }
    for (const f of ["email","phone"] as const) {
      const outcome = outcomes.get(f);
      const checked = outcome?.tries.some(t => t.source === active.independentSource && t.outcome !== "skipped");
      const reason = held.has(f) ? (outcome?.errors[0] ?? "Check the saved mailbox before continuing.")
        : (hold(checked ? active.independentSource : undefined) ?? stop);
      if (outcome && !outcome.source && reason && !outcome.errors.length) {
        outcome.errors.push(reason);
        outcome.tries.push({source:"lookup", outcome:"skipped", note:reason});
      }
    }
  }
  const results = [...outcomes.values()];
  // Keep a complete field history even when paid sources were bypassed.
  for (const o of results)
    if (o.source) {
      for (const v of paid)
        if (v.fields.includes(o.field) && !o.tries.some((t) => t.source === v.name))
          o.tries.push({ source: v.name, outcome: "skipped", note: "Not needed, already found" });
    }
  return results;
}
