// Motivated sellers: public records that say an owner may want to sell (Midland's code violations, dilapidated
// buildings, demolition orders and stalled permits; the foreclosure auction; court and tax lists staff upload), plus
// what the roll says about the owner (absentee, out of state, owned 20+ years, landlord, an estate or heirs on the
// deed, the district's mail returned, the homestead dropped, over 65 and owned 15+ years), stacked per home and
// scored (lib/signals.ts). Midland and Ector (Odessa) homes are scored. Read daily from the city's ArcGIS and weekly
// from the rolls; staff filter and export them in Ops, and Outreach lists the owners as "Likely to sell".
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { fail, nowIso, requireStaff } from "./lib/access";
import { foreclosuresOn } from "./lib/foreclosuresAt";
import { syncContactSignals } from "./lib/contactSignals";
import { MIDLAND_PARCELS, addressKey, isLandUse, isResidentialUse, looseKey, ownerName } from "./lib/parcels";
import { OFFICES } from "./lib/recordOffices";
import { recordKind } from "./schema";
import { ownerKey, ownersSource } from "./lib/outreach";
import { WHOLESALE, WHOLESALE_KEYS, wholesaleFacet } from "./lib/wholesale";
import { mostGone } from "./mcadSync";
import { centralToday, nextAuction } from "./lib/foreclosures";
import { MIDLAND, isOccupancy } from "./lib/permits";
import {
  LANDLORD_HOMES,
  LISTS,
  RECORD_YEARS,
  LIST_KEYS,
  RECORD_KINDS,
  SELLER_COUNTIES,
  isSellerCounty,
  nameOrders,
  readRecordFile,
  type RecordLine,
  type RecordKind,
  SIGNALS_SOURCE,
  SIGNALS_VERSION,
  SIGNAL_LAYERS,
  codeCaseSignals,
  demolitionSignals,
  dilapidatedSignals,
  stackFor,
  stalledPermitSignal,
  type SignalRow,
} from "./lib/signals";

const DAY_MS = 24 * 60 * 60 * 1000;
const COUNTY = MIDLAND_PARCELS.county;
/** After the first full read, code cases are read back this far each day, so status changes are caught. */
const RECENT_DAYS = 180;

const signalRow = v.object({
  sourceId: v.string(),
  kind: v.union(v.literal("code_violation"), v.literal("dilapidated"), v.literal("demolition"), v.literal("stalled_permit")),
  address: v.string(),
  detail: v.string(),
  status: v.optional(v.string()),
  caseNumber: v.optional(v.string()),
  date: v.string(),
});

const title = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

/** The home an address is, when it's exactly one home on the roll. */
async function matchParcel(ctx: MutationCtx, address: string, county: string = COUNTY): Promise<Id<"parcels"> | undefined> {
  const key = addressKey(address);
  const exact = await ctx.db
    .query("parcels")
    .withIndex("by_county_and_address_key", (q) => q.eq("county", county).eq("addressKey", key))
    .take(2);
  if (exact.length === 1) return exact[0]._id;
  if (exact.length > 1) return undefined;
  const loose = await ctx.db
    .query("parcels")
    .withIndex("by_county_and_loose_key", (q) => q.eq("county", county).eq("looseKey", looseKey(address)))
    .take(2);
  return loose.length === 1 ? loose[0]._id : undefined;
}

type Candidate = { parcelId: Id<"parcels">; address: string; owner: string; useCode: string; valueCents?: number };
/** Where a record goes: the properties it's about, or the ones it might be about, for staff to pick from. */
type Placed = { ids: Id<"parcels">[]; candidates: Candidate[] };
const NOWHERE: Placed = { ids: [], candidates: [] };
/** The most properties one name puts on a list, and the most a person is asked to choose from. */
const NAME_MAX = 40;
const CANDIDATES_MAX = 8;
const candidate = (p: Doc<"parcels">): Candidate => ({ parcelId: p._id, address: title(p.siteAddress), owner: ownerName(p.owner), useCode: p.useCode, valueCents: p.marketValueCents });

/** Whether a parcel's owner is this person, as written or the roll's way round. */
const ownedBy = (p: Doc<"parcels">, name: string) => nameOrders(name).some((n) => ownerKey(n) === ownerKey(p.owner));

/**
 * Everything a person's name is on in the county, for a record with no address (a probate or divorce case): all of it
 * when the name has one mailing address on the roll. The same name at several addresses may be several people, and a
 * name that only starts the same ("SMITH JOHN" for "SMITH JOHN EST") may be someone else: those are asked about.
 */
async function placeByOwner(ctx: QueryCtx, name: string, county: string): Promise<Placed> {
  const close: Doc<"parcels">[] = [];
  for (const order of nameOrders(name)) {
    const key = ownerKey(order);
    if (!key) continue;
    const found = (
      await ctx.db
        .query("parcels")
        .withIndex("by_county_and_owner_key", (q) => q.eq("county", county).gte("ownerKey", `${key}|`).lt("ownerKey", `${key}|\uffff`))
        .take(NAME_MAX)
    ).filter((p) => !p.retiredAt);
    if (found.length && new Set(found.map((p) => p.ownerKey)).size === 1) return { ids: found.map((p) => p._id), candidates: [] };
    if (found.length) {
      close.push(...found);
      continue;
    }
    // Two words at least: "SMITH" alone would offer every Smith.
    if (!key.includes(" ")) continue;
    close.push(...(await ctx.db.query("parcels").withIndex("by_county_and_owner_key", (q) => q.eq("county", county).gte("ownerKey", `${key} `).lt("ownerKey", `${key} \uffff`)).take(CANDIDATES_MAX)).filter((p) => !p.retiredAt));
  }
  return { ids: [], candidates: [...new Map(close.map((p) => [p._id, candidate(p)])).values()].slice(0, CANDIDATES_MAX) };
}

/** The parcels at an address: the exact one, else any with the same address once directions and suffixes are dropped. */
async function parcelsAtAddress(ctx: QueryCtx, address: string, county: string): Promise<Doc<"parcels">[]> {
  const key = addressKey(address);
  if (!key) return [];
  const exact = (await ctx.db.query("parcels").withIndex("by_county_and_address_key", (q) => q.eq("county", county).eq("addressKey", key)).take(CANDIDATES_MAX + 1)).filter((p) => !p.retiredAt);
  if (exact.length) return exact;
  return (await ctx.db.query("parcels").withIndex("by_county_and_loose_key", (q) => q.eq("county", county).eq("looseKey", looseKey(address))).take(CANDIDATES_MAX + 1)).filter((p) => !p.retiredAt);
}

/**
 * The parcel a tax account number is: the district's own property number, as both the tax office and the roll may have
 * it. Offices number accounts their own way too, so it only counts when the address or the owner agrees.
 */
async function parcelByAccount(ctx: QueryCtx, r: RecordLine, county: string): Promise<Doc<"parcels"> | undefined> {
  const account = r.caseNumber?.trim().toUpperCase();
  if (!account || (!r.address && !r.owner)) return undefined;
  const ids = county === COUNTY ? [account, ...(/^R?\d{1,9}$/.test(account) ? [`R${account.replace(/^R/, "").padStart(9, "0")}`] : [])] : [`${county}:${account}`];
  for (const cadId of new Set(ids)) {
    const p = await ctx.db.query("parcels").withIndex("by_cad_id", (q) => q.eq("cadId", cadId)).first();
    if (!p || p.retiredAt || p.county !== county) continue;
    if ((r.address && looseKey(r.address) === looseKey(p.siteAddress)) || (r.owner && ownedBy(p, r.owner))) return p;
  }
  return undefined;
}

// The direct MCAD feed names the exact account. Never carry its balance to another
// property by name, a previous manual placement, or an address with a different owner.
async function directHome(ctx: QueryCtx, row: RecordLine): Promise<Placed & { site?: string }> {
  const p = await parcelByAccount(ctx, row, "Midland");
  if (!p || !(isResidentialUse(p.useCode) || isLandUse(p.useCode)) || p.cadId !== row.caseNumber) return NOWHERE;
  if (row.owner && !ownedBy(p, row.owner)) return NOWHERE;
  if (!row.owner && (!row.address || addressKey(row.address) !== addressKey(p.siteAddress))) return NOWHERE;
  if (p.deedDate && row.date && p.deedDate > row.date) return NOWHERE;
  const existing = await ctx.db.query("sellerRecords").withIndex("by_parcel", q => q.eq("parcelId", p._id)).collect();
  if (existing.some(x => x.source === "cad" && x.kind === "tax_delinquent" &&
      (x.caseNumber?.toUpperCase() !== row.caseNumber || !row.date || newerBalance(x, row.date, row.owedCents)))) return NOWHERE;
  return { ids: [p._id], candidates: [], site: p.siteAddress };
}

