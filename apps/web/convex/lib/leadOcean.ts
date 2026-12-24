// Direct LeadOcean REST API. Never use an aggregator route or a general
// billing key. Neither account payloads nor raw profiles leave the action.
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { note, type Portfolio, type Report } from "./investorDiscovery";
import { assessLeadOcean, assessLeadOceanReveal, leadOceanContacts } from "./leadOceanMatch";
import { oceanCompleteness } from "./oceanCompleteness";
import {
  readEvidence,
  saveEvidence,
  type SearchPage as Search,
  type EvidenceStore,
  type EvidenceScope,
  type Saved,
} from "./oceanEvidence";
import { seal, open } from "./secretBox";
import { officerPlan } from "./officerSearch";
import type { TraceInput } from "./skipTrace";

const root = "https://api.leadocean.io/v1/";
export const oceanLimit = 5;
export const oceanCeiling = 1000;
const storageIssue = "Private evidence storage is unavailable. Check the encryption key before trying again.";
const reservationRefused = "The record changed or the free pass limit was reached. Check the list before continuing.";
export const oceanUnavailable = "LeadOcean is unavailable. Check the free account before continuing.";
export const oceanExhausted = "Insufficient free LeadOcean records. No paid fallback.";
export const oceanScope = (id?: string) => !!id && process.env.OUTREACH_LEADOCEAN_LIST_ID?.trim() === id;
export const oceanKey = (id?: string) =>
  (oceanScope(id) && process.env.OUTREACH_FREE_DISCOVERY !== "off" && process.env.LEADOCEAN_FREE_API_KEY?.trim()) ||
  undefined;
type Row = Record<string, unknown>;
const row = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const count = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : -1);
export type OceanStatus = { ok: boolean; message: string; remaining?: number };
type Slot = () => Promise<void>;
export const oceanSlot =
  (ctx: ActionCtx): Slot =>
  async () => {
    const delay: number = await ctx.runMutation(internal.outreach.paceSlot, { source: "leadocean", gapMs: 260 });
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  };
type Reply = { data: unknown; meta: Row; malformedMeta?: boolean } | { error: string };

async function request(
  key: string,
  path: "account" | "people/search" | "people/enrich",
  body?: object,
): Promise<Reply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(root + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: controller.signal,
      headers: { "x-api-key": key, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (response.redirected) return { error: oceanUnavailable };
    if (response.status === 401 || response.status === 403)
      return { error: "Check the LeadOcean key and its search and enrich permissions." };
    if (response.status === 402) return { error: oceanExhausted };
    if (response.status === 429) return { error: "LeadOcean rate limit reached. Check again later." };
    if (response.status === 404 && path === "people/enrich") return { data: null, meta: {} };
    if (response.status === 200) {
      const json = row(await response.json());
      if (!json.error && json.success !== false)
        return {
          data: "data" in json ? json.data : json,
          meta: row(json.meta),
          malformedMeta: row(json.meta) !== json.meta,
        };
    }
  } catch {
    // Never log raw provider errors, profile data, or request headers.
  } finally {
    clearTimeout(timer);
  }
  return { error: oceanUnavailable };
}

// Refuse paid plans, paid test packs and accounts with unclear metering.
// docs/limits and api.leadocean.io/llms-full.txt define the account fields.
export async function oceanAccount(key: string, slot: Slot, minimum = 3): Promise<OceanStatus & { thin?: boolean }> {
  await slot();
  const response = await request(key, "account");
  if ("error" in response) return { ok: false, message: response.error };
  const data = row(response.data),
    account = row(data.account),
    records = row(data.records);
  const scopes = row(data.key).scopes;
  const ceiling = count(records.ceiling),
    used = count(records.used),
    remaining = count(records.remaining);
  if (
    String(account.plan).toLowerCase() !== "free" ||
    account.suspended !== false ||
    account.fairUse ||
    records.whenOver !== "refused" ||
    data.testPack != null ||
    (records.addOn != null && records.addOn !== 0) ||
    ceiling <= 0 ||
    ceiling > oceanCeiling ||
    used < 0 ||
    remaining < 0 ||
    used + remaining > ceiling ||
    /^(active|trialing|past_due|unpaid)$/i.test(String(row(data.subscription).status))
  ) {
    return { ok: false, message: "Could not confirm a Free account with a hard stop and no add-ons or test pack." };
  }
  if (!Array.isArray(scopes) || !scopes.includes("search") || !scopes.includes("enrich"))
    return { ok: false, message: "Enable both search and enrich on the LeadOcean key." };
  if (remaining < minimum || records.overLimit) return { ok: false, message: oceanExhausted, remaining };
  return { ok: true, message: "Free plan confirmed.", remaining, thin: row(data.search).view === "thin" };
}

