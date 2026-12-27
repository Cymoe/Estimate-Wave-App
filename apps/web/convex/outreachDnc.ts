// Only newly requested lookups enter this queue. Each organization has one active batch,
// so repeated numbers can reuse the preceding job's answer even across list pages.
import { contactChannel, markReceiptSaved } from "./outreachReceipts";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { savedBusinessFields } from "./lib/businessLookup";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { dncCandidates, dncResult } from "./schema";
import { listsState, onDoNotCall } from "./calls";
import { isSuperAdmin, nowIso } from "./lib/access";
import { eligible, listActive } from "./freePass";
import { toolsUnlocked } from "./lib/tools";
import { BulkDncError, INVALID_DNC_REPORT, pollBulkDnc, submitBulkDnc } from "./lib/bulkDnc";
import { CHECK_AT_MOST, rankPhones, tracerfyKey } from "./lib/skipTrace";
import { askedByOwner, bumpStat, cellsOf, DNC_REUSE_MS, isCompany, knownFor, knownOf, queueScreen, scheduleDncBatch, settleAfterLookup, writeEnrichment } from "./outreach";
import { recordResults, reserveUsage } from "./outreachCosts";

type Batch = Doc<"outreachDncBatches">;
type Result = Batch["results"][number];
const batchArgs = { batchId: v.id("outreachDncBatches") };
const SOURCE = "tracerfy-dnc";
const OWNERS_PER_JOB = 100;
const GAP_MS = 31_000; // Tracerfy allows 10 uploads in five minutes across the whole account.
const TIMEOUT = "Bulk Do Not Call screening timed out. Check the job in Tracerfy before retrying.";

export const stage = internalMutation({
  args: { queueId: v.id("outreachQueue"), screen: dncCandidates },
  handler: async (ctx, { queueId, screen }) => {
    const row = await ctx.db.get(queueId);
    if (row?.state !== "active" || !row.fields.includes("phone")) return;
    const c = await ctx.db.get(row.contactId);
    if (!c || c.organizationId !== row.organizationId) return;
    const cells = cellsOf(c);
    if (cells.phone.status !== "running" || cells.phone.at !== row.at) return;
    if ((await savedBusinessFields(ctx, c))?.phone) {
      await writeEnrichment(ctx, { contactId: c._id, field: "phone", queueId });
      return;
    }
    const phones = rankPhones(screen.phones).slice(0, CHECK_AT_MOST);
    if (!phones.length) {
      await writeEnrichment(ctx, { contactId: c._id, field: "phone", queueId, budgetId: row.budgetId, error: "No valid phone numbers to screen.", tries: screen.tries });
      return;
    }
    // Move the existing hold. A late watchdog or exception from the original lookup
    // cannot finish this field now that it has a different start stamp.
    const at = new Date(Math.max(Date.now(), Date.parse(row.at) + 1)).toISOString();
    await ctx.db.patch(row._id, { fields: row.fields.filter((f) => f !== "phone") });
    await ctx.db.patch(c._id, { enrichment: { ...cells, phone: { ...cells.phone, at } }, updatedAt: at });
    await queueScreen(ctx, c, at, { ...screen, phones }, row.free, row.budgetId);
  },
});

const waiting = (ctx: MutationCtx, organizationId: Id<"organizations">) =>
  ctx.db.query("outreachQueue").withIndex("by_state_and_organization", (q) => q.eq("state", "screening").eq("organizationId", organizationId));

// An upload belongs to a single approval. Other runs (including legacy jobs
// without a budget) stay queued and may reuse the resulting cached answers.
async function nextGroup(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const rows = await waiting(ctx, organizationId).take(OWNERS_PER_JOB);
  const first = rows[0];
  if (!first) return [];
  return rows.filter(row => row.budgetId === first.budgetId);
}

async function closeBatch(ctx: MutationCtx, batch: Batch) {
  await ctx.db.delete(batch._id);
  if (await waiting(ctx, batch.organizationId).first()) await scheduleDncBatch(ctx, batch.organizationId);
}

async function startSettlement(ctx: MutationCtx, batch: Batch, error?: string) {
  await ctx.db.patch(batch._id, { phase: "settling", queueIds: batch.queueIds, results: batch.results, error });
  await ctx.scheduler.runAfter(0, internal.outreachDnc.settle, { batchId: batch._id });
}