/** The day a district record's amount was owed. One that came without a date was only stamped with the day it was loaded. */
const balanceDate = (r: Doc<"sellerRecords">) => r.asOf ?? (r.mcadOwnerKey !== undefined ? r.date : undefined);
/** Newer than a file of this day, as far as anyone can tell. Loaded since with the same amount, it is that file's. */
function newerBalance(r: Doc<"sellerRecords">, fileDate: string, owedCents: number | undefined) {
  const at = balanceDate(r);
  return at ? at > fileDate : r.date > fileDate && r.owedCents !== owedCents;
}

function stillMatches(r: Doc<"sellerRecords">, p: Doc<"parcels"> | null) {
  return r.mcadOwnerKey === undefined || !!(p && !p.retiredAt && (isResidentialUse(p.useCode) || isLandUse(p.useCode)) && p.cadId === r.caseNumber &&
    r.mcadOwnerKey === ownerKey(p.owner) && (!p.deedDate || p.deedDate <= r.date));
}

const ONE_PROPERTY: ReadonlySet<RecordKind> = new Set(["tax_delinquent", "tax_suit", "fire", "unsafe_building"]);

/** Which properties an uploaded row is about: by account, then address, then the owner's name. */
async function place(ctx: QueryCtx, r: RecordLine, county: string, kind: RecordKind): Promise<Placed> {
  if (kind === "tax_delinquent") {
    const p = await parcelByAccount(ctx, r, county);
    if (p) return { ids: [p._id], candidates: [] };
  }
  if (r.address) {
    const at = await parcelsAtAddress(ctx, r.address, county);
    // A debt is the person's: the address beside it can be a home they rent, whose owner owes nothing.
    const here = kind === "lien" && r.owner ? at.filter((p) => ownedBy(p, r.owner!)) : at;
    if (here.length === 1) return { ids: [here[0]._id], candidates: [] };
    // Several accounts at one address (a duplex, a split lot): the one under the owner's name.
    const theirs = r.owner ? here.filter((p) => ownedBy(p, r.owner!)) : [];
    if (theirs.length === 1) return { ids: [theirs[0]._id], candidates: [] };
    if (here.length) return { ids: [], candidates: (theirs.length ? theirs : here).slice(0, CANDIDATES_MAX).map(candidate) };
  }
  if (!r.owner) return NOWHERE;
  const named = await placeByOwner(ctx, r.owner, county);
  // These are about the property at that address, not whatever else its owner has: asked about, never assumed.
  if (!ONE_PROPERTY.has(kind) || !r.address || !named.ids.length) return named;
  const docs = await Promise.all(named.ids.slice(0, CANDIDATES_MAX).map((id) => ctx.db.get(id)));
  return { ids: [], candidates: docs.flatMap((p) => (p ? [candidate(p)] : [])) };
}

/** Adds new signals and updates changed ones, by source id. Returns the homes whose lists may have changed. */
export const upsert = internalMutation({
  args: { rows: v.array(signalRow) },
  handler: async (ctx, { rows }) => {
    const touched = new Set<Id<"parcels">>();
    let added = 0;
    let updated = 0;
    const now = nowIso();
    for (const row of rows) {
      const existing = await ctx.db
        .query("signals")
        .withIndex("by_source_id", (q) => q.eq("sourceId", row.sourceId))
        .first();
      const parcelId = existing?.parcelId ?? (await matchParcel(ctx, row.address));
      if (!existing) {
        await ctx.db.insert("signals", { county: COUNTY, parcelId, ...row, importedAt: now });
        added++;
      } else if (existing.status !== row.status || existing.detail !== row.detail || existing.parcelId !== parcelId) {
        await ctx.db.patch(existing._id, { ...row, parcelId, importedAt: now });
        updated++;
      } else continue;
      if (parcelId) touched.add(parcelId);
    }
    // The owners on Outreach lists at these homes show the new record at once.
    await syncContactSignals(ctx, touched);
    return { added, updated, touched: [...touched] };
  },
});

/** Stored permits that stopped (stop work, expired, no more work, denied), as signals. */
export const stalledPermits = internalQuery({
  args: {},
  handler: async (ctx) =>
    (
      await ctx.db
        .query("permits")
        .withIndex("by_county_and_applied", (q) => q.eq("county", MIDLAND.county))
        .take(20000)
    )
      // A certificate of occupancy that lapsed is not work that stopped.
      .filter((p) => !isOccupancy(p))
      .map(stalledPermitSignal)
      .filter((s): s is SignalRow => s !== null),
});

/** ArcGIS wants dates as DATE 'yyyy-mm-dd hh:mm:ss' (UTC). */
const arcDate = (ms: number) => `DATE '${new Date(ms).toISOString().slice(0, 19).replace("T", " ")}'`;

const PAGE = 2000;

/** One page of a layer, from `offset`. */
async function readPage(layer: string, where: string, offset: number, label: string) {
  const params = new URLSearchParams({
    where,
    outFields: "*",
    orderByFields: "OBJECTID ASC",
    resultOffset: String(offset),
    resultRecordCount: String(PAGE),
    returnGeometry: "false",
    f: "json",
  });
  const response = await fetch(`${layer}/query?${params}`);
  if (!response.ok) throw new Error(`Midland ${label}: HTTP ${response.status}`);
  const body = (await response.json()) as { error?: { message?: string }; features?: Array<{ attributes?: Record<string, unknown> }>; exceededTransferLimit?: boolean };
  if (body.error) throw new Error(`Midland ${label}: ${body.error.message ?? "the service returned an error"}`);
  const features = body.features ?? [];
  return { features, more: Boolean(body.exceededTransferLimit) && features.length > 0 };
}

const tally = v.object({ fetched: v.number(), added: v.number(), updated: v.number(), homes: v.number() });
type Tally = { fetched: number; added: number; updated: number; homes: number };

/** Saves signals and restacks the homes they touched. */
async function save(ctx: ActionCtx, rows: SignalRow[], t: Tally): Promise<Tally> {
  const out = { ...t, fetched: t.fetched + rows.length };
  const touched = new Set<Id<"parcels">>();
  for (let i = 0; i < rows.length; i += 400) {
    const r: { added: number; updated: number; touched: Id<"parcels">[] } = await ctx.runMutation(internal.signals.upsert, { rows: rows.slice(i, i + 400) });
    out.added += r.added;
    out.updated += r.updated;
    for (const id of r.touched) touched.add(id);
  }
  const ids = [...touched];
  for (let i = 0; i < ids.length; i += 200) await ctx.runMutation(internal.signals.recomputeParcels, { ids: ids.slice(i, i + 200) });
  out.homes += ids.length;
  return out;
}

/**
 * One step of a sync: a page of code cases, then the next step is scheduled,
 * so no single run is long (the first read is 47,000+ cases). After the last
 * page: dilapidated buildings, demolition orders and stalled permits, the
 * list counts, and the record of how it went.
 */
