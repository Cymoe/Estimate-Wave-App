// Prospects: the businesses a company sells to by phone, such as the roofers
// Webb Leads calls to sell itself. Staff only, inside one company's account.
// A list comes in from a spreadsheet; the best are called first; every call is
// kept. "Don't call again" goes on the same list the homeowner calls obey
// (calls.ts), as do the calling hours. Rules: lib/prospects.ts.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { addAsked, listsState, onDoNotCall } from "./calls";
import { fail, nowIso, requireMember, requireStaff } from "./lib/access";
import { CALL_WINDOW_DAYS, MAX_TRIES, callingHours, centralMidnight } from "./lib/calls";
import { createOrganizationWithOwner } from "./lib/organizations";
import { ANSWERED, DEFAULT_SCRIPT, IMPORT_CHUNK, MAX_SCRIPT, MISSED, RETRY_MS, cleanProspect, freshPlace, readProspects, type ProspectStatus } from "./lib/prospects";
import { companyNameKey } from "./marketplace";
import { prospectOutcome } from "./schema";

type Ctx = QueryCtx | MutationCtx;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How many companies a tab opens with, and the most it can be asked for. */
const PAGE = 100;
const MOST = 1000;

/** Webb Leads staff who belong to this company (the owner belongs to every one). */
async function requireSeller(ctx: Ctx, organizationId: Id<"organizations">) {
  await requireStaff(ctx);
  return await requireMember(ctx, organizationId);
}

/** The prospect, for someone who may work it. Another company's reads as missing. */
async function owned(ctx: Ctx, organizationId: Id<"organizations">, id: Id<"prospects">) {
  const { user } = await requireSeller(ctx, organizationId);
  const prospect = await ctx.db.get(id);
  if (!prospect || prospect.organizationId !== organizationId) fail("NOT_FOUND", "That company isn't on this list any more");
  return { user, prospect };
}

/** Keeps the numbers on the page without reading every company. */
async function count(ctx: MutationCtx, organizationId: Id<"organizations">, trade: string, status: ProspectStatus, by: number) {
  if (!by) return;
  const row = await ctx.db
    .query("prospectCounts")
    .withIndex("by_place", (q) => q.eq("organizationId", organizationId).eq("trade", trade).eq("status", status))
    .unique();
  if (!row) await ctx.db.insert("prospectCounts", { organizationId, trade, status, count: Math.max(0, by) });
  else if (row.count + by > 0) await ctx.db.patch(row._id, { count: row.count + by });
  else await ctx.db.delete(row._id);
}

async function move(ctx: MutationCtx, p: Doc<"prospects">, status: ProspectStatus, patch: Partial<Doc<"prospects">>) {
  await ctx.db.patch(p._id, { ...patch, status, updatedAt: nowIso() });
  if (status !== p.status) {
    await count(ctx, p.organizationId, p.trade, p.status, -1);
    await count(ctx, p.organizationId, p.trade, status, 1);
  }
}

// ---- Bringing a list in ----

/** One part of a file. Companies already here (by phone) and numbers that asked not to be called are left out. */
export const importRows = mutation({
  args: { organizationId: v.id("organizations"), importId: v.string(), rows: v.array(v.any()) },
  handler: async (ctx, { organizationId, importId, rows }) => {
    const { user } = await requireSeller(ctx, organizationId);
    return await addRows(ctx, user._id, organizationId, importId, rows);
  },
});

