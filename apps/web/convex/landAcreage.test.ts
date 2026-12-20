import { describe, expect, test } from "vitest";
import { acresText, guessDefinition, landParcelFilter, qualifyingAcres } from "./lib/outreach";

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
