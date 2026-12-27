// Shared review, commit and readback rules for the staff business importer.
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { listsState, onDoNotCall } from "../calls";
import { dropOwner, filing, roomFor } from "../outreach";
import { fail, nowIso } from "./access";
import { callOk } from "./ownerText";
import { sha256 } from "./oauth";
import { familyKey } from "./outreach";
import { freshPlace, searchable, siteOf, whyCall } from "./prospects";
import { prospectGuide } from "./prospectGuide";
import { SMART_CHUNK, markDuplicates, prepareSmartRow, smartName, type SmartCheck, type SmartRow } from "./smartImport";

const opt = v.optional(v.string());
export const smartRows = v.array(v.object({
  company: v.string(), trade: v.string(), phone: opt, email: opt, person: opt, title: opt, research: opt, notes: opt,
  website: opt, city: opt, address: opt, state: opt, zip: opt, market: opt, tier: opt,
  rating: v.optional(v.number()), reviews: v.optional(v.number()), sources: v.optional(v.array(v.string())),
  origin: opt, emailKind: v.optional(v.union(v.literal("company"), v.literal("direct"))),
}));
export const smartChecks = v.array(v.object({
  action: v.union(v.literal("add"), v.literal("fill")), message: v.string(), fields: v.array(v.string()), version: opt,
}));

type Org = Id<"organizations">;
type Contact = Doc<"outreachContacts">;
type Prospect = Doc<"prospects">;
type List = Doc<"outreachLists">;
type Plan = { row: SmartRow; rowKey?: string; check: SmartCheck; c?: Contact; p?: Prospect; list?: List };
type Tools = {
  by: Id<"users">;
  createList: (trade: string) => Promise<Id<"outreachLists">>;
  count: (trade: string, by: number) => Promise<void>;
};
type Screening = Awaited<ReturnType<typeof listsState>>;
const legacyPhone = (c: Contact) => /^business:\d{10}$/.test(c.key) ? c.key.slice(9) : undefined;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const changed = () => fail("INVALID", "A record changed. Check the list again before importing.", "STALE_IMPORT");

function validate(rows: SmartRow[]) {
  if (!rows.length || rows.length > SMART_CHUNK) fail("INVALID", "Check the number of businesses.");
  const records = markDuplicates(rows.map((r, line) => ({ ...prepareSmartRow(r), line })));
  const error = records.find(r => r.issues.length);
  if (error) fail("INVALID", error.issues[0]);
  return records.map(r => r.row);
}

const labels = {
  company: "Company", phone: "Phone", email: "Email", person: "Decision maker", title: "Job title",
  research: "Research", notes: "Call notes", website: "Website", city: "City", address: "Street address",
  state: "State", zip: "ZIP code", tier: "Tier", market: "Market", rating: "Rating", reviews: "Review count",
} as const;
const extras = ["tier", "market", "rating", "reviews"] as const;
const location = ["city", "address", "state", "zip"] as const;

function compare(row: SmartRow, c?: Contact, p?: Prospect) {
  const conflicts = new Set<string>();
  const fields: string[] = [];
  const check = (key: keyof typeof labels, stored?: string | number, other?: string | number) => {
    const val = row[key];
    if (val === undefined) return;
    const equal = (prior: string | number) => key === "website"
      ? siteOf(String(prior)) === siteOf(String(val)) : same(String(prior), String(val));
    if ((stored !== undefined && !equal(stored)) || (other !== undefined && !equal(other))) conflicts.add(labels[key]);
    else if (stored === undefined) fields.push(labels[key]);
  };
  if (!c) fields.push(labels.company);
  check("phone", c?.phones?.find(x => x.number === row.phone)?.number ?? c?.phones?.[0]?.number, p?.phone);
  const savedEmail = c?.emails?.find(x => x.email.toLowerCase() === row.email) ?? c?.emails?.[0];
  check("email", savedEmail?.email, p?.email);
  if (row.email && (savedEmail?.marked || savedEmail?.verified === false || savedEmail?.nameMatch === false)) conflicts.add(labels.email);
  check("person", c?.person?.name, p?.contactName);
  check("title", c?.person?.title);
  check("research", c?.research?.answer);
  check("notes", p ? p.notes : c?.smartImport?.pendingNotes);
  check("website", c?.website, p?.website);
  for (const key of location) check(key, c?.mailing[key], key === "city" || key === "address" ? p?.[key] : undefined);
  for (const key of extras) check(key, p?.[key] ?? c?.smartImport?.[key]);
  return { fields, conflicts: [...conflicts] };
}

