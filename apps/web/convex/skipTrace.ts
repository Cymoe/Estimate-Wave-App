"use node";
// A contact's enrichment, in the Node runtime: reads the contact, runs the
// source waterfall for the fields asked for, and records each field's
// answer (outreach.ts charges a found phone). Sources are whatever keys
// the deployment has; none for a field is a failed cell that says so and
// costs nothing. Whatever goes wrong, every field asked for ends up
// written: a cell never stays "running" because the lookup blew up.
import { v, type Infer } from "convex/values";
import type { RegisteredAction } from "convex/server";
import { oceanReviewArgs } from "./lib/oceanEvidence";
import { internal } from "./_generated/api";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { outreachField, outreachPerson, outreachEmail } from "./schema";
import { isWorkFinder, workLookup } from "./lib/workLookup";
import { FREE_LIMIT, FREE_LIMIT_ERROR } from "./lib/sourceRetries";
import { paced, timedFetch, IDENTITY_REVIEW, ReceiptUnavailable, budgetedFetch, comptrollerTexas, tregToken, withDiscovery, KEY_FOR, MISSED_BEFORE, NOT_VERIFIED, creditWaitError, isOutOfCredit, waitingOnCredit, PRACTICE_SKIP, applyEmailCheck, BUSY_RETRY_MS, SLOW_CALL_TIMEOUT_MS, isBusy, sourceFetch, checkEmails, checkPhonesWith, dedupeEmails, expectedNames, lineOwner, phoneCheckers, phoneScrub, rankPhones, scrubPhones, standsAlone, vendors, verifier, waterfall, type EmailCheck, type Field, type Found, type Progress, type Reuse, type TraceInput, type Try, type Vendor } from "./lib/skipTrace";
import { buildPersonPlan } from "./lib/personPlan";
import { TURN_MISSED, personalSources } from "./lib/personalSources";
import { skipmatchFetch, skipmatchKey } from "./lib/skipmatch";
import { listFinished, usaLookup } from "./usaLists";
import { extraSource, ownerOnly, personalSource } from "./lib/fieldPlan";
import { contactWaterfall, mailboxChecks, scopeRetryVendors } from "./lib/contactWaterfall";
import { canTraceAfterHold } from "./tracerfyBalance";
import { budgetForJob } from "./outreachCosts";
import { type Held, receiptFetch } from "./outreachReceipts";
import { discoverContacts } from "./waterfallDiscovery";
import { waterfallOcean } from "./waterfallOcean";
import { trackTreg, type TregObservation } from "./lib/tregTracking";
import { discoveryVendors } from "./lib/freeDiscovery";
import { balance, checkAddress, checkTreg, freeKey, providers, type Check } from "./lib/freeEmail";
import { addressKey } from "./lib/parcels";
import { note, type Portfolio, type Report } from "./lib/investorDiscovery";
import { recheckEvidence, oceanGroup, oceanKey, oceanSlot, oceanUnavailable } from "./lib/leadOcean";
import { officerPlan, officerEvidence } from "./lib/officerSearch";
import { freeCompany } from "./lib/freeCompany";
import { ownerSearchKey, starterKey, ownerMatch } from "./lib/ownerSearch";
import type { Email, Phone } from "./lib/skipTrace";
import { liteSearch, keyedSearch, LITE_MICROS, exaSearch } from "./lib/exa";
import { tregTurns } from "./lib/tregLimits";
import { researchOwner } from "./lib/research";
import { districtOwnerNow, sameOwnerName } from "./lib/district";
import { displayName } from "./lib/outreach";
import { sampleFor, sampleIndex, sampleStack } from "./lib/outreachSample";

type TraceArgs = { listId?: import("./_generated/dataModel").Id<"outreachLists">; retry?: boolean; unified?: boolean; discovery?: boolean; bulk?: boolean; queueId?: import("./_generated/dataModel").Id<"outreachQueue">; contactId: import("./_generated/dataModel").Id<"outreachContacts">; fields: Field[]; attempt?: number; skip?: string[]; asked?: string[] };

/** The sources' fetch: calls to a rate-limited source (the Comptroller) wait their turn in one line shared by every lookup. */
const reserveSlot = (ctx: ActionCtx) => (source: string, gapMs: number) => ctx.runMutation(internal.outreach.paceSlot, { source, gapMs });
const sourcesFetch = (ctx: ActionCtx) => sourceFetch(reserveSlot(ctx), process.env);
/** For a source that reads a registry live and can take minutes (OpenSOSData). */
const slowSourcesFetch = (ctx: ActionCtx) => sourceFetch(reserveSlot(ctx), process.env, fetch, { timeoutMs: SLOW_CALL_TIMEOUT_MS });

/**
 * The person wasn't found because a source said "slow down": the lookup goes back in the queue to try again in a few
 * minutes (true), rather than ending as a failure the owner has to retry by hand. False once it has been tried enough.
 */
/** Why nothing was found, when a source errored; a source still saying "slow down" after the retries is said plainly. */
const errorOf = (o: { source?: string; errors: string[] }, field: Field) =>
  o.source || o.errors.length === 0
    ? undefined
    : field !== "research" && isBusy(o.errors)
      ? `Still turned away after ${BUSY_RETRY_MS.length} more tries a few minutes apart (no answer in time, too many searches at once, or the month's allowance used up). Try again later. (${o.errors.join("; ")})`
      : o.errors.join("; ");

/**
 * What this lookup learned about the sources' credit: one that said it's out is held (its lookups wait); one that was
 * held and answered properly is available again. Clearing the hold never restarts other owners.
 */
async function creditNews(ctx: ActionCtx, tries: Try[], held: Set<string>) {
  const ranOut = new Map<string, string>();
  for (const t of tries) if (t.outcome === "error" && isOutOfCredit(t.note)) ranOut.set(t.source, t.note ?? "Out of credit");
  for (const [source, note] of ranOut) await ctx.runMutation(internal.outreach.creditRanOut, { source, note });
  const answered = new Set(tries.filter((t) => t.outcome === "hit" || t.outcome === "miss").map((t) => t.source));
  for (const source of held) if (answered.has(source) && !ranOut.has(source)) await ctx.runMutation(internal.outreach.creditBack, { source });
}

/**
 * A field nobody found because a source said "slow down" (or didn't answer in time) goes back in the queue to be asked
 * again in a few minutes. Keep phone and email together if both can retry the same sources, so a successful
 * provider response can fill both fields for the price of one. A field waiting for credit follows its own path.
 */
type RetryOutcome = { field: Field; source?: string; errors: string[]; tries: Try[] };
async function retryWhenBusy(ctx: ActionCtx, job: Omit<TraceArgs, "fields">, o: RetryOutcome, email?: RetryOutcome): Promise<Field[]> {
  if (o.source || !isBusy(o.errors)) return [];
  const { contactId, queueId, bulk, attempt = 0, skip = [] } = job;
  const busy = (r: RetryOutcome) => r.tries.find((t) => t.outcome === "error" && /HTTP 429\b|No answer after/.test(t.note ?? ""))?.source ?? "A source";
  const misses = (r: RetryOutcome) => new Set([...skip, ...r.tries.filter((t) => t.outcome === "miss" || (t.outcome === "skipped" && t.note === MISSED_BEFORE)).map((t) => t.source)]);
  const missed = misses(o);
  let emailTries: Try[] | undefined;
  if (queueId && o.field === "phone" && email && !email.source && isBusy(email.errors) && !waitingOnCredit(email.tries) && busy(o) === busy(email)) {
    const other = misses(email);
    if (other.size === missed.size && [...other].every((s) => missed.has(s))) emailTries = email.tries;
  }
  return await ctx.runMutation(internal.outreach.tryAgainLater, { contactId, queueId, bulk, field: o.field, attempt, source: busy(o), tries: o.tries, emailTries, ...(missed.size ? { skip: [...missed] } : {}) });
}

export const trace = internalAction({
  /** queueId: the lookup's place in the queue (outreach.ts pump), freed when it ends so the next one waiting starts. */
  /** skip: sources not asked this time (they missed this owner before; the lookup is for a newly connected source). */
  args: { contactId: v.id("outreachContacts"), fields: v.array(outreachField), queueId: v.optional(v.id("outreachQueue")), bulk: v.optional(v.boolean()), listId: v.optional(v.id("outreachLists")), retry: v.optional(v.boolean()), unified: v.optional(v.boolean()), discovery: v.optional(v.boolean()), attempt: v.optional(v.number()), skip: v.optional(v.array(v.string())), asked: v.optional(v.array(v.string())) },
  handler: async (ctx, args: TraceArgs): Promise<null> => {
    const { queueId } = args;
    try {
      // Credit recoveries queued on the previous version have no retry
      // marker, list or discovery approval. Guard those too.
      const legacy = !args.unified && !args.listId && !args.discovery && args.fields.some(f => f !== "research");
      if (queueId && (args.retry || legacy) && !await ctx.runMutation(internal.outreach.beginRetry, {
        queueId, contactId: args.contactId, listId: args.listId,
      })) return null;
      await run(ctx, args);
    } catch (e) {
      // The safety net: whatever is still running for this request is failed with the reason, so Retry shows up.
      const text = e instanceof Error ? e.message : String(e);
      for (const field of args.fields) {
        await ctx.runMutation(internal.outreach.recordEnrichment, { contactId: args.contactId, field, queueId, error: `The lookup stopped: ${text}` });
      }
    } finally {
      if (queueId) await ctx.runMutation(internal.outreach.lookupDone, { queueId });
    }
    return null;
  },
});