async function addRows(ctx: MutationCtx, createdBy: Id<"users">, organizationId: Id<"organizations">, importId: string, rows: unknown[]) {
  if (rows.length > IMPORT_CHUNK) fail("INVALID", `Send at most ${IMPORT_CHUNK} companies at a time`);
  if (!/^[\w-]{8,64}$/.test(importId)) fail("INVALID", "That import can't be read. Choose the file again.");
  const now = nowIso();
  const result = { added: 0, already: 0, blocked: 0, unreadable: 0 };
  const added = new Map<string, number>();
  const lists = await listsState(ctx);
  for (const raw of rows) {
    const row = raw && typeof raw === "object" ? cleanProspect(raw as Record<string, unknown>) : undefined;
    if (!row) {
      result.unreadable++;
      continue;
    }
    const here = await ctx.db
      .query("prospects")
      .withIndex("by_phone", (q) => q.eq("organizationId", organizationId).eq("phone", row.phone))
      .first();
    if (here) {
      result.already++;
      continue;
    }
    if (await onDoNotCall(ctx, row.phone, lists)) {
      result.blocked++;
      continue;
    }
    await ctx.db.insert("prospects", { ...row, organizationId, importId, status: "to_call", place: freshPlace(row), createdBy, createdAt: now, updatedAt: now });
    added.set(row.trade, (added.get(row.trade) ?? 0) + 1);
    result.added++;
  }
  for (const [trade, by] of added) await count(ctx, organizationId, trade, "to_call", by);
  return result;
}

/** The one active company with this name. Two is a mix-up somebody has to sort out. */
async function namedCompany(ctx: Ctx, company: string) {
  const key = companyNameKey(company);
  const found = (await ctx.db.query("organizations").order("desc").take(500)).filter((org) => org.isActive && companyNameKey(org.name) === key);
  if (found.length > 1) fail("INVALID", "More than one company has that name");
  return found[0];
}

const loadArgs = { company: v.string(), importId: v.string(), csv: v.string() };

/**
 * A list the platform owner had an agent load (scripts/research-list.mjs
 * --prospects, sealed all the way here). Makes the company's account when
 * there isn't one, with the owner as its owner. Running it again adds nobody twice.
 */
export const loadList = internalMutation({
  args: loadArgs,
  handler: async (ctx, { company, importId, csv }) => {
    const { rows } = readProspects(csv);
    if (rows.length === 0) fail("INVALID", "No companies with a phone number were found");
    const owner = (await ctx.db.query("users").take(5000)).find((u) => u.role === "super_admin");
    if (!owner) fail("INVALID", "The platform owner's account wasn't found");
    if (!company.trim()) fail("INVALID", "Company name is required");
    const organizationId = (await namedCompany(ctx, company))?._id ?? (await createOrganizationWithOwner(ctx, owner._id, { name: company.trim() }));
    const { added } = await addRows(ctx, owner._id, organizationId, importId, rows);
    return { state: added > 0 ? "created" : "existing" };
  },
});

/** How many of the list's companies are on that account now, read back from what was saved. */
export const verifyList = internalQuery({
  args: loadArgs,
  handler: async (ctx, { company, csv }) => {
    const org = await namedCompany(ctx, company);
    if (!org) fail("NOT_FOUND", "That company wasn't found");
    const { rows } = readProspects(csv);
    let here = 0;
    for (const row of rows) {
      const saved = await ctx.db
        .query("prospects")
        .withIndex("by_phone", (q) => q.eq("organizationId", org._id).eq("phone", row.phone))
        .first();
      if (saved) here++;
    }
    return { rows: rows.length, here };
  },
});

/** Takes back an import, a page at a time. A company somebody has called stays, with its calls. */
export const undoImport = mutation({
  args: { organizationId: v.id("organizations"), importId: v.string() },
  handler: async (ctx, { organizationId, importId }) => {
    await requireSeller(ctx, organizationId);
    const rows = await ctx.db
      .query("prospects")
      .withIndex("by_import", (q) => q.eq("organizationId", organizationId).eq("importId", importId).eq("lastCalledAt", undefined))
      .take(IMPORT_CHUNK);
    const gone = new Map<string, { trade: string; status: ProspectStatus; by: number }>();
    for (const p of rows) {
      await ctx.db.delete(p._id);
      const key = `${p.trade}|${p.status}`;
      gone.set(key, { trade: p.trade, status: p.status, by: (gone.get(key)?.by ?? 0) + 1 });
    }
    for (const g of gone.values()) await count(ctx, organizationId, g.trade, g.status, -g.by);
    return { removed: rows.length, more: rows.length === IMPORT_CHUNK };
  },
});

// ---- The page ----

