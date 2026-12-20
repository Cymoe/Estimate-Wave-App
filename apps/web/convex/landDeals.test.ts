import { expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { OwnerGrouper } from "./lib/outreach";
import type { LandDealInput } from "./lib/landDeals";
import { setup, signUp } from "./test.setup";

const sale = { address: "123 Sand Rd", acres: 5.125, priceCents: 3_000_000, soldOn: "2024-05-09", source: "Settlement statement" };
const input: LandDealInput = {
  stage: "interested", comps: [sale], followUp: "2026-12-31", askingCents: 4_000_000,
  costsCents: 300_000, profitCents: 700_000, notes: "Confirm road access.",
};

async function fixture() {
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "owner@example.test");
  const { contactId, parcelId, listId, parcel } = await t.run(async (ctx) => {
    const createdAt = new Date().toISOString();
    await ctx.db.patch(organizationId, { toolsUnlockedAt: createdAt });
    const parcel = {
      county: "Midland", cadId: "R000123456", accounts: ["R000123456", "R000123457"],
      siteAddress: "78 SAND RD", addressKey: "78 SAND RD", useCode: "C1", acres: 4.125,
      owner: "SAND LOTS LLC", mailing: { address: "PO BOX 100", state: "TX" }, ownerOccupied: false, companyOwned: true, importedAt: createdAt,
    };
    const parcelId = await ctx.db.insert("parcels", parcel);
    const listId = await ctx.db.insert("outreachLists", {
      organizationId, definition: { who: "land", county: "Midland" }, createdBy: userId, createdAt, title: "West lots",
      rowCount: 1, done: 0, truncated: false,
    });
    const contactId = await ctx.db.insert("outreachContacts", {
      organizationId, key: OwnerGrouper.keyFor(parcel)!, name: "Sand Lots LLC", mailing: parcel.mailing, properties: 1,
      totalValueCents: 1_000_000, why: "Vacant lot", kinds: ["land"], listIds: [listId], status: "new", createdAt,
    });
    return { contactId, parcelId, listId, parcel };
  });
  await t.mutation(internal.outreach.backfillFiling, {});
  return { t, as, key: { organizationId, contactId, parcelId }, listId, parcel };
}

test("one owner can negotiate independently on each tract across Outreach lists", async () => {
  const { t, as, key, parcel, listId } = await fixture();
  const { organizationId } = key;
  expect(await as.query(api.landDeals.get, key)).toBeNull();
  expect(await as.query(internal.landDeals.mapParcel, key)).toEqual({ cadId: parcel.cadId, accounts: parcel.accounts });
  const first = await as.mutation(api.landDeals.save, { ...key, version: 0, input, note: " Left message. " });
  expect(first).toMatchObject({ ...input, version: 1, history: [{ stage: "interested", note: "Left message." }] });
  expect(await as.query(api.landDeals.get, key)).toEqual(first);
  const next = { ...key, parcelId: await t.run((ctx) => ctx.db.insert("parcels", { ...parcel, cadId: "R000123458" })) };
  expect(await as.query(api.landDeals.get, next)).toBeNull();
  await as.mutation(api.landDeals.save, { ...next, version: 0, input: { stage: "contacted", followUp: "2026-11-01", comps: [] } });
  const page = await as.query(api.landDeals.list, { organizationId });
  expect(page).toMatchObject({
    rows: [
      { parcelId: next.parcelId, stage: "contacted" },
      { parcelId: key.parcelId, owner: "Sand Lots LLC", cadId: parcel.cadId, acres: 4.125, stage: "interested" },
    ],
    cursor: null,
  });
  expect(page.rows[1]).not.toHaveProperty("comps");
  expect(page.rows[1]).not.toHaveProperty("notes");
  const second = await as.mutation(api.landDeals.save, { ...key, version: 1, input: { stage: "offered", comps: [sale], offerCents: 2_000_000 } });
  expect(second).not.toHaveProperty("followUp");
  expect(second.history).toMatchObject([{ stage: "offered", offerCents: 2_000_000 }, { stage: "interested", askingCents: 4_000_000 }]);
  await as.mutation(api.outreach.remove, { organizationId, listId, alsoWorked: true });
  expect(await as.query(api.landDeals.get, key)).toEqual(second);
  expect((await as.query(api.landDeals.list, { organizationId })).rows).toHaveLength(2);
});

