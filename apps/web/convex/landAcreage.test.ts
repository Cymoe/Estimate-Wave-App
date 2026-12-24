import { describe, expect, test } from "vitest";
import { acresText, facetsOf, groupOwners, guessDefinition, landOwnerFacts, landParcelFilter, matchesLandOwner, matchesTract, qualifyingAcres, selectLand, type Condensed, type Definition } from "./lib/outreach";
import { isCompanyOwner } from "./lib/parcels";

describe("acreage in a plain-language land search", () => {
  const land = { county: "Midland", who: "land" };
  const parsed = (ask: string) => guessDefinition(ask)?.definition;

  test.each([
    "5 to 10 acres",
    "5–10 acre tracts",
    "land owners with 5-10 acres",
    "between 5 and 10 acres",
    "between 5 acres and 10 acres",
    "5 to 10-acre parcels",
    "min 5 acres and max 10 acres",
    "minimum 5, maximum 10 acres",
    "no less than 5 and no more than 10 acres",
  ])("%s sets both bounds on each parcel", (ask) => {
    expect(parsed(ask)).toEqual({ ...land, minParcelAcres: 5, maxParcelAcres: 10 });
  });

  test("decimal endpoints are inclusive, including a leading decimal point", () => {
    const d = parsed("vacant lots .5–1.25 acres")!;
    expect(d).toEqual({ ...land, land: "lot", minParcelAcres: 0.5, maxParcelAcres: 1.25 });
    const matches = landParcelFilter(d, Date.now());
    const lot = { parcelId: "1", address: "Lot 1", useCode: "C1" };
    expect([0.499, 0.5, 1.25, 1.251, undefined].map((acres) => matches({ ...lot, acres })))
      .toEqual([false, true, true, false, false]);
  });

  test("the display and combined minimum keep the roll's three decimal places", () => {
    const lots = [{ acres: 1.999 }, { acres: 3 }];
    const def = parsed("1 to 4 acre tracts")!;
    expect(qualifyingAcres(lots, def)).toBe(4.999);
    expect(qualifyingAcres(lots, { ...def, minAcres: 5 })).toBeUndefined();
    expect(acresText(104.999)).toBe("104.999 acres");
  });

  test("single bounds and explicit parcel sizes", () => {
    expect(parsed("up to .5 acres")).toEqual({ ...land, maxParcelAcres: 0.5 });
    expect(parsed("parcels ≥ .5 acres and ≤ 1.5 acres")).toEqual({ ...land, minParcelAcres: 0.5, maxParcelAcres: 1.5 });
    expect(parsed("parcels of at least 1.25 acres")).toEqual({ ...land, minParcelAcres: 1.25 });
    expect(parsed("5+ acres per parcel")).toEqual({ ...land, minParcelAcres: 5 });
    expect(parsed("10-acre lots")).toEqual({ ...land, land: "lot", minParcelAcres: 10, maxParcelAcres: 10 });
    expect(parsed("ranch owners with a maximum of 1,200 acres")).toEqual({ ...land, land: "rural", maxParcelAcres: 1200 });
  });

  test("a combined minimum stays independent of the size of each tract", () => {
    expect(parsed("land owners with 10+ acres")).toEqual({ ...land, minAcres: 10 });
    expect(parsed("ranch owners with 100+ acres")).toEqual({ ...land, land: "rural", minAcres: 100 });
    expect(parsed("5 to 10 acre tracts with 30 acres combined")).toEqual({ ...land, minParcelAcres: 5, maxParcelAcres: 10, minAcres: 30 });
    expect(parsed("between 5 and 10 acres in total")).toBeUndefined();
    expect(parsed("5 to 10 total acres")).toBeUndefined();
    expect(parsed("up to 10 acres combined")).toBeUndefined();
  });
});