export const syncStep = internalAction({
  args: { full: v.boolean(), offset: v.number(), tally },
  handler: async (ctx, { full, offset, tally: t }) => {
    let error: string | undefined;
    try {
      const where = full ? "1=1" : `CREATED_DATE >= ${arcDate(Date.now() - RECENT_DAYS * DAY_MS)}`;
      const page = await readPage(SIGNAL_LAYERS.codeCases, where, offset, "code cases");
      t = await save(ctx, codeCaseSignals(page.features), t);
      if (page.more) {
        await ctx.scheduler.runAfter(0, internal.signals.syncStep, { full, offset: offset + page.features.length, tally: t });
        return;
      }
      t = await save(ctx, dilapidatedSignals((await readPage(SIGNAL_LAYERS.dilapidated, "1=1", 0, "dilapidated buildings")).features), t);
      t = await save(ctx, demolitionSignals((await readPage(SIGNAL_LAYERS.demolition, "1=1", 0, "demolition orders")).features), t);
      t = await save(ctx, await ctx.runQuery(internal.signals.stalledPermits, {}), t);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    await refreshCounts(ctx);
    const state = await ctx.runQuery(internal.permits.sourceState, { source: SIGNALS_SOURCE });
    await ctx.runMutation(internal.permits.recordSync, {
      source: SIGNALS_SOURCE,
      fetched: t.fetched,
      added: t.added,
      updated: t.updated,
      error,
      // Only a clean full pass counts as having read everything with this version.
      fieldsVersion: !error && full ? SIGNALS_VERSION : state?.fieldsVersion,
    });
  },
});

/** Starts a sync: everything the first time (or after SIGNALS_VERSION changes), then the recent code cases. */
async function startSync(ctx: ActionCtx): Promise<{ started: true; full: boolean }> {
  const state = await ctx.runQuery(internal.permits.sourceState, { source: SIGNALS_SOURCE });
  const full = !state?.syncedAt || state.fieldsVersion !== SIGNALS_VERSION;
  await ctx.scheduler.runAfter(0, internal.signals.syncStep, { full, offset: 0, tally: { fetched: 0, added: 0, updated: 0, homes: 0 } });
  return { started: true as const, full };
}

/**
 * The daily sync, also started by the deploy with ifStale, which skips it
 * when a clean run happened in the last day. It returns once started; the
 * steps run on their own.
 */
export const syncMidland = internalAction({
  args: { ifStale: v.optional(v.boolean()) },
  handler: async (ctx, { ifStale }) => {
    if (ifStale) {
      const last = await ctx.runQuery(internal.permits.sourceState, { source: SIGNALS_SOURCE });
      const fresh = last && !last.error && last.fieldsVersion === SIGNALS_VERSION && Date.now() - Date.parse(last.syncedAt) < DAY_MS;
      if (fresh) return { skipped: true as const };
    }
    return await startSync(ctx);
  },
});

/** "Sync now" on the Sellers tab. */
export const syncNow = action({
  args: {},
  handler: async (ctx) => {
    await ctx.runQuery(internal.permits.assertStaff, {});
    return await startSync(ctx);
  },
});

// ---- Stacking ----

/** Works out one home's lists and score and stores them, only writing when something changed. */
async function restack(ctx: MutationCtx, parcel: Doc<"parcels">, now: number) {
  // Only homes are motivated-seller leads: an apartment or commercial building on the roll is never stacked, nor a
  // home in a county that isn't scored, nor one the roll no longer has.
  if (!isResidentialUse(parcel.useCode) || !isSellerCounty(parcel.county) || parcel.retiredAt) {
    const stale = await ctx.db.query("distress").withIndex("by_parcel", (q) => q.eq("parcelId", parcel._id)).first();
    if (stale) await ctx.db.delete(stale._id);
    for (const l of await ctx.db.query("distressLists").withIndex("by_parcel", (q) => q.eq("parcelId", parcel._id)).collect()) await ctx.db.delete(l._id);
    return;
  }
  const city = await ctx.db
    .query("signals")
    .withIndex("by_parcel", (q) => q.eq("parcelId", parcel._id))
    .collect();
  const records = await ctx.db
    .query("sellerRecords")
    .withIndex("by_parcel", (q) => q.eq("parcelId", parcel._id))
    .collect();
  const signals = [...city, ...records.filter(r => stillMatches(r, parcel)).map((r) => ({ kind: r.kind, detail: r.detail ?? "", caseNumber: r.caseNumber, date: r.date, sourceId: r.sourceId }))];
  const today = new Date(now).toISOString().slice(0, 10);
  const preForeclosure = (await foreclosuresOn(ctx, parcel)).some((f) => f.status === "posted" && f.saleDate >= today);
  const landlord = await isLandlord(ctx, parcel);
  const stack = stackFor(parcel, signals, { preForeclosure, landlord }, now);
  const existing = await ctx.db
    .query("distress")
    .withIndex("by_parcel", (q) => q.eq("parcelId", parcel._id))
    .first();
  const oldLists = existing
    ? await ctx.db
        .query("distressLists")
        .withIndex("by_parcel", (q) => q.eq("parcelId", parcel._id))
        .collect()
    : [];
  if (stack.lists.length === 0) {
    if (existing) await ctx.db.delete(existing._id);
    for (const l of oldLists) await ctx.db.delete(l._id);
    return;
  }
  const same =
    existing &&
    existing.score === stack.score &&
    existing.codeCases === stack.codeCases &&
    existing.seriousCases === stack.seriousCases &&
    existing.lastSignalAt === stack.lastSignalAt &&
    existing.lists.join(",") === stack.lists.join(",");
  if (same) return;
  const row = { county: parcel.county, parcelId: parcel._id, ...stack, updatedAt: new Date(now).toISOString() };
  if (existing) await ctx.db.replace(existing._id, row);
  else await ctx.db.insert("distress", row);
  for (const l of oldLists) await ctx.db.delete(l._id);
  for (const list of stack.lists) await ctx.db.insert("distressLists", { county: parcel.county, parcelId: parcel._id, list, score: stack.score });
}

/**
 * The owner has LANDLORD_HOMES or more homes in the county. Midland's are counted on the city's layer each week
 * (parcels.ts pullLandlords); elsewhere they're counted here, on the owner's filed parcels.
 */
async function isLandlord(ctx: MutationCtx, parcel: Doc<"parcels">): Promise<boolean> {
  if (parcel.county === COUNTY)
    return Boolean(
      await ctx.db
        .query("landlords")
        .withIndex("by_county_and_owner", (q) => q.eq("county", parcel.county).eq("owner", parcel.owner))
        .first(),
    );
  if (!parcel.ownerKey) return false;
  const theirs = await ctx.db
    .query("parcels")
    .withIndex("by_county_and_owner_key", (q) => q.eq("county", parcel.county).eq("ownerKey", parcel.ownerKey!))
    // Enough to find five homes among an owner's land and buildings, without reading a big landlord's every parcel
    // for each of their homes (a page of those is what stopped a rescore before).
    .take(LANDLORD_HOMES * 4);
  return theirs.filter((p) => isResidentialUse(p.useCode) && !p.retiredAt).length >= LANDLORD_HOMES;
}

/** Restacks some homes (the ones a sync or the auction list touched). */
export const recomputeParcels = internalMutation({
  args: { ids: v.array(v.id("parcels")) },
  handler: async (ctx, { ids }) => {
    const now = Date.now();
    for (const id of ids) {
      const parcel = await ctx.db.get(id);
      if (parcel) await restack(ctx, parcel, now);
    }
  },
});

/**
 * Restacks every home, a page at a time, then recounts the lists. Runs after each weekly roll read: one county's
 * homes when `county` is given (Ector's read), every parcel otherwise (which also clears any home no longer scored).
 */
export const recomputePage = internalMutation({
  args: { cursor: v.optional(v.string()), county: v.optional(v.string()) },
  handler: async (ctx, { cursor, county }) => {
    const parcels = county
      ? ctx.db.query("parcels").withIndex("by_county_and_address_key", (q) => q.eq("county", county))
      : ctx.db.query("parcels");
    // 100 a page: each home reads its records, and in Odessa its owner's other parcels.
    const page = await parcels.paginate({ cursor: cursor ?? null, numItems: 100 });
    const now = Date.now();
    for (const parcel of page.page) await restack(ctx, parcel, now);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.signals.recomputePage, { cursor: page.continueCursor, ...(county ? { county } : {}) });
    else {
      await ctx.scheduler.runAfter(0, internal.signals.recount, {});
      // Outreach's likely-to-sell list is built from these scores: its owners are regrouped once they're in.
      for (const c of county ? [county] : SELLER_COUNTIES) if (isSellerCounty(c)) await ctx.scheduler.runAfter(0, internal.outreachRebuild.rebuild, { county: c as "Midland" | "Ector" });
    }
  },
});

export const countPage = internalQuery({
  args: { cursor: v.optional(v.string()), county: v.optional(v.string()) },
  handler: async (ctx, { cursor, county = COUNTY }) => {
    const page = await ctx.db
      .query("distress")
      .withIndex("by_county_and_score", (q) => q.eq("county", county))
      .paginate({ cursor: cursor ?? null, numItems: 4000 });
    const counts: Record<string, number> = {};
    let stacked = 0;
    for (const d of page.page) {
      for (const l of d.lists) counts[l] = (counts[l] ?? 0) + 1;
      if (d.lists.length >= 2) stacked++;
    }
    return { counts, stacked, total: page.page.length, isDone: page.isDone, cursor: page.continueCursor };
  },
});