/** The numbers across the top, the trades on file, the script, and whether calls are allowed now. */
export const overview = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { organization } = await requireSeller(ctx, organizationId);
    const now = Date.now();
    const counts = await ctx.db
      .query("prospectCounts")
      .withIndex("by_place", (q) => q.eq("organizationId", organizationId))
      .collect();
    const today = await ctx.db
      .query("prospectCalls")
      .withIndex("by_organization_and_at", (q) => q.eq("organizationId", organizationId).gte("at", new Date(centralMidnight(now)).toISOString()))
      .collect();
    return {
      company: organization.name,
      counts: counts.map(({ trade, status, count }) => ({ trade, status, count })),
      today: {
        calls: today.length,
        answered: today.filter((c) => ANSWERED.has(c.outcome)).length,
        interested: today.filter((c) => c.outcome === "interested").length,
      },
      hours: callingHours(now),
      script: organization.prospectScript ?? DEFAULT_SCRIPT,
    };
  },
});

/**
 * One tab of the page, up to 100 unless asked for more: `call` is who to ring now, best first, with
 * companies that didn't pick up back the next day; `callback` soonest first;
 * `interested` and `done` newest first. `search` looks through all of them.
 */
export const list = query({
  args: {
    organizationId: v.id("organizations"),
    tab: v.union(v.literal("call"), v.literal("callback"), v.literal("interested"), v.literal("done")),
    trade: v.optional(v.string()),
    search: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { organizationId, tab, trade, search, limit }) => {
    await requireSeller(ctx, organizationId);
    const size = Math.min(MOST, Math.max(1, Math.floor(limit || PAGE)));
    const words = search?.trim().slice(0, 100);
    if (words) {
      return await ctx.db
        .query("prospects")
        .withSearchIndex("search_company", (q) => q.search("company", words).eq("organizationId", organizationId))
        .take(size);
    }
    const read = (status: ProspectStatus, order: "asc" | "desc", until = Number.MAX_SAFE_INTEGER) =>
      (trade
        ? ctx.db
            .query("prospects")
            .withIndex("by_trade_and_place", (q) => q.eq("organizationId", organizationId).eq("trade", trade).eq("status", status).lte("place", until))
        : ctx.db
            .query("prospects")
            .withIndex("by_status_and_place", (q) => q.eq("organizationId", organizationId).eq("status", status).lte("place", until))
      )
        .order(order)
        .take(size);
    if (tab === "call") return await read("to_call", "asc", Date.now());
    if (tab === "callback") return await read("callback", "asc");
    if (tab === "interested") return await read("interested", "desc");
    const done = await Promise.all((["not_interested", "wrong_number", "do_not_call"] as const).map((s) => read(s, "desc")));
    return done.flat().sort((a, b) => b.place - a.place).slice(0, size);
  },
});

const callsOf = (ctx: Ctx, id: Id<"prospects">) =>
  ctx.db
    .query("prospectCalls")
    .withIndex("by_prospect", (q) => q.eq("prospectId", id))
    .order("desc")
    .take(50);

/** Calls in the last 30 days since someone there last picked up. */
function missesIn(calls: Doc<"prospectCalls">[], now: number) {
  const from = new Date(now - CALL_WINDOW_DAYS * DAY_MS).toISOString();
  const answered = calls.findIndex((c) => ANSWERED.has(c.outcome));
  return (answered < 0 ? calls : calls.slice(0, answered)).filter((c) => c.at >= from && MISSED.has(c.outcome)).length;
}

/** One company with its calls, and the reason it can't be dialed now, if there is one. */
export const open = query({
  args: { organizationId: v.id("organizations"), id: v.id("prospects") },
  handler: async (ctx, { organizationId, id }) => {
    const { prospect } = await owned(ctx, organizationId, id);
    const calls = await callsOf(ctx, id);
    const now = Date.now();
    const hours = callingHours(now);
    let blocked: string | undefined;
    if (prospect.status === "do_not_call") blocked = "They asked not to be called again.";
    else if (prospect.status === "wrong_number") blocked = "This number was wrong.";
    else blocked = await onDoNotCall(ctx, prospect.phone, await listsState(ctx));
    if (!blocked && prospect.status === "to_call" && missesIn(calls, now) >= MAX_TRIES)
      blocked = `Called ${MAX_TRIES} times in the last ${CALL_WINDOW_DAYS} days without an answer. Leave it for now.`;
    if (!blocked && !hours.open) blocked = hours.reason;
    return {
      prospect,
      calls: await Promise.all(
        calls.map(async (c) => {
          const by = await ctx.db.get(c.callerId);
          return { id: c._id, outcome: c.outcome, note: c.note, at: c.at, by: by?.name || by?.email || "Former caller" };
        }),
      ),
      blocked,
    };
  },
});

