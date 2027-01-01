import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { DEFINITION_SCHEMA, definitionFromArgs, mailKey, ownerKey } from "./lib/outreach";
import { addressKey, looseKey } from "./lib/parcels";
import { moneyCents, parseRecords, readRecordFile, type RecordKind } from "./lib/signals";
import { draftFacts } from "./emailOutreach";
import { WHOLESALE_KEYS, kindsOn, mergeWholesale, type WholesaleKey } from "./lib/wholesale";
import { UPLOAD_CHUNK } from "./signals";
import { setup, signUp } from "./test.setup";

const NOW = Date.parse("2026-12-24T15:00:00.000Z");
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type T = ReturnType<typeof setup>;
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

async function parcel(t: T, site: string, owner: string, over: Record<string, unknown> = {}) {
  const county = (over.county as string) ?? "Midland";
  const mailing = (over.mailing as { address: string; zip?: string }) ?? { address: site, city: "MIDLAND", state: "TX", zip: "79701" };
  return (await t.run((ctx) =>
    ctx.db.insert("parcels", {
      county, cadId: `T:${site}`, useCode: "A1", siteAddress: site, addressKey: addressKey(site), looseKey: looseKey(site), owner,
      ownerKey: `${ownerKey(owner)}|${mailKey(mailing) ?? ""}`, ownerOccupied: true, companyOwned: false, marketValueCents: 20_000_000,
      deedDate: "2018-04-02", importedAt: "2026-12-01T00:00:00.000Z", ...over, mailing,
    }),
  )) as Id<"parcels">;
}

type Client = Awaited<ReturnType<typeof signUp>>["as"];
/** A file as it is saved (recordFilesRun.ts): read whole, then in steps. */
async function upload(as: Client, kind: RecordKind, text: string, county = "Midland", source?: "cad") {
  const file = readRecordFile(text, kind);
  const uploadId = await as.mutation(internal.signals.startUpload, { county, kind, rows: file.rows.length, source, startedBy: await as.run(async (ctx) => (await ctx.db.query("users").first())!._id) });
  const unmatched = [];
  let added = 0;
  let already = 0;
  for (let offset = 0; offset < file.rows.length; offset += UPLOAD_CHUNK) {
    const r = await as.mutation(internal.signals.uploadRows, { uploadId, offset, rows: file.rows.slice(offset, offset + UPLOAD_CHUNK) });
    added += r.added;
    already += r.already;
    unmatched.push(...r.unmatched);
  }
  return { uploadId, added, already, unmatched, ...(await as.mutation(internal.signals.finishUpload, { uploadId })) };
}

async function staffCompany(t: T, email = "ops@webb.example") {
  const co = await signUp(t, email, { role: "staff" });
  await t.run((ctx) => ctx.db.patch(co.organizationId, { toolsUnlockedAt: "2026-10-01T00:00:00.000Z" }));
  return co;
}
const def = (wholesale: WholesaleKey, county = "Midland") => ({ county, who: "wholesale" as const, wholesale });
const names = async (co: Awaited<ReturnType<typeof staffCompany>>, key: WholesaleKey) =>
  (await co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: def(key) })).rows.map((r) => r.name);