export const saveCounts = internalMutation({
  args: { counts: v.record(v.string(), v.number()), stacked: v.number(), total: v.number(), county: v.optional(v.string()) },
  handler: async (ctx, { county = COUNTY, ...args }) => {
    const existing = await ctx.db
      .query("sellerCounts")
      .withIndex("by_county", (q) => q.eq("county", county))
      .first();
    const row = { county, ...args, updatedAt: nowIso() };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("sellerCounts", row);
  },
});

/** How many homes are on each list in each scored county, read page by page. */
async function refreshCounts(ctx: ActionCtx) {
  for (const county of SELLER_COUNTIES) {
    const counts: Record<string, number> = {};
    let stacked = 0;
    let total = 0;
    let cursor: string | undefined;
    for (;;) {
      const page: { counts: Record<string, number>; stacked: number; total: number; isDone: boolean; cursor: string } = await ctx.runQuery(internal.signals.countPage, { cursor, county });
      for (const [k, n] of Object.entries(page.counts)) counts[k] = (counts[k] ?? 0) + n;
      stacked += page.stacked;
      total += page.total;
      if (page.isDone) break;
      cursor = page.cursor;
    }
    await ctx.runMutation(internal.signals.saveCounts, { counts, stacked, total, county });
  }
}

export const recount = internalAction({
  args: {},
  handler: async (ctx) => await refreshCounts(ctx),
});

/**
 * A county's list counts and its top-scored homes, for checking a rescore from the command line
 * (`npx convex run signals:peek '{"county":"Ector"}'`). Reads only.
 */
export const peek = internalQuery({
  args: { county: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, { county, limit }) => {
    const summary = await ctx.db.query("sellerCounts").withIndex("by_county", (q) => q.eq("county", county)).first();
    const top = await ctx.db
      .query("distress")
      .withIndex("by_county_and_score", (q) => q.eq("county", county))
      .order("desc")
      .take(Math.min(limit ?? 15, 50));
    const homes = [];
    for (const d of top) {
      const p = await ctx.db.get(d.parcelId);
      if (p) homes.push({ address: p.siteAddress, owner: p.owner, score: d.score, lists: d.lists, homestead: p.homestead, over65: p.over65, deedDate: p.deedDate });
    }
    return { counts: summary?.counts ?? {}, stacked: summary?.stacked, total: summary?.total, homes };
  },
});

// ---- For Ops ----

const MAX_ROWS = 500;
const SCAN = 2000;
const EXPORT_PAGE = 400;

/** The lists asked for, keeping only real list keys. */
const knownLists = (lists?: string[]) => (lists ?? []).filter((l): l is (typeof LIST_KEYS)[number] => (LIST_KEYS as string[]).includes(l));

/** One home as the Sellers tab and the CSV show it: the stack joined to the roll. */
async function homeRow(ctx: QueryCtx, d: Doc<"distress">) {
  const p = await ctx.db.get(d.parcelId);
  if (!p) return null;
  return {
    parcelId: p._id,
    address: title(p.siteAddress),
    owner: ownerName(p.owner),
    owner2: p.owner2 ? ownerName(p.owner2) : undefined,
    mailing: p.mailing,
    lists: d.lists,
    score: d.score,
    codeCases: d.codeCases,
    seriousCases: d.seriousCases,
    lastSignalAt: d.lastSignalAt,
    marketValueCents: p.marketValueCents,
    deedDate: p.deedDate,
  };
}

/**
 * Homes on every chosen list (and on at least minLists lists), highest
 * score first, with the owner and mailing address for direct mail. Reads the
 * rarest chosen list by score, so a small list isn't crowded out.
 */
export const sellers = query({
  args: { lists: v.optional(v.array(v.string())), minLists: v.optional(v.number()), limit: v.optional(v.number()), county: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireStaff(ctx);
    const COUNTY = args.county && isSellerCounty(args.county) ? args.county : MIDLAND_PARCELS.county;
    const summary = await ctx.db
      .query("sellerCounts")
      .withIndex("by_county", (q) => q.eq("county", COUNTY))
      .first();
    const counts = summary?.counts ?? {};
    const wanted = knownLists(args.lists);
    const minLists = Math.max(1, args.minLists ?? 1);
    const limit = Math.min(MAX_ROWS, Math.max(1, args.limit ?? 200));
    const ok = (d: Doc<"distress">) => d.lists.length >= minLists && wanted.every((l) => d.lists.includes(l));

    const picked: Doc<"distress">[] = [];
    let scanned = 0;
    if (wanted.length) {
      const rarest = [...wanted].sort((a, b) => (counts[a] ?? 0) - (counts[b] ?? 0))[0];
      const rows = await ctx.db
        .query("distressLists")
        .withIndex("by_list_and_score", (q) => q.eq("county", COUNTY).eq("list", rarest))
        .order("desc")
        .take(SCAN);
      scanned = rows.length;
      for (const r of rows) {
        if (picked.length >= limit) break;
        const d = await ctx.db
          .query("distress")
          .withIndex("by_parcel", (q) => q.eq("parcelId", r.parcelId))
          .first();
        if (d && ok(d)) picked.push(d);
      }
    } else {
      const rows = await ctx.db
        .query("distress")
        .withIndex("by_county_and_score", (q) => q.eq("county", COUNTY))
        .order("desc")
        .take(SCAN);
      scanned = rows.length;
      for (const d of rows) {
        if (picked.length >= limit) break;
        if (ok(d)) picked.push(d);
      }
    }

    const homes = [];
    for (const d of picked) {
      const home = await homeRow(ctx, d);
      if (home) homes.push(home);
    }
    return {
      homes,
      more: picked.length >= limit || scanned >= SCAN,
      counts,
      stacked: summary?.stacked ?? 0,
      total: summary?.total ?? 0,
      lists: LIST_KEYS.map((key) => ({ key, label: LISTS[key].label, weight: LISTS[key].weight })),
      county: COUNTY,
      counties: [...SELLER_COUNTIES],
    };
  },
});

/**
 * Every home matching the filters, a page at a time, for the CSV: the
 * Sellers tab shows the top 200, the export takes them all. Walks the rarest
 * chosen list (or every stacked home) by score; a page can come back short
 * when the filters drop rows, so read until isDone.
 */
export const sellersExport = query({
  args: { lists: v.optional(v.array(v.string())), minLists: v.optional(v.number()), paginationOpts: paginationOptsValidator, county: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireStaff(ctx);
    const COUNTY = args.county && isSellerCounty(args.county) ? args.county : MIDLAND_PARCELS.county;
    const wanted = knownLists(args.lists);
    const minLists = Math.max(1, args.minLists ?? 1);
    const ok = (d: Doc<"distress">) => d.lists.length >= minLists && wanted.every((l) => d.lists.includes(l));
    const opts = { ...args.paginationOpts, numItems: Math.min(EXPORT_PAGE, Math.max(1, args.paginationOpts.numItems)) };

    const picked: Doc<"distress">[] = [];
    let result: { isDone: boolean; continueCursor: string };
    if (wanted.length) {
      const summary = await ctx.db
        .query("sellerCounts")
        .withIndex("by_county", (q) => q.eq("county", COUNTY))
        .first();
      const counts = summary?.counts ?? {};
      const rarest = [...wanted].sort((a, b) => (counts[a] ?? 0) - (counts[b] ?? 0))[0];
      const page = await ctx.db
        .query("distressLists")
        .withIndex("by_list_and_score", (q) => q.eq("county", COUNTY).eq("list", rarest))
        .order("desc")
        .paginate(opts);
      for (const r of page.page) {
        const d = await ctx.db
          .query("distress")
          .withIndex("by_parcel", (q) => q.eq("parcelId", r.parcelId))
          .first();
        if (d && ok(d)) picked.push(d);
      }
      result = page;
    } else {
      const page = await ctx.db
        .query("distress")
        .withIndex("by_county_and_score", (q) => q.eq("county", COUNTY))
        .order("desc")
        .paginate(opts);
      picked.push(...page.page.filter(ok));
      result = page;
    }

    const homes = [];
    for (const d of picked) {
      const home = await homeRow(ctx, d);
      if (home) homes.push(home);
    }
    return { page: homes, isDone: result.isDone, continueCursor: result.continueCursor };
  },
});