// Resolve each office independently and refuse ambiguous identities, including
// a phone from one company paired with an address from a different company.
async function planFor(ctx: QueryCtx, org: Org, row: SmartRow, screening: Screening, lists: List[]): Promise<Plan> {
  const stop = (message: string, action: "blocked" | "conflict" = "conflict"): Plan =>
    ({ row, check: { action, message, fields: [] } });
  const blocked = () => stop("Contact restrictions apply. This office will be skipped.", "blocked");
  const ambiguous = () => stop("Different accounts or offices match these details. Review the source.");
  const phone = row.phone, email = row.email;
  const name = smartName(row.company);
  const byPhone = (number: string) => ctx.db.query("prospects")
    .withIndex("by_phone", q => q.eq("organizationId", org).eq("phone", number)).unique();
  const restricted = (p: Prospect) => ["do_not_call", "wrong_number", "not_interested"].includes(p.status);
  if (phone && await onDoNotCall(ctx, phone, screening)) return blocked();
  if (email && await ctx.db.query("emailOptOuts")
    .withIndex("by_organization_and_email", q => q.eq("organizationId", org).eq("email", email)).first()) return blocked();
  const fromPhone = phone ? await byPhone(phone) : null;
  if (fromPhone && restricted(fromPhone)) return blocked();
  const fromMail = email ? await ctx.db.query("prospects")
    .withIndex("by_business_email", q => q.eq("organizationId", org).eq("email", email)).take(2) : [];
  if (fromMail.some(restricted)) return blocked();
  const matches = new Map<string, Contact>();
  const collect = (contacts: Contact[]) => {
    for (const c of contacts) if (c.key.startsWith("business:")) matches.set(c._id, c);
  };
  if (phone) collect(await ctx.db.query("outreachContacts")
    .withIndex("by_organization_and_key", q => q.eq("organizationId", org).eq("key", "business:" + phone)).take(2));
  if (email) collect(await ctx.db.query("outreachContacts")
    .withIndex("by_smart_email", q => q.eq("organizationId", org).eq("smartImport.email", email)).take(2));
  collect(await ctx.db.query("outreachContacts")
    .withIndex("by_smart_company", q => q.eq("organizationId", org).eq("smartImport.company", name)).take(2));
  // Prior CSVs have no Smart Import metadata.
  collect(await ctx.db.query("outreachContacts")
    .withIndex("by_business_name", q => q.eq("organizationId", org).eq("company", searchable(row.company))).take(8));
  const family = familyKey(searchable(row.company));
  if (family) {
    const peers = await ctx.db.query("outreachContacts")
      .withIndex("by_organization_and_family", q => q.eq("organizationId", org).eq("family", family)).take(26);
    if (peers.length > 25) return ambiguous();
    collect(peers.filter(peer => smartName(peer.company ?? peer.name) === name));
  }
  for (const p of [fromPhone, ...fromMail]) {
    if (!p) continue;
    const contact = p.contactId && await ctx.db.get(p.contactId);
    if (!contact || contact.organizationId !== org || contact.key !== "business:" + p.phone) return ambiguous();
    collect([contact]);
  }
  if (matches.size > 1) return ambiguous();
  const c = [...matches.values()][0] as Contact | undefined;
  const office = c && legacyPhone(c);
  const p = office ? (office === phone ? fromPhone : await byPhone(office)) ?? undefined : undefined;
  if (office && (!p || p.contactId !== c?._id)) return ambiguous();
  if (p && (restricted(p) || (p.phone !== phone && await onDoNotCall(ctx, p.phone, screening)))) return blocked();
  if (c && (c.status === "not_interested" || c.email?.state === "opted_out" ||
      c.phones?.some(line => !callOk(line)))) return blocked();
  const trade = p?.trade ?? c?.smartImport?.trade ?? row.trade;
  if (row.trade !== "other" && row.trade !== trade) return stop("The trade differs from the existing list.");
  const candidates = lists.filter(l => l.prospectTrade === trade);
  const list = candidates[0];
  if (candidates.length > 1 || (list && (list.definition.who !== "custom" || list.archivedAt || list.removing))) {
    return stop("Check the existing trade list before adding this office.");
  }
  if (c) {
    if (!list || !c.listIds.includes(list._id) || !c.company || smartName(p?.company ?? c.company) !== name) return ambiguous();
    if (phone && !p && c.emails?.length) {
      const saved = c.emails[0];
      if (saved.marked || saved.verified === false || saved.nameMatch === false ||
          await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email",
            q => q.eq("organizationId", org).eq("email", saved.email.toLowerCase())).first()) return blocked();
    }
    const member = await ctx.db.query("outreachMembers").withIndex("by_list_contact",
      q => q.eq("listId", list._id).eq("contactId", c._id)).first();
    if (member?.organizationId !== org) return ambiguous();
    // A company name by itself isn't enough to merge two branches.
    if (!(phone && (office === phone || c.phones?.some(n => n.number === phone))) &&
        !(email && (p?.email === email || c.emails?.some(e => e.email.toLowerCase() === email))) &&
        !(row.website && c.website && siteOf(row.website) === siteOf(c.website))) return ambiguous();
    if (c.email || c.afterLookup || c.unlock || !c.enrichment || c.researchQuestion ||
        Object.values(c.enrichment).some(cell => cell?.status === "running" || cell?.simulated) ||
        await ctx.db.query("outreachQueue").withIndex("by_contact", q => q.eq("contactId", c._id)).first()) {
      return stop("This office has active outreach or a lookup. Check it separately.");
    }
    const guide = prospectGuide(p?.notes ?? c.smartImport?.pendingNotes)?.ask?.split(", or ")[0];
    if (row.person && guide?.includes(", ") && (!same(guide.split(", ")[0], row.person) ||
        (row.title && !same(guide, row.person + ", " + row.title)))) {
      return stop("The name or title differs from the saved call guide.");
    }
  }
  const { fields, conflicts } = compare(row, c, p);
  if (conflicts.length) return stop("Different saved values in " + conflicts.join(", ") + ".");
  if (c && phone && !p && !fields.includes(labels.phone)) fields.push(labels.phone);
  const action = !c ? "add" : fields.length ? "fill" : "skip";
  const message = action === "add" ? "New company" : action === "fill" ? "Fill empty fields" : "Already saved";
  const rowKey = await sha256(JSON.stringify([org, row]));
  const version = await sha256(JSON.stringify([rowKey, c?._id, c?.updatedAt, p?._id, p?.updatedAt, p?.status]));
  return { row, rowKey, check: { action, fields, message, version }, c, p, list };
}