/** How long one Skipmatch search is waited for, and the latest a worker still waits, before its ten-minute watchdog. */
const SKIPMATCH_WAIT_MS = 3 * 60_000;
const LAST_ANSWER_MS = 8.5 * 60_000;

async function run(ctx: ActionCtx, { contactId, fields, attempt = 0, skip, asked, queueId, bulk, discovery, unified, listId }: TraceArgs): Promise<void> {
  const startedAt = Date.now();
  const job = queueId && { contactId, queueId, listId };
  const current = async (): Promise<boolean> => !!job && ctx.runQuery(internal.outreach.lookupCurrent, job);
  if ((listId || unified) && !await current()) throw new Error("Contact or list changed. Refresh Outreach.");
  const input = await ctx.runQuery(internal.outreach.contactForTrace, { contactId });
  if (!input) return;
  // Resolve the reservation on the server, including for a delayed retry
  // that no longer carries the original discovery flags.
  const approval = queueId ? await budgetForJob(ctx, queueId) : undefined;
  const spend = approval?.spend;
  const retrySources = approval?.retrySources;
  if (retrySources && !approval?.lookupSources)
    throw new Error("New-source lookup is missing its approved provider list.");
  const direct = unified && job && discovery && !attempt && process.env.OUTREACH_FREE_DISCOVERY !== "off" ? job : undefined;
  const wanted = fields.filter((f): f is Field => input.fields.includes(f));
  const explicit = direct && approval?.fieldPlan && wanted.some(f => f === "phone" || f === "email");
  // A trust or group that names no person has nobody to search for. That is an answer, not a failure.
  if (input.nobody && explicit && input.investor) {
    for (const field of wanted) await ctx.runMutation(internal.outreach.recordEnrichment, {
      contactId, field, queueId, tries: [{ source: "lookup", outcome: "skipped", note: "This owner's name doesn't name a person to search for" }],
    });
    return fields.includes("research") ? await run(ctx, { contactId, fields: ["research"], queueId, bulk, listId, unified }) : undefined;
  }
  const setAside: Held = { phones: [], emails: [], marks: new Map() };
  // Off the investor lists, someone already a client or lead, or with nothing on file to go by, keeps the ordinary lookup.
  const contactFields = wanted.filter((f): f is "phone" | "email" => f === "phone" || f === "email");
  const known = explicit && direct && input.fullPlan && (input.investor || !!(input.company
    ? await ctx.runQuery(internal.alternatePeople.records, { job: direct, fields: contactFields })
    : await ctx.runQuery(internal.waterfallDiscovery.context, { job: direct, fields: contactFields })));
  const plan = direct && known ? buildPersonPlan(ctx, direct, wanted, setAside, !input.investor) : undefined;
  // Someone sent on a list last turn: use that answer before asking anyone else.
  if (plan && queueId && !await listFinished(ctx, contactId, startedAt)) {
    const again: Field[] = await ctx.runMutation(internal.outreach.backInLine, { queueId, fields: wanted });
    if (again.length) return;
  }
  let hold: string | undefined;
  // Record each actual response, including retries, before an adapter can
  // discard a field. Keep the input the vendor saw after officer discovery.
  const storageState = { failed: false, review: false, held: plan ? setAside : undefined };
  const work = input.investor ? workLookup(async (identity, address) => !!job &&
    ctx.runQuery(internal.waterfallDiscovery.allowed, { job, identity, fields: ["email"], address })) : undefined;
  const paid = spend && queueId ? (source: string, phone = false, who: TraceInput = input) => {
    const metered = (send?: typeof fetch) => budgetedFetch(source, async id => {
      // A metadata-only receipt can still yield fields from this reply.
      // Deny further reservations across every adapter in the same job.
      if (storageState.review) throw new ReceiptUnavailable("review");
      if (storageState.failed) throw new ReceiptUnavailable();
      if (hold) throw new Error(hold);
      try {
        return await spend(id, 1, phone, await work?.attempt(id, who), await plan?.attempt(id, who));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Provider authorization unavailable";
        if (plan && !message.includes("already checked") && !message.startsWith("Already checked")) hold = message;
        throw error;
      }
    }, send);
    const archive = (send?: typeof fetch) => receiptFetch(ctx, queueId, contactId, source, who, metered(send), storageState);
    // USASkips answers people together as a list, or one alone. Either way
    // each person is sent once, even when the response is slow or incomplete.
    if (source === "usaskips") return usaLookup(ctx, { queueId, contactId, input: who }, archive, startedAt, current);
    const matchKey = source === "skipmatch" && skipmatchKey(process.env);
    if (matchKey) {
      const deadline = Math.min(Date.now() + SKIPMATCH_WAIT_MS, startedAt + LAST_ANSWER_MS);
      return async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (deadline - Date.now() < 30_000) throw new Error("Too little time left to ask Skipmatch. The next Find asks it.");
        return archive(skipmatchFetch({ key: matchKey, turn: () => reserveSlot(ctx)("skipmatch", 1_100), deadline }))(url, init);
      };
    }
    const archived = archive();
    // A restricted retry must never repeat a potentially billed request
    // in the transport, even on the older path without discovery enabled.
    if (retrySources || (work && isWorkFinder(source)) || (plan && personalSource(source)))
      return paced(timedFetch(archived, source === "opensosdata" ? SLOW_CALL_TIMEOUT_MS : undefined), reserveSlot(ctx), process.env);
    return sourceFetch(
      reserveSlot(ctx), process.env, archived,
      source === "opensosdata" ? { timeoutMs: SLOW_CALL_TIMEOUT_MS } : {},
    );
  } : undefined;
  const scope = spend ? { queueId } : {};
  // First, and free: does this owner still own the property? The district's roll is posted twice a year, so a sale
  // since may not be on it yet. A sold one stops here, saying who owns it now, before anything is paid for. Where the
  // owner is the same, the lookup goes out with where the district sends their bill today.
  if (input.stillOwns && !input.sample && wanted.length > 0) {
    await ctx.runMutation(internal.outreach.noteProgress, { contactId, field: wanted[0], asking: "district", tries: [] }).catch(() => {});
    const now = await districtOwnerNow(input.stillOwns.cadId);
    if (now && !sameOwnerName(input.stillOwns, now.owner)) {
      const when = now.boughtOn ? ` ${new Date(`${now.boughtOn}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}` : "";
      const error = `Sold${when}: the appraisal district now lists ${displayName(now.owner)} as the owner. Nothing was looked up and nothing charged.`;
      for (const field of wanted) {
        await ctx.runMutation(internal.outreach.recordEnrichment, { contactId, field, ...scope, error, tries: [{ source: "district", outcome: "miss", note: `Owner today: ${displayName(now.owner)}` }] });
      }
      return;
    }
    if (now?.mailing.address) input.mailing = { ...now.mailing, ...(now.mailing.zip ? { zip: now.mailing.zip.slice(0, 5) } : {}) };
  }
  // Until a phone source is connected, the phones, emails and research come from the simulated chain, so the page can
  // be seen working; those are marked simulated and never charged. The person behind a company is looked up for real
  // all the same, from the free sources: a made-up decision maker is no use to anyone.
  // OUTREACH_SIMULATE=off turns it off (the tests of the real path do).
  const simulate = process.env.OUTREACH_SIMULATE !== "off" && !vendors(process.env).some((s) => standsAlone(s, "phone"));
  if (input.sample) return await runSample(ctx, contactId, input, wanted, false);
  const own = await ownRecords(ctx, input, wanted);
  if (simulate && !unified && !retrySources) return await runPractice(ctx, { contactId, attempt, queueId, bulk, skip }, input, wanted, own, paid);
  // In an approved lookup, check held Tracerfy using only its free account endpoint.
  // The trace itself still has to be reached in the waterfall and pass its normal spend checks.
  const held = new Set<string>((await ctx.runQuery(internal.outreach.creditHolds, {})) as string[]);
  const external: Vendor[] = [];
  const candidates = vendors(process.env, sourcesFetch(ctx), slowSourcesFetch(ctx), paid);
  if (plan) candidates.push(...personalSources(process.env, paid));
  for (const vendor of scopeRetryVendors(candidates, retrySources)) {
    const s = work?.protect(vendor) ?? vendor;
    // New keys must not enlarge an in-flight run, even after a timeout or
    // on a later page. Older jobs predate approval of either LeadMagic tool.
    const wasConnected = approval?.lookupSources?.includes(s.name) ??
      (!extraSource(s.name) && s.name !== "leadmagic" && s.name !== "leadmagic-mobile");
    if (!wasConnected || (ownerOnly(s.name) && !input.atCost)) external.push({ ...s, connected: false });
    else if (skip?.includes(s.name) || asked?.includes(s.name)) external.push({ ...s, skipNote: MISSED_BEFORE });
    else if (held.has(s.name) && s.connected && s.fields.some((f) => wanted.includes(f))) {
      // Only when this source's turn comes, once for phone and email together.
      // An owner who never reaches the source must not use up its one probe.
      let ready: Promise<boolean> | undefined;
      external.push({ ...s, creditReady: () => (ready ??= s.name === "tracerfy"
        ? canTraceAfterHold() : ctx.runMutation(internal.outreach.claimCreditProbe, { source: s.name })) });
    } else external.push(s);
  }
  // A free source's limit stops requests to that source only. The lookup
  // carries on to the sources in its approval, within the same cap.
  let exaPaused = false;
  const lookup = lookupSearch(ctx, direct, () => {
    exaPaused = !!plan;
  }, input.atCost ? ownerSearchKey(process.env) : undefined);
  const search: typeof lookup = query => exaPaused ? Promise.resolve([]) : lookup(query);
  const { calls, observed } = observeTreg();
  // Treg's "ask again in a few seconds" is waited out. Only a tool that is used up is skipped, and the others go on.
  const treg = tregTurns(observed, {
    startedAt,
    turn: () => reserveSlot(ctx)("treg", 100),
    paused: () => ctx.runQuery(internal.outreach.tregPauses, {}),
    pause: (source, reason, until) => ctx.runMutation(internal.outreach.pauseTreg, { source, reason, until }),
  });
  const send = memoTreg(current, treg.send);
  const free = discovery && queueId && input.company && !attempt
    ? discoveryVendors(process.env, search, direct ? send : observed)
    : [];
  // Found by an earlier Find that had no mailbox check left: check it before anyone new is asked.
  if (plan && input.unverified.length && wanted.includes("email")) own.push({
    name: "saved-contact", fields: ["email"], connected: true, free: true,
    trace: async () => ({ emails: input.unverified.map(e => ({ ...e, marked: undefined })) }),
  });
  const stack = [...own, ...withDiscovery(external, free)]
    .map((vendor): Vendor => plan && vendor.free && vendor.fields.some(f => f === "phone" || f === "email")
      ? { ...vendor, trace: async (who, field) => plan.guard(await vendor.trace(who, field)) } : vendor);
  // Our own records always get their turn; "not connected" is about the outside sources.
  const none = (field: Field) => !external.some((s) => standsAlone(s, field));
  // A sister entity may already have either field for the same decision maker.
  const reuse: Reuse = async (field, who) => {
    const hit = who.person ? await ctx.runQuery(internal.outreach.sharedLookup, { contactId, person: who.person, field }) : null;
    if (!hit) return undefined;
    const note = `Same decision maker as ${hit.from}; copied, no charge`;
    const found: Found = field === "phone" ? { phones: hit.phones as Found["phones"] } : { emails: hit.emails as Found["emails"] };
    if (!plan) return {found, note};
    const safe = await plan.guard(found);
    // An old shared inbox without a positive check is not a verified hit.
    if (safe.emails) safe.emails = safe.emails.filter(e => e.verified);
    return {found: safe, note};
  };
  // Each source's turn as it happens, so the page can say what the lookup is doing.
  const progress: Progress = async (field, tries, asking) => {
    await ctx.runMutation(internal.outreach.noteProgress, { contactId, field, asking, tries });
  };
  const say = (field: Field, tries: Try[], asking: string) => progress(field, tries, asking).catch(() => {});
  // A capped single-owner lookup uses the same reserved, fail-closed DNC
  // queue as a list. Never fall through to the unmetered single scrub.
  const bulkDnc = Boolean((bulk || spend) && queueId && wanted.includes("phone"));
  const requested = wanted.filter((f) => f !== "research");
  const freeCheck = (address: string) => verifyFree(ctx, address, current, send);
  const checker = verifier(process.env, undefined, paid);
  const checks = mailboxChecks(freeCheck, checker, current);
  const resolveBusiness = spend && wanted.includes("email") && external.some(s => isWorkFinder(s.name) && s.connected && !s.skipNote)
    ? work?.record : undefined;
  const execute = () => direct ? contactWaterfall({
    prepare: plan?.prepare, findPerson: !!input.atCost, hold: () => hold ?? (storageState.review ? IDENTITY_REVIEW : undefined),
    input, vendors: stack, fields: requested, reuse, progress, bulkDnc, current, freeCheck, verifier: checker,
    linked: (who, needs) => discoverContacts(ctx, direct, who, needs, search, checks.verify, send, resolveBusiness),
    ocean: listId && oceanKey(listId)
      ? (who, needs) => waterfallOcean(ctx, { contactId, queueId: direct.queueId, listId }, who, { phone: needs.phone, email: needs.email })
      : undefined,
  }, checks) : waterfall(input, stack, requested, reuse, progress, bulkDnc);
  const outcomes = await execute().finally(async () => {
    // Diagnostic storage must never turn a completed provider call into a retry.
    if (job && calls.length) await ctx.runMutation(internal.outreach.recordTreg, { ...job, calls })
      .catch(() => console.warn("Treg tracking unavailable"));
  });
  if (direct && !await current()) throw new Error("Contact or list changed. Refresh Outreach.");
  // A free search cut short by its limit is not a miss.
  const tregLimited = !!plan && treg.limited();
  const cutShort = new Set([...(exaPaused ? ["exa"] : []), ...(tregLimited ? ["treg"] : []), ...(exaPaused || tregLimited ? ["linked"] : [])]);
  for (const o of outcomes) o.tries = o.tries.map(t => t.outcome === "miss" && cutShort.has(t.source)
    ? { ...t, outcome: "skipped", note: FREE_LIMIT } : t);
  await creditNews(ctx, outcomes.flatMap((o) => o.tries), held);
  const labelEstate = <T extends { marked?: string }>(items: T[] = []) => items.map(i => ({ ...i, marked: i.marked ?? "from an estate, may have died" }));
  if (input.estate) for (const o of outcomes) {
    if (o.found.phones) o.found.phones = labelEstate(o.found.phones);
    if (o.found.emails) o.found.emails = labelEstate(o.found.emails);
  }
  const isShared = (field: Field) => outcomes.find((x) => x.field === field)?.source === "shared";
  // Deliverability first, so the one name check rides on a live address, not one about to be dropped.
  const emailOutcome = outcomes.find((x) => x.field === "email");
  let emailsKept = wanted.includes("email") ? dedupeEmails(emailOutcome?.found.emails ?? []) : [];
  let deliverability: Try | undefined;
  // Copied addresses were checked on the owner they came from.
  if (direct && emailOutcome) {
    emailOutcome.tries.push(...checks.tries);
    for (const t of checks.tries) {
      if (t.outcome === "hit" || t.outcome === "miss") await ctx.runMutation(internal.outreach.recordCheck, {
        contactId, source: t.source, field: "email", hit: t.outcome === "hit",
      });
    }
  } else if (emailsKept.length > 0 && !isShared("email")) {
    await say("email", emailOutcome?.tries ?? [], "zerobounce");
    const checked = await checkEmails(emailsKept, checker);
    emailsKept = checked.emails;
    deliverability = checked.try;
  }
  // The phone step runs before the email step: the contact check's word on the first live email rides on the first phone call.
  const checkers = phoneCheckers(process.env, undefined, paid);
  const firstEmail = emailsKept[0]?.email;
  let emailCheck: (EmailCheck & { source: string }) | undefined;
  let phonesChecked = false;
  const order: Field[] = ["person", "phone", "email"];
  const retrying = new Set<Field>();
  // A free search at its limit never holds an owner up. The field ends here,
  // and the next Find asks only what was cut short.
  if (plan && !retrySources && !hold && cutShort.size) for (const o of outcomes) {
    if (!o.source && o.errors.every(e => e.endsWith(IDENTITY_REVIEW)) && o.tries.some(t => t.note === FREE_LIMIT)) o.errors.push(FREE_LIMIT_ERROR);
  }
  // Read before the phone goes to its Do Not Call check, which closes this lookup.
  const labeled: Found = input.atCost && plan && outcomes.some(o => !o.source && (o.field === "phone" || o.field === "email"))
    ? await plan.labeled() : {};
  // Theirs, but no mailbox check was left to confirm it. Better than one that may be someone else's.
  if (input.atCost && plan && checks.deferred.size) {
    const own = [...checks.deferred.values()].map(e => ({ ...e, marked: e.marked ?? NOT_VERIFIED }));
    labeled.emails = [...own, ...(labeled.emails ?? []).filter(e => !checks.deferred.has(e.email))].slice(0, 3);
  }
  for (const field of [...wanted].sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
    if (field === "research" || retrying.has(field)) continue;
    const o = outcomes.find((x) => x.field === field)!;
    // Nothing better came back: the platform's owner sees what was marked, with its label.
    const showLabeled = () => {
      if (o.source) return;
      const { phones = [], emails = [] } = labeled;
      if (field === "phone" && phones.length) Object.assign(o, { source: phones[0].source, found: { phones } });
      if (field === "email" && emails.length) {
        Object.assign(o, { source: emails[0].source, found: { emails } });
        emailsKept = emails;
      }
    };
    // One still in line for USASkips gets that turn first.
    if (!o.tries.some(t => t.source === "usaskips" && t.note === TURN_MISSED)) showLabeled();
    // Credit holds are distinct from misses and transient provider failures.
    const waitsOn = o.source ? undefined : waitingOnCredit(o.tries);
    if (waitsOn) {
      await ctx.runMutation(internal.outreach.recordEnrichment, { contactId, field, ...scope, error: creditWaitError(waitsOn), tries: o.tries, bulkDnc: field === "phone" && (spend ? bulkDnc : bulk) });
      continue;
    }
    // USASkips takes one owner at a time. One still in line when this worker
    // must stop keeps its approval and goes back in line. Nothing was sent.
    if (plan && queueId && !o.source && o.tries.some(t => t.source === "usaskips" && t.note === TURN_MISSED)) {
      const both = field === "phone" && emailOutcome && !emailOutcome.source && wanted.includes("email") &&
        emailOutcome.tries.some(t => t.source === "usaskips" && t.note === TURN_MISSED);
      const again: Field[] = await ctx.runMutation(internal.outreach.backInLine, { queueId, fields: both ? ["phone", "email"] : [field] });
      for (const f of again) retrying.add(f);
      if (again.length) continue;
      showLabeled();
    }
    // Turned away for now ("slow down"): asked again in a few minutes instead of failed.
    // A throttled or interrupted work search may already have been
    // billed. A delayed job also lacks its original evidence.
    const finderFailed = work && o.field === "email" && o.tries.some(t => isWorkFinder(t.source) && t.outcome === "error");
    const queued = retrySources || plan || storageState.failed || finderFailed ? [] : await retryWhenBusy(ctx, { contactId, attempt, queueId, bulk, skip }, o, emailOutcome);
    if (queued.length) {
      for (const f of queued) retrying.add(f);
      continue;
    }
    // A scoped lookup can legitimately have only a follow-up source left.
    // Keep a miss as a miss instead of turning it into an unrestricted failure.
    const restricted = (field === "phone" || field === "email") && retrySources?.[field] !== undefined;
    if (!o.source && !restricted && none(field)) {
      await ctx.runMutation(internal.outreach.recordEnrichment, {
        contactId,
        field,
        ...scope,
        error: `No source for this is connected yet (${KEY_FOR[field]} isn't set on the Convex deployment).`.replace("isn't set", field === "person" ? "isn't set" : "aren't set"),
        tries: o.tries,
      });
      continue;
    }
    let emails = field === "email" ? emailsKept : undefined;
    let phones = field === "phone" ? (o.source === "shared" ? (o.found.phones ?? []) : rankPhones(o.found.phones ?? [])) : undefined;
    const tries = [...o.tries];
    // Copied numbers were checked and scrubbed on the owner they came from: no second paid check.
    if (field === "phone" && phones && phones.length > 0 && o.source !== "shared") {
      // The checker's word: dead lines go, live ones carry their type, the name on the account or a name match, and a grade.
      const person = outcomes.find((x) => x.field === "person")?.found.person ?? input.person;
      const who = { ...input, person };
      await say("phone", tries, checkers.find((c) => c.connected)?.name ?? "trestle");
      const attributed = phones[0].matchedOfficer;
      const owner = attributed ? {...who,person:{name:attributed,source:phones[0].source}} : who;
      const pair = (attributed ?? who.person?.name) === (emailsKept[0]?.matchedOfficer ?? who.person?.name);
      const checked = await checkPhonesWith(phones, checkers, expectedNames(owner), lineOwner(owner), pair ? firstEmail : undefined);
      phones = checked.phones;
      emailCheck = checked.email;
      phonesChecked = checked.tries.some((t) => t.outcome === "hit" || t.outcome === "miss");
      tries.push(...checked.tries);
      for (const t of checked.tries) {
        if (t.outcome === "hit" || t.outcome === "miss") await ctx.runMutation(internal.outreach.recordCheck, { contactId, source: t.source, field: "phone", hit: t.outcome === "hit" });
      }
    }
    // Every new discovery phone goes through the fail-closed scrub, even on a single-owner request.
    if (field === "phone" && phones?.length && (direct || bulkDnc || o.source === "exa" || o.source === "treg") && o.source !== "shared" && queueId) {
      // The DNC queue owns only this field. Finish the email now and release the worker.
      await ctx.runMutation(internal.outreachDnc.stage, { queueId, screen: { phones, source: o.source, tries } });
      continue;
    }
    if (!spend && field === "phone" && phones && o.source !== "shared" && o.found.phones?.length) {
      await say("phone", tries, "tracerfy-dnc");
      const scrubbed = await scrubPhones(phones, phoneScrub(process.env));
      phones = scrubbed.phones;
      const t = scrubbed.try;
      tries.push(t);
      if (t.outcome === "hit" || t.outcome === "miss") await ctx.runMutation(internal.outreach.recordCheck, { contactId, source: t.source, field: "phone", hit: t.outcome === "hit" });
    }
    if (field === "email" && (deliverability || (direct && emailsKept.length && !isShared("email")))) {
      // Deliverability (already run, above): dead addresses were dropped before anyone mails them; the checker's turn joins the ledger.
      if (deliverability) tries.push(deliverability);
      if (deliverability && (deliverability.outcome === "hit" || deliverability.outcome === "miss")) {
        await ctx.runMutation(internal.outreach.recordCheck, { contactId, source: deliverability.source, field: "email", hit: deliverability.outcome === "hit" });
      }
      // Whose it is, from the contact check that rode on the phone call; or why it couldn't say.
      const trestle = checkers.find((c) => c.name === "trestle");
      if (emailCheck && firstEmail && emails) {
        const named = applyEmailCheck(emails, firstEmail, emailCheck);
        emails = named.emails;
        tries.push(named.try);
        await ctx.runMutation(internal.outreach.recordCheck, { contactId, source: named.try.source, field: "email", hit: named.try.outcome === "hit" });
      } else if (trestle && emails && emails.length > 0) {
        tries.push({ source: trestle.name, outcome: "skipped", note: !trestle.connected ? "Not connected" : phonesChecked ? "Nothing said about the email" : "Needs a live phone to check alongside" });
      }
    }
    await ctx.runMutation(internal.outreach.recordEnrichment, {
      contactId,
      field,
      source: o.source,
      ...(direct ? { queueId } : scope),
      phones,
      emails,
      person: field === "person" ? o.found.person : undefined,
      error: !o.source && (retrySources || (plan && !finderFailed)) && isBusy(o.errors)
        ? "A source did not answer. No automatic retry was scheduled."
        : !o.source && finderFailed && isBusy(o.errors)
        ? "The email finder did not answer. No automatic retry was scheduled." : errorOf(o, field),
      tries,
    });
  }
  // Research last, once the person, phone and email are written: it's the slowest step, and what's found shouldn't wait on it.
  // It isn't a vendor in the stack: Claude reads the web, after the person lookup has named who to read about.
  if (fields.includes("research") && input.fields.includes("research")) {
    const person = outcomes.find((o) => o.field === "person")?.found.person ?? input.person;
    if (!process.env.ANTHROPIC_API_KEY) {
      await ctx.runMutation(internal.outreach.recordEnrichment, {
        contactId,
        field: "research",
        ...scope,
        error: "The assistant isn't connected yet (ANTHROPIC_API_KEY isn't set on the Convex deployment).",
        tries: [{ source: "claude", outcome: "skipped", note: "Not connected" }],
      });
    } else {
      try {
        await say("research", [], "claude");
        await spend?.("claude");
        const r = await researchOwner({ ...input, person }, input.question);
        await ctx.runMutation(internal.outreach.recordEnrichment, {
          contactId,
          field: "research",
          ...scope,
          source: "claude",
          research: r.found ? { question: input.question, answer: r.answer, sources: r.sources, at: new Date().toISOString() } : undefined,
          error: r.answer ? undefined : "The assistant gave no answer.",
          tries: [
            r.found
              ? { source: "claude", outcome: "hit", note: `${r.sources.length} ${r.sources.length === 1 ? "page" : "pages"} read` }
              : r.answer
                ? { source: "claude", outcome: "miss", note: "Nothing specific on this owner" }
                : { source: "claude", outcome: "error", note: "No answer came back" },
          ],
        });
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        await ctx.runMutation(internal.outreach.recordEnrichment, { contactId, field: "research", ...scope, error: `Claude: ${text}`, tries: [{ source: "claude", outcome: "error", note: text }] });
      }
    }
  }
}