/** One home: its lists and every record behind them. */
export const home = query({
  args: { parcelId: v.id("parcels") },
  handler: async (ctx, { parcelId }) => {
    await requireStaff(ctx);
    const parcel = await ctx.db.get(parcelId);
    if (!parcel) return null;
    const signals = await ctx.db
      .query("signals")
      .withIndex("by_parcel", (q) => q.eq("parcelId", parcelId))
      .order("desc")
      .take(100);
    const foreclosures = await foreclosuresOn(ctx, parcel);
    const records = await ctx.db
      .query("sellerRecords")
      .withIndex("by_parcel", (q) => q.eq("parcelId", parcelId))
      .take(50);
    const distress = await ctx.db
      .query("distress")
      .withIndex("by_parcel", (q) => q.eq("parcelId", parcelId))
      .first();
    return {
      address: title(parcel.siteAddress),
      owner: ownerName(parcel.owner),
      mailing: parcel.mailing,
      lists: distress?.lists ?? [],
      score: distress?.score ?? 0,
      signals: [
        ...signals.map((s) => ({ kind: s.kind as string, detail: s.detail, status: s.status, caseNumber: s.caseNumber, date: s.date })),
        ...records.filter(r => stillMatches(r, parcel)).map((r) => ({ kind: r.kind as string, detail: r.detail ?? LISTS[r.kind].label, status: undefined, caseNumber: r.caseNumber, date: r.date })),
      ].sort((a, b) => b.date.localeCompare(a.date)),
      foreclosures: foreclosures.map((f) => ({ saleDate: f.saleDate, status: f.status, kind: f.kind })),
      // What the roll says, behind the roll's lists.
      roll: {
        homestead: parcel.homestead,
        over65: parcel.over65,
        homesteadDroppedAt: parcel.homesteadDroppedAt,
        returnedMail: parcel.returnedMail,
        deedDate: parcel.deedDate,
      },
    };
  },
});

/** When the signals were last read, and how many homes are on the lists. */
export const status = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const source = await ctx.db
      .query("permitSources")
      .withIndex("by_source", (q) => q.eq("source", SIGNALS_SOURCE))
      .unique();
    const summary = await ctx.db
      .query("sellerCounts")
      .withIndex("by_county", (q) => q.eq("county", COUNTY))
      .first();
    return {
      source: source ? { syncedAt: source.syncedAt, fetched: source.fetched, added: source.added, updated: source.updated, error: source.error } : null,
      stacked: summary?.stacked ?? 0,
      total: summary?.total ?? 0,
      countedAt: summary?.updatedAt,
    };
  },
});

// ---- Records staff upload ----

/** Rows a step takes: each one is looked up on the roll, some by several spellings. */
export const UPLOAD_CHUNK = 150;
/** The most rows a pasted list sent in one go takes (addRecords); a file goes up in steps and has no such limit. */
const RECORDS_MAX = 1000;
/** How far the count of owners a new tax roll would drop is read. */
const MISSING_MAX = 8000;
/** A new roll that would drop more than this share of the last one is likely only part of the file. */
const PARTIAL_SHARE = 0.5;

const recordLine = v.object({
  line: v.number(),
  address: v.optional(v.string()),
  owner: v.optional(v.string()),
  date: v.optional(v.string()),
  caseNumber: v.optional(v.string()),
  detail: v.optional(v.string()),
  owedCents: v.optional(v.number()),
  yearsOwed: v.optional(v.number()),
  contactName: v.optional(v.string()),
});
type Unmatched = { line: number; text: string; row: RecordLine; candidates: Candidate[] };

function checkCounty(county: string): asserts county is "Midland" | "Ector" {
  if (!isSellerCounty(county)) throw new Error(`Seller lists are kept for ${SELLER_COUNTIES.join(" and ")} only`);
}

/** The same record again is the same row: by its case or account number, else by what it says. */
function recordId(county: string, kind: RecordKind, r: RecordLine, source?: string): string {
  // A tax roll's line has no date of its own: sent next quarter it is still the same account.
  const said = `${r.address ?? ""}|${r.owner ?? ""}${kind === "tax_delinquent" ? "" : `|${r.date ?? ""}`}`;
  return `record:${county}:${kind}${source ? `:${source}` : ""}:${(r.caseNumber ?? said).toUpperCase()}`;
}

/** Two offices collect Midland's property taxes: each one's roll is its own, and never drops the other's owners. */
const taxSource = v.optional(v.literal("cad"));

/** Puts a record on each property it's about, or brings what's already there up to date. */
async function keepRecord(ctx: MutationCtx, a: { county: string; kind: RecordKind; row: RecordLine; ids: Id<"parcels">[]; uploadId?: Id<"sellerUploads">; source?: "cad"; directMcad?: boolean; now: string }) {
  const { county, kind, row, ids, uploadId, source, now } = a;
  const base = recordId(county, kind, row, source);
  // Kept before a record could be on several properties, or before undated ones were told apart from the day they came.
  const legacy = await ctx.db.query("sellerRecords").withIndex("by_source_id", (q) => q.eq("sourceId", base)).first();
  let added = 0;
  for (const parcelId of ids) {
    const sourceId = `${base}#${parcelId}`;
    const existing = legacy?.parcelId === parcelId ? legacy : await ctx.db.query("sellerRecords").withIndex("by_source_id", (q) => q.eq("sourceId", sourceId)).first();
    const facts = {
      mcadOwnerKey: a.directMcad ? ownerKey((await ctx.db.get(parcelId))!.owner) : undefined,
      // Only the district's own file says what day its amounts are from.
      asOf: a.directMcad ? row.date : undefined,
      clearedAsOf: undefined,
      ...(row.address ? { address: row.address.slice(0, 200) } : {}),
      ...(row.owner ? { owner: row.owner.slice(0, 200) } : {}),
      ...(row.detail ? { detail: row.detail.slice(0, 200) } : {}),
      ...(row.caseNumber ? { caseNumber: row.caseNumber.slice(0, 80) } : {}),
      ...(row.owedCents !== undefined ? { owedCents: row.owedCents } : {}),
      ...(row.yearsOwed !== undefined ? { yearsOwed: row.yearsOwed } : {}),
      ...(row.contactName ? { contactName: row.contactName.slice(0, 120) } : {}),
      ...(uploadId ? { uploadId } : {}),
      ...(source ? { source } : {}),
    };
    if (existing) {
      // Still owed as of this roll; a court record keeps the day it was filed.
      await ctx.db.patch(existing._id, { ...facts, ...(row.date ? { date: row.date } : kind === "tax_delinquent" ? { date: now.slice(0, 10) } : {}) });
      continue;
    }
    await ctx.db.insert("sellerRecords", { county, kind, parcelId, ...facts, date: row.date ?? now.slice(0, 10), sourceId, importedAt: now });
    added++;
  }
  return added;
}

async function placedBefore(ctx: QueryCtx, base: string): Promise<Id<"parcels">[]> {
  const kept = await ctx.db.query("sellerRecords").withIndex("by_source_id", (q) => q.gte("sourceId", `${base}#`).lt("sourceId", `${base}#\uffff`)).take(NAME_MAX);
  return kept.flatMap((r) => (r.parcelId ? [r.parcelId] : []));
}

/** Places rows on the roll and keeps them. The homes touched are rescored in the background. */
async function takeRows(ctx: MutationCtx, a: { county: string; kind: RecordKind; rows: RecordLine[]; uploadId?: Id<"sellerUploads">; source?: "cad"; directMcad?: boolean }) {
  const now = nowIso();
  const touched = new Set<Id<"parcels">>();
  let added = 0;
  let already = 0;
  const unmatched: Unmatched[] = [];
  for (const row of a.rows) {
    const found = a.directMcad ? await directHome(ctx, row) : await place(ctx, row, a.county, a.kind);
    const { candidates } = found;
    // Not told apart by the roll, but placed by staff the last time this record came: it's still about that property.
    const ids = found.ids.length || a.directMcad ? found.ids : await placedBefore(ctx, recordId(a.county, a.kind, row, a.source));
    if (!ids.length) {
      unmatched.push({ line: row.line, text: [row.address, row.owner, row.caseNumber].filter(Boolean).join(" · "), row, candidates });
      continue;
    }
    if (await keepRecord(ctx, { ...a, row, ids, now })) added++;
    else already++;
    for (const id of ids) touched.add(id);
  }
  // A few homes change at once; a county's file is rescored in the background.
  if (touched.size <= 50) {
    for (const id of touched) {
      const parcel = await ctx.db.get(id);
      if (parcel) await restack(ctx, parcel, Date.now());
    }
  } else await restackSoon(ctx, [...touched]);
  return { added, already, unmatched };
}

