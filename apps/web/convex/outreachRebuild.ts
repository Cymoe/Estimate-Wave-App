"use node";
// The Outreach owners rebuild, in Convex's Node runtime: it holds every
// owner's totals at once (tens of thousands of rows), which the default
// runtime's 64 MB doesn't allow for. Everything it reads and writes lives
// in outreach.ts.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { FunctionArgs } from "convex/server";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { AddressCounter, ContractorGrouper, DealIndex, OWNERS_VERSION, facetsOf, OccupantGrouper, OwnerGrouper, RealtorGrouper, SELLER_YEARS, SellerGrouper, newBuildId, occupantsSince, permitsSince, type Condensed, type CondensedOccupant, type CondensedPermit, type CondensedRealtor, type CondensedSold, type DealParcel, type GroupedRow, type Property, ownersSource } from "./lib/outreach";
import { isPosted } from "./lib/foreclosureHold";
import { COUNTY_ROLLS, MIDLAND_PARCELS } from "./lib/parcels";
import { isSellerCounty } from "./lib/signals";
import { wholesaleSigns, type WholesaleProperty } from "./lib/wholesale";

// Grouping works on plain strings. The original parcel IDs are verified
// by the upsert validator before these rows are written to Convex.
type IndexedRows = FunctionArgs<typeof internal.outreach.upsertOwners>["rows"];
const UPSERT_BATCH = 200;
/** How many upsert batches are in flight at once: they touch different owners, so they don't conflict. */
const PARALLEL = 6;

type Page<T> = { rows: T[]; continueCursor: string; isDone: boolean };

/** Every row of a paged query, a page at a time, into `into`. Returns how many. */
async function readAll<T>(read: (cursor?: string) => Promise<Page<T>>, into: { addAll: (rows: T[]) => unknown }): Promise<number> {
  let fetched = 0;
  let cursor: string | undefined;
  for (;;) {
    const page = await read(cursor);
    into.addAll(page.rows);
    fetched += page.rows.length;
    if (page.isDone) break;
    cursor = page.continueCursor;
  }
  return fetched;
}

/** Every parcel on the county's roll, a page at a time, into `into`. Returns how many. */
const readRoll = (ctx: ActionCtx, county: string, into: { addAll: (rows: Condensed[]) => unknown }) => readAll<Condensed>((cursor) => ctx.runQuery(internal.outreach.parcelPage, { cursor, county }), into);

type SignalRow = { parcelId: string; signal: { kind: "code_violation" | "dilapidated" | "demolition" | "stalled_permit"; detail: string; date: string }; property: Property };
type SellerRow = { parcelId: string; score: number; lists: string[]; property: Property };

/** The roll's parcel at each address key, for a permit company's property. */
const parcelsAt = (ctx: ActionCtx, county: string) => (addressKeys: string[]): Promise<Record<string, Property>> => ctx.runQuery(internal.outreach.parcelsAt, { addressKeys, county });

/**
 * Reads the roll twice (once to find the offices, once to group the
 * owners), attaches the city's records to the owners they're about, adds
 * the contractors on recent permits, streams the rows into the owners
 * table in batches, and drops the ones gone. Records how it went under
 * OWNERS_SOURCE.
 */
