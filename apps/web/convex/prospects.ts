// Prospects: the businesses a company sells to by phone, such as the roofers
// Webb Leads calls to sell itself. Staff only, inside one company's account.
// A list comes in from a spreadsheet; the best are called first; every call is
// kept. "Don't call again" goes on the same list the homeowner calls obey
// (calls.ts), as do the calling hours. Rules: lib/prospects.ts.
import { v, type Infer } from "convex/values";
import { fileThread } from "./lib/ownerThread";
import { seesList } from "./lib/ownersSeen";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { addAsked, listsState, onDoNotCall } from "./calls";
import { fail, nowIso, requireMember, requireStaff } from "./lib/access";
import { CALL_WINDOW_DAYS, MAX_TRIES, callingHours, centralMidnight } from "./lib/calls";
import { centralDay } from "./lib/emailOutreach";
import { normalizePhone } from "./lib/intake";
import { createOrganizationWithOwner } from "./lib/organizations";
import { callOk } from "./lib/ownerText";
import { optOutAddress } from "./emailOutreach";
import { dropOwner, filing, hasOutreachBrief, roomFor } from "./outreach";
import { dailyAccount, salesNavigation } from "./lib/webbLeads";
import { officeKey, remainingHvac, todayPlan } from "./lib/hvacPool";
import { prepareSmartRow } from "./lib/smartImport";
import { toolsUnlocked } from "./lib/tools";
import { prospectGuide } from "./lib/prospectGuide";
import { ANSWERED, DEFAULT_SCRIPT, IMPORT_CHUNK, MAX_SCRIPT, MISSED, RETRY_MS, cleanProspect, freshPlace, listTitle, mailingOf, readProspects, searchable, siteOf, whyCall, type ProspectRow, type ProspectStatus } from "./lib/prospects";
import { companyNameKey } from "./marketplace";
import { prospectOutcome, prospectStatus } from "./schema";
import { reviewBusinesses, saveBusinesses, smartChecks, smartRows, undoBusinesses } from "./lib/smartBusiness";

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
  const { user, organization } = await requireSeller(ctx, organizationId);
  const prospect = await ctx.db.get(id);
  if (!prospect || prospect.organizationId !== organizationId) fail("NOT_FOUND", "That company isn't on this list any more");
  return { user, organization, prospect };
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

// ---- The same business in Outreach ----
// Every prospect is also a contact on an ordinary Outreach list, one list a
// trade, so its email and owner are found and it's emailed the way every other
// list is. Prospects is the calling side: what a call says is told to the
// contact, and what a lookup finds shows on the call.

async function outreachList(ctx: MutationCtx, organizationId: Id<"organizations">, trade: string, createdBy: Id<"users">) {
  const lists = await ctx.db.query("outreachLists").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect();
  const here = lists.find((l) => l.prospectTrade === trade && !l.removing);
  if (here) return here._id;
  return createTradeList(ctx, organizationId, trade, createdBy);
}

async function createTradeList(ctx: MutationCtx, organizationId: Id<"organizations">, trade: string, createdBy: Id<"users">) {
  return await ctx.db.insert("outreachLists", {
    organizationId,
    prospectTrade: trade,
    title: listTitle(trade),
    definition: { county: "Texas", who: "custom" },
    rowCount: 0,
    total: 0,
    done: 0,
    truncated: false,
    createdBy,
    createdAt: nowIso(),
  });
}

