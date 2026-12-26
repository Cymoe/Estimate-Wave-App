// Server-only. A recent reply can avoid a duplicate purchase. It cannot
// authorize a new request, verify an inbox, or clear a telephone number.
import { v, type Infer, type ObjectType } from "convex/values";
import type { RegisteredQuery } from "convex/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, type ActionCtx } from "./_generated/server";
import { listsState, onDoNotCall } from "./calls";
import { suppressed } from "./freePass";
import { isSampleAddress } from "./lib/emailOutreach";
import { bundledSources as sources } from "./lib/fieldPlan";
import { validEmail, validPhone } from "./lib/individualProviders";
import { knownFor, knownOf } from "./outreach";
import { analyzeReceipt, doNotPursue, isAmbiguousTrace, labelMarks, mismatched, withMarks } from "./lib/lookupReceipt";
import { officerName, personAttemptKey } from "./lib/personAlternatives";
import { personalRequest } from "./lib/personalSources";
import { open } from "./lib/secretBox";
import { NOT_VERIFIED, dedupeEmails, rankPhones, type Field, type Found, type TraceInput, type Vendor } from "./lib/skipTrace";
import { searchName } from "./lib/ownerSearch";
import { holdFlagged, lifetime, type Held } from "./outreachReceipts";
import { currentDiscovery } from "./waterfallDiscovery";

const jobArgs = v.object({
  contactId: v.id("outreachContacts"), queueId: v.id("outreachQueue"), listId: v.optional(v.id("outreachLists")),
});
type Job = Infer<typeof jobArgs>;
type Receipt = Pick<Doc<"outreachReceipts">, "_id" | "queueId" | "source" | "status" | "file" |
  "requestId" | "_creationTime" | "credits" | "billed" | "reason">;
type Snapshot = { identity: string; name: string; company?: string; rows: Receipt[] };
type Results = {
  vendor: Vendor | undefined;
  covered: string[];
  review: string[];
  coveredKeys: string[];
  reviewKeys: string[];
  /** A saved reply says not to pursue this person, or the lookup is no longer current. */
  stop?: boolean;
};

// Bounded, indexed reads. A missing archive, a still-open prior job or
// overflow is a hold, not permission to repurchase an unknown request.
const maxPerSource = 6;
const scope = { job: jobArgs, fields: v.array(v.union(v.literal("phone"), v.literal("email"))) };
export const recent: RegisteredQuery<"internal", ObjectType<typeof scope>, Promise<Snapshot | null>> = internalQuery({
  args: scope,
  handler: async (ctx, args): Promise<Snapshot | null> => {
    const live = await currentDiscovery(ctx, args);
    if (!live) return null;
    const { contact: c, identity } = live;
    const { listId } = args.job;
    const rows = await Promise.all(sources.map(async source => {
      const archived = await ctx.db.query("outreachReceipts").withIndex("by_org_list_contact_source", q =>
        q.eq("organizationId", c.organizationId).eq("listId", listId).eq("contactId", c._id)
          .eq("source", source).gt("_creationTime", Date.now() - lifetime))
        .order("desc").take(maxPerSource + 1);
      return Promise.all(archived.filter(r => r.status >= 200 && r.status < 300).map(async r => {
        const { queueId, status, requestId, _creationTime, credits, billed, reason } = r;
        const budget = await ctx.db.get(r.budgetId);
        const readable = archived.length <= maxPerSource && budget?.organizationId === c.organizationId &&
          budget.listId === listId && !await ctx.db.get(queueId);
        return { _id: r._id, queueId, source, status, requestId, _creationTime, credits, billed, reason,
          ...(readable && r.file ? { file: r.file } : {}) };
      }));
    }));
    return { identity, name: searchName(c), company: c.company, rows: rows.flat() };
  },
});

// The same exclusions as waterfallDiscovery.allowed, read once for the
// bundle. Do not scan every client and lead separately for every number.
type Permission = { numbers: boolean[]; addresses: boolean[] };
const allowedArgs = { ...scope, identity: v.string(), numbers: v.array(v.string()), addresses: v.array(v.string()) };
export const allowed: RegisteredQuery<"internal", ObjectType<typeof allowedArgs>, Promise<Permission>> = internalQuery({
  args: allowedArgs,
  handler: async (ctx, args): Promise<Permission> => {
    const none = { numbers: [], addresses: [] };
    const live = await currentDiscovery(ctx, args);
    if (!live) return none;
    const c = live.contact;
    const known = await knownOf(ctx, c.organizationId);
    if (knownFor(c, known)) return none;
    const lists = args.numbers.length ? await listsState(ctx) : [];
    const numbers = await Promise.all(args.numbers.map(async number =>
      args.fields.includes("phone") && !known.has("p:" + number) &&
      !c.phones?.some(p => validPhone(p.number) === number) && !await onDoNotCall(ctx, number, lists)));
    const addresses = await Promise.all(args.addresses.map(async email =>
      args.fields.includes("email") && !isSampleAddress(email) && !known.has("e:" + email) &&
      !c.emails?.some(e => e.marked !== NOT_VERIFIED && validEmail(e.email) === email) && !await suppressed(ctx, c.organizationId, email)));
    return { numbers, addresses };
  },
});

