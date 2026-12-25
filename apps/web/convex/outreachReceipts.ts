// Paid lookup evidence stays private. Never store the request URL, credentials
// or headers. The only information returned to Outreach is the review summary.
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, isSuperAdmin, requireMember } from "./lib/access";
import { seenAs } from "./lib/ownersSeen";
import { forOfficer } from "./lib/emailOutreach";
import { bundledSources } from "./lib/fieldPlan";
import { analyzeReceipt, doNotPursue, isAmbiguousEnformion, isAmbiguousTrace, labelMarks, mismatched, withMarks } from "./lib/lookupReceipt";
import { open, seal } from "./lib/secretBox";
import { ReceiptUnavailable, type Found, type TraceInput } from "./lib/skipTrace";

export const lifetime = 14 * 86400000;
const noArchive = "The private copy could not be saved. Check with the provider before any retry.";
const notSaved = "The reply did not lead to a saved contact field.";
const scope = { organizationId: v.id("organizations"), listId: v.optional(v.id("outreachLists")) };
const one = v.object({ ...scope, id: v.id("outreachReceipts") });
type Receipt = Doc<"outreachReceipts">;
type Job = Pick<Receipt, "contactId" | "queueId" | "source">;
type Summary = Pick<Receipt, "candidatePhones" | "candidateEmails"> & { reason: string };
type Payload = Job & { status: number; input: TraceInput; body: string };

// Bind the server-generated receipt to the exact request object. A later
// attempt for a different officer or street cannot claim this receipt.
type ReceiptId = Id<"outreachReceipts">;
const issued = new WeakMap<TraceInput, Map<string, ReceiptId>>();
export function receiptFor(input: TraceInput, source: string): { receiptId?: ReceiptId } {
  const receiptId = issued.get(input)?.get(source);
  return receiptId ? { receiptId } : {};
}
export function contactChannel<T extends { receiptId?: ReceiptId }>(channel: T) {
  const visible = { ...channel };
  delete visible.receiptId;
  return visible;
}

/** What was found for the right person but carries a mark: held back while the other sources are asked, then shown with its label. */
export type Held = { phones: NonNullable<Found["phones"]>; emails: NonNullable<Found["emails"]>; marks: Map<string, string> };
export function holdFlagged(held: Held, found: Found, input: TraceInput) {
  const owner = input.company && input.person ? { matchedOfficer: input.person.name } : {};
  for (const p of found.phones ?? []) if (p.dnc || p.litigator || p.marked) held.phones.push({ ...p, ...owner });
  for (const e of found.emails ?? []) if (e.marked) held.emails.push({ ...e, ...owner });
}

// Only the inputs used by the lookup adapters. No research or unrelated
// contact fields, even when the caller passed a richer contact document.
function traceInput({ name, company, person, property, mailing, seller, emails, workEmail }: TraceInput): TraceInput {
  return { name, company, person, property, mailing, seller, emails, workEmail };
}

