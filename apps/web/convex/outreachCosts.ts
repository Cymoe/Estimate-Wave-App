import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import { savedBusinessFields } from "./lib/businessLookup";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, query, type ActionCtx, type MutationCtx } from "./_generated/server";
import { fail, isSuperAdmin, requireMemberOrStaff } from "./lib/access";
import { hasReceiptReview } from "./outreachReceipts";
import { normalizePhone } from "./lib/intake";
import { sha256 } from "./lib/oauth";
import { contactSource, extraSource, ownerOnly } from "./lib/fieldPlan";
import { personalSources } from "./lib/personalSources";
import { isWorkFinder } from "./lib/workLookup";
import { tracerfyKey, vendors } from "./lib/skipTrace";

type BudgetId = Id<"outreachBudgets">;
type Reservation = { ok: true; units: number } | { ok: false; error: string };
const MICROS_PER_CENT = 10_000;
// Without a cap the wallet and each provider's prepaid credits are the limits.
const RETIRED_CAP_CENTS = 1980;
export const providerBudget = v.object({ runKey: v.string(), capCents: v.optional(v.number()) });

/** The shared Midland limit is gone. Pages opened before that still ask, and hear there is none. */
export const campaign = query({
  args: { organizationId: v.id("organizations"), listId: v.id("outreachLists") },
  handler: async (ctx, { organizationId }): Promise<{ capMicros: number; usedMicros: number; remainingMicros: number } | null> => {
    await requireMemberOrStaff(ctx, organizationId);
    return null;
  },
});

// Reusing the confirmation key reuses its balance, even if two pages arrive
// concurrently or the browser retries the original request.
export async function openBudget(
  ctx: MutationCtx, organizationId: Id<"organizations">, requestedBy: Id<"users">,
  listId: Id<"outreachLists"> | undefined,
  { runKey, capCents: requested }: Infer<typeof providerBudget> = { runKey: crypto.randomUUID() },
): Promise<BudgetId> {
  // The retired default. Only a page opened before it was removed still sends it.
  const capCents = requested === RETIRED_CAP_CENTS ? undefined : requested;
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(runKey) || (capCents !== undefined && (!Number.isSafeInteger(capCents) || capCents < 0 || capCents > 1_000_000)))
    fail("INVALID", "Use a valid lookup key and a spending cap between $0 and $10,000.");
  const prior = await ctx.db.query("outreachBudgets").withIndex("by_org_run", q =>
    q.eq("organizationId", organizationId).eq("runKey", runKey)).unique();
  if (prior) {
    if (prior.capCents !== capCents || prior.requestedBy !== requestedBy || prior.listId !== listId)
      fail("INVALID", "This lookup already has a different approval.");
    return prior._id;
  }
  const asker = await ctx.db.get(requestedBy);
  const owner = !!asker && isSuperAdmin(asker);
  return ctx.db.insert("outreachBudgets", {
    organizationId, requestedBy, listId, runKey, capCents, usedMicros: 0, blocked: 0,
    fieldPlan: true,
    lookupSources: [...vendors(process.env), ...personalSources(process.env)]
      .filter(v => v.connected && (owner || !ownerOnly(v.name)) && (!extraSource(v.name) || !!maxMicros(v.name))).map(v => v.name),
    verifiedEmails: 0, callablePhones: 0, walletCents: 0, providers: [],
  });
}

// Upper bounds per physical request, except bulk DNC which is per number.
// A Tracerfy trace uses five credits. Bulk DNC uses one credit per number,
// including numbers that come back blocked. Instant DNC is a different rate.
const BULK_DNC_MICROS = 2 * MICROS_PER_CENT;
const defaults: Record<string, number> = {
  opensosdata: 100_000,
  tracerfy: 100_000,
  "tracerfy-dnc": BULK_DNC_MICROS,
  skipmatch: 100_000,
};
export function maxMicros(source: string): number | undefined {
  if (source === "claude") return;
  const setting = process.env.OUTREACH_PROVIDER_MAX_MICROS;
  let rate = Object.hasOwn(defaults, source) ? defaults[source] : undefined;
  if (setting !== undefined) {
    try {
      const rates = JSON.parse(setting);
      if (!rates || typeof rates !== "object" || Array.isArray(rates)) return;
      if (Object.hasOwn(rates, source)) rate = rates[source];
    } catch { return; }
  }
  if (!Number.isSafeInteger(rate) || !rate || rate <= 0) return;
  // An outdated lower override would let the actual bill exceed the cap.
  if (source === "tracerfy-dnc" && rate < BULK_DNC_MICROS) return;
  if (extraSource(source) && rate < contactSource(source)!.micros) return;
  return rate;
}