/** Puts a prospect on its trade's list, with the phone and email the file came with as already found. */
async function file(ctx: MutationCtx, listId: Id<"outreachLists">, organizationId: Id<"organizations">, row: ProspectRow): Promise<Id<"outreachContacts">> {
  const now = nowIso();
  const key = `business:${row.phone}`;
  const name = searchable(row.company);
  const found = { status: "found" as const, at: now, source: "csv", tries: [{ source: "csv", outcome: "hit" as const }] };
  const existing = await ctx.db.query("outreachContacts").withIndex("by_organization_and_key", (q) => q.eq("organizationId", organizationId).eq("key", key)).unique();
  if (existing) {
    if (existing.listIds.includes(listId)) return existing._id;
    const listIds = [...existing.listIds, listId];
    await ctx.db.patch(existing._id, { listIds, ...filing({ ...existing, listIds }), afterLookup: undefined, updatedAt: now });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId: existing._id });
  } else {
    const contact = { name, company: name, mailing: mailingOf(row), listIds: [listId] };
    const contactId = await ctx.db.insert("outreachContacts", {
      organizationId,
      key,
      ...contact,
      ...filing(contact),
      website: siteOf(row.website),
      properties: 0,
      totalValueCents: 0,
      why: whyCall(row),
      kinds: ["custom"],
      status: "new",
      phones: [{ number: row.phone, type: "unknown", line: "work", source: "csv" }],
      ...(row.email ? { emails: [{ email: row.email, source: "csv" }] } : {}),
      enrichment: { person: { status: "locked" }, phone: { ...found, chargedCents: 0 }, email: row.email ? found : { status: "locked" }, research: { status: "locked" } },
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    const list = (await ctx.db.get(listId))!;
    await ctx.db.patch(listId, { rowCount: list.rowCount + 1, total: list.rowCount + 1 });
    return contactId;
  }
  const list = (await ctx.db.get(listId))!;
  await ctx.db.patch(listId, { rowCount: list.rowCount + 1, total: list.rowCount + 1 });
  return existing._id;
}

/** A better email for a business: first in line on its contact, unless an email to it is already written. */
async function setEmail(ctx: MutationCtx, contactId: Id<"outreachContacts"> | undefined, email: string) {
  const c = contactId && (await ctx.db.get(contactId));
  if (!c || c.email || c.enrichment?.email?.status === "running" || c.emails?.[0]?.email === email) return;
  const known = c.emails?.find((e) => e.email === email);
  await ctx.db.patch(c._id, {
    emails: [known ?? { email, source: "csv" }, ...(c.emails ?? []).filter((e) => e.email !== email)],
    enrichment: {
      person: { status: "locked" }, phone: { status: "locked" }, research: { status: "locked" },
      ...c.enrichment,
      email: { status: "found", at: nowIso(), source: "csv", tries: [{ source: "csv", outcome: "hit" }] },
    },
    updatedAt: nowIso(),
  });
}

export async function linkedBusiness(ctx: Ctx, p: Doc<"prospects">) {
  const c = p.contactId ? await ctx.db.get(p.contactId) : null;
  return c?.organizationId === p.organizationId && c.key === `business:${p.phone}` ? c : null;
}

/** The prospect as the page shows it, with what Outreach has since found: an email, and who runs the place. */
export async function shown(ctx: Ctx, p: Doc<"prospects">, contact?: Doc<"outreachContacts"> | null) {
  const c = contact !== undefined ? contact : !p.email || !p.contactName ? await linkedBusiness(ctx, p) : null;
  const email = p.email ?? c?.emails?.find((e) => e.verified !== false && e.nameMatch !== false && !e.marked)?.email;
  return { ...p, email, contactName: p.contactName ?? c?.person?.name };
}

/** Apply the same per-number restrictions in the daily brief and on the call card.
 * A different number on this business doesn't disqualify its published office line. */
export async function callRestriction(ctx: QueryCtx, phone: string, p: Doc<"prospects"> | null,
  lists: Awaited<ReturnType<typeof listsState>>, linked?: Doc<"outreachContacts"> | null) {
  if (p?.status === "do_not_call") return "They asked not to be called again.";
  if (p?.status === "wrong_number") return "This number was wrong.";
  const listed = await onDoNotCall(ctx, phone, lists);
  if (listed || !p) return listed;
  const contact = linked !== undefined ? linked : await linkedBusiness(ctx, p);
  if (contact?.phones?.some(line => normalizePhone(line.number) === phone && !callOk(line))) {
    return "Outreach flagged this number. Do not call it.";
  }
}

// ---- Bringing a list in ----

const smartArgs = { organizationId: v.id("organizations"), rows: smartRows };
export const previewSmart = query({
  args: smartArgs,
  handler: async (ctx, { organizationId, rows }) => {
    await requireSeller(ctx, organizationId);
    const { plans } = await reviewBusinesses(ctx, organizationId, rows);
    return plans.map(plan => plan.check);
  },
});

export function smartTools(ctx: MutationCtx, org: Id<"organizations">, by: Id<"users">) {
  return {
    by, createList: (trade: string) => createTradeList(ctx, org, trade, by),
    count: (trade: string, delta: number) => count(ctx, org, trade, "to_call", delta),
  };
}

export const saveSmart = mutation({
  args: { ...smartArgs, importId: v.string(), checks: smartChecks },
  handler: async (ctx, { organizationId, rows, checks, importId }) => {
    const { user } = await requireSeller(ctx, organizationId);
    return await saveBusinesses(ctx, organizationId, smartTools(ctx, organizationId, user._id), importId, rows, checks);
  },
});

/** One part of a file. Companies already here (by phone) and numbers that asked not to be called are left out. */
export const importRows = mutation({
  args: { organizationId: v.id("organizations"), importId: v.string(), rows: v.array(v.any()) },
  handler: async (ctx, { organizationId, importId, rows }) => {
    const { user } = await requireSeller(ctx, organizationId);
    return await addRows(ctx, user._id, organizationId, importId, rows);
  },
});

async function addRows(ctx: MutationCtx, createdBy: Id<"users">, organizationId: Id<"organizations">, importId: string, rows: unknown[], replaceEmail = false) {
  if (rows.length > IMPORT_CHUNK) fail("INVALID", `Send at most ${IMPORT_CHUNK} companies at a time`);
  if (!/^[\w-]{8,64}$/.test(importId)) fail("INVALID", "That import can't be read. Choose the file again.");
  const now = nowIso();
  const result = { added: 0, already: 0, blocked: 0, unreadable: 0 };
  const added = new Map<string, number>();
  const lists = await listsState(ctx);
  await roomFor(ctx, organizationId, rows.length);
  const outreach = new Map<string, Id<"outreachLists">>();
  const listFor = async (trade: string) => {
    if (!outreach.has(trade)) outreach.set(trade, await outreachList(ctx, organizationId, trade, createdBy));
    return outreach.get(trade)!;
  };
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
      // Here from before, or taken off its list since: filed again, and given an email it was missing.
      const email = row.email && (replaceEmail || !here.email) ? row.email : here.email;
      const filed = here.contactId && (await ctx.db.get(here.contactId));
      const contactId = filed && filed.listIds.length ? filed._id : here.status === "do_not_call" ? undefined : await file(ctx, await listFor(here.trade), organizationId, { ...row, trade: here.trade, email });
      if (email && email !== here.email) await setEmail(ctx, contactId, email);
      if (email !== here.email || contactId !== here.contactId) await ctx.db.patch(here._id, { email, contactId, updatedAt: now });
      result.already++;
      continue;
    }
    if (await onDoNotCall(ctx, row.phone, lists)) {
      result.blocked++;
      continue;
    }
    const contactId = await file(ctx, await listFor(row.trade), organizationId, row);
    await ctx.db.insert("prospects", { ...row, contactId, organizationId, importId, status: "to_call", place: freshPlace(row), createdBy, createdAt: now, updatedAt: now });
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

const gapEdit = v.object({
  business: v.string(), phone: v.string(),
  person: v.optional(v.object({ name: v.string(), title: v.string(), source: v.string() })),
  email: v.optional(v.object({
    address: v.string(), kind: v.union(v.literal("direct"), v.literal("company")), source: v.string(),
  })),
});
const loadArgs = {
  company: v.string(), importId: v.string(), csv: v.string(),
  contacts: v.optional(v.array(gapEdit)),
};

/**
 * A list the platform owner had an agent load (scripts/research-list.mjs
 * --prospects, sealed all the way here). Makes the company's account when
 * there isn't one, with the owner as its owner. Running it again adds nobody twice.
 */
export const loadList = internalMutation({
  args: loadArgs,
  handler: async (ctx, { company, importId, csv, contacts }) => {
    if (contacts) {
      const batch = await dailyBatch(ctx, company, importId, csv, contacts);
      if (batch.existing) return { state: "existing" };
      await fileNewOffices(ctx, batch, importId);
      return { state: "created" };
    }
    const { rows } = readProspects(csv);
    if (rows.length === 0) fail("INVALID", "No companies with a phone number were found");
    const owner = (await ctx.db.query("users").take(5000)).find((u) => u.role === "super_admin");
    if (!owner) fail("INVALID", "The platform owner's account wasn't found");
    if (!company.trim()) fail("INVALID", "Company name is required");
    const organizationId = (await namedCompany(ctx, company))?._id ?? (await createOrganizationWithOwner(ctx, owner._id, { name: company.trim() }));
    // The list opens in Outreach, which comes with the tools: on for the owner's own company.
    if (!toolsUnlocked(await ctx.db.get(organizationId))) await ctx.db.patch(organizationId, { toolsUnlockedAt: nowIso(), toolsUnlockedBy: "owner" });
    const { added } = await addRows(ctx, owner._id, organizationId, importId, rows, true);
    return { state: added > 0 ? "created" : "existing" };
  },
});

/** How many of the list's companies are on that account now, read back from what was saved. */
export const verifyList = internalQuery({
  args: loadArgs,
  handler: async (ctx, { company, importId, csv, contacts }) => {
    if (contacts) {
      const batch = await dailyBatch(ctx, company, importId, csv, contacts);
      return { rows: contacts.length, here: batch.existing ? contacts.length : 0 };
    }
    const org = await namedCompany(ctx, company);
    if (!org) fail("NOT_FOUND", "That company wasn't found");
    const { rows } = readProspects(csv);
    let here = 0;
    for (const row of rows) {
      const saved = await ctx.db
        .query("prospects")
        .withIndex("by_phone", (q) => q.eq("organizationId", org._id).eq("phone", row.phone))
        .first();
      if (saved && (saved.status === "do_not_call" || (saved.contactId && (await ctx.db.get(saved.contactId))))) here++;
    }
    return { rows: rows.length, here };
  },
});

// ---- The owner's private call brief ----

// Public research belongs in the imported “Ask for” suggestion. A contact saved by
// the caller, or found by Outreach, always takes precedence and must be left alone.
const suggestionArgs = {
  company: v.string(),
  edits: v.array(v.object({
    business: v.string(), phone: v.string(), expectedRole: v.string(), name: v.string(), title: v.string(),
  })),
};

const roleKey = (s: string) => s.toLowerCase().replace(/^the /, "");
const plain = (s: string, limit: number) => !!s && s === s.trim() && s.length <= limit && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);