// Inside the retry boundary. Reserve only after the key works. A denial
// propagates unchanged. One physical reply gets one receipt even if both
// contact fields consume it. There is deliberately no provider retry here.
export function receiptFetch(ctx: ActionCtx, queueId: Job["queueId"], contactId: Job["contactId"],
  source: string, input: TraceInput, send: typeof fetch, storageState: { failed?: boolean; review?: boolean; held?: Held } = {},
  /** For a list answer that arrived after its lookup ended. */
  lateBudget?: Id<"outreachBudgets">): typeof fetch {
  // One USASkips submission per transport. A new poll supersedes the
  // previous provisional status only within that exact submission.
  let pending: ReceiptId | undefined;
  return async (url, init) => {
    try {
      if (await open(await seal("lookup")) !== "lookup") throw new Error();
    } catch {
      throw new ReceiptUnavailable();
    }
    const response = await send(url, init);
    const { status } = response;
    const job = { queueId, contactId, source, status };
    let file: Id<"_storage"> | undefined;
    let ambiguous = false;
    let closed = false;
    let attributed: Response | undefined;
    try {
      const original = await response.clone().text();
      const labeled = input.atCost && storageState.held && response.ok ? labelMarks(input, original) : undefined;
      const body = labeled?.body ?? original;
      for (const [key, label] of labeled?.marks ?? []) storageState.held?.marks.set(key, label);
      ambiguous = response.ok && ((source === "tracerfy" && isAmbiguousTrace(input, body)) ||
        (source === "enformion" && isAmbiguousEnformion(input, body)));
      const payload: Payload = { ...job, body: original, input: traceInput(input) };
      const box = await seal(JSON.stringify(payload));
      try {
        file = await ctx.storage.store(new Blob([box], { type: "application/octet-stream" }));
      } catch {
        storageState.failed = true;
        // The reply may already be billed. Retain the billing evidence
        // and let the ordinary importer use the response if possible.
      }
      const { billed, credits, requestId, found: read, reason } = await analyzeReceipt(
        source, body, status, input, response.headers.get("x-request-id") ?? undefined,
      );
      const found = withMarks(read, labeled?.marks ?? new Map());
      if (labeled) {
        const headers = new Headers(response.headers);
        for (const name of ["content-encoding", "content-length"]) headers.delete(name);
        attributed = new Response(body, { status, headers });
      }
      // Only the adjudicated person's channels may reach a named investor
      // lookup. In particular the legacy Enformion adapter drops DNC flags
      // and treats a connected line as verified. Preserve neither shortcut.
      if (response.ok && (source === "enformion" || (source === "tracerfy" && (input.requestedFields || (input.company && input.person))))) {
        if (reason) ambiguous = true;
        if (!ambiguous) {
          const person = {
            phones: found.phones?.filter(p => !p.dnc && !p.litigator && !p.marked) ?? [],
            emails: found.emails?.filter(e => !e.marked) ?? [],
          };
          attributed = Response.json(source === "enformion" ? { person } : { hit: billed === "hit", persons: [person] });
        }
      }
      closed = (ambiguous || !!reason) && doNotPursue(input, body);
      if (!ambiguous && !reason && storageState.held) holdFlagged(storageState.held, found, input);
      // Not clearly this person: the search goes on, and the platform's owner sees it labeled if nothing better turns up.
      else if (labeled && storageState.held) holdFlagged(storageState.held, mismatched(source, input, body), input);
      const candidatePhones = found.phones?.length ?? 0;
      const candidateEmails = found.emails?.length ?? 0;
      let needsCheck = (source === "usaskips" && billed !== "miss") || source === "millionphones";
      if (response.ok && !reason && (source === "fastappend" || source === "skipreach"))
        needsCheck = JSON.parse(body).found !== false;
      const review = needsCheck || !file || billed === "hit" || !!reason || !!(found.person || candidatePhones || candidateEmails);
      const stored: ReceiptId | false = await ctx.runMutation(internal.outreachReceipts.record, {
        ...job, ...(lateBudget && { lateBudget }), pending, billed, credits, requestId, file, candidatePhones, candidateEmails,
        review: review || ambiguous, reason: !file ? noArchive : reason ?? (ambiguous
          ? "The reply may include another person. Check the saved match before using it." : undefined),
      });
      if (!stored) throw new Error();
      if (source === "usaskips") pending = file ? stored : undefined;
      const receipts = issued.get(input) ?? new Map<string, ReceiptId>();
      receipts.set(source, stored);
      issued.set(input, receipts);
    } catch {
      if (file) await ctx.storage.delete(file).catch(() => {});
      throw new ReceiptUnavailable();
    }
    // A household can contain several people with the same surname.
    // Do not pass an ambiguous result to the permissive legacy importer.
    // A planned lookup may still ask the other approved sources, unless
    // this reply says the person must not be pursued.
    if (closed) storageState.review = true;
    if (ambiguous) {
      if (!input.requestedFields) storageState.review = true;
      throw new ReceiptUnavailable("review");
    }
    return attributed ?? response;
  };
}

