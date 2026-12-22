// Direct LeadOcean REST API. Never use an aggregator route or a general
// billing key. Neither account payloads nor raw profiles leave the action.
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { note, type Portfolio, type Report } from "./investorDiscovery";
import { matchLeadOcean, leadOceanContacts } from "./leadOceanMatch";
import { officerPlan } from "./officerSearch";
import type { TraceInput } from "./skipTrace";

const root = "https://api.leadocean.io/v1/";
export const oceanLimit = 5;
export const oceanCeiling = 1000;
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
type Reply = { data: unknown; meta: Row } | { error: string };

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
        return { data: "data" in json ? json.data : json, meta: row(json.meta) };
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
type Search = { rows: unknown[]; thin: boolean };
type Result = { issue: string } | ReturnType<typeof leadOceanContacts>;

// One short-lived cache per name group. Reassess every company independently,
// including when two related LLCs share a profile or a search.
export function oceanGroup(key: string, slot: Slot) {
  const searches = new Map<string, Search>();
  const people = new Map<string, unknown>();
  return async (
    input: TraceInput,
    portfolio: Portfolio,
    stats: Report,
    reserve: Gate,
    need = { email: true, phone: true },
  ): Promise<Result> => {
    const plan = officerPlan(input, portfolio);
    if (!plan) return { phones: [], emails: [] };
    const query = {
      q: plan.short,
      country: ["US"],
      city: [...new Set(plan.places.map((p) => p.city.toLowerCase()))].sort(),
    };
    const cacheKey = JSON.stringify(query).toLowerCase();
    let search = searches.get(cacheKey);
    if (!search) {
      const status = await oceanAccount(key, slot);
      if (!status.ok || !status.remaining) return { issue: status.message };
      const limit = Math.min(oceanLimit, status.remaining - 1);
      await slot();
      if (!(await reserve(limit))) return { issue: reservationRefused };
      note(stats, "oceanSearches");
      const reply = await request(key, "people/search", { ...query, limit });
      if ("error" in reply) return { issue: reply.error };
      if (
        !Array.isArray(reply.data) ||
        reply.data.length > limit ||
        (Array.isArray(reply.meta.unsupportedFilters) && reply.meta.unsupportedFilters.length)
      )
        return { issue: oceanUnavailable };
      search = { rows: reply.data, thin: !!status.thin || reply.meta.view === "thin" };
      searches.set(cacheKey, search);
    } else note(stats, "oceanReuse");
    const id = matchLeadOcean(input, portfolio, search.rows, search.thin, need);
    if (!id) {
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
    const result = leadOceanContacts(input, portfolio, id, people.get(id));
    if (!result.phones.length && !result.emails.length) note(stats, "oceanNoMatch");
    return result;
  };
}
