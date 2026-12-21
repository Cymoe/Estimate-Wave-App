import { afterEach, expect, test, vi } from "vitest";
import { setup, signUp } from "./test.setup";
import { api, internal } from "./_generated/api";
import { ownerMatch, searchIdentity } from "./lib/ownerSearch";
import { likelyBoomer, combineBands } from "./lib/ownerAge";
import { addressOf, matchKey, leadResults, readBand, untouchedTrial, usaResult, settings } from "./lib/ageProviders";
import { OwnerGrouper } from "./lib/outreach";

const mailing = { address: "100 Orchard Dr", city: "MIDLAND", state: "TX", zip: "79701" };
const name = "Sample Janet";
const owner = { mailing, name };
const at = "2026-10-05T00:00:00.000Z";
const header = "First Name,Last Name,Mailing Address,Mailing City,Mailing State,Mailing Zip,Age Range,As Of Year";
const line = "Janet,Sample,100 Orchard Drive,Midland,TX,79701,65-74,2026";
const feed = "https://demo.r2.cloudflarestorage.com/bucket/lead.csv?X-Amz-Signature=testing";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function fixture() {
  vi.useFakeTimers({ now: Date.parse(at), toFake: ["Date"] });
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "age-test@example.org");
  const key = OwnerGrouper.keyFor({ owner: name, mailing })!;
  const record = {
    organizationId,
    key,
    mailing,
    name,
    properties: 1,
    totalValueCents: 0,
    why: "Test",
    listIds: [],
    status: "new" as const,
    createdAt: at,
    kinds: ["land" as const],
  };
  const { id, home, skip } = await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    const parcel = {
      county: "Midland",
      siteAddress: "Test",
      addressKey: "Test",
      owner: name,
      mailing,
      ownerOccupied: false,
      companyOwned: false,
      importedAt: at,
      rollAt: at,
      ownerId: "SYNTH123",
      ownerKey: key,
    };
    await ctx.db.insert("parcels", { ...parcel, cadId: "1", useCode: "C1" });
    const home = await ctx.db.insert("parcels", {
      ...parcel,
      cadId: "2",
      useCode: "A1",
      homestead: true,
      over65: true,
    });
    const id = await ctx.db.insert("outreachContacts", record);
    const skip = await ctx.db.insert("outreachContacts", { ...record, key: "skip", status: "skip" });
    return { id, home, skip };
  });
  const request = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected network request"));
  vi.stubGlobal("fetch", request);
  const start = (useTrial = false) =>
    as.mutation(api.ageChecks.start, { organizationId, contactIds: [id, skip, id], useTrial });
  const finish = () => t.finishAllScheduledFunctions(() => {});
  const status = async () => (await as.query(api.ageChecks.status, { organizationId })).report!;
  const contact = async () =>
    (await as.query(api.outreach.contacts, { organizationId })).rows.find((c) => c.id === id)!;
  const trial = () => {
    vi.stubEnv("OUTREACH_AGE_ORG_ID", organizationId);
    vi.stubEnv("OUTREACH_USASKIPS_TRIAL_KEY", "usk_test");
    vi.stubEnv("OUTREACH_USASKIPS_TRIAL_ONLY", "true");
  };
  return { t, as, organizationId, userId, id, skip, key, home, record, request, start, status, finish, contact, trial };
}