async function rebuildOwners(ctx: ActionCtx, county: string = MIDLAND_PARCELS.county) {
  let fetched = 0;
  let added = 0;
  let updated = 0;
  let error: string | undefined;
  // How many owners each facet holds, so a list can say its total without reading the facet.
  const facetCounts: Record<string, number> = {};
  try {
    const counter = new AddressCounter();
    await readRoll(ctx, county, counter);
    // The storage businesses with a sales-tax permit, by address: they name a storage property, and catch one the land code misses.
    const storageAt = new Map<string, string>();
    const selfStorageAt = new Set<string>();
    await readAll<{ addressKey: string; brand: string; selfStorage?: boolean }>((cursor) => ctx.runQuery(internal.outreach.storageOutletPage, { cursor, county }), {
      addAll: (rows) =>
        rows.forEach((r) => {
          storageAt.set(r.addressKey, r.brand);
          if (r.selfStorage) selfStorageAt.add(r.addressKey);
        }),
    });
    const grouper = new OwnerGrouper(counter.candidates(), { storageAt, selfStorageAt });
    // Land isn't scored as homes are: an estate's name on its deed, or its owner's mail coming back, is read off the roll.
    const land: WholesaleProperty[] = [];
    fetched = await readRoll(ctx, county, {
      addAll: (rows) => {
        grouper.addAll(rows);
        if (isSellerCounty(county)) for (const p of rows) if (p.signs?.length) land.push({ parcelId: p.id, address: p.siteAddress, useCode: p.useCode, valueCents: p.marketValueCents, lists: p.signs });
      },
    });
    // The city's records, onto the owners of the parcels they're about.
    await readAll<SignalRow>((cursor) => ctx.runQuery(internal.outreach.signalPage, { cursor, county }), { addAll: (rows) => grouper.addSignals(rows) });
    // The homes' seller scores, onto their owners: the likely-to-sell list.
    const wholesale: WholesaleProperty[] = [];
    await readAll<SellerRow>((cursor) => ctx.runQuery(internal.outreach.sellerPage, { cursor, county }), {
      addAll: (rows) => {
        grouper.addSellers(rows);
        wholesale.push(...rows.filter((r) => wholesaleSigns(r.lists).length).map((r) => ({ ...r.property, lists: r.lists })));
      },
    });
    // The wholesale lists: what the roll and the city say about a property, then the records staff uploaded, lots and
    // company owners included. Nothing of an owner with a property posted for foreclosure.
    const forSale: { parcels: string[]; owners: string[]; addresses: string[] } = await ctx.runQuery(internal.signals.postedForSale, {});
    const posted = { parcels: new Set(forSale.parcels), owners: new Set(forSale.owners), addresses: new Set(forSale.addresses) };
    const held = (key: string, p: WholesaleProperty) => isPosted(posted, key, p);
    grouper.addWholesale([...wholesale, ...land], held);
    if (isSellerCounty(county)) await readAll<WholesaleProperty>((cursor) => ctx.runQuery(internal.signals.wholesaleRecordPage, { cursor, county }), { addAll: (rows) => grouper.addWholesale(rows, held) });
    // The companies on recent permits, as rows of their own: the builders, and the architects and engineers who applied.
    const permits = new ContractorGrouper();
    const designers = new ContractorGrouper("designer");
    const since = permitsSince();
    await readAll<CondensedPermit>((cursor) => ctx.runQuery(internal.outreach.permitPage, { since, cursor, county }), { addAll: (rows) => { permits.addAll(rows); designers.addAll(rows); } });
    const contractors = [...(await permits.grouped(parcelsAt(ctx, county))), ...(await designers.grouped(parcelsAt(ctx, county)))];
    // The businesses in spaces they don't own, from whichever source names them: certificates of occupancy, permit "owners", sales-tax permits.
    const occupants = new OccupantGrouper();
    const arrivals = occupantsSince();
    await readAll<CondensedOccupant>((cursor) => ctx.runQuery(internal.outreach.occupantPage, { since: arrivals, cursor, county }), occupants);
    await readAll<CondensedOccupant>((cursor) => ctx.runQuery(internal.outreach.outletPage, { since: arrivals, cursor, county }), occupants);
    const tenants = await occupants.grouped(parcelsAt(ctx, county));
    // The owners before, of storage and industrial buildings whose deed history has been read: rows of their own, reached
    // at the roll's address when they still hold something here.
    const sold = new SellerGrouper();
    for (const kind of ["storage", "industrial"] as const) await readAll<CondensedSold>((cursor) => ctx.runQuery(internal.outreach.soldPage, { cursor, county, kind }), sold);
    // And who sold a commercial building, apartments or a house within SELLER_YEARS: people with cash from a sale.
    const soldSince = new Date(Date.now() - SELLER_YEARS * 365.25 * 24 * 3600_000).toISOString().slice(0, 10);
    await readAll<CondensedSold>((cursor) => ctx.runQuery(internal.outreach.recentSoldPage, { cursor, county, since: soldSince }), sold);
    const sellers = sold.grouped((name) => grouper.holder(name));
    // What each of today's owners sold before, from every property's deed history: shown on their sheet. Read before
    // grouper.rows, which empties the grouper that `holder` asks.
    const deals = new DealIndex((_, seller) => grouper.holder(seller) !== undefined);
    await readAll<DealParcel>((cursor) => ctx.runQuery(internal.outreach.dealPage, { cursor, county }), deals);
    // The agents and brokers licensed here, with their brokerages: rows with no property at all.
    const realtors = new RealtorGrouper();
    await readAll<CondensedRealtor>((cursor) => ctx.runQuery(internal.outreach.realtorPage, { cursor, county }), realtors);
    const buildId = newBuildId();
    let batch: GroupedRow[] = [];
    let inFlight: Array<Promise<void>> = [];
    const write = async (rows: GroupedRow[]) => {
      const result: { added: number; updated: number } = await ctx.runMutation(internal.outreach.upsertOwners, { rows: rows as IndexedRows, buildId, county });
      added += result.added;
      updated += result.updated;
    };
    const flush = async () => {
      if (batch.length === 0) return;
      inFlight.push(write(batch));
      batch = [];
      if (inFlight.length >= PARALLEL) {
        await Promise.all(inFlight);
        inFlight = [];
      }
    };
    const all = function* () {
      for (const row of grouper.rows(Date.now())) {
        if (row.owner.kind !== "owner") {
          yield row;
          continue;
        }
        const bar = row.owner.key.indexOf("|");
        const sk = bar >= 0 ? row.owner.key.slice(0, bar) : row.owner.key;
        const soldBefore = deals.for(sk);
        if (!soldBefore.length) {
          yield row;
          continue;
        }
        // What they sold, and how many of those were resold soon after buying: the flippers list.
        const flips = deals.flips(sk);
        const owner = { ...row.owner, soldBefore, ...(flips ? { flips } : {}) };
        yield { owner, facets: facetsOf(owner, Date.now()) };
      }
      yield* contractors;
      yield* tenants;
      yield* sellers;
      yield* realtors.grouped(Date.now());
    };
    for (const row of all()) {
      for (const f of row.facets) facetCounts[f.facet] = (facetCounts[f.facet] ?? 0) + 1;
      batch.push(row);
      if (batch.length >= UPSERT_BATCH) await flush();
    }
    await flush();
    await Promise.all(inFlight);
    await ctx.runMutation(internal.outreach.dropStale, { buildId, county });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await ctx.runMutation(internal.permits.recordSync, { source: ownersSource(county), fetched, added, updated, error, fieldsVersion: error ? undefined : OWNERS_VERSION, facetCounts: error ? undefined : facetCounts });
  return { fetched, added, updated, error };
}

/**
 * Rebuilds the owners table from the roll. Scheduled after each weekly roll
 * read. The deploy runs it with ifStale, which skips it when a clean build
 * of this OWNERS_VERSION is newer than the roll, and background, which schedules the work and
 * returns at once (a full build takes minutes; the deploy shouldn't wait):
 * `npx convex run outreachRebuild:rebuild '{"ifStale":true,"background":true}'`.
 */
export const rebuild = internalAction({
  args: { ifStale: v.optional(v.boolean()), background: v.optional(v.boolean()), county: v.optional(v.union(v.literal("Midland"), v.literal("Ector"), v.literal("Lubbock"), v.literal("Taylor"))) },
  handler: async (ctx, { ifStale, background, county = "Midland" }): Promise<{ skipped?: true; scheduled?: true; queued?: true; fetched?: number; added?: number; updated?: number; error?: string }> => {
    if (ifStale) {
      const [owners, roll] = await Promise.all([
        ctx.runQuery(internal.permits.sourceState, { source: ownersSource(county) }),
        ctx.runQuery(internal.permits.sourceState, { source: county === "Midland" ? MIDLAND_PARCELS.source : COUNTY_ROLLS[county].source }),
      ]);
      // A county whose roll was never read has no owners to build yet.
      if (county !== "Midland" && !roll) return { skipped: true };
      if (owners && !owners.error && owners.fieldsVersion === OWNERS_VERSION && (!roll || owners.syncedAt >= roll.syncedAt)) return { skipped: true };
    }
    if (background) {
      await ctx.scheduler.runAfter(0, internal.outreachRebuild.rebuild, { county });
      return { scheduled: true };
    }
    return await oneAtATime(ctx, county);
  },
});

/**
 * Rebuilds a county's owners unless a rebuild of it is under way: then that one is told to run once more when it
 * ends, and this returns at once. A dozen jobs ask for a rebuild when they finish; two at once do the work twice,
 * and the one that read the roll first can leave its older rows over the other's.
 */
async function oneAtATime(ctx: ActionCtx, county: string): Promise<{ queued?: true; fetched?: number; added?: number; updated?: number; error?: string }> {
  const claimed: boolean = await ctx.runMutation(internal.outreach.claimRebuild, { county });
  if (!claimed) return { queued: true };
  let refreshLand = false;
  try {
    const result = await rebuildOwners(ctx, county);
    refreshLand = !result.error && result.fetched > 0 && isSellerCounty(county);
    return result;
  } finally {
    const again: boolean = await ctx.runMutation(internal.outreach.releaseRebuild, { county });
    if (again) await ctx.scheduler.runAfter(0, internal.outreachRebuild.rebuild, { county: county as "Midland" | "Ector" | "Lubbock" | "Taylor" });
    // Update existing land and wholesale snapshots and whole-list counts once the final build lands.
    else if (refreshLand) await ctx.scheduler.runAfter(0, internal.outreach.refreshLists, { landOnly: true });
  }
}

/** "Rebuild owners" on the Outreach page, for staff: `npx convex run outreachRebuild:rebuildNow`. */
export const rebuildNow = action({
  args: {},
  handler: async (ctx) => {
    await ctx.runQuery(internal.permits.assertStaff, {});
    return await oneAtATime(ctx, MIDLAND_PARCELS.county);
  },
});