export const record = internalMutation({
  args: {
    contactId: v.id("outreachContacts"), queueId: v.id("outreachQueue"), source: v.string(),
    status: v.number(), file: v.optional(v.id("_storage")), requestId: v.optional(v.string()),
    billed: v.union(v.literal("hit"), v.literal("miss"), v.literal("unknown")),
    credits: v.optional(v.number()), review: v.boolean(), reason: v.optional(v.string()),
    candidatePhones: v.number(), candidateEmails: v.number(), pending: v.optional(v.id("outreachReceipts")),
    lateBudget: v.optional(v.id("outreachBudgets")),
  },
  handler: async (ctx, { pending, lateBudget, ...args }): Promise<ReceiptId | false> => {
    const job = await ctx.db.get(args.queueId);
    const contact = lateBudget && !job ? await ctx.db.get(args.contactId) : undefined;
    const owner = job ?? contact;
    const budgetId = job ? job.budgetId : lateBudget;
    if (!owner || !budgetId || (job && job.contactId !== args.contactId)) return false;
    const budget = await ctx.db.get(budgetId);
    if (!budget || owner.organizationId !== budget.organizationId) return false;
    const id = await ctx.db.insert("outreachReceipts", {
      ...args, organizationId: owner.organizationId, listId: budget.listId, budgetId: budget._id, saved: false,
    });
    const receipts = budget.receipts ?? { responses: 0, billedHits: 0, credits: 0, saved: 0, review: 0 };
    receipts.responses++;
    if (args.billed === "hit") receipts.billedHits++;
    if (args.source === "tracerfy") receipts.credits += args.credits ?? 0;
    if (args.review) receipts.review++;
    if (pending && args.source === "usaskips" && args.file) {
      const previous = await ctx.db.get(pending);
      if (previous?.review && previous.queueId === args.queueId && previous.contactId === args.contactId &&
          previous.source === args.source && previous.budgetId === budget._id && previous.file && !previous.saved) {
        await ctx.db.patch(pending, { review: false });
        receipts.review--;
      }
    }
    // A miss or an out-of-credit refusal costs nothing. The cap keeps counting the
    // reservation. Only the cost shown to the owner leaves it out.
    const entry = budget.providers.find(p => p.source === args.source);
    if (entry?.units && (args.billed === "miss" || args.status === 402 || (args.source === "skipmatch" && args.status >= 400)))
      entry.freeMicros = Math.min(entry.usedMicros, (entry.freeMicros ?? 0) + entry.usedMicros / entry.units);
    await ctx.db.patch(budget._id, { receipts, providers: budget.providers });
    if (args.file) await ctx.scheduler.runAfter(lifetime, internal.outreachReceipts.expire, { id });
    return id;
  },
});

export const expire = internalMutation({
  args: { id: v.id("outreachReceipts") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row?.file) return;
    const left = row._creationTime + lifetime - Date.now();
    if (left > 0) {
      await ctx.scheduler.runAfter(Math.ceil(left), internal.outreachReceipts.expire, { id });
      return;
    }
    await ctx.storage.delete(row.file);
    await ctx.db.patch(id, { file: undefined, recoveredBox: undefined });
  },
});

// Called in the same transaction as an actual contact write, including
// delayed DNC settlement. A rejected or unpaid field cannot count as saved.
export async function markReceiptSaved(ctx: MutationCtx, budgetId: Receipt["budgetId"], contactId: Job["contactId"],
  source: string, queueId?: Job["queueId"], channels: { source: string; receiptId?: ReceiptId }[] = []) {
  const exact = new Map(channels.flatMap(c => c.receiptId ? [[c.receiptId, c.source] as const] : []));
  const replay = source === "saved-contact";
  const rows = exact.size ? await Promise.all([...exact.keys()].map(id => ctx.db.get(id))) :
    await ctx.db.query("outreachReceipts").withIndex("by_result", q =>
      q.eq("budgetId", budgetId).eq("contactId", contactId).eq("source", source)).order("desc").take(2);
  // Old jobs lack a receipt ID. Never guess when several replies could fit.
  if (!exact.size && (rows.length !== 1 || replay)) return;
  if (!rows.length) return;
  const current = await ctx.db.get(budgetId);
  if (!current) return;
  for (const row of rows) {
    if (!row || row.contactId !== contactId || row.saved || row.status < 200 || row.status >= 300 ||
        row.organizationId !== current.organizationId || row.listId !== current.listId ||
        (exact.size && exact.get(row._id) !== row.source)) continue;
    if (replay) {
      if (!bundledSources.includes(row.source) || !row.file || row._creationTime + lifetime <= Date.now()) continue;
    } else if (row.budgetId !== budgetId || row.source !== source || (queueId && row.queueId !== queueId)) continue;
    const budget = await ctx.db.get(row.budgetId);
    if (!budget?.receipts || row.organizationId !== budget.organizationId || row.listId !== budget.listId) continue;
    const receipts = budget.receipts;
    const review = !!row.reason;
    if (row.review && !review) receipts.review--;
    receipts.saved++;
    await ctx.db.patch(row._id, { saved: true, review });
    await ctx.db.patch(row.budgetId, { receipts });
  }
}

