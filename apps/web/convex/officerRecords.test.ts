import { expect, test } from "vitest";
import { setup, signUp } from "./test.setup";
import { officerRecords } from "./lib/officerRecords";
import { mailKey } from "./lib/outreach";
import { officerPlan } from "./lib/officerSearch";
import { assessLeadOcean } from "./lib/leadOceanMatch";

const name = "Dana Reyes",
  company = "Mesa Ridge LLC",
  sister = "Aspen LLC";
const number = "4325550178",
  email = "dreyes@aspentx.test";
const person = { name, address: "22 MAIN ST, MIDLAND, TX, 79706", source: "roll" };
const mailing = { address: "15 Hill Rd", city: "Midland", state: "TX", zip: "79706" };
const phone = { number, type: "mobile" as const, line: "personal" as const, source: "carrier", verified: true };
const inbox = { email, source: "records", verified: true };
const now = new Date().toISOString();

async function fixture() {
  const t = setup();
  const { organizationId } = await signUp(t, "local@test.example");
  const base = {
    organizationId,
    person,
    mailing,
    home: person.address,
    mail: mailKey(mailing),
    properties: 5,
    totalValueCents: 0,
    why: "Investor",
    listIds: [],
    status: "new" as const,
    createdAt: now,
  };
  const [target, peer] = await t.run(async (ctx) => [
    await ctx.db.insert("outreachContacts", { ...base, name: company, company, key: "target", kinds: ["investor"] }),
    await ctx.db.insert("outreachContacts", {
      ...base,
      name: sister,
      company: sister,
      key: "sister",
      kinds: ["investor"],
      phones: [phone],
      emails: [inbox],
    }),
  ]);
  const read = () => t.run(async (ctx) => officerRecords(ctx, (await ctx.db.get(target))!, "Midland"));
  const ocean = () => t.run(async (ctx) => officerRecords(ctx, (await ctx.db.get(target))!, "Midland", true));
  return { t, target, peer, read, base, organizationId, ocean };
}

test("a corroborated officer match returns candidates only, with no writes or inherited verdicts", async () => {
  const { t, target, read } = await fixture();
  expect(await read()).toMatchObject({
    phones: [{ number, source: "officer-records" }],
    emails: [{ email, source: "officer-records" }],
    peers: [sister],
  });
  const result = await read();
  expect(result.phones[0].verified).toBeUndefined();
  expect(result.emails[0].verified).toBeUndefined();
  expect((await t.run((ctx) => ctx.db.get(target)))!.phones).toBeUndefined();
});

test("no generic contacts, conflicting addresses, skipped contacts or other organizations", async () => {
  const { t, peer, read } = await fixture();
  await t.run((ctx) =>
    ctx.db.patch(peer, { phones: [{ ...phone, line: "work" }], emails: [{ ...inbox, email: "info@aspentx.test" }] }),
  );
  expect(await read()).toMatchObject({ phones: [], emails: [] });
  await t.run((ctx) =>
    ctx.db.patch(peer, {
      phones: [phone],
      emails: [inbox],
      person: { ...person, address: "24 MAIN ST, MIDLAND, TX, 79706" },
    }),
  );
  expect(await read()).toMatchObject({ phones: [], emails: [], peers: [] });
  await t.run((ctx) => ctx.db.patch(peer, { person, status: "skip" }));
  expect(await read()).toMatchObject({ phones: [], emails: [], peers: [] });
  const { organizationId } = await signUp(t, "other@test.example");
  await t.run((ctx) => ctx.db.patch(peer, { organizationId, status: "new" }));
  expect(await read()).toMatchObject({ phones: [], emails: [], peers: [] });
});

test("opt outs, do-not-call entries, adverse grades and conflicting numbers are never reused", async () => {
  const { t, peer, read, organizationId } = await fixture();
  await t.run((ctx) =>
    ctx.db.patch(peer, { phones: [phone, { ...phone, number: "4325550197" }], emails: [{ ...inbox, grade: "F" }] }),
  );
  expect(await read()).toMatchObject({ phones: [], emails: [] });
  await t.run((ctx) =>
    ctx.db.patch(peer, { phones: [{ ...phone, litigator: true }], emails: [{ ...inbox, nameMatch: false }] }),
  );
  expect(await read()).toMatchObject({ phones: [], emails: [] });
  await t.run(async (ctx) => {
    await ctx.db.patch(peer, { phones: [phone], emails: [inbox] });
    await ctx.db.insert("doNotCall", { phone: number, list: "asked", addedAt: now });
    await ctx.db.insert("emailOptOuts", { organizationId, email, at: now, how: "reply" });
  });
  expect(await read()).toMatchObject({ phones: [], emails: [] });
});

