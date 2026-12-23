import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { snapshot } from "./freePass";
import type { Page, Portfolio } from "./lib/investorDiscovery";
import { seal } from "./lib/secretBox";
import { savedEmployerClues, workQueries } from "./lib/workClues";
import { setup, signUp } from "./test.setup";
import { discoverContacts } from "./waterfallDiscovery";

const company = "Mesa Copper LLC";
const person = { name: "Dana Reyes", title: "Manager", source: "tx-comptroller" };
const mailing = { address: "41 Main Street", city: "Midland", state: "TX", zip: "79701" };
const input = { name: company, company, mailing, person };
const portfolio: Portfolio = { county: "Midland", city: "Midland", streets: [], peers: [], domains: [] };
const page: Page = {
  title: "North Peak | Leadership",
  url: "https://northpeak.com/team",
  text: "Dana Reyes, President at North Peak and Managing Member of Mesa Copper LLC, Midland TX.",
};
const profile = {
  meta: { source_ids: { person_id: "176312537" } },
  profile_data: { profile_full_name: person.name, profile_address: { city: "Midland", state: "TX" } },
  contact_data: { contact_current_experiences: [{ company_name: "North Peak", job_title: "President" }] },
};
const scope = { listId: "list", contactId: "contact", identity: "original" };
const evidence = (rows: unknown[], bound = scope) => seal(JSON.stringify({ scope: bound, rows, thin: false }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("saved employer clues reject conflicting identities, former roles, incomplete names and wrong scopes", async () => {
  vi.stubEnv("MAILBOX_KEY", btoa("k".repeat(32)));
  const read = (box: string) => savedEmployerClues(input, portfolio, scope, box);
  const original = await evidence([profile]);
  expect(await read(original)).toEqual(["North Peak"]);
  for (const key of Object.keys(scope)) {
    expect(await read(await evidence([profile], { ...scope, [key]: "different" }))).toEqual([]);
  }
  expect(await read("broken")).toEqual([]);
  for (const bad of [
    { ...profile, profile_data: { ...profile.profile_data, profile_full_name: "D Reyes" } },
    { ...profile, profile_data: { ...profile.profile_data, profile_full_name: "Tyler Reyes" } },
    { ...profile, profile_data: { ...profile.profile_data, profile_address: { city: "Dallas", state: "TX" } } },
    { ...profile, contact_data: { ...profile.contact_data, contact_still_at_company_status: false } },
    { ...profile, contact_data: { ...profile.contact_data, opted_out: true } },
    {
      ...profile,
      contact_data: {
        contact_current_experiences: [
          { company_name: "Former LLC", current: false },
          { company_name: "Past LLC", end_date: "2020" },
          { company_name: "Example", job_title: "Registered agent" },
          { company_name: "test@invalid.example" },
        ],
      },
    },
  ])
    expect(await read(await evidence([bad]))).toEqual([]);
});

test("search terms stay bounded and include only independently linked businesses and a full name", () => {
  const queries = workQueries(input, {
    ...portfolio,
    alias: "Unverified Tenant",
    aliases: [
      "41 Main Street",
      "test@local.example",
      "https://example.com",
      "North Peak",
      "North Peak LLC",
      "Second LLC",
      "Third LLC",
    ],
    officerPlaces: [{ source: "residence", city: "Dallas", state: "TX" }],
  });
  expect(queries).toHaveLength(3);
  expect(queries.join(" ")).toMatch(/North Peak.*Second LLC.*site:linkedin\.com\/in\//);
  expect(queries.join(" ")).not.toMatch(/Third|Tenant|Main|Dallas|@|example|79701/);
  expect(workQueries({ ...input, person: { ...person, name: "D. Reyes" } }, portfolio)).toEqual([]);
  expect(workQueries(input, { ...portfolio, aliases: ["Mesa Copper LLC D/B/A North Peak"] })[0]).toContain('"North Peak"');
});

async function fixture() {
  vi.useFakeTimers({ now: Date.parse("2026-06-10T12:00:00Z"), toFake: ["Date"] });
  vi.stubEnv("MAILBOX_KEY", btoa("k".repeat(32)));
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  for (const key of ["TREG_TOKEN", "TREG_TEAM_TOKEN", "TREG_API_KEY"]) vi.stubEnv(key, "");
  const send = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected provider call"));
  vi.stubGlobal("fetch", send);
  const t = setup();
  const { organizationId, userId } = await signUp(t, "admin@local.example");
  const at = new Date().toISOString();
  const job = await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    const listId = await ctx.db.insert("outreachLists", {
      organizationId,
      title: "Companies",
      createdBy: userId,
      createdAt: at,
      definition: { county: "Midland", who: "investor", companyOwned: true },
      rowCount: 1,
      done: 0,
      truncated: false,
    });
    const contactId = await ctx.db.insert("outreachContacts", {
      ...input,
      key: "target",
      organizationId,
      properties: 5,
      totalValueCents: 0,
      why: "Investor",
      listIds: [listId],
      kinds: ["investor"],
      status: "new",
      createdAt: at,
      enrichment: {
        phone: { status: "locked" },
        person: { status: "found" },
        email: { status: "running", at, requestedBy: userId },
      },
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    const queueId = await ctx.db.insert("outreachQueue", {
      organizationId,
      listId,
      contactId,
      at,
      notBefore: 0,
      state: "active",
      unified: true,
      discovery: true,
      fields: ["email"],
    });
    return { listId, contactId, queueId };
  });
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", job.listId);
  const record = vi.fn();
  const verify = vi.fn<(_: string) => Promise<{ verdict: "valid" | "invalid" }>>(async () => ({ verdict: "valid" }));
  const search = vi.fn<(query: string) => Promise<Page[]>>().mockResolvedValue([page]);
  const read = () => t.query(internal.waterfallDiscovery.context, { job, fields: ["email"], person, resolveWork: true });
  const run = () =>
    discoverContacts(
      { runQuery: t.query.bind(t) } as ActionCtx,
      job,
      input,
      { phone: false, email: true, person: false },
      search,
      verify,
      send,
      record,
    );
  const save = () =>
    t.run(async (ctx) => {
      const identity = snapshot((await ctx.db.get(job.contactId))!);
      const box = await evidence([profile], { listId: job.listId, contactId: job.contactId, identity });
      await ctx.db.insert("outreachOceanEvidence", { contactId: job.contactId, listId: job.listId, organizationId, box });
    });
  return { t, job, search, send, verify, record, read, save, run, at };
}

test("only independent corroboration can promote a current private clue, without exposing the clue in queries", async () => {
  const { save, run, search, record, send, verify, read } = await fixture();
  await run();
  expect(record).not.toHaveBeenCalled();
  await save();
  const context = await read();
  expect(context?.work?.employers).toEqual(["North Peak"]);
  search.mockResolvedValue([{ ...page, text: "Dana Reyes, President at North Peak, Midland TX." }]);
  expect(await run()).toEqual({});
  expect(record).not.toHaveBeenCalled();
  search.mockResolvedValue([page]);
  expect(await run()).toEqual({});
  expect(record).toHaveBeenCalledWith(
    { domain: "northpeak.com", company: "North Peak", person: person.name },
    context?.identity,
  );
  expect(JSON.stringify(search.mock.calls)).not.toMatch(/North Peak|Main|79701/);
  expect(send).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
});

test("no private clue crosses list, identity, membership or expiry boundaries", async () => {
  const { save, t, job, read } = await fixture();
  await save();
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", "other");
  expect((await read())?.work?.employers).toEqual([]);
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", job.listId);
  await t.run((ctx) => ctx.db.patch(job.contactId, { mailing: { ...mailing, city: "Odessa" } }));
  expect((await read())?.work?.employers).toEqual([]);
  await t.run((ctx) => ctx.db.patch(job.contactId, { mailing }));
  expect((await read())?.work?.employers).toEqual(["North Peak"]);
  vi.setSystemTime(Date.now() + 15 * 86400000);
  expect((await read())?.work?.employers).toEqual([]);
  vi.setSystemTime(Date.now() - 15 * 86400000);
  await t.run(async (ctx) => ctx.db.delete((await ctx.db.query("outreachMembers").unique())!._id));
  expect((await read())?.work?.employers).toEqual([]);
});

test("a tenant's trading name cannot substitute for a brand tied to the filed taxpayer", async () => {
  const { t, at, read, run, record, search } = await fixture();
  await t.run(async (ctx) => {
    const addressKey = "80 OAK DR";
    await ctx.db.insert("parcels", {
      county: "Midland",
      cadId: "123",
      useCode: "C",
      siteAddress: addressKey,
      addressKey,
      owner: company,
      ownerKey: "target",
      mailing,
      ownerOccupied: false,
      companyOwned: true,
      importedAt: at,
    });
    for (const [name, taxpayer] of [
      ["North Peak", company],
      ["Other Name", "Other Company LLC"],
    ]) {
      await ctx.db.insert("outlets", {
        name,
        taxpayer,
        county: "Midland",
        taxpayerNumber: "10000000001",
        outletNumber: name,
        city: "Midland",
        address: addressKey,
        addressKey,
        importedAt: at,
        seenAt: at,
      });
    }
  });
  expect((await read())?.work?.aliases).toEqual(["North Peak"]);
  search.mockImplementation(async (q) =>
    q.includes("North Peak") ? [{ ...page, text: "Dana Reyes, President at North Peak, Midland TX." }] : [],
  );
  await run();
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ domain: "northpeak.com" }), expect.any(String));
});

