import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { contactWaterfall, mailboxChecks } from "./lib/contactWaterfall";
import type { Check } from "./lib/freeEmail";
import type { Email } from "./lib/skipTrace";
import { freeIdentity } from "./outreach";
import { setup, signUp } from "./test.setup";
import { discoverContacts } from "./waterfallDiscovery";
import { waterfallOcean } from "./waterfallOcean";

const company = "Mesa Ridge Land LLC";
const person = { name: "Dana Reyes", source: "tx-comptroller" };
const mailing = { city: "Midland", state: "TX" };
const input = { company, name: company, person, mailing };
const both = { phone: true, email: true };
const phone = "4325550183",
  email = "dana.reyes@mesaridgeland.com";
const profile = {
  meta: { source_ids: { person_id: "12000000000000000001" } },
  profile_data: {
    profile_full_name: person.name,
    profile_address: { city: "Midland", state: "TX", country_code: "US" },
  },
  contact_data: {
    contact_current_experiences: [{ company_name: company, job_title: "Owner" }],
    has_email: true,
    has_phone: true,
  },
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture(options: { fresh?: boolean; weak?: boolean; paid?: boolean } = {}) {
  vi.useFakeTimers({ now: Date.parse("2026-11-05T15:00:00Z"), toFake: ["Date"] });
  const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    vi.setSystemTime(Date.now() + 500);
    switch (String(url)) {
      case "https://api.leadocean.io/v1/account":
        return Response.json({
          data: {
            account: { plan: options.paid ? "Pro" : "Free", suspended: false },
            records: { ceiling: 1000, used: 0, remaining: 1000, whenOver: "refused" },
            key: { scopes: ["search", "enrich"] },
          },
        });
      case "https://api.leadocean.io/v1/people/search":
        return JSON.parse(String(init?.body)).count
          ? Response.json({ data: [], meta: { countOnly: true, total: 1 } })
          : Response.json({ data: [options.weak ? { ...profile, contact_data: {} } : profile], meta: { total: 1 } });
      case "https://api.leadocean.io/v1/people/enrich":
        return Response.json({
          data: {
            ...profile,
            contact_data: {
              ...profile.contact_data,
              contact_phones: [
                { type: "mobile", phone },
                { type: "mobile", phone: "+1" + phone },
              ],
              contact_emails: [
                { type: "work", email },
                { type: "work", email: email.toUpperCase() },
              ],
            },
          },
        });
      default:
        throw new Error("Unexpected provider");
    }
  });
  vi.stubGlobal("fetch", request);
  vi.stubEnv("MAILBOX_KEY", btoa("t".repeat(32)));
  vi.stubEnv("LEADOCEAN_FREE_API_KEY", "test-key");
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  for (const key of ["TREG_TOKEN", "TREG_TEAM_TOKEN", "TREG_API_KEY"]) vi.stubEnv(key, "");
  const t = setup();
  const { organizationId, userId } = await signUp(t, "admin@test.example");
  const at = new Date().toISOString();
  const { listId, contactId, queueId } = await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    const listId = await ctx.db.insert("outreachLists", {
      organizationId,
      title: "Investors",
      definition: { county: "Midland", who: "investor", companyOwned: true, minParcels: 5 },
      rowCount: 1,
      done: 0,
      truncated: false,
      createdBy: userId,
      createdAt: at,
    });
    const running = { status: "running" as const, at, requestedBy: userId };
    const contactId = await ctx.db.insert("outreachContacts", {
      organizationId,
      key: "investor",
      company,
      name: company,
      mailing,
      properties: 5,
      totalValueCents: 0,
      why: "Investor",
      listIds: [listId],
      kinds: ["investor"],
      status: "new",
      createdAt: at,
      person: options.fresh ? undefined : person,
      enrichment: { phone: running, email: running, person: options.fresh ? running : { status: "found" } },
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    const queueId = await ctx.db.insert("outreachQueue", {
      organizationId,
      contactId,
      listId,
      fields: options.fresh ? ["person", "email", "phone"] : ["phone", "email"],
      state: "active",
      at,
      notBefore: Date.now(),
      discovery: true,
      unified: true,
    });
    return { listId, contactId, queueId };
  });
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", listId);
  const action = { runQuery: t.query.bind(t), runMutation: t.mutation.bind(t) } as unknown as ActionCtx;
  const job = { contactId, listId, queueId };
  return {
    t,
    job,
    organizationId,
    userId,
    at,
    request,
    action,
    run: (needs = both) => waterfallOcean(action, job, input, needs),
    usage: () => t.run((ctx) => ctx.db.query("outreachOceanUsage").unique()),
  };
}