describe("reading what the county offices send", () => {
  test("the property's address, never the owner's mailing address; title lines, totals and repeated headings skipped", () => {
    const text = [
      "Midland Central Appraisal District,,,,,",
      "Delinquent Tax Roll,Printed 12/20/2026,,,,",
      "Account Number,Owner Name,Mailing Address,Property Address,Tax Year,Total Due",
      'R000000001,"SMITH, JOHN",PO BOX 1,100 MAIN STREET,2023,"$1,200.50"',
      "Account Number,Owner Name,Mailing Address,Property Address,Tax Year,Total Due",
      'R000000001,"SMITH, JOHN",PO BOX 1,100 MAIN STREET,2024,"$1,300.00"',
      "R000000002,LOT HOLDINGS LLC,PO BOX 2,0 ELM ST,2021-2024,900",
      "R000000003,PAID UP,PO BOX 3,5 OAK ST,2024,0.00",
      "Grand Total,,,,,3400.50",
    ].join("\n");
    const file = readRecordFile(text, "tax_delinquent");
    expect(file).toMatchObject({ read: 4, empty: 0, paid: 1 });
    expect(file.rows).toMatchObject([
      { caseNumber: "R000000001", owner: "SMITH, JOHN", address: "100 MAIN STREET", owedCents: 250_050, yearsOwed: 2 },
      { caseNumber: "R000000002", owner: "LOT HOLDINGS LLC", address: "0 ELM ST", owedCents: 90_000, yearsOwed: 4 },
    ]);
  });

  test("the same line printed twice isn't twice the debt; copied out of a spreadsheet with tabs", () => {
    const line = "77\tSMITH JOHN\t100 MAIN ST\t2024\t500.00";
    const file = readRecordFile(`Acct\tOwner\tSitus\tYear\tBalance\n${line}\n${line}`, "tax_delinquent");
    expect(file.rows).toMatchObject([{ caseNumber: "77", owedCents: 50_000, yearsOwed: 1 }]);
  });

  test("a probate names its executor; an eviction's owner is the landlord, never the tenant", () => {
    expect(parseRecords("Cause No,Decedent,Executor,Executor Address,Date Filed\nP-1,Mary Jones,Ann Jones,9 Elm St,11/2/2026", "probate")).toMatchObject([
      { caseNumber: "P-1", owner: "Mary Jones", contactName: "Ann Jones", date: "2026-11-02" },
    ]);
    const [e] = parseRecords("Case,Plaintiff,Defendant,Address,Filed\nE-1,Lee Landlord,Tim Tenant,7 Oak St,11/3/2026", "eviction");
    expect(e).toMatchObject({ owner: "Lee Landlord", address: "7 Oak St" });
    expect(parseRecords("Case,Defendant,Address\nE-1,Tim Tenant,7 Oak St", "eviction")[0].owner).toBeUndefined();
  });

  test("a pasted list of addresses isn't mistaken for a heading", () => {
    expect(parseRecords("100 MAIN STREET\n200 OAK STREET").map((r) => r.address)).toEqual(["100 MAIN STREET", "200 OAK STREET"]);
  });

  test("a court's list names the case: who died, both spouses, the landlord; nothing when it isn't plain", () => {
    const read = (kind: RecordKind, style: string) => readRecordFile(`Case Number,Style,File Date\nC1,"${style}",12/1/2026`, kind).rows.map((r) => r.owner);
    expect(read("probate", "IN THE ESTATE OF JOHN Q. DOE, DECEASED")).toEqual(["JOHN Q. DOE"]);
    expect(read("probate", "In the Guardianship of Ann Roe, an Incapacitated Person")).toEqual([]);
    expect(read("divorce", "IN THE MATTER OF THE MARRIAGE OF JANE DOE AND JOHN DOE AND IN THE INTEREST OF A.D., A CHILD")).toEqual(["JANE DOE", "JOHN DOE"]);
    expect(read("divorce", "Jane Doe vs. John Doe")).toEqual(["Jane Doe", "John Doe"]);
    expect(read("eviction", "ELM RENTALS LLC vs. RICH ROE ET AL")).toEqual(["ELM RENTALS LLC"]);
    expect(read("eviction", "RICH ROE")).toEqual([]);
    expect(read("lis_pendens", "FIRST BANK V. JOHN DOE, ET AL")).toEqual(["JOHN DOE"]);
    const file = readRecordFile("Case Number,Style,File Date\nF1,IN THE MATTER OF THE MARRIAGE OF JANE DOE AND JOHN DOE,12/1/2026", "divorce");
    expect(file).toMatchObject({ read: 1, empty: 0, rows: [{ caseNumber: "F1", date: "2026-12-01" }, { caseNumber: "F1" }] });
  });

  test("foreclosure notices in a lis pendens file are left out and counted", () => {
    const file = readRecordFile("Instrument,Type,Grantor,Address\n1,LIS PENDENS,DOE JOHN,1 MAIN ST\n2,NOTICE OF SUBSTITUTE TRUSTEE SALE,ROE ANN,2 MAIN ST", "lis_pendens");
    expect(file).toMatchObject({ read: 2, foreclosures: 1 });
    expect(file.rows.map((r) => r.owner)).toEqual(["DOE JOHN"]);
  });

  test("money as offices write it", () => {
    expect(["$1,234.56", "0", "(12.00)", ".5", "n/a", ""].map(moneyCents)).toEqual([123_456, 0, -1200, 50, undefined, undefined]);
  });

  test("a file of more than 5,000 rows is read whole", () => {
    const rows = Array.from({ length: 6200 }, (_, i) => `${i},OWNER ${i},${i + 1} MAIN ST,100`);
    expect(readRecordFile(`Account,Owner,Property Address,Amount Due\n${rows.join("\n")}`, "tax_delinquent").rows).toHaveLength(6200);
  });
});