test("CAD requires matching active roll, matching owner ID and a separate residence, never a birth year", async () => {
  const { t, home, request, start, finish, contact, status } = await fixture();
  await start();
  await finish();
  expect(await status()).toMatchObject({ seniors: 1, checked: 1, total: 2, state: "done" });
  expect((await contact()).ageHints).toMatchObject({ seniorRoll: at });
  expect((await contact()).ownerAge).toBeUndefined();
  for (const patch of [
    { ownerId: "other" },
    { ownerId: "SYNTH123", rollAt: "2020" },
    { rollAt: at, retiredAt: at },
    { retiredAt: undefined, useCode: "C1" },
    { useCode: "A1", county: "Ector" },
  ]) {
    await t.run((ctx) => ctx.db.patch(home, patch));
    await start();
    await finish();
    expect((await contact()).ageHints?.seniorRoll).toBeUndefined();
  }
  expect(request).not.toHaveBeenCalled();
});
test("dated age evidence is conservative at generational boundaries and ignores undated ages", () => {
  const who = searchIdentity(owner)!;
  const sample = (s: string) => ({
    title: "sample",
    url: "https://example.org/abc",
    text: "Janet Sample " + s + ". 100 Orchard Drive, Midland TX 79701",
  });
  const m = (s: string) => ownerMatch(who, [sample(s)], true);
  expect(m("age 69").band).toBeUndefined();
  expect(m("age 69 in 2026").birth).toBeUndefined();
  expect(likelyBoomer(m("age 69 as of 2026"))).toBe(true);
  expect(likelyBoomer(m("age 61 in 2026"))).toBe(false);
  expect(likelyBoomer(m("age 80 in 2026"))).toBe(false);
  expect(likelyBoomer({ band: readBand("65+", 2026, "test") })).toBe(false);
  expect(m("birthdate August 1953").birth?.year).toBe(1953);
  expect(ownerMatch(who, [sample("aged 64 in 2026"), sample("aged 78 in 2026")], true).ageConflict).toBe(true);
  expect(combineBands({ band: readBand("55-64", 2026, "test") }, readBand("72", 2026, "sample")!).conflict).toBe(
    true,
  );
});
test("LeadPost uses exact postal matches, declines duplicates, applies automatically and respects removal", async () => {
  const { as, t, organizationId, id, request, start, finish, contact, key, status } = await fixture();
  vi.stubEnv("OUTREACH_AGE_ORG_ID", organizationId);
  vi.stubEnv("OUTREACH_LEADPOST_FREE_RESULTS_URL", feed);
  const k = matchKey(addressOf(owner)!);
  expect(leadResults([header, line, line].join("\n"), 2026).get(k)).toBeNull();
  expect(leadResults([header, line.replace("79701", "79702")].join("\n"), 2026).has(k)).toBe(false);
  request.mockImplementation(async () => new Response([header, line].join("\n")));
  await start();
  await finish();
  expect(request.mock.calls[0]).toEqual([feed, expect.objectContaining({ method: "GET", redirect: "error" })]);
  expect(await status()).toMatchObject({ leadMatches: 1, usaMatches: 0 });
  expect(likelyBoomer((await contact()).ageHints)).toBe(true);
  await as.mutation(api.outreach.setBirthYear, { organizationId, contactId: id, key, year: null });
  await start();
  await finish();
  expect((await contact()).ageHints).toBeUndefined();
  expect(await t.run((ctx) => ctx.db.query("walletTransactions").first())).toBeNull();
});
test("no mixed, unknown, depleted, or cross-organization credits can submit an order", async () => {
  const { trial, start, finish, request, status } = await fixture();
  trial();
  expect(settings("different", process.env).usa).toBeUndefined();
  for (const b of [
    { credits: 25 },
    { balance: 25, trial_credits: 25, plan_credits: 1 },
    { credits: 25, free_credits: 25, paid_credits: 1 },
    { credits: 22, free_credits: 22 },
    { balance: 25, free_credits: 25, auto_recharge: true },
  ])
    expect(untouchedTrial(b)).toBe(false);
  request.mockResolvedValueOnce(Response.json({ balance: 25 }));
  await start(true);
  await finish();
  expect((await status()).usa).toBe("free credits unverified");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1]?.method).toBe("GET");
});
test("USASkips only sends one trial batch and accepts matching identities with opaque references", async () => {
  const { t, trial, start, finish, request, status, contact } = await fixture();
  trial();
  let ref = "";
  request.mockImplementation(async (url, opt) => {
    if (String(url).endsWith("/balance")) return Response.json({ credits: 25, free_credits: 25, paid_credits: 0 });
    if (opt?.method === "POST") {
      const body = JSON.parse(String(opt.body));
      ref = body.rows[0].id;
      return Response.json({ job_id: "test-job", credits_held: body.rows.length });
    }
    if (String(url).endsWith("/test-job")) return Response.json({ status: "completed" });
    return Response.json({
      results: [
        {
          id: ref,
          name: "Janet Sample",
          age: 70,
          current_address: "100 Orchard Drive, Midland TX 79701",
          phones: ["private"],
        },
      ],
    });
  });
  await start(false);
  await finish();
  expect(request).not.toHaveBeenCalled();
  const id = await start(true);
  await finish();
  if ((await status()).state === "running") {
    await t.action(internal.ageChecks.run, { id });
  }
  expect(await status()).toMatchObject({ usaMatches: 1, state: "done" });
  const c = await contact();
  expect(c.ageHints?.band?.source).toBe("USASkips");
  expect(c.ownerAge).toBeUndefined();
  expect(JSON.stringify(c)).not.toContain("private");
  expect(
    usaResult({ name: "Janet Sample", current_address: "101 Orchard Drive, Midland TX 79701", age: 67 }, owner, 2026),
  ).toBeUndefined();
  await start(true);
  await finish();
  expect(request.mock.calls.filter(([, opt]) => opt?.method === "POST")).toHaveLength(1);
  expect(await t.run((ctx) => ctx.db.query("outreachDncBatches").first())).toBeNull();
});