// A transactional claim precedes the only paid HTTP request. A second invocation,
// including one after a lost HTTP response, cannot claim this job again.
export const claim = internalMutation({
  args: batchArgs,
  handler: async (ctx, { batchId }): Promise<string[] | null> => {
    const batch = await ctx.db.get(batchId);
    if (batch?.phase !== "gathering") return null;
    const { organizationId } = batch;
    const rows = await nextGroup(ctx, organizationId);
    if (!rows.length) {
      await closeBatch(ctx, batch);
      return null;
    }
    const pace = await ctx.db.query("sourcePace").withIndex("by_source", (q) => q.eq("source", "tracerfy-dnc-bulk")).unique();
    if (pace && pace.nextAt > Date.now()) {
      await ctx.scheduler.runAfter(pace.nextAt - Date.now(), internal.outreachDnc.submit, { batchId });
      return null;
    }
    const candidates = new Set<string>();
    const known = new Map<string, Result>();
    for (const row of rows) {
      const owner = await ctx.db.get(row.contactId);
      if (!owner || owner.organizationId !== organizationId || cellsOf(owner).phone.status !== "running" || cellsOf(owner).phone.at !== row.at) {
        await ctx.db.delete(row._id);
        continue;
      }
      if ((await savedBusinessFields(ctx, owner))?.phone) {
        await writeEnrichment(ctx, { contactId: owner._id, field: "phone", queueId: row._id });
        await ctx.db.delete(row._id);
        continue;
      }
      batch.queueIds.push(row._id);
      for (const phone of row.screen?.phones ?? []) {
        const { number } = phone;
        candidates.add(number);
        if (phone.dnc || phone.litigator) {
          const prev = known.get(number);
          known.set(number, { number, dnc: Boolean(prev?.dnc || phone.dnc), litigator: Boolean(prev?.litigator || phone.litigator) });
        }
      }
    }
    const recent = await ctx.db.query("outreachDncResults")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId).gt("_creationTime", Date.now() - DNC_REUSE_MS))
      .order("desc").take(64);
    for (const job of recent) {
      for (const result of job.results) {
        if (candidates.has(result.number) && !known.has(result.number)) known.set(result.number, result);
      }
    }
    const lists = await listsState(ctx);
    for (const number of candidates) {
      if (await onDoNotCall(ctx, number, lists)) known.set(number, { number, dnc: true, litigator: known.get(number)?.litigator ?? false });
    }
    batch.results = [...known.values()];
    const numbers = [...candidates].filter((n) => !known.has(n));
    if (!numbers.length) {
      await startSettlement(ctx, batch);
      return null;
    }
    // Reserve only the distinct numbers that need a provider check. This
    // commits with the phase change, before any upload can leave the worker.
    const budgetId = rows[0].budgetId;
    if (budgetId) {
      if (!tracerfyKey(process.env)?.trim()) {
        await startSettlement(ctx, batch, "Tracerfy is not connected.");
        return null;
      }
      const reservation = await reserveUsage(ctx, budgetId, organizationId, SOURCE, numbers.length, true, false);
      if (!reservation.ok) {
        await startSettlement(ctx, batch, reservation.error);
        return null;
      }
      if (reservation.units < numbers.length) {
        // Try one number per owner before buying second or third checks.
        const first = new Set(rows.map(row => row.screen?.phones.find(p => !known.has(p.number))?.number));
        numbers.sort((a, b) => Number(first.has(b)) - Number(first.has(a)));
        numbers.length = reservation.units;
      }
    }
    const nextAt = Date.now() + GAP_MS;
    if (pace) await ctx.db.patch(pace._id, { nextAt });
    else await ctx.db.insert("sourcePace", { source: "tracerfy-dnc-bulk", nextAt });
    await ctx.db.patch(batchId, { phase: "submitting", queueIds: batch.queueIds, numbers, results: batch.results });
    return numbers;
  },
});

const safeError = (e: unknown) => e instanceof BulkDncError ? e.message : "Bulk Do Not Call screening failed. Check Tracerfy before retrying.";

export const submit = internalAction({
  args: batchArgs,
  handler: async (ctx, args): Promise<void> => {
    const numbers: string[] | null = await ctx.runMutation(internal.outreachDnc.claim, args);
    if (!numbers) return;
    let jobId: number;
    try {
      jobId = await submitBulkDnc(tracerfyKey(process.env) ?? "", numbers);
    } catch (e) {
      await ctx.runMutation(internal.outreachDnc.complete, { ...args, error: safeError(e) });
      return;
    }
    await ctx.runMutation(internal.outreachDnc.accepted, { ...args, jobId });
  },
});