test("only an explicit owner on a linked LLC's active parcel can supply permit details", async () => {
  const { t, peer, read } = await fixture();
  await t.run(async (ctx) => {
    await ctx.db.patch(peer, { phones: [], emails: [] });
    await ctx.db.insert("parcels", {
      county: "Midland",
      cadId: "1",
      importedAt: now,
      useCode: "A",
      siteAddress: "8 Hill St",
      addressKey: "8 HILL ST",
      street: "HILL ST",
      owner: sister,
      ownerKey: "sister",
      mailing,
      ownerOccupied: false,
      companyOwned: true,
    });
    const owner = { role: "Owner", company: sister, person: name, phone: number, email };
    await ctx.db.insert("permits", {
      source: "city",
      county: "Midland",
      city: "Midland",
      permitNumber: "2",
      name: "Repairs",
      addressKey: "8 HILL ST",
      appliedAt: now,
      importedAt: now,
      trades: [],
      contacts: [
        owner,
        { ...owner, role: "Owner Contractor", phone: "4325550123" },
        { ...owner, company: "Other LLC", phone: "4325550145" },
        { ...owner, person: "Other Person", phone: "4325550198" },
      ],
    });
  });
  expect(await read()).toMatchObject({
    phones: [{ number, source: "officer-permit" }],
    emails: [{ email, source: "officer-permit" }],
    stats: { linkedPermits: 1 },
  });
});

test.each(["REYES", "Reyes"])("license %s must be current and tied to the officer's company", async (last) => {
  const { t, peer, read, base } = await fixture();
  const license = await t.run(async (ctx) => {
    await ctx.db.patch(peer, { phones: [], emails: [] });
    await ctx.db.insert("outreachContacts", {
      ...base,
      name,
      key: "realtor:123",
      kinds: ["realtor"],
      phones: [phone],
      emails: [inbox],
    });
    return ctx.db.insert("realtors", {
      county: "Midland",
      licenseNumber: "123",
      type: "agent",
      name,
      first: "Dana",
      last,
      expiresAt: "2099-01-01",
      importedAt: now,
      seenAt: now,
      supervisor: false,
      brokerage: { licenseNumber: "311", name: "Other Brokerage", type: "brokerage" },
    });
  });
  expect(await read()).toMatchObject({ phones: [], emails: [] });
  await t.run((ctx) =>
    ctx.db.patch(license, { brokerage: { licenseNumber: "311", name: company, type: "brokerage" } }),
  );
  expect(await read()).toMatchObject({
    phones: [{ number, source: "officer-license" }],
    emails: [{ email, source: "officer-license" }],
  });
  await t.run((ctx) => ctx.db.patch(license, { expiresAt: "2020-09-27" }));
  expect(await read()).toMatchObject({ phones: [], emails: [] });
});

test("an individual roll record requires a personal address, and registered agents are excluded", async () => {
  const { t, peer, target, read } = await fixture();
  await t.run((ctx) =>
    ctx.db.patch(peer, { name: "REYES DANA", person: undefined, company: undefined, home: undefined }),
  );
  expect(await read()).toMatchObject({ phones: [], emails: [] });
  const ownerMail = { ...mailing, address: "22 Main Street" };
  await t.run((ctx) => ctx.db.patch(peer, { mailing: ownerMail, mail: mailKey(ownerMail) }));
  expect(await read()).toMatchObject({ phones: [{ number }], emails: [{ email }], stats: { linkedOwners: 1 } });
  await t.run((ctx) => ctx.db.patch(target, { person: { ...person, title: "Registered Agent" } }));
  expect(await read()).toMatchObject({ phones: [], emails: [] });
});