/**
 * Our own records, first and free: the home the company's mail goes to, and the permits it pulled. Only read when a
 * field they can answer is wanted.
 */
async function ownRecords(ctx: ActionCtx, input: TraceInput, wanted: Field[], address = input.property?.address): Promise<Vendor[]> {
  const own: Vendor[] = [];
  if (!input.company || !wanted.some((f) => f !== "research")) return own;
  const company = input.company;
  const home = await ctx.runQuery(internal.outreach.homeAt, { address: input.mailing.address, city: input.mailing.city, zip: input.mailing.zip });
  own.push({
    name: "roll",
    fields: ["person"],
    connected: true,
    free: true,
    authority: 1,
    applies: () => ("why" in home ? home.why : undefined),
    trace: async () => ("person" in home ? { person: home.person } : {}),
  });
  const permits = address ? await ctx.runQuery(internal.outreach.permitContactsAt, { address, company }) : { found: { phones: [], emails: [] } as Found, permits: 0, matched: 0 };
  const has: Found = permits.found;
  own.push({
    name: "permits",
    fields: ["person", "phone", "email"],
    connected: true,
    free: true,
    authority: 2,
    applies: () => (permits.permits === 0 ? "No permits at the property" : permits.matched === 0 ? "No permit names the company" : undefined),
    trace: async () => has,
  });
  return own;
}