async function activeLists(ctx: QueryCtx, org: Org) {
  return ctx.db.query("outreachLists").withIndex("by_organization", q => q.eq("organizationId", org)).collect();
}

export async function reviewBusinesses(ctx: QueryCtx, org: Org, input: SmartRow[]) {
  const rows = validate(input);
  const screening = await listsState(ctx);
  const lists = await activeLists(ctx, org);
  return { screening, plans: await Promise.all(rows.map(r => planFor(ctx, org, r, screening, lists))) };
}

async function writeBusiness(ctx: MutationCtx, org: Org, tools: Tools, id: string, plan: Plan, listId: Id<"outreachLists">) {
  const { c, p, row, check } = plan;
  const at = nowIso();
  const added = !c;
  const has = (key: keyof typeof labels) => check.fields.includes(labels[key]);
  const prev = c?.smartImport;
  const trade = p?.trade ?? prev?.trade ?? row.trade;
  const name = row.company;
  const source = [row.origin || "Imported list", ...(row.sources ?? [])].join(" · ");
  const attribution = { fields: check.fields, origin: row.origin, sources: row.sources, emailKind: row.emailKind };
  const attrs = {
    tier: p?.tier ?? prev?.tier ?? row.tier, rating: p?.rating ?? prev?.rating ?? row.rating,
    reviews: p?.reviews ?? prev?.reviews ?? row.reviews, market: p?.market ?? prev?.market ?? row.market,
  };
  const website = p?.website ?? prev?.website ?? row.website ?? (c?.website && "https://" + c.website);
  const email = p?.email ?? c?.emails?.[0]?.email ?? row.email;
  const phone = p?.phone ?? row.phone;
  const smartImport = {
    id, added, at, by: tools.by, undo: added ? id : undefined, trade, ...attrs, website, email,
    version: check.version!, rowKey: plan.rowKey!, pendingNotes: phone ? undefined : prev?.pendingNotes ?? row.notes,
    company: smartName(name), evidence: [...(prev?.evidence ?? []), attribution],
  };
  const mailing = { ...c?.mailing };
  for (const key of location) if (has(key)) mailing[key] = row[key];
  const locked = { status: "locked" as const };
  const cells: NonNullable<Contact["enrichment"]> = { ...(c?.enrichment ?? { phone: locked, person: locked, email: locked, research: locked }) };
  const found = (field: keyof typeof cells, detail: string) => ({
    status: "found" as const, at, source: "csv", chargedCents: 0,
    tries: [...(cells[field]?.tries ?? []), { source: "csv", outcome: "hit" as const, note: detail + " · " + source }],
  });
  const person = has("person") ? { name: row.person!, title: row.title, source: "csv" }
    : has("title") && c?.person ? { ...c.person, title: row.title } : c?.person;
  if (has("person")) cells.person = found("person", "Decision maker");
  else if (has("title")) cells.person = { ...cells.person,
    tries: [...(cells.person.tries ?? []), { source: "csv", outcome: "hit", note: "Job title · " + source }] };
  const addPhone = has("phone") && !c?.phones?.length;
  if (addPhone) cells.phone = found("phone", "Work number");
  if (has("email")) cells.email = found("email", row.emailKind === "company" ? "Company inbox"
    : row.emailKind === "direct" ? "Published work address" : "Imported email");
  if (has("research")) cells.research = found("research", "Imported research");
  const fields = {
    key: phone ? "business:" + phone : "business:import:" + smartImport.company,
    smartImport, updatedAt: at, enrichment: cells, mailing,
    ...(person ? { person } : {}),
    ...(has("website") ? { website: siteOf(row.website) } : {}),
    ...(addPhone ? { phones: [{ number: phone!, type: "unknown" as const, line: "work" as const, source: "csv" }] } : {}),
    ...(has("email") ? { emails: [{ email: row.email!, source: "csv" }] } : {}),
    ...(has("research") ? { research: {
      question: row.origin ? "Research from " + row.origin : "Imported research", answer: row.research!, at,
      sources: (row.sources ?? []).map(url => ({ title: new URL(url).hostname, url })),
    } } : {}),
  };
  let contactId: Id<"outreachContacts">;
  if (c) {
    contactId = c._id;
    await ctx.db.patch(contactId, { ...fields, ...filing({ ...c, ...fields }) });
  } else {
    const contact = { name, company: name, listIds: [listId], ...fields };
    contactId = await ctx.db.insert("outreachContacts", {
      organizationId: org, ...contact, ...filing(contact), createdAt: at, status: "new",
      properties: 0, totalValueCents: 0, kinds: ["custom"], why: whyCall(row),
    });
    await ctx.db.insert("outreachMembers", { organizationId: org, listId, contactId });
    const list = (await ctx.db.get(listId))!;
    await ctx.db.patch(listId, { rowCount: list.rowCount + 1, total: (list.total ?? list.rowCount) + 1 });
  }
  if (!phone) return;
  if (p) {
    const patch: Partial<Prospect> = {};
    for (const key of ["email", "notes", "website", "city", "address", ...extras] as const) {
      if (has(key) && p[key] === undefined) Object.assign(patch, { [key]: row[key] });
    }
    await ctx.db.patch(p._id, { ...patch, updatedAt: at, smartFilled: true });
  } else {
    // A phone-less business moves onto Calls only when a real office
    // number is explicitly supplied. The Outreach contact keeps its ID.
    await ctx.db.insert("prospects", {
      organizationId: org, importId: id, contactId, company: row.company, phone, trade, ...attrs,
      email, website, city: mailing.city, address: mailing.address, notes: prev?.pendingNotes ?? row.notes,
      status: "to_call", place: freshPlace(attrs), createdBy: tools.by, createdAt: at, updatedAt: at,
    });
    await tools.count(trade, 1);
  }
}