test("LeadOcean aliases require active ownership and a matching sales-tax entity, including linked companies", async () => {
  const { t, target, peer, read } = await fixture();
  const readAliases = () =>
    t.run(async (ctx) => (await officerRecords(ctx, (await ctx.db.get(target))!, "Midland", true)).aliases);
  const parcel = {
    county: "Midland",
    cadId: "1",
    importedAt: now,
    useCode: "F1",
    siteAddress: "8 Hill St",
    addressKey: "8 HILL ST",
    owner: "Mesa Ridge LLC DBA Copper Ridge",
    ownerKey: "target",
    mailing,
    ownerOccupied: false,
    companyOwned: true,
  };
  const outlet = {
    county: "Midland",
    address: parcel.siteAddress,
    addressKey: parcel.addressKey,
    taxpayerNumber: "100",
    outletNumber: "1",
    name: "Prairie Properties",
    city: "Midland",
    taxpayer: "MESA RIDGE, L.L.C.",
    importedAt: now,
    seenAt: now,
  };
  const targetParcel = await t.run(async (ctx) => {
    await ctx.db.patch(target, { brand: "Tenant Sign" });
    await ctx.db.patch(peer, { person: { ...person, via: "Aspen Management LLC" } });
    await ctx.db.insert("outlets", outlet);
    await ctx.db.insert("outlets", { ...outlet, taxpayer: "Mesa Ridge Inc", name: "Tenant Sign" });
    await ctx.db.insert("outlets", { ...outlet, taxpayer: undefined, name: "Unverified Store" });
    await ctx.db.insert("outlets", { ...outlet, county: "Ector", name: "Another County" });
    const peerSite = "9 HILL ST";
    await ctx.db.insert("parcels", { ...parcel, cadId: "2", addressKey: peerSite, owner: sister, ownerKey: "sister" });
    await ctx.db.insert("outlets", { ...outlet, addressKey: peerSite, taxpayer: sister, name: "Aspen Supply" });
    return ctx.db.insert("parcels", parcel);
  });
  expect((await read()).aliases).toEqual([]);
  expect((await readAliases()).sort()).toEqual(
    ["Aspen Management LLC", "Aspen Supply", parcel.owner, "Prairie Properties"].sort(),
  );
  await t.run(async (ctx) => {
    await ctx.db.patch(targetParcel, { retiredAt: now });
    await ctx.db.patch(peer, { person: { ...person, name: "Other Owner" } });
  });
  expect(await readAliases()).toEqual([]);
  await t.run(async (ctx) => {
    await ctx.db.patch(targetParcel, { retiredAt: undefined, owner: "Unrelated LLC" });
    await ctx.db.patch(peer, { person, status: "skip" });
  });
  expect(await readAliases()).toEqual([]);
  await t.run(async (ctx) => {
    await ctx.db.patch(targetParcel, { owner: company });
    await ctx.db.patch(target, { person: { ...person, title: "Registered Agent" } });
  });
  expect(await readAliases()).toEqual([]);
});

const filing = { ...person, source: "tx-comptroller" };
const active = {
  county: "Midland",
  cadId: "1",
  importedAt: now,
  useCode: "F1",
  siteAddress: "8 Hill St",
  addressKey: "8 HILL ST",
  owner: company,
  ownerKey: "target",
  mailing,
  ownerOccupied: false,
  companyOwned: true,
};
const home = {
  ...active,
  owner: "REYES DANA",
  addressKey: "22 MAIN ST",
  siteAddress: "22 Main Street",
  mailing: { ...mailing, address: "22 Main St" },
  useCode: "A1",
  ownerKey: "private-home",
  companyOwned: false,
  homestead: true,
  ownerOccupied: true,
};
const portfolio = { city: "Midland", county: "Midland", peers: [], domains: [], streets: [] };
const input = { name: company, company, person: filing, mailing };

test("independent current homestead can corroborate a residence, never the roll by itself", async () => {
  const { t, target, ocean, read } = await fixture();
  const id = await t.run((ctx) => ctx.db.insert("parcels", home));
  expect((await ocean()).officerPlaces).toEqual([]);
  await t.run((ctx) => ctx.db.patch(target, { person: filing }));
  expect((await read()).officerPlaces).toEqual([]);
  const { officerPlaces } = await ocean();
  expect(officerPlaces).toEqual([{ city: "Midland", state: "TX", source: "residence" }]);
  const profile = {
    meta: { source_ids: { person_id: "246" } },
    profile_data: { profile_full_name: "Dana M Reyes", profile_address: { city: "Midland", country_code: "US" } },
    contact_data: { contact_current_experiences: [{ company_name: company }] },
  };
  expect(assessLeadOcean(input, portfolio, [profile]).id).toBeUndefined();
  expect(assessLeadOcean(input, { ...portfolio, officerPlaces }, [profile]).id).toBe("246");
  await t.run((ctx) => ctx.db.insert("parcels", { ...home, cadId: "2" }));
  expect((await ocean()).officerPlaces).toEqual([]);
  await t.run((ctx) => ctx.db.patch(id, { retiredAt: now }));
  expect((await ocean()).officerPlaces).toHaveLength(1);
});