/**
 * Practice mode, for a real owner: the person behind a company is found for real, from our own records and the free
 * outside sources (a paid one is passed over and says so); then the phones, emails and research are simulated around
 * that person, or around the company itself when nobody was found, never around someone made up.
 */
async function runPractice(ctx: ActionCtx, job: Omit<TraceArgs, "fields">, input: Parameters<typeof runSample>[2], wanted: Field[], own: Vendor[], paid?: Parameters<typeof vendors>[3]) {
  const { contactId } = job;
  let person = input.person;
  let nobody = false;
  if (wanted.includes("person")) {
    // OpenSOSData is the one paid practice exception. It still needs a reservation.
    const free = vendors(process.env, sourcesFetch(ctx), slowSourcesFetch(ctx), paid)
      .filter((v) => v.fields.includes("person"))
      .map((v): Vendor => (v.connected && !v.free && !v.practiceOk ? { ...v, applies: () => PRACTICE_SKIP } : v));
    const progress: Progress = async (field, tries, asking) => {
      await ctx.runMutation(internal.outreach.noteProgress, { contactId, field, asking, tries });
    };
    const [o] = await waterfall(input, [...own.filter((v) => v.fields.includes("person")), ...free], ["person"], undefined, progress);
    // Turned away for now: the person is asked again in a few minutes; the rest goes ahead around the company.
    if ((await retryWhenBusy(ctx, job, o)).length) {
      const rest = wanted.filter((f) => f !== "person");
      if (rest.length > 0) await runSample(ctx, contactId, input, rest, true, Boolean(input.company));
      return;
    }
    await ctx.runMutation(internal.outreach.recordEnrichment, {
      contactId,
      field: "person",
      ...(paid ? { queueId: job.queueId } : {}),
      source: o.source,
      person: o.found.person,
      error: errorOf(o, "person"),
      tries: o.tries,
    });
    person = o.found.person;
    nobody = !person;
  }
  const rest = wanted.filter((f) => f !== "person");
  if (rest.length === 0) return;
  await runSample(ctx, contactId, { ...input, person }, rest, true, nobody && Boolean(input.company));
}