export async function saveBusinesses(ctx: MutationCtx, org: Org, tools: Tools, id: string, rows: SmartRow[], checks: SmartCheck[]) {
  if (!/^smart-[a-zA-Z0-9_-]{8,50}$/.test(id) || checks.length !== rows.length) fail("INVALID", "Check the import.");
  const { plans, screening } = await reviewBusinesses(ctx, org, rows);
  const replay = (plan: Plan, expected: SmartCheck) => {
    const receipt = plan.c?.smartImport;
    if (!receipt || receipt.id !== id || receipt.by !== tools.by || plan.check.action !== "skip" ||
        receipt.rowKey !== plan.rowKey || receipt.version !== expected.version ||
        receipt.added !== (expected.action === "add")) return false;
    const last = receipt.evidence.at(-1);
    return last && last.origin === plan.row.origin && last.emailKind === plan.row.emailKind &&
      JSON.stringify(last.sources) === JSON.stringify(plan.row.sources) &&
      JSON.stringify(last.fields) === JSON.stringify(expected.fields);
  };
  // Recheck the selected rows in the write transaction. Never turn a stale
  // "add" into an update or let a new gap change an approved fill.
  for (const [i, plan] of plans.entries()) {
    if (replay(plan, checks[i])) continue;
    if (plan.c?.smartImport?.id === id || plan.check.action !== checks[i].action ||
        plan.check.version !== checks[i].version || JSON.stringify(plan.check.fields) !== JSON.stringify(checks[i].fields)) changed();
  }
  await roomFor(ctx, org, plans.filter(plan => plan.check.action === "add").length);
  const listIds = new Map<string, Id<"outreachLists">>();
  for (const plan of plans) {
    if (plan.check.action === "skip") continue;
    const trade = plan.p?.trade ?? plan.c?.smartImport?.trade ?? plan.row.trade;
    const listId = plan.list?._id ?? listIds.get(trade) ?? await tools.createList(trade);
    listIds.set(trade, listId);
    await writeBusiness(ctx, org, tools, id, plan, listId);
  }
  // Read both projections after writing. A failure rolls back the whole chunk.
  const lists = await activeLists(ctx, org);
  for (const [i, plan] of plans.entries()) {
    const saved = await planFor(ctx, org, plan.row, screening, lists);
    if (!replay(saved, checks[i])) changed();
    const { c, p, row } = saved;
    if (!c || (row.phone && (!p || p.contactId !== c._id || p.phone !== row.phone))) changed();
    for (const key of ["phone", "email", "person", "research"] as const) {
      if (checks[i].fields.includes(labels[key]) && c?.enrichment?.[key]?.status !== "found") changed();
    }
    if (p && row.phone) {
      for (const k of ["notes", "email"] as const) {
        if (checks[i].fields.includes(labels[k]) && p[k] !== row[k]) changed();
      }
    }
  }
  const added = checks.filter(c => c.action === "add").length;
  return { added, filled: rows.length - added, verified: rows.length };
}