test("resolves only an authorized owner's current CAD numbers before requesting public maps", async () => {
  const { as, t, key, parcel } = await fixture();
  const lookup = vi.fn(async () => new Response(JSON.stringify({ features: [] })));
  vi.stubGlobal("fetch", lookup);
  try {
    await expect(t.action(api.landScreening.map, key)).rejects.toThrow(/signed in/);
    expect(lookup).not.toHaveBeenCalled();
    const tract = await as.query(api.landDeals.tract, key);
    expect(tract).toMatchObject({ cadId: parcel.cadId, acres: parcel.acres, mailing: parcel.mailing });
    expect(await as.action(api.landScreening.map, key)).toMatchObject({ rings: [], wells: null, frontageFeet: null });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(expect.stringContaining("R000123457"), expect.anything());
    expect(lookup).not.toHaveBeenCalledWith(expect.stringContaining("SAND"), expect.anything());
  } finally { vi.unstubAllGlobals(); }
});

test("requires membership, unlocked Outreach and the same organization's contact", async () => {
  const { t, as, key } = await fixture();
  const other = await signUp(t, "other@example.test");
  await as.mutation(api.landDeals.save, { ...key, version: 0, input });
  await expect(t.query(api.landDeals.get, key)).rejects.toThrow(/signed in/);
  await expect(other.as.query(api.landDeals.list, { organizationId: key.organizationId })).rejects.toThrow(/access/);
  const swapped = { ...key, organizationId: other.organizationId };
  await expect(other.as.mutation(api.landDeals.save, { ...swapped, version: 0, input })).rejects.toThrow(/funded/);
  await t.run((ctx) => ctx.db.patch(other.organizationId, { toolsUnlockedAt: new Date().toISOString() }));
  await expect(other.as.query(api.landDeals.get, swapped)).rejects.toThrow(/tract/);
  await expect(other.as.mutation(api.landDeals.save, { ...swapped, version: 0, input })).rejects.toThrow(/tract/);
  await expect(other.as.query(internal.landDeals.mapParcel, swapped)).rejects.toThrow(/tract/);
  expect((await other.as.query(api.landDeals.list, { organizationId: other.organizationId })).rows).toEqual([]);
});

test.each([
  { owner: "A DIFFERENT OWNER" }, { retiredAt: "2026-12-14" }, { county: "Ector" },
  { useCode: "A1" }, { buildings: ["RES"] }, { buildings: ["COMM"] },
] as Partial<Doc<"parcels">>[])("a stale or invalid parcel cannot be mapped or worked %j", async (patch) => {
  const { t, as, key } = await fixture();
  await as.mutation(api.landDeals.save, { ...key, version: 0, input });
  await t.run((ctx) => ctx.db.patch(key.parcelId, patch));
  await expect(as.query(api.landDeals.get, key)).rejects.toThrow(/tract/);
  await expect(as.query(internal.landDeals.mapParcel, key)).rejects.toThrow(/tract/);
  await expect(as.mutation(api.landDeals.save, { ...key, version: 1, input })).rejects.toThrow(/tract/);
  expect((await as.query(api.landDeals.list, { organizationId: key.organizationId })).rows).toEqual([]);
});

test("rejects stale saves and preserves the latest 25 events newest first", async () => {
  const { as, key } = await fixture();
  await as.mutation(api.landDeals.save, { ...key, version: 0, input });
  await expect(as.mutation(api.landDeals.save, { ...key, version: 0, input, note: "Stale" })).rejects.toThrow(/Reload/);
  for (let version = 1; version <= 25; version++) {
    await as.mutation(api.landDeals.save, { ...key, version, input, note: "Update " + version });
  }
  const deal = await as.query(api.landDeals.get, key);
  expect(deal?.version).toBe(26);
  expect(deal?.history).toHaveLength(25);
  expect(deal?.history[0].note).toBe("Update 25");
  expect(deal?.history[24].note).toBe("Update 1");
});

test("rejects invalid dates, costs and sale records before storing any deal", async () => {
  const { as, key } = await fixture();
  for (const invalid of [
    { askingCents: -1 }, { offerCents: 0.5 }, { costsCents: Infinity }, { followUp: "2026-02-29" }, { notes: "x".repeat(4001) },
    { comps: [{ ...sale, soldOn: "2099-01-01" }] }, { comps: [{ ...sale, acres: 0 }] }, { comps: [{ ...sale, priceCents: -1 }] },
    { comps: [{ ...sale, source: "" }] }, { comps: [sale, { ...sale, address: "123 SAND   RD" }] },
  ]) {
    await expect(as.mutation(api.landDeals.save, { ...key, version: 0, input: { ...input, ...invalid } })).rejects.toThrow();
  }
  expect(await as.query(api.landDeals.get, key)).toBeNull();
});