/**
 * A sample owner's rerun: the same waterfall over a stack that answers from
 * the sample, a moment per source, then the line check, the Do Not Call
 * scrub and the email check, each narrated. Nothing outside is called and
 * nothing is charged (recordEnrichment sees the sample mark).
 */
async function runSample(
  ctx: ActionCtx,
  contactId: TraceArgs["contactId"],
  input: { name: string; company?: string; person?: { name: string }; properties: number; question: string } & Parameters<typeof waterfall>[0],
  wanted: Field[],
  simulated = false,
  noPerson = false,
) {
  const step = Number(process.env.SAMPLE_STEP_MS ?? 1100);
  const mark = simulated ? { simulated: true } : {};
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, step));
  const s = sampleFor(sampleIndex(input.name), { name: input.name, company: Boolean(input.company), properties: input.properties }, new Date().toISOString(), input.person?.name, { noPerson });
  const progress: Progress = async (field, tries, asking) => {
    await ctx.runMutation(internal.outreach.noteProgress, { contactId, field, asking, tries });
  };
  const outcomes = await waterfall(input, sampleStack(s, wait), wanted.filter((f) => f !== "research"), undefined, progress);
  const after = (field: "phone" | "email", sources: string[]) => {
    const cell = s.cells[field];
    return cell.status === "locked" ? [] : cell.tries.filter((t) => sources.includes(t.source));
  };
  for (const field of ["person", "phone", "email"] as Field[]) {
    if (!wanted.includes(field)) continue;
    const o = outcomes.find((x) => x.field === field)!;
    const tries = [...o.tries];
    if (field === "phone" && o.found.phones?.length) {
      await progress("phone", tries, "trestle");
      await wait();
      tries.push(...after("phone", ["trestle", "twilio"]));
      await progress("phone", tries, "tracerfy-dnc");
      await wait();
      tries.push(...after("phone", ["tracerfy-dnc"]));
    }
    if (field === "email" && o.found.emails?.length) {
      await progress("email", tries, "zerobounce");
      await wait();
      tries.push(...after("email", ["zerobounce", "trestle"]));
    }
    await ctx.runMutation(internal.outreach.recordEnrichment, {
      contactId,
      field,
      source: o.source,
      phones: field === "phone" ? o.found.phones : undefined,
      emails: field === "email" ? o.found.emails : undefined,
      person: field === "person" ? o.found.person : undefined,
      tries,
      ...mark,
    });
  }
  if (wanted.includes("research")) {
    await progress("research", [], "claude");
    await wait();
    await wait();
    const research = s.research ? { ...s.research, question: input.question } : undefined;
    await ctx.runMutation(internal.outreach.recordEnrichment, {
      contactId,
      field: "research",
      source: "claude",
      research,
      tries: [research ? { source: "claude", outcome: "hit", note: "2 pages read" } : { source: "claude", outcome: "miss", note: "Nothing specific on this owner" }],
      ...mark,
    });
  }
}

/**
 * Asks the free person sources outside the app (the Texas Comptroller) who runs a company, to check a key by hand.
 * Nothing is saved and nothing is charged.
 * `npx convex run skipTrace:tryPerson '{"company":"KOSF II MIDLAND LLC"}'`.
 */
/**
 * A hand check of the Comptroller's search: for each term, its status, how many it lists, the first few names, and the
 * start of any error body. Only reads; a second apart. `npx convex run skipTrace:probeComptroller '{"terms":["ENDEAVOR"]}'`.
 */
export const probeComptroller = internalAction({
  args: { terms: v.array(v.string()) },
  handler: async (_ctx, { terms }) => {
    const key = process.env.TX_COMPTROLLER_API_KEY;
    if (!key) return { error: "TX_COMPTROLLER_API_KEY isn't set" };
    const base = "https://api.comptroller.texas.gov/public-data/v1/public";
    const out = [];
    for (const term of terms.slice(0, 12)) {
      const url = `${base}/franchise-tax-list?name=${encodeURIComponent(term)}`;
      const started = Date.now();
      const res = await fetch(url, { headers: { Accept: "application/json", "x-api-key": key } });
      const text = await res.text();
      let count: number | undefined;
      let names: string[] = [];
      try {
        const data = (JSON.parse(text) as { data?: Array<{ name?: string }> }).data ?? [];
        count = data.length;
        names = data.slice(0, 5).map((e) => e.name ?? "");
      } catch {
        // Not JSON: the body's start is shown instead.
      }
      out.push({ term, url: url.replace(base, ""), status: res.status, ms: Date.now() - started, count, names, body: count === undefined ? text.slice(0, 300) : undefined });
      await new Promise((r) => setTimeout(r, 1000));
    }
    return out;
  },
});

/**
 * A hand check of OpenSOSData: one live lookup of a company in a state, the answer as it comes (the key is never in it).
 * Costs one lookup. `npx convex run skipTrace:probeSosData '{"name":"ACME LLC","state":"GA"}'`.
 */