test.each([
  { retiredAt: now },
  { returnedMail: true },
  { homestead: false },
  { companyOwned: true },
  { ownerOccupied: false },
  { owner: "REYES DARREN" },
  { owner2: "REYES OTHER" },
  { siteAddress: "22 Main St Unit 7" },
  { mailing: { ...home.mailing, zip: "79707" } },
  { mailing: { ...home.mailing, address: "22 Main St Apt 2" } },
  { mailing: { ...home.mailing, city: "Odessa" } },
  { mailing: { ...home.mailing, state: "MI" } },
])("rejects partial or conflicting homestead records %j", async (change) => {
  const { t, target, ocean } = await fixture();
  await t.run(async (ctx) => {
    await ctx.db.patch(target, { person: filing });
    await ctx.db.insert("parcels", { ...home, ...change });
  });
  expect((await ocean()).officerPlaces).toEqual([]);
});

test("sister filings can corroborate business locations across different offices without exposing new locations", async () => {
  const { t, target, peer, ocean } = await fixture();
  const family = "MESA RIDGE",
    sisterName = "Mesa Ridge II LLC";
  const same = { ...filing, address: "22 Main Street, Midland, TX 79706" };
  await t.run(async (ctx) => {
    await ctx.db.patch(target, { family, person: filing });
    const otherMail = { address: "30 Oak Lane", city: "Odessa", state: "TX", zip: "79761" };
    await ctx.db.patch(peer, {
      name: sisterName,
      company: sisterName,
      family,
      person: same,
      home: same.address.toUpperCase(),
      mailing: otherMail,
      mail: mailKey(otherMail),
    });
  });
  const data = await ocean();
  expect(data).toMatchObject({
    aliases: [sisterName],
    peers: [],
    phones: [],
    emails: [],
    officerPlaces: [{ city: "Odessa", state: "TX", source: "business" }],
  });
  const enriched = { ...portfolio, aliases: data.aliases, officerPlaces: data.officerPlaces };
  expect(officerPlan(input, enriched)).toEqual(officerPlan(input, portfolio));
  const profile = {
    meta: { source_ids: { person_id: "1234" } },
    profile_data: { profile_full_name: name, profile_address: { city: "Odessa", state: "TX", country_code: "US" } },
    contact_data: { contact_current_experiences: [{ company_name: sisterName }] },
  };
  expect(assessLeadOcean(input, portfolio, [profile]).id).toBeUndefined();
  expect(assessLeadOcean(input, enriched, [profile]).id).toBe("1234");
  for (const change of [
    { name: "Dana X Reyes" },
    { address: "22 Main Street Unit 8, Midland, TX 79706" },
    { source: "roll" },
    { address: "22 Main Street, Midland, TX 79707" },
    { title: "Former officer" },
  ]) {
    await t.run((ctx) => ctx.db.patch(peer, { person: { ...same, ...change } }));
    expect(await ocean()).toMatchObject({ aliases: [], officerPlaces: [] });
  }
});