// Undo only untouched businesses created by this import. Existing contacts
// filled from this file, subsequent lookups and staff changes are preserved.
export async function undoBusinesses(ctx: MutationCtx, org: Org, id: string, tools: Tools) {
  const contacts = await ctx.db.query("outreachContacts")
    .withIndex("by_smart_undo", q => q.eq("organizationId", org).eq("smartImport.undo", id)).take(SMART_CHUNK);
  let removed = 0;
  for (const c of contacts) {
    const receipt = c.smartImport!;
    if (receipt.by !== tools.by) fail("FORBIDDEN", "Only the importer can undo this list.");
    const phone = legacyPhone(c);
    const p = phone ? await ctx.db.query("prospects")
      .withIndex("by_phone", q => q.eq("organizationId", org).eq("phone", phone)).unique() : null;
    const list = c.listIds.length === 1 ? await ctx.db.get(c.listIds[0]) : null;
    if (!receipt.added || c.updatedAt !== receipt.at || c.email || c.leadId || c.clientId || c.status !== "new" ||
        !list || list.organizationId !== org || list.prospectTrade !== receipt.trade || list.removing || list.archivedAt ||
        (phone && (!p || p.contactId !== c._id || p.importId !== id || p.status !== "to_call" || p.lastCalledAt || p.webbDealId || p.updatedAt !== receipt.at)) ||
        await ctx.db.query("outreachQueue").withIndex("by_contact", q => q.eq("contactId", c._id)).first()) {
      await ctx.db.patch(c._id, { smartImport: { ...receipt, undo: undefined } });
      continue;
    }
    if (p) {
      await ctx.db.delete(p._id);
      await tools.count(p.trade, -1);
    }
    await dropOwner(ctx, c._id);
    if (list.rowCount <= 1) await ctx.db.delete(list._id);
    else await ctx.db.patch(list._id, { rowCount: list.rowCount - 1, total: (list.total ?? list.rowCount) - 1 });
    removed++;
  }
  return { removed, more: contacts.length === SMART_CHUNK };
}