export const probeSosData = internalAction({
  args: { name: v.string(), state: v.string() },
  handler: async (_ctx, { name, state }) => {
    const key = process.env.Sosdata ?? process.env.SOSDATA_API_KEY ?? process.env.OPENSOSDATA_API_KEY;
    if (!key) return { error: "The Sosdata key isn't set on the Convex deployment" };
    const started = Date.now();
    const res = await fetch("https://api.opensosdata.com/v1/lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "x-api-key": key },
      body: JSON.stringify({ entity_name: name, state }),
      signal: AbortSignal.timeout(300_000),
    });
    const text = await res.text();
    let body: unknown = text.slice(0, 4000);
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: its start, as text.
    }
    return { status: res.status, seconds: Math.round((Date.now() - started) / 1000), body };
  },
});

export const tryPerson = internalAction({
  args: { company: v.string(), zip: v.optional(v.string()), raw: v.optional(v.boolean()) },
  handler: async (_ctx, { company, zip, raw }) => {
    // What the Comptroller has on file for the company, as filed: its matches, and each one's officers by name, title and
    // where they are. To see why a company gave nobody (its officers are other companies, or it isn't registered here).
    if (raw) {
      const key = process.env.TX_COMPTROLLER_API_KEY;
      if (!key) return { error: "TX_COMPTROLLER_API_KEY isn't set" };
      const base = "https://api.comptroller.texas.gov/public-data/v1/public";
      const headers = { Accept: "application/json", "x-api-key": key };
      const list = await fetch(`${base}/franchise-tax-list?name=${encodeURIComponent(company.toUpperCase().slice(0, 50))}`, { headers });
      if (!list.ok) return { error: `HTTP ${list.status}` };
      const found = ((await list.json()) as { data?: Array<Record<string, unknown>> }).data ?? [];
      const out = [];
      for (const e of found.slice(0, 5)) {
        const id = typeof e.taxpayerId === "string" ? e.taxpayerId : undefined;
        const details = id ? await fetch(`${base}/franchise-tax/${encodeURIComponent(id)}`, { headers }) : undefined;
        const body = details?.ok ? ((await details.json()) as { data?: Record<string, unknown> }).data : undefined;
        const officers = (Array.isArray(body?.officerInfo) ? (body!.officerInfo as Array<Record<string, unknown>>) : []).map((o) => ({ name: o.AGNT_NM, title: o.AGNT_TITL_TX, city: o.CITY_NM, state: o.ST_CD }));
        const rest = Object.fromEntries(Object.entries(body ?? {}).filter(([k]) => k !== "officerInfo"));
        out.push({ match: e.name, taxpayerId: id, zip: e.mailingAddressZip, fields: Object.keys(rest).sort(), stateOfFormation: rest.stateOfFormation ?? rest.STATE_OF_FORMATION ?? null, officers });
      }
      return { matches: found.length, entities: out };
    }
    const free = vendors(process.env).filter((s) => s.fields.includes("person") && s.free);
    const input: TraceInput = { name: company, company, mailing: zip ? { zip } : {} };
    const out: Array<{ source: string; connected: boolean; person?: unknown; error?: string }> = [];
    for (const s of free) {
      if (!s.connected) {
        out.push({ source: s.name, connected: false });
        continue;
      }
      try {
        const found = await s.trace(input);
        out.push({ source: s.name, connected: true, person: found.person ?? null });
      } catch (e) {
        out.push({ source: s.name, connected: true, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  },
});

async function publicSearch(ctx: ActionCtx, query: string, limited?: () => void, strict=false, patience?: number) {
  const wait = await ctx.runMutation(internal.outreach.exaSlot, patience === undefined ? {} : { patience });
  if (wait < 0) { limited?.(); return []; }
  if (wait > 0) {
    await new Promise(resolve => setTimeout(resolve, wait));
    if (await ctx.runQuery(internal.outreach.exaPaused, {})) { limited?.(); return []; }
  }
  const result = await exaSearch(query,fetch,strict);
  if (result.limited) {
    await ctx.runMutation(internal.outreach.exaSlot, { limited: true });
    limited?.();
  }
  return result.pages;
}

// The owner's account answers what the free search would not. Exa allows ten a
// second, so calls share one line. Undefined when the account cannot help.
async function accountSearch(ctx: ActionCtx, queueId: TraceArgs["queueId"] & string, query: string, key: string) {
  for (const last of [false, true]) {
    const wait = await reserveSlot(ctx)("exa-account", 150);
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    const answer = await keyedSearch(query, key).catch(() => undefined);
    if (answer === "limited" && !last) {
      await new Promise(resolve => setTimeout(resolve, 1_500));
      continue;
    }
    if (typeof answer === "string") {
      console.warn("Exa account search unavailable: " + answer);
      return;
    }
    // A lost reply may still be charged.
    await ctx.runMutation(internal.outreach.recordOwnerSearch, { queueId, query,
      micros: answer?.micros ?? LITE_MICROS, ...(answer && { pages: JSON.stringify(answer.pages) }) });
    return answer?.pages;
  }
}

// Cache only for the lifetime of one contact. Distinct queries still use the
// same deployment-wide pacing, Starter cap and verifier leases as older runs.
function lookupSearch(ctx: ActionCtx, job?: Required<Pick<TraceArgs, "queueId" | "contactId">> & Pick<TraceArgs,"listId">, cooldown?: () => void, account?: string) {
  const requests = new Map<string, ReturnType<typeof publicSearch>>();
  async function search(query: string) {
    let limited = false;
    // Another try reads what the account already answered instead of buying it again.
    const saved = account && await ctx.runQuery(internal.outreach.ownerSearchPages, { query });
    if (saved) return JSON.parse(saved) as Awaited<ReturnType<typeof publicSearch>>;
    const results = await publicSearch(ctx, query, () => { limited = true; }, false, account ? 3_000 : undefined);
    if (limited && job && account) {
      const pages = await accountSearch(ctx, job.queueId, query, account);
      if (!pages) cooldown?.();
      return pages ?? results;
    }
    const key = job && limited && starterKey(process.env);
    if (!key || !job || !await ctx.runMutation(internal.outreach.reserveLookupLite, job)) {
      if (limited) cooldown?.();
      return results;
    }
    const lite = await liteSearch(query, key).catch(() => undefined);
    if (!Array.isArray(lite)) cooldown?.();
    return Array.isArray(lite) ? lite : results;
  }
  return (query: string) => {
    const key = query.trim().toLowerCase();
    if (!requests.has(key)) requests.set(key, search(query));
    return requests.get(key)!;
  };
}

function observeTreg() {
  const calls: TregObservation[] = [];
  return { calls, observed: trackTreg(fetch, item => calls.push(item)) };
}

function memoTreg(current: () => Promise<boolean>, request: typeof fetch): typeof fetch {
  const cache = new Map<string, Promise<Response>>();
  return async (url, init) => {
    if (!/^https:\/\/treg\.to\/call\/[a-z0-9.-]+:free(?:\?|$)/.test(String(url)) ||
        new Headers(init?.headers).get("X-Treg-Route-Max-Cost") !== "0" || !await current()) {
      throw new Error("Unavailable free route");
    }
    const key = JSON.stringify([String(url), init?.method, init?.body]);
    if (!cache.has(key)) cache.set(key, request(url, init));
    return (await cache.get(key)!).clone();
  };
}

// An isolated allowlist. Never use the paid stack, paid checkers, DNC upload,
// research or the regular retry path in response to a miss here.
export const freeOnly = internalAction({
  args: {
    passId: v.id("outreachFreePasses"), generation: v.number(), contactId: v.id("outreachContacts"),
    identity: v.string(), blocked: v.array(v.string()), byField:v.optional(v.boolean()), queuedEmail:v.optional(v.boolean()),
    searchOnly: v.optional(v.boolean()),
    input: v.object({ name: v.string(), company: v.optional(v.string()), person: v.optional(outreachPerson),
      mailing: v.object({ address: v.optional(v.string()), city: v.optional(v.string()), state: v.optional(v.string()), zip: v.optional(v.string()) }),
      address: v.optional(v.string()), needPhone: v.boolean(), needEmail: v.boolean(), pending: v.optional(outreachEmail) }),
  },
  handler: async (ctx, { input, byField, queuedEmail, searchOnly, ...job }): Promise<void> => {
    const { passId, generation } = job;
    if (!await ctx.runQuery(internal.freePass.active, { passId, generation })) {
      await ctx.runMutation(internal.freePass.save, { ...job, unavailable: true, retry: false });
      return;
    }
    const { calls, observed } = observeTreg();
    let answer: Awaited<ReturnType<typeof freeCompany>>;
    const stats:Report|undefined=byField?{}:undefined;
    try {
      if (process.env.OUTREACH_FREE_DISCOVERY === "off") throw new Error("Disabled");
      const who: TraceInput = { name: input.name, company: input.company, mailing: input.mailing, person: input.person };
      const fields: Field[] = [];
      if (!input.person) fields.push("person");
      if (input.needPhone) fields.push("phone");
      if (input.needEmail && (byField || !input.pending)) fields.push("email");
      const own = searchOnly ? [] : await ownRecords(ctx, who, fields, byField?undefined:input.address);
      const tx = comptrollerTexas(process.env.TX_COMPTROLLER_API_KEY, sourcesFetch(ctx));
      const local = searchOnly ? [] : await waterfall(who, [...own, tx], fields);
      const person = input.person ?? local.find(o => o.field === "person")?.found.person;
      const phones = local.find(o => o.field === "phone")?.found.phones ?? [];
      const emails = local.find(o => o.field === "email")?.found.emails ?? [];
      let portfolio:Portfolio|undefined;
      if(byField){
        const streets=new Map<string,string>();
        let cursor:string|null=null;
        do{
          const batch: {next:string|null;streets:string[];parcels:number;info:Omit<Portfolio,"streets">}|null=await ctx.runQuery(internal.freePass.portfolioPage,{passId,generation,cursor});
          if(!batch)throw new Error("Pass changed");
          portfolio??={...batch.info,streets:[]};
          for(const s of batch.streets)if(addressKey(s))streets.set(addressKey(s),s);
          note(stats,"parcels",batch.parcels);
          cursor=batch.next;
        }while(cursor);
        if(!portfolio)throw new Error("Portfolio unavailable");
        portfolio.streets=[...streets.values()];
        if(!searchOnly&&(input.needPhone||input.needEmail)){
          const keys=[...streets.keys()];
          for(let i=0;i<keys.length;i+=8)await Promise.all(keys.slice(i,i+8).map(async key=>{
            let page:string|null=null;
            do{
              const result: {next:string|null;count:number;entries:{email?:string;number?:string}[]}|null=await ctx.runQuery(internal.freePass.permitPage,{passId,generation,key,cursor:page});
              if(!result)throw new Error("Pass changed");
              note(stats,"permits",result.count);
              note(stats,"ownerMatches",result.entries.length);
              for(const entry of result.entries){
                if(entry.email)emails.push({email:entry.email,source:"portfolio-permits"});
                if(entry.number)phones.push({number:entry.number,type:"unknown",line:"work",source:"portfolio-permits"});
              }
              page=result.next;
            }while(page);
          }));
          note(stats,"addresses",keys.length);
        }
      }
      const phone = phones[0];
      const email = input.pending ?? emails[0];
      let limited = false;
      let starterBlocked = job.blocked.includes("exa-starter");
      const search = async (q:string) => {
        let capped = false;
        const pages = await publicSearch(ctx,q,()=>{ capped = true; });
        if (!capped) {note(stats,"attempt-exa"); note(stats,"pages",pages.length); return pages;}
        note(stats,"limited-exa");
        const key = byField && !starterBlocked && starterKey(process.env);
        if (key && await ctx.runMutation(internal.freePass.reserveCompanyLite,{passId,generation})) {
          try {
            note(stats,"attempt-starter");
            const results = await liteSearch(q,key);
            if (Array.isArray(results)){note(stats,"pages",results.length);return results;}
            starterBlocked = true;
          } catch { note(stats,"error-starter"); limited = true; throw new Error("Free search unavailable"); }
        }
        note(stats,"limited-starter");
        limited = true;
        return [];
      };
      answer = await freeCompany({
        portfolio,stats,input: { ...who, person }, token: searchOnly ? undefined : tregToken(process.env), blocked: job.blocked,
        needPhone: input.needPhone, needEmail: input.needEmail, phone, email, byField,
        otherEmails:byField ? emails.slice(input.pending ? 0 : 1) : [],
        otherPhones:byField ? phones.slice(1) : [],
        acceptPhone:byField ? number=>ctx.runQuery(internal.freePass.active,{ passId,generation,number }) : undefined,
        verify: async (address,send) => {
          const current = () => ctx.runQuery(internal.freePass.active,{passId,generation,address});
          if (!await current()){note(stats,"emailDuplicateOrBlocked");return {verdict:"unsure"};}
          const result=await verifyFree(ctx,address,current,send);
          note(stats,"verifier-"+(result.provider??result.verdict));
          return result;
        },
        search,
      }, observed);
      if (starterBlocked && !answer.blocked.includes("exa-starter")) answer.blocked.push("exa-starter");
      if ((limited || searchOnly) && ((input.needPhone && !answer.phone) || (input.needEmail && !answer.email))) answer.retry = true;
      if (queuedEmail) answer.retry = true;
      if (local.some(o => o.errors.length)) answer.unavailable = true;
    } catch {
      note(stats,"workerError");
      await ctx.runMutation(internal.freePass.save, { ...job, calls, stats, unavailable: true, retry: !!byField });
      return;
    }
    await ctx.runMutation(internal.freePass.save, { ...job, calls, stats, ...answer });
  },
});

export const verifyIndividual = internalAction({
  args: {batchId:v.id("outreachIndividualBatches"),version:v.number()}, handler:async(ctx,args):Promise<void>=>{
    const email:string|null=await ctx.runQuery(internal.individualPass.next,args);
    const { calls, observed } = observeTreg();
    const result: Check = email ? await verifyFree(ctx,email,
      async () => await ctx.runQuery(internal.individualPass.next,args) === email, observed)
      : {verdict:email===""?"invalid":"pause"};
    const decision = result.verdict === "valid" ? "valid" : result.verdict === "pause" ? "pause" : "reject";
    await ctx.runMutation(internal.individualPass.record,{...args,calls,email,decision,verifier:result.provider});
  },
});

// A separate action from the commercial stack. No generic vendor fetch, paid
// fallbacks, message sending, or screening. A quota pause keeps the cursor.
export const searchOwner = internalAction({
  args: { passId: v.id("outreachFreePasses"), generation: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const input = await ctx.runQuery(internal.freePass.ownerInput, args);
    if (!input) return;
    const { job, lookup, starter } = input;
    // Undefined on verification-only retries or failed searches. A successful
    // contact-only search can still be upgraded to include age once.
    let searchedAge: boolean | undefined;
    let birth: { year:number; domain:string } | undefined;
    let band:import("./lib/ownerAge").AgeBand|undefined,ageConflict:boolean|undefined;
    const { calls, observed } = observeTreg();
    const save = async (result: {wait?:string; verifier?:string; phone?:Phone; email?:Email; pending?:Email; retry?:boolean}) => {
      await ctx.runMutation(internal.freePass.save, {...job,...result,calls,birth,band,ageConflict,searchedAge});
    };
    if (input.wait) return save({wait:input.wait});
    let pending = input.pending;
    let phone: Phone | undefined;
    try {
      if (lookup && !pending && (input.phone || input.email || input.age)) {
        let pages;
        // A pass begun on the older key goes on without it once the owner has their own.
        if (starter && !ownerSearchKey(process.env)) {
          const key = starterKey(process.env);
          if (!key) return save({wait:"configuration"});
          const result = await liteSearch(lookup.query, key);
          if (typeof result === "string") return save({wait:result});
          pages = result;
        } else {
          const wait = await ctx.runMutation(internal.outreach.exaSlot, {});
          if (wait < 0) return save({wait:"limited"});
          if (wait) await new Promise(resolve => setTimeout(resolve,wait));
          if (await ctx.runQuery(internal.outreach.exaPaused, {})) return save({wait:"limited"});
          const fresh = await ctx.runQuery(internal.freePass.ownerInput,args);
          if (!fresh || fresh.job.identity !== job.identity || !fresh.lookup) return save({wait:fresh?.wait});
          const result = await exaSearch(lookup.query, fetch, true);
          if (result.limited) {
            await ctx.runMutation(internal.outreach.exaSlot, { limited:true });
            return save({wait:"limited"});
          }
          pages = result.pages;
        }
        const found = ownerMatch(lookup, pages, input.age);
        searchedAge = !!input.age;
        birth = found.birth;
        band=found.band; ageConflict=found.ageConflict;
        if (input.phone && found.phone) phone = {number:found.phone, type:"unknown", line:"personal", source:"exa"};
        if (input.email && found.email) pending = {email:found.email, source:"exa"};
      }
      if (pending) {
        // Stop asking after the free verifier refuses a request this round.
        if (job.blocked.includes("verify")) return save({phone, pending, retry:true});
        const fresh = await ctx.runQuery(internal.freePass.ownerInput,args);
        if (!fresh || fresh.job.identity !== job.identity || !fresh.email) return save({phone,wait:fresh?.wait});
        const result = await verifyFree(ctx,pending.email,async()=>{
          const current = await ctx.runQuery(internal.freePass.ownerInput,args);
          return current?.job.identity === job.identity && !!current?.email &&
            await ctx.runQuery(internal.freePass.active,{...args,address:pending!.email.trim().toLowerCase()});
        }, observed);
        if (result.verdict === "valid")
          return save({phone, email:{...pending,verified:true},verifier:result.provider});
        if (result.verdict === "pause") return save({phone, pending, retry:true});
      }
      return save({phone});
    } catch {
      return save({wait:"error"});
    }
  },
});

// All free-only callers share this sequence. No generic vendor stack.
// The per-pass Treg transport enforces its own blocked routes and cost headers.
async function verifyFree(ctx: ActionCtx, address: string, current: () => Promise<boolean>, send = fetch, excludeZeroBounce=false): Promise<Check> {
  const email = address.trim().toLowerCase();
  const pause: Check = {verdict:"pause",reason:"Verification unavailable"};
  if (process.env.OUTREACH_FREE_DISCOVERY === "off") return pause;
  for (const id of providers) {
    if(excludeZeroBounce && id==="zerobounce") continue;
    const key = freeKey(id,process.env);
    if (!key) continue;
    const slot = await ctx.runMutation(internal.freePass.verifierLease,{id});
    if (!slot) continue;
    const {lease,delay} = slot;
    let ok = false;
    try {
      if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
      const b = await balance(id,key);
      if (!b || !await ctx.runMutation(internal.freePass.reserveCheck,{id,lease,...b})) continue;
      if (!await current()) return pause;
      const verdict = await checkAddress(id,key,email);
      ok = !!verdict;
      // Never shop around for a more favorable answer to a risky or bad address.
      if (verdict) return {verdict,provider:id};
    } finally {
      await ctx.runMutation(internal.freePass.releaseVerifier,{id,lease,ok});
    }
  }
  if (!await current()) return pause;
  return checkTreg(email,tregToken(process.env),send);
}

export const verifySaved = internalAction({
  args:{passId:v.id("outreachFreePasses"),generation:v.number()},
  handler:async(ctx,args):Promise<void>=>{
    const input=await ctx.runQuery(internal.freePass.savedInput,args);
    if (!input?.email) {
      await ctx.runMutation(internal.freePass.saveCheck,{...args,verdict:"skip"});
      return;
    }
    const { calls, observed } = observeTreg();
    const result=await verifyFree(ctx,input.email,async()=>
      (await ctx.runQuery(internal.freePass.savedInput,args))?.email === input.email, observed);
    await ctx.runMutation(internal.freePass.saveCheck,{...args,calls,...result});
  }
});
// Recheck an investor or a small page of saved candidates against current
// local records. The public result has no provider IDs, names or contact data.
type SavedReview = {
  rows: { contactId: string; at: number; stats: Report }[]; next: string | null; unavailable: number;
};
export const reviewSavedOcean: RegisteredAction<"public", Infer<typeof oceanReviewArgs>, Promise<SavedReview>> = action({
  args: oceanReviewArgs,
  handler: async (ctx, args): Promise<SavedReview> => {
    const { ids, next } = await ctx.runQuery(internal.freePass.reviewPage, args);
    const { organizationId, companyListId } = args;
    const rows = [];
    let unavailable = 0;
    for (const contactId of ids) {
      const row = await ctx.runQuery(internal.freePass.reviewInput, { organizationId, companyListId, contactId });
      const stats = row && await recheckEvidence(row.input, row.portfolio, {
        listId: companyListId, contactId, identity: row.identity,
      }, row.box).catch(() => null);
      if (row && stats) rows.push({ contactId, stats, at: row.at });
      else unavailable++;
    }
    return { rows, next, unavailable };
  },
});

// Only public search and free verifiers here. Raw results and contacts stay
// in memory. Probable matches have a separate encrypted evidence store.
export const searchOfficers = internalAction({
  args: { passId: v.id("outreachFreePasses"), generation: v.number() },
  handler: async (ctx, job): Promise<void> => {
    const group = await ctx.runQuery(internal.freePass.officerGroup, job);
    if (!group) return;
    const onlyOcean = group.ocean === "only";
    const key = group.ocean && oceanKey(group.companyListId);
    const ocean = key ? oceanGroup(key, oceanSlot(ctx)) : undefined;
    let oceanIssue: string | undefined;
    const searches = new Map<string, import("./lib/investorDiscovery").Page[]>();
    const checks = new Map<string, Check>();
    let searchPaused = !!group.searchPaused,
      verifyPaused = !!group.verifyPaused;
    const results = [];
    for (const officer of group.ids) {
      const args = { ...job, officer };
      const active = (extra: { number?: string; address?: string } = {}) =>
        ctx.runQuery(internal.freePass.active, { ...args, ...extra });
      if (!(await active())) continue;
      const row = await ctx.runQuery(internal.freePass.officerInput, args).catch(() => null);
      if (!row) continue;
      const { input, identity, portfolio, records, needPhone, needEmail } = row;
      const stats: Report = onlyOcean ? {} : { ...records.stats };
      const { calls, observed } = observeTreg();
      const plan = officerPlan(input, portfolio);
      let phone: Phone | undefined, email: Email | undefined, pending: Email | undefined, verifier: string | undefined;
      const keep = async (options: { phones: Phone[]; emails: Email[] }) => {
        if (needPhone && !phone) {
          for (const candidate of options.phones) {
            if (await active({ number: candidate.number })) {
              phone = candidate;
              break;
            }
            note(stats, "officerBlocked");
          }
        }
        if (needEmail && !email && !pending) {
          for (const candidate of options.emails) {
            const address = candidate.email;
            const current = () => active({ address });
            if (!(await current())) {
              note(stats, "officerBlocked");
              continue;
            }
            let verdict = checks.get(address);
            if (!verdict) {
              if (verifyPaused) verdict = { verdict: "pause" };
              else {
                verdict = await verifyFree(ctx, address, current, observed, true);
                note(stats, "verifier-" + (verdict.provider ?? verdict.verdict));
                if (verdict.verdict === "pause") verifyPaused = true;
              }
              checks.set(address, verdict);
            }
            if (verdict.verdict === "valid") {
              verifier = verdict.provider;
              email = { ...candidate, verified: true };
              break;
            }
            if (verdict.verdict === "pause") {
              pending = candidate;
              break;
            }
            note(stats, "officerRejectedEmail");
          }
        }
      };
      try {
        if (!needPhone && !needEmail) note(stats, "officerAlreadyHeld");
        else if (!plan) note(stats, "officerUnclear");
        else {
          if (!onlyOcean) await keep(records);
          const missing = () => (needPhone && !phone) || (needEmail && !email && !pending);
          if (group.ocean && !oceanIssue && missing()) {
            const result = ocean
              ? await ocean(
                  // A storefront sign alone may identify a tenant. Only use corroborated aliases.
                  input, { ...portfolio, alias: undefined }, stats,
                  (records) => ctx.runMutation(internal.freePass.reserveOcean, { ...args, identity, records }),
                  { phone: needPhone && !phone, email: needEmail && !email && !pending },
                  {
                    scope: { listId: group.companyListId!, contactId: officer, identity },
                    previous: row.evidence,
                    save: (box) => ctx.runMutation(internal.freePass.saveOceanEvidence, { ...args, identity, box }),
                  },
                ).catch(() => ({ issue: oceanUnavailable }))
              : { issue: "Check the LeadOcean key and list settings." };
            if ("issue" in result) oceanIssue = result.issue;
            else await keep(result);
          }
          if (!onlyOcean && missing()) {
            note(stats,"officerPlanned");
            const pages: import("./lib/investorDiscovery").Page[] = [];
            for (const query of new Set(plan.queries)) {
              if (searches.has(query)) {
                pages.push(...searches.get(query)!);
                note(stats, "officerReuse");
                continue;
              }
              if (searchPaused) {
                note(stats, "officerLimited");
                break;
              }
              if (!(await active())) break;
              try {
                let capped = false;
                let found = await publicSearch(
                  ctx,
                  query,
                  () => {
                    capped = true;
                  },
                  true,
                );
                if (capped) {
                  const key = starterKey(process.env);
                  if (!key || !(await ctx.runMutation(internal.freePass.reserveCompanyLite, args))) {
                    note(stats, "officerLimited");
                    searchPaused = true;
                    break;
                  }
                  note(stats, "officerStarter");
                  const data = await liteSearch(query, key);
                  if (!Array.isArray(data)) {
                    note(stats, "officerLimited");
                    searchPaused = true;
                    break;
                  }
                  found = data;
                } else note(stats, "officerKeyless");
                searches.set(query, found);
                pages.push(...found);
                note(stats, "officerPages", found.length);
              } catch {
                note(stats, "officerSearchError");
              }
            }
            if (pages.length) { note(stats,"officerWithPages"); await keep(officerEvidence(input, portfolio, pages, stats)); }
          }
        }
      } catch {
        note(stats, "officerError");
      }
      for (const value of [phone, email, pending]) if (value) note(stats, "candidate-" + value.source);
      results.push({ officer, identity, calls, stats, phone, email, pending, verifier });
      if (onlyOcean && oceanIssue) break;
    }
    await ctx.runMutation(internal.freePass.saveOfficers, { ...job, results, verifyPaused, searchPaused, oceanIssue });
  },
});