const held = { email: "old@mesaridgeland.com", source: "exa" };
const privatePhone = { number: "4325550199", type: "mobile" as const, source: "private" };
async function pendingFixture(pending: Email = held, withPhone = true) {
  const f = await fixture();
  const { t, organizationId, job, action } = f;
  const id = await t.run(async (ctx) =>
    ctx.db.insert("outreachFreeCandidates", {
      contactId: job.contactId,
      organizationId,
      identity: freeIdentity((await ctx.db.get(job.contactId))!),
      pending,
      phone: withPhone ? privatePhone : undefined,
    }),
  );
  const read = () => t.run((ctx) => ctx.db.get(id));
  const verify = vi.fn<(_: string) => Promise<Check>>(async (address) => ({
    verdict: address === email ? "valid" : "invalid",
  }));
  const search = vi.fn(async () => []);
  const linked = () =>
    discoverContacts(action, job, input, { person: false, phone: false, email: true }, search, verify);
  const paid = vi.fn(async () => ({}));
  const regular = vi.fn(async () => "invalid" as const);
  const lookup = () => {
    const current = async () => true;
    const verifier = { name: "regular", connected: true, verify: regular };
    const checks = mailboxChecks(verify, verifier, current);
    return contactWaterfall(
      {
        input,
        current,
        fields: ["email"],
        vendors: [{ name: "paid", fields: ["email"], connected: true, trace: paid }],
        bulkDnc: false,
        freeCheck: verify,
        verifier,
        linked: (who, needs) => discoverContacts(action, job, who, needs, search, checks.verify),
        ocean: (who, needs) => waterfallOcean(action, job, who, needs),
      },
      checks,
    );
  };
  return { ...f, id, read, verify, linked, search, paid, regular, lookup };
}

test.each(["invalid", "unsure", "pause"] as const)(
  "pending email verdict %s allows a distinct free LeadOcean result before paid providers",
  async (verdict) => {
    const { lookup, verify, read, paid, regular, usage } = await pendingFixture();
    verify.mockResolvedValueOnce({ verdict });
    expect(await lookup()).toMatchObject([
      { field: "email", source: "leadocean", found: { emails: [{ email, verified: true }] } },
    ]);
    expect(verify.mock.calls).toEqual([[held.email], [email]]);
    expect(paid).not.toHaveBeenCalled();
    expect(regular).not.toHaveBeenCalled();
    expect(await usage()).toMatchObject({ reserved: 2 });
    const row = await read();
    expect(row?.phone).toEqual(privatePhone);
    expect(row?.pending).toEqual(verdict === "invalid" ? undefined : held);
  },
);

test("a successfully checked hold needs no additional email search or paid check", async () => {
  const { lookup, verify, read, request, search, paid, regular, usage } = await pendingFixture();
  verify.mockResolvedValueOnce({ verdict: "valid" });
  expect(await lookup()).toMatchObject([
    { field: "email", source: "linked", found: { emails: [{ email: held.email, verified: true }] } },
  ]);
  expect(verify).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
  expect(paid).not.toHaveBeenCalled();
  expect(regular).not.toHaveBeenCalled();
  expect(await usage()).toBeNull();
  expect(await read()).toMatchObject({ pending: held, phone: privatePhone });
});

test("an invalid hold with no phone expires, and opted-out replacements stay private", async () => {
  const { t, organizationId, at, read, linked, run, verify } = await pendingFixture(held, false);
  await t.run((ctx) => ctx.db.insert("emailOptOuts", { organizationId, email, at, how: "reply" }));
  expect(await linked()).toEqual({});
  expect(verify).toHaveBeenCalledWith(held.email);
  expect(await read()).toBeNull();
  expect(await run({ email: true, phone: false })).toEqual({ phones: [], emails: [] });
});