test("only owner-specific permit DBAs and branches of the same legal taxpayer are evidence", async () => {
  const { t, ocean, read } = await fixture();
  const alias = company + " DBA Hill Contracting";
  const outlet = {
    county: "Midland",
    address: active.siteAddress,
    addressKey: active.addressKey,
    taxpayerNumber: "10000000011",
    outletNumber: "1",
    name: "Main Street Supply",
    city: "Midland",
    taxpayer: company,
    importedAt: now,
    seenAt: now,
  };
  const branch = {
    ...outlet,
    outletNumber: "2",
    address: "10 SECOND ST",
    addressKey: "10 SECOND ST",
    name: "Leased Branch",
  };
  const { parcel, permit } = await t.run(async (ctx) => {
    const parcel = await ctx.db.insert("parcels", active);
    const permit = await ctx.db.insert("permits", {
      source: "city",
      county: "Midland",
      city: "Midland",
      permitNumber: "1386",
      name: "New work",
      addressKey: active.addressKey,
      appliedAt: now,
      importedAt: now,
      trades: [],
      contacts: [
        { role: "Owner", person: name, company: alias },
        { role: "Owner", person: "Dana Hill", company: company + " DBA Other Owner" },
        { role: "Owner", person: name, company: "Mesa Ridge Inc DBA Different Entity" },
        { role: "Contractor", person: name, company: company + " DBA Contractor" },
      ],
    });
    await ctx.db.insert("outlets", outlet);
    await ctx.db.insert("outlets", branch);
    await ctx.db.insert("outlets", { ...branch, name: "Other Legal Entity", taxpayer: "Mesa Ridge Inc" });
    await ctx.db.insert("outlets", { ...branch, name: "Other Taxpayer", taxpayerNumber: "10000000012" });
    await ctx.db.insert("outlets", { ...branch, name: "Other County", county: "Ector" });
    return { parcel, permit };
  });
  expect((await read()).aliases).toEqual([]);
  const data = await ocean();
  expect(data.aliases.sort()).toEqual([outlet.name, branch.name, alias].sort());
  expect(data.officerPlaces).toEqual([{ city: "Midland", state: "TX", source: "business" }]);
  await t.run((ctx) => ctx.db.patch(parcel, { deedDate: "2099-03-21" }));
  expect((await ocean()).aliases.sort()).toEqual([outlet.name, branch.name].sort());
  await t.run((ctx) => ctx.db.patch(parcel, { deedDate: undefined }));
  await t.run((ctx) => ctx.db.patch(permit, { status: "Withdrawn" }));
  expect((await ocean()).aliases.sort()).toEqual([outlet.name, branch.name].sort());
  await t.run((ctx) => ctx.db.patch(parcel, { retiredAt: now }));
  expect(await ocean()).toMatchObject({ aliases: [], officerPlaces: [] });
});

test("link an independent brokerage only through a single active license and the exact validated named email", async () => {
  const { t, base, target, peer, ocean } = await fixture();
  const brokerage = "Mountain Valley Realty LLC";
  const work = { ...inbox, nameMatch: true };
  const license = {
    county: "Midland",
    licenseNumber: "5188",
    type: "agent" as const,
    name,
    first: "Dana",
    last: "Reyes",
    expiresAt: "2099-01-01",
    importedAt: now,
    seenAt: now,
    supervisor: false,
    brokerage: { licenseNumber: "712", name: brokerage, type: "brokerage" as const },
  };
  const { saved, licenseId } = await t.run(async (ctx) => {
    await ctx.db.patch(peer, { status: "skip" });
    await ctx.db.patch(target, { emails: [work] });
    const saved = await ctx.db.insert("outreachContacts", {
      ...base,
      name,
      company: brokerage,
      key: "realtor:5188",
      kinds: ["realtor"],
      emails: [work],
      phones: [phone],
    });
    const licenseId = await ctx.db.insert("realtors", license);
    return { saved, licenseId };
  });
  expect(await ocean()).toMatchObject({ aliases: [brokerage], phones: [], emails: [], stats: { linkedSponsor: 1 } });
  for (const change of [
    { verified: false },
    { nameMatch: false },
    { email: "dreyes@other.test" },
    { grade: "F" },
    { checked: "unknown" },
  ]) {
    await t.run((ctx) => ctx.db.patch(saved, { emails: [{ ...work, ...change }] }));
    expect((await ocean()).aliases).toEqual([]);
  }
  await t.run(async (ctx) => {
    await ctx.db.patch(saved, { emails: [work] });
    await ctx.db.patch(licenseId, { expiresAt: "2000-03-21" });
  });
  expect((await ocean()).aliases).toEqual([]);
  const second = await t.run(async (ctx) => {
    await ctx.db.patch(licenseId, { expiresAt: license.expiresAt });
    return ctx.db.insert("realtors", { ...license, licenseNumber: "5189" });
  });
  expect((await ocean()).aliases).toEqual([]);
  await t.run(async (ctx) => {
    await ctx.db.patch(second, { expiresAt: "2000-03-21" });
    await ctx.db.insert("emailOptOuts", { organizationId: base.organizationId, email, at: now, how: "reply" });
  });
  expect((await ocean()).aliases).toEqual([]);
});