/** Only replace an exact, role-only prompt. Never treat an existing name as a role. */
function roleOnly(ask: string, p: Doc<"prospects">) {
  let role = roleKey(ask);
  for (const area of [p.city, p.market]) {
    if (area && role.startsWith(area.toLowerCase() + " ")) role = role.slice(area.length + 1);
  }
  const words = role.split(" ");
  return words.some(word => /^(owner|president|manager|director|lead|leader)$/.test(word)) &&
    words.every(word => /^(owner|president|manager|director|lead|leader|or|and|of|the|commercial|service|sales|maintenance|agreements|operations|branch|regional|general|hvac)$/.test(word));
}

async function suggestionPlan(ctx: QueryCtx, { company, edits }: {
  company: string;
  edits: { business: string; phone: string; expectedRole: string; name: string; title: string }[];
}) {
  if (!edits.length || edits.length > 7 || new Set(edits.map(e => e.phone)).size !== edits.length ||
      edits.some(e => !/^\d{10}$/.test(e.phone) || !plain(e.business, 160) || !plain(e.expectedRole, 100) ||
        !plain(e.name, 70) || !plain(e.title, 60) || e.name.length + e.title.length + 2 > 120 ||
        !/^[\p{L}\p{M} .’'-]+$/u.test(e.name) || !/\p{L} +\p{L}|\. +\p{L}/u.test(e.name) ||
        !/^[\p{L}\p{M} ,&/-]+$/u.test(e.title))) fail("INVALID", "Check the suggested contacts");
  const { organizationId, owner, listsEnabled } = await dailyAccount(ctx, company);
  if (!listsEnabled) fail("FORBIDDEN", "Outreach lists must be enabled");
  const lists = await listsState(ctx);
  return Promise.all(edits.map(async ({ business, phone, expectedRole, name, title }) => {
    const conflict = { phone, status: "conflict" as const };
    const p = await ctx.db.query("prospects")
      .withIndex("by_phone", q => q.eq("organizationId", organizationId).eq("phone", phone)).unique();
    if (!p || p.company !== business || p.trade !== "commercial hvac" || !p.notes || !p.contactId ||
        p.contactName || p.status === "not_interested" || await callRestriction(ctx, phone, p, lists) ||
        (await linkedBusiness(ctx, p))?.person || !await hasOutreachBrief(ctx, owner, p)) return conflict;
    const guide = prospectGuide(p.notes);
    if (!guide || !plain(guide.ask, 120)) return conflict;
    const ask = guide.ask;
    const next = name + ", " + title;
    if (ask === next) return { phone, status: "verified" as const, ask };
    if (!roleOnly(ask, p) || roleKey(ask) !== roleKey(expectedRole)) return { ...conflict, ask };
    const prefix = (guide.priority ? guide.priority + " " : "") + "Ask for ";
    const notes = prefix + next + p.notes.slice(prefix.length + ask.length);
    if (notes.length > 500 || prospectGuide(notes)?.ask !== next) return { ...conflict, ask };
    return { phone, status: "ready" as const, ask, patch: { id: p._id, contactId: p.contactId, notes } };
  }));
}

export const checkSuggestions = internalQuery({
  args: suggestionArgs,
  returns: v.object({ rows: v.array(v.object({
    phone: v.string(), status: v.union(v.literal("ready"), v.literal("verified"), v.literal("conflict")), ask: v.optional(v.string()),
  })) }),
  handler: async (ctx, args) => {
    const plan = await suggestionPlan(ctx, args);
    return { rows: plan.map(row => ({ phone: row.phone, status: row.status, ...("ask" in row ? { ask: row.ask } : {}) })) };
  },
});

export const applySuggestions = internalMutation({
  args: suggestionArgs,
  returns: v.object({ checked: v.number() }),
  handler: async (ctx, args) => {
    // Recheck within the transaction. A stale prompt stops the whole batch.
    const plan = await suggestionPlan(ctx, args);
    if (plan.some(row => row.status === "conflict")) fail("INVALID", "Review the suggested contacts before saving");
    const updatedAt = nowIso();
    for (const row of plan) {
      if (row.status !== "ready") continue;
      await ctx.db.patch(row.patch.id, { notes: row.patch.notes, updatedAt });
      // The incremental list refresh follows the linked business timestamp.
      await ctx.db.patch(row.patch.contactId, { updatedAt });
    }
    return { checked: plan.length };
  },
});

// Only the owner workflow can read this bounded business roster or add public
// research. No saved personal details, call notes or mailbox values leave it.
const gapList = { company: v.string(), trade: v.union(v.literal("commercial hvac"), v.literal("roofing")) };
const gapArgs = { ...gapList, edits: v.array(gapEdit) };

async function gapAccess(ctx: QueryCtx, company: string) {
  const account = await dailyAccount(ctx, company);
  if (!account.listsEnabled) fail("FORBIDDEN", "Outreach must be enabled");
  return { ...account, lists: await listsState(ctx) };
}

async function gapContact(ctx: QueryCtx, access: Awaited<ReturnType<typeof gapAccess>>, p: Doc<"prospects">) {
  if (p.organizationId !== access.organizationId || p.status === "not_interested" ||
      await callRestriction(ctx, p.phone, p, access.lists)) return null;
  const c = await linkedBusiness(ctx, p);
  if (!c || c.company !== searchable(p.company) || c.status === "not_interested" || c.email?.state === "opted_out" ||
      !c.phones?.some(line => normalizePhone(line.number) === p.phone && callOk(line))) return null;
  for (const listId of c.listIds) {
    const list = await ctx.db.get(listId);
    if (!list || list.organizationId !== p.organizationId || list.prospectTrade !== p.trade ||
        list.definition.who !== "custom" || list.archivedAt || list.removing || !seesList(access.owner, list)) continue;
    const member = await ctx.db.query("outreachMembers")
      .withIndex("by_list_contact", q => q.eq("listId", listId).eq("contactId", c._id)).first();
    if (member?.organizationId === p.organizationId) return c;
  }
  return null;
}

function gaps(p: Doc<"prospects">, c: Doc<"outreachContacts">) {
  const ask = prospectGuide(p.notes)?.ask;
  return {
    missingName: !p.contactName && !c.person && (p.trade === "commercial hvac" || !ask || roleOnly(ask, p)),
    missingEmail: !p.email && !c.emails?.length && !c.email,
  };
}

const GAP_PAGE = 20;
export const contactRoster = internalQuery({
  args: { ...gapList, offset: v.number() },
  returns: v.object({
    rows: v.array(v.object({
      business: v.string(), phone: v.string(), city: v.optional(v.string()), website: v.optional(v.string()),
      missingName: v.boolean(), missingEmail: v.boolean(),
    })),
    next: v.union(v.number(), v.null()), skipped: v.number(),
  }),
  handler: async (ctx, { company, trade, offset }) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 500) fail("INVALID", "Check the page");
    const access = await gapAccess(ctx, company);
    const page = (await ctx.db.query("prospects").withIndex("by_trade_and_place",
      q => q.eq("organizationId", access.organizationId).eq("trade", trade))
      .take(offset + GAP_PAGE + 1)).slice(offset);
    const rows = [];
    let skipped = 0;
    for (const p of page.slice(0, GAP_PAGE)) {
      const c = await gapContact(ctx, access, p);
      if (!c) { skipped++; continue; }
      rows.push({
        business: p.company, phone: p.phone, ...gaps(p, c),
        ...(p.city ? { city: p.city } : {}), ...(p.website ? { website: p.website } : {}),
      });
    }
    const next = page.length > GAP_PAGE ? offset + GAP_PAGE : null;
    if (next && next > 500) fail("INVALID", "List exceeds the roster limit");
    return { rows, next, skipped };
  },
});