type Gate = (records: number) => Promise<boolean>;

type Result = { issue: string } | ReturnType<typeof leadOceanContacts>;
type Plan = NonNullable<ReturnType<typeof officerPlan>>;
type Query = { q: string; country: string[]; city: string[]; state?: string[] };
type Assessment = ReturnType<typeof assessLeadOcean>;

// docs/limits: only this exact combination performs a free sizing request.
// Gate even these requests against list membership and the current generation.
// Stop if the API ignores a filter or returns an ordinary page.
async function size(
  key: string,
  query: Query,
  slot: Slot,
  reserve: Gate,
  stats: Report,
): Promise<{ total: number } | { issue: string }> {
  await slot();
  if (!(await reserve(0))) return { issue: reservationRefused };
  note(stats, "oceanCounts");
  const reply = await request(key, "people/search", { ...query, count: true, limit: 1 });
  if ("error" in reply) return { issue: reply.error };
  const total = count(reply.meta.total);
  if (
    !Array.isArray(reply.data) ||
    reply.data.length ||
    reply.meta.countOnly !== true ||
    total < 0 ||
    unsupported(reply.meta)
  )
    return { issue: oceanUnavailable };
  return { total };
}

function unsupported(meta: Row) {
  return (
    meta.unsupportedFilters != null && (!Array.isArray(meta.unsupportedFilters) || meta.unsupportedFilters.length > 0)
  );
}

function locationQuery(plan: Plan): Query {
  return {
    q: plan.short,
    country: ["US"],
    city: [...new Set(plan.places.map((p) => p.city.toLowerCase()))].sort(),
  };
}

// Use one bounded page. Never choose an apparent winner from a partial page.
// Try the full filing name for empty or overbroad results. Keep the cities
// because the subsequent identity check also requires a local connection.
async function searchPeople(
  key: string,
  plan: Plan,
  slot: Slot,
  reserve: Gate,
  stats: Report,
): Promise<Search | { issue: string }> {
  const status = await oceanAccount(key, slot);
  if (!status.ok || !status.remaining) return { issue: status.message };
  const max = Math.min(oceanLimit, status.remaining - 1);
  const base = locationQuery(plan);
  const initial = await size(key, base, slot, reserve, stats);
  if ("issue" in initial) return initial;
  let total = initial.total;
  let query = base;
  if (!total || total > max) {
    const alternatives: Query[] = [];
    if (plan.name !== plan.short) alternatives.push({ ...base, q: plan.name });
    if (total > max) {
      // State is sparse, so only apply it after the broader query overflows.
      alternatives.push({ ...base, state: [...new Set(plan.places.map((p) => p.state))].sort() });
    }
    if (alternatives.length) note(stats, "oceanRefined");
    for (const candidate of alternatives) {
      const estimate = await size(key, candidate, slot, reserve, stats);
      if ("issue" in estimate) return estimate;
      if (estimate.total > 0) {
        query = candidate;
        total = estimate.total;
        if (total <= max) break;
      }
    }
  }
  if (!total || total > max) {
    note(stats, total ? "oceanCapped" : "oceanEmpty");
    if (total) note(stats, "oceanOverLimit");
    return { rows: [], thin: false, capped: total > max };
  }
  // Sizing is advisory. Re-check both the hard stop and local budget
  // immediately before requesting any metered profile.
  const ready = await oceanAccount(key, slot, total + 1);
  if (!ready.ok) return { issue: ready.message };
  await slot();
  if (!(await reserve(total))) return { issue: reservationRefused };
  note(stats, "oceanSearches");
  note(stats, "oceanExpected", total);
  const reply = await request(key, "people/search", { ...query, limit: total });
  if ("error" in reply) return { issue: reply.error };
  if (!Array.isArray(reply.data) || reply.data.length > total || unsupported(reply.meta) || reply.meta.countOnly) {
    note(stats, "oceanInvalidPage");
    return { issue: oceanUnavailable };
  }
  note(stats, "oceanReturned", reply.data.length);
  const { capped, flags } = oceanCompleteness(reply.malformedMeta ? null : reply.meta, total, reply.data.length);
  for (const flag of flags) note(stats, flag);
  if (capped) note(stats, "oceanCapped");
  else if (!reply.data.length) note(stats, "oceanEmpty");
  return { rows: reply.data, thin: !!ready.thin || reply.meta.view === "thin", capped, flags, expected: total };
}