test("an old rejected address needs no second verification and cannot suppress a replacement", async () => {
  const { lookup, read, verify, paid, regular } = await pendingFixture({ ...held, verified: false });
  expect(await lookup()).toMatchObject([{ source: "leadocean", found: { emails: [{ email, verified: true }] } }]);
  expect(verify.mock.calls).toEqual([[email]]);
  expect((await read())?.pending).toBeUndefined();
  expect(paid).not.toHaveBeenCalled();
  expect(regular).not.toHaveBeenCalled();
});

test("a matching LeadOcean address cannot bypass an unresolved private hold", async () => {
  const pending = { ...held, email: email.toUpperCase() };
  const { run, linked, verify, read } = await pendingFixture(pending);
  verify.mockResolvedValueOnce({ verdict: "unsure" });
  expect(await linked()).toEqual({});
  expect(await run({ email: true, phone: false })).toEqual({ phones: [], emails: [] });
  expect(verify.mock.calls).toEqual([[email]]);
  expect(await read()).toMatchObject({ pending, phone: privatePhone });
});

test("a changed hold or canceled request survives a late rejection of an older address", async () => {
  const { t, id, job, linked, read, verify } = await pendingFixture();
  const replacement = { ...held, email: "new@mesaridgeland.com" };
  verify.mockImplementationOnce(async () => {
    await t.run((ctx) => ctx.db.patch(id, { pending: replacement }));
    return { verdict: "invalid" };
  });
  await linked();
  expect(await read()).toMatchObject({ pending: replacement, phone: privatePhone });
  verify.mockImplementationOnce(async () => {
    await t.run((ctx) => ctx.db.delete(job.queueId));
    return { verdict: "invalid" };
  });
  await linked();
  expect(verify.mock.calls).toEqual([[held.email], [replacement.email]]);
  expect(await read()).toMatchObject({ pending: replacement, phone: privatePhone });
});

test("a single claim covers both fields, deduplicates candidates and leaves verification and screening to the caller", async () => {
  const { run, t, request, usage, job } = await fixture();
  expect(await run()).toEqual({
    phones: [{ number: phone, source: "LeadOcean", type: "mobile" }],
    emails: [{ email, source: "LeadOcean" }],
  });
  expect(await run()).toEqual({});
  expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    "/v1/account",
    "/v1/people/search",
    "/v1/account",
    "/v1/people/search",
    "/v1/account",
    "/v1/people/enrich",
  ]);
  expect(await usage()).toMatchObject({ reserved: 2 });
  await t.run(async (ctx) => {
    const c = await ctx.db.get(job.contactId);
    expect(c?.phones).toBeUndefined();
    expect(c?.emails).toBeUndefined();
    expect(await ctx.db.query("walletTransactions").collect()).toHaveLength(0);
    expect(await ctx.db.query("outreachDncBatches").collect()).toHaveLength(0);
  });
});

test("a newly found officer can fill the one field still open", async () => {
  const { run, request } = await fixture({ fresh: true });
  const fields = { phone: false, email: true, person: false };
  expect(await run(fields)).toEqual({ phones: [], emails: [{ email, source: "LeadOcean" }] });
  expect(request).toHaveBeenCalledTimes(6);
});

test("suppressed phones stay out even after a confirmed identity", async () => {
  const { run, t, at } = await fixture();
  await t.run((ctx) => ctx.db.insert("doNotCall", { phone, addedAt: at, list: "asked" }));
  expect(await run()).toEqual({ phones: [], emails: [{ email, source: "LeadOcean" }] });
});

test("an absent list member or a revoked administrator cannot use credits", async () => {
  const { run, t, request, organizationId, job } = await fixture();
  await t.run(async (ctx) => {
    const row = await ctx.db.query("outreachMembers").unique();
    await ctx.db.delete(row!._id);
  });
  expect(await run()).toEqual({});
  await t.run(async (ctx) => {
    await ctx.db.insert("outreachMembers", { organizationId, listId: job.listId, contactId: job.contactId });
    const admin = await ctx.db.query("memberships").unique();
    await ctx.db.delete(admin!._id);
  });
  expect(await run()).toEqual({});
  expect(request).not.toHaveBeenCalled();
});