test("a stale company cannot authorize a lookup after a delayed public result", async () => {
  const { t, job, save, run, search, record } = await fixture();
  await save();
  search.mockImplementationOnce(async () => {
    await t.run((ctx) => ctx.db.patch(job.contactId, { brand: "Different business" }));
    return [page];
  });
  expect(await run()).toEqual({});
  expect(record).not.toHaveBeenCalled();
});

test("a verified free email stops work discovery before additional searches", async () => {
  const { run, search, record } = await fixture();
  search.mockResolvedValue([
    { ...page, text: "Dana Reyes, Owner of Mesa Copper LLC, Midland TX. Email dreyes@mesacopper.com" },
  ]);
  expect(await run()).toMatchObject({ emails: [{ email: "dreyes@mesacopper.com", verified: true }] });
  expect(record).not.toHaveBeenCalled();
  expect(JSON.stringify(search.mock.calls)).not.toMatch(/linkedin\.com/);
});

test.each(["valid", "suppressed", "conflicting", "invalid"])(
  "checks a newly surfaced named work mailbox once and prevents paid follow-up when %s",
  async (scenario) => {
    const { t, run, search, record, verify, save, job } = await fixture();
    await save();
    const email = "dreyes@northpeak.com";
    if (scenario === "suppressed") {
      await t.run(async (ctx) => {
        const organizationId = (await ctx.db.get(job.contactId))!.organizationId;
        await ctx.db.insert("emailOptOuts", { organizationId, email, at: new Date().toISOString(), how: "reply" });
      });
    }
    if (scenario === "invalid") verify.mockResolvedValue({ verdict: "invalid" });
    const second = scenario === "conflicting" ? " or dana.reyes@northpeak.com" : "";
    search.mockImplementation(async (q) =>
      q.includes("leadership team") ? [{ ...page, text: page.text + " Email " + email + second }] : [],
    );
    const result = await run();
    if (scenario === "valid") expect(result.emails).toEqual([{ email, source: "officer-affiliation", verified: true }]);
    else expect(result).toEqual({});
    expect(verify.mock.calls).toEqual(scenario === "invalid" || scenario === "valid" ? [[email]] : []);
    expect(record).not.toHaveBeenCalled();
  },
);