// A person and street are bought once. An attempt the provider refused for
// lack of credit bought nothing. Excuse only an attempt answered by that
// refusal on this contact. A timeout or any other reply still counts.
export async function alreadyAttempted(ctx: QueryCtx, organizationId: Receipt["organizationId"], listId: Receipt["listId"],
  contactId: Receipt["contactId"], source: string, fingerprint: string): Promise<boolean> {
  const attempts = await ctx.db.query("outreachWorkAttempts").withIndex("by_request", q =>
    q.eq("organizationId", organizationId).eq("fingerprint", fingerprint)).take(32);
  if (!attempts.length) return false;
  if ((source !== "usaskips" && source !== "skipmatch") || attempts.length === 32) return true;
  // Skipmatch orders nothing on a 4xx. An order it had not finished is read again under the same key, for a day.
  const unbought = (r: Receipt) => r.status === 402 || source === "skipmatch" &&
    (r.status >= 400 && r.status < 500 || r.status >= 500 && r._creationTime > Date.now() - 24 * 3_600_000);
  const replies = await ctx.db.query("outreachReceipts").withIndex("by_org_list_contact_source", q =>
    q.eq("organizationId", organizationId).eq("listId", listId).eq("contactId", contactId).eq("source", source)).take(32);
  return replies.length === 32 || replies.some(r => !unbought(r)) || !attempts.every(a => replies.some(r =>
    r._creationTime >= a._creationTime && r._creationTime < a._creationTime + (source === "skipmatch" ? 10 : 5) * 60_000));
}

const flagged = (ctx: QueryCtx, organizationId: Receipt["organizationId"], listId?: Receipt["listId"]) =>
  ctx.db.query("outreachReceipts").withIndex("by_review", q =>
    q.eq("organizationId", organizationId).eq("listId", listId).eq("review", true)).order("desc");

export async function hasReceiptReview(ctx: QueryCtx, user: Doc<"users">, organizationId: Receipt["organizationId"], listId?: Receipt["listId"]) {
  if (!isSuperAdmin(user)) {
    const role = (await ctx.db.query("memberships").withIndex("by_organization_and_user", q =>
      q.eq("organizationId", organizationId).eq("userId", user._id)).unique())?.role;
    if (role !== "owner" && role !== "admin") return false;
  }
  return !!await flagged(ctx, organizationId, listId).first();
}

async function authorize(ctx: QueryCtx, organizationId: Receipt["organizationId"], listId?: Receipt["listId"]) {
  const { organization, user } = await requireMember(ctx, organizationId, "admin");
  if (!organization.isActive) fail("FORBIDDEN", "Organization unavailable.");
  if (!listId) return user;
  const list = await ctx.db.get(listId);
  if (!list || list.organizationId !== organizationId || list.archivedAt || list.removing)
    fail("NOT_FOUND", "List unavailable.");
  return user;
}

const fresh = (r: Receipt) => !!r.file && r._creationTime + lifetime > Date.now();
async function subject(ctx: QueryCtx, row: Receipt, user: Doc<"users">) {
  const c = await ctx.db.get(row.contactId);
  return c && c.organizationId === row.organizationId && (!row.listId || c.listIds.includes(row.listId)) && seenAs(user, c) ? c : null;
}