// Only bounded, locally defined reasons, scores and positions enter reports.
// The same profile can have different supporting evidence for different LLCs.
function recordDecisions(stats: Report, assessment: Assessment, rows: unknown[], positions?: number[]) {
  const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  assessment.decisions.forEach(({ confidence, reason, score, signals }, index) => {
    // Track missing inputs separately from the final verdict. This lets
    // operators distinguish missing provider data from actual conflicts.
    const entry = row(rows[index]);
    const profile = row(entry.profile_data);
    const location = row(profile.profile_address);
    const jobs = row(entry.contact_data).contact_current_experiences;
    const present = (v: unknown) => typeof v === "string" && !!v.trim();
    if (!present(profile.profile_full_name)) note(stats, "oceanMissingName");
    if (!present(location.city)) note(stats, "oceanMissingCity");
    if (!present(location.state)) note(stats, "oceanMissingState");
    if (
      !present(location.street ?? location.street_address ?? location.address_line_1 ?? location.address) ||
      !present(location.postal_code ?? location.zip_code ?? location.zip)
    )
      note(stats, "oceanMissingStreetZip");
    if (!Array.isArray(jobs) || !jobs.some((j) => present(row(j).company_name))) note(stats, "oceanMissingEmployer");
    const bucket = reason === "masked" ? "masked" : confidence;
    note(stats, "ocean" + capital(bucket));
    if (bucket !== "masked") note(stats, "oceanReason" + capital(reason));
    const prefix = "oceanProfile" + (positions?.[index] ?? index + 1) + "_";
    note(stats, prefix + bucket + "_" + reason);
    if (score != null) stats[prefix + "score"] = score;
    for (const key of signals ?? []) note(stats, prefix + "signal_" + key);
  });
}

function scopeKey(plan: Plan) {
  return JSON.stringify([
    plan.name,
    locationQuery(plan),
    [...new Set(plan.places.map((p) => p.state))].sort(),
  ]).toLowerCase();
}

function savedPage(saved: Saved, cacheKey: string, stats: Report): Search {
  note(stats, "oceanCached");
  for (const flag of saved.flags ?? []) note(stats, flag);
  if (saved.searchKey !== cacheKey) note(stats, "oceanScopeChanged");
  if (saved.omitted) note(stats, "oceanOmitted");
  return { ...saved, capped: saved.capped || saved.omitted || saved.searchKey !== cacheKey };
}

function assessPage(input: TraceInput, portfolio: Portfolio, page: Search, need: { phone: boolean; email: boolean }) {
  const result = assessLeadOcean(input, portfolio, page.rows, page.thin, need);
  if (page.capped) {
    for (const i of result.selectedIndexes ?? []) {
      result.decisions[i] = { ...result.decisions[i], confidence: "probable", reason: "incomplete" };
    }
    result.id = undefined;
  }
  return result;
}

// Deliberately separate from oceanGroup. No request, account, reservation,
// enrichment, scheduler or write capability is passed to a report recheck.
export async function recheckEvidence(input: TraceInput, portfolio: Portfolio, scope: EvidenceScope, box: string) {
  const plan = officerPlan(input, portfolio);
  const saved = await readEvidence(scope, box);
  if (!plan || !saved?.rows.length) return null;
  const stats: Report = {};
  const page = savedPage(saved, scopeKey(plan), stats);
  const assessment = assessPage(input, portfolio, page, { phone: true, email: true });
  recordDecisions(stats, assessment, page.rows, saved.positions);
  return stats;
}