test("opt-outs and existing free candidates do not reach the caller", async () => {
  const { run, t, at, organizationId, job } = await fixture();
  await t.run(async (ctx) => {
    const c = (await ctx.db.get(job.contactId))!;
    await ctx.db.insert("outreachFreeCandidates", {
      organizationId,
      contactId: job.contactId,
      identity: freeIdentity(c),
      phone: { number: "4325550199", type: "mobile", source: "private" },
    });
    await ctx.db.insert("emailOptOuts", { organizationId, email, at, how: "reply" });
  });
  expect(await run()).toEqual({ phones: [], emails: [] });
});

test("a withdrawn or mis-scoped job cannot send the officer to any provider", async () => {
  const { run, t, job, request } = await fixture();
  expect(await run({ phone: false, email: false })).toEqual({});
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", "different-list");
  expect(await run()).toEqual({});
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", job.listId);
  await t.run((ctx) => ctx.db.patch(job.queueId, { discovery: undefined }));
  expect(await run()).toEqual({});
  await t.run((ctx) => ctx.db.patch(job.queueId, { discovery: true, attempt: 1 }));
  expect(await run()).toEqual({});
  await t.run((ctx) => ctx.db.patch(job.queueId, { attempt: undefined, at: "stale" }));
  expect(await run()).toEqual({});
  expect(request).not.toHaveBeenCalled();
});

test("rejects a paid account before sending any identity", async () => {
  const { run, request, usage } = await fixture({ paid: true });
  expect((await run()).note).toMatch(/Free account/);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1]?.body).toBeUndefined();
  expect(await usage()).toBeNull();
});

test("a probable match stays private and a later lookup reuses it without a second request", async () => {
  const { run, t, job, request, usage } = await fixture({ weak: true });
  expect((await run()).note).toMatch(/possible matches/);
  const saved = await t.run((ctx) => ctx.db.query("outreachOceanEvidence").unique());
  expect(saved?.box).toMatch(/^v1\./);
  expect(saved?.box).not.toContain(person.name);
  await t.run((ctx) => ctx.db.patch(job.queueId, { oceanClaimed: undefined }));
  request.mockClear();
  expect((await run()).note).toMatch(/saved evidence/);
  expect(request).not.toHaveBeenCalled();
  expect(await usage()).toMatchObject({ reserved: 1 });
});

test("a changed filing blocks the next request before the officer name leaves the action", async () => {
  const { run, t, job, request } = await fixture();
  const respond = request.getMockImplementation()!;
  request.mockImplementationOnce(async (url, init) => {
    await t.run((ctx) => ctx.db.patch(job.contactId, { person: { ...person, name: "A different officer" } }));
    return respond(url, init);
  });
  expect((await run()).note).toMatch(/changed/);
  expect(request).toHaveBeenCalledTimes(1);
});

test("historical and active workers draw down the same ceiling atomically", async () => {
  const { run, t, job, organizationId, userId, request, usage } = await fixture();
  const passId = await t.run((ctx) =>
    ctx.db.insert("outreachFreePasses", {
      organizationId,
      requestedBy: userId,
      title: "Existing investor pass",
      companyListId: job.listId,
      ids: [],
      total: 1,
      cursor: 0,
      deferred: [],
      blocked: [],
      generation: 0,
      updated: Date.now(),
      round: 0,
      state: "done",
      skipped: 0,
      errors: 0,
      emails: 0,
      people: 0,
      screen: [],
      missing: [],
      missingCompanies: 0,
      noEmail: 0,
      neither: 0,
      emailOnly: [],
      screened: 0,
      submitted: 0,
      stats: { oceanReserved: 999 },
    }),
  );
  expect((await run()).note).toMatch(/limit/);
  expect(request.mock.calls.some(([url]) => String(url).includes("enrich"))).toBe(false);
  expect(await usage()).toMatchObject({ reserved: 1000 });
  expect((await t.run((ctx) => ctx.db.get(passId)))?.stats).toEqual({ oceanReserved: 999 });
  const original = await t.run(async (ctx) => {
    const c = (await ctx.db.get(job.contactId))!;
    return JSON.stringify([freeIdentity(c), c.person, "Midland", c.kinds]);
  });
  expect(await t.mutation(internal.waterfallOcean.reserve, { ...job, needs: both, original, records: 1 })).toBe(false);
});