test("1,353 synthetic individuals across overlapping lists, with no credentials or outbound requests", async () => {
  const { t, record, request, as, organizationId, finish, status, id } = await fixture();
  const contacts = [id];
  for (let i = 1; i < 1353; i += 100) {
    contacts.push(
      ...(await t.run(async (ctx) => {
        const ids = [];
        for (let j = i; j < Math.min(i + 100, 1353); j++) {
          const c = { ...record, mailing: { ...record.mailing, address: j + " Fictional Road" } };
          ids.push(
            await ctx.db.insert("outreachContacts", {
              ...c,
              key: OwnerGrouper.keyFor({ owner: c.name, mailing: c.mailing })!,
            }),
          );
        }
        return ids;
      })),
    );
  }
  await as.mutation(api.ageChecks.start, {
    organizationId,
    contactIds: [...contacts, ...contacts.slice(0, 12)],
    useTrial: true,
  });
  await finish();
  expect(await status()).toMatchObject({
    total: 1353,
    checked: 1353,
    seniors: 1,
    lead: "off",
    usa: "off",
    state: "done",
  });
  expect(request).not.toHaveBeenCalled();
  expect(await t.run((ctx) => ctx.db.query("outreachFreePasses").first())).toBeNull();
}, 30000);
test("a dated publication can supply approximate age without inferring a birth year", () => {
  const who = searchIdentity(owner)!;
  const p = {
    url: "https://example.org/synthetic",
    title: "Test",
    text: "Janet Sample is 70 years old. 100 Orchard Drive Midland TX 79701",
  };
  expect(ownerMatch(who, [p], true).band).toBeUndefined();
  const result = ownerMatch(who, [{ ...p, publishedDate: "2025-01-01" }], true);
  expect(result.band).toMatchObject({ min: 70, asOf: 2025 });
  expect(result.birth).toBeUndefined();
});

test("homeowners can qualify on their own residence and share results across non-land lists", async () => {
  const { t, as, organizationId, userId, id, key, home, start, finish, request, status, contact } = await fixture();
  const lists = await t.run(async ctx => {
    const lot = await ctx.db.query("parcels").withIndex("by_cad_id", q => q.eq("cadId", "1")).unique();
    await ctx.db.delete(lot!._id);
    const listIds = [];
    for (const who of ["wealthy","recent_buyer"] as const) {
      listIds.push(await ctx.db.insert("outreachLists", {
        organizationId, createdBy: userId, createdAt: at, definition: { who, county: "Midland" },
        rowCount: 1, done: 0, truncated: false, title: who,
      }));
    }
    await ctx.db.patch(id, { listIds, kinds: ["wealthy","recent_buyer"],
      property: { parcelId: home, useCode:"A1", address:"Test" } });
    return listIds;
  });
  await start();
  await finish();
  expect(await status()).toMatchObject({ checked:1, seniors:1, state:"done" });
  await as.mutation(api.outreach.setBirthYear, { organizationId, contactId:id, key, year:1960 });
  for (const listId of lists) {
    const result = await as.query(api.outreach.contacts, { organizationId, listId });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ id, ownerAge:{year:1960}, ageHints:{seniorRoll:at} });
  }
  await t.run(ctx => ctx.db.patch(home,{ retiredAt:at }));
  await start();
  await finish();
  expect((await contact()).ageHints?.seniorRoll).toBeUndefined();
  expect((await contact()).ownerAge?.year).toBe(1960);
  expect(request).not.toHaveBeenCalled();
});

test("commercial owners need matching active CAD IDs and company records are excluded",async()=>{
  const { t, id, home, start, finish, contact, request, status } = await fixture();
  await t.run(async ctx => {
    const lot = await ctx.db.query("parcels").withIndex("by_cad_id", q => q.eq("cadId", "1")).unique();
    await ctx.db.patch(lot!._id,{ useCode:"F1" });
    await ctx.db.patch(id,{kinds:["commercial","storage"],property:{parcelId:lot!._id,address:"Test",useCode:"F1"}});
  });
  await start(); await finish();
  expect((await contact()).ageHints?.seniorRoll).toBe(at);
  await t.run(ctx=>ctx.db.patch(home,{ownerId:"other"}));
  await start(); await finish();
  expect((await contact()).ageHints?.seniorRoll).toBeUndefined();
  await t.run(ctx=>ctx.db.patch(id,{company:"Test LLC"}));
  await start(); await finish();
  expect(await status()).toMatchObject({checked:0,seniors:0});
  expect(request).not.toHaveBeenCalled();
});