function evidence(source: string) {
  if (!plain(source, 400) || !/^https:\/\/[^/]/i.test(source) || /[\s\\]/u.test(source)) return false;
  try {
    const url = new URL(source);
    return !url.username && !url.password;
  } catch { return false; }
}

function validGapEdit({ business, phone, person, email }: Infer<typeof gapEdit>) {
  if (!plain(business, 160) || !/^\d{10}$/.test(phone) || (!person && !email)) return false;
  if (person && (!plain(person.name, 70) || !plain(person.title, 60) ||
      (person.source === "call-guide" ? !!email : !evidence(person.source)) ||
      !/^[\p{L}\p{M} .’'-]+$/u.test(person.name) || !/\p{L} +\p{L}|\. +\p{L}/u.test(person.name) ||
      !/^[\p{L}\p{M} ,&/-]+$/u.test(person.title))) return false;
  if (email && (!plain(email.address, 254) || !evidence(email.source) ||
      !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email.address) ||
      /(^\.|\.\.|\.@|@\.|\.$)/.test(email.address))) return false;
  return true;
}

// A guide is never scraped into a person. The owner must supply both fields
// independently. An alternate routing instruction belongs only in the notes.
function matchesGuide(p: Doc<"prospects">, person: NonNullable<Infer<typeof gapEdit>["person"]>) {
  const ask = prospectGuide(p.notes)?.ask;
  if (!ask || roleOnly(person.name, p) || person.title.includes(", or ")) return false;
  const [named, fallback, ...extra] = ask.split(", or ");
  return named === person.name + ", " + person.title && !extra.length &&
    (fallback === undefined || roleOnly(fallback, p));
}