export const accepted = internalMutation({
  args: { ...batchArgs, jobId: v.number() },
  handler: async (ctx, { batchId, jobId }) => {
    const batch = await ctx.db.get(batchId);
    if (batch?.phase !== "submitting") return;
    await ctx.db.patch(batchId, { phase: "polling", jobId });
    await ctx.scheduler.runAfter(5_000, internal.outreachDnc.poll, { batchId, attempt: 0 });
  },
});

export const pendingJob = internalQuery({
  args: batchArgs,
  handler: async (ctx, { batchId }): Promise<number | null> => {
    const batch = await ctx.db.get(batchId);
    return batch?.phase === "polling" ? batch.jobId ?? null : null;
  },
});

export const poll = internalAction({
  args: { ...batchArgs, attempt: v.number() },
  handler: async (ctx, { batchId, attempt }): Promise<void> => {
    const jobId: number | null = await ctx.runQuery(internal.outreachDnc.pendingJob, { batchId });
    if (!jobId) return;
    let results: Result[] | null = null;
    try {
      results = await pollBulkDnc(tracerfyKey(process.env) ?? "", jobId);
    } catch (e) {
      if (!(e instanceof BulkDncError && e.retryable)) {
        await ctx.runMutation(internal.outreachDnc.complete, { batchId, error: safeError(e) });
        return;
      }
    }
    if (results) {
      await ctx.runMutation(internal.outreachDnc.complete, { batchId, results });
    } else if (attempt < 22) {
      await ctx.scheduler.runAfter(Math.min(60_000, 5_000 * 2 ** attempt), internal.outreachDnc.poll, { batchId, attempt: attempt + 1 });
    } else {
      await ctx.runMutation(internal.outreachDnc.complete, { batchId, error: TIMEOUT });
    }
  },
});

export const complete = internalMutation({
  args: { ...batchArgs, results: v.optional(v.array(dncResult)), error: v.optional(v.string()) },
  handler: async (ctx, { batchId, results, error }) => {
    const batch = await ctx.db.get(batchId);
    if (!batch || !["submitting", "polling"].includes(batch.phase)) return;
    const expected = new Set(batch.numbers);
    if (!error && results && results.length === expected.size && results.every((r) => expected.delete(r.number))) {
      const id = await ctx.db.insert("outreachDncResults", { organizationId: batch.organizationId, results });
      await ctx.scheduler.runAfter(DNC_REUSE_MS, internal.outreachDnc.forget, { id });
      batch.results.push(...results);
      await startSettlement(ctx, batch);
    } else {
      await startSettlement(ctx, batch, error ?? "Tracerfy returned different numbers than requested. Screening could not be verified.");
    }
  },
});