export const review = query({
  args: { ...scope, cursor: v.optional(v.string()) },
  handler: async (ctx, { organizationId, listId, cursor }) => {
    const user = await authorize(ctx, organizationId, listId);
    const page = await flagged(ctx, organizationId, listId).paginate({ numItems: 15, cursor: cursor ?? null });
    const rows = [];
    for (const r of page.page) {
      const c = await subject(ctx, r, user);
      if (!c) continue;
      const replayable = fresh(r);
      rows.push({
        id: r._id, label: c.name, source: r.source, created: r._creationTime,
        billed: r.billed, credits: r.credits, saved: r.saved, requestId: r.requestId,
        reason: !replayable && r.reason !== noArchive ? "The private copy expired." : r.reason ?? notSaved,
        replayable, candidatePhones: replayable ? r.candidatePhones : 0, candidateEmails: replayable ? r.candidateEmails : 0,
        reviewedAt: r.reviewedAt,
      });
    }
    return { rows, cursor: page.isDone ? undefined : page.continueCursor };
  },
});

// Check access, current membership of the list and eligibility both before
// opening the file and at commit. Never accept a file ID from the client.
async function checked(ctx: QueryCtx, { id, organizationId, listId }: Infer<typeof one>) {
  const user = await authorize(ctx, organizationId, listId);
  const r = await ctx.db.get(id);
  if (!r || r.organizationId !== organizationId || r.listId !== listId || !r.review || !r.file || !fresh(r))
    fail("NOT_FOUND", "This reply is no longer available.");
  const c = await subject(ctx, r, user);
  if (!c || await ctx.db.get(r.queueId)) fail("INVALID", "The contact has changed or is still being checked.");
  return {
    file: r.file, status: r.status, source: r.source, requestId: r.requestId,
    contactId: c._id, queueId: r.queueId, name: c.name, company: c.company, person: c.person?.name,
  };
}

export const privateCopy = internalQuery({ args: one, handler: checked });
export const hold = internalMutation({
  args: {
    selection: one, file: v.id("_storage"), name: v.string(), company: v.optional(v.string()),
    person: v.optional(v.string()), recoveredBox: v.optional(v.string()),
    reason: v.string(), candidateEmails: v.number(), candidatePhones: v.number(),
  },
  handler: async (ctx, { selection, file, name, company, person, recoveredBox, ...summary }) => {
    const current = await checked(ctx, selection);
    if (file !== current.file || current.name !== name || current.company !== company || current.person !== person)
      fail("INVALID", "The contact has changed.");
    await ctx.db.patch(selection.id, { ...summary, reviewedAt: Date.now(), recoveredBox });
    return summary;
  },
});

export const reprocess = action({
  args: one,
  handler: async (ctx, selection): Promise<Summary> => {
    const r: Awaited<ReturnType<typeof checked>> = await ctx.runQuery(internal.outreachReceipts.privateCopy, selection);
    let payload: Payload;
    try {
      const file = await ctx.storage.get(r.file);
      if (!file) throw new Error();
      payload = JSON.parse(await open(await file.text()));
      if (payload.contactId !== r.contactId || payload.source !== r.source || payload.queueId !== r.queueId ||
          payload.status !== r.status || payload.input.name !== r.name || payload.input.company !== r.company ||
          (payload.input.person && !forOfficer({ matchedOfficer: payload.input.person.name }, r.person))) throw new Error();
    } catch {
      fail("INVALID", "The saved reply no longer matches this contact or could not be opened.");
    }
    // No live vendor, wallet, screening, message or contact write. Store
    // candidates privately until an authorized verification/screening step.
    const { reason, found } = await analyzeReceipt(r.source, payload.body, r.status, payload.input, r.requestId);
    const candidatePhones = found.phones?.length ?? 0;
    const candidateEmails = found.emails?.length ?? 0;
    const any = candidatePhones || candidateEmails || found.person;
    const recoveredBox = any ? await seal(JSON.stringify({ id: selection.id, found })) : undefined;
    if (recoveredBox && recoveredBox.length > 131072) fail("INVALID", "Too many candidates to hold safely.");
    return ctx.runMutation(internal.outreachReceipts.hold, {
      selection, file: r.file, name: r.name, person: r.person, company: r.company, recoveredBox,
      candidatePhones, candidateEmails, reason: reason ?? (any ? "Possible match held privately for review." : notSaved),
    });
  },
});