async function restackSoon(ctx: MutationCtx, ids: Id<"parcels">[]) {
  for (let i = 0; i < ids.length; i += 100) await ctx.scheduler.runAfter(0, internal.signals.recomputeParcels, { ids: ids.slice(i, i + 100) });
}

/** After records change: the lists are counted again and the county's owners regrouped, which the Outreach lists read. */
async function relist(ctx: MutationCtx, county: "Midland" | "Ector") {
  await ctx.scheduler.runAfter(0, internal.signals.recount, {});
  // After the homes just touched have been rescored.
  await ctx.scheduler.runAfter(5000, internal.outreachRebuild.rebuild, { county });
}

/**
 * A short pasted list in one go (up to RECORDS_MAX rows): each row on the property it's about, by address, or by the
 * owner's name when there's no address. The rows that couldn't be placed come back. Sending it again adds nothing.
 */
export const addRecords = mutation({
  args: { county: v.string(), kind: recordKind, text: v.string() },
  handler: async (ctx, { county, kind, text }) => {
    await requireStaff(ctx);
    checkCounty(county);
    const file = readRecordFile(text, kind);
    if (file.rows.length > RECORDS_MAX) fail("INVALID", `That list has ${file.rows.length.toLocaleString("en-US")} rows. Reload the page to upload a list this long.`);
    const r = await takeRows(ctx, { county, kind, rows: file.rows });
    if (r.added || r.already) await relist(ctx, county);
    return { read: file.read, added: r.added, already: r.already, unmatched: r.unmatched.slice(0, 200).map(({ line, text }) => ({ line, text })), unmatchedCount: r.unmatched.length, kinds: [...RECORD_KINDS] };
  },
});

// Keep the direct feed to confirmed houses and land. Recheck again at write time.
export const directMatches = internalQuery({
  args: { rows: v.array(recordLine) },
  handler: async (ctx, { rows }) => {
    const matches: RecordLine[] = [];
    for (const row of rows) {
      const hit = await directHome(ctx, row);
      if (hit.ids.length) matches.push(hit.site ? { ...row, address: hit.site } : row);
    }
    return matches;
  },
});

/** What a file would do if it were saved, a few rows of it at a time; nothing is written (recordFilesRun.ts check). */
export const previewRows = internalQuery({
  args: { county: v.string(), kind: recordKind, source: taxSource, rows: v.array(recordLine) },
  handler: async (ctx, { county, kind, source, rows }) => {
    let matched = 0;
    let unclear = 0;
    for (const row of rows) {
      const { ids, candidates } = await place(ctx, row, county, kind);
      if (ids.length || (await placedBefore(ctx, recordId(county, kind, row, source))).length) matched++;
      else if (candidates.length) unclear++;
    }
    return { matched, unclear };
  },
});

/**
 * Begins a checked file of `rows` rows, saved after this in steps (uploadRows) and closed with finishUpload. Internal:
 * recordFiles.ts asks for staff before it saves a file.
 */
export const startUpload = internalMutation({
  args: { county: v.string(), kind: recordKind, rows: v.number(), source: taxSource, startedBy: v.id("users"), directMcad: v.optional(v.boolean()) },
  handler: async (ctx, { county, kind, rows, source, startedBy, directMcad }) => {
    checkCounty(county);
    if (!Number.isInteger(rows) || rows < 1) fail("INVALID", "There are no rows to add in that file");
    return await ctx.db.insert("sellerUploads", { county, kind, ...(directMcad ? { directMcad } : {}), ...(source ? { source } : {}), rows, received: 0, matched: 0, status: "loading", startedBy, startedAt: nowIso() });
  },
});

export const uploadRows = internalMutation({
  args: { uploadId: v.id("sellerUploads"), offset: v.number(), rows: v.array(recordLine) },
  handler: async (ctx, { uploadId, offset, rows }) => {
    const upload = await ctx.db.get(uploadId);
    if (!upload || upload.status !== "loading") fail("NOT_FOUND", "That upload is closed. Send the file again.");
    if (rows.length > UPLOAD_CHUNK) fail("INVALID", `Send up to ${UPLOAD_CHUNK} rows at a time`);
    // Steps arrive in order and once each, so a finished upload is known to have had every row.
    if (offset !== upload.received || upload.received + rows.length > upload.rows) fail("INVALID", "Part of the file went missing. Send it again.");
    const r = await takeRows(ctx, { county: upload.county, kind: upload.kind, rows, uploadId, source: upload.source, directMcad: upload.directMcad });
    await ctx.db.patch(uploadId, { received: upload.received + rows.length, matched: upload.matched + r.added + r.already });
    return r;
  },
});

/** The records of a file's county, kind and office that weren't in it. */
async function missingFrom(ctx: QueryCtx | MutationCtx, u: Doc<"sellerUploads">, max: number) {
  const base = () => ctx.db.query("sellerRecords");
  const before = await base().withIndex("by_county_kind_source_and_upload", (q) => q.eq("county", u.county).eq("kind", u.kind).eq("source", u.source).lt("uploadId", u._id)).take(max);
  if (before.length >= max) return before;
  const after = await base().withIndex("by_county_kind_source_and_upload", (q) => q.eq("county", u.county).eq("kind", u.kind).eq("source", u.source).gt("uploadId", u._id)).take(max - before.length);
  return [...before, ...after];
}

/**
 * Closes a file once every row is in. For a tax roll it also says how many on file weren't in this one: they have paid,
 * or this isn't the whole roll. Nothing is dropped until staff say so (replaceRoll).
 */
export const finishUpload = internalMutation({
  args: { uploadId: v.id("sellerUploads") },
  handler: async (ctx, { uploadId }) => {
    const u = await ctx.db.get(uploadId);
    if (!u) fail("NOT_FOUND", "That upload isn't here");
    if (u.received !== u.rows) fail("INVALID", `Only ${u.received.toLocaleString("en-US")} of ${u.rows.toLocaleString("en-US")} rows arrived. Send the file again.`);
    if (u.status === "loading") {
      await ctx.db.patch(uploadId, { status: "done", finishedAt: nowIso() });
      checkCounty(u.county);
      if (u.matched) await relist(ctx, u.county);
    }
    if (u.kind !== "tax_delinquent" || !u.matched) return { missing: 0, partial: false };
    const missing = (await missingFrom(ctx, u, MISSING_MAX)).length;
    return { missing, partial: missing > PARTIAL_SHARE * (missing + u.matched) };
  },
});

/**
 * A new tax roll takes the last one's place: the owners who aren't on it have paid, and drop off. Only the newest
 * finished roll can, only when asked, and when it would drop more than half of what's on file, only when that was said
 * out loud (`mostGone`).
 */
export const replaceRoll = mutation({
  args: { uploadId: v.id("sellerUploads"), mostGone: v.optional(v.boolean()) },
  handler: async (ctx, { uploadId, mostGone }) => {
    await requireStaff(ctx);
    const u = await ctx.db.get(uploadId);
    if (u?.directMcad) fail("INVALID", "A matched subset cannot replace an entire tax roll.");
    if (!u || u.kind !== "tax_delinquent" || u.status !== "done" || !u.matched) fail("INVALID", "Only a finished tax roll can replace the last one");
    const newest = await ctx.db.query("sellerUploads").withIndex("by_county_kind_and_start", (q) => q.eq("county", u.county).eq("kind", u.kind)).order("desc").filter((q) => q.eq(q.field("source"), u.source)).first();
    if (newest?._id !== uploadId) fail("INVALID", "A newer tax roll has been uploaded since. Use that one.");
    const missing = (await missingFrom(ctx, u, MISSING_MAX)).length;
    if (missing > PARTIAL_SHARE * (missing + u.matched) && !mostGone) fail("INVALID", "This would remove more than half of the tax list. Check that the file is the whole roll.");
    await ctx.db.patch(uploadId, { status: "replacing", dropped: 0 });
    await ctx.scheduler.runAfter(0, internal.signals.dropMissing, { uploadId });
    return { missing };
  },
});

