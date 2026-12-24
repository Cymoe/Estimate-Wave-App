import { afterEach, describe, expect, test, vi } from "vitest";
import { outreachCsv, textingCsv } from "../src/components/outreach/outreachCsv";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";
import { actAs } from "./lib/actor";
import { findTool } from "./lib/mcpTools";
import { addressKey, looseKey } from "./lib/parcels";
import { isSampleNumber, sampleFor } from "./lib/outreachSample";
import { syncContactSignals } from "./lib/contactSignals";
import { personFromResearch, readResearch } from "./lib/research";
import { DealIndex, monthsBetween, FREE_LOOKUPS, COMPANY_UNLOCK_CENTS, UNLOCK_CENTS, phonesCost, AddressCounter, SellerGrouper, recentDeeds, soldKindOf, facetFor, propertyFor, OccupantGrouper, OwnerGrouper, careOf, definitionFromArgs, defaultTitle, designersOn, displayName, dollarsIn, facetsOf, familyKey, groupOwners, guessDefinition, listOrder, mailKey, matches, occupantsOn, ownerKey, parcelsIn, sameParty, shortMoney, tradesForSignal, underFloor, why, withSignal, type Condensed, type Definition, type OwnerRow } from "./lib/outreach";
import { applyEmailCheck, MISSED_BEFORE, CREDIT_WAIT, cleanCompany, sameCompany, checkEmails, checkPhones, checkPhonesWith, cobaltSos, comptrollerTexas, enformion, expectedNames, fullTitle, guarded, hunter, leadMagic, leadMagicMobile, lineFrom, PRACTICE_SKIP, lineOwner, paced, sourceFetch, isCompanyName, plainName, TX_TAXPAYER_LIST, openSosData, agentAsPerson, BUSY_RETRY_MS, samePerson, scrubPhones, standsAlone, tracerfyDnc, tracerfyKey, phoneScrub, tracerfy, streetAddress, trestleRealContact, twilioLookup, vendors, waterfall, zeroBounce, type TraceInput } from "./lib/skipTrace";
import { enqueueApproved, CHANGES_MAX, GIVE_UP_AFTER_MS, GIVE_UP_ERROR, OWNER_CAP, OWNER_CAP_ERROR, CANCELLED_ERROR, SAMPLE_LEFT_OUT, STUCK_ERROR, UNPAID_ERROR, WHO_RUNS_IT, CREDIT_PROBE_MS, STOPPED_ERROR } from "./outreach";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const NOW = Date.parse("2026-11-05T15:00:00.000Z");

/** A parcel as the rebuild condenses it. */
const parcel = (id: string, over: Partial<Condensed> = {}): Condensed => ({
  id,
  siteAddress: `${id} SPRUCE AV`,
  street: "SPRUCE AV",
  useCode: "A1",
  owner: "COLE JANE",
  mailing: { address: `${id} SPRUCE AV`, city: "MIDLAND", state: "TX", zip: "79705" },
  ownerOccupied: true,
  companyOwned: false,
  marketValueCents: 30_000_000,
  deedDate: "2018-04-02",
  ...over,
});

/** The twelve parcels every grouping test reads. */
const ROLL: Condensed[] = [
  // A wealthy homeowner.
  parcel("1", { owner: "VANCE ROBERT & LINDA", marketValueCents: 120_000_000 }),
  // A modest one.
  parcel("2", { owner: "REYES SAMUEL", marketValueCents: 18_000_000, deedDate: "2026-10-10" }),
  // An absentee owner in New Mexico.
  parcel("3", { owner: "ORTIZ MARIA", ownerOccupied: false, mailing: { address: "9 MESA DR", city: "HOBBS", state: "NM", zip: "88240" } }),
  // One LLC with three homes, all billed to its office.
  parcel("4", { owner: "NUKA HIVA LLC", companyOwned: true, ownerOccupied: false, mailing: { address: "100 WALL ST STE 4", city: "MIDLAND", state: "TX", zip: "79701" } }),
  parcel("5", { owner: "NUKA HIVA LLC &", companyOwned: true, ownerOccupied: false, mailing: { address: "100 Wall Street Suite 4", city: "MIDLAND", state: "TX", zip: "79701" } }),
  parcel("6", { owner: "NUKA HIVA LLC", companyOwned: true, ownerOccupied: false, street: "ELM ST", siteAddress: "6 ELM ST", mailing: { address: "100 WALL ST", city: "MIDLAND", state: "TX", zip: "79701" } }),
  // A management office: five parcels from three owners, named on the c/o line.
  ...["7", "8", "9", "10", "11"].map((id, i) =>
    parcel(id, {
      owner: ["PARK HOLDINGS LP", "SMITH JOHN", "SMITH JOHN", "DOE ANN", "DOE ANN"][i],
      companyOwned: i === 0,
      ownerOccupied: false,
      useCode: i === 0 ? "B1" : "A1",
      marketValueCents: i === 0 ? 240_000_000 : 20_000_000,
      mailing: { address: "C/O ACME MANAGEMENT", city: "MIDLAND", state: "TX", zip: "79701" },
    }),
  ),
  // A shopping center.
  parcel("12", { owner: "OAK PLAZA LLC", companyOwned: true, ownerOccupied: false, useCode: "F1", siteAddress: "12 MIDKIFF RD", street: "MIDKIFF RD", marketValueCents: 300_000_000, deedDate: "2026-09-01", mailing: { address: "1 MAIN ST", city: "DALLAS", state: "TX", zip: "75201" } }),
  // The city, owning four parcels: not an investor.
  ...["13", "14", "15", "16"].map((id) => parcel(id, { owner: "CITY OF MIDLAND", companyOwned: true, ownerOccupied: false, useCode: "F1", mailing: { address: "300 N LORAINE ST", city: "MIDLAND", state: "TX", zip: "79701" } })),
  // A homebuilder with three spec homes: not an investor either.
  ...["17", "18", "19"].map((id) => parcel(id, { owner: "BETENBOUGH HOMES LLC", companyOwned: true, ownerOccupied: false, mailing: { address: "6305 82ND ST", city: "LUBBOCK", state: "TX", zip: "79424" } })),
];

describe("grouping the roll into owners", () => {
  test("one spelling for an owner and for a mailing address; the c/o name", () => {
    expect(ownerKey("NUKA HIVA LLC &")).toBe("NUKA HIVA LLC");
    expect(ownerKey("Smith, John ET AL")).toBe("SMITH JOHN");
    expect(ownerKey("DOE ANN ETUX")).toBe("DOE ANN");
    expect(mailKey({ address: "100 Wall Street Suite 4", zip: "79701-1234" })).toBe("100 WALL ST|79701");
    expect(mailKey({ address: "100 WALL ST STE 4", zip: "79701" })).toBe("100 WALL ST|79701");
    expect(mailKey({})).toBeUndefined();
    expect(careOf("C/O ACME MANAGEMENT")).toBe("ACME MANAGEMENT");
    expect(careOf("% Acme Management, ")).toBe("ACME MANAGEMENT");
    expect(careOf("100 WALL ST")).toBeUndefined();
    expect(displayName("OAK PLAZA LLC")).toBe("Oak Plaza LLC");
    expect(displayName("VANCE ROBERT & LINDA")).toBe("Vance Robert & Linda");
    expect(shortMoney(420_000_000)).toBe("$4.2M");
    expect(shortMoney(85_000_000)).toBe("$850K");
    expect(shortMoney(5_267_400)).toBe("$52,674");
  });

  test("owners, offices and their facets", () => {
    const { owners, facets } = groupOwners(ROLL, NOW);
    const byName = Object.fromEntries(owners.map((o) => [o.name, o]));
    const on = (name: string) => (facets.get(byName[name].key) ?? []).map((f) => f.facet).sort();

    expect(on("Vance Robert & Linda")).toEqual(["homeowner"]);
    expect(byName["Vance Robert & Linda"].homeValueCents).toBe(120_000_000);
    // Bought last month: a buyer too.
    expect(on("Reyes Samuel")).toEqual(["buyer", "homeowner"]);
    expect(on("Ortiz Maria")).toEqual(["absentee", "out_of_state"]);
    expect(byName["Ortiz Maria"]).toMatchObject({ outOfState: true, rentalValueCents: 30_000_000, ownerOccupied: false });
    // The three NUKA HIVA parcels share an owner and (once spelled one way) a mailing address.
    expect(byName["Nuka Hiva LLC"]).toMatchObject({ parcels: 3, residential: 3, company: true, streets: ["SPRUCE AV", "ELM ST"] });
    expect(on("Nuka Hiva LLC")).toEqual(["investor"]);
    // The office is its own row, named from the c/o line, on top of the owners billed there.
    expect(byName["ACME MANAGEMENT"]).toMatchObject({ kind: "office", parcels: 5, owners: 3, multifamily: 1, residential: 4 });
    expect(on("ACME MANAGEMENT")).toEqual(["office"]);
    expect(byName["Smith John"]).toMatchObject({ parcels: 2, kind: "owner" });
    expect(on("Park Holdings LP")).toEqual(["investor", "multifamily"]);
    expect(on("Oak Plaza LLC")).toEqual(["buyer", "commercial", "investor"]);
    expect(byName["Oak Plaza LLC"]).toMatchObject({ commercial: 1, commercialValueCents: 300_000_000, tops: { commercial: { address: "12 MIDKIFF RD", useCode: "F1" } } });
    // Two homes rented out in town: absentee, not out of state, not (yet) an investor.
    expect(on("Smith John")).toEqual(["absentee"]);
    // The city owns four parcels and isn't an investor; its buildings are still commercial.
    expect(on("City Of Midland")).toEqual(["commercial"]);
    expect(on("Betenbough Homes LLC")).toEqual(["builder"]);
    expect(owners).toHaveLength(11);
  });

  test("governments, districts and lenders hold parcels without being investors", () => {
    const holder = (name: string): OwnerRow => ({
      key: name,
      kind: "owner",
      name,
      company: true,
      mailing: { address: "500 N LORAINE ST", city: "MIDLAND", state: "TX", zip: "79701" },
      parcels: 28,
      residential: 0,
      multifamily: 0,
      commercial: 28,
      totalValueCents: 2_810_000_000,
      maxValueCents: 2_810_000_000,
      commercialValueCents: 2_810_000_000,
      ownerOccupied: false,
      outOfState: false,
      useCodes: ["F1"],
      streets: ["N LORAINE ST"],
      tops: {},
    });
    const facets = (name: string) => facetsOf(holder(name), NOW).map((f) => f.facet);
    // The roll writes the county's own name without "County of".
    for (const name of ["Midland County", "Midland County Hospital District", "Midland Independent School District", "Permian Basin Municipal Utility District", "Midland Memorial Foundation", "First Federal Credit Union", "Fairview Cemetery"]) {
      expect(facets(name), name).toEqual(["commercial"]);
    }
    // A company with a government word inside its name is still an investor; with 28 buildings it's a portfolio owner too, where the city with as many is not.
    for (const name of ["County Line Investments LLC", "District Holdings LLC", "Federal Street Partners LP"]) {
      expect(facets(name), name).toEqual(["investor", "commercial", "portfolio"]);
    }
    expect(facetsOf(holder("District Holdings LLC"), NOW).find((f) => f.facet === "portfolio")!.sort).toBe(28 * 1e9 + 1e9 - 1);
    expect(underFloor(holder("District Holdings LLC"), { county: "Midland", who: "portfolio", minParcels: 30 }, "portfolio")).toBe(true);
    expect(matches({ ...holder("District Holdings LLC"), parcels: 30, commercial: 2 }, { county: "Midland", who: "portfolio", minParcels: 3 }, "portfolio", NOW)).toBe(false);
    // Read top-down by holdings, an investor list with a floor stops at the first owner under it; by value, the rest do.
    const four = { ...holder("Four Corners LLC"), parcels: 4 };
    expect(underFloor(four, { county: "Midland", who: "investor", minParcels: 5 }, "investor")).toBe(true);
    expect(underFloor(four, { county: "Midland", who: "investor", minParcels: 4 }, "investor")).toBe(false);
    expect(underFloor(four, { county: "Midland", who: "investor", companyOwned: true }, "investor")).toBe(false);
    // Landlords: homes they rent out, not buildings; the one they live in doesn't count.
    const landlord = { ...holder("Rentals Of Midland LLC"), parcels: 4, residential: 4, commercial: 0, ownerOccupied: false };
    const rentals = { county: "Midland", who: "investor" as const, minParcels: 3, minRentals: 3 };
    expect(matches(landlord, rentals, "investor", NOW)).toBe(true);
    expect(matches({ ...landlord, ownerOccupied: true, residential: 3 }, rentals, "investor", NOW)).toBe(false);
    expect(matches(holder("District Holdings LLC"), rentals, "investor", NOW)).toBe(false);
    expect(defaultTitle(rentals)).toBe("Landlords with 3+ rental homes, Midland");
    expect(definitionFromArgs({ who: "investor", min_rentals: 3 })).toMatchObject({ who: "investor", minRentals: 3 });
    expect(underFloor(four, { county: "Midland", who: "builder", minParcels: 5 }, "builder")).toBe(true);
    expect(underFloor(four, { county: "Midland", who: "commercial", minValueCents: 3_000_000_000 }, "commercial")).toBe(true);
    expect(underFloor(four, { county: "Midland", who: "commercial", minValueCents: 2_000_000_000 }, "commercial")).toBe(false);
    expect(underFloor(four, { county: "Midland", who: "recent_buyer", minValueCents: 9_000_000_000 }, "buyer")).toBe(false);
  });

  test("pass one finds only the office; pass two hands its rows out and lets them go", () => {
    const counter = new AddressCounter().addAll(ROLL);
    // ACME's address: five parcels from three owners. The city's four and the LLC's three are one owner each.
    expect([...counter.candidates()]).toEqual(["C/O ACME MANAGEMENT|79701"]);
    const grouper = new OwnerGrouper(counter.candidates()).addAll(ROLL);
    expect(grouper.size).toBe(11);
    const rows = [...grouper.rows(NOW)];
    expect(rows.map((r) => r.owner.name).sort()).toContain("ACME MANAGEMENT");
    expect(rows).toHaveLength(11);
    expect(grouper.size).toBe(0);
    // An address nobody flagged gets no office row, however many parcels it carries.
    const none = new OwnerGrouper(new Set()).addAll(ROLL);
    expect([...none.rows(NOW)].map((r) => r.owner.kind)).not.toContain("office");
  });

  test("a definition from what the assistant or a tool sends, in dollars", () => {
    expect(definitionFromArgs({ who: "wealthy", min_value: 1_500_000, zips: ["79705-1234"], limit: 900 })).toEqual({
      county: "Midland",
      who: "wealthy",
      minValueCents: 150_000_000,
      zips: ["79705"],
      limit: 500,
    });
    expect(definitionFromArgs({ who: "commercial", use_codes: ["f2"], streets: ["Midkiff Rd"] })).toMatchObject({ useCodes: ["F2"], streets: ["Midkiff Rd"] });
    expect(() => definitionFromArgs({ who: "doctors" })).toThrow(/who must be one of/);
    expect(() => definitionFromArgs({ who: "custom" })).toThrow(/use code/);
    expect(() => definitionFromArgs({ who: "wealthy", min_value: "a lot" })).toThrow(/min_value/);
    expect(() => definitionFromArgs({ who: "wealthy", min_value: 5, max_value: 1 })).toThrow(/above/);
    expect(defaultTitle({ county: "Midland", who: "wealthy", minValueCents: 150_000_000 })).toBe("Wealthy homeowners over $1.5M, Midland");
    expect(defaultTitle({ county: "Midland", who: "manager" })).toBe("Property managers, Midland");
    expect(defaultTitle({ county: "Midland", who: "investor", companyOwned: true, minParcels: 5 })).toBe("Company investors with 5+ properties, Midland");
    expect(defaultTitle({ county: "Midland", who: "investor", companyOwned: false, outOfState: true })).toBe("Out-of-state individual investors, Midland");
    expect(defaultTitle({ county: "Midland", who: "commercial", companyOwned: true, minValueCents: 500_000_000 })).toBe("Commercial property owners (companies) over $5M, Midland");
  });

  test("storage and industrial owners are lists of their own, told apart by the land code and the state's code, with who has been buying", () => {
    const co = (owner: string, over: Partial<Condensed>) => ({ owner, companyOwned: true, ownerOccupied: false, useCode: "F1", mailing: { address: `${owner} OFFICE`, city: "MIDLAND", state: "TX", zip: "79701" }, ...over });
    const roll: Condensed[] = [
      // Mini-storage by the district's land code: two parcels, one bought this year.
      parcel("s1", co("A OK SELF STORAGE INC", { landUse: "CWH03", marketValueCents: 238_000_000, deedDate: "2008-05-15" })),
      parcel("s2", co("A OK SELF STORAGE INC", { landUse: "CWH03", marketValueCents: 33_000_000, deedDate: "2026-02-03" })),
      // No land code on the building: its name says storage. The house it also owns is a house.
      parcel("s3", co("2 LP STORAGE LLC", { marketValueCents: 62_000_000, deedDate: "2020-06-17", boughtFrom: "MITCHELL ORVIL S & RUTH" })),
      parcel("s4", co("2 LP STORAGE LLC", { useCode: "A1", marketValueCents: 33_000_000, deedDate: "2026-09-08" })),
      // A storage company on industrial-priced land is storage, not industrial.
      parcel("s5", co("KELLER STORAGE PARTNERS LP", { landUse: "CID04", marketValueCents: 67_000_000, deedDate: "2025-08-18" })),
      // An operator's LLC: four small parcels bought four years ago, none worth much on its own. The name on the sign is known.
      ...["k1", "k2", "k3", "k4"].map((id, i) => parcel(id, co("KOSF II MIDLAND LLC", { landUse: "CWH03", siteAddress: `${1901 + i * 2} W FLORIDA AV`, marketValueCents: (8 + i) * 1_000_000, deedDate: i < 2 ? "2022-11-15" : "2023-01-03", boughtFrom: i < 2 ? "MIDLAND LOCK STORAGE LLC" : "MIDLAND TEXAS SELF STORAGE LLC", mailing: { address: "10301 WAYZATA BLVD", city: "MINNETONKA", state: "MN", zip: "55305" } }))),
      // Neither the land code nor the owner's name says storage: the sales-tax permit at the address does, and names it.
      parcel("r1", co("ANZO INVESTMENTS LLC", { landUse: "CSV99", siteAddress: "9913 W COUNTY RD 157", marketValueCents: 40_000_000, deedDate: "2018-04-25" })),
      // Industrial by the state's code, and a warehouse by the land code; two bought in the last five years.
      parcel("i1", co("GGB LEASING LP", { useCode: "F2", landUse: "CWH06", marketValueCents: 131_000_000, deedDate: "2024-01-12", boughtFrom: "PROPETRO SERVICES INC" })),
      parcel("i2", co("GGB LEASING LP", { landUse: "CWH04", marketValueCents: 246_000_000, deedDate: "2025-06-06", boughtFrom: "PROPETRO SERVICES INC" })),
      parcel("i3", co("TEAM CON LTD", { useCode: "F2", marketValueCents: 1_056_000_000, deedDate: "2018-01-25" })),
      // A house on land priced as warehouse land is a house; a shop is neither; nor is a church (the CIN codes are institutions).
      parcel("x1", { owner: "SALCIDO DAVID", landUse: "CWH06" }),
      parcel("x2", co("OAK PLAZA LLC", { landUse: "CRT08", marketValueCents: 300_000_000 })),
      parcel("x3", co("FIRST PRESBYTERIAN", { landUse: "CIN01", marketValueCents: 628_000_000 })),
    ];
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const storageAt = new Map([[addressKey("9913 W COUNTY RD 157"), "Desert RV And Boat Storage"]]);
    const { owners, facets } = groupOwners(roll, NOW, { storageAt });
    const by = Object.fromEntries(owners.map((o) => [o.name, o]));
    const on = (name: string) => (facets.get(by[name].key) ?? []).map((f) => f.facet).sort();
    const ranked = (facet: string) =>
      owners
        .map((o) => ({ o, f: (facets.get(o.key) ?? []).find((x) => x.facet === facet) }))
        .filter((x) => x.f)
        .sort((a, b) => b.f!.sort - a.f!.sort)
        .map((x) => x.o.name);
    // Whoever holds the most first: the operator's four small parcels outrank everyone's single big one.
    expect(ranked("storage")).toEqual(["Kosf II Midland LLC", "A Ok Self Storage INC", "Keller Storage Partners LP", "2 LP Storage LLC", "Anzo Investments LLC"]);
    expect(ranked("industrial")).toEqual(["Ggb Leasing LP", "Team Con LTD"]);
    // Still commercial owners too; the house, the shop and the church are on neither new list.
    expect(on("A Ok Self Storage INC")).toEqual(expect.arrayContaining(["commercial", "storage"]));
    expect(on("Oak Plaza LLC")).not.toEqual(expect.arrayContaining(["storage"]));
    expect(on("First Presbyterian")).not.toEqual(expect.arrayContaining(["industrial"]));
    expect(by["Salcido David"]).not.toHaveProperty("industrial");

    expect(by["A Ok Self Storage INC"]).toMatchObject({ storage: 2, storageValueCents: 238_000_000, storageDeed: "2026-02-03", storageRecent: 1 });
    // The house bought in September isn't a storage purchase: the storage deed is the building's.
    expect(by["2 LP Storage LLC"]).toMatchObject({ storage: 1, storageDeed: "2020-06-17", latestDeed: "2026-09-08" });
    expect(by["2 LP Storage LLC"].storageRecent).toBeUndefined();
    expect(by["Ggb Leasing LP"]).toMatchObject({ industrial: 2, industrialValueCents: 246_000_000, industrialDeed: "2025-06-06", industrialRecent: 2 });
    // The name on the sign: from the operators known, or the sales-tax permit at the address. An owner whose own name says it needs none.
    expect(by["Kosf II Midland LLC"]).toMatchObject({ storage: 4, storageRecent: 4, brand: "KO Storage" });
    expect(by["Anzo Investments LLC"]).toMatchObject({ storage: 1, brand: "Desert RV And Boat Storage" });
    expect(by["A Ok Self Storage INC"].brand).toBeUndefined();

    // Why they're on the list: the name people know, what they hold, and what they've been buying.
    // Where the deed history has been read, who they bought from: each seller once, the newest purchase first.
    expect(by["Kosf II Midland LLC"].storageFrom).toEqual([{ name: "Midland Texas Self Storage LLC", date: "2023-01-03" }, { name: "Midland Lock Storage LLC", date: "2022-11-15" }]);
    expect(by["Ggb Leasing LP"].industrialFrom).toEqual([{ name: "Propetro Services INC", date: "2025-06-06" }]);
    expect(by["A Ok Self Storage INC"].storageFrom).toBeUndefined();
    expect(why(by["Kosf II Midland LLC"], "storage")).toBe(
      "KO Storage · 4 storage properties, the biggest worth $110K; bought 4 in the last 5 years, the newest Jan 2023, from Midland Texas Self Storage LLC and Midland Lock Storage LLC",
    );
    expect(why(by["A Ok Self Storage INC"], "storage")).toBe("2 storage properties, the biggest worth $2.4M; bought Feb 2026");
    expect(why(by["2 LP Storage LLC"], "storage")).toBe("Storage property worth $620K; last bought Jun 2020 from Mitchell Orvil S & Ruth");
    expect(why(by["Ggb Leasing LP"], "industrial")).toBe("2 industrial buildings, the biggest worth $2.5M; bought 2 in the last 5 years, the newest Jun 2025, from Propetro Services INC");
    expect(why(by["Team Con LTD"], "industrial")).toBe("Industrial building worth $10.6M; last bought Jan 2018");

    // "Bought in the last five years" reads the storage building's deed, not the owner's newest of anything.
    const buyers = { county: "Midland", who: "storage" as const, deedWithinDays: 1826 };
    expect(owners.filter((o) => on(o.name).includes("storage") && matches(o, buyers, "storage", NOW)).map((o) => o.name).sort()).toEqual(["A Ok Self Storage INC", "Keller Storage Partners LP", "Kosf II Midland LLC"]);
    // "Two or more" counts storage properties, not everything they own; once under it, the read can stop. A value floor never stops it (the order isn't by value).
    const two = { county: "Midland", who: "storage" as const, minParcels: 2 };
    expect(owners.filter((o) => on(o.name).includes("storage") && matches(o, two, "storage", NOW)).map((o) => o.name).sort()).toEqual(["A Ok Self Storage INC", "Kosf II Midland LLC"]);
    expect(underFloor(by["Keller Storage Partners LP"], two, "storage")).toBe(true);
    expect(underFloor(by["Kosf II Midland LLC"], { county: "Midland", who: "storage", minValueCents: 100_000_000 }, "storage")).toBe(false);
    expect(matches(by["Kosf II Midland LLC"], { county: "Midland", who: "storage", minValueCents: 100_000_000 }, "storage", NOW)).toBe(false);
    expect(listOrder({ county: "Midland", who: "storage" }).label).toBe("most properties first");
    expect(listOrder({ county: "Midland", who: "industrial" }).label).toBe("most properties first");
  });

  test("a self-storage permit on a property the district codes as a home makes its owner a storage owner too, under the permit's name", () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const home = (owner: string, siteAddress: string) => ({ owner, companyOwned: false, ownerOccupied: true, useCode: "A2", siteAddress, mailing: { address: siteAddress, city: "MIDLAND", state: "TX", zip: "79706" }, marketValueCents: 33_881_000 });
    const roll: Condensed[] = [
      // Bobby's RV & Boat Storage: ten acres the district codes as a mobile-home homesite, its self-storage permit at the address.
      parcel("b1", home("WILLIS ROBERT L JR", "3215 S COUNTY RD 01222")),
      // A house with a shop selling storage sheds (a storage word in its name, not the self-storage code): a home only.
      parcel("b2", home("SMITH JANE", "100 OAK ST")),
    ];
    const storageAt = new Map([
      [addressKey("3215 S COUNTY ROAD 1222"), "Bobby's RV & Boat Storage"],
      [addressKey("100 OAK ST"), "Storage Sheds Of Texas"],
    ]);
    const selfStorageAt = new Set([addressKey("3215 S COUNTY ROAD 1222")]);
    const { owners, facets } = groupOwners(roll, NOW, { storageAt, selfStorageAt });
    const by = Object.fromEntries(owners.map((o) => [o.name, o]));
    const on = (name: string) => (facets.get(by[name].key) ?? []).map((f) => f.facet).sort();
    expect(by["Willis Robert L Jr"]).toMatchObject({ storage: 1, brand: "Bobby's RV & Boat Storage" });
    expect(on("Willis Robert L Jr")).toEqual(expect.arrayContaining(["storage", "homeowner"]));
    expect(by["Smith Jane"].storage).toBeUndefined();
    expect(on("Smith Jane")).not.toContain("storage");
  });

  test("every sale an owner made, with how long they held it: the flippers, and the most active buyers", () => {
    expect(monthsBetween("2024-01-15", "2024-09-14")).toBe(7);
    expect(monthsBetween("2024-01-15", "2024-09-15")).toBe(8);
    const deals = new DealIndex(() => true).addAll([
      // Quick Flip LLC bought 12 Elm in Jan 2025 from Old Owner, sold it to New Family 8 months later.
      { parcelId: "e1", address: "12 ELM ST", useCode: "A1", owner: "NEW FAMILY", deeds: [{ seller: "QUICK FLIP LLC", date: "2025-09-20" }, { seller: "OLD OWNER", date: "2025-01-10" }, { seller: "FIRST BUILDER", date: "1998-03-01" }] },
      // And held 7 Oak for 4 years: a sale, not a flip.
      { parcelId: "o1", address: "7 OAK AVE", useCode: "A1", owner: "SOMEBODY", deeds: [{ seller: "QUICK FLIP LLC", date: "2025-06-01" }, { seller: "ANOTHER", date: "2021-05-01" }] },
    ]);
    const sold = deals.for(ownerKey("QUICK FLIP LLC"));
    expect(sold.map((x) => [x.address, x.heldMonths])).toEqual([
      ["12 ELM ST", 8],
      ["7 OAK AVE", 49],
    ]);
    expect(deals.flips(ownerKey("QUICK FLIP LLC"), NOW)).toBe(1);
    // Old Owner held 12 Elm for 26 years: no flip.
    expect(deals.for(ownerKey("OLD OWNER"))[0].heldMonths).toBe(322);
    expect(deals.flips(ownerKey("OLD OWNER"), NOW)).toBe(0);
    // The first owner on file has no purchase on file, so no hold time.
    expect(deals.for(ownerKey("FIRST BUILDER"))[0].heldMonths).toBeUndefined();

    // The lists: a flipper on their row, and an owner who bought twice lately.
    const base = groupOwners([parcel("x1", { owner: "QUICK FLIP LLC", companyOwned: true, ownerOccupied: false })], NOW).owners[0];
    const flipper = { ...base, soldBefore: sold, flips: 1 };
    expect(facetsOf(flipper, NOW).map((f) => f.facet)).toContain("flipper");
    expect(why(flipper, "flipper")).toBe("Resold 1 property within 2 years of buying: sold 12 Elm St Sep 2025, 8 months after buying it");
    const recent = new Date(NOW - 200 * 24 * 3600_000).toISOString().slice(0, 10);
    const older = new Date(NOW - 900 * 24 * 3600_000).toISOString().slice(0, 10);
    const buyer = groupOwners(
      [
        parcel("b1", { owner: "BUSY BUYER LLC", companyOwned: true, ownerOccupied: false, deedDate: recent }),
        parcel("b2", { owner: "BUSY BUYER LLC", companyOwned: true, ownerOccupied: false, deedDate: recent, mailing: { address: "b1 SPRUCE AV", city: "MIDLAND", state: "TX", zip: "79705" } }),
        parcel("b3", { owner: "SLOW BUYER LLC", companyOwned: true, ownerOccupied: false, deedDate: recent }),
        parcel("b4", { owner: "SLOW BUYER LLC", companyOwned: true, ownerOccupied: false, deedDate: older, mailing: { address: "b3 SPRUCE AV", city: "MIDLAND", state: "TX", zip: "79705" } }),
      ],
      NOW,
    );
    const by = Object.fromEntries(buyer.owners.map((o) => [o.name, o]));
    expect(by["Busy Buyer LLC"].boughtRecent).toBe(2);
    expect(facetsOf(by["Busy Buyer LLC"], NOW).map((f) => f.facet)).toContain("active_buyer");
    expect(by["Slow Buyer LLC"].boughtRecent).toBe(1);
    expect(facetsOf(by["Slow Buyer LLC"], NOW).map((f) => f.facet)).not.toContain("active_buyer");
    expect(guessDefinition("show me the flippers")?.definition.who).toBe("flipper");
    expect(guessDefinition("who are the most active buyers")?.definition.who).toBe("active_buyer");
  });

  test("land is its own lists: lots and rural land, by pieces, acres and deeds, and it changes no other list", () => {
    const tx = { address: "PO BOX 5", city: "MIDLAND", state: "TX", zip: "79702" };
    const dallas = { address: "1 MAIN ST", city: "DALLAS", state: "TX", zip: "75201" };
    const roll = [
      // A company with three vacant lots and nothing else.
      parcel("l1", { owner: "LOT HOLDINGS LLC", companyOwned: true, mailing: tx, useCode: "C1", siteAddress: "2 B ST", acres: 0.25, marketValueCents: 4_000_000, deedDate: "2025-06-01", ownerOccupied: false }),
      parcel("l2", { owner: "LOT HOLDINGS LLC", companyOwned: true, mailing: tx, useCode: "C1", siteAddress: "4 B ST", acres: 0.25, marketValueCents: 5_000_000, deedDate: "2019-01-01", ownerOccupied: false }),
      parcel("l3", { owner: "LOT HOLDINGS LLC", companyOwned: true, mailing: tx, useCode: "O1", siteAddress: "6 B ST", acres: 0.5, marketValueCents: 3_000_000, ownerOccupied: false }),
      // A family with a section of pasture, a smaller tract and the home they live in.
      parcel("r1", { owner: "RANCHER JOE", mailing: dallas, useCode: "D1", siteAddress: "ALL, SEC 17, BLK 39-T3S", acres: 640, marketValueCents: 19_200_000, deedDate: "1998-03-03", ownerOccupied: false }),
      parcel("r2", { owner: "RANCHER JOE", mailing: dallas, useCode: "E4", siteAddress: "500 E COUNTY RD 140", acres: 40, marketValueCents: 30_000_000, deedDate: "2010-01-01", ownerOccupied: false }),
      parcel("r3", { owner: "RANCHER JOE", mailing: dallas, useCode: "A1", siteAddress: "9 HOME ST", marketValueCents: 50_000_000, deedDate: "2015-05-05", ownerOccupied: true }),
      // The city holds land too, and sells none.
      parcel("c1", { owner: "CITY OF MIDLAND", companyOwned: true, mailing: tx, useCode: "C1", siteAddress: "1 PARK", acres: 9, ownerOccupied: false }),
    ];
    const by = Object.fromEntries(new OwnerGrouper(new AddressCounter().addAll(roll).candidates()).addAll(roll).finish(NOW).owners.map((o) => [o.name, o]));
    const lots = by["Lot Holdings LLC"];
    // Land is counted apart: no property among `parcels`, no value, no deed the other lists read.
    expect(lots).toMatchObject({ parcels: 0, totalValueCents: 0, land: 3, lots: 3, landAcres: 1, landValueCents: 5_000_000, landDeed: "2025-06-01", landSince: "2018-04-02" });
    expect(lots.rural ?? lots.latestDeed).toBeUndefined();
    expect(facetsOf(lots, NOW).map((f) => f.facet).sort()).toEqual(["acres", "land", "land_buyer", "lot"]);
    const joe = by["Rancher Joe"];
    expect(joe).toMatchObject({ parcels: 1, residential: 1, totalValueCents: 50_000_000, latestDeed: "2015-05-05", land: 2, rural: 2, landAcres: 680, ruralAcres: 680, landSince: "1998-03-03" });
    // His home's lists are what they were; the land adds its own.
    expect(facetsOf(joe, NOW).map((f) => f.facet).sort()).toEqual(["acres", "homeowner", "land", "land_long", "rural"]);
    expect(facetsOf(by["City Of Midland"] ?? Object.values(by).find((o) => /city/i.test(o.name))!, NOW).map((f) => f.facet)).toEqual([]);
    // Each cut reads the facet sorted the way it filters.
    const def = (over: Record<string, unknown>) => ({ county: "Midland", who: "land" as const, ...over });
    expect([def({}), def({ land: "lot" }), def({ land: "rural" }), def({ minAcres: 10 }), def({ deedWithinDays: 365 }), def({ ownedForDays: 7305 }), def({ land: "rural", minAcres: 100 })].map(facetFor)).toEqual(["land", "lot", "rural", "acres", "land_buyer", "land_long", "rural"]);
    expect(matches(lots, def({ land: "lot", minParcels: 3 }), "lot", NOW)).toBe(true);
    expect(matches(lots, def({ land: "rural" }), "land", NOW)).toBe(false);
    expect(matches(lots, def({ minAcres: 10 }), "acres", NOW)).toBe(false);
    expect(underFloor(lots, def({ minAcres: 10 }), "acres")).toBe(true);
    expect(matches(joe, def({ minAcres: 10 }), "acres", NOW)).toBe(true);
    expect(matches(joe, def({ ownedForDays: 7305 }), "land_long", NOW)).toBe(true);
    expect(matches(joe, def({ deedWithinDays: 365 }), "land_buyer", NOW)).toBe(false);
    expect(matches(lots, def({ deedWithinDays: 365 }), "land_buyer", NOW)).toBe(NOW - Date.parse("2025-06-01") <= 365 * 86_400_000);
    // The row shows the land the list is about, and says why in a line.
    expect(propertyFor(joe, "rural")?.address).toBe("ALL, SEC 17, BLK 39-T3S");
    expect(propertyFor(lots, "lot")?.address).toBe("4 B ST");
    expect(why(lots, "lot")).toBe("3 vacant lots, 1 acre in all, the most valuable worth $50,000; last bought Jun 2025");
    expect(why(joe, "rural")).toBe("2 rural tracts, 680 acres in all, the most valuable worth $300K; last bought Jan 2010");
    expect(why(joe, "land_long")).toContain("held since Mar 1998");
    // What people ask for, in their words.
    expect(guessDefinition("vacant lots with 10+ acres")?.definition).toEqual({ county: "Midland", who: "land", land: "lot", minAcres: 10 });
    expect(guessDefinition("land owners with 10+ acres")?.definition).toEqual({ county: "Midland", who: "land", minAcres: 10 });
    expect(guessDefinition("owners of 5+ land parcels")?.definition).toEqual({ county: "Midland", who: "land", minParcels: 5 });
    expect(guessDefinition("unimproved land owners")?.definition).toMatchObject({ who: "land", unimproved: true });
    expect(definitionFromArgs({ who: "land", land: "lot", min_parcel_acres: 1, max_parcel_acres: 4, land_owner: "trust", unimproved: true })).toMatchObject({
      who: "land", land: "lot", minParcelAcres: 1, maxParcelAcres: 4, landOwner: "trust", unimproved: true,
    });
    expect(guessDefinition("vacant land owners")?.definition).toEqual({ county: "Midland", who: "land" });
    expect(guessDefinition("owners of vacant lots")?.definition).toEqual({ county: "Midland", who: "land", land: "lot" });
    expect(guessDefinition("ranch owners with 100+ acres")).toMatchObject({ definition: { who: "land", land: "rural", minAcres: 100 }, title: "Ranch and farm owners with 100+ acres, Midland" });
    expect(definitionFromArgs({ who: "land", land: "rural", min_acres: 10 })).toEqual({ county: "Midland", who: "land", land: "rural", minAcres: 10 });
    expect(() => definitionFromArgs({ who: "investor", min_acres: 10 })).toThrow("who land");
  });

  test("past owners of storage and industrial buildings: everyone the deed history shows sold one, with what, to whom and when", () => {
    const ko = { useCode: "F1", kind: "storage" as const, owner: "KOSF II MIDLAND LLC" };
    const sold = new SellerGrouper().addAll([
      // The chain eeeeeefhan asked for: an owner sold to a storage company, which sold to another, which sold to KO.
      { ...ko, parcelId: "k1", address: "1901 W FLORIDA AV", valueCents: 34_800_000, deeds: [{ seller: "MIDLAND LOCK STORAGE LLC", date: "2022-11-15" }, { seller: "A-ALLRIGHT MINI STORAGE LLC", date: "2021-05-13" }, { seller: "HEJL W GOODRICH", date: "2015-11-30" }] },
      { ...ko, parcelId: "k2", address: "1903 W FLORIDA AV", valueCents: 8_000_000, deeds: [{ seller: "MIDLAND LOCK STORAGE LLC", date: "2022-11-15" }] },
      // A first row that repeats today's owner is no sale, nor is a row that repeats the one above it.
      { parcelId: "i1", address: "500 S MIDKIFF RD", useCode: "F2", valueCents: 90_000_000, kind: "industrial" as const, owner: "GGB LEASING LP", deeds: [{ seller: "GGB LEASING LP", date: "2025-06-06" }, { seller: "HEJL W GOODRICH &", date: "2025-06-06" }, { seller: "HEJL W GOODRICH" }] },
    ]);
    expect(sold.size).toBe(3);
    // Who still holds something on the roll, and where their bill goes: the address with the most parcels.
    const roll = new OwnerGrouper(new Set()).addAll([
      parcel("h1", { owner: "HEJL W GOODRICH &", mailing: { address: "9 OAK ST", city: "MIDLAND", state: "TX", zip: "79701" } }),
      parcel("h2", { owner: "HEJL W GOODRICH", mailing: { address: "PO BOX 5", city: "MIDLAND", state: "TX", zip: "79702" } }),
      parcel("h3", { owner: "HEJL W GOODRICH", mailing: { address: "PO BOX 5", city: "MIDLAND", state: "TX", zip: "79702" } }),
    ]);
    expect(roll.holder("Hejl W Goodrich")).toEqual({ mailing: { address: "PO BOX 5", city: "MIDLAND", state: "TX", zip: "79702" }, parcels: 3 });
    expect(roll.holder("MIDLAND LOCK STORAGE LLC")).toBeUndefined();

    const rows = sold.grouped((name) => roll.holder(name), NOW);
    const by = Object.fromEntries(rows.map((r) => [r.owner.name, r]));
    const ranked = (facet: string) =>
      rows
        .map((r) => ({ name: r.owner.name, f: r.facets.find((x) => x.facet === facet) }))
        .filter((x) => x.f)
        .sort((a, b) => b.f!.sort - a.f!.sort)
        .map((x) => x.name);
    // Newest sale first.
    expect(ranked("storage_seller")).toEqual(["Midland Lock Storage LLC", "A-Allright Mini Storage LLC", "Hejl W Goodrich"]);
    expect(ranked("industrial_seller")).toEqual(["Hejl W Goodrich"]);

    const lock = by["Midland Lock Storage LLC"].owner;
    expect(lock).toMatchObject({ key: "seller:MIDLAND LOCK STORAGE LLC", kind: "seller", company: true, parcels: 2, storage: 2, storageDeed: "2022-11-15", mailing: {}, totalValueCents: 42_800_000 });
    expect(lock.holds).toBeUndefined();
    // The buyer by the name on the sign, with the LLC behind it.
    expect(lock.sales).toEqual([
      { kind: "storage", parcelId: "k1", address: "1901 W FLORIDA AV", useCode: "F1", valueCents: 34_800_000, to: "KO Storage (Kosf II Midland LLC)", date: "2022-11-15" },
      { kind: "storage", parcelId: "k2", address: "1903 W FLORIDA AV", useCode: "F1", valueCents: 8_000_000, to: "KO Storage (Kosf II Midland LLC)", date: "2022-11-15" },
    ]);
    expect(why(lock, "storage_seller")).toBe("Sold 2 storage properties, the newest at 1901 W Florida Av to KO Storage (Kosf II Midland LLC), Nov 2022; owns nothing in Midland County now");
    expect(why(by["A-Allright Mini Storage LLC"].owner, "storage_seller")).toBe("Sold the storage property at 1901 W Florida Av to Midland Lock Storage LLC, May 2021; owns nothing in Midland County now");
    // One person, a storage sale and an industrial one: on both lists, reached at the roll's address.
    const hejl = by["Hejl W Goodrich"].owner;
    expect(hejl).toMatchObject({ company: false, parcels: 2, storage: 1, industrial: 1, holds: 3, mailing: { address: "PO BOX 5" }, latestAt: "2025-06-06" });
    expect(why(hejl, "storage_seller")).toBe("Sold the storage property at 1901 W Florida Av to A-Allright Mini Storage LLC, Nov 2015; still owns 3 properties in Midland County");
    expect(why(hejl, "industrial_seller")).toBe("Sold the industrial building at 500 S Midkiff Rd to Ggb Leasing LP, Jun 2025; still owns 3 properties in Midland County");
    expect(propertyFor(hejl, "storage_seller")).toMatchObject({ parcelId: "k1" });
    expect(propertyFor(hejl, "industrial_seller")).toMatchObject({ parcelId: "i1" });

    // The company behind Atlas Self Storage sold 200 S Norman to KO: both sides by the name people know.
    const norman = new SellerGrouper().addAll([{ ...ko, parcelId: "n1", address: "200 S NORMAN", valueCents: 14_842_000, deeds: [{ seller: "PROPERTY RENEGADES LLC", date: "2023-06-01" }, { seller: "HEJL BETTY TR", date: "2022-03-31" }] }]).grouped(() => undefined, NOW);
    const atlas = norman.find((r) => r.owner.name === "Property Renegades LLC")!.owner;
    expect(atlas.brand).toBe("Atlas Self Storage");
    expect(why(atlas, "storage_seller")).toBe("Sold the storage property at 200 S Norman to KO Storage (Kosf II Midland LLC), Jun 2023; owns nothing in Midland County now");
    const before = norman.find((r) => r.owner.name === "Hejl Betty Tr")!.owner;
    expect(before.brand).toBeUndefined();
    expect(why(before, "storage_seller")).toBe("Sold the storage property at 200 S Norman to Atlas Self Storage (Property Renegades LLC), Mar 2022; owns nothing in Midland County now");
    // And on KO's own row: an operator's commercial parcel is storage whatever its land code, bought from Atlas.
    const kos = groupOwners([parcel("n1", { owner: "KOSF II MIDLAND LLC", companyOwned: true, ownerOccupied: false, useCode: "F1", landUse: "CR00L", siteAddress: "200 S NORMAN", marketValueCents: 14_842_000, deedDate: "2023-06-01", boughtFrom: "PROPERTY RENEGADES LLC", mailing: { address: "10301 WAYZATA BLVD", city: "MINNETONKA", state: "MN", zip: "55305" } })], NOW).owners[0];
    expect(kos).toMatchObject({ storage: 1, brand: "KO Storage", storageFrom: [{ name: "Atlas Self Storage (Property Renegades LLC)", date: "2023-06-01" }] });
    expect(why(kos, "storage")).toBe("KO Storage · Storage property worth $148K; bought Jun 2023 from Atlas Self Storage (Property Renegades LLC)");

    // "Sold in the last five years": by the newest sale of that kind; once past the window the read can stop.
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const lately = { county: "Midland", who: "storage_seller" as const, withinDays: 1826 };
    expect(facetFor(lately)).toBe("storage_seller");
    expect(rows.filter((r) => r.facets.some((f) => f.facet === "storage_seller") && matches(r.owner, lately, "storage_seller", NOW)).map((r) => r.owner.name)).toEqual(["Midland Lock Storage LLC"]);
    expect(underFloor(hejl, lately, "storage_seller")).toBe(true);
    expect(underFloor(lock, lately, "storage_seller")).toBe(false);
    // A value floor never stops the read: the order is by date.
    expect(underFloor(hejl, { county: "Midland", who: "storage_seller", minValueCents: 900_000_000 }, "storage_seller")).toBe(false);
    expect(listOrder({ county: "Midland", who: "industrial_seller" }).label).toBe("newest sale first");
    expect(defaultTitle({ county: "Midland", who: "storage_seller" })).toBe("Past storage owners, Midland");
    expect(guessDefinition("past storage owners")?.definition).toEqual({ county: "Midland", who: "storage_seller" });
    expect(guessDefinition("previous owners of storage units")?.definition).toEqual({ county: "Midland", who: "storage_seller" });
    expect(guessDefinition("who sold a warehouse")?.definition).toEqual({ county: "Midland", who: "industrial_seller" });
    // Today's owners are still today's owners.
    expect(guessDefinition("storage unit owners")?.definition).toEqual({ county: "Midland", who: "storage" });
  });

  test("who sold a commercial building, apartments or a house lately: each its own list, newest sale first", () => {
    // The deeds within the window only, newest first, up to the first one older (a deed of unknown date ends it too).
    expect(recentDeeds([{ seller: "A", date: "2026-03-01" }, { seller: "B", date: "2025-01-10" }, { seller: "C", date: "2019-05-01" }, { seller: "D", date: "2025-06-01" }], "2024-11-05")).toEqual([
      { seller: "A", date: "2026-03-01" },
      { seller: "B", date: "2025-01-10" },
    ]);
    expect(recentDeeds([{ seller: "A" }, { seller: "B", date: "2026-01-01" }], "2024-11-05")).toEqual([]);
    expect([soldKindOf("F1"), soldKindOf("F2"), soldKindOf("B2"), soldKindOf("A1"), soldKindOf("D1")]).toEqual(["commercial", "commercial", "multifamily", "home", undefined]);

    const sold = new SellerGrouper().addAll([
      // A shop sold twice inside the window: each seller to the one after them.
      { parcelId: "c1", address: "2600 W WALL ST", useCode: "F1", valueCents: 120_000_000, kind: "commercial", owner: "WALL STREET RETAIL LLC", deeds: [{ seller: "PERMIAN SHOPS LP", date: "2026-02-10" }, { seller: "GARCIA ROSA", date: "2025-03-01" }] },
      { parcelId: "m1", address: "1200 N A ST", useCode: "B2", valueCents: 45_000_000, kind: "multifamily", owner: "A ST APARTMENTS LLC", deeds: [{ seller: "GARCIA ROSA", date: "2025-09-15" }] },
      { parcelId: "h1", address: "4508 ROSEWOOD DR", useCode: "A1", valueCents: 32_000_000, kind: "home", owner: "NGUYEN TAM", deeds: [{ seller: "SMITH JOHN", date: "2026-05-20" }] },
      { parcelId: "h2", address: "3300 HUMBLE AV", useCode: "A1", valueCents: 21_000_000, kind: "home", owner: "LOPEZ ANA", deeds: [{ seller: "SMITH JOHN", date: "2025-04-02" }] },
    ]);
    const roll = new OwnerGrouper(new Set()).addAll([parcel("r1", { owner: "GARCIA ROSA", mailing: { address: "77 ELM", city: "MIDLAND", state: "TX", zip: "79705" } })]);
    const rows = sold.grouped((name) => roll.holder(name), NOW);
    const by = Object.fromEntries(rows.map((r) => [r.owner.name, r]));
    const on = (name: string) => by[name].facets.map((f) => f.facet).sort();

    // One person, a shop and an apartment building sold: on both lists, reached at the roll's address.
    const rosa = by["Garcia Rosa"].owner;
    expect(on("Garcia Rosa")).toEqual(["commercial_seller", "multifamily_seller"]);
    expect(rosa).toMatchObject({ holds: 1, mailing: { address: "77 ELM" }, commercial: 1, multifamily: 1, sold: { commercial: { count: 1, valueCents: 120_000_000, date: "2025-03-01" }, multifamily: { count: 1, valueCents: 45_000_000, date: "2025-09-15" } } });
    expect(why(rosa, "commercial_seller")).toBe("Sold the commercial building at 2600 W Wall St to Permian Shops LP, Mar 2025; still owns 1 property in Midland County");
    expect(why(rosa, "multifamily_seller")).toBe("Sold the apartment building at 1200 N A St to A St Apartments LLC, Sep 2025; still owns 1 property in Midland County");
    expect(propertyFor(rosa, "multifamily_seller")).toMatchObject({ parcelId: "m1" });
    expect(on("Permian Shops LP")).toEqual(["commercial_seller"]);

    // Two houses sold: the newest first, and nothing held here now.
    const john = by["Smith John"].owner;
    expect(on("Smith John")).toEqual(["home_seller"]);
    expect(john).toMatchObject({ residential: 2, sold: { home: { count: 2, valueCents: 32_000_000, date: "2026-05-20" } } });
    expect(why(john, "home_seller")).toBe("Sold 2 houses, the newest at 4508 Rosewood Dr to Nguyen Tam, May 2026; owns nothing in Midland County now");
    expect(propertyFor(john, "home_seller")).toMatchObject({ parcelId: "h1" });

    // Newest sale first; "sold within" works as on the storage list; titles and plain words.
    const ranked = rows.filter((r) => r.facets.some((f) => f.facet === "commercial_seller")).sort((a, b) => b.facets.find((f) => f.facet === "commercial_seller")!.sort - a.facets.find((f) => f.facet === "commercial_seller")!.sort);
    expect(ranked.map((r) => r.owner.name)).toEqual(["Permian Shops LP", "Garcia Rosa"]);
    const lately = { county: "Midland", who: "commercial_seller" as const, withinDays: 365 };
    expect(facetFor(lately)).toBe("commercial_seller");
    expect(matches(rosa, lately, "commercial_seller", NOW)).toBe(false);
    expect(matches(by["Permian Shops LP"].owner, lately, "commercial_seller", NOW)).toBe(true);
    expect(listOrder({ county: "Midland", who: "home_seller" }).label).toBe("newest sale first");
    expect(defaultTitle({ county: "Midland", who: "home_seller" })).toBe("Recent home sellers, Midland");
    expect(defaultTitle({ county: "Midland", who: "multifamily_seller" })).toBe("Past apartment owners, Midland");
    expect(guessDefinition("who sold a commercial building")?.definition).toEqual({ county: "Midland", who: "commercial_seller" });
    expect(guessDefinition("past apartment owners")?.definition).toEqual({ county: "Midland", who: "multifamily_seller" });
    expect(guessDefinition("people who sold their house")?.definition).toEqual({ county: "Midland", who: "home_seller" });
    // Today's owners and the storage sellers are untouched.
    expect(guessDefinition("past storage owners")?.definition).toEqual({ county: "Midland", who: "storage_seller" });
    expect(guessDefinition("apartment owners")?.definition).toEqual({ county: "Midland", who: "multifamily" });
  });

  test("the rebuild reads the sales within the window off every kind of parcel", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const ids = await addParcels(t, [
      parcel("s1", { owner: "WALL STREET RETAIL LLC", useCode: "F1", siteAddress: "2600 W WALL ST", marketValueCents: 120_000_000 }),
      parcel("s2", { owner: "NGUYEN TAM", useCode: "A1", siteAddress: "4508 ROSEWOOD DR" }),
      parcel("s3", { owner: "OLD OWNER LLC", useCode: "F1", siteAddress: "10 OLD RD" }),
    ]);
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.s1, { deeds: [{ seller: "PERMIAN SHOPS LP", date: "2026-02-10" }, { seller: "GARCIA ROSA", date: "2015-03-01" }] });
      await ctx.db.patch(ids.s2, { deeds: [{ seller: "SMITH JOHN", date: "2026-05-20" }] });
      // Sold before the window: not a recent seller.
      await ctx.db.patch(ids.s3, { deeds: [{ seller: "LONG AGO LLC", date: "2019-01-01" }] });
    });
    const page = await t.query(internal.outreach.recentSoldPage, { county: "Midland", since: "2024-11-05" });
    expect(page.rows.map((r) => [r.address, r.kind, r.deeds.map((d) => d.seller)]).sort()).toEqual([
      ["2600 W WALL ST", "commercial", ["PERMIAN SHOPS LP"]],
      ["4508 ROSEWOOD DR", "home", ["SMITH JOHN"]],
    ]);
  });

  test("the words alone pick a list while the assistant is away; a stretch is no guess at all", () => {
    const who = (ask: string) => guessDefinition(ask)?.definition;
    expect(who("Property managers")).toEqual({ county: "Midland", who: "manager" });
    expect(who("shopping center owners in Midland")).toEqual({ county: "Midland", who: "commercial" });
    expect(who("strip malls")).toEqual({ county: "Midland", who: "commercial" });
    // Storage and industrial are lists of their own; "mini warehouse" is storage, not a warehouse.
    expect(who("warehouses")).toEqual({ county: "Midland", who: "industrial" });
    expect(who("industrial building owners")).toEqual({ county: "Midland", who: "industrial" });
    expect(who("storage unit owners")).toEqual({ county: "Midland", who: "storage" });
    expect(who("self-storage")).toEqual({ county: "Midland", who: "storage" });
    expect(who("mini warehouses")).toEqual({ county: "Midland", who: "storage" });
    expect(guessDefinition("storage units")?.title).toBe("Storage facility owners, Midland");
    expect(who("apartment complexes")).toEqual({ county: "Midland", who: "multifamily" });
    expect(who("landlords")).toEqual({ county: "Midland", who: "investor" });
    expect(who("home builders in Midland")).toEqual({ county: "Midland", who: "builder" });
    expect(guessDefinition("builders")?.title).toBe("Homebuilders, Midland");
    expect(who("RE investors with rentals")).toEqual({ county: "Midland", who: "investor" });
    expect(who("out of state owners")).toEqual({ county: "Midland", who: "absentee" });
    expect(who("people who just bought")).toEqual({ county: "Midland", who: "recent_buyer" });
    expect(who("rich people")).toEqual({ county: "Midland", who: "wealthy" });
    expect(who("Homes worth over $1.5M")).toEqual({ county: "Midland", who: "wealthy", minValueCents: 150_000_000 });
    expect(who("$2,000,000 homes")).toEqual({ county: "Midland", who: "wealthy", minValueCents: 200_000_000 });
    expect(who("commercial buildings over 5 million")).toEqual({ county: "Midland", who: "commercial", minValueCents: 500_000_000 });
    expect(guessDefinition("Homes worth over $1.5M")!.title).toBe("Wealthy homeowners over $1.5M, Midland");
    expect(who("oil executives")).toBeUndefined();
    expect(who("doctors")).toBeUndefined();
    expect(dollarsIn("about $850k")).toBe(85_000_000);
    expect(dollarsIn("no money here")).toBeUndefined();
    // The cuts on a holder list: companies only, a floor on holdings, mail outside Texas.
    expect(who("Company investors with 5 or more properties")).toEqual({ county: "Midland", who: "investor", companyOwned: true, minParcels: 5 });
    expect(guessDefinition("Company investors with 5 or more properties")!.title).toBe("Company investors with 5+ properties, Midland");
    expect(who("investors who are LLCs with 10+ properties")).toEqual({ county: "Midland", who: "investor", companyOwned: true, minParcels: 10 });
    expect(who("landlords with more than 4 rentals")).toEqual({ county: "Midland", who: "investor", minParcels: 5 });
    expect(who("individual investors with at least 3 properties")).toEqual({ county: "Midland", who: "investor", companyOwned: false, minParcels: 3 });
    expect(who("out of state investors")).toEqual({ county: "Midland", who: "investor", outOfState: true });
    expect(who("investors with mail outside Texas")).toEqual({ county: "Midland", who: "investor", outOfState: true });
    expect(who("shopping center owners that are companies")).toEqual({ county: "Midland", who: "commercial", companyOwned: true });
    // Dollars are not a floor on holdings, and a homeowner list takes no company cut.
    expect(who("commercial buildings over 5 million")).toEqual({ county: "Midland", who: "commercial", minValueCents: 500_000_000 });
    expect(who("wealthy company owners")).toEqual({ county: "Midland", who: "wealthy" });
    expect(parcelsIn("5+")).toBe(5);
    expect(parcelsIn("over 5 million")).toBeUndefined();
  });

  test("the records lists from their words: violations by trade, stalled permits, contractors by permits, homes owned for years", () => {
    const who = (ask: string) => guessDefinition(ask)?.definition;
    const title = (ask: string) => guessDefinition(ask)?.title;
    expect(who("homes with code violations")).toEqual({ county: "Midland", who: "violation" });
    expect(who("roof violations")).toEqual({ county: "Midland", who: "violation", trades: ["roofing"] });
    expect(title("roof violations")).toBe("Code violations for roofing, Midland");
    expect(who("fix-it list for fences and weeds")).toEqual({ county: "Midland", who: "violation", trades: ["outdoor-construction"] });
    expect(who("stalled permits")).toEqual({ county: "Midland", who: "stalled" });
    expect(who("expired permits for pools")).toEqual({ county: "Midland", who: "stalled", trades: ["outdoor-construction"] });
    expect(who("contractors pulling permits")).toEqual({ county: "Midland", who: "contractor" });
    expect(who("roofing contractors with 3+ permits")).toEqual({ county: "Midland", who: "contractor", trades: ["roofing"], minParcels: 3 });
    expect(title("roofing contractors with 3+ permits")).toBe("Roofing contractors with 3+ permits, Midland");
    expect(who("GCs who are building right now")).toEqual({ county: "Midland", who: "contractor", trades: ["general-construction"] });
    expect(who("active builders")).toEqual({ county: "Midland", who: "contractor" });
    // Homebuilders holding lots are still their own list.
    expect(who("homebuilders")).toEqual({ county: "Midland", who: "builder" });
    expect(who("homes owned 20+ years")).toEqual({ county: "Midland", who: "long_owned", ownedForDays: 7305 });
    expect(title("homes owned 20+ years")).toBe("Homes owned 20+ years, Midland");
    expect(who("long-time homeowners")).toEqual({ county: "Midland", who: "long_owned" });
    expect(title("long-time homeowners")).toBe("Long-time homeowners, Midland");
    expect(who("empty nesters")).toEqual({ county: "Midland", who: "long_owned" });
    // From the assistant: the same fields in its words, checked.
    expect(definitionFromArgs({ who: "contractor", trades: ["Roofing", "hvac"], within_days: 90, min_parcels: 2 })).toEqual({ county: "Midland", who: "contractor", trades: ["roofing", "hvac"], withinDays: 90, minParcels: 2 });
    expect(definitionFromArgs({ who: "long_owned", owned_for_years: 30 })).toEqual({ county: "Midland", who: "long_owned", ownedForDays: 10958 });
    expect(() => definitionFromArgs({ who: "violation", trades: ["astrology"] })).toThrow(/trades must be among/);
    expect(defaultTitle({ county: "Midland", who: "contractor", trades: ["roofing", "electrical"] })).toBe("Active contractors for roofing, electrical, Midland");
    // What a violation calls for.
    expect(tradesForSignal({ kind: "code_violation", detail: "Deteriorated Structure" })).toEqual(["general-construction", "roofing"]);
    expect(tradesForSignal({ kind: "code_violation", detail: "High Weeds" })).toEqual(["outdoor-construction"]);
    expect(tradesForSignal({ kind: "code_violation", detail: "Illegal Sign" })).toEqual([]);
    expect(tradesForSignal({ kind: "stalled_permit", detail: "Pool: Expired - after 6 month" })).toEqual(["outdoor-construction", "concrete"]);
    expect(tradesForSignal({ kind: "demolition", detail: "Residential, Full" })).toEqual(["general-construction"]);
  });

  test("the upstream lists from their words: one owner with several buildings, and the architects and engineers on commercial permits", () => {
    const who = (ask: string) => guessDefinition(ask)?.definition;
    const title = (ask: string) => guessDefinition(ask)?.title;
    expect(who("retail shop owners")).toEqual({ county: "Midland", who: "portfolio" });
    expect(who("owners of retail stores")).toEqual({ county: "Midland", who: "portfolio" });
    expect(who("storefront owners with 3+ buildings")).toEqual({ county: "Midland", who: "portfolio", minParcels: 3 });
    expect(title("storefront owners with 3+ buildings")).toBe("Commercial portfolio owners with 3+ buildings, Midland");
    expect(who("companies that own several commercial buildings")).toEqual({ county: "Midland", who: "portfolio", companyOwned: true });
    expect(who("commercial portfolios over $2M")).toEqual({ county: "Midland", who: "portfolio", minValueCents: 200_000_000 });
    // A shopping center is still the commercial list.
    expect(who("shopping center owners")).toEqual({ county: "Midland", who: "commercial" });
    expect(who("architects")).toEqual({ county: "Midland", who: "designer" });
    expect(who("engineering firms on commercial permits")).toEqual({ county: "Midland", who: "designer" });
    expect(who("who's drawing the plans")).toEqual({ county: "Midland", who: "designer" });
    expect(who("architects with 2+ permits")).toEqual({ county: "Midland", who: "designer", minParcels: 2 });
    expect(title("architects with 2+ permits")).toBe("Architects and engineers with 2+ permits, Midland");
    expect(definitionFromArgs({ who: "portfolio", min_parcels: 4 })).toEqual({ county: "Midland", who: "portfolio", minParcels: 4 });
    expect(definitionFromArgs({ who: "designer", within_days: 60 })).toEqual({ county: "Midland", who: "designer", withinDays: 60 });
    // Who on a permit counts as the designer: a role that says so, or an applicant that is neither the owner nor the builder nor named like a trade.
    const permit = (contacts: Array<{ role: string; company?: string; person?: string; phone?: string }>, over: { builder?: string; residential?: boolean } = {}) => designersOn({ builder: "WEST TEXAS ROOFING LLC", residential: false, contacts, ...over });
    expect(permit([{ role: "Architect", company: "Parkhill", person: "Lee Ortiz", phone: "4325550199" }, { role: "Owner", company: "Oak Plaza LLC" }])).toEqual([{ company: "Parkhill", contacts: [{ role: "Architect", person: "Lee Ortiz", phone: "4325550199", email: undefined }] }]);
    expect(permit([{ role: "Applicant", company: "Rhotenberry Wellen Architects", person: "Mark Wellen" }])).toEqual([{ company: "Rhotenberry Wellen Architects", contacts: [{ role: "Applicant", person: "Mark Wellen", phone: undefined, email: undefined }] }]);
    expect(permit([{ role: "Applicant", company: "West Texas Roofing, LLC", person: "Ray Soto" }])).toEqual([]);
    expect(permit([{ role: "Applicant", company: "Oak Plaza LLC" }, { role: "Owner", company: "Oak Plaza LLC" }])).toEqual([]);
    expect(permit([{ role: "Applicant", company: "Basin Electric Inc" }])).toEqual([]);
    expect(permit([{ role: "Applicant", company: "Parkhill" }], { residential: true })).toEqual([]);
    expect(permit([{ role: "Applicant", company: "Parkhill" }], { builder: undefined })).toHaveLength(1);
  });

  test("the tenant list: the business in the space, from whichever source names it, never the landlord", async () => {
    const who = (ask: string) => guessDefinition(ask)?.definition;
    expect(who("new businesses moving in")).toEqual({ county: "Midland", who: "occupant" });
    expect(who("retail tenants")).toEqual({ county: "Midland", who: "occupant" });
    expect(who("restaurants opening in the last 90 days")).toEqual({ county: "Midland", who: "occupant", withinDays: 90 });
    expect(guessDefinition("who just moved in within 6 months")?.title).toBe("Businesses moved in within 183 days, Midland");
    expect(defaultTitle({ county: "Midland", who: "occupant" })).toBe("New businesses moving in, Midland");
    // The owner of the building is still the portfolio or commercial list.
    expect(who("retail shop owners")).toEqual({ county: "Midland", who: "portfolio" });
    // Who a permit says is there: the certificate names the business (the description when the portal has no contacts); a commercial permit's owner contacts, never the builder.
    const co = { name: "Certificate of Occupancy", appliedAt: "2026-10-15T15:00:00.000Z", address: "30 WADLEY AV", addressKey: addressKey("30 WADLEY AV") };
    expect(occupantsOn({ ...co, detail: "Blue Door Boutique" })).toEqual([{ business: "Blue Door Boutique", source: "occupancy", address: "30 WADLEY AV", addressKey: addressKey("30 WADLEY AV"), at: co.appliedAt, contacts: [] }]);
    expect(occupantsOn({ ...co, detail: "Blue Door Boutique", contacts: [{ role: "Applicant", company: "Blue Door LLC", person: "Elena Rivera", phone: "432-555-0144" }] })[0]).toMatchObject({ business: "Blue Door LLC", contacts: [{ person: "Elena Rivera", phone: "432-555-0144" }] });
    expect(occupantsOn({ ...co, detail: "Certificate of Occupancy" })).toEqual([]);
    const job = { name: "Commercial - Building", residential: false, appliedAt: "2026-10-25T15:00:00.000Z", address: "32 WADLEY AV", addressKey: addressKey("32 WADLEY AV"), builder: "GHOST BUILDERS INC" };
    expect(occupantsOn({ ...job, contacts: [{ role: "Contractor", company: "Ghost Builders Inc" }, { role: "Owner", company: "Desert Dental PLLC", person: "Kim Pham" }, { role: "Architect", company: "Parkhill" }] })).toEqual([{ business: "Desert Dental PLLC", source: "permit", address: "32 WADLEY AV", addressKey: addressKey("32 WADLEY AV"), at: job.appliedAt, contacts: [{ role: "Owner", person: "Kim Pham", phone: undefined, email: undefined }] }]);
    expect(occupantsOn({ ...job, contacts: [{ role: "Owner", company: "Ghost Builders, Inc." }] })).toEqual([]);
    expect(occupantsOn({ ...job, residential: true, contacts: [{ role: "Owner", company: "Desert Dental PLLC" }] })).toEqual([]);
    // The same party under another spelling, or one name inside the other.
    expect(sameParty("OAK PLAZA LLC", "Oak Plaza, L.L.C.")).toBe(true);
    expect(sameParty("SMITH JOHN", "John Smith")).toBe(true);
    expect(sameParty("OAK PLAZA", "OAK PLAZA HOLDINGS LLC")).toBe(true);
    expect(sameParty("Desert Dental PLLC", "WADLEY SQUARE PARTNERS LP")).toBe(false);
    // Grouped: the sources for one business merge onto one row (the certificate's spelling wins), a permit "owner" who holds the deed is the landlord and is dropped, a home address is no storefront.
    const roll: Record<string, { parcelId: string; address: string; useCode: string; valueCents?: number; owner?: string }> = {
      [addressKey("30 WADLEY AV")]: { parcelId: "p30", address: "30 WADLEY AV", useCode: "F1", valueCents: 80_000_000, owner: "WADLEY SQUARE PARTNERS LP" },
      [addressKey("12 MIDKIFF RD")]: { parcelId: "p12", address: "12 MIDKIFF RD", useCode: "F1", valueCents: 300_000_000, owner: "OAK PLAZA LLC" },
      [addressKey("4 SPRUCE AV")]: { parcelId: "p4", address: "4 SPRUCE AV", useCode: "A1", owner: "NUKA HIVA LLC" },
    };
    const grouper = new OccupantGrouper().addAll([
      { business: "BLUE DOOR BOUTIQUE", source: "outlet", address: "30 WADLEY AV", addressKey: addressKey("30 WADLEY AV"), at: "2026-10-20T00:00:00.000Z", taxpayer: "RIVERA ELENA", naics: "448120", mailing: { address: "PO BOX 9", city: "MIDLAND", state: "TX", zip: "79702" } },
      ...occupantsOn({ ...co, detail: "Blue Door Boutique" }),
      { business: "Oak Plaza LLC", source: "permit", address: "12 MIDKIFF RD", addressKey: addressKey("12 MIDKIFF RD"), at: "2026-10-05T15:00:00.000Z" },
      { business: "TACO LOCO LLC", source: "outlet", address: "12 MIDKIFF RD", addressKey: addressKey("12 MIDKIFF RD"), at: "2026-09-01T00:00:00.000Z", taxpayer: "TACO LOCO LLC", naics: "722511" },
      { business: "HOME BAKES", source: "outlet", address: "4 SPRUCE AV", addressKey: addressKey("4 SPRUCE AV"), at: "2026-10-01T00:00:00.000Z" },
      { business: "GONE FISHING", source: "outlet", address: "1 NOWHERE LN", addressKey: addressKey("1 NOWHERE LN"), at: "2026-10-01T00:00:00.000Z" },
    ]);
    expect(grouper.size).toBe(5);
    const rows = await grouper.grouped(async () => roll, NOW);
    expect(rows.map((r) => [r.owner.name, r.owner.tops.all.address, r.owner.sources, r.facets.map((f) => f.facet)])).toEqual([
      ["Blue Door Boutique", "30 WADLEY AV", ["occupancy", "outlet"], ["occupant"]],
      ["Taco Loco LLC", "12 MIDKIFF RD", ["outlet"], ["occupant"]],
    ]);
    const boutique = rows[0].owner;
    expect(boutique).toMatchObject({ kind: "occupant", company: true, latestAt: "2026-10-20T00:00:00.000Z", businessKind: "retail", taxpayer: "Rivera Elena", mailing: { city: "MIDLAND", zip: "79702" }, totalValueCents: 80_000_000 });
    // The person behind the sales-tax permit is somebody to ask for; a company behind its own permit is not.
    expect(boutique.contacts).toEqual([{ role: "Sales-tax permit holder", person: "Rivera Elena" }]);
    expect(rows[1].owner.contacts).toBeUndefined();
    expect(why(boutique, "occupant")).toBe("Moved into 30 Wadley Av Oct 2026, a space they don't own (certificate of occupancy, sales-tax permit); retail, run by Rivera Elena");
    expect(why(rows[1].owner, "occupant")).toBe("Moved into 12 Midkiff Rd Sep 2026, a space they don't own (sales-tax permit); restaurant");
    // Newest arrival first; an arrival older than the window is off the facet.
    expect(rows[0].facets[0].sort).toBeGreaterThan(rows[1].facets[0].sort);
    expect(facetsOf({ ...boutique, latestAt: "2025-01-01T00:00:00.000Z" }, NOW)).toEqual([]);
    expect(listOrder({ county: "Midland", who: "occupant" }).label).toBe("newest arrival first");
  });

  test("one more record onto a stored owner row, the way the build would have put it", () => {
    const home = { parcelId: "p1", address: "4 SPRUCE AV", useCode: "A1" };
    const other = { parcelId: "p2", address: "6 ELM ST", useCode: "A1" };
    const base = { signals: [{ kind: "code_violation" as const, detail: "High Weeds", date: "2026-06-01T12:00:00.000Z" }], trades: ["outdoor-construction"], latestAt: "2026-06-01T12:00:00.000Z", tops: { home, signal: home } };
    // Newer: it leads, its home becomes the row's, trades gain what it calls for.
    const newer = withSignal(base, { kind: "code_violation", detail: "Deteriorated Structure", date: "2026-09-01T12:00:00.000Z" }, other);
    expect(newer.signals.map((s) => s.detail)).toEqual(["Deteriorated Structure", "High Weeds"]);
    expect(newer).toMatchObject({ latestAt: "2026-09-01T12:00:00.000Z", trades: ["general-construction", "roofing", "outdoor-construction"], tops: { home, signal: other } });
    // Older: it files in behind, the row's property stays.
    const older = withSignal(base, { kind: "stalled_permit", detail: "Pool: Expired", date: "2026-01-01T12:00:00.000Z" }, other);
    expect(older.signals.map((s) => s.kind)).toEqual(["code_violation", "stalled_permit"]);
    expect(older.tops.signal).toBe(home);
    // The same record again is the same row, by identity, so the pass writes nothing.
    expect(withSignal(base, base.signals[0], other)).toBe(base);
    // A row already full of newer records: an old one doesn't make the cut, and nothing changes.
    const full = { ...base, signals: Array.from({ length: 6 }, (_, i) => ({ kind: "code_violation" as const, detail: `Case ${i}`, date: `2026-0${6 - i}-01T12:00:00.000Z` })) };
    expect(withSignal(full, { kind: "code_violation", detail: "Ancient", date: "2025-01-01T12:00:00.000Z" }, other)).toBe(full);
    expect(withSignal(full, { kind: "code_violation", detail: "New", date: "2026-07-01T12:00:00.000Z" }, other).signals.map((s) => s.detail)).toEqual(["New", "Case 0", "Case 1", "Case 2", "Case 3", "Case 4"]);
  });
});

// ---- With a database ----

async function addParcels(t: ReturnType<typeof setup>, rows: Condensed[]) {
  const ids: Record<string, Id<"parcels">> = {};
  await t.run(async (ctx) => {
    for (const r of rows) {
      ids[r.id] = await ctx.db.insert("parcels", {
        county: "Midland",
        cadId: `R-${r.id}`,
        useCode: r.useCode,
        siteAddress: r.siteAddress,
        addressKey: addressKey(r.siteAddress),
        looseKey: looseKey(r.siteAddress),
        street: r.street,
        owner: r.owner,
        mailing: r.mailing,
        ownerOccupied: r.ownerOccupied,
        companyOwned: r.companyOwned,
        marketValueCents: r.marketValueCents,
        deedDate: r.deedDate,
        acres: r.acres,
        tractAcres: r.tractAcres,
        importedAt: "2026-11-01T07:20:00.000Z",
      });
    }
  });
  return ids;
}

async function proCompany(t: ReturnType<typeof setup>, email = "owner@roof.example") {
  const co = await signUp(t, email);
  await t.run(async (ctx) => {
    await ctx.db.patch(co.organizationId, {
      toolsUnlockedAt: "2026-10-01T00:00:00.000Z",
      // Its free phone lookups are used up, so the tests below are of paid ones; the free ones have a test of their own.
      outreachFreeUsed: FREE_LOOKUPS,
    });
  });
  return co;
}

// These historical fixtures exercise the original single-number scrub,
// unpriced adapters and AI fallback on jobs already in flight at rollout.
// Build the pre-deployment shape in one transaction before dispatch. New
// public approvals are covered by bulk DNC, outreachCosts and skipTraceCosts.
async function legacyQueue(t: ReturnType<typeof setup>, co: Awaited<ReturnType<typeof proCompany>>,
  args: Parameters<typeof enqueueApproved>[1]) {
  return t.run(async ctx => {
    const result = await enqueueApproved(actAs(ctx, co.userId, "fixture"), args);
    for (const id of new Set(args.contactIds)) {
      const contact = await ctx.db.get(id);
      if (!contact?.enrichment) continue;
      for (const job of await ctx.db.query("outreachQueue").withIndex("by_contact", q => q.eq("contactId", id)).collect()) {
        if (!job.budgetId || job.at !== result.at) continue;
        for (const field of job.fields) {
          const cell = contact.enrichment[field];
          if (cell) delete cell.budgetId;
        }
        await ctx.db.patch(job._id, { budgetId: undefined });
      }
      await ctx.db.patch(id, { enrichment: contact.enrichment });
    }
    return result;
  });
}

/** A company's lists with their numbers counted now, as the page has them once it has asked for a count (outreach.tally). */
async function listsNow(t: ReturnType<typeof setup>, co: Awaited<ReturnType<typeof proCompany>>) {
  const ids = await t.run(async (ctx) => (await ctx.db.query("outreachLists").withIndex("by_organization", (q) => q.eq("organizationId", co.organizationId)).collect()).map((l) => l._id));
  // Owners a test saved straight into the table get their membership rows, as the deploy's backfill gives older ones.
  await t.mutation(internal.outreach.backfillFiling, {});
  for (const listId of ids) await t.mutation(internal.outreach.recount, { listId });
  return await co.as.query(api.outreach.lists, { organizationId: co.organizationId });
}

const rebuild = async (t: ReturnType<typeof setup>) => {
  const result = await t.action(internal.outreachRebuild.rebuild, {});
  await t.finishAllScheduledFunctions(() => {});
  return result;
};

describe("bulk DNC screening in Outreach", () => {
  // Run one scheduled turn at a time, including the later watchdogs unless the test stops at a checkpoint.
  async function advanceQueue(t: ReturnType<typeof setup>, until: () => boolean | Promise<boolean> = () => false) {
    for (let i = 0; i < 50 && vi.getTimerCount() && !(await until()); i++) {
      vi.advanceTimersToNextTimer();
      await t.finishInProgressScheduledFunctions();
    }
    // Settle writes scheduled immediately without jumping to the next poll or to cache expiry.
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  }

  async function start(failure?: "out of credit" | "wrong file", fundedOwners = 2) {
    vi.stubGlobal("fetch", vi.fn());
    const t = setup();
    const { as, organizationId } = await proCompany(t);
    await addParcels(t, ["VANCE ROBERT", "REYES SAMUEL", "ORTIZ MARIA", "HEATH BEN"].map((owner, i) =>
      parcel(String(i + 1), { owner, useCode: "C1", ownerOccupied: false, acres: 1 }),
    ));
    await rebuild(t);
    await as.mutation(api.outreach.create, { organizationId, definition: { county: "Midland", who: "land" } });
    await t.finishAllScheduledFunctions(() => {});
    await t.run(async (ctx) => {
      await ctx.db.patch(organizationId, { walletBalanceCents: fundedOwners * UNLOCK_CENTS });
      await ctx.db.insert("doNotCall", { phone: "4325550406", list: "asked", addedAt: new Date(NOW).toISOString() });
    });
    const read = () => as.query(api.outreach.contacts, { organizationId });
    const owners = (await read()).rows;
    const ids = owners.filter((r) => /^(Reyes|Vance) /.test(r.name)).map((r) => r.id);
    const [third, fourth] = owners.filter((r) => !ids.includes(r.id)).map((r) => r.id);
    const enrich = (contactIds = ids, bulk?: boolean) => as.mutation(api.outreach.enrich, { organizationId, contactIds, fields: ["phone"], bulk });
    const optOut = (phone: string) => t.run((ctx) => ctx.db.insert("doNotCall", { phone, list: "asked", addedAt: new Date().toISOString() }));
    const charges = () => t.run(async (ctx) => ctx.db.query("walletTransactions").collect());
    const queue = () => t.run(async (ctx) => ctx.db.query("outreachQueue").collect());

    vi.useFakeTimers();
    for (const key of ["BATCHDATA_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "TRACERFY_DNC_API_BASE"]) vi.stubEnv(key, "");
    vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", undefined);
    vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
    vi.stubEnv("TRACERFY_API_KEY", "tf-test");
    vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api/");
    const dnc = "https://mock.tracerfy.com/v2/api/dnc";
    const file = "https://tracerfy.nyc3.cdn.digitaloceanspaces.com/tracerfy/full-results.csv";
    const calls = { traces: [] as string[], batches: [] as string[][], polls: 0, downloads: 0, unexpected: [] as string[] };
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "https://mock.tracerfy.com/v1/api/trace/lookup/" && method === "POST") {
        const { first_name, last_name } = JSON.parse(String(init?.body));
        calls.traces.push(last_name);
        // A shared mobile, a different number each, then one already blocked by the vendor or our own list.
        const numbers = last_name === "Vance" ? ["4325550401", "4325550402", "4325550403", "4325550404"]
          : last_name === "Reyes" ? ["+1 (432) 555-0401", "4325550405", "4325550406", "4325550407"]
          : ["4325550401", "4325550402", "4325550405"];
        const phones = numbers.map((number, i) => ({ number, type: "Mobile", rank: i + 1, dnc: number === "4325550403" }));
        return json({ hit: true, persons: [{ first_name, last_name, phones, emails: [] }] });
      }
      if (url === dnc + "/scrub/" && method === "POST") {
        calls.batches.push(JSON.parse(String(init?.body)).phones);
        if (failure === "out of credit" && calls.batches.length === 1) return json({ detail: "Insufficient credits" }, 402);
        return json({ dnc_queue_id: 5, pending: true, phones_submitted: 3 });
      }
      if (url === dnc + "/queue/5" && method === "GET") {
        if (++calls.polls === 1) return json({ id: 5, pending: true });
        return json({ id: 5, pending: false, download_url: file, phones_checked: 3 });
      }
      if (url === file && method === "GET") {
        calls.downloads++;
        // The file is in a different order from the request, with a quoted list of states.
        return new Response([
          "phone,label,national_dnc,state_dnc,state_dnc_list,litigator,is_clean",
          "4325550405,,N,N,,Y,N",
          '4325550402,,N,Y,"TX,FL",N,N',
          failure === "wrong file" ? "4325550499,,N,N,,N,Y" : "4325550401,,N,N,,N,Y",
        ].join("\r\n"), { headers: { "Content-Type": "text/csv" } });
      }
      calls.unexpected.push(url);
      return json({}, 400);
    }));
    const advance = (until?: () => boolean | Promise<boolean>) => advanceQueue(t, until);
    expect(await enrich()).toMatchObject({ queued: 2, costCents: 2 * UNLOCK_CENTS });
    return { read, calls, advance, charges, queue, enrich, optOut, ids, third, fourth };
  }

  test("one paid batch for unique eligible numbers, private until screened, charged once per owner", async () => {
    const { read, calls, advance, charges, queue, enrich, ids, third } = await start();
    await advance(() => calls.polls === 1);
    expect(calls.unexpected).toEqual([]);
    expect(calls.batches.map((batch) => [...batch].sort())).toEqual([["4325550401", "4325550402", "4325550405"]]);
    expect(calls.polls).toBe(1);
    const pending = (await read()).rows.filter((r) => ids.includes(r.id));
    expect(pending.map((r) => r.enrichment.phone.status)).toEqual(["running", "running"]);
    expect(pending.flatMap((r) => r.phones)).toEqual([]);
    expect(await charges()).toEqual([]);
    expect(await enrich()).toMatchObject({ queued: 0 });
    await expect(enrich([third])).rejects.toThrow(/held for lookups still running/);

    await advance();
    expect(calls).toMatchObject({ polls: 2, downloads: 1, unexpected: [] });
    expect(calls.traces.sort()).toEqual(["Reyes", "Vance"]);
    expect(calls.batches).toHaveLength(1);
    const result = await read();
    const done = result.rows.filter((r) => ids.includes(r.id));
    for (const owner of done) {
      expect(owner.enrichment.phone).toMatchObject({ status: "found", source: "tracerfy", chargedCents: UNLOCK_CENTS });
      expect(owner.phones).toHaveLength(3);
      expect(owner.phones.filter((p) => !p.dnc && !p.litigator).map((p) => p.number)).toEqual(["4325550401"]);
    }
    const phones = done.flatMap((r) => r.phones);
    expect(phones.filter((p) => p.dnc).map((p) => p.number).sort()).toEqual(["4325550402", "4325550403", "4325550406"]);
    expect(phones.filter((p) => p.litigator).map((p) => p.number)).toEqual(["4325550405"]);
    expect(textingCsv(done).kept).toBe(1);
    expect(result.balanceCents).toBe(0);
    expect((await charges()).map((c) => c.contactId).sort()).toEqual([...ids].sort());
    expect(await queue()).toEqual([]);
  });

  test.each(["out of credit", "wrong file"] as const)("%s never triggers a paid retry, instant lookup or wallet charge", async (failure) => {
    const { read, calls, advance, charges, queue, ids } = await start(failure);
    await advance();
    expect(calls.unexpected).toEqual([]);
    expect([calls.polls, calls.downloads]).toEqual(failure === "out of credit" ? [0, 0] : [2, 1]);
    expect(calls.traces.sort()).toEqual(["Reyes", "Vance"]);
    expect(calls.batches).toHaveLength(1);
    const result = await read();
    const failed = result.rows.filter((r) => ids.includes(r.id));
    expect(failed.map((r) => r.enrichment.phone.status)).toEqual(["failed", "failed"]);
    expect(failed.flatMap((r) => r.phones)).toEqual([]);
    expect(result.balanceCents).toBe(2 * UNLOCK_CENTS);
    expect(await charges()).toEqual([]);
    expect(await queue()).toEqual([]);
  });

  test("a manual retry after topping up reuses both paid searches", async () => {
    const { read, calls, advance, charges, queue, enrich, ids } = await start("out of credit");
    await advance(() => calls.batches.length === 1);
    expect(await queue()).toEqual([]);
    expect(await charges()).toEqual([]);
    expect(await enrich()).toMatchObject({ queued: 2 });
    await advance();
    expect(calls.unexpected).toEqual([]);
    expect(calls.batches).toHaveLength(2);
    expect(calls.traces.sort()).toEqual(["Reyes", "Vance"]);
    expect((await read()).rows.filter((r) => ids.includes(r.id)).map((r) => r.enrichment.phone.status)).toEqual(["found", "found"]);
    expect(await charges()).toHaveLength(2);
    expect(await queue()).toEqual([]);
  });

  test("an opt-out received while the vendor is working overrides a clean result on every owner", async () => {
    const { read, calls, advance, optOut, ids } = await start();
    await advance(() => calls.polls === 1);
    await optOut("4325550401");
    await advance();
    const done = (await read()).rows.filter((r) => ids.includes(r.id));
    expect(done.map((r) => r.phones.find((p) => p.number === "4325550401")?.dnc)).toEqual([true, true]);
    expect(textingCsv(done).kept).toBe(0);
  });

  test("the last owner on another page reuses fresh screening results and requests new ones after 24 hours", async () => {
    const { read, calls, advance, enrich, charges, third, fourth } = await start(undefined, 4);
    await advance(() => calls.downloads === 1);
    const screenedAt = Date.now();
    await enrich([third], true);
    await advance(async () => (await charges()).length === 3);
    expect(calls.batches).toHaveLength(1);
    const cached = (await read()).rows.find((r) => r.id === third)!;
    expect(cached.phones).toMatchObject([
      { number: "4325550401", dnc: false, litigator: false },
      { number: "4325550402", dnc: true },
      { number: "4325550405", litigator: true },
    ]);

    // Reuse must not restart the clock on the original result.
    vi.advanceTimersByTime(screenedAt + 24 * 60 * 60_000 + 1 - Date.now());
    await enrich([fourth], true);
    await advance();
    expect(calls.unexpected).toEqual([]);
    expect(calls.batches).toHaveLength(2);
    expect([...calls.batches[1]].sort()).toEqual(["4325550401", "4325550402", "4325550405"]);
    expect((await read()).rows.find((r) => r.id === fourth)!.enrichment.phone.status).toBe("found");
    expect(await charges()).toHaveLength(4);
  });

  test("101 waiting owners drain in two paced jobs despite duplicate submits and late watchdogs", async () => {
    vi.useFakeTimers({ now: NOW });
    vi.stubEnv("TRACERFY_API_KEY", "tf-test");
    const uploads: Array<{ at: number; phones: string[] }> = [];
    const storage = "https://tracerfy.nyc3.cdn.digitaloceanspaces.com/tracerfy/";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/dnc/scrub/") && init?.method === "POST") {
        const id = uploads.push({ at: Date.now(), phones: JSON.parse(String(init.body)).phones });
        return new Response(JSON.stringify({ dnc_queue_id: id }));
      }
      const id = Number(url.split("/").at(-1));
      if (url.endsWith("/dnc/queue/" + id)) return new Response(JSON.stringify({ id, pending: false, download_url: storage + id }));
      if (url === storage + id) {
        const rows = uploads[id - 1].phones.map((n) => n + ",,N,N,,N,Y");
        return new Response(["phone,label,national_dnc,state_dnc,state_dnc_list,litigator,is_clean", ...rows].join("\n"));
      }
      throw new Error("Unexpected provider request");
    }));
    const t = setup();
    const { organizationId } = await proCompany(t);
    const numbers = Array.from({ length: 101 }, (_, i) => String(4325551000 + i));
    const batchId = await t.run(async (ctx) => {
      const at = new Date(NOW).toISOString();
      for (const [i, number] of numbers.entries()) {
        const contactId = await ctx.db.insert("outreachContacts", {
          organizationId, key: "owner:" + i, name: "Owner " + i, mailing: {}, properties: 1, totalValueCents: 0,
          why: "Land", kinds: ["land"], listIds: [], status: "new", createdAt: at,
          enrichment: { phone: { status: "running", at }, email: { status: "locked" }, person: { status: "locked" } },
        });
        await ctx.db.insert("outreachQueue", {
          organizationId, contactId, fields: ["phone"], state: "screening", free: true, at, notBefore: NOW,
          screen: { source: "tracerfy", phones: [{ number, type: "mobile", source: "tracerfy" }], tries: [] },
        });
      }
      return ctx.db.insert("outreachDncBatches", { organizationId, phase: "gathering", numbers: [], results: [], queueIds: [] });
    });
    await t.action(internal.outreachDnc.submit, { batchId });
    await t.action(internal.outreachDnc.submit, { batchId });
    expect(uploads.map((job) => job.phones.length)).toEqual([100]);
    await advanceQueue(t, () => Date.now() > NOW);
    expect(await t.run((ctx) => ctx.db.query("outreachQueue").collect())).toHaveLength(1);

    // The first job is gone. Its old callbacks must leave the next job alone.
    await t.mutation(internal.outreachDnc.expire, { batchId });
    await t.action(internal.outreachDnc.submit, { batchId });
    await advanceQueue(t);
    expect(uploads.map((job) => job.phones.length)).toEqual([100, 1]);
    expect(uploads[1].at - uploads[0].at).toBeGreaterThanOrEqual(31_000);
    expect(uploads.flatMap((job) => job.phones).sort()).toEqual(numbers);
    await t.run(async (ctx) => {
      expect(await ctx.db.query("outreachQueue").collect()).toEqual([]);
      expect(await ctx.db.query("outreachDncBatches").collect()).toEqual([]);
      const owners = await ctx.db.query("outreachContacts").collect();
      expect(owners.filter((c) => c.enrichment?.phone.status === "found").map((c) => c.phones?.[0].number).sort()).toEqual(numbers);
    });
  });
});

describe("a company's name on the roll and in the state's filings", () => {
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  test("the same company spelled another way is found; a different one never is", () => {
    // Pairs from the Midland owners the filings found no one for (Dec 2026): the roll's spelling, then the filing's.
    const same: Array<[string, string]> = [
      ["COTTON FLAT RD APARTMENTS LLC", "COTTON FLAT ROAD APARTMENTS LLC"],
      ["MANAGING MEMBER OF TANGKO LLC", "TANGKO, LLC"],
      ["CALTAM LP", "CALTAM, LIMITED PARTNERSHIP"],
      ["CARRILLO LEO REALTY LLC", "LEO CARRILLO REALTY, LLC"],
      ["FRANKLIN MOUNTAIN PERMIAN I LLC", "FRANKLIN MOUNTAIN PERMIAN I, LP"],
      ["BEZINQUE PROPERTIES 1 LTD", "BEZINQUE PROPERTIES I, LTD."],
      ["PERMIAN RESOURCES CORPORATION LLC", "PERMIAN RESOURCES, LLC"],
      ["PARK AT 1788 SOUTH LLC", "THE PARK AT 1788 SOUTH, LLC"],
      ["ROOSTER RICH LLC", "ROOSTER RICH L.C."],
      ["VELOZ GEORGE MANAGEMENT LP", "GEORGE VELOZ MANAGEMENT, L.P."],
      ["TITAN TOWERS L P", "TITAN TOWERS, L.P."],
      ["SOMERS-LAWSON LAND AND CATTE LLC", "SOMERS-LAWSON LAND & CATTLE, LLC"],
      ["TH AND EH HOLDINGS LLC", "TH & EH HOLDINGS, LLC"],
      ["PAPAS HOUSE DAYCARE & ENRICHMENT CENTER LLC", "PAPA'S HOUSE DAYCARE & ENRICHMENT CENTER LLC"],
      ["MOMENTUM AUTO GROUP LLC DBA MIDLAND MITSUBISHI", "MOMENTUM AUTO GROUP LLC"],
      ["PERMIAN BASIN COVENENT HOMES REAL ESTATE LLC", "PERMIAN BASIN COVENANT HOMES REAL ESTATE, LLC"],
      ["VETERINARIAN PRACTIE MANAGMENT SERVICES LLC", "VETERINARIAN PRACTICE MANAGEMENT SERVICES, LLC"],
      ["STAR TEX GASOLINE & OIL DIST INC", "STAR TEX GASOLINE & OIL DISTRIBUTORS, INC."],
      ["UFAY PROPERTIES LLC", "UFAY PROPERTIES LIMITED LIABILITY COMPANY"],
      ["LAS COLINAS APTS LLC", "LAS COLINAS APARTMENTS LLC"],
      ["MIDL-OLOG A TEXAS NON PROFIT CORPORATION", "MIDL-OLOG"],
      ["SOUTHBROOK ENTERPRISES LTD ETAL", "SOUTHBROOK ENTERPRISES, LTD."],
    ];
    for (const [roll, filed] of same) expect([roll, sameCompany(roll, filed) > 0]).toEqual([roll, true]);
    // Close, but another company: a word more, a word less, another letter, or initials in another order.
    const different: Array<[string, string]> = [
      ["RESOURCES ENTERPRISES INC", "MAX RESOURCES ENTERPRISES LLC"],
      ["ANDREW INVESTMENTS LLC", "ANDREW MINERAL INVESTMENTS, LLC"],
      ["SOLAR US TARGET A LLC", "SOLAR US TARGET B, LLC"],
      ["MIDSPRING PROPERTY LP", "MIDSPRING PROPERTY GP, LLC"],
      ["D J K INC", "K D J, INC."],
      ["WH MID 2800 MIDLAND LLC", "WH MID 1800 RANKIN, LLC"],
      ["TWO COUSINS LEGACY LLC", "TWO COUSINS INVESTMENTS, LLC"],
      ["KOSF II MIDLAND LLC", "KOSF II - ODESSA, LLC"],
    ];
    for (const [roll, filed] of different) expect([roll, sameCompany(roll, filed)]).toEqual([roll, 0]);
    // The surest match ranks first: the same words, then reordered, then a word cut short or a letter off.
    expect(sameCompany("KOSF II MIDLAND LLC", "KOSF II - MIDLAND, LLC")).toBe(3);
    expect(sameCompany("CARRILLO LEO REALTY LLC", "LEO CARRILLO REALTY, LLC")).toBe(2);
    expect(sameCompany("STAR TEX GASOLINE & OIL DIST INC", "STAR TEX GASOLINE & OIL DISTRIBUTORS, INC.")).toBe(1);
  });

  test("the Comptroller finds a company filed with its words in another order, by asking the state's list by those words", async () => {
    const lists: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (url.startsWith(TX_TAXPAYER_LIST)) {
        const q = new URL(url).searchParams.get("$q") ?? "";
        lists.push(q);
        // The list finds names by their words in any order; a close cousin is there too and must be left alone.
        return json(/CARRILLO/.test(q) ? [{ taxpayer_name: "LEO CARRILLO REALTY, LLC", taxpayer_number: "32011111111", taxpayer_zip: "79705" }, { taxpayer_name: "LEO CARRILLO REALTY HOLDINGS, LLC", taxpayer_number: "32022222222" }] : []);
      }
      if (url.includes("franchise-tax-list")) return json({ data: [] });
      if (url.includes("franchise-tax/32011111111")) return json({ data: { officerInfo: [{ AGNT_NM: "LEO CARRILLO", AGNT_TITL_TX: "MANAGING MEMBER", CITY_NM: "MIDLAND", ST_CD: "TX" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "CARRILLO LEO REALTY LLC", company: "CARRILLO LEO REALTY LLC", mailing: { zip: "79705" } });
    expect(found.person).toMatchObject({ name: "Leo Carrillo", title: "Managing Member", source: "tx-comptroller" });
  });

  test("a DBA on the roll is searched for without it", async () => {
    const asked: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (url.startsWith(TX_TAXPAYER_LIST)) {
        asked.push(new URL(url).searchParams.get("$q") ?? "");
        return json([{ taxpayer_name: "MOMENTUM AUTO GROUP LLC", taxpayer_number: "32033333333" }]);
      }
      if (url.includes("franchise-tax/32033333333")) return json({ data: { officerInfo: [{ AGNT_NM: "SAM ORTIZ", AGNT_TITL_TX: "MANAGER" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "MOMENTUM AUTO GROUP LLC DBA MIDLAND MITSUBISHI", company: "MOMENTUM AUTO GROUP LLC DBA MIDLAND MITSUBISHI", mailing: {} });
    expect(asked[0]).toBe("MOMENTUM AUTO GROUP");
    expect(found.person).toMatchObject({ name: "Sam Ortiz" });
  });
});

describe("the Comptroller's filing for a company", () => {
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  const input: TraceInput = { name: "KOSF II MIDLAND LLC", company: "KOSF II MIDLAND LLC", mailing: { zip: "55305" } };

  test("a name filed with other punctuation is found by its first words, and only the same name is taken", async () => {
    const asked: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) {
        const name = decodeURIComponent(url.split("name=")[1]);
        asked.push(name);
        // The search matches a name's start: "KOSF II" finds the filing; the roll's spelling finds nothing.
        return json({ data: name === "KOSF II" ? [{ name: "KOSF II - MIDLAND, LLC", taxpayerId: "32000000002" }, { name: "KOSF II - ODESSA, LLC", taxpayerId: "32000000003" }] : name === "KOSF" ? [{ name: "KOSF I - GRANBURY, LLC", taxpayerId: "32000000001" }] : [] });
      }
      if (url.includes("franchise-tax/32000000002")) return json({ data: { officerInfo: [{ AGNT_NM: "ANDREW FREEMAN", AGNT_TITL_TX: "GOVERNING", CITY_NM: "MINNETONKA", ST_CD: "MN" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace(input);
    expect(asked).toEqual(["KOSF II MIDLAND LLC", "KOSF II MIDLAND", "KOSF II"]);
    expect(found.person).toMatchObject({ name: "Andrew Freeman", title: "Governing Person", source: "tx-comptroller" });
  });

  test("an owner whose own filing names nobody takes the people a sister company of the same family lists, and says so", async () => {
    const asked: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      asked.push(url.replace(/^.*\/public\//, ""));
      if (url.includes("franchise-tax-list")) {
        const name = decodeURIComponent(url.split("name=")[1]);
        return json({
          data:
            name === "KOSF II"
              ? [{ name: "KOSF II - MIDLAND, LLC", taxpayerId: "32000000002" }, { name: "KOSF II - SAN ANGELO, LLC", taxpayerId: "32000000004" }, { name: "KOSF II - CORPUS CHRISTI, LLC", taxpayerId: "32000000005" }]
              : [],
        });
      }
      if (url.includes("franchise-tax/32000000002")) return json({ data: { officerInfo: [] } });
      if (url.includes("franchise-tax/32000000004")) return json({ data: { officerInfo: [{ AGNT_NM: "ANDREW FREEMAN", AGNT_TITL_TX: "GOVERNING", CITY_NM: "MINNETONKA", ST_CD: "MN" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace(input);
    expect(found.person).toMatchObject({ name: "Andrew Freeman", title: "Governing Person", via: "KOSF II - SAN ANGELO, LLC", source: "tx-comptroller" });
    // The owner's own filing first, then the first sister's: no more than that.
    expect(asked.filter((u) => u.startsWith("franchise-tax/"))).toEqual(["franchise-tax/32000000002", "franchise-tax/32000000004"]);
  });

  test("a start of a name too common to list stops the shortening instead of failing the lookup", async () => {
    const asked: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      // Not on the state's list either.
      if (url.startsWith(TX_TAXPAYER_LIST)) return json([]);
      const name = decodeURIComponent(url.split("name=")[1]);
      asked.push(name);
      // "TEXAS ARMS" is too common for the Comptroller to list: 413.
      return name === "TEXAS ARMS" ? new Response("Request Entity Too Large", { status: 413 }) : json({ data: [] });
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "TEXAS ARMS OF LOVE INC", company: "TEXAS ARMS OF LOVE INC", mailing: {} });
    expect(found).toEqual({});
    // Nothing shorter is asked once one start is too common.
    expect(asked).toEqual(["TEXAS ARMS OF LOVE INC", "TEXAS ARMS OF", "TEXAS ARMS"]);
  });

  test("the first words keep their marks as filed: '7-ELEVEN', 'HINCKLEY & SCHMITT'", async () => {
    const asked: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) {
        const name = decodeURIComponent(url.split("name=")[1]);
        asked.push(name);
        if (name === "7-ELEVEN") return json({ data: [{ name: "7-ELEVEN, INC.", taxpayerId: "17000000001" }] });
        if (name === "HINCKLEY & SCHMITT") return json({ data: [{ name: "HINCKLEY & SCHMITT, INC.", taxpayerId: "17000000002" }] });
        return json({ data: [] });
      }
      if (url.includes("franchise-tax/17000000001")) return json({ data: { officerInfo: [{ AGNT_NM: "JOSEPH DEPINTO", AGNT_TITL_TX: "PRESIDENT" }] } });
      if (url.includes("franchise-tax/17000000002")) return json({ data: { officerInfo: [{ AGNT_NM: "ANNE HINCKLEY", AGNT_TITL_TX: "MBR" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const cpa = comptrollerTexas("cpa-key", fetchFn);
    expect((await cpa.trace({ name: "7-ELEVEN INC", company: "7-ELEVEN INC", mailing: {} })).person).toMatchObject({ name: "Joseph Depinto", title: "President" });
    expect((await cpa.trace({ name: "HINCKLEY & SCHMITT INC", company: "HINCKLEY & SCHMITT INC", mailing: {} })).person).toMatchObject({ name: "Anne Hinckley", title: "Member" });
    // "HINCKLEY &" is asked as "HINCKLEY" once, not twice.
    expect(asked).toEqual(["7-ELEVEN INC", "7-ELEVEN", "HINCKLEY & SCHMITT INC", "HINCKLEY & SCHMITT"]);
  });

  test("a company run by another company gives that company's people, and says whose they are", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) {
        const name = decodeURIComponent(url.split("name=")[1]);
        if (name === "EMERALD SKY CAPITAL LTD") return json({ data: [{ name: "EMERALD SKY CAPITAL, LTD.", taxpayerId: "32000000020" }] });
        if (name === "M. P. SHIPTON XIV, L.L.C.") return json({ data: [{ name: "M. P. SHIPTON XIV, L.L.C.", taxpayerId: "32000000021" }] });
        return json({ data: [] });
      }
      if (url.includes("franchise-tax/32000000020")) return json({ data: { officerInfo: [{ AGNT_NM: "M. P. SHIPTON XIV, L.L.C.", AGNT_TITL_TX: "GENERAL PA" }] } });
      if (url.includes("franchise-tax/32000000021")) return json({ data: { officerInfo: [{ AGNT_NM: "MARK SHIPTON", AGNT_TITL_TX: "MANAGER", CITY_NM: "LUBBOCK", ST_CD: "TX" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "EMERALD SKY CAPITAL LTD", company: "EMERALD SKY CAPITAL LTD", mailing: {} });
    expect(found.person).toMatchObject({ name: "Mark Shipton", title: "Manager", via: "M. P. SHIPTON XIV, L.L.C." });
  });

  test("'L.P.' is 'LP' and 'LIMITED' is 'LTD': a company filed with periods or long forms is still the same name", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) {
        const name = decodeURIComponent(url.split("name=")[1]);
        return json({ data: name === "ENDEAVOR ENERGY RESOURCES" ? [{ name: "ENDEAVOR ENERGY RESOURCES, L.P.", taxpayerId: "32000000030" }, { name: "ENDEAVOR ENERGY RESOURCES", taxpayerId: "32000000031" }] : [] });
      }
      if (url.includes("franchise-tax/32000000030")) return json({ data: { officerInfo: [{ AGNT_NM: "LANCE ROBERTSON", AGNT_TITL_TX: "PRESIDENT" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "ENDEAVOR ENERGY RESOURCES LP", company: "ENDEAVOR ENERGY RESOURCES LP", mailing: {} });
    expect(found.person).toMatchObject({ name: "Lance Robertson", title: "President" });
    expect(plainName("ACME LIMITED")).toBe(plainName("Acme, Ltd."));
    expect(plainName("THE GRAHAM BUILDING, L.L.C.")).toBe(plainName("GRAHAM BUILDING LLC THE"));
    // Not the same company: the letters still have to match.
    expect(plainName("ENDEAVOR ENERGY RESOURCES")).not.toBe(plainName("ENDEAVOR ENERGY RESOURCES LP"));
  });

  test("a filing whose details won't open (400) gives way to another filing of the same name", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) return json({ data: [{ name: "FASKEN OIL AND RANCH LTD", taxpayerId: "BAD" }, { name: "FASKEN OIL AND RANCH, LTD.", taxpayerId: "17520000001" }] });
      if (url.includes("franchise-tax/BAD")) return new Response("Bad Request", { status: 400 });
      if (url.includes("franchise-tax/17520000001")) return json({ data: { officerInfo: [{ AGNT_NM: "NORBERT DICKMAN", AGNT_TITL_TX: "PRESIDENT" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "FASKEN OIL AND RANCH LTD", company: "FASKEN OIL AND RANCH LTD", mailing: {} });
    expect(found.person).toMatchObject({ name: "Norbert Dickman", title: "President" });
  });

  test("'&' isn't counted as a word when the name is shortened: 'N & T PAREDES', not 'N & T'", async () => {
    const asked: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) {
        const name = decodeURIComponent(url.split("name=")[1]);
        asked.push(name);
        return json({ data: name === "N & T PAREDES" ? [{ name: "N & T PAREDES PROPERTIES, LLC", taxpayerId: "32000000050" }] : [] });
      }
      if (url.includes("franchise-tax/32000000050")) return json({ data: { officerInfo: [{ AGNT_NM: "NOE PAREDES", AGNT_TITL_TX: "MANAGING M" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "N & T PAREDES PROPERTIES LLC", company: "N & T PAREDES PROPERTIES LLC", mailing: {} });
    expect(asked).toEqual(["N & T PAREDES PROPERTIES LLC", "N & T PAREDES"]);
    expect(found.person).toMatchObject({ name: "Noe Paredes", title: "Managing Member" });
  });

  test("a name found as written whose filing won't open looks for its other filings ('NNN REIT LP', then 'NNN REIT, LP')", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) {
        const name = decodeURIComponent(url.split("name=")[1]);
        if (name === "NNN REIT LP") return json({ data: [{ name: "NNN REIT LP", taxpayerId: "BAD" }] });
        if (name === "NNN REIT") return json({ data: [{ name: "NNN REIT, INC.", taxpayerId: "32000000060" }, { name: "NNN REIT, LP", taxpayerId: "32000000061" }, { name: "NNN REIT LP", taxpayerId: "BAD" }] });
        return json({ data: [] });
      }
      if (url.includes("franchise-tax/BAD")) return new Response("Bad Request", { status: 400 });
      if (url.includes("franchise-tax/32000000061")) return json({ data: { officerInfo: [{ AGNT_NM: "STEPHEN HORN", AGNT_TITL_TX: "PRESIDENT" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "NNN REIT LP", company: "NNN REIT LP", mailing: {} });
    expect(found.person).toMatchObject({ name: "Stephen Horn", title: "President" });
    // NNN REIT, INC. is another company: never opened.
    expect((fetchFn as unknown as { mock: { calls: string[][] } }).mock.calls.map((c) => c[0]).some((u) => u.includes("32000000060"))).toBe(false);
  });

  test("a name the roll writes with 'THE' last is searched the way it's filed, with 'THE' first", async () => {
    const asked: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) {
        const name = decodeURIComponent(url.split("name=")[1]);
        asked.push(name);
        return json({ data: name === "THE GRAHAM BUILDING LLC" ? [{ name: "THE GRAHAM BUILDING, LLC", taxpayerId: "32000000040" }] : [] });
      }
      if (url.includes("franchise-tax/32000000040")) return json({ data: { officerInfo: [{ AGNT_NM: "SUE GRAHAM", AGNT_TITL_TX: "MANAGER" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "GRAHAM BUILDING LLC THE", company: "GRAHAM BUILDING LLC THE", mailing: {} });
    expect(asked[0]).toBe("THE GRAHAM BUILDING LLC");
    expect(found.person).toMatchObject({ name: "Sue Graham" });
  });

  test("the state's whole taxpayer list finds a name the Comptroller's search can't ('THE PARK AT 1788 SOUTH, LLC'), and a name the roll cut short", async () => {
    const listAsked: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (url.startsWith(TX_TAXPAYER_LIST)) {
        const q = new URL(url).searchParams.get("$q")!;
        listAsked.push(q);
        if (q === "PARK AT 1788 SOUTH") return json([{ taxpayer_number: "32000000070", taxpayer_name: "THE PARK AT 1788 SOUTH, LLC", taxpayer_zip: "77079" }, { taxpayer_number: "32000000071", taxpayer_name: "THE PARK AT 1788 SOUTH II, LLC", taxpayer_zip: "77079" }]);
        if (q === "GREENWOOD COUNTRY MESQUITE PROPERTIES") return json([{ taxpayer_number: "32000000072", taxpayer_name: "GREENWOOD COUNTRY MESQUITE PROPERTIES, LLC", taxpayer_zip: "78741" }]);
        return json([]);
      }
      if (url.includes("franchise-tax-list")) return json({ data: [] });
      if (url.includes("franchise-tax/32000000070")) return json({ data: { officerInfo: [{ AGNT_NM: "DETAILS AVAIL UPON REQUEST", AGNT_TITL_TX: "OFFICER" }, { AGNT_NM: "GIL DE LA MORA", AGNT_TITL_TX: "MANAGER" }] } });
      if (url.includes("franchise-tax/32000000072")) return json({ data: { officerInfo: [{ AGNT_NM: "JASON C BETHKE", AGNT_TITL_TX: "MEMBER" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const cpa = comptrollerTexas("cpa-key", fetchFn);
    const park = await cpa.trace({ name: "PARK AT 1788 SOUTH LLC", company: "PARK AT 1788 SOUTH LLC", mailing: { zip: "77079" } });
    // Only the same name: "...SOUTH II" is another company; a filler in an officer's place is nobody.
    expect(park.person).toMatchObject({ name: "Gil De La Mora", title: "Manager" });
    expect(listAsked[0]).toBe("PARK AT 1788 SOUTH");
    const cut = await cpa.trace({ name: "GREENWOOD COUNTRY MESQUITE PROPERTIES, L", company: "GREENWOOD COUNTRY MESQUITE PROPERTIES, L", mailing: {} });
    expect(cut.person).toMatchObject({ name: "Jason C Bethke" });
  });

  test("when the state's list can't be read, the Comptroller's own search is used as before", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.startsWith(TX_TAXPAYER_LIST)) return new Response("busy", { status: 503 });
      if (url.includes("franchise-tax-list")) return json({ data: [{ name: "OAK PLAZA LLC", taxpayerId: "32011111111" }] });
      if (url.includes("franchise-tax/32011111111")) return json({ data: { officerInfo: [{ AGNT_NM: "DANA REYES", AGNT_TITL_TX: "MANAGER" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    expect((await comptrollerTexas("cpa-key", fetchFn).trace({ name: "OAK PLAZA LLC", company: "OAK PLAZA LLC", mailing: {} })).person).toMatchObject({ name: "Dana Reyes" });
  });

  test("an officer that is a company cut short at the Comptroller's width ('GF ELITE REAL ESTATE HOLD') is followed to its people", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.startsWith(TX_TAXPAYER_LIST)) {
        const q = new URL(url).searchParams.get("$q")!;
        if (q === "PARK AT 1788 SOUTH") return json([{ taxpayer_number: "32000000070", taxpayer_name: "THE PARK AT 1788 SOUTH, LLC", taxpayer_zip: "77079" }]);
        // The cut word isn't asked for; "GF" is filed "G F".
        if (q === "GF ELITE REAL ESTATE") return json([{ taxpayer_number: "32000000080", taxpayer_name: "G F ELITE REAL ESTATE HOLDINGS, LTD.", taxpayer_zip: "77079" }]);
        return json([]);
      }
      if (url.includes("franchise-tax-list")) return json({ data: [] });
      if (url.includes("franchise-tax/32000000070")) return json({ data: { officerInfo: [{ AGNT_NM: "GF ELITE REAL ESTATE HOLD", AGNT_TITL_TX: "MEMBER" }] } });
      if (url.includes("franchise-tax/32000000080")) return json({ data: { officerInfo: [{ AGNT_NM: "GIL DE LA MORA", AGNT_TITL_TX: "PRESIDENT" }] } });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    const found = await comptrollerTexas("cpa-key", fetchFn).trace({ name: "PARK AT 1788 SOUTH LLC", company: "PARK AT 1788 SOUTH LLC", mailing: {} });
    expect(found.person).toMatchObject({ name: "Gil De La Mora", title: "President", via: "G F ELITE REAL ESTATE HOLDINGS, LTD." });
  });

  test("officers filed by a company's name are told from people", () => {
    for (const n of ["TEXAS PACIFIC LAND CORPORATION", "M. P. SHIPTON XIV, L.L.C.", "GLATNER PROPERTIES", "ACME HOLDINGS", "SMITH FAMILY TRUST", "KOSF7, LLC"]) expect(isCompanyName(n)).toBe(true);
    for (const n of ["GF ELITE REAL ESTATE HOLD", "SMITH REALTY", "JONES REAL ESTATE", "ACME PROP"]) expect(isCompanyName(n)).toBe(true);
    for (const n of ["ANDREW FREEMAN", "JOHN C SCHARBAUER", "CAROL VAN ZANDT JONES", "DALE A BROWN"]) expect(isCompanyName(n)).toBe(false);
  });

  test("a search that turns up only other companies gives nobody, never the first one it lists", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("franchise-tax-list")) return json({ data: [{ name: "KOSF7, LLC", taxpayerId: "32000000009" }] });
      throw new Error(`unexpected call: ${url}`);
    }) as unknown as typeof fetch;
    expect(await comptrollerTexas("cpa-key", fetchFn).trace(input)).toEqual({});
  });
});

describe("OpenSOSData, the state registries read live", () => {
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  const answer = (data: Record<string, unknown>) => json({ success: true, total_results: 1, cost: 0.1, data });

  test("asks the state the mail goes to, takes an officer who is a person, and only for the same company", async () => {
    const asked: Array<{ entity_name: string; state: string }> = [];
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      asked.push(JSON.parse(String(init?.body)));
      return answer({ entityName: "SUNRISE STORAGE, L.L.C.", officers: [{ name: "SUNRISE HOLDINGS LLC", title: "MEMBER" }, { name: "MARIA LOPEZ", title: "MANAGING M" }], registeredAgentName: "NORTHWEST REGISTERED AGENT LLC", principalCity: "Boise", principalState: "ID" });
    }) as unknown as typeof fetch;
    const found = await openSosData("sos-key", fetchFn).trace({ name: "SUNRISE STORAGE LLC", company: "SUNRISE STORAGE LLC", mailing: { state: "ID" } });
    expect(asked).toEqual([{ entity_name: "SUNRISE STORAGE LLC", state: "ID" }]);
    expect(found.person).toMatchObject({ name: "Maria Lopez", title: "Managing Member", address: "Boise, ID", source: "opensosdata" });
  });

  test("with no officer who is a person, a registered agent who is a person is taken, labelled; an agent company never", async () => {
    const reply = (agent: string) => vi.fn(async () => answer({ entityName: "THE SUMMIT OFFICE BUILDING, LLC", officers: [], registeredAgentName: agent, registeredAgentCity: "Atlanta", registeredAgentState: "GA" })) as unknown as typeof fetch;
    const input = { name: "SUMMIT OFFICE BUILDING LLC", company: "SUMMIT OFFICE BUILDING LLC", mailing: { state: "GA" } };
    expect((await openSosData("k", reply("Linder, Harvey R.")).trace(input)).person).toMatchObject({ name: "Harvey R. Linder", title: "Registered agent", address: "Atlanta, GA" });
    expect(await openSosData("k", reply("CT CORPORATION SYSTEM")).trace(input)).toEqual({});
    expect(await openSosData("k", reply("REGISTERED AGENTS INC.")).trace(input)).toEqual({});
    expect(agentAsPerson("BRANDON MCCLAIN")).toBe("Brandon Mcclain");
    expect(agentAsPerson("CORPORATION SERVICE COMPANY")).toBeUndefined();
  });

  test("its key is read under the name it was saved with, and it's the one paid source asked in practice mode", () => {
    const stack = vendors({ Sosdata: "sos-key", COBALT_API_KEY: "cobalt-key" });
    const sos = stack.find((v) => v.name === "opensosdata")!;
    expect(sos.connected).toBe(true);
    expect(sos.practiceOk).toBe(true);
    expect(stack.find((v) => v.name === "cobalt")!.practiceOk).toBeUndefined();
    // After the Texas filings, before Cobalt.
    expect(stack.map((v) => v.name).slice(0, 3)).toEqual(["tx-comptroller", "opensosdata", "cobalt"]);
  });

  test("another company's name, a foreign address, and running out of credit", async () => {
    const other = vi.fn(async () => answer({ entityName: "SUMMIT OFFICE PARTNERS LLC", officers: [{ name: "JOE SMITH", title: "MEMBER" }] })) as unknown as typeof fetch;
    expect(await openSosData("k", other).trace({ name: "SUMMIT OFFICE BUILDING LLC", company: "SUMMIT OFFICE BUILDING LLC", mailing: { state: "GA" } })).toEqual({});
    expect(openSosData("k").applies!({ name: "NUKA HIVA ALPHA 1-54 LLC", company: "NUKA HIVA ALPHA 1-54 LLC", mailing: { state: "BC" } })).toBe("The mail goes outside the US");
    const broke = vi.fn(async () => json({ success: false, error: "Insufficient balance" }, 402)) as unknown as typeof fetch;
    await expect(openSosData("k", broke).trace({ name: "A LLC", company: "A LLC", mailing: { state: "GA" } })).rejects.toThrow(/out of credit/);
  });
});

describe("officer titles as the Comptroller files them", () => {
  test("titles saved before they were spelled out are spelled out once; titles in words are left alone", async () => {
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const rows = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const [a, b] = rows;
    await t.run(async (ctx) => {
      await ctx.db.patch(a.id as Id<"outreachContacts">, { person: { name: "Bailey L Haller", title: "Mbr", source: "tx-comptroller" } });
      await ctx.db.patch(b.id as Id<"outreachContacts">, { person: { name: "Mark Ellison", title: "Owns the home the mail goes to", source: "roll" } });
    });
    await t.mutation(internal.outreach.respellTitles, {});
    const after = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    expect(after.find((r) => r.id === a.id)!.person).toMatchObject({ name: "Bailey L Haller", title: "Member" });
    expect(after.find((r) => r.id === b.id)!.person!.title).toBe("Owns the home the mail goes to");
  });

  test("a title cut at ten letters is spelled out; a full one or one not on the list is kept as filed", () => {
    expect(fullTitle("MANAGING M")).toBe("Managing Member");
    expect(fullTitle("VICE PRESI")).toBe("Vice President");
    expect(fullTitle("GENERAL PA")).toBe("General Partner");
    expect(fullTitle("CHIEF EXEC")).toBe("Chief Executive Officer");
    expect(fullTitle("MANAGER")).toBe("Manager");
    expect(fullTitle("PRESIDENT")).toBe("President");
    expect(fullTitle("MEMBER")).toBe("Member");
    expect(fullTitle("VP")).toBe("Vice President");
    expect(fullTitle("C.E.O.")).toBe("Chief Executive Officer");
    // Too short to be a cut one, and not a title on the list: as filed.
    expect(fullTitle("AGENT")).toBe("Agent");
    expect(fullTitle("ASSISTANT SECRETARY")).toBe("Assistant Secretary");
  });
});

describe("the owners table", () => {
  test("reads more than a page of permits, in the build and in the daily pass", async () => {
    // The live rebuild once failed on page two with InvalidCursor: the window's start was recomputed per page, so the cursor belonged to another query. The window is now an argument fixed once per read; this harness doesn't bind cursors to queries, so it only checks the paging itself.
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await t.run(async (ctx) => {
      for (let i = 0; i < 501; i++) {
        await ctx.db.insert("permits", { source: "midland", permitNumber: `P-${i}`, name: "Residential - Building", workClass: "Alteration & Repair", county: "Midland", city: "Midland", appliedAt: new Date(NOW - (i % 170) * 24 * 3600_000).toISOString(), address: "12 MIDKIFF RD", addressKey: addressKey("12 MIDKIFF RD"), trades: ["roofing"], residential: true, importedAt: "2026-11-01T07:20:00.000Z", builder: `BUILDER ${i % 7} LLC` });
      }
    });
    const result = await rebuild(t);
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ fetched: 19, added: 11 + 7 });
    await t.run(async (ctx) => {
      const builders = (await ctx.db.query("owners").collect()).filter((o) => o.kind === "contractor");
      expect(builders.map((b) => b.parcels).reduce((a, b) => a + b, 0)).toBe(501);
    });
    // The daily pass reads the same way.
    expect((await t.action(internal.outreachRefresh.refresh, {})).error).toBeUndefined();
  });

  test("is rebuilt from the roll, written once, and loses owners that left it", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const ids = await addParcels(t, ROLL);
    expect(await rebuild(t)).toEqual({ fetched: 19, added: 11, updated: 0, error: undefined });
    const counts = async () =>
      await t.run(async (ctx) => [(await ctx.db.query("owners").collect()).length, (await ctx.db.query("ownerFacets").collect()).length]);
    expect(await counts()).toEqual([11, 16]);
    // The same roll again: nothing added, nothing duplicated.
    expect(await rebuild(t)).toMatchObject({ added: 0, updated: 0 });
    expect(await counts()).toEqual([11, 16]);
    // The shopping center sells to the Vance family (now investors too), and the city sells one lot.
    await t.run(async (ctx) => {
      await ctx.db.patch(ids["12"], { owner: "VANCE ROBERT & LINDA", companyOwned: false, mailing: { address: "1 SPRUCE AV", city: "MIDLAND", state: "TX", zip: "79705" } });
      await ctx.db.delete(ids["13"]);
    });
    expect(await rebuild(t)).toMatchObject({ fetched: 18, added: 0, updated: 2 });
    await t.run(async (ctx) => {
      const owners = await ctx.db.query("owners").collect();
      expect(owners.map((o) => o.name).sort()).not.toContain("Oak Plaza LLC");
      const vance = owners.find((o) => o.name === "Vance Robert & Linda")!;
      expect(vance).toMatchObject({ parcels: 2, commercial: 1 });
      const facets = (await ctx.db.query("ownerFacets").withIndex("by_owner", (q) => q.eq("ownerId", vance._id)).collect()).map((f) => f.facet).sort();
      expect(facets).toEqual(["buyer", "commercial", "homeowner"]);
      expect((await ctx.db.query("permitSources").withIndex("by_source", (q) => q.eq("source", "midland-owners")).unique())!.fetched).toBe(18);
    });
    expect(await counts()).toEqual([10, 15]);
    // The deploy's run skips a build that's newer than the roll read, and runs after a new read.
    expect(await t.action(internal.outreachRebuild.rebuild, { ifStale: true })).toEqual({ skipped: true });
    expect(await t.action(internal.outreachRebuild.rebuild, { ifStale: true, background: true })).toEqual({ skipped: true });
    // Owners grouped by an older version of the rules are rebuilt even when newer than the roll.
    await t.run(async (ctx) => {
      const owners = (await ctx.db.query("permitSources").withIndex("by_source", (q) => q.eq("source", "midland-owners")).unique())!;
      await ctx.db.patch(owners._id, { fieldsVersion: 1 });
    });
    expect(await t.action(internal.outreachRebuild.rebuild, { ifStale: true, background: true })).toEqual({ scheduled: true });
    await t.finishAllScheduledFunctions(() => {});
    expect(await t.action(internal.outreachRebuild.rebuild, { ifStale: true })).toEqual({ skipped: true });
    await t.run(async (ctx) => {
      const roll = await ctx.db.query("permitSources").withIndex("by_source", (q) => q.eq("source", "midland-parcels")).unique();
      if (roll) await ctx.db.patch(roll._id, { syncedAt: new Date(Date.now() + 60_000).toISOString() });
      else await ctx.db.insert("permitSources", { source: "midland-parcels", syncedAt: new Date(Date.now() + 60_000).toISOString(), fetched: 15, added: 0, updated: 0 });
    });
    // In the background (the deploy's way), the work is scheduled and the call returns at once.
    expect(await t.action(internal.outreachRebuild.rebuild, { ifStale: true, background: true })).toEqual({ scheduled: true });
    await t.finishAllScheduledFunctions(() => {});
    expect(await t.action(internal.outreachRebuild.rebuild, {})).toMatchObject({ fetched: 18, added: 0, updated: 0 });
    await t.finishAllScheduledFunctions(() => {});
    // Staff can see when it last ran; a company can't.
    const staff = await signUp(t, "ops@webb.example", { role: "staff" });
    expect(await staff.as.query(api.outreach.status, {})).toMatchObject({ parcels: 18, owners: 0 });
    const co = await signUp(t, "owner@roof.example");
    await expect(co.as.query(api.outreach.status, {})).rejects.toThrow(/staff/);
  });
});

describe("staff seller filters in Outreach", () => {
  const base = { county: "Midland", who: "likely_seller" } as const;
  const both = { ...base, sellerLists: ["probate", "tax_delinquent"] };

  test("selected records and the minimum number of lists must overlap on the same highest-scoring home", async () => {
    const t = setup();
    const staff = await proCompany(t);
    const { organizationId, as } = staff;
    const split = { owner: "JONES PAT", mailing: { address: "PO BOX 42", city: "MIDLAND", state: "TX" } };
    const ids = await addParcels(t, [
      parcel("match", { owner: "DREW ALLEN" }),
      parcel("pair", { owner: "LEE ANN" }),
      parcel("other", { owner: "WOOD KEN" }),
      parcel("first", split),
      parcel("second", split),
      parcel("posted", { owner: "COLE JANE" }),
      parcel("company", { owner: "GREEN HOUSE LLC", companyOwned: true }),
      parcel("weak", { owner: "RUSSELL MAX" }),
    ]);
    await t.run(async (ctx) => {
      await ctx.db.patch(staff.userId, { role: "staff" });
      const score = (id: string, score: number, lists: string[]) => ctx.db.insert("distress", {
        county: "Midland", parcelId: ids[id], score, lists, codeCases: 0, seriousCases: 0, updatedAt: new Date(NOW).toISOString(),
      });
      await score("match", 7, [...both.sellerLists, "absentee"]);
      await score("pair", 6, both.sellerLists);
      await score("other", 8, ["tax_delinquent", "inherited", "out_of_state"]);
      await score("first", 4, ["probate", "absentee"]);
      await score("second", 3, ["tax_delinquent"]);
      await score("posted", 9, [...both.sellerLists, "pre_foreclosure"]);
      await score("company", 8, [...both.sellerLists, "mail_returned"]);
      await score("weak", 1, ["absentee"]);
    });
    expect((await rebuild(t)).error).toBeUndefined();
    const homes = async (definition: Definition) =>
      (await as.query(api.outreach.preview, { organizationId, definition })).rows.map((row) => row.property?.parcelId);
    expect(await homes(base)).toEqual([ids.other, ids.match, ids.pair, ids.first]);
    expect(await homes(both)).toEqual([ids.match, ids.pair]);
    expect(await homes({ ...base, minSellerLists: 3 })).toEqual([ids.other, ids.match]);
    const posted = { ...base, sellerLists: ["pre_foreclosure"] };
    await expect(homes(posted)).rejects.toThrow(/eligible seller records/i);
    await expect(as.mutation(api.outreach.create, { organizationId, definition: posted })).rejects.toThrow(/eligible seller records/i);
    const definition = { ...both, minSellerLists: 3 };
    expect(await homes(definition)).toEqual([ids.match]);
    const saved = await as.mutation(api.outreach.create, { organizationId, definition });
    expect(saved.rowCount).toBe(1);
    expect((await as.query(api.outreach.contactsPage, { organizationId, listId: saved.listId })).rows)
      .toMatchObject([{ property: { parcelId: ids.match } }]);
  });

  test("a funded member can still use Likely to sell but cannot request staff filters directly", async () => {
    const t = setup();
    const { as, organizationId } = await proCompany(t);
    expect((await as.query(api.outreach.preview, { organizationId, definition: base })).count).toBe(0);
    expect((await as.mutation(api.outreach.create, { organizationId, definition: base })).rowCount).toBe(0);
    for (const definition of [both, { ...base, minSellerLists: 2 }]) {
      await expect(as.query(api.outreach.preview, { organizationId, definition })).rejects.toThrow(/staff/i);
      await expect(as.mutation(api.outreach.create, { organizationId, definition })).rejects.toThrow(/staff/i);
    }
  });
});

describe("land lists for an owner who also holds buildings", () => {
  const lots = { county: "Midland", who: "land", land: "lot" } as const;
  const commercial = { county: "Midland", who: "commercial" } as const;
  async function fixture() {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const same = { owner: "MESA TRACTS LLC", companyOwned: true, ownerOccupied: false, mailing: { address: "PO BOX 20", city: "MIDLAND", state: "TX", zip: "79701" } };
    const ids = await addParcels(t, [
      parcel("store", { ...same, useCode: "F1", siteAddress: "10 STORE ST", marketValueCents: 60_000_000 }),
      parcel("home", { ...same, useCode: "A1", siteAddress: "11 HOME ST" }),
      parcel("small", { ...same, useCode: "C1", siteAddress: "12 PINE ST", marketValueCents: 2_500_000, acres: 1, deedDate: "1999-01-01" }),
      parcel("big", { ...same, useCode: "O1", siteAddress: "14 PINE ST", marketValueCents: 3_500_000, acres: 2, deedDate: "2016-01-01" }),
      parcel("farm", { ...same, useCode: "D1", siteAddress: "16 FARM RD", marketValueCents: 10_000_000, acres: 9, deedDate: "2026-10-12" }),
      parcel("homeOnly", { owner: "JONES MARY" }),
    ]);
    await t.run((ctx) => ctx.db.patch(ids.farm, { buildings: ["BARN"], buildingValueCents: 50_000 }));
    await t.mutation(internal.parcels.fileOwners, {});
    await t.finishAllScheduledFunctions(() => {});
    expect((await rebuild(t)).error).toBeUndefined();
    return { ...(await proCompany(t)), ids, t };
  }

  test.each([true, false])("one shared contact keeps each list's property through live updates and exports (land first %s)", async (landFirst) => {
    const { as, organizationId, ids, t } = await fixture();
    const create = (definition: Definition) => as.mutation(api.outreach.create, { organizationId, definition });
    const first = await create(landFirst ? lots : commercial);
    const second = await create(landFirst ? commercial : lots);
    const [landList, storeList] = landFirst ? [first, second] : [second, first];
    const listId = landList.listId;
    expect([first.added, second.added]).toEqual([1, 0]);
    const shared = (await as.query(api.outreach.contacts, { organizationId })).rows;
    expect(shared).toHaveLength(1);
    const contactId = shared[0].id;
    await as.mutation(api.outreach.setStatus, { organizationId, contactId, status: "callback", note: "Call Friday" });
    const expected = {
      id: contactId, status: "callback", note: "Call Friday",
      property: { parcelId: ids.big, address: "14 Pine St", valueCents: 3_500_000 },
      properties: 2, totalValueCents: 6_000_000,
      why: expect.stringMatching(/2 vacant lots, 3 acres.*35,000/),
    };
    const page = await as.query(api.outreach.contactsPage, { organizationId, listId });
    expect(page.rows).toMatchObject([expected]);
    expect((await as.query(api.outreach.contacts, { organizationId, listId })).rows).toMatchObject([expected]);
    expect((await as.query(api.outreach.changes, { organizationId, listId, since: new Date(NOW - 1000).toISOString() })).rows).toMatchObject([expected]);
    expect((await as.query(api.outreach.contactsPage, { organizationId, listId: storeList.listId })).rows).toMatchObject([
      { id: contactId, status: "callback", note: "Call Friday", property: { parcelId: ids.store, useCode: "F1" } },
    ]);
    const held = await as.query(api.outreach.properties, { organizationId, contactId, listId });
    expect(held.total).toBe(2);
    expect(held.rows.map((p) => p.id).sort()).toEqual([ids.big, ids.small].sort());
    const csv = outreachCsv(page.rows);
    expect(csv).toContain("14 Pine St");
    expect(csv).not.toMatch(/Store St|Home St|Farm Rd|Commercial building/i);
    const row = page.rows[0];
    const text = textingCsv([{
      ...row, phones: [{ number: "4325550101", type: "mobile", source: "shared" }],
      enrichment: { ...row.enrichment, phone: { status: "found", source: "shared" } },
    }]);
    expect(text.kept).toBe(1);
    expect(text.csv).toContain("14 Pine St");
    const other = await proCompany(t, "elsewhere@example.org");
    const foreign = await other.as.mutation(api.outreach.create, { organizationId: other.organizationId, definition: lots });
    await expect(as.query(api.outreach.properties, { organizationId, contactId, listId: foreign.listId })).rejects.toThrow();
  });

  test("a refresh replaces a land membership's old parcel details without adding or resetting the owner", async () => {
    const { as, organizationId, ids, t } = await fixture();
    const { listId } = await as.mutation(api.outreach.create, { organizationId, definition: lots });
    const page = () => as.query(api.outreach.contactsPage, { organizationId, listId });
    const [owner] = (await page()).rows;
    expect(owner).toMatchObject({ properties: 2, property: { parcelId: ids.big } });
    await as.mutation(api.outreach.setStatus, { organizationId, contactId: owner.id, status: "callback", note: "Call Friday" });
    await t.run((ctx) => ctx.db.patch(ids.big, { buildings: ["RES"] }));
    expect((await rebuild(t)).error).toBeUndefined();
    await t.mutation(internal.outreach.refreshList, { listId });
    expect((await page()).rows).toMatchObject([{
      id: owner.id, status: "callback", note: "Call Friday", properties: 1,
      totalValueCents: 2_500_000, property: { parcelId: ids.small },
    }]);
    expect(await as.query(api.outreach.lists, { organizationId })).toMatchObject([{ rowCount: 1, total: 1, parcelCount: 1 }]);
  });

  test("opening the owner checks the current parcel type and improvements between roll rebuilds", async () => {
    const { as, organizationId, ids, t } = await fixture();
    const { listId } = await as.mutation(api.outreach.create, { organizationId, definition: { ...lots, unimproved: true } });
    const [owner] = (await as.query(api.outreach.contactsPage, { organizationId, listId })).rows;
    const held = () => as.query(api.outreach.properties, { organizationId, contactId: owner.id, listId });
    expect((await held()).total).toBe(2);
    await t.run((ctx) => ctx.db.patch(ids.small, { useCode: "D1" }));
    expect(await held()).toMatchObject({ total: 1, rows: [{ id: ids.big }] });
    await t.run((ctx) => ctx.db.patch(ids.big, { buildings: ["BARN"] }));
    expect(await held()).toMatchObject({ total: 0, rows: [] });
  });

  test("sending an existing commercial contact to Leads from a lot list uses the selected land", async () => {
    const { as, organizationId, t } = await fixture();
    await as.mutation(api.outreach.create, { organizationId, definition: commercial });
    const { listId } = await as.mutation(api.outreach.create, { organizationId, definition: lots });
    const [contact] = (await as.query(api.outreach.contactsPage, { organizationId, listId })).rows;
    const leadId = await as.mutation(api.outreach.sendToLeads, { organizationId, contactId: contact.id, listId });
    const lead = await t.run((ctx) => ctx.db.get(leadId));
    expect(lead?.address).toBe("14 Pine St");
    expect(lead?.notes).not.toMatch(/Store St|Commercial building/i);
  });

  test("an older land list without a snapshot recovers the right lots from the roll", async () => {
    const { as, organizationId, ids, t } = await fixture();
    await as.mutation(api.outreach.create, { organizationId, definition: commercial });
    const { listId } = await as.mutation(api.outreach.create, { organizationId, definition: lots });
    await t.run(async (ctx) => {
      const member = await ctx.db.query("outreachMembers").withIndex("by_list", (q) => q.eq("listId", listId)).unique();
      await ctx.db.patch(member!._id, { snapshot: undefined });
      for (const o of await ctx.db.query("owners").collect()) await ctx.db.patch(o._id, { landParcels: undefined });
    });
    const page = await as.query(api.outreach.contactsPage, { organizationId, listId });
    expect(page.rows).toMatchObject([{ property: { parcelId: ids.big }, properties: 2, totalValueCents: 6_000_000 }]);
  });

  test("parcel filters must match on the same tract before counting land, acres and value per owner", async () => {
    const { as, organizationId, ids } = await fixture();
    const preview = (filters: Partial<Definition>) => as.query(api.outreach.preview, { organizationId, definition: { ...lots, ...filters } });
    expect((await preview({ land: undefined })).rows).toMatchObject([{ properties: 3, totalValueCents: 16_000_000 }]);
    expect((await preview({ minAcres: 3, minParcels: 2, maxParcels: 2, landOwner: "company", landMail: "local", zips: ["79701"] })).rows)
      .toMatchObject([{ properties: 2, totalValueCents: 6_000_000 }]);
    expect((await preview({ land: "rural", deedWithinDays: 365 })).rows)
      .toMatchObject([{ properties: 1, property: { parcelId: ids.farm }, totalValueCents: 10_000_000 }]);
    // The farm was bought recently, has a barn, and is bigger and more valuable than both lots combined.
    for (const filters of [
      { minAcres: 4 }, { minParcels: 3 }, { maxParcels: 1 }, { minValueCents: 4_000_000 },
      { deedWithinDays: 365 }, { land: "rural", unimproved: true }, { exclusiveLand: true },
      { landOwner: "individual" }, { landOwner: "trust" }, { landMail: "outside" }, { landArea: "farm" },
      { minParcelAcres: 2, maxValueCents: 2_500_000 }, { minParcelAcres: 2, ownedForDays: 7305 },
    ] satisfies Partial<Definition>[]) {
      expect((await preview(filters)).count, JSON.stringify(filters)).toBe(0);
    }
    const cut = { ...lots, maxParcelAcres: 1, minValueCents: 2_500_000, ownedForDays: 7305, unimproved: true, landArea: "pine" };
    expect((await preview(cut)).rows).toMatchObject([{ properties: 1, property: { parcelId: ids.small }, totalValueCents: 2_500_000 }]);
    const { listId } = await as.mutation(api.outreach.create, { organizationId, definition: cut });
    const [saved] = (await as.query(api.outreach.contactsPage, { organizationId, listId })).rows;
    expect(saved.property?.parcelId).toBe(ids.small);
    const held = await as.query(api.outreach.properties, { organizationId, listId, contactId: saved.id });
    expect(held.rows.map((p) => p.id)).toEqual([ids.small]);
  });

  test("flood zone and wetland rules decide which lots count, in the preview, the saved list and the owner's sheet", async () => {
    const { as, organizationId, ids, t } = await fixture();
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.big, { hazards: { flood100: 8 } });
      await ctx.db.patch(ids.small, { hazards: {} });
    });
    expect((await rebuild(t)).error).toBeUndefined();
    const preview = async (filters: Partial<Definition>) =>
      (await as.query(api.outreach.preview, { organizationId, definition: { ...lots, ...filters } })).rows.map((r) => [r.properties, r.property?.parcelId]);
    const clear = { ...lots, landHazards: { flood100: "out" as const } };
    expect(await preview({})).toEqual([[2, ids.big]]);
    expect(await preview(clear)).toEqual([[1, ids.small]]);
    expect(await preview({ landHazards: { flood100: "only" } })).toEqual([[1, ids.big]]);
    expect(await preview({ ...clear, hazardMinPercent: 10 })).toEqual([[2, ids.big]]);
    expect(await preview({ landHazards: { flood100: "only", wetland: "only" } })).toEqual([]);
    const { listId } = await as.mutation(api.outreach.create, { organizationId, definition: clear });
    const [saved] = (await as.query(api.outreach.contactsPage, { organizationId, listId })).rows;
    expect(saved).toMatchObject({ properties: 1, property: { parcelId: ids.small } });
    const held = () => as.query(api.outreach.properties, { organizationId, listId, contactId: saved.id });
    expect((await held()).rows.map((p) => p.id)).toEqual([ids.small]);
    expect(await as.query(api.landDeals.tract, { organizationId, contactId: saved.id, parcelId: ids.small })).toMatchObject({ hazards: {} });
    // Never checked: off the list, unless asked for.
    await t.run((ctx) => ctx.db.patch(ids.small, { hazards: undefined }));
    expect((await rebuild(t)).error).toBeUndefined();
    expect(await preview(clear)).toEqual([]);
    expect(await preview({ ...clear, includeUnchecked: true })).toEqual([[1, ids.small]]);
  });

  test("acreage counts and loads each owner once across pages, including unindexed older rows", async () => {
    const t = setup();
    await addParcels(t, [
      parcel("one", { owner: "BROWN LEE", ownerOccupied: false, useCode: "C1", acres: 5 }),
      parcel("two", { owner: "BROWN LEE", ownerOccupied: false, useCode: "C1", acres: 6, mailing: parcel("one").mailing }),
      parcel("three", { owner: "GRAY JULIA", ownerOccupied: false, useCode: "C1", acres: 10 }),
      parcel("four", { owner: "BLACK JIM", ownerOccupied: false, useCode: "C1" }),
    ]);
    await rebuild(t);
    const { as, organizationId } = await proCompany(t);
    const definition = { ...lots, minParcelAcres: 5, maxParcelAcres: 10, limit: 1 };
    const preview = () => as.query(api.outreach.preview, { organizationId, definition });
    // No size filter also counts the fourth parcel, whose recorded area is unknown.
    expect(await as.query(api.outreach.preview, { organizationId, definition: lots }))
      .toMatchObject({ total: 3, parcelCount: 4 });
    expect(await preview()).toMatchObject({ count: 1, total: 2, parcelCount: 3, rows: [{ properties: 2 }] });
    await t.run(async (ctx) => {
      const first = await ctx.db.query("ownerFacets").withIndex("by_facet_and_sort",
        (q) => q.eq("county", "Midland").eq("facet", "lot")).order("desc").first();
      await ctx.db.patch(first!._id, { tracts: undefined });
    });
    expect(await preview()).toMatchObject({ total: 2, parcelCount: 3, rows: [{ properties: 2 }] });
    const saved = await as.mutation(api.outreach.create, { organizationId, definition });
    expect(saved).toMatchObject({ rowCount: 1, total: 2, parcelCount: 3 });
    const lists = () => as.query(api.outreach.lists, { organizationId });
    expect(await lists()).toMatchObject([{ rowCount: 1, total: 2, parcelCount: 3 }]);
    expect(await as.mutation(api.outreach.extend, { organizationId, listId: saved.listId })).toMatchObject({ loaded: 1, added: 1, rowCount: 2, total: 2 });
    expect(await lists()).toMatchObject([{ rowCount: 2, total: 2, parcelCount: 3 }]);
  });

  test("a half share of an eight-acre tract qualifies by parcel size, but contributes four owned acres", async () => {
    const t = setup();
    const ids = await addParcels(t, [
      parcel("shared", { useCode: "C1", ownerOccupied: false, acres: 4, tractAcres: 8 }),
    ]);
    expect((await rebuild(t)).error).toBeUndefined();
    const { as, organizationId } = await proCompany(t);
    const definition = { ...lots, minParcelAcres: 5, maxParcelAcres: 50, unimproved: true };
    expect(await as.query(api.outreach.preview, { organizationId, definition }))
      .toMatchObject({ total: 1, parcelCount: 1, rows: [{ property: { parcelId: ids.shared } }] });
    expect(await as.query(api.outreach.preview, { organizationId, definition: { ...definition, minAcres: 5 } }))
      .toMatchObject({ total: 0, parcelCount: 0 });
    const { listId } = await as.mutation(api.outreach.create, { organizationId, definition });
    const [owner] = (await as.query(api.outreach.contactsPage, { organizationId, listId })).rows;
    expect(await as.query(api.outreach.properties, { organizationId, listId, contactId: owner.id }))
      .toMatchObject({ rows: [{ id: ids.shared, acres: 4, tractAcres: 8 }] });
  });

  test("land filters screen past 3,000 owners, preserving order, tract filters and saved results", async () => {
    const { as, organizationId, t, ids } = await fixture();
    const definition = { ...lots, minParcelAcres: 1.25, maxParcelAcres: 2, unimproved: true };
    const preview = (filters: Partial<Definition> = {}) =>
      as.query(api.outreach.preview, { organizationId, definition: { ...definition, ...filters } });
    const seed = await t.run((ctx) => ctx.db.query("ownerFacets").withIndex("by_facet_and_sort",
      (q) => q.eq("county", "Midland").eq("facet", "lot")).first());
    expect(seed?.tracts?.map((p) => p.acres).sort()).toEqual([1, 2, 9]);
    // Seed the higher-ranked entries directly so the test doesn't rebuild the whole county.
    const tract = { acres: 2, address: "1 ELM ST", useCode: "C1", improved: true };
    for (let start = 0; start < 3000; start += 500) {
      await t.run(async (ctx) => {
        for (let i = 0; i < 500; i++) {
          const key = "Owner " + (start + i);
          const ownerId = await ctx.db.insert("owners", {
            county: "Midland", key, kind: "owner", name: key, company: false, mailing: { state: "NM" },
            parcels: 0, residential: 0, commercial: 0, multifamily: 0, totalValueCents: 0, maxValueCents: 0,
            ownerOccupied: false, outOfState: true, useCodes: ["C1"], streets: [], tops: {}, buildId: seed!.buildId,
            land: 1, lots: 1, landParcels: [{ ...tract, parcelId: ids.small }],
          });
          await ctx.db.insert("ownerFacets", { county: "Midland", ownerId, facet: "lot",
            sort: seed!.sort + start + i + 1, buildId: seed!.buildId,
            landFacts: { company: false, exclusive: true, owner: "individual", region: "outside" }, tracts: [tract] });
        }
      });
    }
    // Only the final owner has bare lots. Without the improvement filter, all 3,001
    // have a qualifying size but only the final one has a local mailing address.
    expect(await as.query(api.outreach.preview, { organizationId, definition: { ...lots, unimproved: true } }))
      .toMatchObject({ total: 1, parcelCount: 2, truncated: false, rows: [{ properties: 2 }] });
    expect(await preview({ unimproved: false, landMail: "local" }))
      .toMatchObject({ total: 1, parcelCount: 1, truncated: false, rows: [{ properties: 1 }] });
    expect(await preview()).toMatchObject({ total: 1, truncated: false, rows: [{ properties: 1, property: { parcelId: ids.big } }] });
    expect(await preview({ landArea: "pine", maxParcels: 1 })).toMatchObject({ total: 1, truncated: false });
    expect((await preview({ landArea: "farm" })).total).toBe(0);
    const saved = await as.mutation(api.outreach.create, { organizationId, definition });
    expect(saved).toMatchObject({ rowCount: 1, total: 1, truncated: false, sample: [{ property: { parcelId: ids.big } }] });
  });

  test("a trust and a person who hold only land can be selected by mailing location and legal description", async () => {
    const t = setup();
    const ids = await addParcels(t, [
      parcel("t", { owner: "JUNIPER FAMILY TRUST", companyOwned: true, ownerOccupied: false, useCode: "C1", mailing: { city: "DALLAS", state: "TX", zip: "75201" } }),
      parcel("p", { owner: "COLE JANE", ownerOccupied: false, useCode: "C1", mailing: { city: "HOBBS", state: "NM", zip: "88240" } }),
    ]);
    await t.run((ctx) => ctx.db.patch(ids.t, { legal: "BLK 12 LOT 3 ADDN BLUE MESA" }));
    await rebuild(t);
    const { as, organizationId } = await proCompany(t);
    const preview = (filters: Partial<Definition>) => as.query(api.outreach.preview, { organizationId, definition: { ...lots, exclusiveLand: true, ...filters } });
    expect((await preview({ landOwner: "trust", landMail: "texas", landArea: "blue mesa" })).rows).toMatchObject([{ property: { parcelId: ids.t } }]);
    expect((await preview({ landOwner: "individual", landMail: "outside", zips: ["88240"] })).rows).toMatchObject([{ property: { parcelId: ids.p } }]);
    expect((await preview({ landOwner: "company" })).count).toBe(0);
  });
});

describe("Scout county searches", () => {
  const search = {
    prompt: "Find commercial owners in Midland.",
    criteria: "Commercial property owners in Midland County",
    requestId: "d18ebc63-aea5-47f0-a4c7-3562cc20e589",
  };
  const definition = { county: "Midland", who: "commercial" } as const;

  test("a retry after renaming returns the original list without recreating contacts or email campaigns", async () => {
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const { as, organizationId } = await proCompany(t);
    const args = { organizationId, definition, scoutSearch: search, title: "Find shops" };
    const { listId } = await as.mutation(api.outreach.create, args);
    await as.mutation(api.outreach.organizeList, { organizationId, listId, title: "Shops" });
    const retry = await as.mutation(api.outreach.create, args);
    expect(retry).toMatchObject({ listId, rowCount: 2, added: 0 });
    await expect(as.mutation(api.outreach.create, { ...args, definition: { ...definition, limit: 1 } })).rejects.toThrow(/already used/);
    const lists = await as.query(api.outreach.lists, { organizationId });
    expect(lists).toHaveLength(1);
    expect(lists[0].title).toBe("Shops");
    expect(lists[0].scoutSearch).toEqual({ prompt: search.prompt, criteria: search.criteria });
    expect(lists[0].scout).toBeUndefined();
    expect(lists[0].researchCampaignId).toBeUndefined();
    await t.run(async ctx => {
      expect(await ctx.db.query("outreachContacts").collect()).toHaveLength(2);
      expect(await ctx.db.query("emailCampaigns").collect()).toHaveLength(0);
    });
    const plain = await as.mutation(api.outreach.create, { organizationId, definition });
    expect((await as.query(api.outreach.lists, { organizationId })).find(l => l.id === plain.listId)).not.toHaveProperty("scoutSearch");
  });

  test("request IDs belong to a user and company, with access checks even on retries", async () => {
    const t = setup();
    const a = await proCompany(t);
    const b = await proCompany(t, "other@example.org");
    const locked = await signUp(t, "locked@example.org");
    const args = { organizationId: a.organizationId, definition, scoutSearch: search };
    const created = await a.as.mutation(api.outreach.create, args);
    await expect(b.as.mutation(api.outreach.create, args)).rejects.toThrow();
    await expect(b.as.query(api.outreach.scoutCounties, { organizationId: a.organizationId })).rejects.toThrow();
    await expect(locked.as.query(api.outreach.scoutCounties, { organizationId: locked.organizationId })).rejects.toThrow(/funded/);
    await expect(locked.as.mutation(api.outreach.create, { ...args, organizationId: locked.organizationId })).rejects.toThrow(/funded/);
    await a.as.mutation(api.outreach.setCounty, { organizationId: a.organizationId, county: "Ector" });
    expect(await a.as.query(api.outreach.scoutCounties, { organizationId: a.organizationId })).toEqual({ county: "Ector", readyCounties: [] });
    const otherCompany = await b.as.mutation(api.outreach.create, { ...args, organizationId: b.organizationId });
    expect(otherCompany.listId).not.toBe(created.listId);
    await t.run(ctx => ctx.db.insert("memberships", { organizationId: a.organizationId, userId: b.userId, role: "member", createdAt: new Date().toISOString() }));
    const otherUser = await b.as.mutation(api.outreach.create, args);
    expect(otherUser.listId).not.toBe(created.listId);
    expect(otherUser.listId).not.toBe(otherCompany.listId);
  });

  test("malformed Scout searches fail before creating a list", async () => {
    const t = setup();
    const { as, organizationId } = await proCompany(t);
    for (const invalid of [{ prompt: " " }, { prompt: "x".repeat(501) }, { criteria: "" }, { criteria: "x".repeat(2001) }, { requestId: "oops" }]) {
      await expect(as.mutation(api.outreach.create, { organizationId, definition, scoutSearch: { ...search, ...invalid } })).rejects.toThrow(/Scout/);
    }
    expect(await as.query(api.outreach.lists, { organizationId })).toEqual([]);
  });
});

describe("a company's lists", () => {
  test("previews, saves a snapshot, works the rows, and removes it; Pro only; its own only", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const ids = await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;

    // Wealthy homeowners: the one home over $1M.
    const wealthy = await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "wealthy" } });
    expect(wealthy).toMatchObject({ count: 1, truncated: false, limited: false });
    expect(wealthy.rows[0].company).toBeUndefined();
    expect(wealthy.rows[0]).toMatchObject({
      name: "Vance Robert & Linda",
      mailing: { address: "1 SPRUCE AV", zip: "79705" },
      property: { address: "1 Spruce Av", useCode: "A1", valueCents: 120_000_000 },
      properties: 1,
      why: "Home worth $1.2M, owner-occupied",
    });
    // Commercial owners, most valuable first; the F2 filter and a street filter narrow it.
    const commercial = await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    expect(commercial.rows.map((r) => [r.name, r.why])).toEqual([
      ["Oak Plaza LLC", "Commercial building worth $3M"],
      ["City Of Midland", "4 commercial buildings worth $300K"],
    ]);
    expect((await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "commercial", streets: ["Midkiff Road"] } })).count).toBe(1);
    expect((await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "commercial", useCodes: ["F2"] } })).count).toBe(0);
    // A list that doesn't narrow its facet is counted from the rebuild's tally, not by reading every owner.
    await t.run(async (ctx) => {
      const owners = (await ctx.db.query("permitSources").withIndex("by_source", (q) => q.eq("source", "midland-owners")).unique())!;
      expect(owners.facetCounts).toMatchObject({ commercial: 2 });
    });
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "commercial" } })).toMatchObject({ count: 2, total: 2, truncated: false, limited: false });
    // Property managers and investors.
    const managers = await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "manager" } });
    expect(managers.rows.map((r) => [r.name, r.company, r.why])).toEqual([["ACME MANAGEMENT", "ACME MANAGEMENT", "Gets the tax bills for 5 properties from 3 owners"]]);
    const investors = await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    expect(investors.rows.map((r) => r.name)).toEqual(["Nuka Hiva LLC", "Oak Plaza LLC", "Park Holdings LP"]);
    expect(investors.rows[0].why).toBe("Owns 3 Midland properties, $900K on the roll");
    const builders = await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "builder" } });
    expect(builders.rows.map((r) => [r.name, r.why])).toEqual([["Betenbough Homes LLC", "Homebuilder with 3 Midland properties on the roll, $900K in all"]]);
    // Out-of-state absentee owners, and recent buyers.
    expect((await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "absentee" } })).rows.map((r) => r.why)).toEqual([
      "Owns a home here, mail goes to Hobbs, NM",
    ]);
    expect((await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "recent_buyer" } })).rows.map((r) => [r.name, r.why])).toEqual([
      ["Reyes Samuel", "Bought Oct 2026"],
      ["Oak Plaza LLC", "Bought Sep 2026"],
    ]);
    expect((await co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "recent_buyer", deedWithinDays: 30 } })).count).toBe(1);
    await expect(co.as.query(api.outreach.preview, { organizationId: org, definition: { county: "Midland", who: "custom" } })).rejects.toThrow(/use code/);

    // Save the commercial list: its contacts stay as they were, whatever the roll does next.
    const saved = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    expect(saved).toMatchObject({ rowCount: 2, added: 2, truncated: false });
    await t.run(async (ctx) => ctx.db.patch(ids["12"], { marketValueCents: 1_000 }));
    await rebuild(t);
    const onList = async (listId: typeof saved.listId) => (await co.as.query(api.outreach.contacts, { organizationId: org, listId })).rows;
    const list = await onList(saved.listId);
    // In the list's own order: the most valuable building first, not the alphabet.
    expect(list.map((r) => [r.name, r.property.valueCents, r.status, r.kinds])).toEqual([
      ["Oak Plaza LLC", 300_000_000, "new", ["commercial"]],
      ["City Of Midland", 30_000_000, "new", ["commercial"]],
    ]);
    expect((await listsNow(t, co)).map((l) => [l.title, l.who, l.rowCount, l.done])).toEqual([
      ["Commercial property owners, Midland", "commercial", 2, 0],
    ]);
    // A second list with an owner already in the CRM: one contact, tagged twice, not two rows.
    const second = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    expect(second).toMatchObject({ rowCount: 3, added: 2 });
    const all = await co.as.query(api.outreach.contacts, { organizationId: org });
    expect(all.rows).toHaveLength(4);
    const oak = all.rows.find((r) => r.name === "Oak Plaza LLC")!;
    expect(oak.kinds).toEqual(["commercial", "investor"]);
    expect(oak.listIds).toEqual([saved.listId, second.listId]);
    expect(all).toMatchObject({ balanceCents: 0, unlockCents: 100 });

    // Working the contacts: a status is the contact's, so it shows on every list it's on.
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: oak.id, status: "done", note: "Mailed the letter" });
    const city = list.find((r) => r.name === "City Of Midland")!;
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: city.id, status: "skip" });
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: city.id, status: "sent" });
    expect((await onList(saved.listId)).map((r) => [r.name, r.status, r.note])).toEqual([
      ["Oak Plaza LLC", "done", "Mailed the letter"],
      ["City Of Midland", "sent", undefined],
    ]);
    expect((await listsNow(t, co)).map((l) => [l.who, l.done]).sort()).toEqual([["commercial", 1], ["investor", 1]]);

    // A status without a note keeps the note there; an empty one clears it.
    const cityNow = async () => (await co.as.query(api.outreach.contacts, { organizationId: org })).rows.find((r) => r.id === city.id)!;
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: city.id, status: "new", note: "Ask for Dana, mornings" });
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: city.id, status: "skip" });
    expect(await cityNow()).toMatchObject({ status: "skip", note: "Ask for Dana, mornings" });
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: city.id, status: "new" });
    // Send to Leads makes one new lead, from Outreach: the person to call, the company they're with, the property as its address, the note in its notes.
    await t.run(async (ctx) => ctx.db.patch(city.id as never, { person: { name: "Dana Reyes", title: "Owns the home the mail goes to", source: "tx-comptroller" } }));
    const leadId = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: city.id });
    expect(await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: city.id })).toBe(leadId);
    const lead = await t.run(async (ctx) => ctx.db.get(leadId));
    expect(lead).toMatchObject({ name: "Dana Reyes", company: "City Of Midland", source: "Outreach", status: "new", city: "Midland", organizationId: org });
    expect(lead!.notes).not.toContain("Owns the home the mail goes to");
    // Quoting them later makes a client with the company on it.
    const clientId = await co.as.mutation(api.leads.ensureClient, { id: leadId });
    expect(await t.run(async (ctx) => ctx.db.get(clientId))).toMatchObject({ name: "Dana Reyes", companyName: "City Of Midland" });
    expect(lead!.address).toBe(city.property.address);
    expect(lead!.notes).toContain("From Outreach.");
    expect(lead!.notes).toContain("Ask for Dana, mornings");
    // It's on the Leads page like any other lead.
    expect((await co.as.query(api.leads.list, { organizationId: org })).map((l: { name: string }) => l.name)).toContain("Dana Reyes");
    expect(await cityNow()).toMatchObject({ status: "lead", leadId });
    // Deleting the lead in Leads puts the owner back to New here, and Send to Leads makes a fresh one.
    await co.as.mutation(api.leads.remove, { id: leadId });
    expect(await cityNow()).toMatchObject({ status: "new" });
    expect((await cityNow()).leadId).toBeUndefined();
    const again = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: city.id });
    expect(again).not.toBe(leadId);
    // A lead gone some other way (deleted before this was in place) shows the owner as New too.
    await t.run(async (ctx) => ctx.db.delete(again));
    expect(await cityNow()).toMatchObject({ status: "new" });
    // Quoting made them a client, so the owner says so, and a new lead goes under that client instead of making a second one.
    expect((await cityNow()).known).toEqual({ kind: "client", id: clientId, name: "City Of Midland" });
    // With no decision maker found yet, the lead is the company itself, and Company still says so.
    await t.run(async (ctx) => ctx.db.patch(city.id as never, { person: undefined }));
    const bare = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: city.id });
    expect(await t.run(async (ctx) => ctx.db.get(bare))).toMatchObject({ name: "City Of Midland", company: "City Of Midland", clientId });
    expect((await t.run(async (ctx) => ctx.db.get(bare)))!.notes).toContain("Already a client: City Of Midland.");
    expect((await cityNow()).known).toBeUndefined();
    // A lead sent before Company was always filled gets it from the one-off fill; a lead from elsewhere is left alone.
    await t.run(async (ctx) => ctx.db.patch(bare, { company: undefined }));
    const walkIn = await co.as.mutation(api.leads.create, { organizationId: org, data: { name: "Walk-in", source: "Outreach" } });
    expect(await t.mutation(internal.outreach.fillLeadCompanies, {})).toMatchObject({ missing: 2, filled: 1 });
    expect(await t.run(async (ctx) => ctx.db.get(bare))).toMatchObject({ company: "City Of Midland" });
    expect(await t.run(async (ctx) => ctx.db.get(walkIn!._id))).not.toHaveProperty("company");
    expect((await listsNow(t, co)).find((l) => l.who === "commercial")!.done).toBe(2);
    // Under a client with no number looked up, the lead takes the client's phone and email: nothing to pay for.
    await t.run(async (ctx) => {
      await ctx.db.delete(bare);
      await ctx.db.patch(clientId, { phone: "(432) 555-0188", email: "dana@city.example" });
    });
    const underClient = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: city.id });
    expect(await t.run(async (ctx) => ctx.db.get(underClient))).toMatchObject({ clientId, phone: "(432) 555-0188", email: "dana@city.example" });

    // A lead the company already has, by a phone, an email or the same name without its LP, is joined, not made twice.
    const park = all.rows.find((r) => r.name === "Park Holdings LP")!;
    const walkUp = await co.as.mutation(api.leads.create, { organizationId: org, data: { name: "Park Holdings", source: "Referral" } });
    const parkNow = async () => (await co.as.query(api.outreach.contacts, { organizationId: org })).rows.find((r) => r.id === park.id)!;
    expect((await parkNow()).known).toEqual({ kind: "lead", id: walkUp!._id, name: "Park Holdings" });
    expect(await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: park.id })).toBe(walkUp!._id);
    expect((await t.run(async (ctx) => ctx.db.get(walkUp!._id)))!.notes).toContain("Also owns as Park Holdings LP:");
    // The lead's drawer shows who it came from.
    expect(await co.as.query(api.outreach.ownersOfLead, { organizationId: org, leadId: walkUp!._id })).toEqual([
      expect.objectContaining({ id: park.id, name: "Park Holdings LP", why: park.why }),
    ]);
    // One word is too loose to match on: a lead named "Nuka" is not Nuka Hiva LLC.
    await co.as.mutation(api.leads.create, { organizationId: org, data: { name: "Nuka" } });
    expect(all.rows.find((r) => r.name === "Nuka Hiva LLC")).toBeDefined();
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).rows.find((r) => r.name === "Nuka Hiva LLC")!.known).toBeUndefined();

    // Another company can't see it; a company off the plan can't use Outreach at all.
    const other = await proCompany(t, "owner@paint.example");
    expect((await other.as.query(api.outreach.contacts, { organizationId: other.organizationId, listId: saved.listId })).rows).toEqual([]);
    await expect(other.as.mutation(api.outreach.setStatus, { organizationId: other.organizationId, contactId: oak.id, status: "done" })).rejects.toThrow(/No such contact/);
    await expect(other.as.mutation(api.outreach.sendToLeads, { organizationId: other.organizationId, contactId: city.id })).rejects.toThrow(/No such contact/);
    const free = await signUp(t, "owner@free.example");
    await expect(free.as.query(api.outreach.lists, { organizationId: free.organizationId })).rejects.toThrow(/funded Webb Leads account/);
    await expect(free.as.query(api.outreach.preview, { organizationId: free.organizationId, definition: { county: "Midland", who: "wealthy" } })).rejects.toThrow(/funded Webb Leads account/);

    // Dropping a list untags its contacts; one on no other list goes with it, unless it holds your work (a lead, a status, a note, a lookup).
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: saved.listId });
    expect((await listsNow(t, co)).map((l) => l.who)).toEqual(["investor"]);
    const left = await co.as.query(api.outreach.contacts, { organizationId: org });
    expect(left.rows.map((r) => [r.name, r.kinds, r.status])).toEqual([
      ["City Of Midland", [], "lead"],
      ["Nuka Hiva LLC", ["investor"], "new"],
      ["Oak Plaza LLC", ["investor"], "done"],
      ["Park Holdings LP", ["investor"], "lead"],
    ]);
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: second.listId });
    // The owners you worked stay (sent to Leads, or marked done); the untouched one goes.
    await t.run(async (ctx) => {
      expect((await ctx.db.query("outreachContacts").collect()).map((c) => [c.name, c.listIds]).sort()).toEqual([
        ["City Of Midland", []],
        ["Oak Plaza LLC", []],
        ["Park Holdings LP", []],
      ]);
    });
  });

  test("any list can be deleted; owners holding work are never dropped (a list nobody worked says it loses nothing); leftovers are cleared on deploy", async () => {
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const at = "2026-11-01T00:00:00.000Z";
    const gone = (await co.as.mutation(api.leads.create, { organizationId: org, data: { name: "Sent Gone LLC" } }))!._id;
    const { fresh, worked } = await t.run(async (ctx) => {
      const [user] = await ctx.db.query("users").collect();
      const list = { organizationId: org, title: "Fresh", definition: { county: "Midland", who: "investor" as const }, rowCount: 4, done: 0, truncated: false, createdBy: user._id, createdAt: at };
      const fresh = await ctx.db.insert("outreachLists", list);
      const worked = await ctx.db.insert("outreachLists", { ...list, title: "Worked", createdAt: "2026-11-02T00:00:00.000Z" });
      const locked = { status: "locked" as const };
      const contact = (name: string, extra: Record<string, unknown> = {}) =>
        ctx.db.insert("outreachContacts", { organizationId: org, key: name, name, mailing: {}, properties: 1, totalValueCents: 0, why: "", kinds: ["investor"], listIds: [fresh], status: "new", createdAt: at, enrichment: { phone: locked, email: locked, person: locked }, ...extra });
      // Fresh: nothing of the company's own. Simulated results are made up; a worked owner also on Worked loses nothing.
      await contact("Simulated LLC", { phones: [{ number: "+14325550100", type: "mobile", source: "sim" }], enrichment: { phone: { status: "found", source: "sim", simulated: true }, email: locked, person: locked } });
      await contact("Untouched LLC");
      // Sent to Leads, then the lead was deleted there: New again on the page, nothing to keep.
      await ctx.db.delete(gone);
      await contact("Sent Gone LLC", { status: "lead", leadId: gone });
      // A contractor whose permits named who to call: free from the record at build, nobody asked for it.
      await contact("Permit Roofing LLC", { kinds: ["contractor"], person: { name: "Dale Ortiz", source: "permits" }, phones: [{ number: "+14325550111", type: "unknown", source: "permits" }], enrichment: { phone: { status: "found", source: "permits", chargedCents: 0 }, email: locked, person: { status: "found", source: "permits" } } });
      await contact("Two Lists LLC", { listIds: [fresh, worked], status: "callback" });
      // Worked: a real paid lookup only this list holds.
      await contact("Paid LLC", { listIds: [worked], phones: [{ number: "+14326831234", type: "mobile", source: "batchdata" }], enrichment: { phone: { status: "found", source: "batchdata", chargedCents: 100 }, email: locked, person: locked } });
      // On no list already: each kind of work keeps its owner through the cleanup; sample-only results don't.
      await contact("Leftover LLC", { listIds: [], emails: [{ email: "x@example.com", source: "sim" }], enrichment: { phone: locked, email: { status: "found", simulated: true }, person: locked } });
      await contact("License Realty", { listIds: [], kinds: ["realtor"], person: { name: "Ann Lee", source: "trec" }, enrichment: { phone: locked, email: locked, person: { status: "found", source: "trec" } } });
      await contact("Noted LLC", { listIds: [], note: "Wants a quote in spring" });
      await contact("Called LLC", { listIds: [], status: "no_answer" });
      await contact("Researched LLC", { listIds: [], research: { question: "Who manages it?", answer: "Pat at Oak Mgmt", sources: [], at } });
      // The simulated chain's research answer is made up too: nothing of the company's own.
      await contact("Sample Research LLC", { listIds: [], research: { question: "Who manages it?", answer: "Sample: holds 3 Midland properties", sources: [], at }, enrichment: { phone: locked, email: locked, person: locked, research: { status: "found", source: "claude", simulated: true } } });
      return { fresh, worked };
    });
    const flags = async () => (await listsNow(t, co)).map((l) => [l.title, l.deletable]);
    expect(await flags()).toEqual([
      ["Worked", false],
      ["Fresh", true],
    ]);
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: fresh });
    const names = async () => (await t.run(async (ctx) => ctx.db.query("outreachContacts").collect())).map((c) => c.name).sort();
    expect(await names()).toEqual(["Called LLC", "Leftover LLC", "License Realty", "Noted LLC", "Paid LLC", "Researched LLC", "Sample Research LLC", "Two Lists LLC"]);
    expect(await t.mutation(internal.outreach.clearLeftovers, {})).toEqual({ removed: 3, done: true });
    expect(await names()).toEqual(["Called LLC", "Noted LLC", "Paid LLC", "Researched LLC", "Two Lists LLC"]);
    // Again: nothing more to do.
    expect(await t.mutation(internal.outreach.clearLeftovers, {})).toEqual({ removed: 0, done: true });
    // The worked list goes too; its paid owner stays, on no list.
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: worked });
    expect(await names()).toEqual(["Called LLC", "Noted LLC", "Paid LLC", "Researched LLC", "Two Lists LLC"]);
  });

  test("a simulated lookup is never the company's work: its owner goes with the list, whether or not a real source is connected yet", async () => {
    vi.stubEnv("OUTREACH_SIMULATE", "");
    for (const k of ["TX_COMPTROLLER_API_KEY", "COBALT_API_KEY", "BATCHDATA_API_KEY", "TRACERFY_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY"]) vi.stubEnv(k, "");
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const at = "2026-11-01T00:00:00.000Z";
    const listId = await t.run(async (ctx) => {
      const [user] = await ctx.db.query("users").collect();
      const listId = await ctx.db.insert("outreachLists", { organizationId: org, title: "Tried", definition: { county: "Midland", who: "investor" as const }, rowCount: 2, done: 0, truncated: false, createdBy: user._id, createdAt: at });
      const locked = { status: "locked" as const };
      const base = { organizationId: org, mailing: {}, properties: 1, totalValueCents: 0, why: "", kinds: ["investor" as const], listIds: [listId], status: "new" as const, createdAt: at };
      await ctx.db.insert("outreachContacts", { ...base, key: "sim", name: "Looked Up LLC", phones: [{ number: "+14325550100", type: "mobile", source: "batchdata" }], enrichment: { phone: { status: "found", source: "batchdata", requestedBy: user._id, simulated: true }, email: locked, person: locked } });
      await ctx.db.insert("outreachContacts", { ...base, key: "none", name: "Untouched LLC", enrichment: { phone: locked, email: locked, person: locked } });
      return listId;
    });
    expect((await co.as.query(api.outreach.contacts, { organizationId: org, listId })).simulating).toBe(true);
    // Nothing here is the company's own: the list can go in one tap, and takes both owners with it.
    expect((await listsNow(t, co))[0]).toMatchObject({ deletable: true, worked: 0 });
    // One left on no list from before this rule: the sweep on deploy clears it, with no real source connected.
    await t.run(async (ctx) => {
      const [c] = await ctx.db.query("outreachContacts").collect();
      const { _id, _creationTime, ...rest } = c;
      await ctx.db.insert("outreachContacts", { ...rest, key: "left", name: "Left Behind LLC", listIds: [] });
    });
    expect(await t.mutation(internal.outreach.clearLeftovers, {})).toEqual({ removed: 1, done: true });
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId });
    const names = async () => (await t.run(async (ctx) => ctx.db.query("outreachContacts").collect())).map((c) => c.name);
    expect(await names()).toEqual([]);
    vi.unstubAllEnvs();
  });

  test("owners on no list: shown on their own with a count, removable all at once or some; leads and clients stay; a list can take its worked owners with it", async () => {
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const at = "2026-11-01T00:00:00.000Z";
    const lead = (await co.as.mutation(api.leads.create, { organizationId: org, data: { name: "Sent LLC" } }))!._id;
    const { listId, a } = await t.run(async (ctx) => {
      const [user] = await ctx.db.query("users").collect();
      const listId = await ctx.db.insert("outreachLists", { organizationId: org, title: "Going", definition: { county: "Midland", who: "investor" as const }, rowCount: 3, done: 0, truncated: false, createdBy: user._id, createdAt: at });
      const locked = { status: "locked" as const };
      const contact = (name: string, extra: Record<string, unknown> = {}) =>
        ctx.db.insert("outreachContacts", { organizationId: org, key: name, name, mailing: {}, properties: 1, totalValueCents: 0, why: "", kinds: ["investor"], listIds: [], status: "new", createdAt: at, enrichment: { phone: locked, email: locked, person: locked }, ...extra });
      const a = await contact("Kept A LLC", { note: "Call in spring" });
      await contact("Kept B LLC", { status: "no_answer" });
      await contact("Sent LLC", { status: "lead", leadId: lead });
      await contact("On List LLC", { listIds: [listId] });
      await contact("Worked On List LLC", { listIds: [listId], status: "callback" });
      await contact("Sent On List LLC", { listIds: [listId], status: "lead", leadId: lead });
      // Being looked up: the answer asked for is on the way, so it stays whatever is deleted.
      const running = { phone: { status: "running" as const, at, requestedBy: user._id }, email: locked, person: locked };
      await contact("Looking Up LLC", { enrichment: running });
      await contact("Looking Up On List LLC", { listIds: [listId], enrichment: running });
      return { listId, a };
    });
    // Saved straight into the table: filed under their list as owners a list adds are (the deploy's backfill does it for older ones).
    await t.mutation(internal.outreach.backfillFiling, {});
    const view = await co.as.query(api.outreach.contacts, { organizationId: org, unlisted: true });
    expect(view.rows.map((r) => r.name).sort()).toEqual(["Kept A LLC", "Kept B LLC", "Looking Up LLC", "Sent LLC"]);
    expect(view.unlisted).toBe(4);
    expect((await co.as.query(api.outreach.contacts, { organizationId: org, listId })).unlisted).toBe(4);
    // Some of them: just the one asked for.
    expect(await co.as.mutation(api.outreach.removeUnlisted, { organizationId: org, contactIds: [a] })).toEqual({ removed: 1, kept: 0 });
    // All of them: the lead's owner stays, and so does the one still being looked up.
    expect(await co.as.mutation(api.outreach.removeUnlisted, { organizationId: org })).toEqual({ removed: 1, kept: 2 });
    const names = async () => (await t.run(async (ctx) => ctx.db.query("outreachContacts").collect())).map((c) => c.name).sort();
    expect(await names()).toEqual(["Looking Up LLC", "Looking Up On List LLC", "On List LLC", "Sent LLC", "Sent On List LLC", "Worked On List LLC"]);
    // Deleting a list with its worked owners too: only the lead's owner and the one being looked up stay.
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId, alsoWorked: true });
    expect(await names()).toEqual(["Looking Up LLC", "Looking Up On List LLC", "Sent LLC", "Sent On List LLC"]);
  });

  test("starting over removes a company's lists and owners, after a dry run; leads and other companies stay", async () => {
    const t = setup();
    const co = await proCompany(t);
    const other = await proCompany(t, "other@paint.example");
    const at = "2026-11-01T00:00:00.000Z";
    const lead = await co.as.mutation(api.leads.create, { organizationId: co.organizationId, data: { name: "City Of Midland" } });
    const leadId = lead!._id;
    const names = await t.run(async (ctx) => {
      const [a, b] = await Promise.all([ctx.db.get(co.organizationId), ctx.db.get(other.organizationId)]);
      const [user] = await ctx.db.query("users").collect();
      for (const organizationId of [co.organizationId, other.organizationId]) {
        const listId = await ctx.db.insert("outreachLists", { organizationId, title: "Investors", definition: { county: "Midland", who: "investor" as const }, rowCount: 2, done: 0, truncated: false, createdBy: user._id, createdAt: at });
        for (const name of ["Oak Plaza LLC", "City Of Midland"])
          await ctx.db.insert("outreachContacts", { organizationId, key: name, name, mailing: {}, properties: 1, totalValueCents: 0, why: "", kinds: ["investor"], listIds: [listId], status: "new", createdAt: at, ...(name === "City Of Midland" && organizationId === co.organizationId ? { leadId } : {}) });
      }
      return { mine: a!.name, theirs: b!.name };
    });
    const count = async (organizationId: typeof co.organizationId) =>
      t.run(async (ctx) => [
        (await ctx.db.query("outreachLists").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).length,
        (await ctx.db.query("outreachContacts").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).length,
      ]);
    // A dry run only reports.
    expect(await t.mutation(internal.outreach.startOver, { organization: names.mine })).toMatchObject({ dryRun: true, matches: [{ organization: names.mine, lists: 1, owners: 2, sentToLeads: 1 }] });
    expect(await count(co.organizationId)).toEqual([1, 2]);
    await t.mutation(internal.outreach.startOver, { organization: names.mine, confirm: true });
    await t.finishAllScheduledFunctions(() => {});
    expect(await count(co.organizationId)).toEqual([0, 0]);
    expect(await count(other.organizationId)).toEqual([1, 2]);
    expect(await t.run(async (ctx) => (await ctx.db.query("leads").collect()).map((l) => l.name))).toEqual(["City Of Midland"]);
  });

  test("lists are kept tidy: renamed, pinned, archived (unpinned, contacts kept) and restored; only by the company", async () => {
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const listId = await t.run(async (ctx) => {
      const [user] = await ctx.db.query("users").collect();
      return ctx.db.insert("outreachLists", { organizationId: org, title: "Shopping center owners", definition: { county: "Midland", who: "commercial" as const }, rowCount: 1, done: 0, truncated: false, createdBy: user._id, createdAt: "2026-11-01T00:00:00.000Z" });
    });
    const view = async () => (await listsNow(t, co))[0];
    expect(await view()).toMatchObject({ pinned: false, archived: false });
    await co.as.mutation(api.outreach.organizeList, { organizationId: org, listId, title: "  Midland   shopping centers ", pinned: true });
    expect(await view()).toMatchObject({ title: "Midland shopping centers", pinned: true, archived: false });
    await co.as.mutation(api.outreach.organizeList, { organizationId: org, listId, archived: true });
    expect(await view()).toMatchObject({ pinned: false, archived: true });
    await co.as.mutation(api.outreach.organizeList, { organizationId: org, listId, archived: false });
    expect(await view()).toMatchObject({ archived: false });
    await expect(co.as.mutation(api.outreach.organizeList, { organizationId: org, listId, title: "   " })).rejects.toThrow(/Give the list a name/);
    const other = await proCompany(t, "other@roof.example");
    await expect(other.as.mutation(api.outreach.organizeList, { organizationId: other.organizationId, listId, pinned: true })).rejects.toThrow(/No such list/);
    await expect(other.as.mutation(api.outreach.organizeList, { organizationId: org, listId, pinned: true })).rejects.toThrow();
  });

  test("rows kept before contacts existed move over on deploy, tagged with their list", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const { listId, otherId } = await t.run(async (ctx) => {
      const [user] = await ctx.db.query("users").collect();
      const base = { organizationId: org, title: "Shopping center owners", definition: { county: "Midland", who: "commercial" as const }, rowCount: 1, done: 0, truncated: false, createdBy: user._id, createdAt: "2026-11-01T00:00:00.000Z" };
      const listId = await ctx.db.insert("outreachLists", base);
      const otherId = await ctx.db.insert("outreachLists", { ...base, definition: { county: "Midland", who: "investor" } });
      const row = { organizationId: org, key: "OAK PLAZA LLC|1 MAIN ST|75201", name: "Oak Plaza LLC", company: "Oak Plaza LLC", mailing: { address: "1 MAIN ST", zip: "75201" }, property: { parcelId: (await ctx.db.insert("parcels", { county: "Midland", cadId: "R-1", useCode: "F1", siteAddress: "12 MIDKIFF RD", addressKey: "12 MIDKIFF RD", looseKey: "12 MIDKIFF", owner: "OAK PLAZA LLC", mailing: {}, ownerOccupied: false, companyOwned: true, importedAt: "2026-11-01T00:00:00.000Z" })), address: "12 Midkiff Rd", useCode: "F1", valueCents: 300_000_000 }, properties: 1, totalValueCents: 300_000_000, why: "Commercial building worth $3M" };
      await ctx.db.insert("outreachRows", { ...row, listId, status: "done", note: "Mailed" });
      await ctx.db.insert("outreachRows", { ...row, listId: otherId, status: "new" });
      return { listId, otherId };
    });
    expect(await t.mutation(internal.outreach.migrateRows, {})).toEqual({ moved: 2, more: false });
    const rows = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    expect(rows.map((r) => [r.name, r.kinds, r.listIds, r.status, r.note])).toEqual([["Oak Plaza LLC", ["commercial", "investor"], [listId, otherId], "done", "Mailed"]]);
    await t.run(async (ctx) => {
      expect(await ctx.db.query("outreachRows").collect()).toEqual([]);
    });
    expect(await t.mutation(internal.outreach.migrateRows, {})).toEqual({ moved: 0, more: false });
  });

  test("enriching a contact runs the stack per field: the person behind an LLC free, a found phone for a company $2, emails and misses free", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const rows = (await read()).rows;
    const oak = rows.find((r) => r.name === "Oak Plaza LLC")!;
    const cityHall = rows.find((r) => r.name === "City Of Midland")!;
    expect(oak.enrichment).toEqual({ phone: { status: "locked" }, email: { status: "locked" }, person: { status: "locked" }, research: { status: "locked" } });
    expect((await read()).coverage).toEqual({ phone: { found: 0, total: 2, sources: 0 }, email: { found: 0, total: 2, sources: 0 }, person: { found: 0, total: 2, sources: 0 }, research: { found: 0, total: 2, sources: 0 } });

    // No balance: refused before anything is queued. The person lookup alone is free.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id] })).rejects.toThrow(/Balance too low: \$2\.00 needed for 1 phone, \$0\.00 available/);
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["person"] })).resolves.toMatchObject({ queued: 1, costCents: 0 });
    expect((await read()).rows.find((r) => r.id === oak.id)!.enrichment.person.status).toBe("running");
    // No key for it: a failed cell that says so, nothing charged, and not counted as a source attempt.
    vi.stubEnv("TX_COMPTROLLER_API_KEY", "");
    vi.stubEnv("BATCHDATA_API_KEY", "");
    await t.finishAllScheduledFunctions(() => {});
    const noKey = (await read()).rows.find((r) => r.id === oak.id)!;
    expect(noKey.enrichment.person).toMatchObject({ status: "failed", error: expect.stringContaining("TX_COMPTROLLER_API_KEY"), tries: [{ source: "roll", outcome: "skipped", note: "The mail goes to Dallas, off the roll" }, { source: "permits", outcome: "skipped", note: "No permits at the property" }, { source: "tx-comptroller", outcome: "skipped", note: "Not connected" }, { source: "opensosdata", outcome: "skipped", note: "Not connected" }, { source: "cobalt", outcome: "skipped", note: "Not connected" }] });

    // With keys: the Comptroller names Oak Plaza's manager, BatchData finds her phones and an email; the city gets nothing.
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 450 }));
    vi.stubEnv("TX_COMPTROLLER_API_KEY", "cpa-key");
    vi.stubEnv("BATCHDATA_API_KEY", "bd-key");
    vi.stubEnv("TRESTLE_API_KEY", "tr-key");
    const calls: Array<{ url: string; headers: Record<string, string>; body?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
        calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string>, body });
        const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
        // The contact check: the mobile is hers (and so is the email sent along); the VoIP and the landline aren't.
        if (url.includes("trestleiq")) {
          const q = new URL(url).searchParams;
          const phone = q.get("phone");
          const email = q.get("email") ? { contact_grade: "B", is_valid: true, name_match: true } : null;
          if (phone === "4325550199") return json({ phone: { contact_grade: "C", is_valid: true, activity_score: 60, line_type: "Landline", name_match: false }, email, add_ons: { litigator_checks: { phone_is_litigator_risk: false } } });
          if (phone === "4325550177") return json({ phone: { contact_grade: "D", is_valid: true, activity_score: 40, line_type: "NonFixedVOIP", name_match: false }, email, add_ons: { litigator_checks: { phone_is_litigator_risk: false } } });
          return json({ phone: { contact_grade: "A", is_valid: true, activity_score: 95, line_type: "Mobile", name_match: true }, email, add_ons: { litigator_checks: { phone_is_litigator_risk: false } } });
        }
        if (url.includes("franchise-tax-list")) {
          const name = decodeURIComponent(url.split("name=")[1]);
          return json({ success: true, data: name === "OAK PLAZA LLC" ? [{ name: "OAK PLAZA LLC", taxpayerId: "32011111111", mailingAddressZip: "75201" }] : [], count: 1 });
        }
        if (url.includes("franchise-tax/32011111111")) {
          return json({
            success: true,
            data: {
              name: "OAK PLAZA LLC",
              officerInfo: [
                { AGNT_NM: "OAK HOLDINGS INC", AGNT_TITL_TX: "MEMBER", CITY_NM: "DALLAS", ST_CD: "TX" },
                { AGNT_NM: "DANA REYES", AGNT_TITL_TX: "MANAGER", AD_STR_POB_TX: "1 MAIN ST STE 400", CITY_NM: "DALLAS", ST_CD: "TX", AD_ZP: "752011234" },
                { AGNT_NM: "SAM REYES", AGNT_TITL_TX: "SECRETARY", CITY_NM: "DALLAS", ST_CD: "TX" },
              ],
            },
          });
        }
        const requests = (body as { requests: Array<{ propertyAddress: { street: string }; name?: { first?: string; last?: string } }> }).requests;
        const hit = requests[0].propertyAddress.street.startsWith("12 ");
        return json({
          results: {
            persons: hit
              ? [
                  {
                    name: { first: "Dana", last: "Reyes" },
                    phoneNumbers: [
                      { number: "432-555-0199", type: "Land Line", tcpa: true, score: 60 },
                      { number: "(432) 555-0100", type: "Mobile", dnc: false, reachable: true, score: 95 },
                      { number: "+1 432 555 0100", type: "Mobile" },
                      { number: "432-555-0177", type: "VoIP", score: 95 },
                    ],
                    emails: [{ email: "Dana@OakPlaza.com" }, { email: "dana@oakplaza.com" }],
                  },
                ]
              : [],
          },
        });
      }),
    );
    await expect(legacyQueue(t, co, { organizationId: org, contactIds: [oak.id, cityHall.id, oak.id] })).resolves.toMatchObject({ queued: 2, costCents: 400 });
    const running = (await read()).rows;
    expect(running.find((r) => r.id === oak.id)!.enrichment).toMatchObject({ person: { status: "running" }, phone: { status: "running" }, email: { status: "running" } });
    expect(running.find((r) => r.id === cityHall.id)!.enrichment).toMatchObject({ person: { status: "running" }, phone: { status: "running" } });
    // Running ones aren't queued twice.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id] })).resolves.toMatchObject({ queued: 0, costCents: 0 });
    await t.finishAllScheduledFunctions(() => {});

    const traced = await read();
    const oakNow = traced.rows.find((r) => r.id === oak.id)!;
    expect(oakNow.person).toEqual({ name: "Dana Reyes", title: "Manager", address: "1 MAIN ST STE 400, DALLAS, TX, 75201", source: "tx-comptroller" });
    expect(oakNow.enrichment).toMatchObject({
      person: { status: "found", source: "tx-comptroller" },
      phone: { status: "found", source: "batchdata", chargedCents: 200 },
      email: { status: "found", source: "batchdata" },
    });
    // The ledger for the sheet: every source's turn, in order; Tracerfy isn't connected in this test.
    expect(oakNow.enrichment.person.tries).toEqual([{ source: "roll", outcome: "skipped", note: "The mail goes to Dallas, off the roll" }, { source: "permits", outcome: "skipped", note: "No permits at the property" }, { source: "tx-comptroller", outcome: "hit", note: "Dana Reyes, Manager" }, { source: "opensosdata", outcome: "skipped", note: "Not connected" }, { source: "cobalt", outcome: "skipped", note: "Not connected" }]);
    expect(oakNow.enrichment.phone.tries).toEqual([
      { source: "permits", outcome: "skipped", note: "No permits at the property" },
      { source: "batchdata", outcome: "hit", note: "3 numbers" },
      { source: "tracerfy", outcome: "skipped", note: "Not connected" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic-mobile", outcome: "skipped", note: "Not connected" },
      { source: "trestle", outcome: "hit", note: "3 of 3 live · 1 in the owner's name · 1 personal" },
      { source: "twilio", outcome: "skipped", note: "Not needed, already checked" },
      { source: "tracerfy-dnc", outcome: "skipped", note: "Not connected" },
    ]);
    expect(oakNow.enrichment.email.tries).toEqual([
      { source: "permits", outcome: "skipped", note: "No permits at the property" },
      { source: "batchdata", outcome: "hit", note: "1 email" },
      { source: "tracerfy", outcome: "skipped", note: "Not connected" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "hunter", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic", outcome: "skipped", note: "Not connected" },
      { source: "zerobounce", outcome: "skipped", note: "Not connected" },
      // The contact check's word on the email, from the call made for her mobile.
      { source: "trestle", outcome: "hit", note: "In the owner's name · grade B" },
    ]);
    // Ranked: the name match first at 100, then the vendor's score, then mobile before VoIP before landline; the DNC landline is kept but flagged. Each carries the checker's grade.
    expect(oakNow.phones).toEqual([
      { number: "4325550100", type: "mobile", line: "personal", verified: true, score: 100, grade: "A", source: "batchdata" },
      { number: "4325550177", type: "voip", line: "personal", verified: true, score: 95, grade: "D", source: "batchdata" },
      { number: "4325550199", type: "landline", line: "personal", dnc: true, verified: true, score: 60, grade: "C", source: "batchdata" },
    ]);
    expect(oakNow.emails).toEqual([{ email: "dana@oakplaza.com", source: "batchdata", nameMatch: true, grade: "B" }]);
    // One contact-check call per number; the email rode on the first only.
    const tr = calls.filter((c) => c.url.includes("trestleiq")).map((c) => new URL(c.url).searchParams);
    expect(tr.map((q) => [q.get("phone"), q.get("email"), q.get("name"), q.get("business.name")])).toEqual([
      ["4325550100", "dana@oakplaza.com", "Dana Reyes", "Oak Plaza LLC"],
      ["4325550177", null, "Dana Reyes", "Oak Plaza LLC"],
      ["4325550199", null, "Dana Reyes", "Oak Plaza LLC"],
    ]);
    const cityNow = traced.rows.find((r) => r.id === cityHall.id)!;
    // The state has no entity called City Of Midland, and BatchData has nothing for it: three free misses.
    expect(cityNow.enrichment).toMatchObject({ phone: { status: "none" }, email: { status: "none" }, person: { status: "none" } });
    expect(cityNow.enrichment.person.tries).toEqual([{ source: "roll", outcome: "skipped", note: "No home owned by a person at the mailing address" }, { source: "permits", outcome: "skipped", note: "No permits at the property" }, { source: "tx-comptroller", outcome: "miss", note: "No match" }, { source: "opensosdata", outcome: "skipped", note: "Not connected" }, { source: "cobalt", outcome: "skipped", note: "Not connected" }]);
    expect(cityNow.phones).toEqual([]);
    expect(traced.balanceCents).toBe(250);
    expect(traced.coverage).toEqual({ phone: { found: 1, total: 2, sources: 1 }, email: { found: 1, total: 2, sources: 1 }, person: { found: 1, total: 2, sources: 1 }, research: { found: 0, total: 2, sources: 0 } });
    expect(traced.phoneHitRate).toBe(0.5);
    // The Comptroller was asked by name with the key; BatchData was asked once per contact, for the manager by name.
    const cpa = calls.filter((c) => c.url.includes("comptroller.texas.gov"));
    expect(cpa.every((c) => c.headers["x-api-key"] === "cpa-key")).toBe(true);
    // City Of Midland, not listed as written, was asked again by its first words ("CITY OF", "CITY"): two more, still nothing.
    expect(cpa.filter((c) => c.url.includes("franchise-tax-list")).map((c) => decodeURIComponent(c.url.split("name=")[1]))).toEqual(expect.arrayContaining(["CITY OF MIDLAND", "CITY OF", "CITY"]));
    expect(cpa).toHaveLength(5);
    const bd = calls.filter((c) => c.url === "https://api.batchdata.com/api/v1/property/skip-trace");
    expect(bd).toHaveLength(2);
    const oakAsk = bd.find((c) => (c.body as { requests: Array<{ propertyAddress: { street: string } }> }).requests[0].propertyAddress.street === "12 Midkiff Rd")!;
    expect((oakAsk.body as { requests: Array<{ name: unknown }> }).requests[0].name).toEqual({ first: "Dana", last: "Reyes" });
    await t.run(async (ctx) => {
      const charges = await ctx.db.query("walletTransactions").collect();
      expect(charges.map((c) => [c.type, c.amountCents, c.balanceAfterCents, c.contactId, c.note])).toEqual([["unlock", -200, 250, oak.id, "Phone for Oak Plaza LLC via BatchData"]]);
      const stats = (await ctx.db.query("dataSourceStats").collect()).map((s) => [s.source, s.field, s.attempts, s.hits, s.chargedCents]).sort();
      expect(stats).toEqual([
        ["batchdata", "email", 1, 1, 0],
        ["batchdata", "phone", 1, 1, 200],
        ["none", "email", 1, 0, 0],
        ["none", "person", 1, 0, 0],
        ["none", "phone", 1, 0, 0],
        ["trestle", "email", 1, 1, 0],
        ["trestle", "phone", 1, 1, 0],
        ["tx-comptroller", "person", 1, 1, 0],
      ]);
    });
    // Staff see the stack with this company's numbers.
    const ops = await signUp(t, "ops@webb.example", { role: "staff" });
    const stack = await ops.as.query(api.outreach.sources, { organizationId: org });
    expect(stack.map((s) => [s.name, s.connected, s.stats.map((x) => [x.field, x.attempts, x.hits, x.chargedCents])])).toEqual([
      ["roll", true, [["person", 0, 0, 0]]],
      ["permits", true, [["person", 0, 0, 0], ["phone", 0, 0, 0], ["email", 0, 0, 0]]],
      ["tx-comptroller", true, [["person", 1, 1, 0]]],
      ["opensosdata", false, [["person", 0, 0, 0]]],
      ["cobalt", false, [["person", 0, 0, 0]]],
      ["batchdata", true, [["phone", 1, 1, 200], ["email", 1, 1, 0]]],
      ["tracerfy", false, [["phone", 0, 0, 0], ["email", 0, 0, 0]]],
      ["enformion", false, [["phone", 0, 0, 0], ["email", 0, 0, 0]]],
      ["leadmagic-mobile", false, [["phone", 0, 0, 0]]],
      ["hunter", false, [["email", 0, 0, 0]]],
      ["leadmagic", false, [["email", 0, 0, 0]]],
      ...["usaskips", "usaskips-search", "skipreach", "millionphones", "fastappend"].map(name =>
        [name, false, [["phone", 0, 0, 0], ["email", 0, 0, 0]]]),
      ["trestle", true, [["phone", 1, 1, 0], ["email", 1, 1, 0]]],
      ["twilio", false, [["phone", 0, 0, 0]]],
      ["tracerfy-dnc", false, [["phone", 0, 0, 0]]],
      ["zerobounce", false, [["email", 0, 0, 0]]],
    ]);
    await expect(co.as.query(api.outreach.sources, { organizationId: org })).rejects.toThrow(/staff/);
    // A found field isn't traced again; a failed one can be. A deleted list keeps its paid contact.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id] })).resolves.toMatchObject({ queued: 0, costCents: 0 });
    await expect(legacyQueue(t, co, { organizationId: org, contactIds: [cityHall.id], fields: ["phone"] })).resolves.toMatchObject({ queued: 1, costCents: 200 });
    await t.finishAllScheduledFunctions(() => {});
    const lists = await listsNow(t, co);
    expect(lists[0].deletable).toBe(false);
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: lists[0].id });
    expect((await read()).rows.map((r) => [r.name, r.kinds, r.phones.length])).toEqual([["Oak Plaza LLC", [], 3]]);
  });

  test("before anything is paid for, the appraisal district is asked whether the owner still owns the house", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const ids = await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    for (const who of ["wealthy", "recent_buyer", "absentee"] as const) await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const rows = (await read()).rows;
    const [vance, reyes, ortiz] = ["Vance Robert & Linda", "Reyes Samuel", "Ortiz Maria"].map((name) => rows.find((r) => r.name === name)!);
    // Each one's house under the district's own numbering, as the real roll has it.
    const cad: Record<string, string> = {};
    await t.run(async (ctx) => {
      for (const [i, c] of [vance, reyes, ortiz].entries()) {
        const contact = await ctx.db.get(c.id as Id<"outreachContacts">);
        cad[c.name] = `R00000010${i}`;
        await ctx.db.patch(contact!.property!.parcelId, { cadId: cad[c.name] });
      }
    });
    expect(Object.keys(ids).length).toBeGreaterThan(0);
    vi.stubEnv("BATCHDATA_API_KEY", "bd-key");
    const page = (owner: string, mail: string, deeds: string) =>
      `<html><body><table><tr><td id="webprop_name">${owner}</td></tr><tr><td id="webprop_mailaddress">${mail}</td></tr></table><table><tbody id="tableBld"><tr><td>101</td><td>RES</td><td>RESIDENCE</td></tr></tbody></table><table><tbody id="tableSale">${deeds}</tbody></table></body></html>`;
    const deed = (who: string, date: string) => `<tr><td align='left'>${who}</td><td></td><td></td><td align='right'>${date}</td><td>2026-1</td></tr>`;
    const asked: Array<{ url: string; body?: { requests: Array<{ mailingAddress?: { street: string; city: string; zip?: string } }> } }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        asked.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
        const id = new URL(url).searchParams.get("id");
        // The Vances sold in September; Reyes still owns his, with his bill going to a box now; for Ortiz the site says no.
        if (id === cad[vance.name]) return new Response(page("NEW BUYER JANE", "1 ELM ST<br/>MIDLAND, TX 79705", deed("VANCE ROBERT & LINDA", "9/16/2026")), { status: 200 });
        if (id === cad[reyes.name]) return new Response(page("REYES SAMUEL", "PO BOX 77<br/>ODESSA, TX 79760-1234", deed("SELLER BEFORE", "8/1/2026")), { status: 200 });
        if (id === cad[ortiz.name]) return new Response("no", { status: 403 });
        return new Response(JSON.stringify({ results: { persons: [{ phoneNumbers: [{ number: "4325550300", type: "Mobile" }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );

    // Sold: the lookup stops at the district, says who owns it now, and nothing is asked of a paid source or charged.
    await legacyQueue(t, co, { organizationId: org, contactIds: [vance.id], fields: ["phone"] });
    await t.finishAllScheduledFunctions(() => {});
    let now = (await read()).rows.find((r) => r.id === vance.id)!;
    expect(now.enrichment.phone).toMatchObject({ status: "failed", tries: [{ source: "district", outcome: "miss", note: expect.stringContaining("Owner today: ") }] });
    expect(now.enrichment.phone.error).toMatch(/^Sold Sep 2026: the appraisal district now lists .+ as the owner\. Nothing was looked up and nothing charged\.$/);
    expect(asked.map((a) => new URL(a.url).hostname)).toEqual(["iswdataclient.azurewebsites.net"]);
    expect((await read()).balanceCents).toBe(500);

    // Still the owner: the lookup goes on, with where the district sends the bill today.
    asked.length = 0;
    await legacyQueue(t, co, { organizationId: org, contactIds: [reyes.id], fields: ["phone"] });
    await t.finishAllScheduledFunctions(() => {});
    now = (await read()).rows.find((r) => r.id === reyes.id)!;
    expect(now.enrichment.phone).toMatchObject({ status: "found", source: "batchdata", chargedCents: 100 });
    expect(asked.map((a) => new URL(a.url).hostname)).toEqual(["iswdataclient.azurewebsites.net", "api.batchdata.com"]);
    expect(asked[1].body!.requests[0].mailingAddress).toEqual({ street: "PO BOX 77", city: "ODESSA", state: "TX", zip: "79760" });

    // The district's site says no: asked once, and the lookup carries on with what the app has.
    asked.length = 0;
    await legacyQueue(t, co, { organizationId: org, contactIds: [ortiz.id], fields: ["phone"] });
    await t.finishAllScheduledFunctions(() => {});
    now = (await read()).rows.find((r) => r.id === ortiz.id)!;
    expect(now.enrichment.phone).toMatchObject({ status: "found", source: "batchdata" });
    expect(asked.map((a) => new URL(a.url).hostname)).toEqual(["iswdataclient.azurewebsites.net", "api.batchdata.com"]);
  });

  test("what BatchData misses falls through to Tracerfy; a vendor error is skipped free", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    // The Vances (wealthy), Samuel Reyes (a recent buyer) and Maria Ortiz (absentee) in the CRM.
    for (const who of ["wealthy", "recent_buyer", "absentee"] as const) await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const vance = (await read()).rows.find((r) => r.name === "Vance Robert & Linda")!;
    vi.stubEnv("BATCHDATA_API_KEY", "bd-key");
    vi.stubEnv("TRACERFY_API_KEY", "tf-key");
    vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api/");
    vi.stubEnv("ZEROBOUNCE_API_KEY", "zb-key");
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let batchDataStatus = 200;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
        calls.push({ url, body });
        const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
        if (url.includes("batchdata")) return batchDataStatus === 200 ? json({ results: { persons: [] } }) : json({ message: "Rate limited" }, batchDataStatus);
        // ZeroBounce: the Vances' address is live.
        if (url.includes("zerobounce")) return json({ address: "robert@vance.example", status: "valid", sub_status: "" });
        // The Do Not Call scrub, with the same key: the mobile is on the Texas list, the landline is clear.
        if (url.endsWith("/dnc/lookup/")) {
          const phones = (body as unknown as Array<{ phone: string }>).map((p) => p.phone);
          return json({
            results: phones.map((phone) => ({ phone, hit: phone === "4325550301", national_dnc: false, state_dnc: phone === "4325550301", state_dnc_list: phone === "4325550301" ? ["TX"] : [], litigator: false, is_clean: phone !== "4325550301", credits_deducted: 5 })),
            credits_deducted: phones.length * 5,
          });
        }
        // Tracerfy: two people at the address; the Vances are the ones asked for.
        return json({
          hit: true,
          persons_count: 2,
          credits_deducted: 1,
          persons: [
            { first_name: "Pat", last_name: "Tenant", phones: [{ number: "4325559999", type: "Mobile", rank: 1 }], emails: [] },
            {
              first_name: "Robert",
              last_name: "Vance",
              phones: [
                { number: "(432) 555-0300", type: "Landline", dnc: false, tcpa: false, rank: 2 },
                { number: "432-555-0301", type: "Mobile", dnc: true, rank: 1 },
              ],
              emails: [{ email: "Robert@Vance.example", rank: 1 }],
            },
          ],
        });
      }),
    );
    await legacyQueue(t, co, { organizationId: org, contactIds: [vance.id], fields: ["phone", "email"] });
    await t.finishAllScheduledFunctions(() => {});
    let now = (await read()).rows.find((r) => r.id === vance.id)!;
    expect(now.enrichment).toMatchObject({ phone: { status: "found", source: "tracerfy", chargedCents: 100 }, email: { status: "found", source: "tracerfy" } });
    expect(now.enrichment.phone.tries).toEqual([
      { source: "batchdata", outcome: "miss", note: "No match" },
      { source: "tracerfy", outcome: "hit", note: "2 numbers" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic-mobile", outcome: "skipped", note: "Not connected" },
      { source: "trestle", outcome: "skipped", note: "Not connected" },
      { source: "twilio", outcome: "skipped", note: "Not connected" },
      { source: "tracerfy-dnc", outcome: "hit", note: "1 of 2 clear · 1 on the Do Not Call list (TX)" },
    ]);
    // Rank 1 first even though it's DNC; the landline follows. Only the Vances' numbers, not the tenant's.
    expect(now.phones).toEqual([
      { number: "4325550301", type: "mobile", line: "personal", dnc: true, score: 99, source: "tracerfy" },
      { number: "4325550300", type: "landline", line: "personal", score: 98, source: "tracerfy" },
    ]);
    const dnc = calls.filter((c) => c.url === "https://www.tracerfy.com/v2/api/dnc/lookup/");
    expect(dnc).toHaveLength(1);
    expect(dnc[0].body).toEqual([{ phone: "4325550301" }, { phone: "4325550300" }]);
    // Checked and deliverable: marked verified, and the checker's turn closes the email ledger.
    expect(now.emails).toEqual([{ email: "robert@vance.example", source: "tracerfy", verified: true }]);
    expect(now.enrichment.email.tries).toEqual([
      { source: "batchdata", outcome: "miss", note: "No match" },
      { source: "tracerfy", outcome: "hit", note: "1 email" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "hunter", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic", outcome: "skipped", note: "Not connected" },
      { source: "zerobounce", outcome: "hit", note: "1 of 1 deliverable" },
      { source: "trestle", outcome: "skipped", note: "Not connected" },
    ]);
    expect(calls.filter((c) => c.url.startsWith("https://api.zerobounce.net/v2/validate?api_key=zb-key&email=robert%40vance.example"))).toHaveLength(1);
    // Asked by name (the roll's "VANCE ROBERT & LINDA"), at the sandbox, after BatchData came back empty.
    const tf = calls.filter((c) => c.url.startsWith("https://mock.tracerfy.com/v1/api/trace/lookup/"));
    expect(tf).toHaveLength(1);
    expect(tf[0].body).toMatchObject({ address: "1 Spruce Av", city: "Midland", state: "TX", find_owner: false, first_name: "Robert", last_name: "Vance" });
    expect(calls.filter((c) => c.url.includes("batchdata"))).toHaveLength(1);
    expect((await read()).balanceCents).toBe(400);
    await t.run(async (ctx) => {
      const stats = (await ctx.db.query("dataSourceStats").collect()).map((s) => [s.source, s.field, s.attempts, s.hits, s.chargedCents]).sort();
      expect(stats).toEqual([
        ["tracerfy", "email", 1, 1, 0],
        ["tracerfy", "phone", 1, 1, 100],
        ["tracerfy-dnc", "phone", 1, 1, 0],
        ["zerobounce", "email", 1, 1, 0],
      ]);
    });

    // BatchData errors out: Tracerfy still answers, and the cell carries no error.
    batchDataStatus = 429;
    const reyes = (await read()).rows.find((r) => r.name === "Reyes Samuel")!;
    await legacyQueue(t, co, { organizationId: org, contactIds: [reyes.id], fields: ["phone"] });
    await t.finishAllScheduledFunctions(() => {});
    now = (await read()).rows.find((r) => r.id === reyes.id)!;
    expect(now.enrichment.phone).toMatchObject({ status: "found", source: "tracerfy" });
    expect(now.enrichment.phone.error).toBeUndefined();
    expect(now.enrichment.phone.tries).toEqual([
      { source: "batchdata", outcome: "error", note: expect.stringContaining("429") },
      // Nobody at the address shares Reyes's surname, so every number there counts.
      { source: "tracerfy", outcome: "hit", note: "3 numbers" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic-mobile", outcome: "skipped", note: "Not connected" },
      { source: "trestle", outcome: "skipped", note: "Not connected" },
      { source: "twilio", outcome: "skipped", note: "Not connected" },
      // The same three numbers as the Vances' address, one of them on the Texas list.
      { source: "tracerfy-dnc", outcome: "hit", note: "2 of 3 clear · 1 on the Do Not Call list (TX)" },
    ]);

    // Tracerfy out of credits and BatchData empty: nothing charged, and the phone waits on Tracerfy's credit.
    batchDataStatus = 200;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
        if (url.includes("batchdata")) return json({ results: { persons: [] } });
        return json({ error: "Insufficient credits. Instant trace requires 5 credits per lookup. You have 0 credits." }, 402);
      }),
    );
    const ortiz = (await read()).rows.find((r) => r.name === "Ortiz Maria")!;
    await legacyQueue(t, co, { organizationId: org, contactIds: [ortiz.id], fields: ["phone"] });
    await t.finishAllScheduledFunctions(() => {});
    now = (await read()).rows.find((r) => r.id === ortiz.id)!;
    expect(now.enrichment.phone).toMatchObject({ status: "failed", error: "Tracerfy is out of credit. This lookup waits for your approval. Check the balance before retrying." });
    expect(now.enrichment.phone.tries).toEqual([
      { source: "batchdata", outcome: "miss", note: "No match" },
      { source: "tracerfy", outcome: "error", note: "Tracerfy: HTTP 402 (Insufficient credits. Instant trace requires 5 credits per lookup. You have 0 credits.)" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic-mobile", outcome: "skipped", note: "Not connected" },
    ]);
    expect((await read()).balanceCents).toBe(300);
    // An empty account is flagged on the Sources page until Tracerfy answers properly again; the earlier 429 was not (a retry handles that).
    const ops = await signUp(t, "ops@webb.example", { role: "staff" });
    const flagged = (await ops.as.query(api.outreach.sources, { organizationId: org })).find((s) => s.name === "tracerfy")!;
    expect(flagged.stats.map((s) => [s.field, s.problem])).toEqual([
      ["phone", "Tracerfy: HTTP 402 (Insufficient credits. Instant trace requires 5 credits per lookup. You have 0 credits.)"],
      ["email", undefined],
    ]);
    expect(flagged.outOfCredit).toBe(new Date(NOW).toISOString());
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
        if (new URL(url).pathname.endsWith("/analytics/usage/")) return json({ balance: { credits: 5 } });
        return url.includes("batchdata") ? json({ results: { persons: [] } }) : json({ hit: false });
      }),
    );
    // An explicit retry can use a refill immediately. A real response, even a miss, clears the hold.
    vi.setSystemTime(NOW + 1);
    await legacyQueue(t, co, { organizationId: org, contactIds: [ortiz.id], fields: ["phone"] });
    await t.finishAllScheduledFunctions(() => {});
    expect((await read()).rows.find((r) => r.id === ortiz.id)!.enrichment.phone.status).toBe("none");
    const cleared = (await ops.as.query(api.outreach.sources, { organizationId: org })).find((s) => s.name === "tracerfy")!;
    expect(cleared.stats.map((s) => [s.field, s.problem])).toEqual([["phone", undefined], ["email", undefined]]);
    expect(cleared.outOfCredit).toBeUndefined();
  });

  test("sister entities share one lookup: tagged as related, staggered, and the second copies the first's phone free once the same decision maker is named", async () => {
    // The family: legal words and numbering go, the name stays.
    expect(familyKey("NUKA HIVA ALPHA 1-54 LLC")).toBe("NUKA HIVA ALPHA");
    expect(familyKey("Nuka Hiva Alpha 55-106, LLC")).toBe("NUKA HIVA ALPHA");
    expect(familyKey("NUKA HIVA ALPHA LLC")).toBe("NUKA HIVA ALPHA");
    expect(familyKey("OAK PLAZA II LP")).toBe(familyKey("Oak Plaza LLC"));
    expect(familyKey("MIDLAND TX PROPERTIES LLC")).not.toBe(familyKey("MIDLAND HOLDINGS LLC"));
    expect(familyKey("SMITH LLC")).toBeUndefined();
    expect(familyKey("MIDLAND 2 LLC")).toBeUndefined();

    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const three = (prefix: string, owner: string, mailing: Condensed["mailing"]) =>
      ["1", "2", "3"].map((n) => parcel(`${prefix}${n}`, { owner, companyOwned: true, ownerOccupied: false, mailing }));
    await addParcels(t, [
      ...three("a", "NUKA HIVA ALPHA 1-54 LLC", { address: "3119 S COUNTY RD 1109", city: "MIDLAND", state: "TX", zip: "79706" }),
      ...three("b", "NUKA HIVA ALPHA 55-106, LLC", { address: "319 S COUNTY ROAD 1109", city: "MIDLAND", state: "TX", zip: "79706" }),
      ...three("c", "BRAZOS VENTURES LLC", { address: "9 OAK ST", city: "AUSTIN", state: "TX", zip: "78701" }),
    ]);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 1000 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const read = async () => (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const byName = async (start: string) => (await read()).find((r) => r.name.startsWith(start))!;
    const first = await byName("Nuka Hiva Alpha 1-54");
    const second = await byName("Nuka Hiva Alpha 55-106");
    const brazos = await byName("Brazos");
    // Tagged as related, both ways; an unrelated company is not.
    expect(first.related).toEqual([{ id: second.id, name: second.name }]);
    expect(second.related).toEqual([{ id: first.id, name: first.name }]);
    expect(brazos.related).toEqual([]);

    // The Comptroller names one manager for both Nuka Hiva entities, and a man of the same name at another address for Brazos.
    vi.stubEnv("TX_COMPTROLLER_API_KEY", "cpa-key");
    vi.stubEnv("BATCHDATA_API_KEY", "bd-key");
    for (const k of ["TRACERFY_API_KEY", "ENFORMION_AP_NAME", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "COBALT_API_KEY"]) vi.stubEnv(k, "");
    const batchdata: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
        if (url.includes("franchise-tax-list")) {
          const name = decodeURIComponent(url.split("name=")[1]).toUpperCase();
          const id = name.includes("BRAZOS") ? "32022222222" : name.includes("NUKA") ? `3201${name.includes("55") ? "2" : "1"}000000` : undefined;
          return json({ success: true, data: id ? [{ name, taxpayerId: id, mailingAddressZip: "79706" }] : [], count: id ? 1 : 0 });
        }
        if (url.includes("franchise-tax/")) {
          const brazosId = url.includes("32022222222");
          return json({
            success: true,
            data: {
              name: brazosId ? "BRAZOS VENTURES LLC" : "NUKA HIVA ALPHA LLC",
              officerInfo: [
                brazosId
                  ? { AGNT_NM: "KAI MOANA", AGNT_TITL_TX: "MANAGER", AD_STR_POB_TX: "50 RIVER RD", CITY_NM: "AUSTIN", ST_CD: "TX", AD_ZP: "78701" }
                  : { AGNT_NM: "KAI MOANA", AGNT_TITL_TX: "MANAGER", AD_STR_POB_TX: "1 HARBOR DR", CITY_NM: "MIDLAND", ST_CD: "TX", AD_ZP: "79706" },
              ],
            },
          });
        }
        const body = JSON.parse((init?.body as string) ?? "{}") as { requests: Array<{ propertyAddress: { street: string } }> };
        const street = body.requests[0].propertyAddress.street;
        batchdata.push(street);
        // The other Kai Moana, looked up from Brazos's parcels, has his own phone and email.
        const other = street.startsWith("C");
        return json({
          results: {
            persons: [
              {
                name: { first: "Kai", last: "Moana" },
                phoneNumbers: [{ number: other ? "512-555-0177" : "432-555-0142", type: "Mobile", score: 90 }],
                emails: [{ email: other ? "kai@brazos.example" : "kai@nukahiva.example" }],
              },
            ],
          },
        });
      }),
    );
    await expect(legacyQueue(t, co, { organizationId: org, contactIds: [first.id, second.id, brazos.id] })).resolves.toMatchObject({ queued: 3, costCents: 600 });
    // The first of the family and the unrelated company run now; the sister waits its turn.
    await t.finishAllScheduledFunctions(() => {});
    expect((await byName("Nuka Hiva Alpha 1-54")).enrichment.phone).toMatchObject({ status: "found", source: "batchdata", chargedCents: 200 });
    expect((await byName("Brazos")).enrichment.phone).toMatchObject({ status: "found", source: "batchdata", chargedCents: 200 });
    expect((await byName("Nuka Hiva Alpha 55-106")).enrichment.phone.status).toBe("running");
    const asked = batchdata.length;
    expect(asked).toBeGreaterThan(0);

    // Its turn: the same manager, so the phone and email are copied, nothing is charged and no paid source is asked.
    await t.action(internal.skipTrace.trace, { contactId: second.id, fields: ["person", "phone", "email"] });
    const copied = await byName("Nuka Hiva Alpha 55-106");
    expect(copied.person).toMatchObject({ name: "Kai Moana", source: "tx-comptroller" });
    expect(copied.phones).toEqual((await byName("Nuka Hiva Alpha 1-54")).phones);
    expect(copied.emails).toEqual((await byName("Nuka Hiva Alpha 1-54")).emails);
    expect(copied.enrichment.phone).toMatchObject({ status: "found", source: "shared", chargedCents: 0 });
    expect(copied.enrichment.email).toMatchObject({ status: "found", source: "shared" });
    expect(copied.enrichment.phone.tries![0]).toEqual({ source: "shared", outcome: "hit", note: `Same decision maker as ${first.name}; copied, no charge` });
    expect(copied.enrichment.phone.tries).toContainEqual({ source: "batchdata", outcome: "skipped", note: "Not needed, already found" });
    expect(batchdata).toHaveLength(asked);
    // Phones practice mode made up on the sister are nobody's to copy.
    const kai = { name: "Kai Moana", source: "tx-comptroller" };
    expect(await t.query(internal.outreach.sharedLookup, { contactId: second.id as Id<"outreachContacts">, person: kai })).toMatchObject({ from: first.name });
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(first.id as Id<"outreachContacts">))!;
      await ctx.db.patch(c._id, { enrichment: { ...c.enrichment, phone: { ...c.enrichment!.phone, simulated: true } } } as never);
    });
    expect(await t.query(internal.outreach.sharedLookup, { contactId: second.id as Id<"outreachContacts">, person: kai })).toBeNull();
    // Two phones paid for, not three; the copy is not a source hit on the scorecard.
    const after = await co.as.query(api.outreach.contacts, { organizationId: org });
    expect(after.balanceCents).toBe(600);
    const stats = await t.run(async (ctx) => ctx.db.query("dataSourceStats").collect());
    expect(stats.some((s) => s.source === "shared")).toBe(false);

    // Send all three to Leads at once: the two Nuka Hiva entities become one lead for Kai Moana; Brazos gets its own.
    const sent = await co.as.mutation(api.outreach.sendManyToLeads, { organizationId: org, contactIds: [first.id, second.id, brazos.id] as never });
    expect(sent).toEqual({ sent: 3, leads: 2, joined: 1 });
    const one = await byName("Nuka Hiva Alpha 1-54");
    const two = await byName("Nuka Hiva Alpha 55-106");
    expect(one.leadId).toBeDefined();
    expect(two.leadId).toBe(one.leadId);
    expect((await byName("Brazos")).leadId).not.toBe(one.leadId);
    const shared = await t.run(async (ctx) => ctx.db.get(one.leadId as never));
    expect(shared).toMatchObject({ name: "Kai Moana", company: first.name, source: "Outreach", status: "new" });
    expect((shared as { notes: string }).notes).toContain(`Also owns as ${second.name}:`);
    expect((await co.as.query(api.leads.list, { organizationId: org })).filter((l: { source?: string }) => l.source === "Outreach")).toHaveLength(2);
    // Sending again sends nobody; deleting the shared lead puts both entities back to New.
    expect(await co.as.mutation(api.outreach.sendManyToLeads, { organizationId: org, contactIds: [first.id, second.id] as never })).toEqual({ sent: 0, leads: 0, joined: 0 });
    await co.as.mutation(api.leads.remove, { id: one.leadId as never });
    expect([(await byName("Nuka Hiva Alpha 1-54")).status, (await byName("Nuka Hiva Alpha 55-106")).status]).toEqual(["new", "new"]);

    // Undo takes a send back: its leads still at New go and their owners are New again; a lead already worked stays.
    await co.as.mutation(api.leads.remove, { id: (await byName("Brazos")).leadId as never });
    vi.setSystemTime(new Date(new Date(NOW).getTime() + 60_000));
    expect(await co.as.mutation(api.outreach.sendManyToLeads, { organizationId: org, contactIds: [first.id, second.id, brazos.id] as never })).toEqual({ sent: 3, leads: 2, joined: 1 });
    const last = (await co.as.query(api.outreach.contacts, { organizationId: org })).lastSend!;
    expect(last.leads).toBe(2);
    await co.as.mutation(api.leads.update, { id: (await byName("Brazos")).leadId as never, data: { status: "contacted" } });
    expect(await co.as.mutation(api.outreach.undoSend, { organizationId: org, at: last.at })).toEqual({ removed: 1, kept: 1 });
    expect([(await byName("Nuka Hiva Alpha 1-54")).status, (await byName("Nuka Hiva Alpha 55-106")).status, (await byName("Brazos")).status]).toEqual(["new", "new", "lead"]);
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).lastSend).toBeNull();
  });

  test("a send to Leads makes one lead of a person's companies: by the decision maker they name at one address or a number they share, never by the name alone or a simulated result", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const three = (prefix: string, owner: string, street: string) =>
      ["1", "2", "3"].map((n) => parcel(`${prefix}${n}`, { owner, companyOwned: true, ownerOccupied: false, mailing: { address: street, city: "MIDLAND", state: "TX", zip: "79701" } }));
    await addParcels(t, [
      ...three("a", "BLUEBONNET HOLDINGS LLC", "100 W WALL ST"),
      ...three("b", "PERMIAN STORAGE LP", "100 W WALL ST"),
      ...three("c", "WALL STREET LOFTS LLC", "100 W WALL ST"),
      ...three("d", "ORTEGA RENTALS LLC", "400 ANDREWS HWY"),
      ...three("e", "CADDO PLAZA LLC", "500 GARFIELD ST"),
      ...three("f", "TALL CITY TOWERS LLC", "600 ILLINOIS AVE"),
      ...three("g", "GARFIELD COMMONS LLC", "700 CUTHBERT AVE"),
    ]);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const read = async () => (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const byName = async (start: string) => (await read()).find((r) => r.name.startsWith(start))!;
    const found = { status: "found" as const, at: new Date(NOW).toISOString(), source: "tx-comptroller" };
    const locked = { status: "locked" as const };
    const fill = async (start: string, patch: Record<string, unknown>) => {
      const id = (await byName(start)).id;
      await t.run(async (ctx) => ctx.db.patch(id as never, patch as never));
      return id;
    };
    // Karen Holt is general partner of three companies billed at one office: her name and that address tie them.
    const karen = { name: "Karen Holt", title: "General partner", source: "tx-comptroller" };
    const named = { person: karen, enrichment: { person: found, phone: locked, email: locked } };
    const bluebonnet = await fill("Bluebonnet", named);
    const permian = await fill("Permian", { ...named, person: { ...karen, name: "HOLT, KAREN A" } });
    const lofts = await fill("Wall Street", named);
    // Luis Ortega is named on one company; another, with nobody named, answers the same number.
    const line = { phones: [{ number: "4325557104", type: "mobile" as const, source: "batchdata" }] };
    const ortega = await fill("Ortega", { ...line, person: { name: "Luis Ortega", title: "Manager", source: "tx-comptroller" }, enrichment: { person: found, phone: { ...found, source: "batchdata" }, email: locked } });
    const caddo = await fill("Caddo", { ...line, enrichment: { person: locked, phone: { ...found, source: "batchdata" }, email: locked } });
    // A simulated lookup made Karen Holt up for this one: that ties nobody.
    const towers = await fill("Tall City", { person: karen, enrichment: { person: { ...found, simulated: true }, phone: locked, email: locked } });
    // A real lookup names a Karen Holt here too, at another address and with nothing else in common: for all anyone
    // can tell another woman of that name, so the name alone ties nobody.
    const garfield = await fill("Garfield", named);

    const all = [bluebonnet, permian, lofts, ortega, caddo, towers, garfield];
    expect(await co.as.mutation(api.outreach.sendManyToLeads, { organizationId: org, contactIds: all as never })).toEqual({ sent: 7, leads: 4, joined: 3 });
    const leadOf = async (start: string) => (await byName(start)).leadId;
    const hers = await leadOf("Bluebonnet");
    expect([await leadOf("Permian"), await leadOf("Wall Street")]).toEqual([hers, hers]);
    expect(await leadOf("Caddo")).toBe(await leadOf("Ortega"));
    expect(await leadOf("Tall City")).not.toBe(hers);
    expect(await leadOf("Garfield")).not.toBe(hers);
    expect(await leadOf("Garfield")).not.toBe(await leadOf("Tall City"));
    const lead = (await t.run(async (ctx) => ctx.db.get(hers as never))) as { name: string; company: string; notes: string };
    expect(lead).toMatchObject({ name: "Karen Holt", company: "Bluebonnet Holdings LLC" });
    expect(lead.notes).toContain("Also owns as Permian Storage LP:");
    expect(lead.notes).toContain("Also owns as Wall Street Lofts LLC:");
    // The made-up name is left off the lead it did make.
    expect((await t.run(async (ctx) => ctx.db.get((await leadOf("Tall City")) as never))) as { name: string }).toMatchObject({ name: "Tall City Towers LLC" });

    // One at a time, as from a row: the page names her company already in Leads, and the next one joins that lead.
    await co.as.mutation(api.leads.remove, { id: hers as never });
    const one = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: bluebonnet as never });
    expect(await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: permian as never, alongside: [bluebonnet] as never })).toBe(one);
    // The server looks for itself: owners named alongside that aren't run by the same person (another man's company, a
    // made-up Karen Holt) tie nothing, and her third company finds her lead by the office it shares with the other two.
    const other = await co.as.mutation(api.outreach.sendManyToLeads, { organizationId: org, contactIds: [lofts] as never, alongside: [ortega, towers] as never });
    expect(other).toEqual({ sent: 1, leads: 0, joined: 1 });
    expect(await leadOf("Wall Street")).toBe(one);
    expect(await leadOf("Wall Street")).not.toBe(await leadOf("Ortega"));
    expect(await leadOf("Wall Street")).not.toBe(await leadOf("Tall City"));
  });

  test("a running lookup's progress shows on its cell, only while it runs; a signal first seen this week is new, but not the first import", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const oak = (await read()).find((r) => r.name === "Oak Plaza LLC")!;
    const started = await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["phone"] });
    expect(started.at).toEqual(expect.any(String));
    const tries = [{ source: "permits", outcome: "skipped" as const, note: "No permits at the property" }];
    const updatedAt = (await t.run(async (ctx) => ctx.db.get(oak.id as Id<"outreachContacts">)))!.updatedAt;
    await t.mutation(internal.outreach.noteProgress, { contactId: oak.id, field: "phone", asking: "batchdata", tries });
    const progress = async () => await co.as.query(api.outreach.progress, { organizationId: org });
    expect(await progress()).toEqual([{ contactId: oak.id, field: "phone", asking: "batchdata", tries }]);
    // On its own row: the owner itself is untouched, so the owners page isn't read again for it.
    expect((await t.run(async (ctx) => ctx.db.get(oak.id as Id<"outreachContacts">)))!.updatedAt).toBe(updatedAt);
    expect((await read()).find((r) => r.id === oak.id)!.enrichment.phone).toMatchObject({ status: "running" });
    // The next step replaces it, not adds another.
    await t.mutation(internal.outreach.noteProgress, { contactId: oak.id, field: "phone", asking: "tracerfy", tries });
    expect((await progress()).map((p) => p.asking)).toEqual(["tracerfy"]);
    // Not running: nothing to narrate, and a locked cell stays locked.
    await t.mutation(internal.outreach.noteProgress, { contactId: oak.id, field: "email", asking: "hunter", tries: [] });
    expect((await read()).find((r) => r.id === oak.id)!.enrichment.email).toEqual({ status: "locked" });
    expect(await progress()).toHaveLength(1);
    // The answer landing takes the narration away.
    await t.mutation(internal.outreach.recordEnrichment, { contactId: oak.id, field: "phone", source: "batchdata", tries });
    expect(await progress()).toEqual([]);

    // Signals: the first import is not news; one seen days later, within the week, is.
    const parcelOf = async (id: string) => await t.run(async (ctx) => (await ctx.db.get(id as Id<"outreachContacts">))!.property.parcelId);
    const parcelId = await parcelOf(oak.id);
    const day = 24 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      const base = { county: "Midland", parcelId, address: "12 MIDKIFF RD", detail: "High weeds" };
      await ctx.db.insert("signals", { ...base, kind: "code_violation", date: "2026-08-01", sourceId: "code:1", importedAt: new Date(Date.now() - 6 * day).toISOString() });
      await ctx.db.insert("signals", { ...base, kind: "stalled_permit", date: "2026-10-30", sourceId: "permit:2", importedAt: new Date(Date.now() - 2 * day).toISOString() });
    });
    // Kept on the owner: none yet (they came in after it was added), until its home's records are synced.
    expect((await read()).find((r) => r.id === oak.id)!.signals).toEqual([]);
    await t.run(async (ctx) => syncContactSignals(ctx, [parcelId]));
    const signals = (await read()).find((r) => r.id === oak.id)!.signals;
    expect(signals.find((x) => x.kind === "code_violation")!.fresh).toBeUndefined();
    expect(signals.find((x) => x.kind === "stalled_permit")!.fresh).toBe(true);
    // An owner saved before records were kept on owners is looked up until the backfill gives it them.
    await t.run(async (ctx) => ctx.db.patch(oak.id as Id<"outreachContacts">, { signals: undefined }));
    expect((await read()).find((r) => r.id === oak.id)!.signals.map((x) => x.kind).sort()).toEqual(["code_violation", "stalled_permit"]);
    expect(await t.mutation(internal.outreach.backfillContactSignals, {})).toMatchObject({ done: true });
    expect((await t.run(async (ctx) => ctx.db.get(oak.id as Id<"outreachContacts">)))!.signals!.map((x) => x.kind).sort()).toEqual(["code_violation", "stalled_permit"]);
    // A record coming in through the sync reaches the owner by itself.
    await t.mutation(internal.signals.upsert, { rows: [{ kind: "demolition", detail: "Demolition order", date: "2026-11-02", sourceId: "demo:9", address: "12 MIDKIFF RD" }] });
    const after = (await t.run(async (ctx) => ctx.db.get(oak.id as Id<"outreachContacts">)))!.signals!;
    expect(after.map((x) => x.kind)).toContain("demolition");
  });

  test("the watchdog fails a lookup that never wrote back, free and with Retry; a newer request on the field is left to its own", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const oak = (await read()).rows.find((r) => r.name === "Oak Plaza LLC")!;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["person", "phone"] });
    const running = (await read()).rows.find((r) => r.id === oak.id)!;
    expect(running.enrichment).toMatchObject({ person: { status: "running" }, phone: { status: "running" } });
    const at = running.enrichment.phone.at!;
    // Another request's watchdog: not these cells.
    expect(await t.mutation(internal.outreach.giveUp, { contactId: oak.id, fields: ["person", "phone"], at: "2026-01-01T00:00:00.000Z" })).toEqual({ failed: 0 });
    // The lookup never wrote back: ten minutes on, both cells are failed, nothing charged, and the phone can be asked for again.
    await t.mutation(internal.outreach.noteProgress, { contactId: oak.id, field: "phone", asking: "batchdata", tries: [] });
    expect(await t.mutation(internal.outreach.giveUp, { contactId: oak.id, fields: ["person", "phone"], at })).toEqual({ failed: 2 });
    // Its narration goes with it.
    expect(await co.as.query(api.outreach.progress, { organizationId: org })).toEqual([]);
    const gaveUp = (await read()).rows.find((r) => r.id === oak.id)!;
    expect(gaveUp.enrichment.phone).toMatchObject({ status: "failed", error: GIVE_UP_ERROR });
    expect(gaveUp.enrichment.person).toMatchObject({ status: "failed", error: GIVE_UP_ERROR });
    expect(GIVE_UP_ERROR).toBe("Took longer than 10 minutes and was stopped.");
    expect((await read()).balanceCents).toBe(500);
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["phone"] })).resolves.toMatchObject({ queued: 1, costCents: 200 });
    // The lookup runs and writes its answer (no keys: a failed cell that says so); the watchdog then finds nothing left to fail.
    for (const k of ["BATCHDATA_API_KEY", "TRACERFY_API_KEY", "ENFORMION_AP_NAME"]) vi.stubEnv(k, "");
    const again = (await read()).rows.find((r) => r.id === oak.id)!.enrichment.phone.at!;
    await t.finishAllScheduledFunctions(() => {});
    expect((await read()).rows.find((r) => r.id === oak.id)!.enrichment.phone).toMatchObject({ status: "failed", error: expect.stringContaining("BATCHDATA_API_KEY") });
    expect(await t.mutation(internal.outreach.giveUp, { contactId: oak.id, fields: ["phone"], at: again })).toEqual({ failed: 0 });
  });

  test("listGaps counts what a list is still missing and why, and gives back counts only: no name, number or email", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const rows = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    expect(rows.length).toBeGreaterThan(1);
    const at = "2026-11-01T00:00:00.000Z";
    // One owner fully found; one with a person named but a phone lookup that errored.
    await t.run(async (ctx) => {
      await ctx.db.patch(rows[0].id, {
        person: { name: "Real Person", source: "tx-comptroller" },
        phones: [{ number: "4325550142", type: "mobile", source: "tracerfy" }],
        emails: [{ email: "real@example.com", source: "tracerfy" }],
        enrichment: {
          person: { status: "found", at, source: "tx-comptroller", tries: [{ source: "tx-comptroller", outcome: "hit" }] },
          phone: { status: "found", at, source: "tracerfy", tries: [{ source: "tracerfy", outcome: "hit" }] },
          email: { status: "found", at, source: "tracerfy" },
        },
      });
      await ctx.db.patch(rows[1].id, {
        person: { name: "Other Person", source: "tx-comptroller", address: "1 Main St" },
        enrichment: {
          person: { status: "found", at, source: "tx-comptroller", tries: [{ source: "tx-comptroller", outcome: "hit" }] },
          phone: { status: "failed", at, error: "tracerfy: out of credits", tries: [{ source: "tracerfy", outcome: "error", note: "HTTP 503 at 4325550199" }] },
          email: { status: "none", at },
        },
      });
    });
    expect(await t.query(internal.outreach.listGaps, { title: "nothing called this" })).toMatchObject({ error: "No list starts with that" });
    const got = await t.query(internal.outreach.listGaps, { title: "real estate investors" });
    if ("error" in got) throw new Error(got.error);
    expect(got.list).toContain(`${rows.length} owners`);
    expect(got.reach).toContain("1 x person / phone / email");
    expect(got.reach).toContain("1 x person / no phone / no email");
    expect(got.phone.status).toMatchObject({ found: 1, failed: 1 });
    expect([...got.phone.tries].sort()).toEqual(["1 x tracerfy: error", "1 x tracerfy: hit"]);
    // A note's digits are blanked, so no number rides out in it.
    expect(got.phone.notes).toEqual(["1 x tracerfy: HTTP 503 at ##########"]);
    expect(got.phone.errors).toEqual(["1 x tracerfy: out of credits"]);
    expect(got.unreached).toMatchObject({ owners: rows.length - 1, withPersonNamed: 1, personHasOwnAddress: 1 });
    expect(got.connected).toHaveProperty("tracerfy");
    // A company nobody was named for, where a source errored, is counted apart from a true miss.
    expect(got.namelessAfterAnError).toEqual({ owners: 0, bySource: {} });
    await t.run(async (ctx) => ctx.db.patch(rows[1].id, { person: undefined, enrichment: { person: { status: "none", at, tries: [{ source: "tx-comptroller", outcome: "error", note: "Texas Comptroller: HTTP 503" }, { source: "opensosdata", outcome: "miss" }] }, phone: { status: "locked" }, email: { status: "locked" } } }));
    const after = await t.query(internal.outreach.listGaps, { title: "real estate investors" });
    if ("error" in after) throw new Error(after.error);
    expect(after.namelessAfterAnError).toEqual({ owners: 1, bySource: { "tx-comptroller": 1 } });
    expect(after.person.notes).toContain("1 x tx-comptroller: Texas Comptroller: HTTP 503");
    const out = JSON.stringify(got);
    for (const secret of ["Real Person", "Other Person", "4325550142", "real@example.com", rows[0].name]) expect(out).not.toContain(secret);
  });

  test("seedSampleList fills a list's first owners with a run's worth of sample results, skips real ones, charges nothing, and clears them all", async () => {
    // The mix, one owner at a time: found, found the hard way, found with a mismatch, a person but no phone, DNC only, found, not looked up, nothing, a litigator, failed.
    const s = (i: number) => sampleFor(i, { name: "Oak Plaza LLC", company: true, properties: 3 }, "2026-11-07T12:00:00.000Z");
    expect(s(0)).toMatchObject({ person: { name: "Mark Ellison", source: "tx-comptroller" }, cells: { phone: { status: "found", source: "batchdata", chargedCents: 200 }, research: { status: "found", chargedCents: 25 } } });
    expect(s(0).phones!.every((p) => isSampleNumber(p.number))).toBe(true);
    expect(s(0).emails![0].email).toBe("mark.ellison@example.com");
    expect(s(1).cells.phone).toMatchObject({ status: "found", source: "tracerfy" });
    expect(s(1).cells.email.status).toBe("none");
    expect(s(2).person!.confirmedBy).toEqual(["roll"]);
    expect(s(2).emails![0].nameMatch).toBe(false);
    expect(s(3).cells.phone.status).toBe("none");
    expect(s(4).phones!.every((p) => p.dnc)).toBe(true);
    expect(s(6).cells).toEqual({ person: { status: "locked" }, phone: { status: "locked" }, email: { status: "locked" }, research: { status: "locked" } });
    expect(s(7).person).toBeUndefined();
    expect(s(8).phones![0].litigator).toBe(true);
    expect(s(9).cells.phone).toMatchObject({ status: "failed", error: "batchdata: HTTP 503 Service Unavailable" });
    // A person owning in their own name has no person step.
    expect(sampleFor(0, { name: "Vance Robert & Linda", company: false, properties: 1 }, "2026-11-07T12:00:00.000Z").cells.person).toEqual({ status: "locked" });

    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const read = async () => (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    // An owner with a real result is left as it is.
    const park = (await read()).find((r) => r.name === "Park Holdings LP")!;
    await t.run(async (ctx) => ctx.db.patch(park.id, { person: { name: "Real Person", source: "tx-comptroller" }, enrichment: { person: { status: "found", at: "2026-11-01T00:00:00.000Z", source: "tx-comptroller" }, phone: { status: "locked" }, email: { status: "locked" }, research: { status: "locked" } } }));
    expect(await t.mutation(internal.outreach.seedSampleList, { email: "nobody@roof.example" })).toEqual({ done: false, reason: "no user" });
    // No list named so: the newest list is filled, in its own order.
    expect(await t.mutation(internal.outreach.seedSampleList, { email: "owner@roof.example", count: 5 })).toEqual({ done: true, organization: expect.any(String), list: "Real estate investors, Midland", filled: 2, shared: 0 });
    const rows = await read();
    const nuka = rows.find((r) => r.name === "Nuka Hiva LLC")!;
    expect(nuka).toMatchObject({ person: { name: "Mark Ellison" }, note: "Sample data to show the layout, not a real lookup.", enrichment: { phone: { status: "found", chargedCents: 200 } } });
    expect(nuka.phones.length).toBe(2);
    expect(rows.find((r) => r.name === "Oak Plaza LLC")!.enrichment.phone).toMatchObject({ status: "found", source: "tracerfy" });
    expect(rows.find((r) => r.name === "Park Holdings LP")!.person).toEqual({ name: "Real Person", source: "tx-comptroller" });
    // Nothing charged: the balance is as it was.
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).balanceCents).toBe(500);
    // Cleared: every sample owner back to locked with no note; the real one untouched.
    expect(await t.mutation(internal.outreach.seedSampleList, { email: "owner@roof.example", clear: true })).toEqual({ done: true, cleared: 2, organization: expect.any(String) });
    const after = await read();
    for (const name of ["Nuka Hiva LLC", "Oak Plaza LLC"]) {
      const r = after.find((x) => x.name === name)!;
      expect(r).toMatchObject({ phones: [], emails: [], enrichment: { phone: { status: "locked" }, person: { status: "locked" } } });
      expect(r.person).toBeUndefined();
      expect(r.note).toBeUndefined();
    }
    expect(after.find((r) => r.name === "Park Holdings LP")!.person).toEqual({ name: "Real Person", source: "tx-comptroller" });
  });

  test("a sample owner's rerun walks every source in order, narrates, and lands sample results free; a real owner still uses real sources", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("SAMPLE_STEP_MS", "0");
    for (const k of ["TX_COMPTROLLER_API_KEY", "COBALT_API_KEY", "BATCHDATA_API_KEY", "TRACERFY_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY"]) vi.stubEnv(k, "");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    await t.mutation(internal.outreach.seedSampleList, { email: "owner@roof.example", count: 1 });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const sample = (await read()).rows.find((r) => r.note?.startsWith("Sample"))!;
    const real = (await read()).rows.find((r) => !r.note && r.company)!;
    // Clear the sample's cells, as if never looked up, and run it again.
    await t.run(async (ctx) => ctx.db.patch(sample.id, { enrichment: { phone: { status: "locked" }, email: { status: "locked" }, person: { status: "locked" }, research: { status: "locked" } }, person: undefined, phones: undefined, emails: undefined }));
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [sample.id, real.id] });
    await t.finishAllScheduledFunctions(() => {});
    const after = await read();
    const rerun = after.rows.find((r) => r.id === sample.id)!;
    // The whole chain, by name, in the real order.
    expect(rerun.enrichment.person.tries!.map((x) => x.source)).toEqual(["roll", "permits", "tx-comptroller", "cobalt"]);
    expect(rerun.enrichment.phone.tries!.map((x) => x.source).slice(0, 4)).toEqual(["permits", "batchdata", "tracerfy", "enformion"]);
    expect(rerun.enrichment.person.status).toMatch(/found|none/);
    if (rerun.enrichment.phone.status === "found") {
      expect(rerun.phones.every((p) => isSampleNumber(p.number))).toBe(true);
      expect(rerun.enrichment.phone.chargedCents).toBe(0);
      expect(rerun.enrichment.phone.tries!.map((x) => x.source)).toContain("tracerfy-dnc");
    }
    // The real owner, with no keys, says so; nothing was charged for either.
    expect(after.rows.find((r) => r.id === real.id)!.enrichment.phone).toMatchObject({ status: "failed", error: expect.stringContaining("BATCHDATA_API_KEY") });
    expect(after.balanceCents).toBe(500);
    // The sample run leaves no mark on the sources' scorecard.
    expect((await t.run(async (ctx) => ctx.db.query("dataSourceStats").collect())).filter((x) => x.hits > 0)).toEqual([]);
  });

  test("with no phone source connected, a real owner's lookup walks the simulated chain: marked simulated, never charged, off the scorecard, cleared with the samples", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("SAMPLE_STEP_MS", "0");
    vi.stubEnv("OUTREACH_SIMULATE", "");
    for (const k of ["TX_COMPTROLLER_API_KEY", "COBALT_API_KEY", "BATCHDATA_API_KEY", "TRACERFY_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY"]) vi.stubEnv(k, "");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const real = (await read()).rows.find((r) => r.company)!;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [real.id], fields: ["person", "phone", "email", "research"] });
    await t.finishAllScheduledFunctions(() => {});
    const after = await read();
    const row = after.rows.find((r) => r.id === real.id)!;
    // The person behind the company is looked up for real, from the free sources: with no Comptroller key, our own
    // records alone, and nobody is made up. Every source still gets its turn in the real order.
    expect(row.enrichment.person.tries!.map((x) => x.source)).toEqual(["roll", "permits", "tx-comptroller", "opensosdata", "cobalt"]);
    expect(row.enrichment.person.tries!.find((x) => x.source === "tx-comptroller")).toMatchObject({ outcome: "skipped", note: "Not connected" });
    expect(row.enrichment.person.simulated).toBeUndefined();
    expect(row.enrichment.person.status).toBe("none");
    expect(row.person).toBeUndefined();
    // The phones, email and research are the simulated chain's.
    expect(row.enrichment.phone.tries!.map((x) => x.source).slice(0, 4)).toEqual(["permits", "batchdata", "tracerfy", "enformion"]);
    for (const f of ["phone", "email", "research"] as const) {
      expect(row.enrichment[f]!.status).not.toBe("failed");
      expect(row.enrichment[f]!.simulated).toBe(true);
    }
    expect(row.phones.every((p) => isSampleNumber(p.number))).toBe(true);
    // Free, and the sources' scorecard is left alone.
    expect(after.balanceCents).toBe(500);
    expect((await t.run(async (ctx) => ctx.db.query("dataSourceStats").collect())).filter((x) => x.hits > 0)).toEqual([]);
    // Sent to Leads, the made-up phone, email and decision maker stay behind, and the lead says so.
    const leadId = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: real.id });
    const lead = (await t.run(async (ctx) => ctx.db.get(leadId)))!;
    expect(lead).toMatchObject({ name: real.name, company: real.name });
    expect(lead.phone).toBeUndefined();
    expect(lead.email).toBeUndefined();
    expect(lead.notes).toContain(SAMPLE_LEFT_OUT);
    await t.run(async (ctx) => ctx.db.delete(leadId));
    // The sample clear-out takes simulated results too.
    expect(await t.mutation(internal.outreach.seedSampleList, { email: "owner@roof.example", clear: true })).toMatchObject({ done: true, cleared: 1 });
    // What was made up goes; the real "nobody found" for the person stays.
    const clearedCells = (await read()).rows.find((r) => r.id === real.id)!.enrichment;
    expect(clearedCells).toMatchObject({ phone: { status: "locked" }, email: { status: "locked" }, person: { status: "none" }, research: { status: "locked" } });
  });

  test("practice mode finds the real person behind a company from the free sources; only the phones and email are simulated, around that person", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("SAMPLE_STEP_MS", "0");
    vi.stubEnv("OUTREACH_SIMULATE", "");
    for (const k of ["BATCHDATA_API_KEY", "TRACERFY_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY"]) vi.stubEnv(k, "");
    // The Comptroller is free; Cobalt is paid, so practice mode passes it over even with its key.
    vi.stubEnv("TX_COMPTROLLER_API_KEY", "cpa-key");
    vi.stubEnv("COBALT_API_KEY", "cobalt-key");
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
        asked.push(new URL(url).hostname);
        if (url.includes("franchise-tax-list")) {
          const name = decodeURIComponent(url.split("name=")[1]);
          return json({ success: true, data: name === "OAK PLAZA LLC" ? [{ name: "OAK PLAZA LLC", taxpayerId: "32011111111", mailingAddressZip: "75201" }] : [] });
        }
        if (url.includes("franchise-tax/32011111111")) {
          return json({ success: true, data: { name: "OAK PLAZA LLC", officerInfo: [{ AGNT_NM: "DANA REYES", AGNT_TITL_TX: "MANAGER", AD_STR_POB_TX: "1 MAIN ST STE 400", CITY_NM: "DALLAS", ST_CD: "TX", AD_ZP: "752011234" }] } });
        }
        throw new Error(`unexpected call: ${url}`);
      }),
    );
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const oak = (await read()).rows.find((r) => r.name === "Oak Plaza LLC")!;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["person", "phone", "email"] });
    await t.finishAllScheduledFunctions(() => {});
    const row = (await read()).rows.find((r) => r.id === oak.id)!;
    // The real manager, from the Comptroller's filing: not simulated, not charged.
    expect(row.person).toMatchObject({ name: "Dana Reyes", title: "Manager", source: "tx-comptroller" });
    expect(row.enrichment.person).toMatchObject({ status: "found", source: "tx-comptroller" });
    expect(row.enrichment.person.simulated).toBeUndefined();
    expect(row.enrichment.person.tries!.find((x) => x.source === "cobalt")).toMatchObject({ outcome: "skipped", note: "Not needed, already found" });
    // Only the Comptroller was called: nothing paid.
    expect(new Set(asked)).toEqual(new Set(["data.texas.gov", "api.comptroller.texas.gov"]));
    // The phones and email are the simulated chain's, made around her.
    expect(row.enrichment.phone.simulated).toBe(true);
    expect(row.enrichment.email.simulated).toBe(true);
    expect(row.phones.every((p) => isSampleNumber(p.number))).toBe(true);
    expect(row.phones.filter((p) => p.name).every((p) => p.name === "DANA REYES")).toBe(true);
    expect(row.emails.every((e) => e.email.endsWith("example.com"))).toBe(true);
    expect((await read()).balanceCents).toBe(500);

    // A company the Comptroller doesn't list: the paid Secretary of State search isn't asked, and nobody is made up.
    const other = (await read()).rows.find((r) => r.company && r.id !== oak.id)!;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [other.id], fields: ["person", "phone"] });
    await t.finishAllScheduledFunctions(() => {});
    const none = (await read()).rows.find((r) => r.id === other.id)!;
    expect(none.enrichment.person).toMatchObject({ status: "none" });
    expect(none.enrichment.person.tries!.find((x) => x.source === "cobalt")).toMatchObject({ outcome: "skipped", note: PRACTICE_SKIP });
    expect(none.person).toBeUndefined();
    expect(none.enrichment.phone.simulated).toBe(true);
    // Its sample numbers are the company's own, never a made-up person's.
    expect(none.phones.filter((p) => p.name).every((p) => p.name === other.name.toUpperCase())).toBe(true);
    expect(new Set(asked)).toEqual(new Set(["data.texas.gov", "api.comptroller.texas.gov"]));
  });

  test("the Comptroller's searches wait their turn in one line; other sources go straight through", async () => {
    const reserved: Array<[string, number]> = [];
    const waited: number[] = [];
    let next = 0;
    const reserve = async (source: string, gap: number) => {
      reserved.push([source, gap]);
      const wait = next;
      next += gap;
      return wait;
    };
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    const fetchFn = paced(inner as unknown as typeof fetch, reserve, { TX_COMPTROLLER_GAP_MS: "1000" }, async (ms) => {
      waited.push(ms);
    });
    await fetchFn("https://api.comptroller.texas.gov/public-data/v1/public/franchise-tax-list?name=A");
    await fetchFn("https://api.comptroller.texas.gov/public-data/v1/public/franchise-tax-list?name=B");
    await fetchFn("https://api.cobaltintelligence.com/v1/search");
    expect(reserved).toEqual([
      ["tx-comptroller", 1000],
      ["tx-comptroller", 1000],
    ]);
    // The first goes now, the second a second later; the other source never waits.
    expect(waited).toEqual([1000]);
    expect(inner).toHaveBeenCalledTimes(3);
    // Left unset, one every second and a half.
    const gaps: number[] = [];
    await paced(inner as unknown as typeof fetch, async (_s, gap) => (gaps.push(gap), 0))("https://api.comptroller.texas.gov/x");
    expect(gaps).toEqual([1500]);
  });

  test("EnformionGO searches wait their turn in one line: one a second", async () => {
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    const reserved: Array<[string, number]> = [];
    await paced(inner as unknown as typeof fetch, async (s, gap) => (reserved.push([s, gap]), 0))("https://devapi.enformion.com/Contact/Enrich");
    expect(reserved).toEqual([["enformion", 1000]]);
  });

  test("the wait in line doesn't count against a call's time limit: a search far back in the line still goes out", async () => {
    const inner = vi.fn(async () => new Response("{}", { status: 200 }));
    // In line for 80ms, with 30ms allowed for the call itself.
    const fetchFn = sourceFetch(async () => 80, {}, inner as unknown as typeof fetch, { timeoutMs: 30, wait: (ms) => new Promise((r) => setTimeout(r, ms)) });
    const res = await fetchFn("https://api.comptroller.texas.gov/public-data/v1/public/franchise-tax-list?name=A");
    expect(res.status).toBe(200);
    expect(inner).toHaveBeenCalledTimes(1);
  });

  test("the next free moment is shared by every lookup: each call takes the one after the last", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const a = await t.mutation(internal.outreach.paceSlot, { source: "tx-comptroller", gapMs: 1000 });
    const b = await t.mutation(internal.outreach.paceSlot, { source: "tx-comptroller", gapMs: 1000 });
    const c = await t.mutation(internal.outreach.paceSlot, { source: "tx-comptroller", gapMs: 1000 });
    const other = await t.mutation(internal.outreach.paceSlot, { source: "elsewhere", gapMs: 1000 });
    expect([a, b, c, other]).toEqual([0, 1000, 2000, 0]);
    // Once the line has passed, the next goes at once.
    vi.setSystemTime(NOW + 10_000);
    expect(await t.mutation(internal.outreach.paceSlot, { source: "tx-comptroller", gapMs: 1000 })).toBe(0);
  });

  test("companies whose decision maker came up empty earlier, or came back as a company's name, are asked again once, free", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const companies = (await read()).rows.filter((r) => r.company);
    const [empty, asCompany] = companies;
    const earlier = new Date(NOW - 3600_000).toISOString();
    await t.run(async (ctx) => {
      const set = async (id: string, person: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
        const c = (await ctx.db.get(id as Id<"outreachContacts">))!;
        await ctx.db.patch(c._id, { enrichment: { phone: { status: "locked" }, email: { status: "locked" }, research: { status: "locked" }, ...c.enrichment, person }, ...extra } as never);
      };
      await set(empty.id, { status: "none", at: earlier });
      await set(asCompany.id, { status: "found", at: earlier, source: "tx-comptroller" }, { person: { name: "Ocb Properties Management, LLC", source: "tx-comptroller" } });
    });
    // Looked up after the cutoff: left alone.
    expect((await t.mutation(internal.outreach.retryNobody, { before: new Date(NOW - 7200_000).toISOString() })).asked).toBe(1);
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
      const c = (await ctx.db.get(asCompany.id as Id<"outreachContacts">))!;
      await ctx.db.patch(c._id, { enrichment: { ...c.enrichment, person: { status: "found", at: earlier, source: "tx-comptroller" } }, person: { name: "Ocb Properties Management, LLC", source: "tx-comptroller" } } as never);
    });
    const out = await t.mutation(internal.outreach.retryNobody, { before: new Date(NOW - 60_000).toISOString() });
    expect(out.asked).toBe(2);
    // A lookup that failed earlier (the state turned it away) is asked again the same way.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
      const c = (await ctx.db.get(empty.id as Id<"outreachContacts">))!;
      await ctx.db.patch(c._id, { enrichment: { ...c.enrichment, person: { status: "failed", at: earlier, error: "tx-comptroller: Texas Comptroller: HTTP 429" } } } as never);
    });
    expect((await t.mutation(internal.outreach.retryNobody, { before: new Date(NOW - 60_000).toISOString() })).asked).toBe(1);
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
      const c = (await ctx.db.get(empty.id as Id<"outreachContacts">))!;
      await ctx.db.patch(c._id, { enrichment: { ...c.enrichment, person: { status: "none", at: earlier } } } as never);
      const d = (await ctx.db.get(asCompany.id as Id<"outreachContacts">))!;
      await ctx.db.patch(d._id, { enrichment: { ...d.enrichment, person: { status: "found", at: earlier, source: "tx-comptroller" } }, person: { name: "Ocb Properties Management, LLC", source: "tx-comptroller" } } as never);
    });
    expect((await t.mutation(internal.outreach.retryNobody, { before: new Date(NOW - 60_000).toISOString() })).asked).toBe(2);
    const rows = (await read()).rows;
    expect(rows.find((r) => r.id === empty.id)!.enrichment.person.status).toBe("running");
    const company = rows.find((r) => r.id === asCompany.id)!;
    expect(company.enrichment.person.status).toBe("running");
    expect(company.person).toBeUndefined();
    // Queued as free lookups of the person alone; asking twice doesn't queue twice.
    const queued = await t.run(async (ctx) => ctx.db.query("outreachQueue").collect());
    expect(queued.map((q) => [q.fields, q.free])).toEqual([[["person"], true], [["person"], true]]);
    expect((await t.mutation(internal.outreach.retryNobody, { before: new Date(NOW - 60_000).toISOString() })).asked).toBe(0);
  });

  test("once a phone source is in, the decision makers found for real get their phone looked up: made-up phones go, real ones stay", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const [real, madeUp] = (await read()).rows.filter((r) => r.company);
    const earlier = new Date(NOW - 3600_000).toISOString();
    const fakePhone = { number: "4325550142", type: "mobile", source: "tracerfy" };
    const set = async (id: string, patch: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      await t.run(async (ctx) => {
        const c = (await ctx.db.get(id as Id<"outreachContacts">))!;
        await ctx.db.patch(c._id, { enrichment: { phone: { status: "locked" }, email: { status: "locked" }, research: { status: "locked" }, person: { status: "locked" }, ...c.enrichment, ...patch }, ...extra } as never);
      });
    await set(
      real.id,
      { person: { status: "found", at: earlier, source: "tx-comptroller" }, phone: { status: "found", at: earlier, source: "tracerfy", simulated: true }, email: { status: "found", at: earlier, source: "tracerfy", simulated: true } },
      { person: { name: "Bailey L Haller", title: "Member", source: "tx-comptroller" }, phones: [fakePhone], emails: [{ email: "made@up.example", source: "tracerfy" }] },
    );
    // A person practice mode made up is nobody to look for.
    await set(madeUp.id, { person: { status: "found", at: earlier, source: "tx-comptroller", simulated: true } }, { person: { name: "Mark Ellison", source: "tx-comptroller" } });
    // Counting changes nothing.
    expect(await t.mutation(internal.outreach.lookUpPhones, { dryRun: true })).toMatchObject({ asked: 1, dryRun: true });
    expect(await t.run(async (ctx) => ctx.db.query("outreachQueue").collect())).toEqual([]);
    expect((await t.mutation(internal.outreach.lookUpPhones, {})).asked).toBe(1);
    const row = (await read()).rows.find((r) => r.id === real.id)!;
    expect(row.enrichment.phone.status).toBe("running");
    expect(row.enrichment.email.status).toBe("running");
    expect(row.phones ?? []).toEqual([]);
    // Free, and asked for by nobody, so nothing is charged to the company's balance when it lands.
    const queued = await t.run(async (ctx) => ctx.db.query("outreachQueue").collect());
    expect(queued.map((q) => [q.fields, q.free])).toEqual([[["phone", "email"], true]]);
    expect((row.enrichment.phone as { requestedBy?: string }).requestedBy).toBeUndefined();
    // Already on its way: not asked twice.
    expect((await t.mutation(internal.outreach.lookUpPhones, {})).asked).toBe(0);
    // A real phone already found is left alone; a limit is kept.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    // A sister's practice numbers once copied as found (555-01xx): made up all the same, asked again.
    await set(real.id, { phone: { status: "found", at: earlier, source: "shared" }, email: { status: "found", at: earlier, source: "shared" } }, { phones: [fakePhone], emails: [{ email: "office.crimson@example.com", source: "batchdata" }] });
    expect((await t.mutation(internal.outreach.lookUpPhones, { dryRun: true })).names).toEqual([real.name]);
    await t.mutation(internal.outreach.lookUpPhones, {});
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).map((q) => q.fields))).toEqual([["phone", "email"]]);
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    const realPhone = { number: "4326827788", type: "mobile", source: "tracerfy" };
    await set(real.id, { phone: { status: "found", at: earlier, source: "tracerfy" } }, { phones: [realPhone] });
    await set(madeUp.id, { person: { status: "found", at: earlier, source: "tx-comptroller" }, phone: { status: "none", at: earlier } });
    // Only the failed ones, after the credit ran out: a miss already answered isn't paid for twice.
    expect((await t.mutation(internal.outreach.lookUpPhones, { onlyFailed: true, dryRun: true })).asked).toBe(0);
    await set(madeUp.id, { phone: { status: "failed", at: earlier, error: "tracerfy: Tracerfy: HTTP 402 (Insufficient credits.)" } });
    expect((await t.mutation(internal.outreach.lookUpPhones, { onlyFailed: true, dryRun: true })).names).toEqual([madeUp.name]);
    expect((await t.mutation(internal.outreach.lookUpPhones, { limit: 1 })).names).toEqual([madeUp.name]);
    expect((await read()).rows.find((r) => r.id === real.id)!.phones).toEqual([realPhone]);
    // Aimed at one owner by name, to try a source on them: nobody else is asked.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    await set(madeUp.id, { person: { status: "found", at: earlier, source: "tx-comptroller", tries: [{ source: "tx-comptroller", outcome: "hit", note: "Mark Ellison, President" }] }, phone: { status: "none", at: earlier, tries: [{ source: "tracerfy", outcome: "miss", note: "No match" }] } });
    expect((await t.mutation(internal.outreach.lookUpPhones, { names: ["Nobody Here LLC"], dryRun: true })).asked).toBe(0);
    expect((await t.mutation(internal.outreach.lookUpPhones, { names: [madeUp.name], dryRun: true })).names).toEqual([madeUp.name]);
    // The report for a public log: what each source said and how many were found, never the people, numbers or emails.
    const report = await t.query(internal.outreach.recentLookups, { private: true });
    expect(report.map((r) => r.name).sort()).toEqual([real.name, madeUp.name].sort());
    const text = JSON.stringify(report);
    for (const hidden of ["4326827788", "Bailey", "Mark Ellison", "Haller"]) expect(text).not.toContain(hidden);
    // Nor whose list it is.
    for (const r of report) expect(Object.keys(r).sort()).toEqual(["cells", "decisionMaker", "emailsFound", "mailingState", "name", "phonesFound", "updatedAt"]);
    expect(report.every((r) => typeof r.mailingState === "string" && r.mailingState.length === 2)).toBe(true);
    expect(await t.query(internal.outreach.recentLookups, { private: true, personStatus: "none" })).toEqual([]);
    expect((await t.query(internal.outreach.recentLookups, { private: true, personStatus: "found" })).length).toBe(2);
    expect(report.find((r) => r.name === real.name)).toMatchObject({ phonesFound: 1, decisionMaker: true });
    const missed = await t.query(internal.outreach.recentLookups, { private: true, phoneStatus: "none" });
    expect(missed.map((r) => [r.name, (r.cells as Record<string, { tries: string[] }>).phone.tries])).toEqual([[madeUp.name, ["tracerfy:miss (No match)"]]]);

    // Staff's "Retry failed lookups" button: every owner whose phone lookup failed, company or person, with or without
    // a decision maker. Counting first changes nothing; the company itself can't press it.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    const failed = { status: "failed", at: earlier, error: "tracerfy: Tracerfy: HTTP 402 (Insufficient credits.)" };
    await set(madeUp.id, { phone: failed, email: failed, person: { status: "none", at: earlier } });
    await expect(co.as.mutation(api.outreach.retryFailed, { organizationId: org, dryRun: true })).rejects.toThrow();
    const ops = await signUp(t, "ops-retry@webb.example", { role: "staff" });
    expect(await ops.as.mutation(api.outreach.retryFailed, { organizationId: org, dryRun: true })).toEqual({ asked: 1, dryRun: true, more: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).length)).toBe(0);
    expect(await ops.as.mutation(api.outreach.retryFailed, { organizationId: org })).toMatchObject({ asked: 1, dryRun: false });
    // The phone and the failed email are both asked for again, free to the company's balance; a real number is left alone.
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).map((q) => [q.fields, q.free]))).toEqual([[["phone", "email"], true]]);
    expect((await read()).rows.find((r) => r.id === real.id)!.phones).toEqual([realPhone]);
    // Pressed again while those are on their way: nothing more to ask.
    expect((await ops.as.mutation(api.outreach.retryFailed, { organizationId: org, dryRun: true })).asked).toBe(0);

    // "Try new sources": an owner who came back empty while EnformionGO wasn't connected is asked again once it is, by
    // EnformionGO alone; Tracerfy, which missed them, isn't asked or paid again.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    const before = [
      { source: "tracerfy", outcome: "miss", note: "No match" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
    ];
    await set(madeUp.id, { person: { status: "found", at: earlier, source: "tx-comptroller" }, phone: { status: "none", at: earlier, tries: before }, email: { status: "none", at: earlier, tries: before } });
    vi.stubEnv("ENFORMION_AP_NAME", "");
    expect((await ops.as.mutation(api.outreach.retryNewSources, { organizationId: org, dryRun: true })).asked).toBe(0);
    vi.stubEnv("ENFORMION_AP_NAME", "ap-name");
    vi.stubEnv("ENFORMION_AP_PASSWORD", "ap-pass");
    await expect(co.as.mutation(api.outreach.retryNewSources, { organizationId: org, dryRun: true })).rejects.toThrow();
    expect(await ops.as.mutation(api.outreach.retryNewSources, { organizationId: org, dryRun: true })).toEqual({ asked: 1, dryRun: true, more: false, sources: ["enformion"] });
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).length)).toBe(0);
    expect(await ops.as.mutation(api.outreach.retryNewSources, { organizationId: org })).toMatchObject({ asked: 1, dryRun: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).map((q) => [q.fields, q.free, q.retrySources]))).toEqual([[["phone", "email"], true, { phone: ["enformion"], email: ["enformion"] }]]);
    const asked = (await read()).rows.find((r) => r.id === madeUp.id)!;
    expect([asked.enrichment.phone.status, asked.enrichment.email.status]).toEqual(["running", "running"]);
    // Once asked, not counted again; an owner already asked by EnformionGO was never counted.
    expect((await ops.as.mutation(api.outreach.retryNewSources, { organizationId: org, dryRun: true })).asked).toBe(0);
    // The same across every company, run by hand: nothing left to ask.
    expect(await t.mutation(internal.outreach.tryNewSources, { dryRun: true })).toEqual({ asked: 0, dryRun: true, more: false, sources: [] });

    // Asking EnformionGO again about the owners it missed (after it learned to look at the decision maker's own address):
    // only EnformionGO; Tracerfy, which missed them too, isn't asked or paid again.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    const bothMissed = [
      { source: "tracerfy", outcome: "miss", note: "No match" },
      { source: "enformion", outcome: "miss", note: "No match" },
    ];
    await set(madeUp.id, { phone: { status: "none", at: earlier, tries: bothMissed }, email: { status: "none", at: earlier, tries: bothMissed } });
    expect(await t.mutation(internal.outreach.askSourceAgain, { source: "enformion", dryRun: true })).toEqual({ asked: 1, dryRun: true, more: false });
    expect(await t.mutation(internal.outreach.askSourceAgain, { source: "hunter", dryRun: true })).toMatchObject({ asked: 0 });
    expect(await t.mutation(internal.outreach.askSourceAgain, { source: "enformion" })).toMatchObject({ asked: 1, dryRun: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).map((q) => [q.fields, q.free, q.skip]))).toEqual([[["phone", "email"], true, ["tracerfy"]]]);
    expect(await t.mutation(internal.outreach.askSourceAgain, { source: "enformion", dryRun: true })).toMatchObject({ asked: 0 });

    // An owner EnformionGO turned away ("HTTP 429") on that run is asked again with busy; the sources left out because
    // they had missed before stay left out. An owner it merely missed isn't.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    const turnedAway = [
      { source: "tracerfy", outcome: "skipped", note: MISSED_BEFORE },
      { source: "enformion", outcome: "error", note: "EnformionGO: HTTP 429" },
    ];
    await set(madeUp.id, { phone: { status: "failed", at: earlier, tries: turnedAway, error: "enformion: EnformionGO: HTTP 429" }, email: { status: "none", at: earlier, tries: [bothMissed[0]] } });
    expect(await t.mutation(internal.outreach.askSourceAgain, { source: "enformion", dryRun: true })).toMatchObject({ asked: 0 });
    expect(await t.mutation(internal.outreach.askSourceAgain, { source: "enformion", busy: true })).toMatchObject({ asked: 1, dryRun: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).map((q) => [q.fields, q.free, q.skip]))).toEqual([[["phone"], true, ["tracerfy"]]]);

    // A company the state records named no one for: Claude is asked who runs it (the Research column), free. A company
    // with its decision maker isn't, nor one already in line.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    await set(madeUp.id, { person: { status: "none", at: earlier }, phone: { status: "none", at: earlier }, research: { status: "locked" } }, { person: undefined });
    const title = await t.run(async (ctx) => (await ctx.db.query("outreachLists").first())!.title);
    expect(await t.mutation(internal.outreach.researchMissingPeople, { title: "No such list" })).toMatchObject({ asked: 0, error: "No list starts with that" });
    const toAsk = (await t.mutation(internal.outreach.researchMissingPeople, { title, dryRun: true })).asked;
    expect(toAsk).toBeGreaterThan(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).length)).toBe(0);
    expect(await t.mutation(internal.outreach.researchMissingPeople, { title })).toEqual({ asked: toAsk, dryRun: false });
    const inLine = await t.run(async (ctx) => await ctx.db.query("outreachQueue").collect());
    const ids = inLine.map((q) => q.contactId as string);
    expect(ids).toContain(madeUp.id);
    expect(ids).not.toContain(real.id);
    expect(inLine.every((q) => q.free === true && q.fields.length === 1 && q.fields[0] === "research")).toBe(true);
    const research = await t.run(async (ctx) => (await ctx.db.get(madeUp.id as Id<"outreachContacts">))!);
    expect(research.researchQuestion).toBe(WHO_RUNS_IT);
    expect(research.enrichment?.research?.status).toBe("running");
    expect((await t.mutation(internal.outreach.researchMissingPeople, { title, dryRun: true })).asked).toBe(0);

    // The answer comes back naming who runs it, with its pages: Claude reads the person out of it, and they become the
    // decision maker ("the web"), free. Without ANTHROPIC_API_KEY nothing is read.
    await t.run(async (ctx) => {
      for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
    });
    const answer = "Texas SOS filings list Dana K. Reyes as managing member of the company.";
    await set(madeUp.id, { research: { status: "found", at: earlier, source: "claude" } }, { research: { question: WHO_RUNS_IT, answer, sources: [{ title: "SOS", url: "https://sos.example/filing" }], at: earlier } });
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(await t.action(internal.researchPeople.namePeopleFromResearch, { title })).toMatchObject({ error: "ANTHROPIC_API_KEY isn't set", named: 0 });
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    const asks: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        asks.push(JSON.parse(init!.body as string).messages[0].content);
        return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ found: true, name: "Dana K. Reyes", title: "Managing member" }) }], stop_reason: "end_turn" }), { status: 200 });
      }),
    );
    expect(await t.action(internal.researchPeople.namePeopleFromResearch, { title, dryRun: true })).toEqual({ checked: 1, named: 1, notNamed: 0, failed: 0, dryRun: true });
    expect((await t.run(async (ctx) => (await ctx.db.get(madeUp.id as Id<"outreachContacts">))!)).person).toBeUndefined();
    expect(await t.action(internal.researchPeople.namePeopleFromResearch, { title })).toEqual({ checked: 1, named: 1, notNamed: 0, failed: 0, dryRun: false });
    expect(asks[0]).toContain(answer);
    const named = await t.run(async (ctx) => (await ctx.db.get(madeUp.id as Id<"outreachContacts">))!);
    expect(named.person).toEqual({ name: "Dana K. Reyes", title: "Managing member", source: "claude" });
    expect(named.enrichment?.person).toMatchObject({ status: "found", source: "claude" });
    // Named once: not read again.
    expect(await t.action(internal.researchPeople.namePeopleFromResearch, { title })).toMatchObject({ checked: 0 });
  });

  test("a research answer becomes a decision maker only with its pages, a person (not a company) and no guessing", async () => {
    const reply = (out: unknown) => async () => ({ content: [{ type: "text", text: JSON.stringify(out) }], stop_reason: "end_turn" });
    const pages = [{ url: "https://sos.example/filing" }];
    expect(await personFromResearch("Oak Plaza LLC", "Filed by Dana Reyes, manager.", pages, reply({ found: true, name: "Dana Reyes", title: "Manager" }))).toEqual({ name: "Dana Reyes", title: "Manager" });
    // No page listed, but the answer names the record: Claude decides from the answer's own words.
    expect(await personFromResearch("Oak Plaza LLC", "The Texas SOS filing lists Dana Reyes as manager.", [], reply({ found: true, name: "Dana Reyes", title: "Manager" }))).toEqual({ name: "Dana Reyes", title: "Manager" });
    // No answer at all: Claude isn't asked.
    const ask = vi.fn(reply({ found: true, name: "Dana Reyes", title: "Manager" }));
    expect(await personFromResearch("Oak Plaza LLC", "  ", [], ask)).toBeUndefined();
    expect(ask).not.toHaveBeenCalled();
    // The research answer's own "Sources:" line becomes its pages, and leaves the answer text.
    const read1 = readResearch([{ type: "text", text: "The SOS filing names Dana Reyes as manager.\nSources: https://sos.example/f1 https://oak.example/about." }]);
    expect(read1).toEqual({ answer: "The SOS filing names Dana Reyes as manager.", sources: [{ title: "sos.example/f1", url: "https://sos.example/f1" }, { title: "oak.example/about", url: "https://oak.example/about" }], found: true });
    // No citations and no list: the pages its searches returned.
    const read2 = readResearch([
      { type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://sos.example/f2", title: "Filing" }] },
      { type: "text", text: "Dana Reyes is the manager per the state filing." },
    ]);
    expect(read2.sources).toEqual([{ title: "Filing", url: "https://sos.example/f2" }]);
    // A registered-agent firm, one word, nobody found, or a garbled reply: no decision maker.
    expect(await personFromResearch("Oak Plaza LLC", "Agent: CT Corporation System.", pages, reply({ found: true, name: "CT Corporation System", title: "Registered agent" }))).toBeUndefined();
    expect(await personFromResearch("Oak Plaza LLC", "Run by Dana.", pages, reply({ found: true, name: "Dana", title: "" }))).toBeUndefined();
    expect(await personFromResearch("Oak Plaza LLC", "May be owned by the Reyes family.", pages, reply({ found: false, name: "", title: "" }))).toBeUndefined();
    expect(await personFromResearch("Oak Plaza LLC", "x", pages, async () => ({ content: [{ type: "text", text: "not json" }], stop_reason: "end_turn" }))).toBeUndefined();
  });

  test("what practice mode made up is cleared; real results on the same owner stay", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const [a, b] = (await read()).filter((r) => r.company);
    const at = new Date(NOW - 3600_000).toISOString();
    const realPhone = { number: "4326827788", type: "mobile", source: "tracerfy" };
    await t.run(async (ctx) => {
      // A real person and phone; a made-up email copied from a sister, and a simulated research answer.
      await ctx.db.patch(a.id as Id<"outreachContacts">, {
        enrichment: { person: { status: "found", at, source: "tx-comptroller" }, phone: { status: "found", at, source: "tracerfy" }, email: { status: "found", at, source: "shared" }, research: { status: "found", at, source: "claude", simulated: true } },
        person: { name: "Bailey L Haller", source: "tx-comptroller" },
        phones: [realPhone],
        emails: [{ email: "office.haller@example.com", source: "batchdata" }],
        research: { question: "Who manages it?", answer: "Sample: made up", sources: [], at },
      } as never);
      // All of it made up: a simulated person and a 555 phone.
      await ctx.db.patch(b.id as Id<"outreachContacts">, {
        enrichment: { person: { status: "found", at, source: "tx-comptroller", simulated: true }, phone: { status: "found", at, source: "batchdata", simulated: true }, email: { status: "locked" }, research: { status: "locked" } },
        person: { name: "Jill Navarro", source: "tx-comptroller" },
        phones: [{ number: "4325550110", type: "mobile", source: "batchdata" }],
      } as never);
    });
    // The check finds them first, and a lead sent with a copied 555 number; it changes nothing.
    const userId = await t.run(async (ctx) => (await ctx.db.query("users").first())!._id);
    await t.run(async (ctx) => {
      await ctx.db.insert("leads", { organizationId: org, userId, name: "Emerald Sky Capital LTD", phone: "4325550116", email: "real@person.net", status: "new", createdAt: at, updatedAt: at });
      await ctx.db.insert("leads", { organizationId: org, userId, name: "Example Lead", phone: "4325550101", status: "new", isSample: true, createdAt: at, updatedAt: at });
    });
    const before = await t.action(internal.outreach.madeUpCheck, {});
    expect(before.found).toMatchObject({
      email: { count: 1, names: [a.name] },
      research: { count: 1 },
      person: { count: 1, names: [b.name] },
      phone: { count: 1, names: [b.name] },
      "lead phone": { count: 1, names: ["Emerald Sky Capital LTD"] },
      "example lead": { count: 1, names: ["Example Lead"] },
    });
    expect(before.found["lead email"]).toBeUndefined();
    expect(await t.mutation(internal.outreach.clearMadeUp, {})).toMatchObject({ cleared: 2 });
    // The lead loses only its made-up number; an example lead is the Leads page's own, left to its button.
    expect(await t.mutation(internal.outreach.clearMadeUpLeads, {})).toMatchObject({ cleared: 1 });
    const leads = await t.run(async (ctx) => ctx.db.query("leads").collect());
    expect(leads.find((l) => l.name === "Emerald Sky Capital LTD")).toMatchObject({ email: "real@person.net" });
    expect(leads.find((l) => l.name === "Emerald Sky Capital LTD")!.phone).toBeUndefined();
    // A demo lead (the Lead Market's 555 number) is deleted whole; a real lead and the page's own examples stay.
    await t.run(async (ctx) => {
      await ctx.db.insert("leads", { organizationId: org, userId, name: "Hector Salinas", phone: "(432) 555-0141", status: "new", createdAt: at, updatedAt: at });
    });
    expect(await t.mutation(internal.outreach.removeDemoLeads, { dryRun: true })).toEqual({ removed: 1, dryRun: true, names: ["Hector Salinas"] });
    expect((await t.mutation(internal.outreach.removeDemoLeads, {})).names).toEqual(["Hector Salinas"]);
    expect((await t.run(async (ctx) => ctx.db.query("leads").collect())).map((l) => l.name).sort()).toEqual(["Emerald Sky Capital LTD", "Example Lead"]);
    const after = await t.action(internal.outreach.madeUpCheck, {});
    expect(after.found).toEqual({ "example lead": { count: 1, names: ["Example Lead"] } });
    const rows = await read();
    const ra = rows.find((r) => r.id === a.id)!;
    expect(ra.person).toMatchObject({ name: "Bailey L Haller" });
    expect(ra.phones).toEqual([realPhone]);
    expect(ra.enrichment.phone.status).toBe("found");
    expect(ra.emails ?? []).toEqual([]);
    expect(ra.enrichment.email.status).toBe("locked");
    expect(ra.enrichment.research.status).toBe("locked");
    const rb = rows.find((r) => r.id === b.id)!;
    expect(rb.person).toBeUndefined();
    expect(rb.phones ?? []).toEqual([]);
    expect([rb.enrichment.person.status, rb.enrichment.phone.status]).toEqual(["locked", "locked"]);
    // Nothing left to clear.
    expect(await t.mutation(internal.outreach.clearMadeUp, {})).toMatchObject({ cleared: 0 });
  });

  test("Tracerfy looks for a company's decision maker at their own address from the filings, not at the building", async () => {
    expect(streetAddress("771 TYLER DRIVE, AUBURN, CA, 95603")).toEqual({ address: "771 TYLER DRIVE", city: "AUBURN", state: "CA", zip: "95603" });
    expect(streetAddress("7201 W County Rd 46, Midland, TX")).toEqual({ address: "7201 W County Rd 46", city: "Midland", state: "TX" });
    // No state, but a Texas zip.
    expect(streetAddress("5628 E COUNTY RD 97, MIDLAND, 79706")).toEqual({ address: "5628 E COUNTY RD 97", city: "MIDLAND", state: "TX", zip: "79706" });
    expect(streetAddress("PO BOX 2641, MIDLAND, TX, 79702")).toBeUndefined();
    expect(streetAddress("4113 RADCLIFF CT")).toBeUndefined();
    expect(streetAddress(undefined)).toBeUndefined();
    const asked: Array<Record<string, unknown>> = [];
    const tf = tracerfy("tf", async (_url, init) => {
      asked.push(JSON.parse(String(init!.body)));
      return new Response(JSON.stringify({ hit: false }), { status: 200 });
    });
    const base = { name: "Quadriga Investments INC", company: true, mailing: {}, property: { address: "105 N Fort Worth St", city: "Midland", state: "TX" } } as unknown as TraceInput;
    await tf.trace({ ...base, person: { name: "Shafik Tejani", address: "4113 RADCLIFF CT, MIDLAND, TX, 79707", source: "tx-comptroller" } });
    // Filings with only a PO box: the building, as before.
    await tf.trace({ ...base, person: { name: "David L Tomlin", address: "PO BOX 2641, MIDLAND, TX, 79702", source: "tx-comptroller" } });
    expect(asked).toEqual([
      { address: "4113 RADCLIFF CT", city: "MIDLAND", state: "TX", zip: "79707", find_owner: false, first_name: "Shafik", last_name: "Tejani" },
      { address: "105 N Fort Worth St", city: "Midland", state: "TX", find_owner: false, first_name: "David", last_name: "Tomlin" },
    ]);
    // A person with no decision maker (a past owner who sold): at their own mailing street address, not the building sold.
    await tf.trace({ ...base, company: false, seller: true, name: "Garcia Rosa", mailing: { address: "77 ELM ST", city: "MIDLAND", state: "TX", zip: "79705-1234" } } as TraceInput);
    expect(asked[2]).toMatchObject({ address: "77 ELM ST", city: "MIDLAND", state: "TX", zip: "79705" });
    // A PO box is no place to find someone: the building, as before.
    await tf.trace({ ...base, company: false, seller: true, name: "Garcia Rosa", mailing: { address: "PO BOX 5", city: "MIDLAND", state: "TX" } } as TraceInput);
    expect(asked[3]).toMatchObject({ address: "105 N Fort Worth St" });
    // No building on file, but the person's own address: still asked.
    expect(tf.applies({ ...base, property: undefined, person: { name: "Shafik Tejani", address: "4113 RADCLIFF CT, MIDLAND, TX, 79707", source: "tx-comptroller" } })).toBeUndefined();
    expect(tf.applies({ ...base, property: undefined })).toBe("No property address on file");
  });

  test("a saved list's owners are looked up for real by what the list is of: decision maker, phone and email, free", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const rows = await read();
    expect(rows.length).toBeGreaterThan(1);
    // The list is of another kind: nothing for it.
    expect((await t.mutation(internal.outreach.lookUpList, { who: "commercial_seller", dryRun: true })).asked).toBe(0);
    await t.run(async (ctx) => {
      const l = (await ctx.db.query("outreachLists").collect())[0];
      await ctx.db.patch(l._id, { definition: { ...l.definition, who: "commercial_seller" } });
    });
    const [done, ...rest] = rows;
    const at = new Date(NOW - 3600_000).toISOString();
    // One already looked up for real: left alone.
    await t.run(async (ctx) => {
      await ctx.db.patch(done.id as Id<"outreachContacts">, { enrichment: { person: { status: "found", at, source: "tx-comptroller" }, phone: { status: "found", at, source: "tracerfy" }, email: { status: "none", at }, research: { status: "locked" } } } as never);
    });
    expect((await t.mutation(internal.outreach.lookUpList, { who: "commercial_seller", dryRun: true })).asked).toBe(rest.length);
    expect((await t.mutation(internal.outreach.lookUpList, { who: "commercial_seller", limit: 1 })).asked).toBe(1);
    const queued = await t.run(async (ctx) => ctx.db.query("outreachQueue").collect());
    expect(queued).toHaveLength(1);
    expect(queued[0].free).toBe(true);
    const one = rest.find((r) => r.id === queued[0].contactId)!;
    expect(queued[0].fields).toEqual(one.company ? ["person", "phone", "email"] : ["phone", "email"]);
    // Already on its way: not asked twice.
    expect((await t.mutation(internal.outreach.lookUpList, { who: "commercial_seller", dryRun: true })).asked).toBe(rest.length - 1);
  });

  test("the Tracerfy key is read under the name it was saved as, and connecting it ends practice mode", () => {
    expect(tracerfyKey({ Tracerfy: "tf" })).toBe("tf");
    expect(tracerfyKey({ TRACERFY_API_KEY: "tf2" })).toBe("tf2");
    expect(tracerfyKey({})).toBeUndefined();
    const stack = vendors({ Tracerfy: "tf" });
    expect(stack.find((v) => v.name === "tracerfy")!.connected).toBe(true);
    expect(stack.some((v) => standsAlone(v, "phone"))).toBe(true);
    expect(phoneScrub({ Tracerfy: "tf" }).connected).toBe(true);
  });

  test("a person lookup the Comptroller turns away with 'slow down' is asked again on its own, a few times, before it fails", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("SAMPLE_STEP_MS", "0");
    vi.stubEnv("OUTREACH_SIMULATE", "");
    for (const k of ["BATCHDATA_API_KEY", "TRACERFY_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY", "COBALT_API_KEY"]) vi.stubEnv(k, "");
    vi.stubEnv("TX_COMPTROLLER_API_KEY", "cpa-key");
    let busy = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Retry-After": "0.001" } });
        if (busy) return json({ message: "Too Many Requests" }, 429);
        if (url.includes("franchise-tax-list")) return json({ data: [{ name: "OAK PLAZA LLC", taxpayerId: "32011111111" }] });
        if (url.includes("franchise-tax/32011111111")) return json({ data: { officerInfo: [{ AGNT_NM: "DANA REYES", AGNT_TITL_TX: "MANAGER" }] } });
        throw new Error(`unexpected call: ${url}`);
      }),
    );
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const oak = (await read()).rows.find((r) => r.name === "Oak Plaza LLC")!;
    const queue = async () => await t.run(async (ctx) => ctx.db.query("outreachQueue").withIndex("by_contact", (q) => q.eq("contactId", oak.id as Id<"outreachContacts">)).collect());
    const first = await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["person", "phone"] });
    await t.finishAllScheduledFunctions(() => {});
    let row = (await read()).rows.find((r) => r.id === oak.id)!;
    // Still going: back in line for two minutes from now. The phone went ahead (around the company).
    expect(row.enrichment.person).toMatchObject({ status: "running" });
    expect(row.enrichment.phone.simulated).toBe(true);
    let [waiting] = await queue();
    expect(waiting).toMatchObject({ fields: ["person"], attempt: 1, state: "queued", notBefore: NOW + BUSY_RETRY_MS[0] });
    // The first try's watchdog leaves the retried cell alone.
    await t.mutation(internal.outreach.giveUp, { contactId: oak.id as Id<"outreachContacts">, fields: ["person"], at: first.at });
    expect((await read()).rows.find((r) => r.id === oak.id)!.enrichment.person.status).toBe("running");

    // Its turn comes and the Comptroller answers: the real manager.
    busy = false;
    vi.setSystemTime(NOW + BUSY_RETRY_MS[0] + 1);
    await t.mutation(internal.outreach.pump, {});
    await t.finishAllScheduledFunctions(() => {});
    row = (await read()).rows.find((r) => r.id === oak.id)!;
    expect(row.enrichment.person).toMatchObject({ status: "found", source: "tx-comptroller" });
    expect(row.person).toMatchObject({ name: "Dana Reyes" });
    expect(await queue()).toEqual([]);

    // Turned away every time: three more tries, then it fails with the reason, and Retry is offered as before.
    busy = true;
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(oak.id as Id<"outreachContacts">))!;
      await ctx.db.patch(c._id, { enrichment: { ...c.enrichment, person: { status: "locked" } }, person: undefined });
    });
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["person"] });
    let clock = NOW + BUSY_RETRY_MS[0] + 1;
    for (const wait of BUSY_RETRY_MS) {
      await t.finishAllScheduledFunctions(() => {});
      [waiting] = await queue();
      expect(waiting).toMatchObject({ state: "queued", notBefore: clock + wait });
      clock += wait + 1;
      vi.setSystemTime(clock);
      await t.mutation(internal.outreach.pump, {});
    }
    await t.finishAllScheduledFunctions(() => {});
    row = (await read()).rows.find((r) => r.id === oak.id)!;
    expect(row.enrichment.person.status).toBe("failed");
    expect(row.enrichment.person.error).toMatch(/^Still turned away after 3 more tries .*HTTP 429/);
    expect(await queue()).toEqual([]);
  });

  test("a phone lookup a source turns away with 'slow down' goes back in line on its own; the source that missed isn't asked again", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "wealthy" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const vance = (await read()).rows.find((r) => r.name === "Vance Robert & Linda")!;
    vi.stubEnv("BATCHDATA_API_KEY", "bd-key");
    vi.stubEnv("TRACERFY_API_KEY", "tf-key");
    vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api/");
    let busy = true;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(url);
        const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Retry-After": "0.001" } });
        if (url.includes("batchdata")) return json({ results: { persons: [] } });
        if (url.endsWith("/dnc/lookup/")) {
          const phones = (JSON.parse(init!.body as string) as Array<{ phone: string }>).map((p) => p.phone);
          return json({ results: phones.map((phone) => ({ phone, hit: false, national_dnc: false, state_dnc: false, state_dnc_list: [], litigator: false, is_clean: true })) });
        }
        if (busy) return json({ message: "Too Many Requests" }, 429);
        return json({ hit: true, persons_count: 1, persons: [{ first_name: "Robert", last_name: "Vance", phones: [{ number: "4325550300", type: "Mobile", rank: 1 }], emails: [] }] });
      }),
    );
    const queue = async () => await t.run(async (ctx) => ctx.db.query("outreachQueue").withIndex("by_contact", (q) => q.eq("contactId", vance.id as Id<"outreachContacts">)).collect());
    await legacyQueue(t, co, { organizationId: org, contactIds: [vance.id], fields: ["phone"] });
    await t.finishAllScheduledFunctions(() => {});
    // Not failed: back in line for two minutes from now, with BatchData (which said "no match") left out.
    let row = (await read()).rows.find((r) => r.id === vance.id)!;
    expect(row.enrichment.phone.status).toBe("running");
    const [waiting] = await queue();
    expect(waiting).toMatchObject({ fields: ["phone"], attempt: 1, state: "queued", notBefore: NOW + BUSY_RETRY_MS[0], skip: ["batchdata"], phoneCents: 100 });
    expect(calls.filter((u) => u.includes("batchdata"))).toHaveLength(1);

    // Its turn comes and Tracerfy answers: found, charged once, and BatchData wasn't asked (or paid) a second time.
    busy = false;
    vi.setSystemTime(NOW + BUSY_RETRY_MS[0] + 1);
    await t.mutation(internal.outreach.pump, {});
    await t.finishAllScheduledFunctions(() => {});
    row = (await read()).rows.find((r) => r.id === vance.id)!;
    expect(row.enrichment.phone).toMatchObject({ status: "found", source: "tracerfy", chargedCents: 100 });
    expect(row.enrichment.phone.tries?.[0]).toEqual({ source: "batchdata", outcome: "skipped", note: MISSED_BEFORE });
    expect(calls.filter((u) => u.includes("batchdata"))).toHaveLength(1);
    expect((await read()).balanceCents).toBe(400);
    expect(await queue()).toEqual([]);
  });

  test("the waterfall's last decision-maker step: when the state records name nobody, Claude reads the web, and the phones go out for who it names", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("OUTREACH_SIMULATE", "");
    for (const k of ["BATCHDATA_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY", "COBALT_API_KEY", "Sosdata", "SOSDATA_API_KEY", "OPENSOSDATA_API_KEY"]) vi.stubEnv(k, "");
    vi.stubEnv("TX_COMPTROLLER_API_KEY", "cpa-key");
    vi.stubEnv("TRACERFY_API_KEY", "tf-key");
    vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api/");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    const traced: Array<Record<string, unknown>> = [];
    const claude: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
        const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
        if (url.includes("comptroller") || url.includes("data.texas.gov")) return json(url.includes("franchise-tax-list") ? { data: [] } : []);
        if (url.includes("api.anthropic.com")) {
          // The web research, then the read of who it names.
          if (Array.isArray(body.tools)) {
            claude.push("research");
            return json({ content: [{ type: "text", text: "Oak Plaza LLC's Texas SOS filing lists Dana Reyes as managing member.\nSources: https://sos.example/oak" }], stop_reason: "end_turn" });
          }
          claude.push("name");
          return json({ content: [{ type: "text", text: JSON.stringify({ found: true, name: "Dana Reyes", title: "Managing member" }) }], stop_reason: "end_turn" });
        }
        if (url.endsWith("/dnc/lookup/")) {
          const phones = (body as unknown as Array<{ phone: string }>).map((p) => p.phone);
          return json({ results: phones.map((phone) => ({ phone, hit: false, national_dnc: false, state_dnc: false, state_dnc_list: [], litigator: false, is_clean: true })) });
        }
        if (url.includes("tracerfy")) {
          traced.push(body);
          return json({ hit: true, persons_count: 1, persons: [{ first_name: "Dana", last_name: "Reyes", phones: [{ number: "4326827711", type: "Mobile", rank: 1 }], emails: [] }] });
        }
        return json({});
      }),
    );
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const oak = (await read()).rows.find((r) => r.name === "Oak Plaza LLC")!;
    await legacyQueue(t, co, { organizationId: org, contactIds: [oak.id], fields: ["person", "phone"] });
    await t.finishAllScheduledFunctions(() => {});
    const row = (await read()).rows.find((r) => r.id === oak.id)!;
    expect(claude).toEqual(["research", "name"]);
    expect(row.person).toMatchObject({ name: "Dana Reyes", title: "Managing member", source: "claude" });
    expect(row.enrichment.person).toMatchObject({ status: "found", source: "claude" });
    expect(row.enrichment.person.tries?.find((x) => x.source === "tx-comptroller")).toMatchObject({ outcome: "miss" });
    // The phone search in the same lookup went out for the person the web named, and found them.
    expect(traced[0]).toMatchObject({ first_name: "Dana", last_name: "Reyes" });
    expect(row.enrichment.phone).toMatchObject({ status: "found", source: "tracerfy" });

    // Only owners named by the web: the phones run on its own picks them alone.
    expect(await t.mutation(internal.outreach.lookUpPhones, { personSource: "claude", dryRun: true })).toMatchObject({ asked: 0 });
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(oak.id as Id<"outreachContacts">))!;
      await ctx.db.patch(c._id, { enrichment: { ...c.enrichment, phone: { status: "none", at: c.updatedAt } }, phones: undefined } as never);
    });
    expect(await t.mutation(internal.outreach.lookUpPhones, { personSource: "claude", dryRun: true })).toMatchObject({ asked: 1, names: ["Oak Plaza LLC"] });
    expect(await t.mutation(internal.outreach.lookUpPhones, { personSource: "tx-comptroller", dryRun: true })).toMatchObject({ asked: 0 });

    // Catching up a company searched before the web step: only the web (and the free records) are asked, not the state
    // records that already missed it. One the web already answered isn't asked again.
    const other = (await read()).rows.find((r) => r.company && r.id !== oak.id)!;
    const missedBefore = [
      { source: "tx-comptroller", outcome: "miss", note: "No match" },
      { source: "opensosdata", outcome: "miss", note: "No match" },
    ];
    const nobodyYet = async () =>
      await t.run(async (ctx) => {
        for (const q of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(q._id);
        const c = (await ctx.db.get(other.id as Id<"outreachContacts">))!;
        await ctx.db.patch(c._id, { enrichment: { phone: { status: "locked" }, email: { status: "locked" }, research: { status: "locked" }, ...c.enrichment, person: { status: "none", at: c.updatedAt, tries: missedBefore } }, research: undefined } as never);
      });
    await nobodyYet();
    expect(await t.mutation(internal.outreach.askTheWeb, { dryRun: true })).toEqual({ asked: 1, dryRun: true, more: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).length)).toBe(0);
    expect(await t.mutation(internal.outreach.askTheWeb, {})).toEqual({ asked: 1, dryRun: false, more: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).map((q) => [q.contactId, q.fields, q.free, q.skip]))).toEqual([[other.id, ["person"], true, ["tx-comptroller", "opensosdata"]]]);
    // Already answered by the research column's "who runs it": not paid for twice.
    await nobodyYet();
    await t.run(async (ctx) => ctx.db.patch(other.id as Id<"outreachContacts">, { research: { question: WHO_RUNS_IT, answer: "Nothing on record.", sources: [], at: new Date(NOW).toISOString() } }));
    expect(await t.mutation(internal.outreach.askTheWeb, { dryRun: true })).toMatchObject({ asked: 0 });
  });

  test("a person owner never gets the web step, and without the assistant's key it isn't in the stack", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("OUTREACH_SIMULATE", "");
    for (const k of ["BATCHDATA_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "LEADMAGIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "ZEROBOUNCE_API_KEY", "COBALT_API_KEY", "Sosdata", "SOSDATA_API_KEY", "OPENSOSDATA_API_KEY", "ANTHROPIC_API_KEY"]) vi.stubEnv(k, "");
    vi.stubEnv("TX_COMPTROLLER_API_KEY", "cpa-key");
    vi.stubEnv("TRACERFY_API_KEY", "tf-key");
    vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api/");
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        asked.push(url);
        const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
        if (url.includes("comptroller") || url.includes("data.texas.gov")) return json(url.includes("franchise-tax-list") ? { data: [] } : []);
        if (url.endsWith("/dnc/lookup/")) return json({ results: [] });
        return json({ hit: false });
      }),
    );
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const oak = (await read()).rows.find((r) => r.name === "Oak Plaza LLC")!;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["person"] });
    await t.finishAllScheduledFunctions(() => {});
    const row = (await read()).rows.find((r) => r.id === oak.id)!;
    expect(row.enrichment.person.status).toBe("none");
    expect(row.enrichment.person.tries?.some((x) => x.source === "claude")).toBe(false);
    expect(asked.some((u) => u.includes("anthropic"))).toBe(false);

    // With the key, an owner who is a person is passed over with the reason, and Claude isn't asked.
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "wealthy" } });
    const vance = (await read()).rows.find((r) => r.name === "Vance Robert & Linda")!;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [vance.id], fields: ["phone"] });
    await t.finishAllScheduledFunctions(() => {});
    expect(asked.some((u) => u.includes("anthropic"))).toBe(false);
  });

  test("Tracerfy checks credit for approved retries only and never revives other waiting lookups", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 1000 }));
    for (const who of ["wealthy", "recent_buyer", "absentee"] as const) await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const [a, b] = (await read()).rows.filter((r) => !r.company);
    vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ tracerfy: 100_000, "tracerfy-dnc": 20_000 }));
    vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
    vi.stubEnv("TRACERFY_API_KEY", "tf-key");
    vi.stubEnv("TRACERFY_API_BASE", "https://mock.tracerfy.com/v1/api/");
    const number = "4325550300";
    await t.run(ctx => ctx.db.insert("outreachDncResults", { organizationId: org, results: [{ number, dnc: false, litigator: false }] }));
    let credits: number | null = 0;
    let traces = 0;
    let checks = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/v1/api/analytics/") && init?.method === "GET") return Response.json({}, { status: 503 });
        if (new URL(url).pathname.endsWith("/analytics/usage/") && (init?.method ?? "GET") === "GET") {
          checks++;
          return credits === null ? Response.json({}, { status: 503 }) : Response.json({ balance: { credits } });
        }
        if (!url.endsWith("/trace/lookup/") || init?.method !== "POST") throw new Error("Unexpected request");
        traces++;
        if (!credits) return Response.json({ message: "Insufficient credits." }, { status: 402 });
        const { first_name, last_name } = JSON.parse(String(init.body));
        return Response.json({ hit: true, persons: [{ first_name, last_name, phones: [{ number, type: "Mobile" }] }] });
      }),
    );
    const cell = async (id: string) => (await read()).rows.find((r) => r.id === id)!.enrichment.phone;
    const holds = async () => await t.run(async (ctx) => (await ctx.db.query("sourceCredit").collect()).map((r) => r.source));
    const request = async (id: typeof a.id, runKey: string) => {
      await co.as.mutation(api.outreach.enrich, {
        organizationId: org, listId: null, contactIds: [id], fields: ["phone"], providerBudget: { runKey, capCents: 2000 },
      });
      await t.finishAllScheduledFunctions(() => {});
    };

    await request(a.id, "dry");
    expect(await cell(a.id)).toMatchObject({ status: "failed", error: "Tracerfy is out of credit. This lookup waits for your approval. Check the balance before retrying." });
    expect(await holds()).toEqual(["tracerfy"]);
    expect([traces, checks]).toEqual([1, 0]);

    // Zero credits, unavailability and less than one trace must all fail closed.
    await request(b.id, "empty");
    expect([traces, checks]).toEqual([1, 1]);
    expect((await cell(b.id)).tries).toContainEqual({ source: "tracerfy", outcome: "skipped", note: CREDIT_WAIT });
    const waiting = await cell(b.id);
    expect(waiting.status).toBe("failed");
    credits = null;
    await request(a.id, "unavailable");
    expect(await holds()).toEqual(["tracerfy"]);
    credits = 4;
    await request(a.id, "insufficient");
    expect([traces, checks]).toEqual([1, 3]);
    expect(await holds()).toEqual(["tracerfy"]);
    expect(await co.as.query(api.outreachCosts.latest, { organizationId: org })).toMatchObject({ usedMicros: 0 });

    // Even a fully funded provider doesn't authorize a cron to run either owner.
    credits = 100;
    vi.setSystemTime(NOW + CREDIT_PROBE_MS + 1);
    expect(await t.mutation(internal.outreach.probeCreditHolds, {})).toEqual({ probing: 0 });
    await t.finishAllScheduledFunctions(() => {});
    expect([traces, checks]).toEqual([1, 3]);
    expect(await holds()).toEqual(["tracerfy"]);

    // Only the approved owner runs, using a cached DNC check. No old work resumes.
    await request(a.id, "approved-retry");
    expect([traces, checks]).toEqual([2, 4]);
    expect(await holds()).toEqual([]);
    const batch = await t.run(ctx => ctx.db.query("outreachDncBatches").unique());
    await t.action(internal.outreachDnc.submit, { batchId: batch!._id });
    await t.finishAllScheduledFunctions(() => {});
    expect(await cell(a.id)).toMatchObject({ status: "found", source: "tracerfy", chargedCents: 100 });
    expect(await cell(b.id)).toEqual(waiting);
    expect((await read()).balanceCents).toBe(900);
    expect(await t.run(ctx => ctx.db.query("outreachQueue").collect())).toEqual([]);
    expect(await co.as.query(api.outreachCosts.latest, { organizationId: org })).toMatchObject({ usedMicros: 100_000 });
  });

  test("running lookups hold what they could charge, so a second batch can't spend the same balance; a hit the balance can't pay for isn't handed over", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 200 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const rows = (await read()).rows;
    const oak = rows.find((r) => r.name === "Oak Plaza LLC")!;
    const cityHall = rows.find((r) => r.name === "City Of Midland")!;

    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["phone"] })).resolves.toMatchObject({ queued: 1, costCents: 200 });
    // Nothing charged yet, but the two dollars are spoken for.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [cityHall.id], fields: ["phone"] })).rejects.toThrow(
      /Balance too low: \$2\.00 needed for 1 phone, \$0\.00 available \(\$2\.00 held for lookups still running\)/,
    );
    // Free fields still go.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [cityHall.id], fields: ["person"] })).resolves.toMatchObject({ queued: 1, costCents: 0 });

    // The balance is spent elsewhere before the hit lands: the phone isn't kept, nothing is charged, and Retry shows.
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 0 }));
    await t.mutation(internal.outreach.recordEnrichment, { contactId: oak.id as Id<"outreachContacts">, field: "phone", source: "batchdata", phones: [{ number: "4325550100", type: "mobile", source: "batchdata" }] });
    const after = await read();
    const oakNow = after.rows.find((r) => r.id === oak.id)!;
    expect(oakNow.enrichment.phone).toMatchObject({ status: "failed", source: "batchdata", error: UNPAID_ERROR });
    expect(oakNow.phones).toEqual([]);
    expect(after.balanceCents).toBe(0);
    expect(await t.run(async (ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);
  });

  test("a company's first five phones found are free: no balance needed, nothing charged, a miss uses none, and the sixth is $2 for a company", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { outreachFreeUsed: undefined }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const first = await read();
    expect(first.freeLookups).toBe(FREE_LOOKUPS);
    expect(first.balanceCents).toBe(0);
    const oak = first.rows.find((r) => r.name === "Oak Plaza LLC")!;
    const cityHall = first.rows.find((r) => r.name === "City Of Midland")!;

    // No balance, and both go: the free ones cover them.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id, cityHall.id], fields: ["phone"] })).resolves.toMatchObject({ queued: 2, costCents: 0 });
    await t.mutation(internal.outreach.recordEnrichment, { contactId: oak.id as Id<"outreachContacts">, field: "phone", source: "batchdata", phones: [{ number: "4325550100", type: "mobile", source: "batchdata" }] });
    await t.mutation(internal.outreach.recordEnrichment, { contactId: cityHall.id as Id<"outreachContacts">, field: "phone", source: "batchdata" });
    const after = await read();
    const oakNow = after.rows.find((r) => r.id === oak.id)!;
    expect(oakNow.enrichment.phone).toMatchObject({ status: "found", source: "batchdata", chargedCents: 0 });
    expect(oakNow.phones.map((p) => p.number)).toEqual(["4325550100"]);
    expect(after.rows.find((r) => r.id === cityHall.id)!.enrichment.phone.status).toBe("none");
    // One found, one missed: one free lookup used, nothing charged.
    expect(after.freeLookups).toBe(FREE_LOOKUPS - 1);
    expect(await t.run(async (ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);

    // The last free one is spoken for by a running lookup: the next owner needs two dollars.
    await t.run(async (ctx) => ctx.db.patch(org, { outreachFreeUsed: FREE_LOOKUPS - 1 }));
    await t.run(async (ctx) => ctx.db.patch(oak.id as Id<"outreachContacts">, { enrichment: { ...oakNow.enrichment, phone: { status: "locked" } }, phones: [] }));
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [cityHall.id], fields: ["phone"] })).resolves.toMatchObject({ queued: 1, costCents: 0 });
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["phone"] })).rejects.toThrow(/Balance too low: \$2\.00 needed for 1 phone, \$0\.00 available/);
    await t.mutation(internal.outreach.recordEnrichment, { contactId: cityHall.id as Id<"outreachContacts">, field: "phone", source: "batchdata", phones: [{ number: "4325550101", type: "mobile", source: "batchdata" }] });
    expect((await read()).freeLookups).toBe(0);
    expect(await t.run(async (ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);

    // All five used: a phone found now is $2 from the balance for a company.
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 200 }));
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["phone"] })).resolves.toMatchObject({ queued: 1, costCents: 200 });
    await t.mutation(internal.outreach.recordEnrichment, { contactId: oak.id as Id<"outreachContacts">, field: "phone", source: "batchdata", phones: [{ number: "4325550100", type: "mobile", source: "batchdata" }] });
    const paid = await read();
    expect(paid.rows.find((r) => r.id === oak.id)!.enrichment.phone).toMatchObject({ status: "found", chargedCents: 200 });
    expect(paid.balanceCents).toBe(0);
  });

  test("a phone found for a person is $1 and for a company's decision maker $2; a mixed batch's free lookups go to the cheapest first, and the queue holds each one's price", async () => {
    expect([UNLOCK_CENTS, COMPANY_UNLOCK_CENTS]).toEqual([100, 200]);
    expect(phonesCost([200, 100, 200], 0)).toBe(500);
    expect(phonesCost([200, 100, 200], 1)).toBe(400);
    expect(phonesCost([200, 100], 5)).toBe(0);
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const first = await read();
    expect([first.unlockCents, first.companyUnlockCents]).toEqual([100, 200]);
    const oak = first.rows.find((r) => r.name === "Oak Plaza LLC")!;
    // Owners of the same shape: two people (no company), one more company.
    const [jane, joe, birch] = await t.run(async (ctx) => {
      const { _id, _creationTime, company, ...owner } = (await ctx.db.get(oak.id as Id<"outreachContacts">))!;
      void _id, _creationTime, company;
      const fresh = { ...owner, enrichment: { phone: { status: "locked" as const }, email: { status: "locked" as const }, person: { status: "locked" as const }, research: { status: "locked" as const } }, phones: [], emails: [] };
      return [
        await ctx.db.insert("outreachContacts", { ...fresh, key: "owner:JANE DOE", name: "Jane Doe" }),
        await ctx.db.insert("outreachContacts", { ...fresh, key: "owner:JOE DOE", name: "Joe Doe" }),
        await ctx.db.insert("outreachContacts", { ...fresh, key: "owner:BIRCHWOOD", name: "Birchwood Partners", company: "Birchwood Partners" }),
      ];
    });
    const rows = (await read()).rows;
    expect(rows.find((r) => r.id === jane)!.company).toBeUndefined();
    expect(rows.find((r) => r.id === birch)!.company).toBe("Birchwood Partners");
    expect([rows.find((r) => r.id === jane)!.phoneCents, rows.find((r) => r.id === birch)!.phoneCents]).toEqual([100, 200]);

    // No free ones left: a person and a company cost $3, and the queue holds each price.
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 300 }));
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [jane, oak.id], fields: ["phone"] })).resolves.toMatchObject({ queued: 2, costCents: 300 });
    const queued = await t.run(async (ctx) => ctx.db.query("outreachQueue").collect());
    expect(queued.map((r) => [r.contactId, r.phoneCents]).sort()).toEqual([[jane, 100], [oak.id, 200]].sort());
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [birch], fields: ["phone"] })).rejects.toThrow(/Balance too low: \$2\.00 needed for 1 phone, \$0\.00 available \(\$3\.00 held for lookups still running\)/);
    const phone = [{ number: "4325550100", type: "mobile" as const, source: "batchdata" }];
    await t.mutation(internal.outreach.recordEnrichment, { contactId: jane, field: "phone", source: "batchdata", phones: phone });
    await t.mutation(internal.outreach.recordEnrichment, { contactId: oak.id as Id<"outreachContacts">, field: "phone", source: "batchdata", phones: phone });
    const paid = await read();
    expect(paid.rows.find((r) => r.id === jane)!.enrichment.phone).toMatchObject({ status: "found", chargedCents: 100 });
    expect(paid.rows.find((r) => r.id === oak.id)!.enrichment.phone).toMatchObject({ status: "found", chargedCents: 200 });
    expect(paid.balanceCents).toBe(0);
    const charges = await t.run(async (ctx) => (await ctx.db.query("walletTransactions").collect()).map((c) => [c.amountCents, c.note]));
    expect(charges).toEqual([
      [-100, "Phone for Jane Doe via BatchData"],
      [-200, "Phone for Oak Plaza LLC via BatchData"],
    ]);

    // One free lookup left: it goes to the $1 person, so a person and a company need $2.
    await t.run(async (ctx) => ctx.db.patch(org, { outreachFreeUsed: FREE_LOOKUPS - 1, walletBalanceCents: 100 }));
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [joe, birch], fields: ["phone"] })).rejects.toThrow(/Balance too low: \$2\.00 needed for 2 phones, \$1\.00 available/);
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 200 }));
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [joe, birch], fields: ["phone"] })).resolves.toMatchObject({ queued: 2, costCents: 200 });
  });

  test("lookups wait their turn: only so many run at once, companies share the room, the next starts as one ends, and the watchdog counts from the start", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("OUTREACH_MAX_ACTIVE", "4");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const a = await proCompany(t);
    const b = await proCompany(t, "second@roof.example");
    await a.as.mutation(api.outreach.create, { organizationId: a.organizationId, definition: { county: "Midland", who: "commercial" } });
    // Owners of their own for each company: copies of one from the roll, under names no two of which are sister companies.
    const names = ["Alder", "Birchwood", "Cedarline", "Dogwood", "Elmhurst", "Firethorn", "Ginkgo", "Hazelnut"];
    const ids = await t.run(async (ctx) => {
      const { _id, _creationTime, ...owner } = (await ctx.db.query("outreachContacts").first())!;
      void _id, _creationTime;
      const made: Id<"outreachContacts">[] = [];
      for (const [i, name] of names.entries()) {
        made.push(await ctx.db.insert("outreachContacts", { ...owner, organizationId: i < 6 ? a.organizationId : b.organizationId, key: `owner:${name}`, name: `${name} Partners`, company: `${name} Partners`, listIds: [] }));
      }
      await ctx.db.patch(a.organizationId, { walletBalanceCents: 10_000 });
      await ctx.db.patch(b.organizationId, { walletBalanceCents: 10_000 });
      return made;
    });
    const queue = async () => (await t.run(async (ctx) => ctx.db.query("outreachQueue").collect())).map((r) => ({ id: r._id, mine: r.organizationId === a.organizationId, state: r.state, contactId: r.contactId, startedAt: r.startedAt }));
    const count = (rows: Awaited<ReturnType<typeof queue>>, mine: boolean, state: string) => rows.filter((r) => r.mine === mine && r.state === state).length;

    // The first company asks for six, then the second for two: nothing starts until the pump runs.
    await expect(a.as.mutation(api.outreach.enrich, { organizationId: a.organizationId, contactIds: ids.slice(0, 6), fields: ["phone"] })).resolves.toMatchObject({ queued: 6 });
    await expect(b.as.mutation(api.outreach.enrich, { organizationId: b.organizationId, contactIds: ids.slice(6), fields: ["phone"] })).resolves.toMatchObject({ queued: 2 });
    expect((await queue()).every((r) => r.state === "queued")).toBe(true);
    // Each request scheduled one pump, not two functions an owner.
    const scheduled = async () => (await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) => f.state.kind === "pending");
    expect((await scheduled()).map((f) => f.name)).toEqual(["outreach:pump", "outreach:pump"]);

    // Room for four: two each, though the first company asked first and for more.
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 4 });
    let rows = await queue();
    expect([count(rows, true, "active"), count(rows, false, "active"), count(rows, true, "queued")]).toEqual([2, 2, 4]);
    // Full: another pump starts nothing.
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 0 });
    // Each started lookup has its watchdog ten minutes from its start; the ones still waiting have none yet.
    const watchdogs = (await scheduled()).filter((f) => f.name === "outreach:giveUp");
    expect(watchdogs).toHaveLength(4);
    expect(watchdogs.every((f) => Math.round(f.scheduledTime) === NOW + GIVE_UP_AFTER_MS)).toBe(true);

    // One of the second company's ends: it has none waiting, so the place goes to the first. The end only frees the place and
    // asks for a pump of its own, so lookups ending together don't all read the queue at once and collide.
    const done = rows.find((r) => !r.mine && r.state === "active")!;
    expect(await t.mutation(internal.outreach.lookupDone, { queueId: done.id })).toBeNull();
    expect((await scheduled()).filter((f) => f.name === "outreach:pump").length).toBeGreaterThan(0);
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 1 });
    rows = await queue();
    expect([count(rows, true, "active"), count(rows, false, "active"), count(rows, true, "queued")]).toEqual([3, 1, 3]);

    // A lookup that died without a word: its watchdog fails its cell and gives its place to the next one waiting.
    vi.setSystemTime(NOW + GIVE_UP_AFTER_MS);
    const dead = rows.find((r) => r.mine && r.state === "active")!;
    const at = (await t.run(async (ctx) => ctx.db.get(dead.contactId)))!.enrichment!.phone.at!;
    expect(await t.mutation(internal.outreach.giveUp, { contactId: dead.contactId, fields: ["phone"], at, queueId: dead.id })).toEqual({ failed: 1 });
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 1 });
    rows = await queue();
    expect(rows.find((r) => r.id === dead.id)).toBeUndefined();
    expect([count(rows, true, "active"), count(rows, true, "queued")]).toEqual([3, 2]);
    // The one just started counts its ten minutes from now, not from when it was asked for.
    const latest = (await scheduled()).filter((f) => f.name === "outreach:giveUp").map((f) => Math.round(f.scheduledTime));
    expect(Math.max(...latest)).toBe(NOW + 2 * GIVE_UP_AFTER_MS);

    // What's waiting or running holds the balance, from the queue alone; a field that has landed holds nothing more.
    await t.run(async (ctx) => ctx.db.patch(a.organizationId, { walletBalanceCents: 1000 }));
    const spare = await t.run(async (ctx) => {
      const { _id, _creationTime, ...owner } = (await ctx.db.get(ids[0]))!;
      void _id, _creationTime;
      return await ctx.db.insert("outreachContacts", { ...owner, key: "owner:Ironwood", name: "Ironwood Partners", company: "Ironwood Partners", enrichment: { phone: { status: "locked" }, email: { status: "locked" }, person: { status: "locked" }, research: { status: "locked" } } });
    });
    // Five still to land at $2 each against $10: no room for a sixth.
    await expect(a.as.mutation(api.outreach.enrich, { organizationId: a.organizationId, contactIds: [spare], fields: ["phone"] })).rejects.toThrow(/Balance too low: \$2\.00 needed for 1 phone, \$0\.00 available \(\$10\.00 held for lookups still running\)/);
    const landed = rows.find((r) => r.mine && r.state === "active")!;
    await t.mutation(internal.outreach.recordEnrichment, { contactId: landed.contactId, field: "phone", source: "batchdata" });
    await expect(a.as.mutation(api.outreach.enrich, { organizationId: a.organizationId, contactIds: [spare], fields: ["phone"] })).resolves.toMatchObject({ queued: 1, costCents: 200 });
  });

  test("asking for more on an owner whose lookup is waiting keeps its place; a cell left running with nothing behind it can be asked again, and the repair fails it", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, [parcel("o1", { owner: "NUKA HIVA ALPHA LLC", companyOwned: true, ownerOccupied: false, siteAddress: "1 ELM ST" })]);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const owner = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows.find((r) => r.name.startsWith("Nuka"))!;
    const id = owner.id as Id<"outreachContacts">;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 10_000 }));
    const cells = async () => (await t.run(async (ctx) => ctx.db.get(id)))!.enrichment!;
    const rows = async () => (await t.run(async (ctx) => ctx.db.query("outreachQueue").collect())).map((r) => ({ id: r._id, fields: r.fields, state: r.state }));

    // Phones and emails asked for: in line, waiting its turn. Then research on the same owner before that turn comes.
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [id], fields: ["person", "phone", "email"] });
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [id], fields: ["research"] });
    // Both requests keep their places: the first isn't dropped, which left its cells running with nothing behind them.
    expect((await rows()).map((r) => r.fields).sort()).toEqual([["person", "phone", "email"], ["research"]]);
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 2 });

    // A stuck owner, as one was before: its cells running, and nothing in line for them (the request was lost).
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(r._id);
      await ctx.db.patch(id, { enrichment: { ...(await ctx.db.get(id))!.enrichment!, research: { status: "none", at: new Date(NOW).toISOString() } } });
    });
    expect([(await cells()).person.status, (await cells()).phone.status, (await cells()).email.status]).toEqual(["running", "running", "running"]);
    // Asking again works: running with nothing behind it is not "already running".
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [id], fields: ["phone"] })).resolves.toMatchObject({ queued: 1 });
    expect((await rows()).map((r) => r.fields)).toEqual([["phone"]]);
    // A cell that is in line is still "already running" and isn't queued twice.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [id], fields: ["phone"] })).resolves.toMatchObject({ queued: 0 });

    // The repair finds the two cells with nothing behind them (person and email), fails them with a Try again, and leaves the
    // phone, which is in line, running. Run again, it finds nothing.
    expect(await t.action(internal.outreach.repairStuck, {})).toEqual({ checked: expect.any(Number), fixed: 2, owners: ["Nuka Hiva Alpha LLC: person, email"] });
    const after = await cells();
    expect([after.person.status, after.phone.status, after.email.status]).toEqual(["failed", "running", "failed"]);
    expect(after.email.error).toBe(STUCK_ERROR);
    expect(await t.action(internal.outreach.repairStuck, {})).toMatchObject({ fixed: 0, owners: [] });
    vi.useRealTimers();
  });

  test("Stop: the lookups still waiting leave the line uncharged, the running one finishes, another company's are untouched", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("OUTREACH_MAX_ACTIVE", "1");
    const t = setup();
    const names = ["ALDER PARTNERS LLC", "BIRCHWOOD HOLDINGS LP", "CEDARLINE INC"];
    await addParcels(t, names.map((owner, i) => parcel(`p${i}`, { owner, companyOwned: true, ownerOccupied: false, siteAddress: `${i + 1} ELM ST` })));
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 10_000 }));
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const owners = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: owners.map((r) => r.id), fields: ["phone"] });
    // One starts; the rest wait in line. Another company has one waiting too.
    await t.mutation(internal.outreach.pump, {});
    const otherCo = await signUp(t, "other@co.example");
    const other = await t.run(async (ctx) => {
      return await ctx.db.insert("outreachQueue", { organizationId: otherCo.organizationId, contactId: owners[0].id as Id<"outreachContacts">, fields: ["phone"], at: new Date(NOW).toISOString(), notBefore: NOW, state: "queued" });
    });
    const states = async () => (await t.run(async (ctx) => ctx.db.query("outreachQueue").collect())).filter((r) => r._id !== other).map((r) => r.state).sort();
    expect(await states()).toEqual(["active", "queued", "queued"]);
    // Only the company's admin can stop it.
    const stranger = await signUp(t, "stranger@else.example");
    await expect(stranger.as.mutation(api.outreach.stopMyLookups, { organizationId: org })).rejects.toThrow();
    expect(await co.as.mutation(api.outreach.stopMyLookups, { organizationId: org })).toEqual({ stopped: 2, more: false });
    expect(await states()).toEqual(["active"]);
    expect(await t.run(async (ctx) => ctx.db.get(other))).not.toBeNull();
    const after = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    expect(after.filter((r) => r.enrichment.phone.status === "failed").map((r) => r.enrichment.phone.error)).toEqual([STOPPED_ERROR, STOPPED_ERROR]);
    expect(after.filter((r) => r.enrichment.phone.status === "running")).toHaveLength(1);
    // Nothing waiting is held against the balance any more, and nothing was charged.
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).balanceCents).toBe(10_000);
    // The all-company stop takes the other company's too.
    expect(await t.mutation(internal.outreach.stopLookups, {})).toMatchObject({ stopped: 1 });
    expect(await t.query(internal.outreach.waitingLookups, {})).toEqual({ waiting: 0, running: 1 });
  });

  test("deleting a list mid-lookup: waiting lookups are cancelled (nothing held or charged), running ones finish and then the delete is finished as asked", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    // One lookup at a time, so the rest wait in line.
    vi.stubEnv("OUTREACH_MAX_ACTIVE", "1");
    const t = setup();
    const names = ["ALDER PARTNERS LLC", "BIRCHWOOD HOLDINGS LP", "CEDARLINE INC", "DOGWOOD RENTALS LLC", "ELMHURST LAND LP", "FIRETHORN TRUST LLC"];
    await addParcels(t, names.map((owner, i) => parcel(`p${i}`, { owner, companyOwned: true, ownerOccupied: false, siteAddress: `${i + 1} ELM ST` })));
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 10_000 }));
    const listA = (await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } })).listId as Id<"outreachLists">;
    const owners = (await co.as.query(api.outreach.contacts, { organizationId: org, listId: listA })).rows;
    const id = (start: string) => owners.find((r) => r.name.startsWith(start))!.id as Id<"outreachContacts">;
    const [running, waiting, worked, twoLists] = [id("Alder"), id("Birchwood"), id("Cedarline"), id("Dogwood")];
    const owner = (c: Id<"outreachContacts">) => t.run(async (ctx) => ctx.db.get(c));
    const queue = async () => (await t.run(async (ctx) => ctx.db.query("outreachQueue").collect())).map((r) => ({ contactId: r.contactId, state: r.state, id: r._id }));
    // A second list holds one of them too; another of them has a note (worked).
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...a } = (await ctx.db.get(listA))!;
      void _id, _creationTime;
      const listB = await ctx.db.insert("outreachLists", { ...a, title: "Other list" });
      const c = (await ctx.db.get(twoLists))!;
      await ctx.db.patch(twoLists, { listIds: [...c.listIds, listB] });
      await ctx.db.insert("outreachMembers", { organizationId: org, listId: listB, contactId: twoLists });
      await ctx.db.patch(worked, { note: "Wants a quote in spring" });
    });

    // The first owner's lookup starts; the next three wait in line behind it.
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [running], fields: ["phone"] });
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 1 });
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [waiting, worked, twoLists], fields: ["phone"] });
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 0 });
    const runRow = (await queue()).find((r) => r.contactId === running)!;
    expect(runRow.state).toBe("active");

    // Deleted, keeping the worked owners: the three waiting on this list alone are cancelled; the one also on another
    // list keeps its place; the running one finishes first.
    expect(await co.as.mutation(api.outreach.remove, { organizationId: org, listId: listA })).toEqual({ cancelled: 2, finishing: 1, more: false });
    expect((await queue()).map((r) => [r.contactId, r.state]).sort()).toEqual([[running, "active"], [twoLists, "queued"]].sort());
    // Nothing worked on the one waiting: it went with the list. The noted one stays, its lookup cancelled with a Try again.
    expect(await owner(waiting)).toBeNull();
    const kept = (await owner(worked))!;
    expect(kept.listIds).toEqual([]);
    expect(kept.enrichment!.phone).toMatchObject({ status: "failed", error: CANCELLED_ERROR });
    expect((await owner(twoLists))!.enrichment!.phone.status).toBe("running");
    // The running one waits under Not on a list, marked to be settled when it lands.
    expect((await owner(running))!).toMatchObject({ listIds: [], afterLookup: "keep" });
    // It lands with nothing: nothing of yours on it, so the delete is finished for it.
    await t.mutation(internal.outreach.recordEnrichment, { contactId: running, field: "phone" });
    expect(await t.mutation(internal.outreach.lookupDone, { queueId: runRow.id })).toBeNull();
    expect(await owner(running)).toBeNull();
    // The other list's owner is now let in line, as before.
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 1 });

    // "Delete them too", with a lookup running that finds a phone: it still goes once it lands, as asked.
    const listC = (await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" }, title: "Again" })).listId as Id<"outreachLists">;
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(r._id);
    });
    // The new list brought the owners back (the ones nobody worked went with the first list).
    const onC = (await co.as.query(api.outreach.contacts, { organizationId: org, listId: listC })).rows;
    const runFound = onC.find((r) => r.name.startsWith("Elmhurst"))!.id as Id<"outreachContacts">;
    const rejoins = onC.find((r) => r.name.startsWith("Firethorn"))!.id as Id<"outreachContacts">;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [runFound], fields: ["phone"] });
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 1 });
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [rejoins], fields: ["phone"] });
    expect(await co.as.mutation(api.outreach.remove, { organizationId: org, listId: listC, alsoWorked: true })).toMatchObject({ cancelled: 1, finishing: 1 });
    const foundRow = (await queue()).find((r) => r.contactId === runFound)!;
    expect((await owner(runFound))!.afterLookup).toBe("drop");
    await t.mutation(internal.outreach.recordEnrichment, { contactId: runFound, field: "phone", source: "batchdata", phones: [{ number: "+14325550177", type: "mobile", source: "batchdata" }] });
    await t.mutation(internal.outreach.lookupDone, { queueId: foundRow.id });
    expect(await owner(runFound)).toBeNull();

    // A running one taken back by a new list before it lands just stays on that list.
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(r._id);
    });
    const listD = (await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" }, title: "Third" })).listId as Id<"outreachLists">;
    const third = (await co.as.query(api.outreach.contacts, { organizationId: org, listId: listD })).rows.find((r) => r.name.startsWith("Alder") || r.name.startsWith("Birchwood"))!;
    const tid = third.id as Id<"outreachContacts">;
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [tid], fields: ["phone"] });
    expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 1 });
    const thirdRow = (await queue()).find((r) => r.contactId === tid)!;
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: listD, alsoWorked: true });
    expect((await owner(tid))!.afterLookup).toBe("drop");
    const listE = (await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" }, title: "Fourth" })).listId;
    expect((await owner(tid))!.listIds).toEqual([listE]);
    expect((await owner(tid))!.afterLookup).toBeUndefined();
    await t.mutation(internal.outreach.recordEnrichment, { contactId: tid, field: "phone" });
    await t.mutation(internal.outreach.lookupDone, { queueId: thirdRow.id });
    expect(await owner(tid)).not.toBeNull();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  test("a company's lists stop at the owner cap, with the reason, on a new list and on loading more", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    const made = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    // The lists already hold all but one of what's allowed.
    await t.run(async (ctx) => ctx.db.patch(made.listId as Id<"outreachLists">, { rowCount: OWNER_CAP - 1 }));
    await expect(co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } })).rejects.toThrow(OWNER_CAP_ERROR);
    expect(OWNER_CAP_ERROR).toBe("This company has 20,000 owners loaded, the most Outreach holds right now. Delete a list you're done with to load more.");
    // With room again, a list is made as before.
    await t.run(async (ctx) => ctx.db.patch(made.listId as Id<"outreachLists">, { rowCount: 2 }));
    await expect(co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } })).resolves.toMatchObject({ rowCount: 2 });
  });

  test("the page's live feed: only the owners changed since a moment, the balance with them, a removal stamped on the company, and a reload when too much changed", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 300 }));
    const made = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const first = await co.as.query(api.outreach.contacts, { organizationId: org });
    expect(first.asOf).toBe(new Date(NOW).toISOString());
    expect(first.removedAt).toBeUndefined();
    const oak = first.rows.find((r) => r.name === "Oak Plaza LLC")!;
    const feed = async (since = first.asOf) => await co.as.query(api.outreach.changes, { organizationId: org, since });
    // Nothing since the read.
    expect(await feed()).toEqual({ balanceCents: 300, freeLookups: 0, removedAt: undefined, reload: false, rows: [], upTo: first.asOf });

    // A status set: that owner alone, as the page shows an owner.
    vi.setSystemTime(NOW + 60_000);
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: oak.id, status: "skip", note: "Not now" });
    const one = await feed();
    expect(one.rows.map((r) => [r.name, r.status, r.note])).toEqual([["Oak Plaza LLC", "skip", "Not now"]]);
    expect(one.upTo).toBe(new Date(NOW + 60_000).toISOString());
    // From there on, nothing again.
    expect((await feed(one.upTo)).rows).toEqual([]);

    // A lookup asked for and landing: the owner comes each time, and the balance follows.
    vi.setSystemTime(NOW + 120_000);
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["phone"] });
    expect((await feed(one.upTo)).rows.map((r) => r.enrichment.phone.status)).toEqual(["running"]);
    vi.setSystemTime(NOW + 180_000);
    await t.mutation(internal.outreach.recordEnrichment, { contactId: oak.id as Id<"outreachContacts">, field: "phone", source: "batchdata", phones: [{ number: "4325550100", type: "mobile", source: "batchdata" }] });
    const landed = await feed(one.upTo);
    expect(landed.rows.map((r) => [r.enrichment.phone.status, r.phones.length])).toEqual([["found", 1]]);
    expect(landed.balanceCents).toBe(100);
    // Email outreach's own stamps come through too.
    vi.setSystemTime(NOW + 240_000);
    await t.run(async (ctx) => {
      await ctx.db.patch(oak.id as Id<"outreachContacts">, { email: { state: "emailed", at: new Date().toISOString() }, updatedAt: new Date().toISOString() });
    });
    expect((await feed(landed.upTo)).rows.map((r) => r.email?.state)).toEqual(["emailed"]);

    const copy = (await t.run(async (ctx) => ctx.db.get(oak.id as Id<"outreachContacts">)))!;
    // A list deleted takes its untouched owner with it: not in the feed, but the company's removal stamp moves.
    vi.setSystemTime(NOW + 300_000);
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: made.listId as Id<"outreachLists">, alsoWorked: true });
    expect((await feed(landed.upTo)).removedAt).toBe(new Date(NOW + 300_000).toISOString());

    // More changed than one answer carries: the page is told to read again.
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...owner } = copy;
      void _id, _creationTime;
      for (let i = 0; i <= CHANGES_MAX; i++) await ctx.db.insert("outreachContacts", { ...owner, key: `bulk:${i}`, name: `Bulk ${i}`, listIds: [], updatedAt: new Date(NOW + 360_000).toISOString() });
    });
    expect(await feed(landed.upTo)).toMatchObject({ reload: true, rows: [] });
  });

  test("each owner is filed under its lists, family and mailing address, kept in step as lists come and go, and put right by the backfill", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    const a = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const filed = async () =>
      await t.run(async (ctx) => {
        const owners = await ctx.db.query("outreachContacts").collect();
        const members = await ctx.db.query("outreachMembers").collect();
        return { owners: owners.map((c) => ({ name: c.name, onLists: c.onLists, family: c.family, mail: c.mail, lists: c.listIds.length })).sort((x, y) => x.name.localeCompare(y.name)), members: members.length, inStep: owners.every((c) => c.listIds.every((id) => members.some((m) => m.contactId === c._id && m.listId === id))) };
      });
    const one = await filed();
    expect(one.members).toBe(2);
    expect(one.inStep).toBe(true);
    expect(one.owners.map((o) => [o.name, o.onLists])).toEqual([["City Of Midland", 1], ["Oak Plaza LLC", 1]]);
    expect(one.owners.find((o) => o.name === "Oak Plaza LLC")).toMatchObject({ family: "OAK PLAZA", mail: expect.stringContaining("|") });

    // The same owners on a second list: a row each more, and two lists on each owner.
    const b = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    expect(await filed()).toMatchObject({ members: 4, inStep: true, owners: [{ onLists: 2 }, { onLists: 2 }] });
    // The first list deleted: its rows go, the owners stay on the other.
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: a.listId as Id<"outreachLists"> });
    expect(await filed()).toMatchObject({ members: 2, inStep: true, owners: [{ onLists: 1 }, { onLists: 1 }] });

    // Owners saved before they were filed: the backfill gives them their rows and fields, once.
    await t.run(async (ctx) => {
      for (const m of await ctx.db.query("outreachMembers").collect()) await ctx.db.delete(m._id);
      for (const c of await ctx.db.query("outreachContacts").collect()) await ctx.db.patch(c._id, { onLists: undefined, family: undefined, mail: undefined });
    });
    expect(await t.mutation(internal.outreach.backfillFiling, {})).toEqual({ fixed: 2, done: true });
    expect(await filed()).toMatchObject({ members: 2, inStep: true, owners: [{ onLists: 1 }, { name: "Oak Plaza LLC", onLists: 1, family: "OAK PLAZA" }] });
    expect(await t.mutation(internal.outreach.backfillFiling, {})).toEqual({ fixed: 0, done: true });

    // The last list deleted with nobody worked: owners and their rows all go.
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: b.listId as Id<"outreachLists"> });
    expect(await filed()).toEqual({ owners: [], members: 0, inStep: true });
  });

  test("seedSample fills one owner with marked sample data for a look at the layout, charges nothing, and clears it again", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    expect(await t.mutation(internal.outreach.seedSample, { email: "nobody@roof.example" })).toEqual({ done: false, reason: "no user" });
    expect(await t.mutation(internal.outreach.seedSample, { organization: "nobody" })).toEqual({ done: false, reason: "no contact", seen: [] });
    // The company can be named instead of reached through a user; what was looked at comes back when nothing fits.
    const other = await signUp(t, "other@roof.example");
    expect(await t.mutation(internal.outreach.seedSample, { email: "other@roof.example", organization: "other@roof" })).toEqual({ done: false, reason: "no contact", seen: [{ organization: "other@roof.example Co", contacts: 0 }] });
    void other;
    expect(await t.mutation(internal.outreach.seedSample, { email: "owner@roof.example", name: "Oak Plaza LLC" })).toEqual({ done: true, organization: "owner@roof.example Co", contact: "Oak Plaza LLC" });
    const after = await read();
    const oak = after.rows.find((r) => r.name === "Oak Plaza LLC")!;
    expect(oak.person).toEqual({ name: "Mark Ellison", title: "Managing member", source: "tx-comptroller" });
    expect(oak.phones.map((p) => p.number)).toEqual(["4325550142", "4325550199"]);
    expect(oak.emails).toEqual([{ email: "mark.ellison@example.com", source: "tracerfy", verified: true }]);
    expect(oak.research?.answer).toMatch(/^Sample: Oak Plaza LLC/);
    expect(oak.note).toBe("Sample data to show the layout, not a real lookup.");
    expect(oak.enrichment).toMatchObject({
      person: { status: "found", source: "tx-comptroller", tries: [{ source: "tx-comptroller", outcome: "hit", note: "Mark Ellison, Managing member" }] },
      phone: { status: "found", source: "tracerfy", chargedCents: 200, tries: [{ source: "batchdata", outcome: "miss" }, { source: "tracerfy", outcome: "hit", note: "2 numbers" }] },
      email: { status: "found", source: "tracerfy" },
      research: { status: "found", source: "claude", chargedCents: 25 },
    });
    expect(after.coverage.phone).toEqual({ found: 1, total: 2, sources: 1 });
    expect(after.balanceCents).toBe(0);
    // Sent to Leads: the sample person, phone, email and note stay behind.
    const leadId = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: oak.id });
    const lead = (await t.run(async (ctx) => ctx.db.get(leadId)))!;
    expect([lead.name, lead.phone, lead.email]).toEqual(["Oak Plaza LLC", undefined, undefined]);
    expect(lead.notes).toContain(SAMPLE_LEFT_OUT);
    expect(lead.notes).not.toContain("Sample data to show the layout");
    await t.run(async (ctx) => ctx.db.delete(leadId));
    // Again: nothing changes.
    expect(await t.mutation(internal.outreach.seedSample, { email: "owner@roof.example", name: "Oak Plaza LLC" })).toEqual({ done: true, already: true, organization: "owner@roof.example Co", contact: "Oak Plaza LLC" });
    // Cleared: back to locked cells, nothing left behind.
    expect(await t.mutation(internal.outreach.seedSample, { email: "owner@roof.example", name: "Oak Plaza LLC", clear: true })).toEqual({ done: true, cleared: true, organization: "owner@roof.example Co", contact: "Oak Plaza LLC" });
    const cleared = (await read()).rows.find((r) => r.name === "Oak Plaza LLC")!;
    expect(cleared.enrichment).toEqual({ phone: { status: "locked" }, email: { status: "locked" }, person: { status: "locked" }, research: { status: "locked" } });
    expect([cleared.person, cleared.research, cleared.note]).toEqual([undefined, undefined, undefined]);
    expect([cleared.phones, cleared.emails]).toEqual([[], []]);
    // A real owner is never cleared.
    expect(await t.mutation(internal.outreach.seedSample, { email: "owner@roof.example", name: "Oak Plaza LLC", clear: true })).toEqual({ done: false, reason: "not a sample", organization: "owner@roof.example Co", contact: "Oak Plaza LLC" });
  });

  test("our own records come first: the home the mail goes to names the owner, the company's permits name a person with a phone, and the carrier confirms the line", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, [
      ...ROLL,
      // An LLC billed at a Midland home that a couple owns and lives in: they run it.
      parcel("20", { owner: "BENT TREE DEVELOPMENT LLC", companyOwned: true, ownerOccupied: false, useCode: "F1", siteAddress: "10008 W COUNTY RD 157", street: "COUNTY RD 157", marketValueCents: 96_800_000, mailing: { address: "4516 Bent Tree Trail", city: "Midland", state: "TX", zip: "79707" } }),
      parcel("21", { owner: "ELLISON MARK & SUE", siteAddress: "4516 BENT TREE TRL", street: "BENT TREE TRL", marketValueCents: 60_000_000, mailing: { address: "4516 BENT TREE TRL", city: "MIDLAND", state: "TX", zip: "79707" } }),
    ]);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const bentTree = (await read()).rows.find((r) => r.name === "Bent Tree Development LLC")!;
    const oak = (await read()).rows.find((r) => r.name === "Oak Plaza LLC")!;
    // A permit Oak Plaza pulled at its shopping center, with the applicant's details; the roofer on it is someone else's company.
    await t.run(async (ctx) => {
      await ctx.db.insert("permits", {
        source: "midland",
        permitNumber: "P-1",
        name: "Reroof",
        county: "Midland",
        city: "Midland",
        address: "12 Midkiff Rd",
        addressKey: addressKey("12 Midkiff Rd"),
        appliedAt: "2026-08-01",
        trades: ["roofing"],
        importedAt: "2026-08-02T00:00:00.000Z",
        contacts: [
          { role: "Applicant", company: "Oak Plaza, L.L.C.", person: "Dana Reyes", phone: "(432) 555-0100", email: "Dana@OakPlaza.com" },
          { role: "Contractor", company: "ACME ROOFING LLC", person: "Bob Roofer", phone: "432-555-9999" },
        ],
      });
      await ctx.db.patch(org, { walletBalanceCents: 500 });
    });
    for (const k of ["TX_COMPTROLLER_API_KEY", "COBALT_API_KEY", "BATCHDATA_API_KEY", "TRACERFY_API_KEY", "ENFORMION_AP_NAME", "HUNTER_API_KEY", "ZEROBOUNCE_API_KEY"]) vi.stubEnv(k, "");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "tok");
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        urls.push(url);
        expect((init?.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("AC123:tok").toString("base64")}`);
        return new Response(JSON.stringify({ valid: true, line_type_intelligence: { type: "mobile" }, caller_name: { caller_name: "REYES DANA", caller_type: "CONSUMER" } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [bentTree.id], fields: ["person"] });
    await legacyQueue(t, co, { organizationId: org, contactIds: [oak.id], fields: ["person", "phone", "email"] });
    await t.finishAllScheduledFunctions(() => {});
    const after = await read();
    const bt = after.rows.find((r) => r.id === bentTree.id)!;
    expect(bt.person).toEqual({ name: "Mark Ellison", title: "Owns the home the mail goes to", address: "4516 Bent Tree Trl, Midland, TX", source: "roll" });
    expect(bt.enrichment.person.tries).toEqual([
      { source: "roll", outcome: "hit", note: "Mark Ellison, Owns the home the mail goes to" },
      // Free, so still asked to confirm; nothing at the property to ask.
      { source: "permits", outcome: "skipped", note: "No permits at the property" },
      { source: "tx-comptroller", outcome: "skipped", note: "Not connected" },
      { source: "opensosdata", outcome: "skipped", note: "Not connected" },
      { source: "cobalt", outcome: "skipped", note: "Not connected" },
    ]);
    const oakNow = after.rows.find((r) => r.id === oak.id)!;
    expect(oakNow.person).toEqual({ name: "Dana Reyes", title: "Applicant on permit P-1", source: "permits" });
    // The applicant's number, confirmed live, mobile and in her name by the carrier, so her own line rather than the office's the permit implied; the roofer's number never appears.
    expect(oakNow.phones).toEqual([{ number: "4325550100", type: "mobile", line: "personal", verified: true, score: 100, source: "permits", name: "REYES DANA" }]);
    expect(oakNow.emails).toEqual([{ email: "dana@oakplaza.com", source: "permits" }]);
    expect(oakNow.enrichment.phone).toMatchObject({ status: "found", source: "permits", chargedCents: 200 });
    expect(oakNow.enrichment.phone.tries).toEqual([
      { source: "permits", outcome: "hit", note: "1 number" },
      { source: "batchdata", outcome: "skipped", note: "Not connected" },
      { source: "tracerfy", outcome: "skipped", note: "Not connected" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic-mobile", outcome: "skipped", note: "Not connected" },
      { source: "trestle", outcome: "skipped", note: "Not connected" },
      { source: "twilio", outcome: "hit", note: "1 of 1 live · 1 in the owner's name · 1 personal" },
      { source: "tracerfy-dnc", outcome: "skipped", note: "Not connected" },
    ]);
    expect(oakNow.enrichment.person.tries[0]).toEqual({ source: "roll", outcome: "skipped", note: "The mail goes to Dallas, off the roll" });
    expect(oakNow.enrichment.person.tries[1]).toEqual({ source: "permits", outcome: "hit", note: "Dana Reyes, Applicant on permit P-1" });
    expect(urls).toEqual(["https://lookups.twilio.com/v2/PhoneNumbers/%2B14325550100?Fields=line_type_intelligence,caller_name"]);
    expect(after.balanceCents).toBe(300);
    await t.run(async (ctx) => {
      const stats = (await ctx.db.query("dataSourceStats").collect()).map((s) => [s.source, s.field, s.attempts, s.hits]).sort();
      expect(stats).toEqual([
        ["permits", "email", 1, 1],
        ["permits", "person", 1, 1],
        ["permits", "phone", 1, 1],
        ["roll", "person", 1, 1],
        ["twilio", "phone", 1, 1],
      ]);
    });
  });

  test("the realtors list: licensed agents and brokers with no property, the person free from the license, and lookups that work from the name and brokerage", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await t.run(async (ctx) => {
      const stamp = "2026-11-08T06:55:00.000Z";
      const holder = (licenseNumber: string, type: "agent" | "broker" | "brokerage", name: string, over: Record<string, unknown> = {}) =>
        ctx.db.insert("realtors", { county: "Midland", licenseNumber, type, name, expiresAt: "2027-09-30", supervisor: false, importedAt: stamp, seenAt: stamp, ...over });
      await holder("700001", "agent", "ELENA MARIE RIVERA", { first: "ELENA", last: "RIVERA", licensedAt: "2016-03-14", brokerage: { licenseNumber: "601430-BB", name: "FATHOM REALTY, LLC", type: "brokerage" }, brokerageSince: "2021-03-01" });
      await holder("700002", "agent", "SAM LEE", { first: "SAM", last: "LEE", licensedAt: "2024-01-10", brokerage: { licenseNumber: "516832-B", name: "TERRY LANCE MARKER", type: "broker" } });
      await holder("516832-B", "broker", "TERRY LANCE MARKER", { first: "TERRY", last: "MARKER", licensedAt: "1989-08-07", supervisor: true });
      await holder("601430-BB", "brokerage", "FATHOM REALTY, LLC");
    });
    // Eleven owners and offices from the roll, and three people on the realtor list; the brokerage company is nobody's row.
    expect(await rebuild(t)).toEqual({ fetched: 19, added: 14, updated: 0 });
    await t.run(async (ctx) => {
      const realtors = (await ctx.db.query("owners").collect()).filter((o) => o.kind === "realtor");
      expect(realtors.map((o) => [o.name, o.brokerage, o.license?.sponsors]).sort()).toEqual([["Elena Rivera", "Fathom Realty, LLC", undefined], ["Sam Lee", "Terry Lance Marker", undefined], ["Terry Marker", undefined, 1]]);
      expect((await ctx.db.query("permitSources").withIndex("by_source", (q) => q.eq("source", "midland-owners")).unique())!.facetCounts).toMatchObject({ realtor: 3 });
    });
    const co = await proCompany(t);
    const org = co.organizationId;
    // Sponsoring brokers first, then the longest licensed.
    const preview = await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "realtor" }) });
    expect(preview.rows.map((r) => [r.name, r.company, r.property, r.properties, r.why])).toEqual([
      ["Terry Marker", undefined, undefined, 0, "Broker, licensed since 1989; sponsors 1 agent; license through Sep 2027"],
      ["Elena Rivera", "Fathom Realty, LLC", undefined, 0, "Sales agent with Fathom Realty, LLC since Mar 2021, licensed since 2016; license through Sep 2027"],
      ["Sam Lee", "Terry Lance Marker", undefined, 0, "Sales agent with Terry Lance Marker, licensed since 2024; license through Sep 2027"],
    ]);
    const { listId } = await co.as.mutation(api.outreach.create, { organizationId: org, definition: definitionFromArgs({ who: "realtor" }) });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org, listId });
    const elena = (await read()).rows.find((r) => r.name === "Elena Rivera")!;
    // The person is the row, from the license, free; nothing to show for a property or its signals.
    expect(elena).toMatchObject({ company: "Fathom Realty, LLC", properties: 0, mailing: { city: "Midland", state: "TX" }, signals: [], kinds: ["realtor"] });
    expect(elena.property).toBeUndefined();
    expect(elena.person).toEqual({ name: "Elena Rivera", title: "Sales agent, TREC license 700001", source: "trec" });
    expect(elena.enrichment).toMatchObject({ person: { status: "found", source: "trec" }, phone: { status: "locked" }, email: { status: "locked" } });
    // A lookup: the sources that trace from a property address stand aside; Hunter finds her work email from her name and the brokerage, and the mobile finder turns that into her cell.
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    for (const k of ["TX_COMPTROLLER_API_KEY", "COBALT_API_KEY", "ENFORMION_AP_NAME", "ZEROBOUNCE_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"]) vi.stubEnv(k, "");
    vi.stubEnv("BATCHDATA_API_KEY", "bd");
    vi.stubEnv("TRACERFY_API_KEY", "tf");
    vi.stubEnv("HUNTER_API_KEY", "hk");
    vi.stubEnv("LEADMAGIC_API_KEY", "lm");
    vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
    vi.stubEnv("OUTREACH_FREE_DISCOVERY", "off");
    vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ hunter: 20_000, "leadmagic-mobile": 100_000 }));
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(url);
      if (url.includes("hunter.io")) return new Response(JSON.stringify({ data: { email: "elena@fathomrealty.com", verification: { status: "valid" } } }), { status: 200 });
      if (url.includes("mobile-finder")) {
        expect(JSON.parse(init!.body as string)).toEqual({ work_email: "elena@fathomrealty.com" });
        return new Response(JSON.stringify({ mobile_number: "+1 432-555-0700", credits_consumed: 5, message: "Mobile number found." }), { status: 200 });
      }
      throw new Error(`unexpected call: ${url}`);
    }));
    await co.as.mutation(api.outreach.enrich, { organizationId: org, listId, contactIds: [elena.id], fields: ["phone", "email"],
      providerBudget: { runKey: "brokerage", capCents: 14 } });
    await t.finishAllScheduledFunctions(() => {});
    const batchId = await t.run(async ctx => (await ctx.db.query("outreachDncBatches").unique())!._id);
    expect(await t.mutation(internal.outreachDnc.claim, { batchId })).toEqual(["4325550700"]);
    await t.mutation(internal.outreachDnc.complete, { batchId, results: [{ number: "4325550700", dnc: false, litigator: false }] });
    await t.finishAllScheduledFunctions(() => {});
    expect(await co.as.query(api.outreachCosts.latest, { organizationId: org, listId }))
      .toMatchObject({ usedMicros: 140_000, walletCents: 100, blocked: 0 });
    const after = (await read()).rows.find((r) => r.id === elena.id)!;
    expect(after.enrichment.phone.tries).toEqual([
      { source: "permits", outcome: "skipped", note: "No permits at the property" },
      { source: "batchdata", outcome: "skipped", note: "No property address on file" },
      { source: "tracerfy", outcome: "skipped", note: "No property address on file" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic-mobile", outcome: "hit", note: "1 number" },
      { source: "trestle", outcome: "skipped", note: "Not connected" },
      { source: "twilio", outcome: "skipped", note: "Not connected" },
      { source: "tracerfy-dnc", outcome: "hit", note: "Bulk Do Not Call screening · 1 of 1 clear" },
    ]);
    // Her own cell, $1, clear to call; the line checkers weren't connected to say more.
    expect(after.phones).toEqual([{ number: "4325550700", dnc: false, litigator: false, type: "mobile", line: "personal", source: "leadmagic-mobile" }]);
    expect(after.enrichment.phone).toMatchObject({ status: "found", source: "leadmagic-mobile", chargedCents: 100 });
    expect((await read()).balanceCents).toBe(400);
    expect(after.emails).toEqual([{ email: "elena@fathomrealty.com", source: "hunter", verified: true }]);
    expect(after.enrichment.email).toMatchObject({ status: "found", source: "hunter" });
    expect(urls.filter((u) => u.includes("hunter.io"))).toEqual(["https://api.hunter.io/v2/email-finder?company=Fathom%20Realty%2C%20LLC&first_name=Elena&last_name=Rivera&api_key=hk"]);
    // Sent to Leads: her name, the brokerage as the company, the cell and the email, no address.
    const leadId = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: elena.id });
    const lead = (await t.run(async (ctx) => ctx.db.get(leadId)))!;
    expect([lead.name, lead.company, lead.phone, lead.email, lead.address]).toEqual(["Elena Rivera", "Fathom Realty, LLC", "4325550700", "elena@fathomrealty.com", undefined]);
    expect(guessDefinition("realtors who can send me work")?.definition).toEqual({ county: "Midland", who: "realtor" });
  });

  test("a mobile from an email: the work email found first, LeadMagic's finder keys off it, the carrier says it's hers, and the row shows a personal mobile for $2 (a company)", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    const { listId } = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const oak = (await read()).rows.find((r) => r.name === "Oak Plaza LLC")!;
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 500 }));
    // The skip trace is connected but has nothing; Hunter has her work email; LeadMagic's finder has her cell; the carrier knows whose it is.
    for (const k of ["TX_COMPTROLLER_API_KEY", "COBALT_API_KEY", "ENFORMION_AP_NAME", "ZEROBOUNCE_API_KEY", "TRESTLE_API_KEY"]) vi.stubEnv(k, "");
    vi.stubEnv("OUTREACH_SIMULATE", "off");
    vi.stubEnv("BATCHDATA_API_KEY", "bd");
    vi.stubEnv("TRACERFY_API_KEY", "tf");
    vi.stubEnv("HUNTER_API_KEY", "hk");
    vi.stubEnv("LEADMAGIC_API_KEY", "lm");
    vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
    vi.stubEnv("OUTREACH_FREE_DISCOVERY", "off");
    vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({
      batchdata: 50_000, hunter: 20_000, "leadmagic-mobile": 100_000, twilio: 10_000,
    }));
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "tok");
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
        if (url.includes("batchdata")) return (calls.push("batchdata"), json({ results: { persons: [] } }));
        if (url.includes("/trace/lookup/")) return (calls.push("tracerfy"), json({ hit: false, credits_deducted: 0, persons: [] }));
        if (url.includes("hunter.io")) return (calls.push("hunter"), json({ data: { email: "dana@oakplaza.com", verification: { status: "valid" } } }));
        if (url.includes("mobile-finder")) return (calls.push(`mobile:${JSON.stringify(JSON.parse(init!.body as string))}`), json({ mobile_number: "+1 (432) 555-0142", credits_consumed: 5, message: "Mobile number found." }));
        if (url.includes("email-finder")) return (calls.push("leadmagic"), json({ email: null, status: null }));
        if (url.includes("lookups.twilio.com")) return (calls.push("twilio"), json({ valid: true, line_type_intelligence: { type: "mobile" }, caller_name: { caller_name: "REYES DANA", caller_type: "CONSUMER" } }));
        throw new Error(`unexpected call: ${url}`);
      }),
    );
    // The person is already known: the email and phone steps alone.
    await t.run(async (ctx) => ctx.db.patch(oak.id, { person: { name: "Dana Reyes", title: "Manager", source: "tx-comptroller" }, enrichment: { ...oak.enrichment, person: { status: "found", at: new Date(NOW).toISOString(), source: "tx-comptroller" } } }));
    // A recent clear screening avoids a second paid check before publishing the mobile.
    await t.run(ctx => ctx.db.insert("outreachDncResults", { organizationId: org, results: [
      { number: "4325550142", dnc: false, litigator: false },
    ] }));
    await co.as.mutation(api.outreach.enrich, { organizationId: org, listId, contactIds: [oak.id], fields: ["phone", "email"],
      providerBudget: { runKey: "company", capCents: 30 } });
    await t.finishAllScheduledFunctions(() => {});
    const batchId = await t.run(async ctx => (await ctx.db.query("outreachDncBatches").unique())!._id);
    await t.action(internal.outreachDnc.submit, { batchId });
    await t.finishAllScheduledFunctions(() => {});
    expect(await co.as.query(api.outreachCosts.latest, { organizationId: org, listId }))
      .toMatchObject({ usedMicros: 280_000, walletCents: 200, blocked: 0 });
    const now = (await read()).rows.find((r) => r.id === oak.id)!;
    // The email came first so the finder had it to work from; the carrier was asked about the one number.
    expect(calls).toEqual(["batchdata", "tracerfy", "hunter", 'mobile:{"work_email":"dana@oakplaza.com"}', "twilio"]);
    expect(now.emails).toEqual([{ email: "dana@oakplaza.com", source: "hunter", verified: true }]);
    expect(now.phones).toEqual([{ number: "4325550142", dnc: false, litigator: false, type: "mobile", line: "personal", verified: true, score: 100, name: "REYES DANA", source: "leadmagic-mobile" }]);
    expect(now.enrichment.phone).toMatchObject({ status: "found", source: "leadmagic-mobile", chargedCents: 200 });
    expect(now.enrichment.phone.tries).toEqual([
      { source: "permits", outcome: "skipped", note: "No permits at the property" },
      { source: "batchdata", outcome: "miss", note: "No match" },
      { source: "tracerfy", outcome: "miss", note: "No match" },
      { source: "enformion", outcome: "skipped", note: "Not connected" },
      { source: "leadmagic-mobile", outcome: "hit", note: "1 number" },
      { source: "trestle", outcome: "skipped", note: "Not connected" },
      { source: "twilio", outcome: "hit", note: "1 of 1 live · 1 in the owner's name · 1 personal" },
      { source: "tracerfy-dnc", outcome: "hit", note: "Bulk Do Not Call screening · 1 of 1 clear" },
    ]);
    expect(now.enrichment.email).toMatchObject({ status: "found", source: "hunter" });
    expect((await read()).balanceCents).toBe(300);
    // The ledger on the Sources page: the finder's one try, one hit, the dollar.
    const ops = await signUp(t, "ops@webb.example", { role: "staff" });
    const stack = await ops.as.query(api.outreach.sources, { organizationId: org });
    expect(stack.find((s) => s.name === "leadmagic-mobile")).toMatchObject({ connected: true, stats: [{ field: "phone", attempts: 1, hits: 1, chargedCents: 200 }] });
  });

  test("research reads the web about an owner through Claude: an answer with sources for 25¢, nothing found free", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org });
    const first = await read();
    expect(first).toMatchObject({ researchCents: 25, researchQuestion: expect.stringContaining("planned construction") });
    expect(first.coverage.research).toEqual({ found: 0, total: 2, sources: 0 });
    const oak = first.rows.find((r) => r.name === "Oak Plaza LLC")!;
    const cityHall = first.rows.find((r) => r.name === "City Of Midland")!;
    expect(oak.enrichment.research).toEqual({ status: "locked" });

    // No balance: refused, and the note says what the money is for.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["research"] })).rejects.toThrow(/\$0\.25 needed for 1 research answer/);
    await t.run(async (ctx) => ctx.db.patch(org, { walletBalanceCents: 100 }));
    // No key: a failed cell that says so, free.
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["research"] });
    await t.finishAllScheduledFunctions(() => {});
    expect((await read()).rows.find((r) => r.id === oak.id)!.enrichment.research).toMatchObject({ status: "failed", error: expect.stringContaining("ANTHROPIC_API_KEY") });

    // With the key: Claude searches, answers in a few sentences, and cites two pages; the city gets "nothing found".
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const asks: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
        asks.push(body);
        const text = (body.messages as Array<{ content: string }>)[0].content;
        const content = text.includes("Oak Plaza LLC")
          ? [
              { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "Oak Plaza LLC Midland" } },
              { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: "https://example.com/oak", title: "Oak Plaza" }] },
              { type: "text", text: "Oak Plaza LLC owns the shopping center at 12 Midkiff Rd, run by manager Dana Reyes.", citations: [{ type: "web_search_result_location", url: "https://example.com/oak", title: "Oak Plaza Shopping Center", cited_text: "..." }] },
              { type: "text", text: " A permit for a facade renovation was filed in September 2026.", citations: [{ type: "web_search_result_location", url: "https://permits.example.com/123", title: "Permit 123" }, { type: "web_search_result_location", url: "https://example.com/oak", title: "Oak Plaza Shopping Center" }] },
            ]
          : [{ type: "text", text: "NOTHING FOUND. Searched the city's name with the address; only the roll itself came up." }];
        return new Response(JSON.stringify({ content, stop_reason: "end_turn" }), { status: 200 });
      }),
    );
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id, cityHall.id], fields: ["research"], question: "Any renovation planned?" })).resolves.toMatchObject({ queued: 2, costCents: 50 });
    expect((await read()).rows.find((r) => r.id === oak.id)!.enrichment.research).toMatchObject({ status: "running" });
    await t.finishAllScheduledFunctions(() => {});
    const after = await read();
    const oakNow = after.rows.find((r) => r.id === oak.id)!;
    expect(oakNow.enrichment.research).toMatchObject({ status: "found", source: "claude", chargedCents: 25, tries: [{ source: "claude", outcome: "hit", note: "2 pages read" }] });
    expect(oakNow.research).toEqual({
      question: "Any renovation planned?",
      answer: "Oak Plaza LLC owns the shopping center at 12 Midkiff Rd, run by manager Dana Reyes. A permit for a facade renovation was filed in September 2026.",
      sources: [
        { title: "Oak Plaza Shopping Center", url: "https://example.com/oak" },
        { title: "Permit 123", url: "https://permits.example.com/123" },
      ],
      at: new Date(NOW).toISOString(),
    });
    const cityNow = after.rows.find((r) => r.id === cityHall.id)!;
    expect(cityNow.enrichment.research).toMatchObject({ status: "none", source: "claude", tries: [{ source: "claude", outcome: "miss", note: "Nothing specific on this owner" }] });
    expect(cityNow.research).toBeUndefined();
    expect(after.balanceCents).toBe(75);
    expect(after.coverage.research).toEqual({ found: 1, total: 2, sources: 1 });
    // Claude was asked with web search, at low effort, the question and the owner's roll facts in the message.
    expect(asks).toHaveLength(2);
    expect(asks[0]).toMatchObject({ model: "claude-opus-5-5", output_config: { effort: "low" }, tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }] });
    const oakAsk = asks.find((a) => (a.messages as Array<{ content: string }>)[0].content.includes("Oak Plaza LLC"))!;
    expect((oakAsk.messages as Array<{ content: string }>)[0].content).toContain("Property: 12 Midkiff Rd, Midland, TX");
    expect((oakAsk.messages as Array<{ content: string }>)[0].content).toContain("Question: Any renovation planned?");
    await t.run(async (ctx) => {
      const charges = (await ctx.db.query("walletTransactions").collect()).map((c) => [c.type, c.amountCents, c.note]);
      expect(charges).toEqual([["unlock", -25, "Research on Oak Plaza LLC"]]);
      const stats = (await ctx.db.query("dataSourceStats").collect()).map((s) => [s.source, s.field, s.attempts, s.hits, s.chargedCents]).sort();
      expect(stats).toEqual([["claude", "research", 2, 1, 25]]);
    });
    // Answered rows aren't asked again.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [oak.id], fields: ["research"] })).resolves.toMatchObject({ queued: 0, costCents: 0 });
  });

  test("a contact unlocked before per-field cells gets its cells on deploy", async () => {
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const id = await t.run(async (ctx) => {
      const [user] = await ctx.db.query("users").collect();
      const parcelId = await ctx.db.insert("parcels", { county: "Midland", cadId: "R-9", useCode: "F1", siteAddress: "12 MIDKIFF RD", addressKey: "12 MIDKIFF RD", looseKey: "12 MIDKIFF", owner: "OAK PLAZA LLC", mailing: {}, ownerOccupied: false, companyOwned: true, importedAt: "2026-11-01T00:00:00.000Z" });
      return await ctx.db.insert("outreachContacts", {
        organizationId: org,
        key: "OAK PLAZA LLC|1 MAIN ST|75201",
        name: "Oak Plaza LLC",
        company: "Oak Plaza LLC",
        mailing: { address: "1 MAIN ST", zip: "75201" },
        property: { parcelId, address: "12 Midkiff Rd", useCode: "F1", valueCents: 300_000_000 },
        properties: 1,
        totalValueCents: 300_000_000,
        why: "Commercial building worth $3M",
        kinds: ["commercial"],
        listIds: [],
        status: "new",
        phones: [{ number: "4325550100", type: "mobile", source: "batchdata" }],
        emails: [],
        unlock: { status: "found", at: "2026-11-05T15:01:00.000Z", requestedBy: user._id, vendor: "batchdata", chargedCents: 100 },
        createdAt: "2026-11-05T15:00:00.000Z",
      });
    });
    // Read as cells before the migration, and the same after it.
    const before = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows[0];
    expect(before.enrichment).toMatchObject({ phone: { status: "found", source: "batchdata", chargedCents: 100 }, email: { status: "none" }, person: { status: "locked" } });
    expect(await t.mutation(internal.outreach.migrateUnlocks, {})).toEqual({ moved: 1 });
    const after = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows[0];
    expect(after.enrichment).toEqual(before.enrichment);
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(id))!;
      expect(c.unlock).toBeUndefined();
      expect(c.enrichment?.phone.status).toBe("found");
    });
    expect(await t.mutation(internal.outreach.migrateUnlocks, {})).toEqual({ moved: 0 });
  });

  test("the records lists: violations by what they call for, stalled permits, contractors with their permits' contacts free, and long-held homes", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    // One more home, held since 2001; and a landlord with three storefronts on Wadley.
    const storefront = (id: string, cents: number) => parcel(id, { owner: "WADLEY SQUARE PARTNERS LP", companyOwned: true, ownerOccupied: false, useCode: "F1", siteAddress: `${id} WADLEY AV`, street: "WADLEY AV", marketValueCents: cents, mailing: { address: "9 OAK ST", city: "MIDLAND", state: "TX", zip: "79705" } });
    const ids = await addParcels(t, [...ROLL, parcel("20", { owner: "HALE DOROTHY", deedDate: "2001-05-10", marketValueCents: 25_000_000 }), storefront("30", 80_000_000), storefront("31", 60_000_000), storefront("32", 40_000_000)]);
    await t.run(async (ctx) => {
      const stamp = "2026-11-01T07:20:00.000Z";
      // The city's records: a deteriorated structure on one of Nuka Hiva's homes (newest first on the row), weeds on another, a stalled pool permit at Oak Plaza, and an old case that no longer counts.
      await ctx.db.insert("signals", { county: "Midland", parcelId: ids["4"], address: "4 SPRUCE AV", kind: "code_violation", detail: "Deteriorated Structure", caseNumber: "C-1", date: "2026-09-01T12:00:00.000Z", sourceId: "code:1", importedAt: stamp });
      await ctx.db.insert("signals", { county: "Midland", parcelId: ids["6"], address: "6 ELM ST", kind: "code_violation", detail: "High Weeds", caseNumber: "C-2", date: "2026-06-01T12:00:00.000Z", sourceId: "code:2", importedAt: stamp });
      await ctx.db.insert("signals", { county: "Midland", parcelId: ids["12"], address: "12 MIDKIFF RD", kind: "stalled_permit", detail: "Pool: Expired - after 6 month", status: "Expired - after 6 month", date: "2026-08-15T12:00:00.000Z", sourceId: "permit:P-9", importedAt: stamp });
      await ctx.db.insert("signals", { county: "Midland", parcelId: ids["2"], address: "2 SPRUCE AV", kind: "code_violation", detail: "Deteriorated Structure", date: "2023-01-01T12:00:00.000Z", sourceId: "code:old", importedAt: stamp });
      // The permits: a roofer on three jobs (one older than the window), with its own people on them; a builder whose job is off the roll.
      const permit = (n: string, appliedAt: string, address: string, over: Record<string, unknown> = {}) =>
        ctx.db.insert("permits", { source: "midland", permitNumber: n, name: "Residential - Building", workClass: "Alteration & Repair", county: "Midland", city: "Midland", appliedAt, address, addressKey: addressKey(address), trades: ["roofing"], residential: true, importedAt: stamp, ...over });
      const roofer = [
        { role: "Contractor", company: "West Texas Roofing, LLC", person: "Ray Soto", phone: "(432) 555-0123", email: "Ray@WTRoofing.com" },
        { role: "Owner", company: "Oak Plaza LLC", person: "Dana Reyes", phone: "432-555-0100" },
      ];
      await permit("P-1", "2026-10-01T15:00:00.000Z", "12 MIDKIFF RD", { builder: "WEST TEXAS ROOFING LLC", valuationCents: 1_800_000, contacts: roofer });
      await permit("P-2", "2026-09-10T15:00:00.000Z", "1 SPRUCE AV", { builder: "West Texas Roofing, LLC", valuationCents: 1_200_000, residential: false, trades: ["roofing", "general-construction"], contacts: [{ role: "Contractor", company: "West Texas Roofing LLC", person: "Ray Soto", phone: "4325550123" }, { role: "Applicant", company: "West Texas Roofing LLC", person: "Ana Soto", email: "ana@wtroofing.com" }, { role: "Architect", company: "Parkhill Inc", person: "Lee Ortiz", phone: "(432) 555-0199", email: "LOrtiz@Parkhill.com" }] });
      // A second commercial job the same architect applied for, with a different builder; the owner is on it too.
      await permit("P-5", "2026-10-05T15:00:00.000Z", "12 MIDKIFF RD", { builder: "GHOST BUILDERS INC", valuationCents: 5_000_000, residential: false, trades: ["general-construction"], contacts: [{ role: "Applicant", company: "Parkhill", person: "Lee Ortiz", phone: "432-555-0199" }, { role: "Owner", company: "Oak Plaza LLC", person: "Dana Reyes" }] });
      await permit("P-3", "2026-01-10T15:00:00.000Z", "2 SPRUCE AV", { builder: "WEST TEXAS ROOFING LLC", valuationCents: 9_000_000 });
      await permit("P-4", "2026-10-20T15:00:00.000Z", "999 NOWHERE LN", { builder: "GHOST BUILDERS INC", trades: ["general-construction"] });
      // The tenants, from three sources: a certificate of occupancy for a boutique in one of Wadley Square's storefronts; a dentist's build-out permit in another, with the dentist as its "owner"; and the state's sales-tax permits, one for the boutique again and one for a taqueria the city's records never named.
      await permit("CO-1", "2026-10-15T15:00:00.000Z", "30 WADLEY AV", { name: "Certificate of Occupancy", workClass: "Certificate of Occupancy", detail: "Blue Door Boutique", trades: [], residential: false });
      await permit("P-7", "2026-10-25T15:00:00.000Z", "32 WADLEY AV", { name: "Commercial - Building", workClass: "Alteration & Repair", trades: ["general-construction"], residential: false, valuationCents: 12_000_000, contacts: [{ role: "Owner", company: "Desert Dental PLLC", person: "Kim Pham", phone: "432-555-0155" }] });
      const outlet = (taxpayerNumber: string, name: string, address: string, at: string, over: Record<string, unknown> = {}) =>
        ctx.db.insert("outlets", { county: "Midland", taxpayerNumber, outletNumber: "1", name, address, addressKey: addressKey(address), city: "MIDLAND", at, importedAt: stamp, seenAt: stamp, ...over });
      await outlet("1", "BLUE DOOR BOUTIQUE", "30 WADLEY AV", "2026-10-20T00:00:00.000Z", { taxpayer: "RIVERA ELENA", naics: "448120", mailing: { address: "PO BOX 9", city: "MIDLAND", state: "TX", zip: "79702" } });
      await outlet("2", "TACO LOCO LLC", "31 WADLEY AV", "2026-09-01T00:00:00.000Z", { taxpayer: "TACO LOCO LLC", naics: "722511" });
      // A business run from a home, and one that has sold here for years: neither is a tenant moving in.
      await outlet("3", "HOME BAKES", "4 SPRUCE AV", "2026-10-01T00:00:00.000Z");
      await outlet("4", "OLD RELIABLE TIRES", "13 SPRUCE AV", "2019-03-01T00:00:00.000Z");
    });
    expect(await rebuild(t)).toEqual({ fetched: 23, added: 19, updated: 0, error: undefined });
    await t.run(async (ctx) => {
      const owners = await ctx.db.query("owners").collect();
      const facetsOfName = async (name: string) => {
        const o = owners.find((x) => x.name === name)!;
        return (await ctx.db.query("ownerFacets").withIndex("by_owner", (q) => q.eq("ownerId", o._id)).collect()).map((f) => f.facet).sort();
      };
      // Nuka Hiva's two cases ride on its row, newest first, with what they call for; the row's property is the newest case's home.
      const nuka = owners.find((o) => o.name === "Nuka Hiva LLC")!;
      expect(nuka.signals!.map((s) => [s.detail, s.date.slice(0, 10)])).toEqual([["Deteriorated Structure", "2026-09-01"], ["High Weeds", "2026-06-01"]]);
      expect(nuka.trades).toEqual(["general-construction", "roofing", "outdoor-construction"]);
      expect(nuka.tops.signal!.address).toBe("4 SPRUCE AV");
      expect(await facetsOfName("Nuka Hiva LLC")).toEqual(["investor", "violation"]);
      expect(await facetsOfName("Oak Plaza LLC")).toEqual(["buyer", "commercial", "investor", "stalled"]);
      // A case from three years back puts nobody on the list.
      expect(await facetsOfName("Reyes Samuel")).toEqual(["buyer", "homeowner"]);
      expect(await facetsOfName("Hale Dorothy")).toEqual(["homeowner", "long_owned"]);
      // The roofer: two permits in the window (the January one is out), both spellings as one, its own people only, no property off the roll.
      const roofer = owners.find((o) => o.kind === "contractor")!;
      expect(roofer).toMatchObject({ name: "West Texas Roofing LLC", company: true, parcels: 2, residential: 1, commercial: 1, totalValueCents: 3_000_000, trades: ["general-construction", "roofing"], latestAt: "2026-10-01T15:00:00.000Z" });
      expect(roofer.contacts).toEqual([
        { role: "Contractor", person: "Ray Soto", phone: "4325550123", email: "ray@wtroofing.com" },
        { role: "Applicant", person: "Ana Soto", email: "ana@wtroofing.com" },
      ]);
      expect(roofer.tops.all.address).toBe("12 MIDKIFF RD");
      // Ghost Builders' first job is off the roll, its second is on it: a row from the second alone.
      expect(owners.filter((o) => o.kind === "contractor").map((o) => [o.name, o.parcels, o.tops.all.address])).toEqual([["West Texas Roofing LLC", 2, "12 MIDKIFF RD"], ["Ghost Builders INC", 2, "12 MIDKIFF RD"]]);
      expect(await facetsOfName("West Texas Roofing LLC")).toEqual(["contractor"]);
      // The architect: two commercial permits under two spellings, one row, her own contacts only, the property from her newest permit.
      const architect = owners.find((o) => o.kind === "designer")!;
      expect(architect).toMatchObject({ name: "Parkhill", company: true, parcels: 2, commercial: 2, totalValueCents: 6_200_000, trades: ["general-construction", "roofing"], latestAt: "2026-10-05T15:00:00.000Z" });
      expect(architect.contacts).toEqual([{ role: "Architect", person: "Lee Ortiz", phone: "4325550199", email: "lortiz@parkhill.com" }]);
      expect(architect.tops.all.address).toBe("12 MIDKIFF RD");
      expect(await facetsOfName("Parkhill")).toEqual(["designer"]);
      // Three storefronts: a portfolio owner as well as an investor and a commercial owner; the city with four is not.
      expect(await facetsOfName("Wadley Square Partners LP")).toEqual(["commercial", "investor", "portfolio"]);
      expect(await facetsOfName("City Of Midland")).toEqual(["commercial"]);
      // The tenants: the boutique once, from both sources; the dentist off its permit; the taqueria off its sales-tax permit. Oak Plaza, the "owner" on its own center's permit, is the landlord, not a tenant.
      expect(owners.filter((o) => o.kind === "occupant").map((o) => [o.name, o.tops.all.address, o.sources, o.latestAt?.slice(0, 10)])).toEqual([
        ["Blue Door Boutique", "30 WADLEY AV", ["occupancy", "outlet"], "2026-10-20"],
        ["Desert Dental PLLC", "32 WADLEY AV", ["permit"], "2026-10-25"],
        ["Taco Loco LLC", "31 WADLEY AV", ["outlet"], "2026-09-01"],
      ]);
      expect(await facetsOfName("Blue Door Boutique")).toEqual(["occupant"]);
    });

    const co = await proCompany(t);
    const org = co.organizationId;
    const pull = async (definition: Parameters<typeof definitionFromArgs>[0]) => {
      const r = await co.as.mutation(api.outreach.create, { organizationId: org, definition: definitionFromArgs(definition) });
      const rows = (await co.as.query(api.outreach.contacts, { organizationId: org, listId: r.listId })).rows;
      return { ...r, rows };
    };
    // Every violation, newest first; then only the ones a roofer can fix.
    const violations = await pull({ who: "violation" });
    expect(violations.rows.map((r) => [r.name, r.property.address, r.why])).toEqual([["Nuka Hiva LLC", "4 Spruce Av", "Code violation Sep 2026: Deteriorated Structure; 2 records since Jun 2026"]]);
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "violation", trades: ["roofing"] }) })).toMatchObject({ count: 1, total: 1 });
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "violation", trades: ["plumbing"] }) })).toMatchObject({ count: 0, total: 0 });
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "violation", within_days: 30 }) })).toMatchObject({ count: 0, total: 0 });
    const stalled = await pull({ who: "stalled" });
    expect(stalled.rows.map((r) => [r.name, r.why])).toEqual([["Oak Plaza LLC", "Permit stalled Aug 2026: Pool, Expired - after 6 month"]]);
    // Long-held homes: the default twenty years; a shorter ask reads the homeowner facet instead.
    const held = await pull({ who: "long_owned" });
    expect(held.rows.map((r) => [r.name, r.why])).toEqual([["Hale Dorothy", "Owner-occupied since May 2001, home worth $250K"]]);
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "long_owned", owned_for_years: 5 }) })).toMatchObject({ count: 2, total: 2 });
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "long_owned", owned_for_years: 10 }) })).toMatchObject({ count: 1, total: 1 });
    // Contractors: the permits' own people come along as found cells, free, so the row can be called without a lookup.
    const contractors = await pull({ who: "contractor", trades: ["roofing"] });
    expect(contractors.rows).toHaveLength(1);
    const roofer = contractors.rows[0];
    expect(roofer).toMatchObject({ name: "West Texas Roofing LLC", company: "West Texas Roofing LLC", properties: 2, why: "Pulled 2 permits in the last 180 days (1 residential, 1 commercial), $30,000 of work; General Construction, Roofing" });
    expect(roofer.person).toEqual({ name: "Ray Soto", title: "Contractor on a permit", source: "permits" });
    expect(roofer.phones).toEqual([{ number: "4325550123", type: "unknown", source: "permits" }]);
    expect(roofer.emails).toEqual([{ email: "ray@wtroofing.com", source: "permits" }, { email: "ana@wtroofing.com", source: "permits" }]);
    expect(roofer.enrichment).toMatchObject({ person: { status: "found", source: "permits" }, phone: { status: "found", source: "permits", chargedCents: 0 }, email: { status: "found", source: "permits" }, research: { status: "locked" } });
    // Already found: a lookup has nothing to run, and nothing to charge.
    await expect(co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [roofer.id] })).resolves.toMatchObject({ queued: 0, costCents: 0 });
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "contractor", min_parcels: 3 }) })).toMatchObject({ count: 0, total: 0 });
    // Sent to Leads, the permit's phone goes along.
    const leadId = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: roofer.id });
    expect(await t.run(async (ctx) => ctx.db.get(leadId))).toMatchObject({ name: "Ray Soto", company: "West Texas Roofing LLC", phone: "4325550123", email: "ray@wtroofing.com" });
    // Upstream of the work: the landlord with several buildings, and the architect, with her number off the permit.
    const landlords = await pull({ who: "portfolio", min_parcels: 3 });
    expect(landlords.rows.map((r) => [r.name, r.property.address, r.properties, r.why])).toEqual([["Wadley Square Partners LP", "30 Wadley Av", 3, "Owns 3 commercial buildings, the biggest worth $800K"]]);
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "portfolio", min_parcels: 4 }) })).toMatchObject({ count: 0, total: 0 });
    const architects = await pull({ who: "designer" });
    expect(architects.rows.map((r) => [r.name, r.why])).toEqual([["Parkhill", "Applied for 2 commercial permits in the last 180 days, $62,000 of work; General Construction, Roofing"]]);
    expect(architects.rows[0]).toMatchObject({ person: { name: "Lee Ortiz", title: "Architect on a permit", source: "permits" }, phones: [{ number: "4325550199", source: "permits" }], emails: [{ email: "lortiz@parkhill.com", source: "permits" }], enrichment: { phone: { status: "found", chargedCents: 0 } } });
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "designer", trades: ["plumbing"] }) })).toMatchObject({ count: 0, total: 0 });
    // The tenants, newest arrival first on the preview, each with what its sources gave: the dentist's own phone off the permit, the person behind the boutique's sales-tax permit, the taqueria with its kind of business.
    const arrivals = await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "occupant" }) });
    expect(arrivals.rows.map((r) => [r.name, r.property.address, r.why])).toEqual([
      ["Desert Dental PLLC", "32 Wadley Av", "Moved into 32 Wadley Av Oct 2026, a space they don't own (named on a permit)"],
      ["Blue Door Boutique", "30 Wadley Av", "Moved into 30 Wadley Av Oct 2026, a space they don't own (certificate of occupancy, sales-tax permit); retail, run by Rivera Elena"],
      ["Taco Loco LLC", "31 Wadley Av", "Moved into 31 Wadley Av Sep 2026, a space they don't own (sales-tax permit); restaurant"],
    ]);
    const tenants = await pull({ who: "occupant" });
    expect(tenants.rows.map((r) => r.name)).toEqual(["Blue Door Boutique", "Desert Dental PLLC", "Taco Loco LLC"]);
    expect(tenants.rows[1]).toMatchObject({ person: { name: "Kim Pham", title: "Owner on a permit", source: "permits" }, phones: [{ number: "4325550155", source: "permits" }], enrichment: { phone: { status: "found", chargedCents: 0 } } });
    expect(tenants.rows[0]).toMatchObject({ person: { name: "Rivera Elena", title: "Sales-Tax Permit Holder on a permit", source: "permits" }, mailing: { city: "MIDLAND", zip: "79702" } });
    expect(tenants.rows[0].phones).toEqual([]);
    expect(await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "occupant", within_days: 30 }) })).toMatchObject({ count: 2, total: 2 });

    // Dorothy Hale goes to Leads today; tomorrow's records will find her lead.
    const haleLead = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: held.rows[0].id });

    // ---- The next morning: the daily pass, without remaking the owners ----
    vi.setSystemTime(Date.parse("2026-11-06T07:00:00.000Z"));
    const buildOf = async (name: string) => t.run(async (ctx) => (await ctx.db.query("owners").filter((q) => q.eq(q.field("name"), name)).first())!.buildId);
    const weekly = await buildOf("Nuka Hiva LLC");
    await t.run(async (ctx) => {
      const stamp = "2026-11-06T06:45:00.000Z";
      // A new case on Dorothy Hale's home; the case on Nuka Hiva's came through the sync again, unchanged.
      await ctx.db.insert("signals", { county: "Midland", parcelId: ids["20"], address: "20 SPRUCE AV", kind: "code_violation", detail: "Deteriorated Structure", caseNumber: "C-3", date: "2026-11-04T12:00:00.000Z", sourceId: "code:3", importedAt: stamp });
      const repeat = (await ctx.db.query("signals").withIndex("by_source_id", (q) => q.eq("sourceId", "code:1")).unique())!;
      await ctx.db.patch(repeat._id, { importedAt: stamp });
      // A plumber's first permit; and Ghost Builders' one job on the roll is gone (as when the window moves past it).
      await ctx.db.insert("permits", { source: "midland", permitNumber: "P-6", name: "Residential - Building", workClass: "Alteration & Repair", county: "Midland", city: "Midland", appliedAt: "2026-11-05T16:00:00.000Z", address: "6 ELM ST", addressKey: addressKey("6 ELM ST"), trades: ["plumbing"], residential: true, importedAt: stamp, builder: "BASIN PLUMBING LLC", valuationCents: 450_000, contacts: [{ role: "Contractor", company: "Basin Plumbing LLC", person: "Gil Baca", phone: "432-555-0177" }] });
      const gone = (await ctx.db.query("permits").filter((q) => q.eq(q.field("permitNumber"), "P-5")).unique())!;
      await ctx.db.delete(gone._id);
    });
    const pass = await t.action(internal.outreachRefresh.refresh, {});
    await t.finishAllScheduledFunctions(() => {});
    // Two records read (one a repeat), five permit rows, two tenant sightings off permits and three outlets in the window; one owner given her case, the architect down a permit, one contractor new, the tenants unchanged.
    expect(pass).toEqual({ fetched: 12, added: 1, updated: 2, error: undefined });
    await t.run(async (ctx) => {
      const owners = await ctx.db.query("owners").collect();
      const facetsOfName = async (name: string) => {
        const o = owners.find((x) => x.name === name)!;
        return (await ctx.db.query("ownerFacets").withIndex("by_owner", (q) => q.eq("ownerId", o._id)).collect()).map((f) => f.facet).sort();
      };
      const hale = owners.find((o) => o.name === "Hale Dorothy")!;
      expect(hale.signals!.map((s) => [s.detail, s.date.slice(0, 10)])).toEqual([["Deteriorated Structure", "2026-11-04"]]);
      expect(hale.tops.signal!.address).toBe("20 SPRUCE AV");
      expect(await facetsOfName("Hale Dorothy")).toEqual(["homeowner", "long_owned", "violation"]);
      // The repeat changed nothing: Nuka Hiva's row is the weekly build's, untouched.
      const nuka = owners.find((o) => o.name === "Nuka Hiva LLC")!;
      expect(nuka.signals).toHaveLength(2);
      expect(nuka.buildId).toBe(weekly);
      expect(hale.buildId).not.toBe(weekly);
      expect(owners.filter((o) => o.kind === "contractor").map((o) => o.name).sort()).toEqual(["Basin Plumbing LLC", "West Texas Roofing LLC"]);
      expect(owners.find((o) => o.kind === "designer")).toMatchObject({ name: "Parkhill INC", parcels: 1 });
      // The build's facet counts moved with it, so whole-facet totals stay exact.
      const counts = (await ctx.db.query("permitSources").withIndex("by_source", (q) => q.eq("source", "midland-owners")).unique())!.facetCounts!;
      expect(counts).toMatchObject({ violation: 2, stalled: 1, contractor: 2, designer: 1, occupant: 3 });
      expect(owners.filter((o) => o.kind === "occupant")).toHaveLength(3);
      expect((await ctx.db.query("permitSources").withIndex("by_source", (q) => q.eq("source", "midland-owners-records")).unique())!).toMatchObject({ fetched: 12, added: 1, updated: 2 });
    });
    // Her lead hears about the new case: a dated line in its notes and the New signal tag, once.
    const told = (await t.run(async (ctx) => ctx.db.get(haleLead)))!;
    expect(told.notes!.split("\n").filter((l) => l.includes("new code violation"))).toEqual(["Nov 4: new code violation, Deteriorated Structure."]);
    expect(told.newSignal).toMatchObject({ kind: "code_violation", detail: "Deteriorated Structure", date: "2026-11-04T12:00:00.000Z" });
    // The list says what it has turned into, and the owner shows the lead's stage as it moves.
    const heldList = async () => (await listsNow(t, co)).find((l) => l.id === held.listId)!;
    const haleNow = async () => (await co.as.query(api.outreach.contacts, { organizationId: org, listId: held.listId })).rows[0];
    expect((await heldList()).results).toEqual({ sent: 1, estimates: 0, sold: 0, estimateCents: 0, soldCents: 0 });
    expect((await haleNow()).leadStage).toBe("new");
    await co.as.mutation(api.leads.update, { id: haleLead, data: { status: "quoted" } });
    // Quoted with no estimate attached: counted, with no money to show for it yet.
    expect((await heldList()).results).toEqual({ sent: 1, estimates: 1, sold: 0, estimateCents: 0, soldCents: 0 });
    // The estimate itself: $4,500 of work, on the lead. The list says what's out in estimates.
    const quote = (await co.as.mutation(api.estimates.create, { organizationId: org, data: { title: "Roof repair", items: [{ description: "Repair", quantity: 1, unitPrice: 4500 }] } }))!;
    await co.as.mutation(api.leads.update, { id: haleLead, data: { estimateId: quote._id } });
    expect((await heldList()).results).toEqual({ sent: 1, estimates: 1, sold: 0, estimateCents: 450_000, soldCents: 0 });
    // Won: the same money is now sold.
    await co.as.mutation(api.leads.update, { id: haleLead, data: { status: "won" } });
    expect((await heldList()).results).toEqual({ sent: 1, estimates: 1, sold: 1, estimateCents: 450_000, soldCents: 450_000 });
    expect((await haleNow()).leadStage).toBe("won");
    // And what looking the list's owners up has cost: nothing yet, then a phone that was charged for.
    expect((await heldList()).spentCents).toBe(0);
    await t.run(async (ctx) => {
      const owner = (await ctx.db.query("outreachContacts").collect()).find((c) => c.listIds.includes(held.listId as Id<"outreachLists">))!;
      const locked = { status: "locked" as const };
      await ctx.db.patch(owner._id, { enrichment: { email: locked, person: locked, ...owner.enrichment, phone: { status: "found", source: "batchdata", chargedCents: 100 } } });
    });
    expect((await heldList()).spentCents).toBe(100);

    // On the lists: the new case leads, newest first; the plumber is there to call; the preview's total is exact.
    const since = await co.as.query(api.outreach.preview, { organizationId: org, definition: definitionFromArgs({ who: "violation" }) });
    expect(since).toMatchObject({ count: 2, total: 2 });
    expect(since.rows.map((r) => [r.name, r.why])).toEqual([["Hale Dorothy", "Code violation Nov 2026: Deteriorated Structure"], ["Nuka Hiva LLC", "Code violation Sep 2026: Deteriorated Structure; 2 records since Jun 2026"]]);
    const plumbers = await pull({ who: "contractor", trades: ["plumbing"] });
    expect(plumbers.rows.map((r) => [r.name, r.property.address, r.phones])).toEqual([["Basin Plumbing LLC", "6 Elm St", [{ number: "4325550177", type: "unknown", source: "permits" }]]]);
    // Staff see the pass on the status line, once it has run since the build.
    expect(await co.as.query(api.outreach.status, {}).catch(() => "staff only")).toBe("staff only");
    // Nothing to do before the owners exist.
    await t.run(async (ctx) => { for (const s of await ctx.db.query("permitSources").collect()) await ctx.db.delete(s._id); });
    expect(await t.action(internal.outreachRefresh.refresh, {})).toEqual({ skipped: true, fetched: 0, added: 0, updated: 0 });
  });

  test("a big list opens with its first 50 owners at once and adds the rest in the background, saying so until it has", async () => {
    const t = setup();
    await addParcels(t, Array.from({ length: 120 }, (_, i) => parcel(`b${i}`, { owner: `OWNER ${i}`, marketValueCents: (i + 1) * 10_000_000 })));
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    const saved = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "wealthy", minValueCents: 0 } });
    expect(saved).toMatchObject({ rowCount: 120, total: 120, added: 50 });
    const view = async () => (await listsNow(t, co)).find((l) => l.id === saved.listId)!;
    const count = async () => (await co.as.query(api.outreach.contacts, { organizationId: org, listId: saved.listId })).rows.length;
    expect(await view()).toMatchObject({ filling: true, rowCount: 50 });
    expect(await count()).toBe(50);
    // Loading more waits for the fill: the two would read the same owners.
    await expect(co.as.mutation(api.outreach.extend, { organizationId: org, listId: saved.listId })).rejects.toThrow(/Still adding owners/);
    await t.finishAllScheduledFunctions(() => {});
    expect(await view()).toMatchObject({ filling: false, rowCount: 120, total: 120 });
    expect(await count()).toBe(120);
  });

  test("a long facet is read top-down to the limit, and says so when it's cut", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    // 30 homes, $100K apart, then a 5-row list of the most valuable.
    await addParcels(t, Array.from({ length: 30 }, (_, i) => parcel(`h${i}`, { owner: `OWNER ${i}`, marketValueCents: (i + 1) * 10_000_000 })));
    await rebuild(t);
    const co = await proCompany(t);
    const top = await co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: { county: "Midland", who: "wealthy", minValueCents: 0, limit: 5 } });
    // The cap is never mistaken for the count: 5 load, 30 are reached.
    expect(top).toMatchObject({ count: 5, total: 30, limited: true, truncated: false });
    expect(top.rows.map((r) => r.property.valueCents)).toEqual([300_000_000, 290_000_000, 280_000_000, 270_000_000, 260_000_000]);
    // A floor stops the read early rather than scanning on.
    expect(await co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: { county: "Midland", who: "wealthy", minValueCents: 285_000_000 } })).toMatchObject({ count: 2, total: 2 });
    // Saved, the list holds the first page and knows the total; each Load the next adds the following page in the same order, until there are none left.
    const org = co.organizationId;
    const def = { county: "Midland", who: "wealthy" as const, minValueCents: 0, limit: 5 };
    const saved = await co.as.mutation(api.outreach.create, { organizationId: org, definition: def });
    expect(saved).toMatchObject({ rowCount: 5, total: 30, added: 5, limited: true });
    const read = async () => await co.as.query(api.outreach.contacts, { organizationId: org, listId: saved.listId });
    // The table keeps the list's own order (highest value first here), not the alphabet.
    expect((await read()).rows.map((r) => r.property.valueCents)).toEqual([300_000_000, 290_000_000, 280_000_000, 270_000_000, 260_000_000]);
    expect(await co.as.mutation(api.outreach.extend, { organizationId: org, listId: saved.listId })).toEqual({ loaded: 5, added: 5, rowCount: 10, total: 30, truncated: false });
    const ten = (await read()).rows.map((r) => r.property.valueCents);
    expect(ten).toHaveLength(10);
    expect(ten[9]).toBe(210_000_000);
    // Investors come biggest holder first, whatever their names.
    expect(listOrder({ county: "Midland", who: "investor" }).label).toBe("most properties first");
    const byHoldings = [
      { properties: 3, totalValueCents: 50_000_000, property: { valueCents: 90_000_000 } },
      { properties: 54, totalValueCents: 1_200_000_000, property: { valueCents: 34_500_000 } },
      { properties: 3, totalValueCents: 80_000_000, property: { valueCents: 10_000_000 } },
    ].sort((a, b) => listOrder({ county: "Midland", who: "investor" }).key(b) - listOrder({ county: "Midland", who: "investor" }).key(a));
    expect(byHoldings.map((r) => r.properties)).toEqual([54, 3, 3]);
    expect(byHoldings[1].totalValueCents).toBe(80_000_000);
    const lists = await listsNow(t, co);
    expect(lists.find((l) => l.id === saved.listId)).toMatchObject({ rowCount: 10, total: 30, truncated: false });
    for (let i = 0; i < 4; i++) await co.as.mutation(api.outreach.extend, { organizationId: org, listId: saved.listId });
    expect((await read()).rows).toHaveLength(30);
    expect(await co.as.mutation(api.outreach.extend, { organizationId: org, listId: saved.listId })).toEqual({ loaded: 0, added: 0, rowCount: 30, total: 30, truncated: false });
    // A bigger list opens with its first 50 at once; the rest land in the background, a page at a time, and it says so until they have.
    const all = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "wealthy", minValueCents: 0 }, title: "Every home" });
    expect(all).toMatchObject({ rowCount: 30, total: 30 });
    expect((await listsNow(t, co)).find((l) => l.id === all.listId)).toMatchObject({ filling: false, rowCount: 30 });
    // An owner already on another list is tagged, not duplicated.
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { ...def, limit: 3 } });
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).rows).toHaveLength(30);
    await expect(co.as.mutation(api.outreach.extend, { organizationId: org, listId: "k17abcdefghijklmnopqrstuvwxyz0" as never })).rejects.toThrow();
  });
});

// ---- From the office line and Claude ----

/** A Claude or ChatGPT connection for the company's owner, as the connector stores one. */
async function connection(t: ReturnType<typeof setup>, co: { userId: Id<"users">; organizationId: Id<"organizations"> }) {
  const id = await t.run(async (ctx) =>
    ctx.db.insert("aiConnections", {
      userId: co.userId,
      organizationId: co.organizationId,
      clientId: "claude",
      app: "claude",
      scopes: ["leads"],
      dailyCapCents: 50_000,
      accessHash: `a-${co.userId}`,
      accessExpiresAt: Date.now() + 3_600_000,
      refreshHash: `r-${co.userId}`,
      refreshExpiresAt: Date.now() + 86_400_000,
      createdAt: new Date().toISOString(),
    }),
  );
  return (await t.run(async (ctx) => ctx.db.get(id)))!;
}

/** Runs a connector tool the way /mcp and the office line do: in a mutation, signed in as the connection's person. */
const runTool = (t: ReturnType<typeof setup>, conn: Awaited<ReturnType<typeof connection>>, name: string, args: Record<string, unknown> = {}) =>
  t.run(async (ctx) => await findTool(name)!.run(actAs(ctx, conn.userId, conn._id), conn, args));

describe("the deliverability check", () => {
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  const found = (...emails: string[]) => emails.map((email) => ({ email, source: "batchdata" }));

  test("marks deliverable addresses verified, drops dead ones, keeps catch-all and unknown, and checks at most three", async () => {
    const asked: string[] = [];
    const checker = zeroBounce("zb-key", async (url) => {
      const email = decodeURIComponent(String(url).split("&email=")[1].split("&")[0]);
      asked.push(email);
      const status = email.startsWith("dead") ? "invalid" : email.startsWith("trap") ? "spamtrap" : email.startsWith("any") ? "catch-all" : email.startsWith("good") ? "valid" : "unknown";
      return json({ address: email, status, sub_status: "" });
    });
    const r = await checkEmails(found("good@a.example", "dead@a.example", "any@b.example", "good2@c.example"), checker);
    expect(asked).toEqual(["good@a.example", "dead@a.example", "any@b.example"]);
    expect(r.emails).toEqual([
      { email: "good@a.example", source: "batchdata", verified: true },
      { email: "any@b.example", source: "batchdata" },
      { email: "good2@c.example", source: "batchdata" },
    ]);
    expect(r.try).toEqual({ source: "zerobounce", outcome: "hit", note: "1 of 3 deliverable · 1 dropped" });
    expect((await checkEmails(found("trap@a.example"), checker)).try).toEqual({ source: "zerobounce", outcome: "miss", note: "0 of 1 deliverable · 1 dropped" });
  });

  test("no key, nothing to check, or an error from the checker: the emails stay as found and the ledger says why", async () => {
    expect(await checkEmails(found("x@a.example"), zeroBounce(undefined))).toEqual({ emails: found("x@a.example"), try: { source: "zerobounce", outcome: "skipped", note: "Not connected" } });
    expect((await checkEmails([], zeroBounce("k"))).try).toEqual({ source: "zerobounce", outcome: "skipped", note: "Nothing to check" });
    const broke = zeroBounce("k", async () => json({ error: "Invalid API key or your account ran out of credits" }));
    expect(await checkEmails(found("x@a.example"), broke)).toEqual({ emails: found("x@a.example"), try: { source: "zerobounce", outcome: "error", note: "ZeroBounce: Invalid API key or your account ran out of credits" } });
    const down = zeroBounce("k", async () => json({}, 503));
    expect((await checkEmails(found("x@a.example"), down)).try).toEqual({ source: "zerobounce", outcome: "error", note: "ZeroBounce: HTTP 503" });
  });
});

describe("the wider stack", () => {
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  const company: TraceInput = {
    name: "Oak Plaza LLC",
    company: "Oak Plaza LLC",
    property: { address: "12 Midkiff Rd", city: "Midland", state: "TX" },
    mailing: { address: "1 MAIN ST", city: "DALLAS", state: "TX", zip: "75201" },
  };
  const outOfState: TraceInput = { ...company, name: "Pine Holdings LLC", company: "Pine Holdings LLC", mailing: { address: "9 ELM ST", city: "DENVER", state: "CO", zip: "80202" } };

  test("Cobalt asks the mailing state's registry, waits out a slow state, and names the officer who runs it, or a registered agent who is a person", async () => {
    const urls: string[] = [];
    const waits: number[] = [];
    let slow = true;
    const source = cobaltSos(
      "cb-key",
      async (url, init) => {
        urls.push(String(url));
        expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("cb-key");
        if (String(url).includes("retryId=") || !slow) {
          return json({
            status: "complete",
            results: [
              { title: "PINE HOLDINGS LLC", officers: [{ name: "CT CORPORATION SYSTEM", title: "AGENT" }, { name: "JANE PINE", title: "MANAGING MEMBER", address: "9 Elm St, Denver, CO 80202" }, { name: "AL PINE", title: "MEMBER" }] },
              { title: "PINE HOLDINGS II LLC", officers: [{ name: "BOB WRONG", title: "MANAGER" }] },
            ],
          });
        }
        return json({ status: "pending", results: [], retryId: "retry_1" });
      },
      "https://cobalt.example",
      async (ms) => {
        waits.push(ms);
      },
    );
    expect(await source.trace(outOfState)).toEqual({ person: { name: "Jane Pine", title: "Managing Member", address: "9 Elm St, Denver, CO 80202", source: "cobalt" } });
    expect(urls).toEqual(["https://cobalt.example/v1/search?searchQuery=Pine%20Holdings%20LLC&state=colorado", "https://cobalt.example/v1/search?retryId=retry_1&state=colorado"]);
    expect(waits).toEqual([5000]);
    // Only an agent listed, and a person: they stand in. An agent that is a company doesn't.
    slow = false;
    const agentOnly = cobaltSos("cb-key", async () => json({ status: "complete", results: [{ title: "X LLC", officers: [], registeredAgent: { name: "Sam Agent", address: "1 Oak St" } }] }));
    expect(await agentOnly.trace(company)).toEqual({ person: { name: "Sam Agent", title: "Registered Agent", address: "1 Oak St", source: "cobalt" } });
    const firmAgent = cobaltSos("cb-key", async () => json({ status: "complete", results: [{ title: "X LLC", officers: [], registeredAgent: { name: "CT Corporation System" } }] }));
    expect(await firmAgent.trace(company)).toEqual({});
    expect(await cobaltSos("cb-key", async () => json({ status: "complete", results: [] })).trace(company)).toEqual({});
    await expect(cobaltSos("cb-key", async () => json({}, 429)).trace(company)).rejects.toThrow("Cobalt: HTTP 429");
    expect(await cobaltSos("cb-key").trace({ ...company, company: undefined })).toEqual({});
    // A registry still searching when we stop asking is an error that says so, not a miss: a retry asks again.
    const stuckWaits: number[] = [];
    const stuck = cobaltSos("cb-key", async () => json({ status: "pending", results: [], retryId: "retry_9" }), "https://cobalt.example", async (ms) => void stuckWaits.push(ms));
    await expect(stuck.trace(outOfState)).rejects.toThrow("Cobalt: the Colorado registry was still searching after 20 seconds");
    expect(stuckWaits).toEqual([5000, 5000, 5000, 5000]);
  });

  test("a guarded fetch gives up on a call that hangs, tries once more after a rate limit, a server error or a dropped connection, and honors a short retry-after", async () => {
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);
    // A vendor that never answers: an error after the time limit, and no second try (it would hold the lookup twice as long).
    const hung = guarded(((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch, 50, wait);
    await expect(hung("https://slow.example")).rejects.toThrow(/No answer after \d+ seconds/);
    expect(waits).toEqual([]);
    // Rate limited with a Retry-After: one wait of that long, then the answer.
    let calls = 0;
    const limited = guarded(async () => (++calls === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "2" } }) : json({ ok: true })), 50, wait);
    expect((await limited("https://x.example")).status).toBe(200);
    expect([calls, waits]).toEqual([2, [2000]]);
    // Tracerfy's way of saying it (in the body), capped at five seconds.
    calls = 0;
    waits.length = 0;
    const bodyWait = guarded(async () => (++calls === 1 ? json({ error: "Rate limited", retry_after_seconds: 60 }, 429) : json({ ok: true })), 50, wait);
    expect((await bodyWait("https://x.example")).status).toBe(200);
    expect(waits).toEqual([5000]);
    // A server error with no hint: a second's wait. A second failure stands.
    waits.length = 0;
    const down = guarded(async () => json({}, 503), 50, wait);
    expect((await down("https://x.example")).status).toBe(503);
    expect(waits).toEqual([1000]);
    // A dropped connection: one more try.
    calls = 0;
    waits.length = 0;
    const flaky = guarded(async () => {
      if (++calls === 1) throw new TypeError("fetch failed");
      return json({ ok: true });
    }, 50, wait);
    expect((await flaky("https://x.example")).status).toBe(200);
    expect([calls, waits]).toEqual([2, [1000]]);
    // A POST is a paid trace the vendor may already have run: never sent twice after a server error or a dropped connection, only after a rate limit.
    calls = 0;
    waits.length = 0;
    const paidDown = guarded(async () => (calls++, json({}, 503)), 50, wait);
    expect((await paidDown("https://x.example", { method: "POST", body: "{}" })).status).toBe(503);
    expect([calls, waits]).toEqual([1, []]);
    calls = 0;
    const paidDropped = guarded(async () => {
      calls++;
      throw new TypeError("fetch failed");
    }, 50, wait);
    await expect(paidDropped("https://x.example", { method: "POST", body: "{}" })).rejects.toThrow("fetch failed");
    expect([calls, waits]).toEqual([1, []]);
    calls = 0;
    const paidLimited = guarded(async () => (++calls === 1 ? json({}, 429) : json({ ok: true })), 50, wait);
    expect((await paidLimited("https://x.example", { method: "POST", body: "{}" })).status).toBe(200);
    expect([calls, waits]).toEqual([2, [1000]]);
    // Headers arrive and the body stalls: the same clock covers both, so the call still ends with no answer.
    waits.length = 0;
    const stalled = guarded(
      (async (_url: RequestInfo | URL, init?: RequestInit) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init!.signal!.addEventListener("abort", () => controller.error(new Error("aborted")));
            },
          }),
          { status: 200 },
        )) as typeof fetch,
      50,
      wait,
    );
    await expect(stalled("https://slow.example")).rejects.toThrow(/No answer after \d+ seconds/);
    expect(waits).toEqual([]);
    // A refused key isn't retried: it won't change in a second.
    calls = 0;
    waits.length = 0;
    const refused = guarded(async () => (calls++, json({}, 401)), 50, wait);
    expect((await refused("https://x.example")).status).toBe(401);
    expect([calls, waits]).toEqual([1, []]);
  });

  test("a source that missed an owner before isn't asked again when the owner is tried for a newly connected one", async () => {
    let asked = 0;
    const missedBefore = { name: "tracerfy", fields: ["phone" as const], connected: true, skipNote: "Missed before; not asked again", trace: async () => (asked++, { phones: [] }) };
    const fresh = { name: "enformion", fields: ["phone" as const], connected: true, trace: async () => ({ phones: [{ number: "4325550100", type: "mobile", source: "enformion" }] }) };
    const [o] = await waterfall({ name: "Jane Doe", mailing: { address: "1 Main St", city: "Midland", state: "TX", zip: "79701" } } as TraceInput, [missedBefore, fresh] as never, ["phone"]);
    expect(asked).toBe(0);
    expect(o.source).toBe("enformion");
    expect(o.tries.map((x) => `${x.source}:${x.outcome}${x.note && x.outcome !== "hit" ? ` (${x.note})` : ""}`)).toEqual(["tracerfy:skipped (Missed before; not asked again)", "enformion:hit"]);
  });

  test("EnformionGO traces a named person at their mailing address: connected lines score higher; a company with nobody named is skipped", async () => {
    let sent: Record<string, unknown> = {};
    const source = enformion("ap-name", "ap-pass", async (url, init) => {
      expect(String(url)).toBe("https://devapi.enformion.com/Contact/Enrich");
      const h = init?.headers as Record<string, string>;
      expect([h["galaxy-ap-name"], h["galaxy-ap-password"], h["galaxy-search-type"]]).toEqual(["ap-name", "ap-pass", "DevAPIContactEnrich"]);
      sent = JSON.parse(init?.body as string);
      return json({
        isError: false,
        person: {
          phones: [
            { number: "(432) 555-0142", type: "Mobile", isConnected: true },
            { number: "432-555-0199", type: "Landline", isConnected: false },
          ],
          emails: [{ email: "Dana@Reyes.example", isValidated: true, isBusiness: false }],
        },
      });
    });
    const named = { ...company, person: { name: "Dana Reyes", title: "Manager", source: "tx-comptroller" } };
    expect(source.applies?.(named)).toBeUndefined();
    expect(source.applies?.(company)).toBe("Needs a person's name");
    expect(await source.trace(named)).toEqual({
      phones: [
        { number: "(432) 555-0142", type: "mobile", line: "personal", verified: true, score: 80, source: "enformion" },
        { number: "432-555-0199", type: "landline", line: "personal", score: 20, source: "enformion" },
      ],
      emails: [{ email: "Dana@Reyes.example", source: "enformion" }],
    });
    expect(sent).toEqual({ FirstName: "Dana", LastName: "Reyes", Address: { addressLine1: "1 MAIN ST", addressLine2: "DALLAS, TX 75201" } });
    // A decision maker whose filing gives their own street address is looked for there, as Tracerfy does, not at the company's office.
    await source.trace({ ...named, person: { ...named.person, address: "4405 Shell Ave, Midland, TX, 79707" } });
    expect(sent).toEqual({ FirstName: "Dana", LastName: "Reyes", Address: { addressLine1: "4405 Shell Ave", addressLine2: "Midland, TX 79707" } });
    // A PO box isn't somewhere a person lives: the company's mailing address, as before.
    await source.trace({ ...named, person: { ...named.person, address: "PO Box 12, Midland, TX 79702" } });
    expect(sent).toEqual({ FirstName: "Dana", LastName: "Reyes", Address: { addressLine1: "1 MAIN ST", addressLine2: "DALLAS, TX 75201" } });
    // A person from the roll ("VANCE ROBERT & LINDA") is traced at the property when the roll has no mailing address.
    const vance: TraceInput = { name: "VANCE ROBERT & LINDA", property: { address: "1 Spruce Av", city: "Midland", state: "TX" }, mailing: {} };
    await source.trace(vance);
    expect(sent).toEqual({ FirstName: "Robert", LastName: "Vance", Address: { addressLine1: "1 Spruce Av", addressLine2: "Midland, TX" } });
    const refused = enformion("a", "b", async () => json({ isError: true, error: { inputErrors: [], warnings: ["Not enough criteria"] } }));
    await expect(refused.trace(named)).rejects.toThrow("EnformionGO: Not enough criteria");
    expect(enformion("a", undefined).connected).toBe(false);
  });

  test("Hunter finds a work email for the person behind a company, from the company's name; it needs both, and a miss costs nothing", async () => {
    const urls: string[] = [];
    const source = hunter("h-key", async (url) => {
      urls.push(String(url));
      return json({ data: { email: "dana@oakplaza.com", score: 92, verification: { status: "valid" } } });
    });
    const named = { ...company, person: { name: "Dana Reyes", source: "tx-comptroller" } };
    expect(source.applies?.(named)).toBeUndefined();
    expect(source.applies?.(company)).toBe("Needs a named person at a company");
    expect(source.applies?.({ ...named, company: undefined })).toBe("Needs a named person at a company");
    expect(await source.trace(named)).toEqual({ emails: [{ email: "dana@oakplaza.com", source: "hunter", verified: true }] });
    expect(urls).toEqual(["https://api.hunter.io/v2/email-finder?company=Oak%20Plaza%20LLC&first_name=Dana&last_name=Reyes&api_key=h-key"]);
    expect(await hunter("h-key", async () => json({ data: { email: null, score: null } })).trace(named)).toEqual({});
    expect(await hunter("h-key", async () => json({ errors: [{ id: "not_found" }] }, 404)).trace(named)).toEqual({});
    await expect(hunter("h-key", async () => json({ errors: [{ id: "usage_limit", details: "You have reached your usage limit." }] }, 429)).trace(named)).rejects.toThrow("Hunter: HTTP 429 (You have reached your usage limit.)");
  });

  test("the line check drops dead numbers, takes the carrier's line type and name, and says how many are in the owner's name", async () => {
    const checker = twilioLookup("AC1", "tok", async (url) => {
      const number = decodeURIComponent(String(url).split("/PhoneNumbers/")[1].split("?")[0]);
      if (number === "+14325550000") return json({ code: 20404 }, 404);
      if (number === "+14325550199") return json({ valid: true, line_type_intelligence: { type: "landline" }, caller_name: { caller_name: "OAK PLAZA LLC", caller_type: "BUSINESS" } });
      return json({ valid: true, line_type_intelligence: { type: "nonFixedVoip" }, caller_name: { caller_name: null } });
    });
    const phones = [
      { number: "4325550142", type: "unknown" as const, source: "batchdata" },
      { number: "4325550000", type: "mobile" as const, source: "batchdata" },
      { number: "4325550199", type: "unknown" as const, score: 60, source: "batchdata" },
    ];
    const expected = expectedNames({ name: "OAK PLAZA LLC", company: "Oak Plaza LLC", person: { name: "Dana Reyes", source: "x" } });
    expect(expected).toEqual(["REYES", "PLAZA"]);
    const r = await checkPhones(phones, checker, expected);
    expect(r.phones).toEqual([
      { number: "4325550199", type: "landline", line: "work", score: 100, verified: true, source: "batchdata", name: "OAK PLAZA LLC" },
      { number: "4325550142", type: "voip", verified: true, source: "batchdata" },
    ]);
    expect(r.try).toEqual({ source: "twilio", outcome: "hit", note: "2 of 3 live · 1 in the owner's name · 1 dropped · 1 work" });
    expect((await checkPhones(phones, twilioLookup(undefined, undefined), expected)).try).toEqual({ source: "twilio", outcome: "skipped", note: "Not connected" });
    const down = twilioLookup("AC1", "tok", async () => json({}, 503));
    expect(await checkPhones(phones, down, expected)).toEqual({ phones, try: { source: "twilio", outcome: "error", note: "Twilio: HTTP 503" } });
    expect(expectedNames({ name: "VANCE ROBERT & LINDA" })).toEqual(["VANCE"]);
  });

  test("Trestle grades each line for reaching this person, says whether the name matches, flags a litigator, and hands over to the carrier when it's down", async () => {
    const urls: string[] = [];
    const trestle = trestleRealContact("tr-key", async (url, init) => {
      urls.push(String(url));
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("tr-key");
      const phone = new URL(String(url)).searchParams.get("phone");
      if (phone === "4325550000") return json({ phone: { contact_grade: "F", is_valid: false, activity_score: 5, line_type: "Landline", name_match: false }, add_ons: { litigator_checks: { phone_is_litigator_risk: false } } });
      if (phone === "4325550199") return json({ phone: { contact_grade: "C", is_valid: true, activity_score: 55, line_type: "Landline", name_match: false }, add_ons: { litigator_checks: { phone_is_litigator_risk: true } } });
      return json({ phone: { contact_grade: "A", is_valid: true, activity_score: 92, line_type: "Mobile", name_match: true }, add_ons: { litigator_checks: { phone_is_litigator_risk: false } } });
    });
    const phones = [
      { number: "4325550142", type: "unknown" as const, source: "batchdata" },
      { number: "4325550000", type: "mobile" as const, source: "batchdata" },
      { number: "4325550199", type: "unknown" as const, source: "batchdata" },
    ];
    const who = lineOwner({ name: "OAK PLAZA LLC", company: "Oak Plaza LLC", person: { name: "Dana Reyes", source: "x" } });
    expect(who).toEqual({ name: "Dana Reyes", business: "Oak Plaza LLC" });
    expect(lineOwner({ name: "VANCE ROBERT & LINDA" })).toEqual({ name: "Robert Vance" });
    expect(lineOwner({ name: "OAK PLAZA LLC", company: "Oak Plaza LLC" })).toEqual({ name: "Oak Plaza LLC", business: "Oak Plaza LLC" });
    const r = await checkPhones(phones, trestle, ["REYES", "PLAZA"], who);
    // The dead line is dropped; the matched mobile leads at 100; the litigator's landline is kept, flagged, graded C.
    expect(r.phones).toEqual([
      { number: "4325550142", type: "mobile", line: "personal", verified: true, score: 100, grade: "A", source: "batchdata" },
      { number: "4325550199", type: "landline", verified: true, score: 60, grade: "C", litigator: true, source: "batchdata" },
    ]);
    expect(r.try).toEqual({ source: "trestle", outcome: "hit", note: "2 of 3 live · 1 in the owner's name · 1 dropped · 1 personal · 1 known litigator" });
    expect(urls[0]).toBe("https://api.trestleiq.com/2.0/real_contact?name=Dana+Reyes&phone=4325550142&add_ons=litigator_checks&business.name=Oak+Plaza+LLC");
    // The checkers in order: Trestle answers and the carrier isn't needed; Trestle down, the carrier takes over; neither connected, both say so.
    const twilio = twilioLookup("AC1", "tok", async () => json({ valid: true, line_type_intelligence: { type: "mobile" }, caller_name: { caller_name: "REYES DANA" } }));
    const both = await checkPhonesWith(phones, [trestle, twilio], ["REYES"], who);
    expect(both.tries.map((t) => [t.source, t.outcome, t.note])).toEqual([
      ["trestle", "hit", "2 of 3 live · 1 in the owner's name · 1 dropped · 1 personal · 1 known litigator"],
      ["twilio", "skipped", "Not needed, already checked"],
    ]);
    const down = trestleRealContact("tr-key", async () => json({}, 503));
    const fallen = await checkPhonesWith(phones, [down, twilio], ["REYES"], who);
    expect(fallen.tries.map((t) => [t.source, t.outcome, t.note])).toEqual([
      ["trestle", "error", "Trestle: HTTP 503"],
      ["twilio", "hit", "3 of 3 live · 3 in the owner's name · 3 personal"],
    ]);
    // The carrier's name on the line is hers, so each is her own line.
    expect(fallen.phones.every((p) => p.verified && p.name === "REYES DANA" && p.line === "personal")).toBe(true);
    const none = await checkPhonesWith(phones, [trestleRealContact(undefined), twilioLookup(undefined, undefined)], ["REYES"], who);
    expect(none.phones).toEqual(phones);
    expect(none.tries).toEqual([
      { source: "trestle", outcome: "skipped", note: "Not connected" },
      { source: "twilio", outcome: "skipped", note: "Not connected" },
    ]);
    // A refused key reads as one that needs attention.
    await expect(trestleRealContact("bad", async () => json({ errorCode: "AUTHENTICATION_FAILED" }, 403)).check("4325550142", who)).rejects.toThrow("Trestle: HTTP 403");
    // Nothing said about a number: it is left as it was, neither live nor dropped, and the ledger counts it unchecked.
    const quiet = trestleRealContact("tr-key", async (url) => (new URL(String(url)).searchParams.get("phone") === "4325550000" ? json({ phone: null, add_ons: null }) : json({ phone: { contact_grade: "B", is_valid: true, line_type: "Mobile", name_match: false } })));
    const partly = await checkPhones(phones, quiet, ["REYES"], who);
    expect(partly.phones).toEqual([
      { number: "4325550142", type: "mobile", verified: true, score: 80, grade: "B", source: "batchdata" },
      { number: "4325550199", type: "mobile", verified: true, score: 80, grade: "B", source: "batchdata" },
      { number: "4325550000", type: "mobile", source: "batchdata" },
    ]);
    expect(partly.try).toEqual({ source: "trestle", outcome: "hit", note: "2 of 2 live · 1 unchecked" });
    // Nothing on any of them: an error, so the carrier gets its turn.
    const mute = trestleRealContact("tr-key", async () => json({ phone: null }));
    const handed = await checkPhonesWith(phones, [mute, twilio], ["REYES"], who);
    expect(handed.tries.map((t) => [t.source, t.outcome, t.note])).toEqual([
      ["trestle", "error", "Nothing on any of the numbers"],
      ["twilio", "hit", "3 of 3 live · 3 in the owner's name · 3 personal"],
    ]);
    // An email sent along rides on the first call only, and comes back with whose it is; it's kept either way, with the ledger saying.
    const emailed: Array<string | null> = [];
    const withEmail = trestleRealContact("tr-key", async (url) => {
      emailed.push(new URL(String(url)).searchParams.get("email"));
      return json({ phone: { contact_grade: "A", is_valid: true, line_type: "Mobile", name_match: true }, email: emailed.length === 1 ? { contact_grade: "F", is_valid: true, name_match: false } : null });
    });
    const ride = await checkPhonesWith(phones, [withEmail], ["REYES"], who, "dana@oakplaza.com");
    expect(emailed).toEqual(["dana@oakplaza.com", null, null]);
    expect(ride.email).toEqual({ valid: true, nameMatch: false, grade: "F", source: "trestle" });
    const marked = applyEmailCheck([{ email: "dana@oakplaza.com", source: "batchdata" }, { email: "other@x.example", source: "batchdata" }], "Dana@OakPlaza.com", ride.email!);
    expect(marked.emails).toEqual([{ email: "dana@oakplaza.com", source: "batchdata", nameMatch: false, grade: "F" }, { email: "other@x.example", source: "batchdata" }]);
    expect(marked.try).toEqual({ source: "trestle", outcome: "miss", note: "Not in the owner's name · grade F" });
    expect(applyEmailCheck([{ email: "a@b.example", source: "x" }], "a@b.example", { source: "trestle" }).try).toEqual({ source: "trestle", outcome: "miss", note: "Couldn't say whose it is" });
    // No email sent: nothing comes back about one.
    expect((await checkPhonesWith(phones, [withEmail], ["REYES"], who)).email).toBeUndefined();
  });

  test("LeadMagic finds a work email from the person's name and the company's, after Hunter; a miss or an address on another company's domain is nothing, and a refused key says so", async () => {
    const bodies: unknown[] = [];
    const source = leadMagic("lm-key", async (url, init) => {
      expect(String(url)).toBe("https://api.leadmagic.io/v1/people/email-finder");
      expect((init?.headers as Record<string, string>)["X-API-Key"]).toBe("lm-key");
      bodies.push(JSON.parse(init!.body as string));
      return json({ email: "dana@oakplaza.com", status: "valid", credits_consumed: 1, message: "Email found", first_name: "Dana", last_name: "Reyes", domain: "oakplaza.com", employment_verified: true });
    });
    const named = { ...company, person: { name: "Dana Reyes", source: "tx-comptroller" } };
    expect(await source.trace(named)).toEqual({ emails: [{ email: "dana@oakplaza.com", source: "leadmagic", verified: true }] });
    expect(bodies).toEqual([{ first_name: "Dana", last_name: "Reyes", company_name: "Oak Plaza LLC" }]);
    // Nobody named yet, or a person who isn't at a company: not asked, and the ledger says why.
    expect(source.applies!(company)).toBe("Needs a named person at a company");
    expect(source.applies!({ ...named, company: undefined })).toBe("Needs a named person at a company");
    expect(source.applies!(named)).toBeUndefined();
    // A miss is free and empty; an address on some other company's domain doesn't count.
    expect(await leadMagic("lm-key", async () => json({ email: null, status: null, credits_consumed: 0, message: "No email found" })).trace(named)).toEqual({});
    expect(await leadMagic("lm-key", async () => json({ email: "dana@gmail.com", status: "valid", credits_consumed: 1, domain_mismatch: true, requested_domain: "oakplaza.com" })).trace(named)).toEqual({});
    await expect(leadMagic("bad", async () => json({ message: "Invalid API key" }, 401)).trace(named)).rejects.toThrow("LeadMagic: HTTP 401 (Invalid API key)");
    expect(leadMagic(undefined).connected).toBe(false);
    // Last in the email chain, after Hunter.
    const [email] = await waterfall(named, [hunter("h-key", async () => json({ data: { email: null } })), source], ["email"]);
    expect(email.source).toBe("leadmagic");
    expect(email.tries).toEqual([
      { source: "hunter", outcome: "miss", note: "No match" },
      { source: "leadmagic", outcome: "hit", note: "1 email" },
    ]);
  });

  test("personal or work: the carrier's business flag settles it, else the name on the line; a skip trace's numbers are personal and a permit's is work until the carrier says otherwise", () => {
    const dana = { name: "Dana Reyes", business: "Oak Plaza LLC" };
    const oak = { name: "Oak Plaza LLC", business: "Oak Plaza LLC" };
    const vance = { name: "Robert Vance" };
    // The carrier's word first.
    expect(lineFrom({ business: true, name: "REYES DANA" }, dana)).toBe("work");
    expect(lineFrom({ business: false, name: "OAK PLAZA LLC" }, dana)).toBe("personal");
    // Then whose name is on the line: the company's words make it a work line, the person's surname their own.
    expect(lineFrom({ name: "OAK PLAZA LLC" }, dana)).toBe("work");
    expect(lineFrom({ name: "REYES DANA" }, dana)).toBe("personal");
    expect(lineFrom({ name: "VANCE ROBERT" }, vance)).toBe("personal");
    expect(lineFrom({ name: "SMITH JOHN" }, dana)).toBeUndefined();
    // A match with no name (Trestle): the person's line, or the company's when the company is who was asked about.
    expect(lineFrom({ nameMatch: true }, dana)).toBe("personal");
    expect(lineFrom({ nameMatch: true }, vance)).toBe("personal");
    expect(lineFrom({ nameMatch: true }, oak)).toBe("work");
    expect(lineFrom({ nameMatch: false }, dana)).toBeUndefined();
    expect(lineFrom({}, dana)).toBeUndefined();
    // Nothing said leaves the source's word; the carrier's word replaces it.
    const found = [
      { number: "4325550100", type: "unknown" as const, line: "work" as const, source: "permits" },
      { number: "4325550142", type: "mobile" as const, line: "personal" as const, source: "batchdata" },
      { number: "4325550199", type: "mobile" as const, line: "personal" as const, source: "batchdata" },
    ];
    const carrier = twilioLookup("AC1", "tok", async (url) => {
      const number = decodeURIComponent(String(url).split("/PhoneNumbers/")[1].split("?")[0]);
      if (number === "+14325550100") return json({ valid: true, line_type_intelligence: { type: "mobile" }, caller_name: { caller_name: "REYES DANA", caller_type: "CONSUMER" } });
      if (number === "+14325550142") return json({ valid: true, line_type_intelligence: { type: "fixedVoip" }, caller_name: { caller_name: "OAK PLAZA LLC", caller_type: "BUSINESS" } });
      return json({ valid: true, line_type_intelligence: { type: "mobile" }, caller_name: { caller_name: null, caller_type: null } });
    });
    return checkPhones(found, carrier, ["REYES", "PLAZA"], dana).then((r) => {
      expect(r.phones.map((p) => [p.number, p.type, p.line])).toEqual([
        ["4325550100", "mobile", "personal"],
        ["4325550142", "voip", "work"],
        ["4325550199", "mobile", "personal"],
      ]);
      // The ledger counts what the carrier said; the third keeps the skip trace's word without being counted.
      expect(r.try.note).toBe("3 of 3 live · 2 in the owner's name · 1 personal, 1 work");
    });
  });

  test("LeadMagic's mobile finder works from an email the lookup has, a work one first, after the skip traces; it doesn't count as a phone source on its own", async () => {
    const bodies: unknown[] = [];
    const source = leadMagicMobile("lm-key", async (url, init) => {
      expect(String(url)).toBe("https://api.leadmagic.io/v1/people/mobile-finder");
      expect((init?.headers as Record<string, string>)["X-API-Key"]).toBe("lm-key");
      bodies.push(JSON.parse(init!.body as string));
      return json({ profile_url: null, email: "dana@oakplaza.com", mobile_number: "+1-432-555-0142", credits_consumed: 5, message: "Mobile number found." });
    });
    const named = { ...company, person: { name: "Dana Reyes", source: "tx-comptroller" } };
    // Nothing to key off: not asked, and the ledger says why.
    expect(source.applies!(named)).toBe("Needs an email to find the mobile by");
    expect(source.applies!({ ...named, emails: ["dana@gmail.com"] })).toBeUndefined();
    // The work address over the free-mail one; the number comes back as ten digits, a personal mobile.
    expect(await source.trace({ ...named, emails: ["dana@gmail.com", "Dana@OakPlaza.com"] })).toEqual({ phones: [{ number: "4325550142", type: "mobile", line: "personal", source: "leadmagic-mobile" }] });
    expect(bodies).toEqual([{ work_email: "dana@oakplaza.com" }]);
    // Only a free-mail address: sent as the personal one.
    await source.trace({ ...named, emails: ["dana@gmail.com"] });
    expect(bodies[1]).toEqual({ personal_email: "dana@gmail.com" });
    // A miss is free and empty; a refused key says so.
    expect(await leadMagicMobile("lm-key", async () => json({ mobile_number: null, credits_consumed: 0, message: "No mobile number found for this contact." })).trace({ ...named, emails: ["dana@oakplaza.com"] })).toEqual({});
    await expect(leadMagicMobile("bad", async () => json({ message: "Invalid API key" }, 401)).trace({ ...named, emails: ["dana@oakplaza.com"] })).rejects.toThrow("LeadMagic: HTTP 401 (Invalid API key)");
    expect(leadMagicMobile(undefined).connected).toBe(false);
    // In the stack after EnformionGO, and a follow-up: with only its key set, the phone has no source of its own.
    const stack = vendors({ LEADMAGIC_API_KEY: "lm-key" });
    expect(stack.map((v) => v.name)).toEqual(["tx-comptroller", "opensosdata", "cobalt", "batchdata", "tracerfy", "enformion", "leadmagic-mobile", "hunter", "leadmagic"]);
    expect(stack.filter((v) => standsAlone(v, "phone")).map((v) => v.name)).toEqual([]);
    expect(stack.filter((v) => standsAlone(v, "email")).map((v) => v.name)).toEqual(["leadmagic"]);
    expect(vendors({ LEADMAGIC_API_KEY: "lm-key", BATCHDATA_API_KEY: "bd" }).filter((v) => standsAlone(v, "phone")).map((v) => v.name)).toEqual(["batchdata"]);
    // In one lookup the email step runs first, and the mobile finder keys off what it found; the outcomes still read person, phone, email.
    const asked: string[] = [];
    const skipTrace = { name: "batchdata", fields: ["phone" as const, "email" as const], connected: true, trace: async () => (asked.push("batchdata"), {}) };
    const finder = hunter("h-key", async () => (asked.push("hunter"), json({ data: { email: "dana@oakplaza.com", verification: { status: "valid" } } })));
    const mobile = leadMagicMobile("lm-key", async (_url, init) => (asked.push(`mobile:${(JSON.parse(init!.body as string) as { work_email: string }).work_email}`), json({ mobile_number: "4325550142" })));
    const outcomes = await waterfall(named, [skipTrace, mobile, finder], ["phone", "email"]);
    expect(outcomes.map((o) => [o.field, o.source])).toEqual([
      ["phone", "leadmagic-mobile"],
      ["email", "hunter"],
    ]);
    expect(asked).toEqual(["batchdata", "hunter", "mobile:dana@oakplaza.com"]);
    expect(outcomes[0].tries).toEqual([
      { source: "batchdata", outcome: "miss", note: "No match" },
      { source: "leadmagic-mobile", outcome: "hit", note: "1 number" },
    ]);
    // Asked for the phone alone with no address on file, it stands aside and says so.
    const [alone] = await waterfall(named, [skipTrace, mobile], ["phone"]);
    expect(alone.tries[1]).toEqual({ source: "leadmagic-mobile", outcome: "skipped", note: "Needs an email to find the mobile by" });
  });

  test("the Do Not Call scrub flags listed numbers and known litigators, drops nothing, and says how many are clear", async () => {
    const bodies: unknown[] = [];
    const scrub = tracerfyDnc("tf-key", async (url, init) => {
      expect(String(url)).toBe("https://www.tracerfy.com/v2/api/dnc/lookup/");
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tf-key");
      bodies.push(JSON.parse(init!.body as string));
      return json({
        results: [
          { phone: "4325550100", hit: false, national_dnc: false, state_dnc: false, state_dnc_list: [], litigator: false, is_clean: true, credits_deducted: 5 },
          { phone: "4325550199", hit: true, national_dnc: true, state_dnc: true, state_dnc_list: ["TX", "FL"], litigator: false, is_clean: false, credits_deducted: 5 },
          { phone: "4325550177", hit: true, national_dnc: false, state_dnc: false, state_dnc_list: [], litigator: true, is_clean: false, credits_deducted: 5 },
        ],
        credits_deducted: 15,
      });
    });
    const phones = [
      { number: "4325550100", type: "mobile" as const, source: "batchdata" },
      { number: "4325550199", type: "landline" as const, source: "batchdata" },
      { number: "4325550177", type: "voip" as const, source: "batchdata" },
    ];
    // Only the best three go to the paid scrub; a fourth stays as it was.
    const r = await scrubPhones([...phones, { number: "4325550001", type: "unknown" as const, source: "batchdata" }], scrub);
    expect(bodies).toEqual([[{ phone: "4325550100" }, { phone: "4325550199" }, { phone: "4325550177" }]]);
    expect(r.phones[3]).toEqual({ number: "4325550001", type: "unknown", source: "batchdata" });
    r.phones.pop();
    expect(r.phones).toEqual([
      { number: "4325550100", type: "mobile", source: "batchdata" },
      { number: "4325550199", type: "landline", source: "batchdata", dnc: true },
      { number: "4325550177", type: "voip", source: "batchdata", litigator: true },
    ]);
    expect(r.try).toEqual({ source: "tracerfy-dnc", outcome: "hit", note: "1 of 3 clear · 1 on the Do Not Call list (FL, TX) · 1 known litigator" });
    expect((await scrubPhones(phones, tracerfyDnc(undefined))).try).toEqual({ source: "tracerfy-dnc", outcome: "skipped", note: "Not connected" });
    expect((await scrubPhones([], scrub)).try).toEqual({ source: "tracerfy-dnc", outcome: "skipped", note: "Nothing to check" });
    expect(await scrubPhones(phones, tracerfyDnc("tf-key", async () => json({ error: "Insufficient credits" }, 402)))).toEqual({ phones, try: { source: "tracerfy-dnc", outcome: "error", note: "Tracerfy DNC: HTTP 402" } });
  });

  test("a free source is still asked once the person is found, and agreement is kept on the person; a paid one is not", async () => {
    expect(samePerson({ name: "Dana Reyes" }, { name: "REYES, DANA M" })).toBe(true);
    expect(samePerson({ name: "Dana Reyes" }, { name: "Dana M. Reyes" })).toBe(true);
    expect(samePerson({ name: "Dana Reyes" }, { name: "Sam Reyes" })).toBe(false);
    expect(samePerson({ name: "Dana Reyes" }, { name: "Dana" })).toBe(false);
    const asked: string[] = [];
    const source = (name: string, person: string | undefined, free?: boolean, authority?: number) => ({
      name,
      fields: ["person" as const],
      connected: true,
      free,
      authority,
      trace: async () => (asked.push(name), person ? { person: { name: person, source: name } } : {}),
    });
    const [agree] = await waterfall(company, [source("roll", "Dana Reyes", true, 1), source("tx-comptroller", "REYES DANA", true, 3), source("other-free", "Bob Smith", true), source("cobalt", "Dana Reyes")], ["person"]);
    expect(agree.source).toBe("roll");
    expect(agree.found.person).toEqual({ name: "Dana Reyes", source: "roll", confirmedBy: ["tx-comptroller"] });
    expect(agree.tries).toEqual([
      { source: "roll", outcome: "hit", note: "Dana Reyes" },
      { source: "tx-comptroller", outcome: "hit", note: "Also names Dana Reyes" },
      { source: "other-free", outcome: "hit", note: "Names Bob Smith instead" },
      { source: "cobalt", outcome: "skipped", note: "Not needed, already found" },
    ]);
    expect(asked).toEqual(["roll", "tx-comptroller", "other-free"]);
    // The roll's guess (the LLC's mail goes to the accountant's house) loses to the state's filed record naming the manager; a weaker source disagreeing changes nothing.
    const [outranked] = await waterfall(company, [source("roll", "Pat Accountant", true, 1), source("tx-comptroller", "Dana Reyes", true, 3), source("permits", "Sam Other", true, 2)], ["person"]);
    expect(outranked.source).toBe("tx-comptroller");
    expect(outranked.found.person).toEqual({ name: "Dana Reyes", source: "tx-comptroller" });
    expect(outranked.tries).toEqual([
      { source: "roll", outcome: "hit", note: "Pat Accountant" },
      { source: "tx-comptroller", outcome: "hit", note: "Names Dana Reyes instead, and outranks the earlier source" },
      { source: "permits", outcome: "hit", note: "Names Sam Other instead" },
    ]);
    // A free source with nothing: a miss in the ledger, no confirmation.
    const [alone] = await waterfall(company, [source("roll", "Dana Reyes", true), source("tx-comptroller", undefined, true)], ["person"]);
    expect(alone.found.person!.confirmedBy).toBeUndefined();
    expect(alone.tries[1]).toEqual({ source: "tx-comptroller", outcome: "miss", note: "No match" });
  });

  test("the waterfall skips a source that can't take this owner, with the reason in the ledger, and still asks the next one", async () => {
    const picky = hunter("h-key", async () => json({ data: { email: "x@y.example" } }));
    const asked: string[] = [];
    const other = { name: "other", fields: ["email" as const], connected: true, trace: async () => (asked.push("other"), { emails: [{ email: "o@o.example", source: "other" }] }) };
    const [email] = await waterfall(company, [picky, other], ["email"]);
    expect(email.tries).toEqual([
      { source: "hunter", outcome: "skipped", note: "Needs a named person at a company" },
      { source: "other", outcome: "hit", note: "1 email" },
    ]);
    expect(email.source).toBe("other");
  });

  test("the waterfall says which source it is asking before each turn, with the turns so far, so the page can narrate", async () => {
    const said: Array<[string, string | undefined, number]> = [];
    const miss = { name: "first", fields: ["email" as const], connected: true, trace: async () => ({}) };
    const off = { name: "off", fields: ["email" as const], connected: false, trace: async () => ({}) };
    const hit = { name: "second", fields: ["email" as const], connected: true, trace: async () => ({ emails: [{ email: "o@o.example", source: "second" }] }) };
    const after = { name: "third", fields: ["email" as const], connected: true, trace: async () => ({}) };
    await waterfall(company, [miss, off, hit, after], ["email"], undefined, async (field, tries, asking) => void said.push([field, asking, tries.length]));
    // Only the sources actually asked are announced: not the one without a key, not the one after a hit.
    expect(said).toEqual([
      ["email", "first", 0],
      ["email", "second", 2],
    ]);
    // A narration that fails never stops the lookup.
    const [email] = await waterfall(company, [hit], ["email"], undefined, async () => {
      throw new Error("offline");
    });
    expect(email.source).toBe("second");
  });
});

describe("pulling a list from Claude or the office line", () => {
  test("saves the list and answers with the count, a sample and the link; Pro only", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("SITE_URL", "https://app.example");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const conn = await connection(t, co);

    const pulled = await runTool(t, conn, "pull_outreach_list", { who: "commercial", title: "Shopping center owners" });
    const data = pulled.data as { listId: string; count: number; link: string };
    expect(data.count).toBe(2);
    expect(data.link).toBe(`https://app.example/outreach/${data.listId}`);
    expect(pulled.text).toContain(`2 commercial owners in Midland County, saved as "Shopping center owners": https://app.example/outreach/${data.listId}`);
    expect(pulled.text).toContain("- Oak Plaza LLC, 1 MAIN ST, DALLAS, TX, 75201 (Commercial building worth $3M)");
    expect(pulled.text).toContain("Names and mailing addresses only");
    expect((await listsNow(t, co)).map((l) => l.title)).toEqual(["Shopping center owners"]);

    // Dollars in, a default title out; save false only counts.
    const counted = await runTool(t, conn, "pull_outreach_list", { who: "wealthy", min_value: 1_000_000, save: false });
    expect(counted.text).toContain("1 wealthy homeowners in Midland County (not saved).");
    expect((counted.data as { definition: unknown }).definition).toEqual({ county: "Midland", who: "wealthy", minValueCents: 100_000_000 });
    expect((await listsNow(t, co))).toHaveLength(1);
    await expect(runTool(t, conn, "pull_outreach_list", { who: "doctors" })).rejects.toThrow(/who must be one of/);

    const listed = await runTool(t, conn, "list_outreach_lists");
    expect(listed.text).toBe(`- Shopping center owners: 2 commercial owners, 0 done. https://app.example/outreach/${data.listId}`);

    // Off the plan: told where to start it, nothing built.
    const free = await signUp(t, "owner@free.example");
    const freeConn = await connection(t, free);
    expect(await runTool(t, freeConn, "pull_outreach_list", { who: "commercial" })).toEqual({
      text: "Outreach lists come with a funded Webb Leads account: load your lead balance at https://app.example/leads.",
      data: { locked: true },
    });
    expect((await runTool(t, freeConn, "list_outreach_lists")).data).toEqual({ locked: true });
  });
});

describe("asking in plain words", () => {
  /** Claude, stubbed with one structured answer; the request bodies it got. */
  function stubClaude(answer: unknown, status = 200) {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
        const text = typeof answer === "string" ? answer : JSON.stringify(answer);
        return new Response(JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn" }), { status });
      }),
    );
    return bodies;
  }

  test("turns the ask into a definition with a count and preview, as structured output", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const bodies = stubClaude({
      kind: "list",
      title: "Shopping center owners, Midland",
      explanation: "Owners of commercial buildings on the roll; no phone numbers, and LLC names where a company owns it.",
      definition: { who: "commercial" },
    });
    const got = await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "shopping center owners in Midland" });
    expect(got).toMatchObject({ ok: true, title: "Shopping center owners, Midland", definition: { county: "Midland", who: "commercial" }, count: 2, truncated: false });
    expect(got.ok && got.preview.map((r) => r.name)).toEqual(["Oak Plaza LLC", "City Of Midland"]);
    // One call, structured output, no forced tool, the guide cached, the ask as the message.
    expect(bodies).toHaveLength(1);
    const body = bodies[0] as { output_config: { format: { type: string } }; tool_choice?: unknown; system: Array<{ cache_control?: unknown }>; messages: Array<{ content: string }> };
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.tool_choice).toBeUndefined();
    expect(body.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(body.messages).toEqual([{ role: "user", content: "shopping center owners in Midland" }]);
  });

  test("the ask is for the page's county: the assistant is told that county's roll, and the list is of it whatever it wrote", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const bodies = stubClaude({ kind: "list", title: "Shopping center owners, Ector", explanation: "Owners of commercial buildings.", definition: { county: "Midland", who: "commercial" } });
    const got = await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "shopping center owners", county: "Ector" });
    expect(got).toMatchObject({ ok: true, definition: { county: "Ector", who: "commercial" } });
    const system = (bodies[0] as { system: Array<{ text: string }> }).system[0].text;
    expect(system).toContain("over the Ector County, Texas appraisal roll");
    expect(system).toContain("Only Ector County exists.");
    expect(system).not.toContain("Midland");
    // An unknown county is Midland's.
    stubClaude({ kind: "list", title: "Shopping center owners, Midland", explanation: "Owners of commercial buildings.", definition: { who: "commercial" } });
    expect(await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "shopping center owners", county: "Nowhere" })).toMatchObject({ definition: { county: "Midland" } });
    // Without the assistant, the words alone pick the list, in the county asked.
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "apartment owners", county: "Lubbock" })).toMatchObject({ ok: true, definition: { county: "Lubbock", who: "multifamily" } });
  });

  test("the working county is the company's: set on one device, every device reads it; only a known county", async () => {
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).county).toBe("Midland");
    await co.as.mutation(api.outreach.setCounty, { organizationId: org, county: "Ector" });
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).county).toBe("Ector");
    await expect(co.as.mutation(api.outreach.setCounty, { organizationId: org, county: "Nowhere" })).rejects.toThrow(/No such county/);
    // An owner sent to Leads from an Ector list has its property in Odessa, the county's city.
    await addParcels(t, [parcel("e1")]);
    const contactId = await t.run(async (ctx) => {
      const [user] = await ctx.db.query("users").collect();
      const listId = await ctx.db.insert("outreachLists", { organizationId: org, title: "Odessa owners", definition: { county: "Ector", who: "commercial" }, rowCount: 1, done: 0, truncated: false, createdBy: user._id, createdAt: "2026-11-01T00:00:00.000Z" });
      const locked = { status: "locked" as const };
      const parcelId = (await ctx.db.query("parcels").first())!._id;
      return ctx.db.insert("outreachContacts", { organizationId: org, key: "k", name: "Grant Ave LLC", mailing: {}, property: { parcelId, address: "400 N Grant Ave", useCode: "F1" }, properties: 1, totalValueCents: 0, why: "", kinds: ["commercial"], listIds: [listId], status: "new", createdAt: "2026-11-01T00:00:00.000Z", enrichment: { phone: locked, email: locked, person: locked } });
    });
    const leadId = await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId });
    expect(await t.run(async (ctx) => ctx.db.get(leadId))).toMatchObject({ address: "400 N Grant Ave", city: "Odessa" });
  });

  test("says what it can't do and offers the closest list; a bad answer or no key is a plain message", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    stubClaude({
      kind: "cannot",
      explanation: "The roll doesn't say what anyone does for a living.",
      closest: { definition: { who: "wealthy", min_value: 1_500_000 }, title: "Homes over $1.5M, Midland" },
    });
    expect(await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "oil executives" })).toEqual({
      ok: false,
      explanation: "The roll doesn't say what anyone does for a living.",
      suggestion: { definition: { county: "Midland", who: "wealthy", minValueCents: 150_000_000 }, title: "Homes over $1.5M, Midland" },
    });
    stubClaude("not json");
    expect(await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "a list of accountants" })).toEqual({
      ok: false,
      explanation: "The assistant couldn't answer just now. Until it is, say one of: shopping center owners, investors, property managers, apartment owners, homes over $1M, recent buyers, absentee owners.",
    });
    // No key: the words alone build the common lists, and say so; a stretch names what's missing.
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const words = await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "Property managers" });
    expect(words).toMatchObject({ ok: true, definition: { county: "Midland", who: "manager" }, title: "Property managers, Midland", count: 1 });
    expect(words.explanation).toBe("Property managers. Names and mailing addresses; no phone numbers.");
    expect(words).not.toHaveProperty("note");
    // The first working list cuts without the assistant: companies holding 3 or more, which is Nuka Hiva alone.
    const slice = await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "Company investors with 3 or more properties" });
    expect(slice).toMatchObject({ ok: true, definition: { county: "Midland", who: "investor", companyOwned: true, minParcels: 3 }, title: "Company investors with 3+ properties, Midland", count: 1 });
    expect(slice.ok && slice.preview.map((r) => r.name)).toEqual(["Nuka Hiva LLC"]);
    const stretch = await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "oil executives" });
    expect(stretch).toEqual({
      ok: false,
      explanation: "The assistant isn't connected. Until it is, say one of: shopping center owners, investors, property managers, apartment owners, homes over $1M, recent buyers, absentee owners.",
    });
    // Staff see why the words picked the list.
    const ops = await signUp(t, "ops@webb.example", { role: "staff" });
    await t.run(async (ctx) => {
      await ctx.db.patch(ops.organizationId, {
        toolsUnlockedAt: "2026-10-01T00:00:00.000Z",
      });
    });
    const seen = await ops.as.action(api.outreach.interpret, { organizationId: ops.organizationId, request: "Property managers" });
    expect(seen).toMatchObject({ ok: true, note: "The assistant isn't connected: the Convex deployment has no Anthropic key, so the words alone picked this list." });
    // The assistant errors out: the words step in too.
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    stubClaude("not json");
    expect(await co.as.action(api.outreach.interpret, { organizationId: co.organizationId, request: "landlords" })).toMatchObject({ ok: true, definition: { who: "investor" }, count: 3 });
    // Off the plan: refused before any call.
    const free = await signUp(t, "owner@free.example");
    await expect(free.as.action(api.outreach.interpret, { organizationId: free.organizationId, request: "investors" })).rejects.toThrow(/funded Webb Leads account/);
  });
});

describe("lists that keep themselves up to date", () => {
  test("when the records change, owners who newly match join the list; it says how many are new and since when", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const later = (hours: number) => vi.setSystemTime(NOW + hours * 3600_000);
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    later(1);
    // One list holding everyone it reaches, one that stopped short (2 of 3 investors), and one archived.
    const commercial = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const investors = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor", limit: 2 } });
    const wealthy = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "wealthy" } });
    await co.as.mutation(api.outreach.organizeList, { organizationId: org, listId: wealthy.listId, archived: true });
    expect(investors).toMatchObject({ rowCount: 2 });
    const check = async () => {
      const found = await t.mutation(internal.outreach.refreshLists, {});
      // The lists found due start a quarter of a second apart: wait for the last of them (the clock is frozen, timers aren't).
      for (let i = 0; i <= found.due; i++) {
        await t.finishAllScheduledFunctions(() => {});
        await new Promise((r) => setTimeout(r, 300));
      }
      await t.finishAllScheduledFunctions(() => {});
      return found;
    };
    const names = async (listId: Id<"outreachLists">) => (await co.as.query(api.outreach.contacts, { organizationId: org, listId })).rows.map((r) => r.name);
    const view = async (listId: Id<"outreachLists">) => (await co.as.query(api.outreach.lists, { organizationId: org })).find((l) => l.id === listId)!;

    // The records haven't changed since the lists were made: nothing to do.
    later(2);
    expect(await check()).toEqual({ due: 0, done: true });

    // The next roll has a new shopping center, owned by a company (so an investor too, ranking second), and a new $2M home.
    later(24);
    await addParcels(t, [
      parcel("30", { owner: "LOOP PLAZA LP", companyOwned: true, ownerOccupied: false, useCode: "F1", siteAddress: "30 LOOP 250", street: "LOOP 250", marketValueCents: 500_000_000, mailing: { address: "9 ELM ST", city: "DALLAS", state: "TX", zip: "75201" } }),
      parcel("31", { owner: "HALE GRACE", marketValueCents: 200_000_000 }),
    ]);
    await rebuild(t);
    later(26);
    // The two live lists are due; the archived one is left as it was.
    expect(await check()).toEqual({ due: 2, done: true });
    expect(await names(commercial.listId)).toEqual(["Loop Plaza LP", "Oak Plaza LLC", "City Of Midland"]);
    // The list that stopped short covers the same stretch again: the newcomer ranks inside it and joins; nobody is taken off.
    expect(await names(investors.listId)).toEqual(["Nuka Hiva LLC", "Loop Plaza LP", "Oak Plaza LLC"]);
    expect(await names(wealthy.listId)).toEqual(["Vance Robert & Linda"]);
    const since = new Date(NOW + 26 * 3600_000).toISOString();
    expect(await view(commercial.listId)).toMatchObject({ rowCount: 3, total: 3, fresh: { since, count: 1 } });
    // Already one of the company's owners by then (the other list took it first, or this one did): it still counts as joining.
    expect(await view(investors.listId)).toMatchObject({ rowCount: 3, total: 4, fresh: { since, count: 1 } });
    expect((await view(wealthy.listId)).fresh).toBeUndefined();
    // One owner, on both lists.
    const loop = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows.filter((r) => r.name === "Loop Plaza LP");
    expect(loop).toHaveLength(1);
    expect([...loop[0].listIds].sort()).toEqual([commercial.listId, investors.listId].sort());
    // On the list's own view each owner says when it joined, so the page can show just the new ones.
    const page = await co.as.query(api.outreach.contactsPage, { organizationId: org, listId: commercial.listId });
    expect(page.rows.filter((r) => r.joinedAt !== undefined && r.joinedAt >= since).map((r) => r.name)).toEqual(["Loop Plaza LP"]);
    expect(page.rows.every((r) => r.joinedAt !== undefined)).toBe(true);
    // All owners doesn't say (an owner can be on several lists).
    expect((await co.as.query(api.outreach.contactsPage, { organizationId: org })).rows.every((r) => r.joinedAt === undefined)).toBe(true);

    // Checked: nothing more until the records change again.
    later(27);
    expect(await check()).toEqual({ due: 0, done: true });
    // "Load the next" still picks up where the list left off, with nobody twice.
    await co.as.mutation(api.outreach.extend, { organizationId: org, listId: investors.listId });
    expect(await names(investors.listId)).toEqual(["Nuka Hiva LLC", "Loop Plaza LP", "Oak Plaza LLC", "Park Holdings LP"]);

    // A list of the city's daily records is due after the morning's pass too; a list off the roll isn't.
    const daily = await t.run(async (ctx) => {
      const [user] = await ctx.db.query("users").collect();
      const listId = await ctx.db.insert("outreachLists", { organizationId: org, title: "Code violations", definition: { county: "Midland", who: "violation" as const }, rowCount: 0, total: 0, done: 0, truncated: false, createdBy: user._id, createdAt: new Date().toISOString() });
      await ctx.db.insert("permitSources", { source: "midland-owners-records", syncedAt: new Date(NOW + 30 * 3600_000).toISOString(), fetched: 0, added: 0, updated: 0 });
      return listId;
    });
    later(31);
    expect(await check()).toEqual({ due: 1, done: true });
    expect(await t.run(async (ctx) => (await ctx.db.get(daily))?.refreshedAt)).toBe(new Date(NOW + 31 * 3600_000).toISOString());

    // More join a few days on: counted with the earlier ones, from the same day.
    later(24 * 3);
    await addParcels(t, [parcel("32", { owner: "WADLEY CENTER LLC", companyOwned: true, ownerOccupied: false, useCode: "F1", siteAddress: "32 WADLEY AV", street: "WADLEY AV", marketValueCents: 90_000_000, mailing: { address: "2 OAK ST", city: "AUSTIN", state: "TX", zip: "78701" } })]);
    await rebuild(t);
    later(24 * 3 + 2);
    await check();
    expect(await view(commercial.listId)).toMatchObject({ rowCount: 4, fresh: { since, count: 2 } });
    // A week after the last of them, the list stops calling them new.
    later(24 * 11);
    expect((await view(commercial.listId)).fresh).toBeUndefined();

    // A company off the plan: its lists are left alone.
    await addParcels(t, [parcel("33", { owner: "GARFIELD SHOPS LLC", companyOwned: true, ownerOccupied: false, useCode: "F1", siteAddress: "33 GARFIELD ST", street: "GARFIELD ST", marketValueCents: 80_000_000, mailing: { address: "3 OAK ST", city: "AUSTIN", state: "TX", zip: "78701" } })]);
    await rebuild(t);
    await t.run(async (ctx) => ctx.db.patch(org, { toolsUnlockedAt: undefined }));
    later(24 * 11 + 2);
    expect(await check()).toEqual({ due: 0, done: true });
  });
});

describe("the owners a page at a time", () => {
  test("a list, All owners and Not on a list each read in pages: every owner once, the same rows as the whole read, the facts on the first page", async () => {
    vi.stubEnv("OUTREACH_PAGE", "2");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    const commercial = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const investor = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const whole = async (args: { listId?: Id<"outreachLists">; unlisted?: boolean } = {}) => await co.as.query(api.outreach.contacts, { organizationId: org, ...args });
    // An owner sent to Leads (its stage shows), one with a note that then loses its only list (on no list).
    const before = (await whole()).rows;
    await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: before.find((r) => r.name === "Oak Plaza LLC")!.id });
    const paged = async (args: { listId?: Id<"outreachLists">; unlisted?: boolean } = {}) => {
      const rows = [];
      const sizes = [];
      let cursor: string | null = null;
      let facts;
      do {
        const page: Awaited<ReturnType<typeof co.as.query<typeof api.outreach.contactsPage>>> = await co.as.query(api.outreach.contactsPage, { organizationId: org, ...args, cursor });
        // Only the first page carries the facts.
        if (cursor === null) facts = page.facts;
        else expect(page.facts).toBeUndefined();
        rows.push(...page.rows);
        sizes.push(page.rows.length);
        cursor = page.cursor;
      } while (cursor);
      return { rows, sizes, facts: facts! };
    };
    // Sorted by id, without when each joined its list: only a list's own paged view says that.
    const byId = <T extends { id: string; joinedAt?: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id)).map(({ joinedAt: _joinedAt, ...row }) => row);

    // All four owners, two a page; the same rows the whole read gives (related owners, lead stage, known matches and all).
    const all = await paged();
    expect(all.sizes.filter((n) => n > 0)).toEqual([2, 2]);
    expect(byId(all.rows)).toEqual(byId((await whole()).rows));
    expect(all.rows.find((r) => r.name === "Oak Plaza LLC")).toMatchObject({ status: "lead", leadStage: "new" });
    // Newest first, as the whole read orders All owners.
    expect(all.rows.map((r) => r.createdAt)).toEqual([...all.rows.map((r) => r.createdAt)].sort().reverse());
    // The first page's facts: the balance, the prices, where the live feed picks up; no definition without a list.
    const { rows: _rows, coverage: _coverage, asOf: _asOf, ...facts } = await whole();
    expect(all.facts).toMatchObject(facts);
    expect(all.facts.asOf).toEqual(expect.any(String));
    expect(all.facts.definition).toBeUndefined();

    // One list: its three owners in the list's own order (as they were added), with its definition for the page to order by.
    const list = await paged({ listId: investor.listId });
    expect(list.sizes).toEqual([2, 1]);
    expect(list.rows.map((r) => r.id)).toEqual((await whole({ listId: investor.listId })).rows.map((r) => r.id));
    expect(list.facts.definition).toEqual({ county: "Midland", who: "investor" });
    expect(byId((await paged({ listId: commercial.listId })).rows)).toEqual(byId((await whole({ listId: commercial.listId })).rows));

    // Sister companies show as related though they're on another page (read by family, not from the page).
    const nuka = list.rows.find((r) => r.name === "Nuka Hiva LLC")!;
    expect(nuka.related).toEqual((await whole()).rows.find((r) => r.id === nuka.id)!.related);

    // Not on a list: a worked owner whose only list was deleted.
    const lone = list.rows.find((r) => r.listIds.length === 1)!;
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: lone.id, status: "new", note: "Call in spring" });
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: investor.listId });
    const none = await paged({ unlisted: true });
    expect(none.rows.map((r) => r.id)).toEqual([lone.id]);
    expect(none.facts.unlisted).toBe(1);
    expect(byId(none.rows)).toEqual(byId((await whole({ unlisted: true })).rows));
    // A list that's gone (or another company's) has no owners; and it's all for Pro members.
    expect((await co.as.query(api.outreach.contactsPage, { organizationId: org, listId: investor.listId })).rows).toEqual([]);
    const free = await signUp(t, "owner@free.example");
    await expect(free.as.query(api.outreach.contactsPage, { organizationId: free.organizationId })).rejects.toThrow(/funded Webb Leads account/);
  });
});

describe("deleting a long list", () => {
  test("its owners come off a step at a time in the background; it's gone from the lists at once, and the same owners stay as in one go", async () => {
    vi.stubEnv("OUTREACH_REMOVE_PAGE", "2");
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    const commercial = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const investor = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const rows = (await co.as.query(api.outreach.contacts, { organizationId: org, listId: investor.listId })).rows;
    expect(rows).toHaveLength(3);
    // One owner on the investor list alone is worked (a note); the one on both lists is too.
    const alone = rows.filter((r) => r.listIds.length === 1);
    expect(alone).toHaveLength(2);
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: alone[0].id, status: "new", note: "Call in spring" });
    const names = async () => (await t.run(async (ctx) => ctx.db.query("outreachContacts").collect())).map((c) => [c.name, c.listIds.length]).sort();
    const before = await names();
    expect(before).toHaveLength(4);

    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: investor.listId });
    // Two owners handled, one to go: the list is gone from the lists already, and can't be deleted or loaded further again.
    expect((await co.as.query(api.outreach.lists, { organizationId: org })).map((l) => l.id)).toEqual([commercial.listId]);
    expect(await t.run(async (ctx) => (await ctx.db.get(investor.listId))?.removing)).toEqual({ alsoWorked: false });
    await expect(co.as.mutation(api.outreach.remove, { organizationId: org, listId: investor.listId })).rejects.toThrow(/No such list/);
    await expect(co.as.mutation(api.outreach.extend, { organizationId: org, listId: investor.listId })).rejects.toThrow(/No such list/);
    expect(await co.as.mutation(api.outreach.tally, { organizationId: org })).toEqual({ counting: 1 });
    await t.finishAllScheduledFunctions(() => {});

    // Done: the list itself and its membership rows are gone; the worked owner stays on no list, the unworked one went,
    // and the owner of both lists is on the commercial list alone.
    expect(await t.run(async (ctx) => ctx.db.get(investor.listId))).toBeNull();
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachMembers").withIndex("by_list", (q) => q.eq("listId", investor.listId)).collect()).length)).toBe(0);
    expect(await names()).toEqual(
      before
        .filter(([name]) => name !== alone[1].name)
        .map(([name, n]) => [name, name === alone[0].name ? 0 : name === "Oak Plaza LLC" ? 1 : n])
        .sort(),
    );
    const kept = await t.run(async (ctx) => (await ctx.db.query("outreachContacts").collect()).find((c) => c.name === alone[0].name)!);
    expect(kept).toMatchObject({ listIds: [], onLists: 0, kinds: [] });
  });
});

describe("a list's numbers, kept on the list", () => {
  test("counted from the list's own owners, in pages; the page's ask counts only the lists a changed owner is on", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const later = (seconds: number) => vi.setSystemTime(NOW + seconds * 1000);
    const t = setup();
    await addParcels(t, ROLL);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    const commercial = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "commercial" } });
    const investor = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const stored = async () => Object.fromEntries((await co.as.query(api.outreach.lists, { organizationId: org })).map((l) => [l.who, [l.done, l.worked, l.results.sent]]));
    const ask = async () => {
      const asked = await co.as.mutation(api.outreach.tally, { organizationId: org });
      await t.finishAllScheduledFunctions(() => {});
      return asked.counting;
    };
    // Not counted yet: a new list shows nobody worked. The first ask counts both.
    expect(await stored()).toEqual({ commercial: [0, 0, 0], investor: [0, 0, 0] });
    later(1);
    expect(await ask()).toBe(2);
    // Nothing has changed since: nothing to count.
    later(2);
    expect(await ask()).toBe(0);

    // An owner on the commercial list alone is skipped: only that list is counted again.
    const rows = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const city = rows.find((r) => r.name === "City Of Midland")!;
    const oak = rows.find((r) => r.name === "Oak Plaza LLC")!;
    expect(city.listIds).toEqual([commercial.listId]);
    expect(oak.listIds).toEqual([commercial.listId, investor.listId]);
    await co.as.mutation(api.outreach.setStatus, { organizationId: org, contactId: city.id, status: "skip" });
    // Until the page asks, the numbers are the last count's.
    expect(await stored()).toEqual({ commercial: [0, 0, 0], investor: [0, 0, 0] });
    later(3);
    expect(await ask()).toBe(1);
    // Worked, and only this list holds it.
    expect(await stored()).toEqual({ commercial: [1, 1, 0], investor: [0, 0, 0] });

    // An owner on both lists goes to Leads: both are counted, and it's worked on each but held by neither alone.
    await co.as.mutation(api.outreach.sendToLeads, { organizationId: org, contactId: oak.id });
    later(4);
    expect(await ask()).toBe(2);
    expect(await stored()).toEqual({ commercial: [2, 1, 1], investor: [1, 0, 1] });

    // A count reads the list a page at a time and lands the same numbers, whatever was there.
    await t.run(async (ctx) => ctx.db.patch(investor.listId, { done: 99, kept: 99 }));
    await t.mutation(internal.outreach.recount, { listId: investor.listId, page: 1 });
    expect((await stored()).investor).toEqual([99, 99, 1]);
    await t.finishAllScheduledFunctions(() => {});
    expect(await stored()).toEqual({ commercial: [2, 1, 1], investor: [1, 0, 1] });

    // A lead deleted in Leads touches no owner: a count gone old picks it up when the page next asks.
    await t.run(async (ctx) => {
      for (const l of await ctx.db.query("leads").collect()) await ctx.db.delete(l._id);
    });
    later(60);
    expect(await ask()).toBe(0);
    later(20 * 60);
    expect(await ask()).toBe(2);
    expect(await stored()).toEqual({ commercial: [2, 1, 0], investor: [1, 0, 0] });

    // The other list is deleted: the one left is counted again (an owner of both changed, and owners were removed).
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId: investor.listId });
    later(20 * 60 + 1);
    expect(await ask()).toBe(1);
    // Oak Plaza, its lead gone, is New again as the page shows it; but its status still reads sent to Leads, as before.
    expect(await stored()).toEqual({ commercial: [2, 1, 0] });

    // The deploy counts the lists saved before their numbers were kept; one already counted is left alone.
    expect(await t.mutation(internal.outreach.recountAll, {})).toEqual({ counting: 0, done: true });
    await t.run(async (ctx) => ctx.db.patch(commercial.listId, { countedAt: undefined, done: 0 }));
    expect(await t.mutation(internal.outreach.recountAll, {})).toEqual({ counting: 1, done: true });
    await t.finishAllScheduledFunctions(() => {});
    expect((await stored()).commercial[0]).toBe(2);
  });
});

describe("everything an owner holds", () => {
  test("an owner's sheet shows what they sold before, and a name on a deed opens what that owner holds and sold", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const loftsMail = { address: "100 W WALL ST", city: "MIDLAND", state: "TX", zip: "79701" };
    const ids = await addParcels(t, [
      parcel("a1", { owner: "WALL STREET LOFTS LLC", companyOwned: true, ownerOccupied: false, siteAddress: "400 N MAIN ST", marketValueCents: 90_000_000, mailing: loftsMail }),
      parcel("a2", { owner: "WALL STREET LOFTS LLC", companyOwned: true, ownerOccupied: false, siteAddress: "7 OAK AVE", marketValueCents: 60_000_000, mailing: loftsMail }),
      parcel("x1", { owner: "BUYER CO LLC", companyOwned: true, ownerOccupied: false, siteAddress: "900 W OHIO AVE", marketValueCents: 20_000_000, mailing: { address: "PO BOX 1", city: "MIDLAND", state: "TX", zip: "79702" } }),
      // Buyer Co sold another place on, to Third Party: the second ring of Lofts' map.
      parcel("z1", { owner: "THIRD PARTY LLC", companyOwned: true, ownerOccupied: false, siteAddress: "5 ELM ST", marketValueCents: 10_000_000, mailing: { address: "PO BOX 3", city: "MIDLAND", state: "TX", zip: "79703" } }),
    ]);
    await t.run(async (ctx) => {
      // Lofts bought 400 N Main from Previous Holder (the first row, Lofts to itself, is no sale); Lofts sold 900 W Ohio to Buyer Co.
      await ctx.db.patch(ids.a1, { deeds: [{ seller: "WALL STREET LOFTS LLC", date: "2020-01-01" }, { seller: "PREVIOUS HOLDER LP", date: "2019-05-05" }] });
      await ctx.db.patch(ids.x1, { deeds: [{ seller: "WALL STREET LOFTS LLC", date: "2024-03-01" }, { seller: "OLD OWNER JANE", date: "2010-01-01" }] });
      await ctx.db.patch(ids.z1, { deeds: [{ seller: "BUYER CO LLC", date: "2025-02-01" }] });
    });
    await rebuild(t);
    await t.mutation(internal.parcels.fileOwners, {});
    await t.finishAllScheduledFunctions(() => {});
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const owners = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const mine = owners.find((r) => r.name.startsWith("Wall Street Lofts"))!;

    const sheet = await co.as.query(api.outreach.properties, { organizationId: org, contactId: mine.id as never });
    expect(sheet.deals).toBe(true);
    expect(sheet.rows.map((r) => r.address)).toEqual(["400 N Main St", "7 Oak Ave"]);
    expect(sheet.rows[0].deeds?.map((d) => d.date)).toEqual(["2019-05-05"]);
    expect(sheet.soldBefore).toHaveLength(1);
    expect(sheet.soldBefore[0]).toMatchObject({ address: "900 W Ohio Ave", sold: { date: "2024-03-01" } });
    expect(sheet.soldBefore[0].sold.to).toMatch(/buyer co/i);

    // Tapping the buyer: what they hold now, with who they bought it from.
    const buyer = await co.as.query(api.outreach.person, { organizationId: org, contactId: mine.id as never, name: sheet.soldBefore[0].sold.to });
    expect(buyer.holds.map((h) => h.address)).toEqual(["900 W Ohio Ave"]);
    expect(buyer.holds[0].deeds?.[0].seller).toMatch(/wall street lofts/i);
    expect(buyer.sold.map((x) => x.address)).toEqual(["5 Elm St"]);
    // Tapping Lofts from there comes back round: both properties, and the sale.
    const back = await co.as.query(api.outreach.person, { organizationId: org, contactId: mine.id as never, name: buyer.holds[0].deeds![0].seller });
    expect(back.holds.map((h) => h.address)).toEqual(["400 N Main St", "7 Oak Ave"]);
    expect(back.holdsTotal).toBe(2);
    expect(back.sold.map((x) => x.address)).toEqual(["900 W Ohio Ave"]);
    // The map around Lofts: who they bought from and sold to, then the next name out from the buyer.
    const map = await co.as.query(api.outreach.connections, { organizationId: org, contactId: mine.id as never });
    const ring = (n: number) => map.nodes.filter((x) => x.ring === n).map((x) => x.name).sort();
    expect(ring(0)).toHaveLength(1);
    expect(ring(0)[0]).toMatch(/wall street lofts/i);
    expect(ring(1).map((x) => x.toLowerCase())).toEqual(["buyer co llc", "previous holder lp"]);
    expect(ring(2).map((x) => x.toLowerCase())).toEqual(["third party llc"]);
    expect(map.links.map((l) => [l.from, l.to, l.address]).sort()).toEqual([
      [ownerKey("BUYER CO LLC"), ownerKey("THIRD PARTY LLC"), "5 Elm St"],
      [ownerKey("PREVIOUS HOLDER LP"), ownerKey("WALL STREET LOFTS LLC"), "400 N Main St"],
      [ownerKey("WALL STREET LOFTS LLC"), ownerKey("BUYER CO LLC"), "900 W Ohio Ave"],
    ]);
    // Re-centred on the buyer: Lofts and Third Party around it.
    const recentred = await co.as.query(api.outreach.connections, { organizationId: org, contactId: mine.id as never, name: "Buyer Co LLC" });
    expect(recentred.nodes.filter((x) => x.ring === 1).map((x) => x.name.toLowerCase()).sort()).toEqual(["third party llc", "wall street lofts llc"]);
    // Someone no longer on the roll holds nothing here.
    const gone = await co.as.query(api.outreach.person, { organizationId: org, contactId: mine.id as never, name: "Previous Holder LP" });
    expect(gone.holds).toEqual([]);
    vi.useRealTimers();
  });

  test("an owner's properties are listed from the roll, the most valuable first; parcels read before are filed in the background", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const lofts = (id: string, street: string, value: number) =>
      parcel(id, { owner: "WALL STREET LOFTS LLC", companyOwned: true, ownerOccupied: false, siteAddress: street, marketValueCents: value, mailing: { address: "100 W WALL ST", city: "MIDLAND", state: "TX", zip: "79701" } });
    await addParcels(t, [
      lofts("a1", "12 ELM ST", 30_000_000),
      lofts("a2", "400 N MAIN ST", 90_000_000),
      lofts("a3", "7 OAK AVE", 60_000_000),
      // The same name billed somewhere else is another owner row, and none of these.
      parcel("b1", { owner: "WALL STREET LOFTS LLC", companyOwned: true, ownerOccupied: false, siteAddress: "9 PINE ST", mailing: { address: "PO BOX 9", city: "DALLAS", state: "TX", zip: "75201" } }),
      parcel("c1", { owner: "SOMEONE ELSE LLC", companyOwned: true, ownerOccupied: false, siteAddress: "1 CEDAR ST", mailing: { address: "100 W WALL ST", city: "MIDLAND", state: "TX", zip: "79701" } }),
    ]);
    await rebuild(t);
    const co = await proCompany(t);
    const org = co.organizationId;
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    const owners = (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    const mine = owners.find((r) => r.name.startsWith("Wall Street Lofts") && r.properties === 3)!;
    const ask = (contactId: string) => co.as.query(api.outreach.properties, { organizationId: org, contactId: contactId as never });

    // Parcels the test saved straight into the table carry no owner key yet, as the ones read before this don't: nothing
    // to list, and the sheet is told so rather than shown an empty list.
    await t.run(async (ctx) => {
      for (const p of await ctx.db.query("parcels").collect()) await ctx.db.patch(p._id, { ownerKey: undefined, mailKey: undefined });
    });
    expect(await ask(mine.id)).toMatchObject({ rows: [], total: 3, filed: false });

    // Filing goes a page at a time, the rest in the background, and then has nothing left to do.
    expect(await t.mutation(internal.parcels.fileOwners, { page: 2 })).toEqual({ county: "Midland", filed: 2, done: false });
    await t.finishAllScheduledFunctions(() => {});
    expect(await t.mutation(internal.parcels.fileOwners, {})).toMatchObject({ filed: 0 });
    await t.finishAllScheduledFunctions(() => {});

    const list = await ask(mine.id);
    expect(list.rows.map((r) => [r.address, r.valueCents])).toEqual([
      ["400 N Main St", 90_000_000],
      ["7 Oak Ave", 60_000_000],
      ["12 Elm St", 30_000_000],
    ]);
    expect(list).toMatchObject({ total: 3, more: false, filed: true, city: "Midland" });
    // The top of the list is the property the owner's row already showed.
    expect(mine.property!.address.toUpperCase()).toBe("400 N MAIN ST");

    // A parcel read from the roll afterwards is filed as it's saved.
    await t.mutation(internal.parcels.upsert, {
      rows: [{ cadId: "R-NEW", useCode: "A1", siteAddress: "55 BIRCH LN", addressKey: "55 BIRCH LN", looseKey: "55 BIRCH", owner: "WALL STREET LOFTS LLC", mailing: { address: "100 W WALL ST", city: "MIDLAND", state: "TX", zip: "79701" }, ownerOccupied: false, companyOwned: true, marketValueCents: 10_000_000 }],
    });
    expect((await ask(mine.id)).rows.map((r) => r.address)).toEqual(["400 N Main St", "7 Oak Ave", "12 Elm St", "55 Birch Ln"]);

    // Another company can't read this one's owners.
    const other = await proCompany(t, "other@roof.example");
    await expect(other.as.query(api.outreach.properties, { organizationId: other.organizationId, contactId: mine.id as never })).rejects.toThrow();
    vi.useRealTimers();
  });

  test("a land list reads the land owners off the roll; a texting export leaves out anyone on the Do Not Call lists", async () => {
    const t = setup();
    const dallas = { address: "1 MAIN ST", city: "DALLAS", state: "TX", zip: "75201" };
    await addParcels(t, [
      parcel("r1", { owner: "RANCHER JOE", mailing: dallas, useCode: "D1", siteAddress: "ALL, SEC 17, BLK 39-T3S", street: undefined, acres: 640, marketValueCents: 19_200_000, ownerOccupied: false }),
      parcel("r2", { owner: "RANCHER JOE", mailing: dallas, useCode: "E4", siteAddress: "500 E COUNTY RD 140", street: "COUNTY RD 140", acres: 40, marketValueCents: 30_000_000, ownerOccupied: false }),
      parcel("l1", { owner: "LOT HOLDINGS LLC", companyOwned: true, useCode: "C1", siteAddress: "2 B ST", street: "B ST", acres: 0.25, marketValueCents: 4_000_000, ownerOccupied: false, mailing: { address: "PO BOX 5", city: "MIDLAND", state: "TX", zip: "79702" } }),
      parcel("h1", { owner: "COLE JANE" }),
    ]);
    await rebuild(t);
    await t.mutation(internal.parcels.fileOwners, {});
    await t.finishAllScheduledFunctions(() => {});
    const co = await proCompany(t);
    const org = co.organizationId;
    const names = async (definition: Record<string, unknown>) => {
      await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "land", ...definition } as never });
      return (await co.as.query(api.outreach.contacts, { organizationId: org })).rows;
    };
    const rural = await names({ land: "rural", minAcres: 100 });
    expect(rural.map((r) => [r.name, r.properties, r.property?.address, r.why])).toEqual([["Rancher Joe", 2, "All, Sec 17, Blk 39-T3s", "2 rural tracts, 680 acres in all, the most valuable worth $300K; last bought Apr 2018"]]);
    // Everything they hold, land and all, with its acres.
    const held = await co.as.query(api.outreach.properties, { organizationId: org, contactId: rural[0].id as never });
    expect(held.rows.map((r) => [r.useCode, r.acres])).toEqual([["E4", 40], ["D1", 640]]);
    // Every land owner: the lot company too, and never the homeowner.
    expect((await names({})).map((r) => r.name).sort()).toEqual(["Lot Holdings LLC", "Rancher Joe"]);
    // The investor list is what it was before land: a company whose only holding is a lot isn't on it.
    await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "investor" } });
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).rows.some((r) => r.kinds.includes("investor"))).toBe(false);

    // A number someone asked us not to call again is not texted either; one that can't be read as a number isn't used.
    await t.run(async (ctx) => {
      await ctx.db.insert("doNotCall", { phone: "4325550400", list: "asked", addedAt: "2026-11-01T00:00:00.000Z" });
    });
    expect(await co.as.query(api.outreach.textBlocked, { organizationId: org, phones: ["4325550100", "(432) 555-0400", "12"] })).toEqual({ blocked: ["(432) 555-0400", "12"] });
    // Another company can't ask through this one.
    const other = await proCompany(t, "other@roof.example");
    await expect(other.as.query(api.outreach.textBlocked, { organizationId: org, phones: [] })).rejects.toThrow();
  });
});