const word = (s?: string) => (s ?? "").trim().replace(/\s+/g, " ").toUpperCase();
function subject(input: TraceInput) {
  if (input.workEmail || !input.name) return;
  const who = officerName(input.person);
  if ((input.company || input.person) && !who) return;
  // Vendor wire keys omit middle names and generations. Require those
  // independently before attributing a reply to another invocation.
  return JSON.stringify([word(input.name), word(input.company), word(who?.name), word(input.person?.via)]);
}

type Evidence = { source: string; key?: string; review: boolean; stop?: boolean; found?: Found; doubtful?: Found; owner?: string; expires?: number; zip?: string };
// The purchase key intentionally ignores ZIP corrections. A conflicting ZIP
// still invalidates personal evidence, even when a new purchase is blocked.
function sameZip(row: Evidence, input: TraceInput) {
  return !row.zip || row.zip === personalRequest(row.source, input)?.zip;
}
type Archive = { identity: string; rows: Evidence[] };
/** Keep local to one action. Never store, serialize or log this cache. */
export type SavedEvidenceCache = Map<string, Promise<Archive | null>>;
async function read(ctx: ActionCtx, job: Job, row: Receipt, input: TraceInput, held?: Held): Promise<Evidence> {
  const { source } = row;
  const hold: Evidence = { source, review: true };
  try {
    if (!row.file || row._creationTime + lifetime <= Date.now()) return hold;
    const file = await ctx.storage.get(row.file);
    if (!file) return hold;
    const saved = JSON.parse(await open(await file.text()));
    if (saved.contactId !== job.contactId || saved.queueId !== row.queueId ||
        saved.source !== source || saved.status !== row.status || typeof saved.body !== "string" ||
        !saved.input?.name || !saved.input.mailing || word(saved.input.name) !== word(input.name) ||
        word(saved.input.company) !== word(input.company)) return hold;
    const prior = await personAttemptKey(source, saved.input);
    if (!prior) return hold;
    hold.key = prior;
    // The platform's owner reads a marked reply too, with the mark as a label.
    const labeled = input.atCost && held ? labelMarks(saved.input, saved.body) : undefined;
    const body = labeled?.body ?? saved.body;
    for (const [key, label] of labeled?.marks ?? []) held?.marks.set(key, label);
    const answer = await analyzeReceipt(source, body, row.status, saved.input, row.requestId);
    // Saved as doubtful before an empty EnformionGO reply was known to be one.
    const emptyAfterAll = source === "enformion" && answer.billed === "miss" && row.billed === "unknown";
    if ((answer.billed !== row.billed && !emptyAfterAll) || answer.credits !== row.credits ||
        (row.requestId && row.requestId !== answer.requestId)) return hold;
    const owner = subject(saved.input);
    if (!owner) return hold;
    // A saved doubt stands unless the mark was all of it.
    const markOnly = labeled && body !== JSON.stringify(JSON.parse(saved.body)) && !(source === "tracerfy" && isAmbiguousTrace(saved.input, body));
    if (answer.reason || (row.reason && !markOnly && !emptyAfterAll)) return { ...hold, stop: doNotPursue(saved.input, body),
      ...(labeled && { owner, doubtful: mismatched(source, saved.input, body), zip: personalRequest(source, saved.input)?.zip }) };
    const read = withMarks(answer.found, labeled?.marks ?? new Map());
    const found = {
      phones: read.phones?.map(p => ({ ...p, receiptId: row._id })),
      emails: read.emails?.map(e => ({ ...e, receiptId: row._id })),
    };
    return { source, key: prior, review: false, found, owner, expires: row._creationTime + lifetime,
      zip: personalRequest(source, saved.input)?.zip };
  } catch {
    // Corrupt, expired and undecryptable payloads never reach the ledger.
    return hold;
  }
}