describe("uploading a county file", () => {
  test("steps past the first; a lost or repeated step is refused, and an unfinished file can't be closed", async () => {
    const t = setup();
    const { as, userId } = await staffCompany(t);
    const n = UPLOAD_CHUNK + 5;
    for (let i = 0; i < n; i++) await parcel(t, `${i + 1} MAIN ST`, `OWNER NUMBER${i}`);
    const text = `Account,Owner,Property Address,Amount Due\n${Array.from({ length: n }, (_, i) => `A${i},OWNER NUMBER${i},${i + 1} MAIN ST,100`).join("\n")}`;
    const file = readRecordFile(text, "tax_delinquent");
    const uploadId = await as.mutation(internal.signals.startUpload, { county: "Midland", kind: "tax_delinquent", rows: n, startedBy: userId });
    const first = { uploadId, offset: 0, rows: file.rows.slice(0, UPLOAD_CHUNK) };
    expect(await as.mutation(internal.signals.uploadRows, first)).toMatchObject({ added: UPLOAD_CHUNK, unmatched: [] });
    await expect(as.mutation(internal.signals.uploadRows, first)).rejects.toThrow(/went missing/);
    await expect(as.mutation(internal.signals.finishUpload, { uploadId })).rejects.toThrow(/Only 150 of 155 rows/);
    await expect(as.mutation(api.signals.replaceRoll, { uploadId })).rejects.toThrow(/finished tax roll/);
    await as.mutation(internal.signals.uploadRows, { uploadId, offset: UPLOAD_CHUNK, rows: file.rows.slice(UPLOAD_CHUNK) });
    expect(await as.mutation(internal.signals.finishUpload, { uploadId })).toEqual({ missing: 0, partial: false });
    expect(await t.run(async (ctx) => (await ctx.db.query("sellerRecords").collect()).length)).toBe(n);
    // The same file next week: nothing twice.
    vi.setSystemTime(NOW + 7 * 24 * 3600_000);
    expect(await upload(as, "tax_delinquent", text)).toMatchObject({ added: 0, already: n, missing: 0 });
  });

  test("someone who paid drops off when the new roll replaces the last, and only once staff say so", async () => {
    const t = setup();
    const co = await staffCompany(t);
    for (const [i, name] of ["ADAMS AMY", "BAKER BOB", "CLARK CAL"].entries()) await parcel(t, `${i + 1} MAIN ST`, name);
    const roll = (...rows: string[]) => `Account,Owner,Property Address,Amount Due\n${rows.join("\n")}`;
    const [a, b, c] = ["A1,ADAMS AMY,1 MAIN ST,900", "A2,BAKER BOB,2 MAIN ST,500", "A3,CLARK CAL,3 MAIN ST,100"];
    await upload(co.as, "tax_delinquent", roll(a, b, c));
    await settle(t);
    // The most owed first.
    expect(await names(co, "tax")).toEqual(["Adams Amy", "Baker Bob", "Clark Cal"]);
    const next = await upload(co.as, "tax_delinquent", roll(a.replace("900", "950"), c));
    expect(next).toMatchObject({ added: 0, already: 2, missing: 1, partial: false });
    await settle(t);
    expect(await names(co, "tax")).toHaveLength(3);
    await co.as.mutation(api.signals.replaceRoll, { uploadId: next.uploadId });
    await settle(t);
    expect(await names(co, "tax")).toEqual(["Adams Amy", "Clark Cal"]);
    const records = await t.run((ctx) => ctx.db.query("sellerRecords").collect());
    expect(records.map((r) => r.owedCents).sort()).toEqual([10_000, 95_000]);
    expect(await t.run((ctx) => ctx.db.get(next.uploadId))).toMatchObject({ status: "replaced", dropped: 1 });
  });

  test("a file that looks partial can't clear the list without saying so; an older file can't either", async () => {
    const t = setup();
    const { as } = await staffCompany(t);
    for (let i = 1; i <= 5; i++) await parcel(t, `${i} MAIN ST`, `OWNER NUMBER${i}`);
    const roll = (n: number) => `Account,Owner,Property Address,Amount Due\n${Array.from({ length: n }, (_, i) => `A${i},OWNER NUMBER${i + 1},${i + 1} MAIN ST,100`).join("\n")}`;
    await upload(as, "tax_delinquent", roll(5));
    vi.setSystemTime(NOW + 1000);
    const part = await upload(as, "tax_delinquent", roll(1));
    expect(part).toMatchObject({ missing: 4, partial: true });
    await expect(as.mutation(api.signals.replaceRoll, { uploadId: part.uploadId })).rejects.toThrow(/more than half/);
    vi.setSystemTime(NOW + 2000);
    const whole = await upload(as, "tax_delinquent", roll(4));
    await expect(as.mutation(api.signals.replaceRoll, { uploadId: part.uploadId, mostGone: true })).rejects.toThrow(/newer tax roll/);
    // A probate list never replaces the last one: last month's cases still count.
    expect(await upload(as, "probate", "Cause,Decedent\nP-1,OWNER NUMBER1")).toMatchObject({ added: 1, missing: 0 });
    expect(whole.missing).toBe(1);
  });

  test("every property under one name; several people of that name are shown, not guessed", async () => {
    const t = setup();
    const { as } = await staffCompany(t);
    const home = await parcel(t, "1 MAIN ST", "JONES MARY");
    const lot = await parcel(t, "0 ELM ST", "JONES MARY", { useCode: "C1", mailing: { address: "1 MAIN ST", zip: "79701" } });
    await parcel(t, "5 OAK ST", "SMITH JOHN");
    const other = await parcel(t, "9 PINE ST", "SMITH JOHN");
    const r = await upload(as, "probate", "Cause,Decedent,Executor,Date Filed\nP-1,Mary Jones,Ann Jones,12/1/2026\nP-2,John Smith,,12/2/2026");
    expect(r.added).toBe(1);
    const kept = await t.run((ctx) => ctx.db.query("sellerRecords").collect());
    expect(kept.map((k) => k.parcelId).sort()).toEqual([home, lot].sort());
    expect(r.unmatched).toMatchObject([{ line: 3, text: "John Smith · P-2" }]);
    expect(r.unmatched[0].candidates.map((c) => c.address).sort()).toEqual(["5 Oak St", "9 Pine St"]);
    // Staff pick the right one.
    await as.mutation(api.signals.placeRecords, { county: "Midland", kind: "probate", picks: [{ row: r.unmatched[0].row, parcelIds: [other] }], uploadId: r.uploadId });
    expect(await t.run(async (ctx) => (await ctx.db.query("sellerRecords").withIndex("by_parcel", (q) => q.eq("parcelId", other)).collect()).length)).toBe(1);
  });

  test("a tax bill at an address not on the roll is never put on the owner's other home", async () => {
    const t = setup();
    const { as } = await staffCompany(t);
    await parcel(t, "1 MAIN ST", "JONES MARY");
    const r = await upload(as, "tax_delinquent", "Account,Owner,Property Address,Amount Due\nA1,JONES MARY,77 NOWHERE RD,100");
    expect(r).toMatchObject({ added: 0 });
    expect(r.unmatched[0].candidates).toMatchObject([{ address: "1 Main St" }]);
  });

  test("a tax row placed by hand stays placed: the next roll doesn't ask again, or take it for paid", async () => {
    const t = setup();
    const { as } = await staffCompany(t);
    await parcel(t, "5 OAK ST", "SMITH JOHN");
    const theirs = await parcel(t, "9 PINE ST", "SMITH JOHN");
    const roll = "Account,Owner,Property Address,Amount Due\nA7,SMITH JOHN,,100";
    const first = await upload(as, "tax_delinquent", roll);
    expect(first.unmatched[0].candidates).toHaveLength(2);
    await as.mutation(api.signals.placeRecords, { county: "Midland", kind: "tax_delinquent", picks: [{ row: first.unmatched[0].row, parcelIds: [theirs] }], uploadId: first.uploadId });
    vi.setSystemTime(NOW + 90 * 24 * 3600_000);
    expect(await upload(as, "tax_delinquent", roll)).toMatchObject({ added: 0, already: 1, unmatched: [], missing: 0 });
  });

  test("two tax offices: what's owed to both is one debt, and a new roll from one never drops the other's", async () => {
    const t = setup();
    const co = await staffCompany(t);
    await parcel(t, "1 MAIN ST", "ADAMS AMY");
    await parcel(t, "2 MAIN ST", "BAKER BOB");
    const roll = (...rows: string[]) => `Account,Owner,Property Address,Years Owed,Amount Due\n${rows.join("\n")}`;
    await upload(co.as, "tax_delinquent", roll("A1,ADAMS AMY,1 MAIN ST,1,500", "A2,BAKER BOB,2 MAIN ST,1,100"));
    await upload(co.as, "tax_delinquent", roll("A1,ADAMS AMY,1 MAIN ST,3,2000"), "Midland", "cad");
    await settle(t);
    const rows = (await co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: def("tax") })).rows;
    expect(rows.map((r) => r.why)).toEqual(["1 Main St: Tax-delinquent, owes $2,500 over 3 years", "2 Main St: Tax-delinquent, owes $100 over 1 year"]);
    // The county's next roll has only Baker: Adams paid the county, and still owes the city and schools.
    vi.setSystemTime(Date.now() + 90 * 24 * 3600_000);
    const next = await upload(co.as, "tax_delinquent", roll("A2,BAKER BOB,2 MAIN ST,1,100"));
    expect(next.missing).toBe(1);
    await co.as.mutation(api.signals.replaceRoll, { uploadId: next.uploadId });
    await settle(t);
    expect((await t.run((ctx) => ctx.db.query("sellerRecords").collect())).map((r) => [r.caseNumber, r.source ?? "county"]).sort()).toEqual([["A1", "cad"], ["A2", "county"]]);
  });

  test("a tax account is the district's property number only when the owner or the address agrees", async () => {
    const t = setup();
    const { as } = await staffCompany(t);
    const lot = await parcel(t, "0 ELM ST", "LOT HOLDINGS LLC", { cadId: "R000000123", useCode: "C1", companyOwned: true });
    const r = await upload(as, "tax_delinquent", "Account,Owner,Property Address,Amount Due\n123,LOT HOLDINGS LLC,,100\nR000000123,SOMEONE ELSE,,100");
    expect(r.added).toBe(1);
    expect(r.unmatched).toMatchObject([{ line: 3 }]);
    expect(await t.run(async (ctx) => (await ctx.db.query("sellerRecords").collect()).map((x) => x.parcelId))).toEqual([lot]);
  });

  test("only staff, for the counties that are scored", async () => {
    const t = setup();
    const customer = await signUp(t, "owner@roof.example");
    await expect(customer.as.mutation(api.signals.addRecords, { county: "Midland", kind: "probate", text: "x" })).rejects.toThrow(/staff/);
    await expect(customer.as.query(api.signals.wholesaleLists, { county: "Midland" })).rejects.toThrow(/staff/);
    await expect(customer.as.query(api.signals.recordsDue, {})).rejects.toThrow(/staff/);
    const { as } = await staffCompany(t);
    await expect(as.mutation(api.signals.addRecords, { county: "Lubbock", kind: "probate", text: "x" })).rejects.toThrow("Midland and Ector");
  });
});