async function gapPlan(ctx: QueryCtx, { company, trade, edits }: {
  company: string; trade: string; edits: Infer<typeof gapEdit>[];
}) {
  if (!edits.length || edits.length > 10 || new Set(edits.map(e => e.phone)).size !== edits.length ||
      !edits.every(validGapEdit)) fail("INVALID", "Check the business contacts and sources");
  const access = await gapAccess(ctx, company);
  return await Promise.all(edits.map(async ({ business, phone, person, email }) => {
    const conflict = { phone, status: "conflict" as const };
    const p = await ctx.db.query("prospects")
      .withIndex("by_phone", q => q.eq("organizationId", access.organizationId).eq("phone", phone)).unique();
    if (!p || p.company !== business || p.trade !== trade) return conflict;
    const c = await gapContact(ctx, access, p);
    if (!c || !c.enrichment || c.enrichment.person.status === "running" || c.enrichment.email.status === "running" ||
        await ctx.db.query("outreachQueue").withIndex("by_contact", q => q.eq("contactId", c._id)).first()) return conflict;
    const address = email?.address.toLowerCase();
    if (address && await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email",
      q => q.eq("organizationId", access.organizationId).eq("email", address)).first()) return conflict;
    const { missingName, missingEmail } = gaps(p, c);
    if (person?.source === "call-guide" && trade !== "commercial hvac") return conflict;
    if (person && trade === "commercial hvac") {
      const cell = c.enrichment.person;
      if (cell.simulated || (missingName && cell.status === "found")) return conflict;
      if (person.source === "call-guide") {
        if (!matchesGuide(p, person) || (missingName && cell.status !== "locked")) return conflict;
      } else if (missingName) {
        const ask = prospectGuide(p.notes)?.ask;
        if (ask && !roleOnly(ask, p) && !matchesGuide(p, person)) return conflict;
      }
    }
    // Read back both projections. An existing value can satisfy an exact
    // retry but must never be replaced, even by a later, better match.
    if (person && !missingName && (p.contactName || c.person?.name !== person.name ||
        c.person.title !== person.title || c.enrichment.person.status !== "found")) return conflict;
    const saved = c.emails?.[0];
    if (address && !missingEmail && (p.email !== address || saved?.email !== address || saved.marked ||
        saved.verified === false || saved.nameMatch === false || c.enrichment.email.status !== "found")) return conflict;
    if ((!person || !missingName) && (!email || !missingEmail)) return { phone, status: "verified" as const };
    if (c.email || c.afterLookup || c.unlock) return conflict;
    return { phone, status: "ready" as const, id: p._id, contactId: c._id, cells: c.enrichment,
      person: missingName ? person : undefined, email: missingEmail ? email : undefined };
  }));
}

export const checkContactGaps = internalQuery({
  args: gapArgs,
  returns: v.object({ rows: v.array(v.object({
    phone: v.string(), status: v.union(v.literal("ready"), v.literal("conflict"), v.literal("verified")),
  })) }),
  handler: async (ctx, args) => ({
    rows: (await gapPlan(ctx, args)).map(({ phone, status }) => ({ phone, status })),
  }),
});

export const applyContactGaps = internalMutation({
  args: gapArgs,
  returns: v.object({ checked: v.number() }),
  handler: async (ctx, args) => {
    return await saveContacts(ctx, await gapPlan(ctx, args));
  },
});

async function saveContacts(ctx: MutationCtx, plan: Awaited<ReturnType<typeof gapPlan>>) {
  if (plan.some(r => r.status === "conflict")) fail("INVALID", "Review changed or unavailable contacts");
  const updatedAt = nowIso();
  for (const row of plan) {
    if (row.status !== "ready") continue;
    const { person, email, cells } = row;
    const found = (cell: typeof cells.person, note: string) => ({
      status: "found" as const, at: updatedAt, source: "csv",
      tries: [...(cell.tries ?? []), { source: "csv", outcome: "hit" as const, note }],
    });
    // A public business address is neither a delivery check nor a personal match.
    await ctx.db.patch(row.contactId, {
      ...(person ? { person: { name: person.name, title: person.title, source: "csv" } } : {}),
      ...(email ? { emails: [{ email: email.address.toLowerCase(), source: "csv" }] } : {}),
      enrichment: {
        ...cells,
        ...(person ? { person: found(cells.person, person.source === "call-guide"
          ? "Name and title from the existing call notes" : "Published role at " + person.source) } : {}),
        ...(email ? { email: found(cells.email, (email.kind === "company" ? "Company inbox at " : "Work address at ") + email.source) } : {}),
      },
      updatedAt,
    });
    if (email) await ctx.db.patch(row.id, { email: email.address.toLowerCase(), updatedAt });
  }
  return { checked: plan.length };
}