export const screeningRateMicros = () => maxMicros("tracerfy-dnc");
export const screeningPriced = () => screeningRateMicros() !== undefined;

// The budget document is the serialization point for all workers. Reserve
// before external I/O. A timeout, miss or lost reply may still be billed.
export async function reserveUsage(
  ctx: MutationCtx, budgetId: BudgetId, organizationId: Id<"organizations">, source: string, units: number,
  allowPartial = false, needsScreening = false,
): Promise<Reservation> {
  const budget = await ctx.db.get(budgetId);
  if (!budget || budget.organizationId !== organizationId || !Number.isSafeInteger(units) || units <= 0 ||
      !/^[a-z0-9-]{1,64}$/.test(source)) return { ok: false, error: "Provider authorization unavailable." };
  const price = maxMicros(source);
  const rate = budget.fieldPlan && price && price < (contactSource(source)?.micros ?? 0) ? undefined : price;
  // Don't pay solely for a phone if we already know that even one new
  // number couldn't be screened. The bulk submit still reserves separately
  // after deduplication, once the exact number of uncached lines is known.
  const screening = needsScreening ? (tracerfyKey(process.env)?.trim() ? screeningRateMicros() : undefined) : 0;
  const remaining = budget.capCents === undefined ? Infinity : budget.capCents * MICROS_PER_CENT - budget.usedMicros;
  const fits = rate && screening !== undefined ? Math.floor(Math.max(0, remaining - screening) / rate) : 0;
  const accepted = fits >= units ? units : allowPartial && source === "tracerfy-dnc" ? fits : 0;
  const cost = rate ? accepted * rate : 0;
  const providers = budget.providers;
  let entry = providers.find(p => p.source === source);
  if (!entry) {
    entry = { source, units: 0, usedMicros: 0, blocked: 0 };
    providers.push(entry);
  }
  const denied = accepted < units ? 1 : 0;
  entry.blocked += denied;
  entry.units += accepted;
  entry.usedMicros += cost;
  await ctx.db.patch(budgetId, {
    usedMicros: budget.usedMicros + cost, blocked: budget.blocked + denied, providers,
  });
  if (accepted) return { ok: true, units: accepted };
  if (screening === undefined) return { ok: false, error: "Provider screening unavailable or unpriced." };
  return { ok: false, error: rate ? "Provider spending cap would be exceeded." : "Provider has no confirmed maximum price." };
}

export const jobBudget = internalQuery({
  args: { queueId: v.id("outreachQueue") },
  handler: async (ctx, { queueId }): Promise<{ budgetId: BudgetId; lookupSources?: string[]; fieldPlan?: boolean; retrySources?: Doc<"outreachQueue">["retrySources"] } | null> => {
    const job = await ctx.db.get(queueId);
    if (!job || job.state !== "active") throw new Error("Lookup is no longer active.");
    if (job.retrySources && !job.budgetId) throw new Error("Source retry approval unavailable.");
    if (!job.budgetId) return null;
    const budget = await ctx.db.get(job.budgetId);
    if (!budget || budget.organizationId !== job.organizationId || budget.listId !== job.listId)
      throw new Error("Lookup approval is no longer valid.");
    return { budgetId: job.budgetId, lookupSources: budget.lookupSources, fieldPlan: budget.fieldPlan, retrySources: job.retrySources };
  },
});

export const workAttempt = v.object({ identity: v.string(), key: v.string(), nameKey: v.string() });

export const personAttempt = v.object({ identity: v.string(), fingerprint: v.string() });
export const reserve = internalMutation({
  args: { queueId: v.id("outreachQueue"), budgetId: v.id("outreachBudgets"), source: v.string(), units: v.number(), phone: v.optional(v.boolean()) },
  handler: async (ctx, { queueId, budgetId, source, units, phone }): Promise<Reservation> => {
    const job = await ctx.db.get(queueId);
    if (!job || job.state !== "active" || !job.fields.length || job.budgetId !== budgetId)
      return { ok: false, error: "Provider approval expired." };
    const contact = await ctx.db.get(job.contactId);
    const saved = contact && await savedBusinessFields(ctx, contact);
    if (job.fields.some(field => saved?.[field])) return { ok: false, error: "Business contact changed. Refresh Outreach." };
    // Investor work-email requests require the atomic evidence check,
    // even from an older queued task that predates the new finder.
    if (isWorkFinder(source)) {
      if (!contact || contact.kinds.includes("investor")) return { ok: false, error: "A verified business is required." };
    }
    if (extraSource(source)) return { ok:false, error:"Personal lookup not approved." };
    return reserveUsage(ctx, budgetId, job.organizationId, source, units, false, phone);
  },
});