describe("the wholesale lists", () => {
  /** Owners of every sort, with records on file and the owners rebuilt. */
  async function county() {
    const t = setup();
    const co = await staffCompany(t);
    const ids = {
      rental: await parcel(t, "1 MAIN ST", "RENTALS LLC", { ownerOccupied: false, companyOwned: true }),
      lot: await parcel(t, "0 ELM ST", "BAKER BOB", { useCode: "C1", mailing: { address: "PO BOX 9", zip: "79702" } }),
      estate: await parcel(t, "3 OAK ST", "JONES MARY"),
      heirsLot: await parcel(t, "0 PINE ST", "GREEN SAM EST", { useCode: "C1" }),
      returned: await parcel(t, "8 BIRCH ST", "MOVED MAX", { returnedMail: true }),
      city: await parcel(t, "0 PARK ST", "CITY OF MIDLAND", { useCode: "C1" }),
      posted: await parcel(t, "6 FIR ST", "POSTED PAM"),
      postedLot: await parcel(t, "0 FIR ST", "POSTED PAM", { useCode: "C1", mailing: { address: "6 FIR ST", zip: "79701" } }),
    };
    await co.as.mutation(api.foreclosures.addMany, { saleDate: "2027-01-05", kind: "mortgage", addresses: "6 Fir St" });
    await upload(co.as, "tax_delinquent", [
      "Account,Owner,Property Address,Years Owed,Amount Due",
      "A1,RENTALS LLC,1 MAIN ST,3,12400", "A2,BAKER BOB,0 ELM ST,1,500", "A3,JONES MARY,3 OAK ST,2,800", "A4,CITY OF MIDLAND,0 PARK ST,1,99999", "A5,POSTED PAM,6 FIR ST,1,700", "A6,POSTED PAM,0 FIR ST,1,700",
    ].join("\n"));
    await upload(co.as, "probate", "Cause,Decedent,Executor,Date Filed\nP-1,Mary Jones,Ann Jones,12/1/2026");
    await t.mutation(internal.signals.recomputePage, { county: "Midland" });
    await settle(t);
    const sync = await t.run((ctx) => ctx.db.query("permitSources").collect());
    expect(sync.map((s) => s.error).filter(Boolean)).toEqual([]);
    return { t, co, ids };
  }

  test("lots, company owners and posted owners count, governments don't; each list in its own order", async () => {
    const { co, ids } = await county();
    expect(await names(co, "tax")).toEqual(["Rentals LLC", "Jones Mary", "Posted Pam", "Baker Bob"]);
    expect(await names(co, "pre_foreclosure")).toEqual(["Posted Pam"]);
    expect(await names(co, "probate")).toEqual(["Jones Mary", "Green Sam Est"]);
    expect(await names(co, "vacant")).toEqual(["Moved Max"]);
    expect((await names(co, "best")).sort()).toEqual(["Jones Mary", "Posted Pam"]);
    expect(await names(co, "divorce")).toEqual([]);
    const rows = (await co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: def("tax") })).rows;
    expect(rows[0]).toMatchObject({ company: "Rentals LLC", property: { parcelId: ids.rental }, properties: 1, why: "1 Main St: Tax-delinquent, owes $12,400 over 3 years" });
    expect(rows[3].property?.parcelId).toBe(ids.lot);
    const lists = await co.as.query(api.signals.wholesaleLists, { county: "Midland" });
    expect(Object.fromEntries(lists.lists.map((l) => [l.key, l.count]))).toEqual({ best: 2, tax: 4, tax_land: 2, pre_foreclosure: 1, probate: 2, lis_pendens: 0, divorce: 0, eviction: 0, vacant: 1 });
    expect(lists.lists.find((l) => l.key === "probate")!.newest).toBe("2026-12-01");
    expect(lists.lists.find((l) => l.key === "divorce")).toMatchObject({ empty: true });
    // Likely to sell is as it was: people's homes only.
    const likely = await co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: { county: "Midland", who: "likely_seller" } });
    expect(likely.rows.map((r) => r.name).sort()).toEqual(["Jones Mary", "Moved Max"]);
  });

  test("saved: an estate comes with its executor, and an owner who paid comes off while a worked one stays", async () => {
    const { t, co } = await county();
    const org = co.organizationId;
    const { listId } = await co.as.mutation(api.outreach.create, { organizationId: org, definition: def("tax") });
    await settle(t);
    const page = async () => (await co.as.query(api.outreach.contactsPage, { organizationId: org, listId })).rows;
    const rows = await page();
    expect(rows.map((r) => r.name).sort()).toEqual(["Baker Bob", "Jones Mary", "Posted Pam", "Rentals LLC"]);
    const probate = await co.as.mutation(api.outreach.create, { organizationId: org, definition: def("probate") });
    await settle(t);
    const jones = (await co.as.query(api.outreach.contactsPage, { organizationId: org, listId: probate.listId })).rows.find((r) => r.name === "Jones Mary")!;
    expect(jones.person).toMatchObject({ name: "Ann Jones", source: "probate" });
    expect(jones.why).toContain("Probate, executor Ann Jones");
    // Baker and Rentals pay. Baker has a note on him.
    const baker = rows.find((r) => r.name === "Baker Bob")!;
    await t.run((ctx) => ctx.db.patch(baker.id, { note: "Wants to talk in March" }));
    vi.setSystemTime(Date.now() + 24 * 3600_000);
    const next = await upload(co.as, "tax_delinquent", "Account,Owner,Property Address,Years Owed,Amount Due\nA3,JONES MARY,3 OAK ST,2,800");
    await co.as.mutation(api.signals.replaceRoll, { uploadId: next.uploadId, mostGone: true });
    await settle(t);
    expect((await page()).map((r) => r.name).sort()).toEqual(["Baker Bob", "Jones Mary"]);
    expect((await t.run((ctx) => ctx.db.get(listId)))!.rowCount).toBe(2);
  });

  test("posted for foreclosure after joining a list: reached like any other owner, and the draft never says why", async () => {
    const { t, co } = await county();
    const org = co.organizationId;
    const { listId } = await co.as.mutation(api.outreach.create, { organizationId: org, definition: def("tax") });
    await settle(t);
    const find = async () => (await co.as.query(api.outreach.contactsPage, { organizationId: org, listId })).rows.find((r) => r.name === "Jones Mary")!;
    const jones = await find();
    await t.run((ctx) => ctx.db.patch(jones.id, { emails: [{ email: "mary@example.com", source: "test" }], phones: [{ number: "4325550111", type: "mobile", source: "test" }] }));
    await co.as.mutation(api.foreclosures.addMany, { saleDate: "2027-01-05", kind: "mortgage", addresses: "3 Oak St" });
    await settle(t);
    expect(await names(co, "tax")).toContain("Jones Mary");
    expect(await names(co, "pre_foreclosure")).toContain("Jones Mary");
    const posted = await find();
    expect(posted).not.toHaveProperty("hold");
    expect(posted).toMatchObject({ phones: [{ number: "4325550111" }], emails: [{ email: "mary@example.com" }] });
    expect(await co.as.query(api.emailOutreach.check, { organizationId: org, contactIds: [jones.id] })).toMatchObject({ count: 1 });
    // Someone who asked for no more email still gets none.
    await t.run((ctx) => ctx.db.patch(jones.id, { email: { state: "opted_out", at: "2026-12-01T00:00:00.000Z" } }));
    expect(await co.as.query(api.emailOutreach.check, { organizationId: org, contactIds: [jones.id] })).toMatchObject({ count: 0 });
    const facts = draftFacts((await t.run((ctx) => ctx.db.get(jones.id)))!, { listId, land: false, county: "Midland", why: "Pre-foreclosure, sale Jan 5", properties: 1, totalValueCents: 0 }, "Midland");
    expect(JSON.stringify(facts)).not.toMatch(/foreclos|tax|owes/i);
    expect(await co.as.mutation(api.outreach.sendManyToLeads, { organizationId: org, contactIds: [jones.id], listId })).toMatchObject({ sent: 1 });
  });

  test("Pre-foreclosure is a list like the others: saved with its rows, its owners can be looked up, emailed and sent to Leads, and a home off the sale comes off it", async () => {
    const { t, co, ids } = await county();
    const org = co.organizationId;
    // A commercial building, which has no seller score: posted all the same. And a later sale's home, and one not on the roll.
    await parcel(t, "7 TRADE ST", "SHOP LLC", { useCode: "F1", companyOwned: true, ownerOccupied: false });
    await co.as.mutation(api.foreclosures.addMany, { saleDate: "2027-01-05", kind: "mortgage", addresses: "7 Trade St\n999 Nowhere St" });
    await co.as.mutation(api.foreclosures.addMany, { saleDate: "2027-02-02", kind: "mortgage", addresses: "3 Oak St" });
    await settle(t);
    const preview = await co.as.query(api.outreach.preview, { organizationId: org, definition: def("pre_foreclosure") });
    expect(preview.rows.map((r) => r.name).slice(-1)).toEqual(["Jones Mary"]);
    expect(preview.rows).toHaveLength(3);
    expect(preview.rows.find((r) => r.name === "Posted Pam")).toMatchObject({ property: { parcelId: ids.posted }, properties: 1, why: expect.stringContaining("Pre-foreclosure, sale Jan 5") });
    const { listId } = await co.as.mutation(api.outreach.create, { organizationId: org, definition: def("pre_foreclosure") });
    await settle(t);
    const page = async () => (await co.as.query(api.outreach.contactsPage, { organizationId: org, listId })).rows;
    const rows = await page();
    expect(rows).toHaveLength(3);
    await t.run(async (ctx) => {
      for (const r of rows) await ctx.db.patch(r.id, { emails: [{ email: `${r.id}@example.com`, source: "test" }], phones: [{ number: "4325550111", type: "mobile", source: "test" }] });
    });
    for (const r of await page()) {
      expect(r).not.toHaveProperty("hold");
      expect(r).toMatchObject({ phones: [{ number: "4325550111" }], emails: [{ email: `${r.id}@example.com` }] });
    }
    expect(await co.as.query(api.emailOutreach.check, { organizationId: org, contactIds: rows.map((r) => r.id) })).toMatchObject({ count: 3 });
    // The owner of the platform pays the sources directly: a lookup asked for is queued. Nothing was before that.
    const queued = () => t.run(async (ctx) => (await ctx.db.query("outreachQueue").collect()).length);
    expect(await queued()).toBe(0);
    await t.run(async (ctx) => {
      await ctx.db.patch(co.userId, { role: "super_admin" });
      await ctx.db.patch(rows[0].id, { phones: undefined });
    });
    await co.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [rows[0].id], fields: ["phone"], listId });
    expect(await queued()).toBe(1);
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("outreachQueue").collect()) await ctx.db.delete(r._id);
    });

    const card = async (countyName = "Midland") => (await co.as.query(api.signals.wholesaleLists, { county: countyName })).lists.find((l) => l.key === "pre_foreclosure");
    expect(await card()).toMatchObject({ count: 3, saleDate: "2027-01-05", empty: false });
    expect(await card("Ector")).toBeUndefined();
    // Taken off, or its sale called off: off the list without anyone asking for a recount.
    const sale = async (saleDate: string) => (await co.as.query(api.foreclosures.sale, { saleDate })).homes;
    const january = await sale("2027-01-05");
    for (const h of january) await co.as.mutation(api.foreclosures.remove, { id: h.id });
    await co.as.mutation(api.foreclosures.update, { id: (await sale("2027-02-02"))[0].id, status: "cancelled" });
    await settle(t);
    expect(await names(co, "pre_foreclosure")).toEqual([]);
    expect(await card()).toMatchObject({ count: 0, empty: true });
  });

  test("two owners at a posted address: both are listed, until it's taken off", async () => {
    const { t, co } = await county();
    const org = co.organizationId;
    // A second property at Jones's address, someone else's. Both owe taxes and are on a list before the sale is posted.
    const second = await parcel(t, "3 OAK ST", "NEAR NED", { cadId: "T:second", mailing: { address: "77 FAR ST", zip: "79701" } });
    await t.run((ctx) => ctx.db.insert("sellerRecords", { county: "Midland", parcelId: second, kind: "tax_delinquent", date: "2026-12-01", sourceId: "tax:second", detail: "Owes $900", importedAt: "2026-12-01T00:00:00.000Z" } as never));
    await t.mutation(internal.signals.recomputePage, { county: "Midland" });
    await t.action(internal.outreachRebuild.rebuild, {});
    await settle(t);
    expect(await names(co, "tax")).toEqual(expect.arrayContaining(["Jones Mary", "Near Ned"]));
    const { listId } = await co.as.mutation(api.outreach.create, { organizationId: org, definition: def("tax") });
    await settle(t);
    const both = async () => (await co.as.query(api.outreach.contactsPage, { organizationId: org, listId })).rows.filter((r) => r.name === "Jones Mary" || r.name === "Near Ned");
    const ids = (await both()).map((r) => r.id);
    expect(ids).toHaveLength(2);
    await t.run(async (ctx) => {
      for (const id of ids) await ctx.db.patch(id, { emails: [{ email: `${id}@example.com`, source: "test" }] });
    });
    expect(await co.as.query(api.emailOutreach.check, { organizationId: org, contactIds: ids })).toMatchObject({ count: 2 });

    await co.as.mutation(api.foreclosures.addMany, { saleDate: "2027-01-05", kind: "mortgage", addresses: "3 Oak St" });
    expect(await co.as.query(api.emailOutreach.check, { organizationId: org, contactIds: ids })).toMatchObject({ count: 2 });
    await settle(t);
    expect(await names(co, "pre_foreclosure")).toEqual(expect.arrayContaining(["Jones Mary", "Near Ned"]));
    const scored = async () => (await t.run((ctx) => ctx.db.query("distress").withIndex("by_parcel", (q) => q.eq("parcelId", second)).first()))?.lists ?? [];
    expect(await scored()).toContain("pre_foreclosure");

    const home = (await co.as.query(api.foreclosures.sale, { saleDate: "2027-01-05" })).homes.find((h) => h.address === "3 Oak St")!;
    await co.as.mutation(api.foreclosures.remove, { id: home.id });
    await settle(t);
    expect(await scored()).not.toContain("pre_foreclosure");
    expect(await names(co, "pre_foreclosure")).toEqual(["Posted Pam"]);
  });

  test("land behind on taxes has a list of its own, and stays on the tax list; it isn't two kinds of record", async () => {
    const t = setup();
    const co = await staffCompany(t);
    await parcel(t, "10 HOUSE ST", "HOUSE HANK");
    await parcel(t, "20 LOT ST", "LOT LARRY", { useCode: "C1" });
    await parcel(t, "30 RANCH RD", "RANCH RITA", { useCode: "E1" });
    await parcel(t, "40 BOTH ST", "BOTH BETH");
    await parcel(t, "50 BOTH ST", "BOTH BETH", { useCode: "C1", mailing: { address: "40 BOTH ST", city: "MIDLAND", state: "TX", zip: "79701" } });
    await upload(co.as, "tax_delinquent", "Account,Owner,Property Address,Amount Due\n1,HOUSE HANK,10 HOUSE ST,900\n2,LOT LARRY,20 LOT ST,300\n3,RANCH RITA,30 RANCH RD,700\n4,BOTH BETH,40 BOTH ST,5000\n5,BOTH BETH,50 BOTH ST,400", "Midland", "cad");
    await settle(t);
    expect(await names(co, "tax_land")).toEqual(["Ranch Rita", "Both Beth", "Lot Larry"]);
    expect(await names(co, "tax")).toEqual(["Both Beth", "House Hank", "Ranch Rita", "Lot Larry"]);
    expect(await names(co, "best")).toEqual([]);
    const both = (await co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: def("tax_land") })).rows.find((r) => r.name === "Both Beth")!;
    expect(both).toMatchObject({ properties: 1, property: { address: "50 Both St", useCode: "C1" }, why: expect.stringContaining("owes $400") });
    const cards = async (countyName: string) => (await co.as.query(api.signals.wholesaleLists, { county: countyName })).lists.find((l) => l.key === "tax_land");
    expect(await cards("Midland")).toMatchObject({ label: "Tax-delinquent land", count: 3, empty: false });
    expect(await cards("Ector")).toBeUndefined();
    await expect(co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: def("tax_land", "Ector") })).resolves.toMatchObject({ rows: [] });
    const { listId } = await co.as.mutation(api.outreach.create, { organizationId: co.organizationId, definition: def("tax_land") });
    await settle(t);
    expect(await t.run(async (ctx) => (await ctx.db.query("outreachContacts").collect()).filter((c) => c.listIds.includes(listId)).length)).toBe(3);
  });

  test("private to staff: customers, their companies and connected assistants can't make, open or see one", async () => {
    const { t } = await county();
    const customer = await signUp(t, "owner@roof.example");
    await t.run((ctx) => ctx.db.patch(customer.organizationId, { toolsUnlockedAt: "2026-10-01T00:00:00.000Z" }));
    for (const key of WHOLESALE_KEYS) {
      await expect(customer.as.query(api.outreach.preview, { organizationId: customer.organizationId, definition: def(key) })).rejects.toThrow(/only for Webb Leads staff/);
    }
    await expect(customer.as.mutation(api.outreach.create, { organizationId: customer.organizationId, definition: def("tax") })).rejects.toThrow(/staff/);
    // The assistant and connected tools have no word for it.
    expect(DEFINITION_SCHEMA.properties.who.enum).not.toContain("wholesale");
    expect(() => definitionFromArgs({ who: "wholesale", wholesale: "tax" })).toThrow(/who must be one of/);
  });

  test("a company with people who aren't staff: staff use the lists there, the others see nothing of them", async () => {
    const { t, co } = await county();
    const org = co.organizationId;
    const mate = await signUp(t, "mate@webb.example");
    await t.run((ctx) => ctx.db.insert("memberships", { organizationId: org, userId: mate.userId, role: "admin", createdAt: "2026-12-01T00:00:00.000Z" }));
    expect((await co.as.query(api.outreach.preview, { organizationId: org, definition: def("tax") })).rows.length).toBeGreaterThan(0);
    const { listId } = await co.as.mutation(api.outreach.create, { organizationId: org, definition: def("tax") });
    await settle(t);
    const page = async (who: typeof co | typeof mate, args: { listId?: typeof listId } = {}) => (await who.as.query(api.outreach.contactsPage, { organizationId: org, ...args })).rows;
    const mine = await page(co, { listId });
    expect(mine.map((r) => r.name)).toContain("Jones Mary");
    const jones = mine.find((r) => r.name === "Jones Mary")!;
    expect(jones.why).toMatch(/tax/i);

    // The teammate: no list, no owner, and no way in by id.
    expect(await mate.as.query(api.outreach.lists, { organizationId: org })).toEqual([]);
    for (const args of [{}, { listId }]) {
      expect(await page(mate, args)).toEqual([]);
      expect((await mate.as.query(api.outreach.contacts, { organizationId: org, ...args })).rows).toEqual([]);
    }
    expect((await mate.as.query(api.outreach.changes, { organizationId: org, since: "2020-01-01T00:00:00.000Z" })).rows).toEqual([]);
    await expect(mate.as.query(api.outreach.preview, { organizationId: org, definition: def("tax") })).rejects.toThrow(/staff/);
    const one = { organizationId: org, contactId: jones.id };
    await expect(mate.as.query(api.outreach.properties, one)).rejects.toThrow(/isn't here/);
    await expect(mate.as.query(api.outreach.person, { ...one, name: "Jones Mary" })).rejects.toThrow(/isn't here/);
    await expect(mate.as.query(api.outreach.connections, one)).rejects.toThrow(/isn't here/);
    await expect(mate.as.mutation(api.outreach.setStatus, { ...one, status: "skip" })).rejects.toThrow(/No such/);
    await expect(mate.as.mutation(api.outreach.sendToLeads, one)).rejects.toThrow(/No such/);
    await expect(mate.as.mutation(api.outreach.enrich, { organizationId: org, contactIds: [jones.id] })).rejects.toThrow(/No such/);
    expect(await mate.as.mutation(api.outreach.sendManyToLeads, { organizationId: org, contactIds: [jones.id] })).toMatchObject({ sent: 0 });
    await t.run((ctx) => ctx.db.patch(jones.id, { emails: [{ email: "mary@example.com", source: "test" }] }));
    expect(await mate.as.query(api.emailOutreach.check, { organizationId: org, contactIds: [jones.id] })).toMatchObject({ count: 0, left: [] });
    expect(await mate.as.query(api.emailOutreach.ofOwner, one)).toBeNull();
    await expect(mate.as.mutation(api.outreach.remove, { organizationId: org, listId })).rejects.toThrow(/staff/);
    await expect(mate.as.mutation(api.outreach.organizeList, { organizationId: org, listId, title: "Mine" })).rejects.toThrow(/staff/);

    // An ordinary list picks the same owner up: the teammate sees them there, without what the tax list said.
    const { listId: plain } = await co.as.mutation(api.outreach.create, { organizationId: org, definition: { county: "Midland", who: "absentee" } });
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(jones.id))!;
      if (c.listIds.includes(plain)) return;
      await ctx.db.patch(c._id, { listIds: [...c.listIds, plain], kinds: [...c.kinds, "absentee"], updatedAt: new Date().toISOString() });
      await ctx.db.insert("outreachMembers", { organizationId: org, listId: plain, contactId: c._id });
    });
    for (const args of [{}, { listId: plain }]) {
      const seen = (await page(mate, args)).find((r) => r.id === jones.id)!;
      expect(seen.kinds).toEqual(["absentee"]);
      expect(JSON.stringify(seen)).not.toMatch(/wholesale|owes|tax/i);
      expect((await mate.as.query(api.outreach.contacts, { organizationId: org, ...args })).rows.find((r) => r.id === jones.id)!.why).toBe(seen.why);
    }
    expect((await page(co)).find((r) => r.id === jones.id)!.kinds).toContain("wholesale");
    // Deleting the tax list doesn't hand its reason to the teammate.
    await co.as.mutation(api.outreach.remove, { organizationId: org, listId });
    await settle(t);
    expect((await page(mate, { listId: plain })).find((r) => r.id === jones.id)!.why).not.toMatch(/tax|owes/i);
  });

  test("probate and an estate on the deed are one kind of record, not two", () => {
    expect(kindsOn({ lists: ["probate", "inherited"] })).toBe(1);
    expect(kindsOn({ lists: ["probate", "tax_delinquent", "absentee", "long_owned"] })).toBe(2);
    const p = { parcelId: "p", address: "1 A ST", useCode: "A1" };
    expect(mergeWholesale(mergeWholesale(undefined, { ...p, lists: ["absentee", "mail_returned"] }), { ...p, lists: ["eviction"], date: "2026-12-01" })).toMatchObject({ lists: ["eviction", "mail_returned"], date: "2026-12-01" });
  });
});