// The optional daily payload is all-new or an exact readback of the same batch.
// It must never take the general importer's update path for an existing office.
async function dailyBatch(ctx: QueryCtx, company: string, importId: string, csv: string, contacts: Infer<typeof gapEdit>[]) {
  const { rows, noPhone, repeats } = readProspects(csv);
  const trade = "commercial hvac";
  if (!contacts.length || contacts.length > 5 || contacts.length !== rows.length || noPhone || repeats ||
      new Set(rows.map(r => searchable(r.company).toLowerCase())).size !== rows.length ||
      contacts.some((e, i) => {
        const r = rows[i];
        return !validGapEdit(e) || !e.person || !e.email || e.person.source === "call-guide" ||
          r.trade !== trade || r.phone !== e.phone || r.company !== e.business ||
          r.email !== e.email.address.toLowerCase() || prospectGuide(r.notes)?.ask !== e.person.name + ", " + e.person.title;
      })) fail("INVALID", "Check the daily offices and their published contacts");
  const { organizationId, callerId } = await gapAccess(ctx, company);
  const request = { company, trade, edits: contacts };
  let here = 0;
  for (const row of rows) {
    const saved = await ctx.db.query("prospects")
      .withIndex("by_phone", q => q.eq("organizationId", organizationId).eq("phone", row.phone)).unique();
    if (saved) {
      if (saved.importId !== importId || saved.notes !== row.notes) fail("INVALID", "Review an existing office");
      here++;
    } else if (await ctx.db.query("outreachContacts")
      .withIndex("by_organization_and_key", q => q.eq("organizationId", organizationId).eq("key", "business:" + row.phone)).first()) {
      fail("INVALID", "Review an existing business contact");
    }
  }
  if (here && (here !== rows.length || (await gapPlan(ctx, request)).some(r => r.status !== "verified"))) {
    fail("INVALID", "Review changed or incomplete daily contacts");
  }
  return { organizationId, callerId, rows, request, existing: here > 0 };
}

/** Save both sourced fields in this transaction through the reviewed contact checks. */
async function fileNewOffices(ctx: MutationCtx, batch: Awaited<ReturnType<typeof dailyBatch>>, importId: string) {
  const offices = batch.rows.map(r => ({ ...r, email: undefined }));
  const result = await addRows(ctx, batch.callerId, batch.organizationId, importId, offices);
  if (result.added !== offices.length) fail("INVALID", "Review blocked or duplicate offices");
  await saveContacts(ctx, await gapPlan(ctx, batch.request));
}

// The stock import cannot merge branches or bring a decline back on another line.
// Scan this account only, including unlisted offices and alternate phone numbers
// that are not represented in the primary-phone index.
async function requireNewBusinesses(ctx: QueryCtx, organizationId: Id<"organizations">, rows: ProspectRow[]) {
  const names = new Set(rows.map(officeKey));
  const phones = new Set(rows.map(r => r.phone));
  const emails = new Set(rows.map(r => r.email!));
  const duplicate = () => fail("INVALID", "Choose distinct new companies, office phones and business emails.");
  if (names.has("") || names.size !== rows.length || phones.size !== rows.length || emails.size !== rows.length) duplicate();
  for await (const p of ctx.db.query("prospects").withIndex("by_phone", q => q.eq("organizationId", organizationId))) {
    if (names.has(officeKey(p)) || phones.has(p.phone) || (p.email && emails.has(p.email.toLowerCase()))) duplicate();
  }
  for await (const c of ctx.db.query("outreachContacts").withIndex("by_organization", q => q.eq("organizationId", organizationId))) {
    if (names.has(officeKey({ company: c.company ?? c.name })) || c.phones?.some(p => phones.has(normalizePhone(p.number) ?? "")) ||
        c.emails?.some(e => emails.has(e.email.toLowerCase()))) duplicate();
  }
}

/** Top up the uncalled HVAC pool only after today's five have been frozen.
 * Reading and updating that same day record serializes concurrent agents. */
export const replenishHvac = internalMutation({
  args: { company: v.string(), date: v.string(), csv: v.string(), contacts: v.array(gapEdit) },
  returns: v.object({ date: v.string(), added: v.number(), remaining: v.number(), replenished: v.number() }),
  handler: async (ctx, { company, date, csv, contacts }) => {
    if (date !== centralDay(Date.now())) fail("INVALID", "Use today's date in Chicago.");
    const importId = "hvac-stock-" + date;
    const batch = await dailyBatch(ctx, company, importId, csv, contacts);
    if (batch.existing) fail("INVALID", "These companies have already been added.");
    const { organizationId } = batch;
    const day = await todayPlan(ctx, organizationId, date);
    if (!day) fail("INVALID", "Prepare today's assignments first.");
    const added = batch.rows.length;
    const replenished = day.replenished + added;
    if (!Number.isSafeInteger(day.replenished) || day.replenished < 0 || replenished > 5)
      fail("INVALID", "This would exceed today's five new companies.");
    const before = await remainingHvac(ctx, organizationId);
    if (before + added > 50) fail("INVALID", "This would exceed 50 uncalled HVAC companies.");
    await requireNewBusinesses(ctx, organizationId, batch.rows);
    const rows = batch.rows.map((row, i) => {
      const { person, email } = contacts[i];
      const { issues } = prepareSmartRow({ ...row, person: person!.name, title: person!.title,
        emailKind: email!.kind, sources: [person!.source, email!.source] });
      if (issues.length) fail("INVALID", issues[0]);
      // These are reserves, even if an agent copied a prior brief's ranking.
      const priority = prospectGuide(row.notes)?.priority;
      const notes = priority ? row.notes!.slice(priority.length + 1) : row.notes;
      return { ...row, notes, tier: undefined, reviews: undefined };
    });
    await fileNewOffices(ctx, { ...batch, rows }, importId);
    const remaining = await remainingHvac(ctx, organizationId);
    if (remaining !== before + added || (await gapPlan(ctx, batch.request)).some(r => r.status !== "verified"))
      fail("INVALID", "The new HVAC contacts could not be verified.");
    await ctx.db.patch(day._id, { replenished });
    return { date, added, remaining, replenished };
  },
});