export const forget = internalMutation({
  args: { id: v.union(v.id("outreachDncResults"), v.id("outreachDncRetries")) },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

// Keep settlement transactions small. Each chunk and its wallet writes commit
// together with removal of the queue IDs, even if the scheduler retries.
export const settle = internalMutation({
  args: batchArgs,
  handler: async (ctx, { batchId }) => {
    const batch = await ctx.db.get(batchId);
    if (batch?.phase !== "settling") return;
    const answers = new Map(batch.results.map((r) => [r.number, r]));
    const lists = await listsState(ctx);
    for (const id of batch.queueIds.splice(0, 10)) {
      const row = await ctx.db.get(id);
      if (!row || row.state !== "screening" || row.organizationId !== batch.organizationId) continue;
      const { contactId, screen } = row;
      const c = await ctx.db.get(contactId);
      if (c && c.organizationId === batch.organizationId && cellsOf(c).phone.at === row.at && cellsOf(c).phone.status === "running" && screen) {
        const phones = [];
        // The platform's owner gets the number even if the check failed, marked as not checked.
        const atCost = await askedByOwner(ctx, cellsOf(c).phone.requestedBy);
        for (const phone of screen.phones) {
          const result = answers.get(phone.number);
          if (!result) {
            const blocked = await onDoNotCall(ctx, phone.number, lists);
            if (atCost) phones.push({ ...phone, ...(blocked ? { dnc: true } : { unchecked: true }) });
            continue;
          }
          // An owner may opt out while the file is being processed.
          const dnc = Boolean(phone.dnc || result.dnc || await onDoNotCall(ctx, phone.number, lists));
          phones.push({ ...phone, dnc, litigator: Boolean(phone.litigator || result.litigator) });
        }
        const clear = phones.filter((p) => !p.dnc && !p.litigator && !p.unchecked && !p.marked).length;
        const checked = phones.filter((p) => !p.unchecked).length;
        const missing = screen.phones.filter(p => !answers.has(p.number));
        // A partial approval can leave some numbers unsubmitted. Only publish
        // a partial answer if at least one is clear and no submitted result is
        // missing. Keep unexamined candidates out of contacts and exports.
        const partial = row.budgetId && clear > 0 && missing.length > 0 && missing.every(p => !batch.numbers.includes(p.number));
        if (missing.length && !atCost) {
          const old = await ctx.db.query("outreachDncRetries").withIndex("by_contact", (q) => q.eq("contactId", contactId)).first();
          if (old) await ctx.db.delete(old._id);
          const retryId = await ctx.db.insert("outreachDncRetries", { contactId, screen: partial ? { ...screen, phones: missing } : screen });
          await ctx.scheduler.runAfter(DNC_REUSE_MS, internal.outreachDnc.forget, { id: retryId });
        }
        if (phones.length && (!missing.length || partial || atCost)) {
          const outcome = clear ? "hit" : checked ? "miss" : "error";
          const note = checked ? `Bulk Do Not Call screening · ${clear} of ${checked} clear` + (missing.length ? ` · ${missing.length} ${atCost ? "not checked" : "withheld"}` : "")
            : (batch.error ?? "Incomplete Do Not Call results.") + " Numbers shown without a check.";
          await writeEnrichment(ctx, { contactId, field: "phone", budgetId: row.budgetId, source: screen.source, phones, tries: [...screen.tries, { source: SOURCE, outcome, note }] });
          if (checked) await bumpStat(ctx, c.organizationId, SOURCE, "phone", clear > 0, 0, nowIso());
        } else {
          const error = batch.error ?? (row.budgetId ? "Provider spending cap reached. Unscreened numbers withheld." : "Incomplete Do Not Call results. Phone numbers withheld.");
          await writeEnrichment(ctx, { contactId, field: "phone", budgetId: row.budgetId, error, tries: [...screen.tries, { source: SOURCE, outcome: "error", note: error }] });
        }
      }
      await ctx.db.delete(id);
      await settleAfterLookup(ctx, contactId);
    }
    if (!batch.queueIds.length) return await closeBatch(ctx, batch);
    await ctx.db.patch(batchId, { queueIds: batch.queueIds });
    await ctx.scheduler.runAfter(0, internal.outreachDnc.settle, { batchId });
  },
});

export const expire = internalMutation({
  args: batchArgs,
  handler: async (ctx, { batchId }) => {
    const batch = await ctx.db.get(batchId);
    if (!batch) return;
    if (batch.phase === "gathering") {
      batch.queueIds = (await nextGroup(ctx, batch.organizationId)).map((r) => r._id);
    }
    await startSettlement(ctx, batch, batch.error ?? TIMEOUT);
  },
});

// Operator-only correction for a paid report rejected by the old CSV reader.
// Use the original provider job reference. Never submit, retry, or renew the cache.
const recovery = {
  listId: v.id("outreachLists"),
  budgetId: v.id("outreachBudgets"),
  retryIds: v.array(v.id("outreachDncRetries")),
  apply: v.optional(v.boolean()),
};
type Recovery = { owners: number; callable: number; applied: boolean };

export const recoverCompleted = internalAction({
  args: { ...recovery, jobId: v.number() },
  handler: async (ctx, { jobId, ...args }): Promise<Recovery> => {
    const results = await pollBulkDnc(tracerfyKey(process.env) ?? "", jobId);
    if (!results) throw new Error("The original screening has not finished.");
    return ctx.runMutation(internal.outreachDnc.restoreCompleted, { ...args, results });
  },
});

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Error("The screening does not match the current failed lookup. No changes made.");
}

export const restoreCompleted = internalMutation({
  args: { ...recovery, results: v.array(dncResult) },
  handler: async (ctx, { listId, budgetId, retryIds, results, apply = false }): Promise<Recovery> => {
    const budget = await ctx.db.get(budgetId);
    requireMatch(budget && budget.listId === listId && budget._creationTime > Date.now() - DNC_REUSE_MS);
    const { organizationId, requestedBy } = budget;
    const org = await ctx.db.get(organizationId);
    const user = await ctx.db.get(requestedBy);
    const member = await ctx.db.query("memberships").withIndex("by_organization_and_user",
      q => q.eq("organizationId", organizationId).eq("userId", requestedBy)).unique();
    requireMatch(org?.isActive && !org.isSample && toolsUnlocked(org) && user && (isSuperAdmin(user) || member?.role === "owner" || member?.role === "admin"));
    requireMatch(await listActive(ctx, { companyListId: listId, organizationId }));
    requireMatch(!(await ctx.db.query("outreachQueue").withIndex("by_budget", q => q.eq("budgetId", budgetId)).first()));

    // Only accept the complete, distinct set already billed under this approval.
    const paid = budget.providers.find(p => p.source === SOURCE);
    const answers = new Map(results.map(r => [r.number, r]));
    requireMatch(paid && paid.usedMicros > 0 && paid.units === results.length && answers.size === results.length);
    requireMatch(retryIds.length > 0 && retryIds.length <= OWNERS_PER_JOB && new Set(retryIds).size === retryIds.length);
    const lists = await listsState(ctx);
    const known = await knownOf(ctx, organizationId);
    const contacts = new Set<Id<"outreachContacts">>();
    const covered = new Set<string>();
    let callable = 0;
    const at = nowIso();
    for (const retryId of retryIds) {
      const retry = await ctx.db.get(retryId);
      requireMatch(retry && retry._creationTime >= budget._creationTime && !contacts.has(retry.contactId));
      const c = await ctx.db.get(retry.contactId);
      requireMatch(c && eligible(c, budget) && isCompany(c) && !knownFor(c, known) && !c.phones?.length && c.listIds.includes(listId));
      contacts.add(c._id);
      const membership = await ctx.db.query("outreachMembers").withIndex("by_list_contact",
        q => q.eq("listId", listId).eq("contactId", c._id)).unique();
      requireMatch(membership?.organizationId === organizationId);
      requireMatch(!(await ctx.db.query("outreachQueue").withIndex("by_contact", q => q.eq("contactId", c._id)).first()));
      const cells = cellsOf(c);
      const old = cells.phone;
      const last = old.tries?.at(-1);
      requireMatch(old.status === "failed" && old.budgetId === budgetId && old.requestedBy === requestedBy &&
        old.error === INVALID_DNC_REPORT && last?.source === SOURCE && last.outcome === "error" &&
        old.at && Math.abs(Date.parse(old.at) - retry._creationTime) < 1000);

      // Already-flagged candidates weren't submitted. Don't publish them, or
      // anything suppressed since the report. Any mismatch rolls back the batch.
      const phones = [];
      for (const phone of retry.screen.phones) {
        if (phone.dnc || phone.litigator) continue;
        const answer = answers.get(phone.number);
        requireMatch(answer && !covered.has(phone.number) && !answer.dnc && !answer.litigator && !(await onDoNotCall(ctx, phone.number, lists)));
        covered.add(phone.number);
        phones.push({ ...phone, dnc: false, litigator: false });
      }
      requireMatch(phones.length > 0);
      callable += phones.length;
      if (!apply) continue;
      // Correct the original yield without unlocking again or spending a free phone.
      if (retry.screen.source) await markReceiptSaved(ctx, budgetId, c._id, retry.screen.source, undefined, phones);
      await recordResults(ctx, budgetId, c, phones, [], 0);
      const tries = [...retry.screen.tries, { source: SOURCE, outcome: "hit" as const, note: "Recovered from the original bulk DNC report" }];
      await ctx.db.patch(c._id, {
        phones: phones.map(contactChannel), updatedAt: at,
        enrichment: { ...cells, phone: { status: "found", source: retry.screen.source, at, budgetId, requestedBy, chargedCents: 0, tries } },
      });
      await bumpStat(ctx, organizationId, SOURCE, "phone", true, 0, at);
      await ctx.db.delete(retryId);
    }
    requireMatch(covered.size === answers.size);
    return { owners: contacts.size, callable, applied: apply };
  },
});