/** One step of replaceRoll: the next records that weren't in the new roll go, and their homes are rescored. */
export const dropMissing = internalMutation({
  args: { uploadId: v.id("sellerUploads") },
  handler: async (ctx, { uploadId }) => {
    const u = await ctx.db.get(uploadId);
    if (!u || u.status !== "replacing") return null;
    const gone = await missingFrom(ctx, u, 200);
    for (const r of gone) await ctx.db.delete(r._id);
    await restackSoon(ctx, [...new Set(gone.flatMap((r) => (r.parcelId ? [r.parcelId] : [])))]);
    const dropped = (u.dropped ?? 0) + gone.length;
    if (gone.length === 200) {
      await ctx.db.patch(uploadId, { dropped });
      await ctx.scheduler.runAfter(0, internal.signals.dropMissing, { uploadId });
      return null;
    }
    await ctx.db.patch(uploadId, { status: "replaced", dropped });
    checkCounty(u.county);
    await relist(ctx, u.county);
    return null;
  },
});

/** "4331" or "R000004331" → the district's account number. */
const districtAccount = (s: string | undefined) => {
  const m = s?.trim().toUpperCase().match(/^R?(\d{1,9})$/);
  return m ? `R${m[1].padStart(9, "0")}` : undefined;
};
const onFile = (ctx: QueryCtx) => ctx.db.query("sellerRecords").withIndex("by_county_kind_source_and_upload", (q) => q.eq("county", COUNTY).eq("kind", "tax_delinquent").eq("source", "cad"));

/** One page of the district's tax records on file, by account (recordFilesRun.ts compare). */
export const districtRecords = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    // In the order they came, which comparing them doesn't change.
    const page = await ctx.db.query("sellerRecords").withIndex("by_county_and_kind", (q) => q.eq("county", COUNTY).eq("kind", "tax_delinquent")).paginate({ cursor, numItems: 300 });
    return { rows: page.page.filter((r) => r.source === "cad").map((r) => ({ id: r._id, account: districtAccount(r.caseNumber) })), cursor: page.continueCursor, done: page.isDone };
  },
});

/** Brings records on file in line with what the district's file says each account owes. No amount at all: it owes nothing. */
export const compareDistrict = internalMutation({
  args: { uploadId: v.id("sellerUploads"), fileDate: v.string(), rows: v.array(v.object({ id: v.id("sellerRecords"), account: v.string(), owedCents: v.optional(v.number()), yearsOwed: v.optional(v.number()) })) },
  handler: async (ctx, { uploadId, fileDate, rows }) => {
    let cleared = 0;
    for (const { id, account, owedCents, yearsOwed } of rows) {
      const r = await ctx.db.get(id);
      // Saved from this very file a moment ago, or its account isn't the one that was looked up.
      if (!r || r.uploadId === uploadId || districtAccount(r.caseNumber) !== account || newerBalance(r, fileDate, owedCents)) continue;
      if (owedCents === undefined) {
        cleared++;
        if (r.clearedAsOf !== fileDate) await ctx.db.patch(id, { clearedAsOf: fileDate });
      } else if (owedCents === 0) await ctx.db.patch(id, { clearedAsOf: undefined });
      else await ctx.db.patch(id, { clearedAsOf: undefined, asOf: fileDate, ...(r.owedCents !== owedCents ? { owedCents, yearsOwed, detail: undefined } : {}) });
    }
    return { cleared };
  },
});

/** The last saved district file, whose paid owners staff are being asked about. */
async function clearedFile(ctx: MutationCtx, id: Id<"recordFiles">) {
  const schedule = await ctx.db.query("mcadSync").unique();
  const latest = schedule?.latest && (await ctx.db.get(schedule.latest));
  const f = await ctx.db.get(id);
  if (!f?.cleared?.found || schedule?.lastSaved !== id || (latest && latest.status === "saving")) fail("INVALID", "That list has changed. Look at the newest one.");
  if (f.cleared.state === "taking" || f.cleared.state === "off") fail("INVALID", "They are already coming off.");
  return { ...f, cleared: f.cleared };
}

/** Takes off the owners the district's file shows owing nothing. More than half of the list only when that was said out loud. */
export const takeOffCleared = mutation({
  args: { id: v.id("recordFiles"), mostGone: v.optional(v.boolean()) },
  handler: async (ctx, { id, mostGone: said }) => {
    await requireStaff(ctx);
    const { cleared } = await clearedFile(ctx, id);
    if (mostGone(cleared) && !said) fail("INVALID", "This would remove more than half of the tax list. Check that the file is whole.");
    await ctx.db.patch(id, { cleared: { ...cleared, state: "taking", gone: 0 } });
    await ctx.scheduler.runAfter(0, internal.signals.dropCleared, { id, cursor: null });
    return null;
  },
});

/** They stay on the list, until a newer file is saved and staff are asked again. */
export const keepCleared = mutation({
  args: { id: v.id("recordFiles") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const { cleared } = await clearedFile(ctx, id);
    await ctx.db.patch(id, { cleared: { ...cleared, state: "kept" } });
    return null;
  },
});

/** One step of takeOffCleared: only the district's own records, and only ones this file marked as paid. */
export const dropCleared = internalMutation({
  args: { id: v.id("recordFiles"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { id, cursor }) => {
    const f = await ctx.db.get(id);
    if (f?.cleared?.state !== "taking" || !f.mcad?.fileDate) return null;
    const page = await onFile(ctx).paginate({ cursor, numItems: 200 });
    const gone = page.page.filter((r) => r.clearedAsOf === f.mcad!.fileDate);
    for (const r of gone) await ctx.db.delete(r._id);
    await restackSoon(ctx, [...new Set(gone.flatMap((r) => (r.parcelId ? [r.parcelId] : [])))]);
    await ctx.db.patch(id, { cleared: { ...f.cleared, gone: (f.cleared.gone ?? 0) + gone.length, ...(page.isDone ? { state: "off" as const } : {}) } });
    if (page.isDone) await relist(ctx, COUNTY);
    else await ctx.scheduler.runAfter(0, internal.signals.dropCleared, { id, cursor: page.continueCursor });
    return null;
  },
});

/** Rows staff placed by hand, each on the property they picked: one go for all of them, since the owners are regrouped after. */
export const placeRecords = mutation({
  args: { county: v.string(), kind: recordKind, picks: v.array(v.object({ row: recordLine, parcelIds: v.array(v.id("parcels")) })), uploadId: v.optional(v.id("sellerUploads")) },
  handler: async (ctx, { county, kind, picks, uploadId }) => {
    await requireStaff(ctx);
    checkCounty(county);
    if (!picks.length || picks.length > 100) fail("INVALID", "Place up to 100 records at a time");
    const upload = uploadId && (await ctx.db.get(uploadId));
    if (upload?.directMcad) fail("INVALID", "A direct MCAD record must match its account on the roll.");
    if (uploadId && (!upload || upload.county !== county || upload.kind !== kind)) fail("INVALID", "That upload is a different list");
    const now = nowIso();
    let placed = 0;
    for (const { row, parcelIds } of picks) {
      if (!parcelIds.length || parcelIds.length > CANDIDATES_MAX) fail("INVALID", "Pick the property each record is about");
      for (const id of parcelIds) if ((await ctx.db.get(id))?.county !== county) fail("NOT_FOUND", "That property isn't on this county's roll");
      await keepRecord(ctx, { county, kind, row, ids: parcelIds, uploadId, source: upload?.source, now });
      placed++;
    }
    await restackSoon(ctx, [...new Set(picks.flatMap((p) => p.parcelIds))]);
    if (upload) await ctx.db.patch(upload._id, { matched: upload.matched + placed });
    await relist(ctx, county);
    return { placed };
  },
});

/** How many uploaded records each county holds of each kind, for the Sources tab. */
export const recordCounts = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const out: Array<{ county: string; kind: string; count: number }> = [];
    for (const county of SELLER_COUNTIES)
      for (const kind of RECORD_KINDS) {
        const n = (await ctx.db.query("sellerRecords").withIndex("by_county_and_kind", (q) => q.eq("county", county).eq("kind", kind)).take(5001)).length;
        if (n) out.push({ county, kind, count: n });
      }
    return out;
  },
});