/** Read only. Status and promised callbacks belong to the account, but only the owner's calls count. */
export const dailyActivity = internalQuery({
  args: { company: v.string(), phones: v.array(v.string()) },
  returns: v.object({
    date: v.string(),
    rows: v.array(v.object({
      phone: v.string(), company: v.optional(v.string()), status: v.union(prospectStatus, v.literal("absent"), v.literal("blocked")),
      attempts: v.number(), outcome: v.optional(prospectOutcome), callbackAt: v.optional(v.string()),
      outreachBrief: v.optional(v.literal(true)),
    })),
    callbacks: v.array(v.object({ phone: v.string(), company: v.string(), callbackAt: v.string() })),
  }),
  handler: async (ctx, { company, phones }) => {
    if (phones.length > 10 || new Set(phones).size !== phones.length || phones.some((phone) => !/^\d{10}$/.test(phone))) {
      fail("INVALID", "Use up to ten distinct 10-digit phone numbers");
    }
    const { organizationId, callerId, owner, listsEnabled } = await dailyAccount(ctx, company);
    const now = Date.now();
    const asOf = new Date(now).toISOString();
    const date = centralDay(now);
    // centralMidnight uses the offset at the supplied instant. On a clock-change day,
    // 06 UTC is before the change in Chicago, and 18 UTC has the evening's offset.
    const start = new Date(centralMidnight(Date.parse(`${date}T06:00:00Z`))).toISOString();
    const close = centralMidnight(Date.parse(`${date}T18:00:00Z`)) + 21 * 3_600_000;
    const lists = await listsState(ctx);
    const blocked = async (phone: string, p: Doc<"prospects"> | null) => {
      if (await callRestriction(ctx, phone, p, lists)) return true;
      if (!p || (p.status !== "to_call" && p.status !== "callback")) return false;
      const recent = (await callsOf(ctx, p._id)).filter(c => c.organizationId === organizationId && c.at <= asOf);
      return missesIn(recent, now) >= MAX_TRIES;
    };

    const rows = await Promise.all(phones.map(async (phone) => {
      const p = await ctx.db.query("prospects")
        .withIndex("by_phone", (q) => q.eq("organizationId", organizationId).eq("phone", phone))
        .unique();
      const status: ProspectStatus | "absent" | "blocked" = await blocked(phone, p) ? "blocked" : p?.status ?? "absent";
      if (!p) return { phone, status, attempts: 0 };
      const calls = await ctx.db.query("prospectCalls")
        .withIndex("by_prospect", (q) => q.eq("prospectId", p._id).gte("at", start).lte("at", asOf))
        .filter((q) => q.and(q.eq(q.field("organizationId"), organizationId), q.eq(q.field("callerId"), callerId)))
        .order("desc")
        .collect();
      const visible = listsEnabled && p.status !== "do_not_call" && p.status !== "wrong_number" &&
        p.status !== "not_interested" && await hasOutreachBrief(ctx, owner, p);
      return {
        phone, status, company: p.company, attempts: calls.length,
        ...(visible ? { outreachBrief: true as const } : {}),
        ...(calls.length ? { outcome: calls[0].outcome } : {}),
        ...(status === "callback" ? { callbackAt: new Date(p.place).toISOString() } : {}),
      };
    }));

    const callbacks: { phone: string; company: string; callbackAt: string }[] = [];
    const due = ctx.db.query("prospects")
      .withIndex("by_trade_and_place", (q) => q.eq("organizationId", organizationId).eq("trade", "commercial hvac").eq("status", "callback").gt("place", 0).lt("place", close));
    for await (const p of due) {
      if (await blocked(p.phone, p)) continue;
      callbacks.push({ phone: p.phone, company: p.company, callbackAt: new Date(p.place).toISOString() });
      if (callbacks.length === 5) break;
    }
    return { date, rows, callbacks };
  },
});

/** Off its Outreach list with the import, unless it's been looked up, emailed or worked there. */
async function unfile(ctx: MutationCtx, p: Doc<"prospects">) {
  const c = p.contactId && (await ctx.db.get(p.contactId));
  if (!c || c.status !== "new" || c.email || c.note || c.leadId || c.research || c.listIds.length !== 1) return;
  if (Object.values(c.enrichment ?? {}).some((cell) => cell && cell.status !== "locked" && cell.source !== "csv")) return;
  const list = await ctx.db.get(c.listIds[0]);
  if (!list?.prospectTrade) return;
  await dropOwner(ctx, c._id);
  if (list.rowCount > 1) await ctx.db.patch(list._id, { rowCount: list.rowCount - 1, total: list.rowCount - 1 });
  else await ctx.db.delete(list._id);
}

