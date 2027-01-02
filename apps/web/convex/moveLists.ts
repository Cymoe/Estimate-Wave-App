// Moves Outreach lists from one of the owner's companies to a real estate account. An owner's own record changes hands,
// so the phones, emails, notes and history stay on it. One who is also on a list that stays behind, or became a lead or
// a client there, keeps their record in the old company and gets a full copy in the new one. Nobody is removed, nothing
// is looked up and no wallet is touched. It runs a page at a time in the background and any page can run twice.
import { fileThread, threadOf } from "./lib/ownerThread";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, nowIso, requireSuperAdmin } from "./lib/access";
import { normalizePhone } from "./lib/intake";
import { companyNameKey } from "./marketplace";
import { broughtByWholesale, kindsLeft } from "./lib/ownersSeen";
import { toolsUnlocked } from "./lib/tools";
import { optOutAddress } from "./emailOutreach";
import { cellsOf, filing, lookingUp, roomFor } from "./outreach";

type Ctx = QueryCtx | MutationCtx;
type Owner = Doc<"outreachContacts">;
type List = Doc<"outreachLists">;
type Org = Id<"organizations">;
type Move = Doc<"listMoves">;

/** How many owners a step handles; MOVE_LISTS_PAGE sets it (the tests move in small steps). */
const page = () => Number(process.env.MOVE_LISTS_PAGE) || 50;
const none = { owners: 0, phones: 0, emails: 0, notes: 0 };
/** An email that hasn't gone yet. */
const UNSENT = new Set(["draft", "waiting", "scheduled", "sending", "paused"]);
/** An owner picked up by a lookup after the move began: asked about again this much later. */
const RETRY_MS = 60_000;

/** Lists of property owners. Business call lists and research campaigns belong to the company that works them. */
const movable = (l: List) => !l.removing && !l.prospectTrade && !l.research;
/** The lists ticked to begin with. */
const REAL_ESTATE = new Set<List["definition"]["who"]>(["land", "likely_seller", "wholesale", "flipper", "active_buyer"]);

async function requireTarget(ctx: Ctx, toId: Org) {
  const user = await requireSuperAdmin(ctx as QueryCtx);
  const to = await ctx.db.get(toId);
  if (!to?.isActive || to.accountType !== "real_estate") fail("INVALID", "Lists can only be moved to a real estate account");
  return { user, to };
}

const listsOf = (ctx: Ctx, organizationId: Org) =>
  ctx.db.query("outreachLists").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect();