/** The county sends a new delinquent roll each quarter; the courts' and the clerk's records are asked for each month. */
const DUE_DAYS: Record<RecordKind, number> = { tax_delinquent: 92, probate: 31, lis_pendens: 31, divorce: 31, eviction: 31, heirship: 31, tax_suit: 31, lien: 31, fire: 31, unsafe_building: 92 };
/** Notices must be up 21 days before a sale, so by then the next sale's homes can be looked up. */
const NOTICE_DAYS = 21;

/**
 * Which records it's time to ask for: a kind never uploaded, or last uploaded longer ago than its office sends it.
 * Midland's always; Odessa's once it has been started. And the next foreclosure sale's homes, once its notices are up.
 */
export const recordsDue = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const now = Date.now();
    const records: Array<{ county: string; kind: RecordKind; last?: string; due: boolean }> = [];
    for (const county of SELLER_COUNTIES)
      for (const kind of RECORD_KINDS) {
        // Nobody is asked for what the app reads by itself (Midland's unsafe buildings).
        if (!OFFICES.some((o) => o.county === county && o.kind === kind)) continue;
        const uploads = await ctx.db.query("sellerUploads").withIndex("by_county_kind_and_start", (q) => q.eq("county", county).eq("kind", kind)).order("desc").take(10);
        const last =
          uploads.find((u) => u.finishedAt && u.matched)?.finishedAt ??
          (await ctx.db.query("sellerRecords").withIndex("by_county_and_kind", (q) => q.eq("county", county).eq("kind", kind)).order("desc").first())?.importedAt;
        if (!last && county !== COUNTY) continue;
        records.push({ county, kind, ...(last ? { last } : {}), due: !last || now - Date.parse(last) > DUE_DAYS[kind] * DAY_MS });
      }
    const saleDate = nextAuction(now);
    const homes = (await ctx.db.query("foreclosures").withIndex("by_county_and_sale", (q) => q.eq("county", COUNTY).eq("saleDate", saleDate)).take(500)).length;
    const days = Math.round((Date.parse(`${saleDate}T12:00:00Z`) - now) / DAY_MS);
    return { records, auction: { saleDate, homes, due: homes === 0 && days <= NOTICE_DAYS } };
  },
});

// ---- The wholesale lists ----

/** The wholesale lists for a county: how many owners each has, and how new its newest record is. */
export const wholesaleLists = query({
  args: { county: v.string() },
  handler: async (ctx, { county }) => {
    await requireStaff(ctx);
    checkCounty(county);
    const owners = await ctx.db.query("permitSources").withIndex("by_source", (q) => q.eq("source", ownersSource(county))).unique();
    const newestOf = async (kind: string) =>
      (RECORD_KINDS as readonly string[]).includes(kind)
        ? (await ctx.db.query("sellerRecords").withIndex("by_county_kind_and_date", (q) => q.eq("county", county).eq("kind", kind as RecordKind)).order("desc").first())?.date
        : undefined;
    // Midland's auction only: nobody pastes another county's.
    const today = centralToday();
    const coming = (await ctx.db.query("foreclosures").withIndex("by_county_and_sale", (q) => q.eq("county", county).gte("saleDate", today)).take(1000)).filter((f) => f.status === "posted");
    // The day the amounts are from: the district's file last saved, unless another tax list has been loaded since.
    const schedule = county === COUNTY ? await ctx.db.query("mcadSync").unique() : null;
    const district = schedule?.lastSaved ? await ctx.db.get(schedule.lastSaved) : null;
    const lastTax = await ctx.db.query("sellerUploads").withIndex("by_county_kind_and_start", (q) => q.eq("county", county).eq("kind", "tax_delinquent")).order("desc").filter((q) => q.neq(q.field("finishedAt"), undefined)).first();
    const amountsAsOf = district && district.uploadId === lastTax?._id ? district.mcad?.fileDate : undefined;
    const lists = [];
    for (const key of WHOLESALE_KEYS) {
      if (key === "pre_foreclosure") {
        if (county !== COUNTY) continue;
        const count = owners?.facetCounts?.[wholesaleFacet(key)] ?? 0;
        lists.push({ key, label: WHOLESALE[key].label, blurb: WHOLESALE[key].blurb, count, saleDate: coming[0]?.saleDate ?? nextAuction(), empty: !coming.length });
        continue;
      }
      // Land is on Midland's roll only (lib/parcels.ts isLandUse).
      if (key === "tax_land" && county !== COUNTY) continue;
      const dates = (await Promise.all(WHOLESALE[key].lists.map(newestOf))).filter((d): d is string => Boolean(d)).sort();
      const uploads = WHOLESALE[key].lists.filter((l) => (RECORD_KINDS as readonly string[]).includes(l));
      lists.push({
        key,
        label: WHOLESALE[key].label,
        blurb: WHOLESALE[key].blurb,
        count: owners?.facetCounts?.[wholesaleFacet(key)] ?? 0,
        ...(dates.length ? { newest: dates[dates.length - 1] } : {}),
        ...((key === "tax" || key === "tax_land") && amountsAsOf ? { amountsAsOf } : {}),
        /** Goes only by records staff upload, and none are on file. The city's own building records are Midland's only. */
        empty: uploads.length > 0 && (uploads.length === WHOLESALE[key].lists.length || (key === "rundown" && county !== COUNTY)) && !dates.length,
      });
    }
    return { county, lists, countedAt: owners?.syncedAt };
  },
});

/** One page of a county's uploaded records on the properties they're about, for the owners rebuild (lib/wholesale.ts). */
export const wholesaleRecordPage = internalQuery({
  args: { cursor: v.optional(v.string()), county: v.string() },
  handler: async (ctx, { cursor, county }) => {
    const since = new Date(Date.now() - RECORD_YEARS * 365 * DAY_MS).toISOString().slice(0, 10);
    const page = await ctx.db.query("sellerRecords").withIndex("by_county_and_kind", (q) => q.eq("county", county)).paginate({ cursor: cursor ?? null, numItems: 500 });
    const kept = page.page.filter((r) => r.parcelId && r.date >= since);
    const parcels = await Promise.all(kept.map((r) => ctx.db.get(r.parcelId!)));
    // The district collects for every office in Midland, the county included: the county's own list is part of the same
    // debt, never on top of it. The larger of the two is used.
    const owed = await Promise.all(kept.map(async (r, i) => {
      if (r.kind !== "tax_delinquent") return {};
      const all = (await ctx.db.query("sellerRecords").withIndex("by_parcel", (q) => q.eq("parcelId", r.parcelId)).take(50)).filter((x) => x.kind === "tax_delinquent" && x.date >= since && stillMatches(x, parcels[i]));
      const offices = [...new Map(all.map((x) => [x.source ?? "", x])).values()];
      const most = offices.length < 2 ? r : offices.reduce((a, b) => ((b.owedCents ?? -1) > (a.owedCents ?? -1) ? b : a));
      const years = offices.flatMap((x) => x.yearsOwed ?? []);
      return { owedCents: most.owedCents, owedAsOf: balanceDate(most), yearsOwed: most.yearsOwed ?? (years.length ? Math.max(...years) : undefined) };
    }));
    const rows = kept.flatMap((r, i) => {
      const p = parcels[i];
      const { owedCents, owedAsOf, yearsOwed } = owed[i];
      if (!p || p.retiredAt || !stillMatches(r, p)) return [];
      return [{
        parcelId: p._id, address: p.siteAddress, useCode: p.useCode, ...(p.marketValueCents !== undefined ? { valueCents: p.marketValueCents } : {}),
        lists: [r.kind as string],
        // A tax roll's date is only the day it was sent.
        ...(r.kind !== "tax_delinquent" ? { date: r.date } : {}),
        ...(owedCents !== undefined ? { owedCents, ...(owedAsOf ? { owedAsOf } : {}) } : {}),
        ...(yearsOwed !== undefined ? { yearsOwed } : {}),
        ...(r.contactName ? { contactName: r.contactName } : {}),
      }];
    });
    return { rows, continueCursor: page.continueCursor, isDone: page.isDone };
  },
});