export async function budgetForJob(ctx: ActionCtx, queueId: Id<"outreachQueue">) {
  const approval: { budgetId: BudgetId; lookupSources?: string[]; fieldPlan?: boolean; retrySources?: Doc<"outreachQueue">["retrySources"] } | null =
    await ctx.runQuery(internal.outreachCosts.jobBudget, { queueId });
  if (!approval) return; // Pre-deployment jobs and separate research requests.
  const { budgetId, lookupSources } = approval;
  const spend = async (source: string, units = 1, phone = false, work?: Infer<typeof workAttempt>, person?: Infer<typeof personAttempt>) => {
    const result: Reservation = work
      ? await ctx.runMutation(internal.waterfallDiscovery.reserveWork, { queueId, budgetId, source, work })
      : person ? await ctx.runMutation(internal.waterfallDiscovery.reservePerson, { queueId, budgetId, source, units, phone, person })
      : await ctx.runMutation(internal.outreachCosts.reserve, { queueId, budgetId, source, units, phone });
    // Throw only after the mutation commits so the denial stays visible.
    if (!result.ok) throw new Error(result.error);
  };
  return { spend, lookupSources, fieldPlan: approval.fieldPlan, retrySources: approval.retrySources };
}

type Contact = Doc<"outreachContacts">;
type Phone = NonNullable<Contact["phones"]>[number];
type Email = NonNullable<Contact["emails"]>[number];
const verified = (e: Email) => e.verified === true ? e.email.trim().toLowerCase() : undefined;
const callable = (p: Phone) => p.dnc === false && !p.litigator && !p.marked ? normalizePhone(p.number) : undefined;

// Runs in the same transaction that actually publishes the result and charges
// the wallet. Failed, unpaid, simulated and shared lookups do not add yield.
export async function recordResults(
  ctx: MutationCtx, budgetId: BudgetId, contact: Contact, phones: Phone[], emails: Email[], walletCents: number,
) {
  const budget = await ctx.db.get(budgetId);
  if (!budget || budget.organizationId !== contact.organizationId) fail("INVALID", "Lookup budget unavailable.");
  async function fresh(kind: string, old: (string | undefined)[], found: (string | undefined)[]) {
    let count = 0;
    for (const value of new Set(found)) {
      if (!value || old.includes(value)) continue;
      const fingerprint = await sha256([budgetId, kind, value].join("/"));
      const prior = await ctx.db.query("outreachBudgetResults").withIndex("by_result", q =>
        q.eq("budgetId", budgetId).eq("fingerprint", fingerprint)).first();
      if (prior) continue;
      await ctx.db.insert("outreachBudgetResults", { budgetId, fingerprint });
      count++;
    }
    return count;
  }
  const addedPhones = await fresh("phone", (contact.phones ?? []).map(callable), phones.map(callable));
  const addedEmails = await fresh("email", (contact.emails ?? []).map(verified), emails.map(verified));
  if (walletCents || addedPhones || addedEmails) await ctx.db.patch(budgetId, {
    walletCents: budget.walletCents + walletCents,
    callablePhones: budget.callablePhones + addedPhones,
    verifiedEmails: budget.verifiedEmails + addedEmails,
  });
}

export const latest = query({
  args: { organizationId: v.id("organizations"), listId: v.optional(v.id("outreachLists")) },
  handler: async (ctx, { organizationId, listId }) => {
    const { user } = await requireMemberOrStaff(ctx, organizationId);
    const b = await ctx.db.query("outreachBudgets").withIndex("by_org_list", q =>
      q.eq("organizationId", organizationId).eq("listId", listId)).order("desc").first();
    if (!b) return null;
    const active = !!await ctx.db.query("outreachQueue").withIndex("by_budget", q => q.eq("budgetId", b._id)).first();
    const { runKey, capCents, usedMicros, blocked, verifiedEmails, callablePhones, walletCents, providers } = b;
    return {
      costMicros: usedMicros - providers.reduce((sum, p) => sum + (p.freeMicros ?? 0), 0), atCost: isSuperAdmin(user),
      runKey, capCents, usedMicros, blocked, verifiedEmails, callablePhones, walletCents, providers, active, created: b._creationTime,
      ...(b.receipts && { receipts: b.receipts }),
      ...(await hasReceiptReview(ctx, user, organizationId, listId) && { hasReceiptReview: true }),
    };
  },
});