describe("what's due", () => {
  test("never sent, then sent, then a month on (a quarter for the tax roll); the next sale's homes once notices are up", async () => {
    const t = setup();
    const { as } = await staffCompany(t);
    await parcel(t, "1 MAIN ST", "JONES MARY");
    const due = async () => {
      const r = await as.query(api.signals.recordsDue, {});
      return { records: r.records.filter((x) => x.due).map((x) => `${x.county} ${x.kind}`), auction: r.auction };
    };
    expect((await due()).records).toEqual(["Midland tax_delinquent", "Midland probate", "Midland lis_pendens", "Midland divorce", "Midland eviction"]);
    expect((await due()).auction).toEqual({ saleDate: "2027-01-05", homes: 0, due: true });
    await upload(as, "tax_delinquent", "Account,Property Address\nA1,1 MAIN ST");
    await upload(as, "probate", "Cause,Decedent\nP1,JONES MARY");
    await as.mutation(api.foreclosures.addMany, { saleDate: "2027-01-05", kind: "mortgage", addresses: "6 Fir St" });
    expect((await due()).records).toEqual(["Midland lis_pendens", "Midland divorce", "Midland eviction"]);
    expect((await due()).auction.due).toBe(false);
    vi.setSystemTime(NOW + 40 * 24 * 3600_000);
    expect((await due()).records).toContain("Midland probate");
    expect((await due()).records).not.toContain("Midland tax_delinquent");
  });
});