// ---- After a call ----

/** How a call went: kept on the company, which moves to where it belongs next. */
export const log = mutation({
  args: {
    organizationId: v.id("organizations"),
    id: v.id("prospects"),
    outcome: prospectOutcome,
    note: v.optional(v.string()),
    callbackAt: v.optional(v.string()),
  },
  handler: async (ctx, { organizationId, id, outcome, note, callbackAt }) => {
    const { user, prospect } = await owned(ctx, organizationId, id);
    if (prospect.status === "do_not_call") fail("INVALID", "They asked not to be called again");
    const now = Date.now();
    const due = callbackAt ? Date.parse(callbackAt) : NaN;
    if (outcome === "callback" && !(due > now)) fail("INVALID", "Pick a time later than now to call back");
    const at = new Date(now).toISOString();
    const said = note?.trim().slice(0, 1000) || undefined;
    await ctx.db.insert("prospectCalls", { organizationId, prospectId: id, callerId: user._id, outcome, note: said, at });
    const called = { lastCalledAt: at, lastOutcome: outcome, lastNote: said ?? prospect.lastNote };
    if (MISSED.has(outcome)) {
      const wait = missesIn(await callsOf(ctx, id), now) >= MAX_TRIES ? CALL_WINDOW_DAYS * DAY_MS : RETRY_MS;
      // Someone who said yes, or asked for a call, stays there when they miss the next one.
      if (prospect.status === "interested" || prospect.status === "callback") await move(ctx, prospect, prospect.status, called);
      else await move(ctx, prospect, "to_call", { ...called, place: now + wait });
      return null;
    }
    await move(ctx, prospect, outcome as ProspectStatus, { ...called, place: outcome === "callback" ? due : now });
    if (outcome === "do_not_call") await addAsked(ctx, prospect.phone, user._id, "Asked on a sales call");
    return null;
  },
});

/** Who to ask for, their email and notes: what the caller learns. */
export const update = mutation({
  args: { organizationId: v.id("organizations"), id: v.id("prospects"), contactName: v.string(), email: v.string() },
  handler: async (ctx, { organizationId, id, contactName, email }) => {
    await owned(ctx, organizationId, id);
    const address = email.trim().toLowerCase().slice(0, 254);
    if (address && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) fail("INVALID", "That email doesn't look right");
    await ctx.db.patch(id, { contactName: contactName.trim().slice(0, 120) || undefined, email: address || undefined, updatedAt: nowIso() });
    return null;
  },
});

/** Back onto the list to call, after a wrong tap. Never someone who asked not to be called. */
export const reopen = mutation({
  args: { organizationId: v.id("organizations"), id: v.id("prospects") },
  handler: async (ctx, { organizationId, id }) => {
    const { prospect } = await owned(ctx, organizationId, id);
    if (prospect.status === "do_not_call") fail("INVALID", "They asked not to be called again");
    await move(ctx, prospect, "to_call", { place: Date.now() });
    return null;
  },
});

/** The words callers read, for the whole company. Empty puts the starting script back. */
export const saveScript = mutation({
  args: { organizationId: v.id("organizations"), script: v.string() },
  handler: async (ctx, { organizationId, script }) => {
    await requireSeller(ctx, organizationId);
    const text = script.trim();
    if (text.length > MAX_SCRIPT) fail("INVALID", "That script is too long");
    await ctx.db.patch(organizationId, { prospectScript: text || undefined, updatedAt: nowIso() });
    return null;
  },
});
