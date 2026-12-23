import { expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { familyKey, mailKey } from "./lib/outreach";
import { personRecords } from "./lib/personRecords";
import { personAlternatives } from "./lib/personAlternatives";
import type { Person } from "./lib/skipTrace";

const company = "Mesa Ridge LLC";
const person = {
  name: "Reyes, Dana",
  title: "Manager",
  source: "tx-comptroller",
  address: "PO Box 1200, Midland, TX 79706",
};
const other = { ...person, name: "Jordan Parks", address: "99 Oak Ave, Midland, TX 79706" };
const mailing = { address: "22 Main St", city: "Midland", state: "TX", zip: "79706" };
const now = new Date().toISOString();
const parcel = {
  county: "Midland",
  cadId: "1",
  importedAt: now,
  useCode: "A1",
  siteAddress: "22 Main Street",
  addressKey: "22 MAIN ST",
  owner: "REYES DANA",
  ownerKey: "home",
  mailing,
  ownerOccupied: true,
  homestead: true,
  companyOwned: false,
};
async function fixture() {
  const t = setup();
  const { organizationId, userId } = await signUp(t, "person@test.example");
  const base = {
    organizationId,
    name: company,
    company,
    person,
    mailing,
    mail: mailKey(mailing),
    family: familyKey(company),
    home: person.address.toUpperCase(),
    properties: 5,
    totalValueCents: 0,
    why: "Investor",
    listIds: [],
    status: "new" as const,
    createdAt: now,
    kinds: ["investor" as const],
  };
  const id = await t.run((ctx) => ctx.db.insert("outreachContacts", { ...base, key: "target" }));
  const read = (roster: Person[] = []) =>
    t.run(async (ctx) => personRecords(ctx, (await ctx.db.get(id))!, "Midland", roster));
  return { t, id, base, read, userId };
}

test("treats a company mailing street as a home only when a direct officer and one current homestead agree", async () => {
  const { t, id, read } = await fixture();
  expect((await read()).residences).toEqual([]);
  const home = await t.run((ctx) => ctx.db.insert("parcels", parcel));
  const evidence = await read([other]);
  expect(evidence.residences).toEqual([{ name: "Dana Reyes", address: "22 Main St, Midland, TX, 79706" }]);
  expect(
    personAlternatives({ name: company, company, person, mailing }, evidence).map((item) => item.input.person.address),
  ).toEqual(["22 Main St, Midland, TX, 79706", other.address]);
  const old = await t.run((ctx) => ctx.db.get(id));
  expect(old?.person).toEqual(person);
  const duplicate = await t.run((ctx) => ctx.db.insert("parcels", { ...parcel, cadId: "2" }));
  expect((await read()).residences).toEqual([]);
  await t.run((ctx) => ctx.db.delete(duplicate));
  for (const mismatch of [
    { owner: "REYES DALE" },
    { owner: "REYES DANA JR" },
    { owner2: "REYES DAVE" },
    { returnedMail: true },
    { companyOwned: true },
    { homestead: false },
    { ownerOccupied: false },
    { siteAddress: "22 Main St #2" },
    { mailing: { ...mailing, address: "22 Main St #2" } },
    { mailing: { ...mailing, zip: "79701" } },
    { retiredAt: now },
    { county: "Ector" },
  ]) {
    await t.run((ctx) => ctx.db.replace(home, { ...parcel, ...mismatch }));
    expect((await read()).residences).toEqual([]);
  }
});

test("keeps each verified officer's own addresses, rejects cross-organization and related company records", async () => {
  const { t, base, read } = await fixture();
  const second = await signUp(t, "other@test.example");
  const same = { ...base, person: other };
  await t.run(async (ctx) => {
    const rows = [
      { ...same, company: "Mesa Ridge, L.L.C.", name: "Mesa Ridge, L.L.C.", mail: undefined, home: undefined },
      { ...same, person: { ...other, address: "85 First Street, Midland TX 79706" } },
      { ...same, person: { ...other, name: "Outside Org" }, organizationId: second.organizationId },
      { ...same, company: "Mesa Ridge Inc", person: { ...other, name: "Another Entity" } },
      { ...same, company: "Mesa Ridge II LLC", person: { ...other, name: "Related Company" } },
      { ...same, person: { ...other, name: "Former Officer", title: "Former President" } },
      { ...same, person: { ...other, name: "Cross Entity", via: "Parent LLC" } },
      { ...same, person: { ...other, name: "Roll Guess", source: "roll" } },
      { ...same, person: { ...other, name: "Skipped Officer" }, status: "skip" as const },
      { ...same, person: { ...other, name: "Sample Officer" }, note: "Sample owner" },
    ];
    for (const [i, row] of rows.entries()) await ctx.db.insert("outreachContacts", { ...row, key: "peer-" + i });
  });
  const evidence = await read();
  expect(evidence.officers?.map((p) => p.name).sort()).toEqual(["Jordan Parks", "Jordan Parks", "Reyes, Dana"]);
  expect(
    personAlternatives({ name: company, company, person, mailing }, evidence)
      .map((item) => item.input.person.address)
      .sort(),
  ).toEqual(["85 First Street, Midland TX 79706", other.address]);
});

test("the current lookup can read its own record, but simulated and suppressed targets supply no evidence", async () => {
  const { t, id, read } = await fixture();
  const locked = { status: "locked" as const };
  const enrichment = { person: locked, phone: { status: "running" as const }, email: locked };
  await t.run((ctx) => ctx.db.patch(id, { enrichment }));
  expect((await read()).officers).toEqual([person]);
  await t.run((ctx) => ctx.db.patch(id, { enrichment: { ...enrichment, person: { ...locked, simulated: true } } }));
  expect(await read([other])).toEqual({ blocked: true });
  await t.run((ctx) => ctx.db.patch(id, { enrichment: undefined, status: "skip" }));
  expect(await read([other])).toEqual({ blocked: true });
});

test("active job and field ownership are required, stale identities and paused lists cannot read alternates", async () => {
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  try {
    const {
      t,
      id: contactId,
      base: { organizationId },
      userId,
    } = await fixture();
    const job = await t.run(async (ctx) => {
      await ctx.db.patch(organizationId, { toolsUnlockedAt: now });
      const listId = await ctx.db.insert("outreachLists", {
        organizationId,
        title: "Test investors",
        definition: { who: "investor", county: "Midland" },
        createdAt: now,
        createdBy: userId,
        rowCount: 1,
        done: 0,
        truncated: false,
      });
      await ctx.db.patch(contactId, {
        listIds: [listId],
        enrichment: {
          email: { status: "running", requestedBy: userId, at: now },
          phone: { status: "locked" },
          person: { status: "locked" },
        },
      });
      const queueId = await ctx.db.insert("outreachQueue", {
        organizationId,
        contactId,
        listId,
        at: now,
        notBefore: 0,
        state: "active",
        unified: true,
        discovery: true,
        fields: ["email"],
      });
      return { contactId, queueId, listId };
    });
    const args = { job, fields: ["email" as const], officers: [other] };
    const result = await t.query(internal.alternatePeople.records, args);
    expect(result?.officers).toEqual([person, other]);
    expect(await t.query(internal.alternatePeople.records, { ...args, fields: ["phone"] })).toBeNull();
    expect(await t.query(internal.alternatePeople.records, { ...args, job: { ...job, listId: undefined } })).toBeNull();
    await t.run((ctx) => ctx.db.patch(contactId, { person: other }));
    expect(await t.query(internal.alternatePeople.records, { ...args, identity: result!.identity })).toBeNull();
    await t.run((ctx) => ctx.db.patch(job.listId, { archivedAt: now }));
    expect(await t.query(internal.alternatePeople.records, args)).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
  }
});