// Share fresh results only within a name group. A private snapshot is
// scoped to one filing, never pooled with another LLC's results.
export function oceanGroup(key: string, slot: Slot) {
  const searches = new Map<string, Search>();
  const people = new Map<string, unknown>();
  return async (
    input: TraceInput,
    portfolio: Portfolio,
    stats: Report,
    reserve: Gate,
    need = { email: true, phone: true },
    store?: EvidenceStore,
  ): Promise<Result> => {
    const plan = officerPlan(input, portfolio);
    if (!plan || (!need.email && !need.phone)) return { phones: [], emails: [] };
    const cacheKey = scopeKey(plan);
    let saved: Saved | undefined;
    try {
      if (store?.previous) saved = await readEvidence(store.scope, store.previous);
    } catch {
      return { issue: storageIssue };
    }
    let search = saved ? savedPage(saved, cacheKey, stats) : searches.get(cacheKey);
    if (!search) {
      // Verify the private store can be encrypted and read before any
      // metered call. Absence or rotation of the key must fail closed.
      if (store) {
        try {
          await open(await seal("outreach evidence"));
        } catch {
          return { issue: storageIssue };
        }
      }
      const result = await searchPeople(key, plan, slot, reserve, stats);
      if ("issue" in result) return result;
      search = result;
      searches.set(cacheKey, search);
    } else if (!saved) {
      note(stats, "oceanReuse");
      if (!search.rows.length) note(stats, search.capped ? "oceanReusedCapped" : "oceanReusedEmpty");
    }

    const assessment = assessPage(input, portfolio, search, need);
    const { id, selectedIndexes = [] } = assessment;
    try {
      const keepProbables = async (page: Search, replace = false) => {
        if (!store) return;
        const probable = assessment.decisions.filter((d) => d.confidence === "probable").length;
        if (probable || replace) {
          const kept = await saveEvidence(store, cacheKey, page, assessment, saved?.positions);
          if (kept) stats.oceanSaved = kept;
          if (kept !== probable) note(stats, "oceanUnstored");
        }
      };
      if (!saved) await keepProbables(search);
      if (!id || search.capped) {
        note(stats, "oceanNoMatch");
        return { phones: [], emails: [] };
      }
      if (!people.has(id)) {
        const status = await oceanAccount(key, slot, 1);
        if (!status.ok) return { issue: status.message };
        await slot();
        if (!(await reserve(1))) return { issue: reservationRefused };
        const reply = await request(key, "people/enrich", { person_id: id, reveal_email: true });
        if ("error" in reply) return { issue: reply.error };
        if (reply.data !== null) {
          if (!Object.keys(row(reply.data)).length) return { issue: oceanUnavailable };
          note(stats, "oceanEnriched");
        }
        people.set(id, reply.data);
      }
      const full = people.get(id);
      if (full) {
        const decision = assessLeadOceanReveal(input, portfolio, id, full);
        for (const i of selectedIndexes) assessment.decisions[i] = decision;
        if (decision.confidence !== "confirmed") {
          // A newer full profile supersedes the preview. Never leave a
          // suppressed or contradicted ID eligible for another reveal.
          const rows = [...search.rows];
          for (const [i, value] of rows.entries()) {
            const key = row(row(row(value).meta).source_ids).person_id ?? row(value).person_id;
            if (key === id) {
              rows[i] = full;
              assessment.decisions[i] = decision;
            }
          }
          await keepProbables({ ...search, rows, thin: false }, true);
          note(stats, "oceanRevealRejected");
          note(stats, "oceanNoMatch");
          return { phones: [], emails: [] };
        }
      }
      if (saved) await keepProbables(search, true);
      const result = leadOceanContacts(input, portfolio, id, full);
      if (!need.phone) result.phones = [];
      if (!need.email) result.emails = [];
      if (!result.phones.length && !result.emails.length) {
        note(stats, "oceanNoContacts");
        note(stats, "oceanNoMatch");
      }
      return result;
    } finally {
      recordDecisions(stats, assessment, search.rows, saved?.positions);
    }
  };
}