describe("Midland land ownership and indexed searches", () => {
  const now = Date.parse("2026-12-01");
  const land: Definition = { county: "Midland", who: "land" };
  const lot = (owner: string, over: Partial<Condensed> = {}): Condensed => ({
    id: owner, owner, siteAddress: "Lot 1", ownerOccupied: false, companyOwned: isCompanyOwner(owner),
    useCode: "C1", mailing: { city: "Midland", state: "TX", zip: "79701-9999" }, acres: 4, ...over,
  });

  test("both owners of one eight-acre lot meet the parcel range, each with a four-acre interest", () => {
    const def = { ...land, minParcelAcres: 5, maxParcelAcres: 8, unimproved: true };
    const rows = groupOwners(["BAKER A", "DAVIS B"].map((name) => lot(name, { tractAcres: 8, marketValueCents: 500_000 })), now).owners;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const parcel = row.landParcels![0];
      expect(matchesTract(parcel, def)).toBe(true);
      expect(selectLand(row, def, now)).toMatchObject({
        property: { acres: 4, tractAcres: 8 }, totalValueCents: 500_000,
        why: expect.stringContaining("8 acres total, 4 acres owned, share worth $5,000"),
      });
      expect(selectLand(row, { ...land, maxParcelAcres: 4 }, now)).toBeUndefined();
      expect(selectLand(row, { ...def, minAcres: 5 }, now)).toBeUndefined();
    }
  });

  test("ranking by tract size and ownership totals stay separate, including when the selection changes", () => {
    const { owners: [row] } = groupOwners([
      lot("BAKER A", { id: "shared", acres: 4, tractAcres: 8, useCode: "D1" }),
      lot("BAKER A", { id: "owned", acres: 6, useCode: "D1" }),
    ], now);
    const rural: Definition = { ...land, land: "rural" };
    expect(row.tops.rural?.parcelId).toBe("shared");
    expect(selectLand(row, { ...rural, minAcres: 10 }, now)).toMatchObject({
      property: { parcelId: "shared" }, why: expect.stringContaining("10 acres owned across all parcels"),
    });
    expect(selectLand(row, { ...rural, minAcres: 11 }, now)).toBeUndefined();
    expect(selectLand(row, { ...rural, maxParcelAcres: 6 }, now)?.why).toBe("Rural tract, 6 acres");
  });

  test.each([
    ["JOHN CHURCH", "individual"],
    ["CHURCH JOHN", "individual"],
    ["USA HOLDINGS LLC", "company"],
    ["SOUTHWEST HOUSING LLC", "company"],
    ["UNIVERSITY PARK LP", "company"],
    ["CHURCH STREET INVESTMENTS LLC", "company"],
  ] as const)(
    "retains private holder %s when indexing and selecting", (name, landOwner) => {
      const row = groupOwners([lot(name)], now).owners[0];
      expect(facetsOf(row, now)).toContainEqual(expect.objectContaining({ facet: "land" }));
      const def: Definition = { ...land, landOwner };
      expect(matchesLandOwner(landOwnerFacts(row), def)).toBe(true);
      expect(selectLand(row, def, now)?.parcels).toHaveLength(1);
    },
  );

  test.each(["CITY OF MIDLAND", "MIDLAND COUNTY", "MIDLAND I.S.D.", "MIDLAND COLLEGE", "FIRST BAPTIST CHURCH", "CHURCH OF CHRIST", "MIDLAND HOUSING AUTHORITY"])(
    "still excludes institution %s", (name) => {
      const row = groupOwners([lot(name)], now).owners[0];
      expect(facetsOf(row, now).some((f) => f.facet === "land")).toBe(false);
      expect(selectLand(row, land, now)).toBeUndefined();
    },
  );

  test("compact ownership filters match the underlying mailing location, ZIP, and holdings", () => {
    const [local, texas, elsewhere, unknown] = groupOwners([
      lot("GARCIA FAMILY TRUST"),
      lot("HILL LLC", { mailing: { city: "Odessa", state: "Texas" } }),
      lot("BROWN J", { mailing: { state: "NM" } }),
      lot("GOOD K", { mailing: {} }),
    ], now).owners.map(landOwnerFacts);
    expect(matchesLandOwner(local, { ...land, landOwner: "trust", landMail: "local", exclusiveLand: true, zips: ["79701"] })).toBe(true);
    expect(matchesLandOwner({ ...local, exclusive: false }, { ...land, exclusiveLand: true })).toBe(false);
    expect(matchesLandOwner(texas, { ...land, companyOwned: true, landMail: "texas", outOfState: false })).toBe(true);
    expect(matchesLandOwner(elsewhere, { ...land, outOfState: true, landMail: "outside" })).toBe(true);
    expect(matchesLandOwner(unknown, { ...land, landMail: "texas" })).toBe(false);
  });
});