export async function savedContactEvidence(
  ctx: ActionCtx, job: Job, input: TraceInput, fields: Field[], cache: SavedEvidenceCache = new Map(), held?: Held,
): Promise<Results> {
  const empty: Results = { vendor: undefined, covered: [], review: [], coveredKeys: [], reviewKeys: [] };
  const requested = fields.filter((f): f is "phone" | "email" => f === "phone" || f === "email");
  if (!requested.length) return empty;
  const args = { job, fields: requested };
  const scopeKey = JSON.stringify([job.queueId, job.contactId, job.listId, input.name, input.company, requested]);
  async function load(): Promise<Archive | null> {
    const current: Snapshot | null = await ctx.runQuery(internal.savedContactEvidence.recent, args);
    if (!current || current.name !== input.name || current.company !== input.company) return null;
    const rows = await Promise.all(current.rows.map(row => read(ctx, job, row, input, held)));
    return { identity: current.identity, rows };
  }
  if (!cache.has(scopeKey)) cache.set(scopeKey, load());
  const current = await cache.get(scopeKey);
  if (!current) return { ...empty, covered: [...sources], review: [...sources], stop: true };
  if (!current.rows.length) return empty;
  const who = subject(input);
  const keys = new Map(await Promise.all(sources.map(async s => [s, await personAttemptKey(s, input)] as const)));
  const rows = current.rows.map(r => r.key === keys.get(r.source) && (!who || r.owner !== who || !sameZip(r, input) || !r.expires || r.expires <= Date.now())
    ? { ...r, review: true } : r);
  const relevant = rows.filter(r => !r.key || r.key === keys.get(r.source));
  const unique = (values: string[]) => [...new Set(values)];
  const covered = unique(relevant.map(r => r.source));
  const review = unique(relevant.filter(r => r.review).map(r => r.source));
  const coveredKeys = unique(rows.flatMap(r => r.key ? [r.key] : []));
  const reviewKeys = unique(rows.flatMap(r => r.review && r.key ? [r.key] : []));
  const result = { ...empty, covered, review, coveredKeys, reviewKeys, ...(relevant.some(r => r.stop) && { stop: true }) };
  // Already paid for, but not clearly this person: shown with its label if nothing better turns up.
  if (held && who) for (const r of relevant) if (r.doubtful && r.key && r.owner === who && sameZip(r, input)) holdFlagged(held, r.doubtful, input);
  const usable = relevant.filter(r => !review.includes(r.source) && r.found);
  if (!usable.some(r => r.found?.phones?.length || r.found?.emails?.length)) return result;
  if (held) for (const r of usable) if (sameZip(r, input)) holdFlagged(held, r.found!, input);
  const identity = current.identity;
  const officer = input.company && officerName(input.person)?.name;
  const attribution = officer ? { matchedOfficer: officer } : {};
  result.vendor = {
    name: "saved-contact", connected: true, free: true, fields: requested,
    async trace(now, field) {
      if (!who || subject(now) !== who || (field && !requested.some(f => f === field))) return {};
      const matched = await Promise.all(usable.map(async row =>
        row.expires && row.expires > Date.now() && sameZip(row, now) && row.key === await personAttemptKey(row.source, now) ? row.found! : {}));
      const phones = requested.includes("phone") ? rankPhones(matched.flatMap(f => f.phones ?? []))
        .filter(p => !p.dnc && !p.litigator && !p.marked).slice(0, 16) : [];
      const emails = requested.includes("email") ? dedupeEmails(matched.flatMap(f => f.emails ?? [])).filter(e => !e.marked).slice(0, 16) : [];
      if (!phones.length && !emails.length) return {};
      const { numbers, addresses }: Permission = await ctx.runQuery(internal.savedContactEvidence.allowed, {
        ...args, identity, numbers: phones.map(p => p.number), addresses: emails.map(e => e.email),
      });
      // Turned away by our own lists: the platform's owner still sees them, labeled.
      held?.phones.push(...phones.filter((_, i) => !numbers[i]).map(p => ({ ...p, ...attribution })));
      held?.emails.push(...emails.filter((_, i) => !addresses[i]).map(e => ({ ...e, ...attribution })));
      return {
        ...(phones.length && { phones: phones.filter((_, i) => numbers[i]).map(p => ({ ...p, ...attribution })) }),
        ...(emails.length && { emails: emails.filter((_, i) => addresses[i]).map(e => ({ ...e, ...attribution })) }),
      };
    },
  };
  return result;
}