/** Takes back an import, a page at a time. A company somebody has called stays, with its calls. */
export const undoImport = mutation({
  args: { organizationId: v.id("organizations"), importId: v.string() },
  handler: async (ctx, { organizationId, importId }) => {
    const { user } = await requireSeller(ctx, organizationId);
    if (importId.startsWith("smart-")) {
      return await undoBusinesses(ctx, organizationId, importId, smartTools(ctx, organizationId, user._id));
    }
    const rows = await ctx.db
      .query("prospects")
      .withIndex("by_import", (q) => q.eq("organizationId", organizationId).eq("importId", importId).eq("lastCalledAt", undefined))
      .filter(q => q.and(q.neq(q.field("smartFilled"), true), q.eq(q.field("webbDealId"), undefined)))
      .take(IMPORT_CHUNK);
    const gone = new Map<string, { trade: string; status: ProspectStatus; by: number }>();
    for (const p of rows) {
      await ctx.db.delete(p._id);
      await unfile(ctx, p);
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
 * `interested` and `done` newest first. Search spans tabs, staying in the selected trade.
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
    const show = (rows: Doc<"prospects">[]) => Promise.all(rows.map((p) => shown(ctx, p)));
    const words = search?.trim().slice(0, 100);
    if (words) {
      const matches = ctx.db
        .query("prospects")
        .withSearchIndex("search_company", (q) => q.search("company", words).eq("organizationId", organizationId));
      // Only organizationId is indexed on this search. Filter before limiting the page.
      const scoped = trade ? matches.filter((q) => q.eq(q.field("trade"), trade)) : matches;
      return await show(await scoped.take(size));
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
    if (tab === "call") return await show(await read("to_call", "asc", Date.now()));
    if (tab === "callback") return await show(await read("callback", "asc"));
    if (tab === "interested") return await show(await read("interested", "desc"));
    const done = await Promise.all((["not_interested", "wrong_number", "do_not_call"] as const).map((s) => read(s, "desc")));
    return await show(done.flat().sort((a, b) => b.place - a.place).slice(0, size));
  },
});

export const callsOf = (ctx: Ctx, id: Id<"prospects">, limit = 50) =>
  ctx.db
    .query("prospectCalls")
    .withIndex("by_prospect", (q) => q.eq("prospectId", id))
    .order("desc")
    .take(limit);

/** Calls in the last 30 days since someone there last picked up. */
export function missesIn(calls: Doc<"prospectCalls">[], now: number) {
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
    let blocked = await callRestriction(ctx, prospect.phone, prospect, await listsState(ctx));
    if (!blocked && prospect.status === "not_interested") blocked = "They declined. This call is closed.";
    if (!blocked && (prospect.status === "to_call" || prospect.status === "callback") && missesIn(calls, now) >= MAX_TRIES)
      blocked = `Called ${MAX_TRIES} times in the last ${CALL_WINDOW_DAYS} days without an answer. Leave it for now.`;
    if (!blocked && !hours.open) blocked = hours.reason;
    return {
      prospect: await shown(ctx, prospect),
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

const callArgs = v.object({
  organizationId: v.id("organizations"),
  id: v.id("prospects"),
  outcome: prospectOutcome,
  note: v.optional(v.string()),
  callbackAt: v.optional(v.string()),
});

/** Sales can record an actual call and a meeting in one transaction. */
export async function recordProspectCall(ctx: MutationCtx, { organizationId, id, outcome, note, callbackAt }: Infer<typeof callArgs>) {
  const { user, organization, prospect } = await owned(ctx, organizationId, id);
  if (prospect.status === "do_not_call") fail("INVALID", "They asked not to be called again");
  const now = Date.now();
  const due = callbackAt ? Date.parse(callbackAt) : NaN;
  if (outcome === "callback" && !(due > now)) fail("INVALID", "Pick a time later than now to call back");
  const at = new Date(now).toISOString();
  const said = note?.trim().slice(0, 1000) || undefined;
  await ctx.db.insert("prospectCalls", { organizationId, prospectId: id, callerId: user._id, outcome, note: said, at });
  const called = { lastCalledAt: at, lastOutcome: outcome, lastNote: said ?? prospect.lastNote };
  if (MISSED.has(outcome)) {
    if (prospect.contactId) await fileThread(ctx, prospect.contactId);
    const wait = missesIn(await callsOf(ctx, id), now) >= MAX_TRIES ? CALL_WINDOW_DAYS * DAY_MS : RETRY_MS;
    // Someone who said yes, or asked for a call, stays there when they miss the next one.
    if (prospect.status === "interested" || prospect.status === "callback") await move(ctx, prospect, prospect.status, called);
    else await move(ctx, prospect, "to_call", { ...called, place: now + wait });
    return null;
  }
  if (prospect.contactId) await fileThread(ctx, prospect.contactId, outcome === "callback" ? { at: new Date(due).toISOString(), why: "callback" } : null);
  await move(ctx, prospect, outcome as ProspectStatus, { ...called, place: outcome === "callback" ? due : now });
  if (prospect.webbDealId && outcome !== "interested" && "webbSales" in await salesNavigation(ctx, user, organization)) {
    const deal = await ctx.db.get(prospect.webbDealId);
    if (deal?.organizationId === organizationId && deal.prospectId === id && deal.stage !== "closed") {
      // A callback replaces the old reminder. A refusal ends outreach, never a paid subscription.
      const next = outcome === "callback" ? { nextAction: "Call back", nextAt: new Date(due).toISOString() }
        : deal.stage !== "active" ? { stage: "closed" as const, nextAction: undefined, nextAt: undefined } : null;
      if (next) await ctx.db.patch(deal._id, {
        ...next, updatedBy: user._id, updatedAt: new Date(Math.max(now, Date.parse(deal.updatedAt) + 1)).toISOString(),
      });
    }
  }
  if (outcome === "do_not_call") await addAsked(ctx, prospect.phone, user._id, "Asked on a sales call");
  const contact = prospect.contactId && (await ctx.db.get(prospect.contactId));
  if (contact && contact.status !== "lead" && contact.status !== "client" && (outcome === "interested" || outcome === "not_interested" || outcome === "do_not_call"))
    await ctx.db.patch(contact._id, { status: outcome === "interested" ? "interested" : "not_interested", updatedAt: at });
  // Someone who doesn't want to hear from us isn't emailed instead.
  if (contact && (outcome === "not_interested" || outcome === "do_not_call"))
    for (const e of contact.emails ?? []) await optOutAddress(ctx, organizationId, e.email, "reply");
  return null;
}

/** How a call went: kept on the company, which moves to where it belongs next. */
export const log = mutation({ args: callArgs.fields, handler: recordProspectCall });

/** Who to ask for, their email and notes: what the caller learns. */
export const update = mutation({
  args: { organizationId: v.id("organizations"), id: v.id("prospects"), contactName: v.string(), email: v.string() },
  handler: async (ctx, { organizationId, id, contactName, email }) => {
    const { prospect } = await owned(ctx, organizationId, id);
    const address = email.trim().toLowerCase().slice(0, 254);
    if (address && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) fail("INVALID", "That email doesn't look right");
    await ctx.db.patch(id, { contactName: contactName.trim().slice(0, 120) || undefined, email: address || undefined, updatedAt: nowIso() });
    if (address) await setEmail(ctx, prospect.contactId, address);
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