/** The companies with lists that can be moved here, and each list's owners. */
export const sources = query({
  args: { toId: v.id("organizations") },
  handler: async (ctx, { toId }) => {
    await requireTarget(ctx, toId);
    const orgs = (await ctx.db.query("organizations").order("desc").take(500)).filter((o) => o.isActive && o._id !== toId);
    const out = [];
    for (const o of orgs) {
      const lists = (await listsOf(ctx, o._id)).filter(movable);
      if (lists.length)
        out.push({
          id: o._id,
          name: o.name,
          lists: lists
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((l) => ({ id: l._id, title: l.title, owners: l.rowCount, realEstate: REAL_ESTATE.has(l.definition.who) || l.cashSales !== undefined })),
        });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** How many of a list's owners have a phone and an email, a page at a time, for the page to choose by. */
export const holds = query({
  args: { listId: v.id("outreachLists"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { listId, cursor }) => {
    await requireSuperAdmin(ctx);
    const read = await ctx.db.query("outreachMembers").withIndex("by_list", (q) => q.eq("listId", listId)).paginate({ cursor, numItems: 300 });
    const owners = (await Promise.all(read.page.map((r) => ctx.db.get(r.contactId)))).filter((c) => c?.listIds.includes(listId));
    return { phones: owners.filter((c) => c?.phones?.length).length, emails: owners.filter((c) => c?.emails?.length).length, cursor: read.isDone ? null : read.continueCursor };
  },
});

/** The newest move to this account, for the page to follow. */
export const latest = query({
  args: { toId: v.id("organizations") },
  handler: async (ctx, { toId }) => {
    await requireTarget(ctx, toId);
    const m = await newest(ctx, toId);
    if (!m) return null;
    const { status, before, after, busy, startedAt, updatedAt } = m;
    return { id: m._id, status, before, after, busy, startedAt, updatedAt, lists: m.listIds.length, from: (await ctx.db.get(m.fromId))?.name ?? "" };
  },
});
const newest = (ctx: Ctx, toId: Org) => ctx.db.query("listMoves").withIndex("by_to", (q) => q.eq("toId", toId)).order("desc").first();
const underWay = (m: Move | null) => m?.status === "checking" || m?.status === "moving" || m?.status === "confirming";

export const start = mutation({
  args: { toId: v.id("organizations"), fromId: v.id("organizations"), listIds: v.array(v.id("outreachLists")) },
  handler: async (ctx, { toId, fromId, listIds: picked }) => {
    const { user, to } = await requireTarget(ctx, toId);
    if (!toolsUnlocked(to)) fail("INVALID", "Turn Outreach on for this account first");
    if (toId === fromId || !(await ctx.db.get(fromId))?.isActive) fail("INVALID", "Pick the company the lists are in now");
    const lastFrom = await ctx.db.query("listMoves").withIndex("by_from", (q) => q.eq("fromId", fromId)).order("desc").first();
    if (underWay(await newest(ctx, toId)) || underWay(lastFrom)) fail("INVALID", "Lists are still being moved. Wait for that to finish.");
    const listIds = [...new Set(picked)];
    if (!listIds.length) fail("INVALID", "Tick at least one list");
    const lists = await Promise.all(listIds.map((id) => ctx.db.get(id)));
    let owners = 0;
    for (const l of lists) {
      if (!l || l.organizationId !== fromId || !movable(l)) fail("INVALID", "One of those lists isn't there any more. Refresh and try again.");
      if (l.filling) fail("INVALID", `${l.title} is still adding owners. Try again in a minute.`);
      owners += l.rowCount;
    }
    await roomFor(ctx, toId, owners);
    const now = nowIso();
    const id = await ctx.db.insert("listMoves", {
      fromId, toId, listIds, by: user._id, status: "checking", at: 0, run: 1, before: none, after: none, busy: { lookups: 0, emails: 0 }, startedAt: now, updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.moveLists.step, { id, run: 1 });
    return id;
  },
});

/** Carries on a move that was cut short. What has already moved is left as it is. */
export const resume = mutation({
  args: { toId: v.id("organizations") },
  handler: async (ctx, { toId }) => {
    await requireTarget(ctx, toId);
    const m = await newest(ctx, toId);
    if (!m || !underWay(m)) return null;
    await ctx.db.patch(m._id, { run: m.run + 1, updatedAt: nowIso() });
    await ctx.scheduler.runAfter(0, internal.moveLists.step, { id: m._id, run: m.run + 1 });
    return null;
  },
});

/** One page of a move: first a look at everybody (nothing moves if anybody can't), then the move, then a count of what arrived. */
export const step = internalMutation({
  args: { id: v.id("listMoves"), run: v.number() },
  handler: async (ctx, { id, run }) => {
    const m = await ctx.db.get(id);
    if (!m || m.run !== run || !underWay(m)) return null;
    const next = async (patch: Partial<Move>, wait = 0) => {
      await ctx.db.patch(id, { ...patch, updatedAt: nowIso() });
      await ctx.scheduler.runAfter(wait, internal.moveLists.step, { id, run });
      return null;
    };
    const listId = m.listIds[m.at];

    if (!listId) {
      if (m.status === "checking") {
        if (m.busy.lookups || m.busy.emails) {
          await ctx.db.patch(id, { status: "stopped", updatedAt: nowIso() });
          return null;
        }
        // The lists change hands first, so the page shows them in one account only; their owners follow.
        for (const l of m.listIds) await ctx.db.patch(l, { organizationId: m.toId, pinned: undefined });
        return await next({ status: "moving", at: 0, cursor: undefined });
      }
      if (m.status === "moving") return await next({ status: "confirming", at: 0, cursor: undefined, after: none });
      const { before: b, after: a } = m;
      const all = a.owners >= b.owners && a.phones >= b.phones && a.emails >= b.emails && a.notes >= b.notes;
      await ctx.db.patch(id, { status: all ? "done" : "short", updatedAt: nowIso() });
      // Open pages read both accounts again, and every list's numbers are counted afresh.
      for (const o of [m.fromId, m.toId]) await ctx.db.patch(o, { outreachRemovedAt: nowIso() });
      for (const l of m.listIds) await ctx.scheduler.runAfter(0, internal.outreach.recount, { listId: l });
      return null;
    }

    const read = await ctx.db
      .query("outreachMembers")
      .withIndex("by_list", (q) => q.eq("listId", listId))
      .paginate({ cursor: m.cursor ?? null, numItems: page() });
    const onward = read.isDone ? { at: m.at + 1, cursor: undefined } : { cursor: read.continueCursor };
    const owners: Owner[] = [];
    for (const row of read.page) {
      const c = await ctx.db.get(row.contactId);
      if (c?.listIds.includes(listId)) owners.push(c);
    }

    if (m.status === "moving") {
      const lists = new Map((await listsOf(ctx, m.fromId)).filter((l) => !l.removing).map((l) => [l._id, l] as const));
      const moving = new Map((await Promise.all(m.listIds.map((l) => ctx.db.get(l)))).flatMap((l) => (l ? [[l._id, l] as const] : [])));
      let waiting = 0;
      for (const c of owners) {
        if (c.organizationId !== m.fromId) continue;
        // Asked for in the last moment before the lists changed hands: its answer lands first.
        if (await beingLookedUp(ctx, c)) waiting++;
        else await handOver(ctx, m, c, lists, moving);
      }
      return waiting ? await next({ busy: { lookups: waiting, emails: 0 } }, RETRY_MS) : await next({ ...onward, busy: { lookups: 0, emails: 0 } });
    }

    const counted = { ...(m.status === "checking" ? m.before : m.after) };
    const busy = { ...m.busy };
    for (const c of owners) {
      // An owner on several of the lists counts once, under the first of them.
      if (m.listIds.find((l) => c.listIds.includes(l)) !== listId) continue;
      if (m.status === "confirming" && c.organizationId !== m.toId) continue;
      counted.owners++;
      if (c.phones?.length) counted.phones++;
      if (c.emails?.length) counted.emails++;
      if (c.note?.trim()) counted.notes++;
      if (m.status !== "checking") continue;
      if (await beingLookedUp(ctx, c)) busy.lookups++;
      else if (!staysToo(c, m.listIds) && (await unsent(ctx, c._id))) busy.emails++;
    }
    return await next({ ...onward, ...(m.status === "checking" ? { before: counted, busy } : { after: counted }) });
  },
});

const beingLookedUp = async (ctx: Ctx, c: Owner) =>
  lookingUp(c) || (await ctx.db.query("outreachQueue").withIndex("by_contact", (q) => q.eq("contactId", c._id)).first()) !== null;
const unsent = async (ctx: Ctx, contactId: Owner["_id"]) =>
  (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect()).some((e) => UNSENT.has(e.status));

/** Whether the old company keeps them as well: on a list that stays, a lead or client there, or a business it imported. */
const staysToo = (c: Owner, moving: Id<"outreachLists">[]) => Boolean(c.leadId || c.clientId || c.smartImport) || c.listIds.some((l) => !moving.includes(l));

/** A saved row less some of its fields. */
const without = <T extends object, K extends keyof T>(row: T, ...keys: K[]) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !(keys as string[]).includes(k))) as Omit<T, K>;

async function handOver(ctx: MutationCtx, m: Move, c: Owner, staying: Map<string, List>, moving: Map<string, List>) {
  const now = nowIso();
  const goes = c.listIds.filter((l) => m.listIds.includes(l));
  const whoOf = (ids: Id<"outreachLists">[], lists: Map<string, List>) => ids.map((l) => lists.get(l)?.definition.who);
  const there = await ctx.db.query("outreachContacts").withIndex("by_organization_and_key", (q) => q.eq("organizationId", m.toId).eq("key", c.key)).first();
  const members = (await ctx.db.query("outreachMembers").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect()).filter((r) => goes.includes(r.listId));
  const candidate = await ctx.db.query("outreachFreeCandidates").withIndex("by_contact", (q) => q.eq("contactId", c._id)).first();
  const deals = await ctx.db.query("landDeals").withIndex("by_owner_parcel", (q) => q.eq("organizationId", m.fromId).eq("contactId", c._id)).collect();
  await carryOptOuts(ctx, m, c);
  const kinds = kindsLeft(c, whoOf(goes, moving));

  if (!there && !staysToo(c, m.listIds)) {
    // Theirs alone: the record itself moves, and everything filed under it.
    await ctx.db.patch(c._id, { organizationId: m.toId, listIds: goes, kinds, ...filing({ ...c, listIds: goes }), updatedAt: now });
    const rows = [
      ...members,
      ...deals,
      ...(candidate ? [candidate] : []),
      ...(await ctx.db.query("ownerTexts").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect()),
      ...(await ctx.db.query("letterMails").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect()),
      ...(await ctx.db.query("ownerLog").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect()),
      ...(await ctx.db.query("ownerThreads").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect()),
      ...(await ctx.db.query("outreachProgress").withIndex("by_contact_and_field", (q) => q.eq("contactId", c._id)).collect()),
      ...(await ctx.db.query("outreachFreeReviews").withIndex("by_contact_list", (q) => q.eq("contactId", c._id)).collect()),
    ];
    for (const r of rows) await ctx.db.patch(r._id, { organizationId: m.toId });
    for (const l of goes)
      for (const r of await ctx.db.query("outreachOceanEvidence").withIndex("by_list_contact", (q) => q.eq("listId", l).eq("contactId", c._id)).collect())
        await ctx.db.patch(r._id, { organizationId: m.toId });
    return;
  }

  // Both accounts keep them: a full copy (or what the new account's own record is missing), less their place in the old company's Leads.
  const rest = without(c, "_id", "_creationTime", "leadId", "clientId", "sentAt", "afterLookup", "smartImport");
  const copy = { ...rest, organizationId: m.toId, listIds: goes, kinds, status: ["lead", "client", "sent"].includes(c.status) ? ("new" as const) : c.status, hasLandDeal: deals.length > 0 || undefined };
  const next = there ? { ...copy, ...joined(there, copy) } : copy;
  const contactId = there?._id ?? (await ctx.db.insert("outreachContacts", { ...next, ...filing(next), updatedAt: now }));
  if (there) await ctx.db.patch(there._id, { ...next, ...filing(next), updatedAt: now });

  for (const r of members) {
    const twice = await ctx.db.query("outreachMembers").withIndex("by_list_contact", (q) => q.eq("listId", r.listId).eq("contactId", contactId)).first();
    if (twice) await ctx.db.delete(r._id);
    else await ctx.db.patch(r._id, { organizationId: m.toId, contactId });
  }
  for (const t of await ctx.db.query("ownerTexts").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect()) {
    await ctx.db.insert("ownerTexts", { ...without(t, "_id", "_creationTime"), organizationId: m.toId, contactId });
  }
  for (const l of await ctx.db.query("letterMails").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect()) {
    await ctx.db.insert("letterMails", { ...without(l, "_id", "_creationTime"), organizationId: m.toId, contactId });
  }
  for (const l of await ctx.db.query("ownerLog").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect()) {
    await ctx.db.insert("ownerLog", { ...without(l, "_id", "_creationTime"), organizationId: m.toId, contactId });
  }
  const was = await threadOf(ctx, c._id);
  // What is waiting there waits here too, unless this account already has something of its own waiting.
  const waits = was?.dueAt && was.dueWhy && !(await threadOf(ctx, contactId))?.dueAt ? { at: was.dueAt, why: was.dueWhy } : undefined;
  await fileThread(ctx, contactId, waits);
  let kept = 0;
  for (const d of deals) {
    const same = await ctx.db.query("landDeals").withIndex("by_owner_parcel", (q) => q.eq("organizationId", m.toId).eq("contactId", contactId).eq("parcelId", d.parcelId)).first();
    if (same) kept++;
    else await ctx.db.patch(d._id, { organizationId: m.toId, contactId });
  }
  if (candidate && !(await ctx.db.query("outreachFreeCandidates").withIndex("by_contact", (q) => q.eq("contactId", contactId)).first())) {
    await ctx.db.insert("outreachFreeCandidates", { ...without(candidate, "_id", "_creationTime"), organizationId: m.toId, contactId });
  }
  const left = c.listIds.filter((l) => staying.has(l));
  await ctx.db.patch(c._id, { listIds: left, kinds: kindsLeft(c, whoOf(left, staying)), hasLandDeal: kept > 0 || undefined, ...filing({ ...c, listIds: left }), updatedAt: now });
}

/** Whoever asked this company to stop emailing them asked its owner: the new account doesn't email them either. */
async function carryOptOuts(ctx: MutationCtx, m: Move, c: Owner) {
  const sent = await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", c._id)).collect();
  for (const email of new Set([...(c.emails ?? []).map((e) => e.email), ...sent.map((e) => e.to)].map((e) => e.toLowerCase()))) {
    const out = await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email", (q) => q.eq("organizationId", m.fromId).eq("email", email)).first();
    if (out) await optOutAddress(ctx, m.toId, email, out.how);
  }
}

/** Two entries for one number or address as one. A warning on either stays. */
const both = <T extends { dnc?: boolean; litigator?: boolean; unchecked?: boolean; marked?: string }>(a: T, b?: T): T =>
  b ? { ...b, ...a, ...(a.dnc || b.dnc ? { dnc: true } : {}), ...(a.litigator || b.litigator ? { litigator: true } : {}), ...(a.marked || b.marked ? { marked: a.marked ?? b.marked } : {}) } : a;
function union<T extends Parameters<typeof both>[0]>(a: T[] = [], b: T[] = [], key: (t: T) => string): T[] | undefined {
  const other = new Map(b.map((x) => [key(x), x] as const));
  const mine = a.map((x) => both(x, other.get(key(x))));
  const seen = new Set(a.map(key));
  const all = [...mine, ...b.filter((x) => !seen.has(key(x)))];
  return all.length ? all : undefined;
}
const EMAIL_STATE = ["drafted", "scheduled", "emailed", "replied", "opted_out"];

/** An owner both accounts already had: what was set in the new account wins, and nothing from the old one is lost. */
function joined(a: Owner, b: Omit<Owner, "_id" | "_creationTime">): Partial<Owner> {
  const [mine, theirs] = [cellsOf(a), b.enrichment];
  const cell = <F extends keyof typeof mine>(f: F) => (mine[f]?.status !== "found" && theirs?.[f] && theirs[f].status !== "locked" ? theirs[f] : mine[f]);
  const notes = [...new Set([a.note?.trim(), b.note?.trim()].filter(Boolean))].join("\n");
  const said = { ...b, ...Object.fromEntries(Object.entries(a).filter(([k, x]) => x !== undefined && !k.startsWith("_"))) } as Partial<Owner>;
  return {
    ...said,
    status: a.status === "new" ? b.status : a.status,
    note: notes || undefined,
    phones: union(a.phones, b.phones, (p) => normalizePhone(p.number) ?? p.number),
    emails: union(a.emails, b.emails, (e) => e.email.toLowerCase()),
    enrichment: { phone: cell("phone"), email: cell("email"), person: cell("person"), research: cell("research") },
    kinds: [...new Set([...(broughtByWholesale(a) || broughtByWholesale(b) ? (["wholesale"] as const) : []), ...a.kinds, ...b.kinds])],
    listIds: [...new Set([...a.listIds, ...b.listIds])],
    hasLandDeal: a.hasLandDeal || b.hasLandDeal || undefined,
    touches: a.touches || b.touches ? [...(b.touches ?? []), ...(a.touches ?? [])] : undefined,
    texted: [a.texted, b.texted].filter(Boolean).sort().pop(),
    email: a.email && b.email ? (EMAIL_STATE.indexOf(a.email.state) >= EMAIL_STATE.indexOf(b.email.state) ? a.email : b.email) : a.email ?? b.email,
  };
}

/**
 * A second look at every list ever moved to an account, for the owner's private channel (scripts/research-runner.mjs):
 * a page of owners at a time, reading only, and answering only with counts. Everything under `missing` should be 0.
 */
export const check = internalQuery({
  args: { company: v.string(), at: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { company, at, cursor }) => {
    const key = companyNameKey(company);
    const orgs = (await ctx.db.query("organizations").order("desc").take(500)).filter((o) => o.isActive && o.accountType === "real_estate" && companyNameKey(o.name) === key);
    if (orgs.length !== 1) fail("NOT_FOUND", "No such real estate account");
    const toId = orgs[0]._id;
    const moves = (await ctx.db.query("listMoves").withIndex("by_to", (q) => q.eq("toId", toId)).collect()).filter((m) => m.status !== "stopped" && m.status !== "checking");
    const from = new Map(moves.flatMap((m) => m.listIds.map((l) => [l, m.fromId] as const)));
    const lists = [...from.keys()];
    const seen = { ...none };
    const missing = { lists: 0, owners: 0, warnings: 0, skips: 0, texts: 0, deals: 0, optOuts: 0 };
    const progress = { lists: lists.length, unfinished: moves.filter(underWay).length, short: moves.filter((m) => m.status === "short").length };
    const listId = lists[at];
    if (!listId) return { progress, seen, missing, next: null };
    const fromId = from.get(listId)!;
    // A list deleted since the move is nobody's loss; one still in the old company is.
    if (cursor === null) {
      const list = await ctx.db.get(listId);
      if (list && list.organizationId !== toId) missing.lists++;
    }
    const read = await ctx.db.query("outreachMembers").withIndex("by_list", (q) => q.eq("listId", listId)).paginate({ cursor, numItems: 200 });
    for (const row of read.page) {
      const c = await ctx.db.get(row.contactId);
      if (!c || c.organizationId !== toId || row.organizationId !== toId || !c.listIds.includes(listId)) {
        missing.owners++;
        continue;
      }
      // An owner on several of the lists counts once, under the first of them.
      if (lists.find((l) => c.listIds.includes(l)) !== listId) continue;
      seen.owners++;
      if (c.phones?.length) seen.phones++;
      if (c.emails?.length) seen.emails++;
      if (c.note?.trim()) seen.notes++;
      // The record the old company kept, when it kept one: nothing on it may be missing here.
      const kept = await ctx.db.query("outreachContacts").withIndex("by_organization_and_key", (q) => q.eq("organizationId", fromId).eq("key", c.key)).first();
      const phones = new Map((c.phones ?? []).map((p) => [normalizePhone(p.number) ?? p.number, p] as const));
      for (const p of kept?.phones ?? []) {
        const here = phones.get(normalizePhone(p.number) ?? p.number);
        if ((p.dnc && !here?.dnc) || (p.litigator && !here?.litigator) || (p.marked && !here?.marked)) missing.warnings++;
      }
      if (kept?.status === "skip" && c.status === "new") missing.skips++;
      const texts = (id: Owner["_id"]) => ctx.db.query("ownerTexts").withIndex("by_contact", (q) => q.eq("contactId", id)).collect();
      const mine = await texts(c._id);
      missing.texts += mine.filter((t) => t.organizationId !== toId).length;
      if (kept) missing.texts += Math.max(0, (await texts(kept._id)).length - mine.length);
      for (const id of kept ? [c._id, kept._id] : [c._id])
        for (const d of await ctx.db.query("landDeals").withIndex("by_owner_parcel", (q) => q.eq("organizationId", fromId).eq("contactId", id)).collect())
          if (!(await ctx.db.query("landDeals").withIndex("by_owner_parcel", (q) => q.eq("organizationId", toId).eq("contactId", c._id).eq("parcelId", d.parcelId)).first())) missing.deals++;
      for (const email of new Set((c.emails ?? []).map((e) => e.email.toLowerCase()))) {
        const out = (organizationId: Org) => ctx.db.query("emailOptOuts").withIndex("by_organization_and_email", (q) => q.eq("organizationId", organizationId).eq("email", email)).first();
        if ((await out(fromId)) && !(await out(toId))) missing.optOuts++;
      }
    }
    return { progress, seen, missing, next: read.isDone ? (at + 1 < lists.length ? { at: at + 1, cursor: null } : null) : { at, cursor: read.continueCursor } };
  },
});
