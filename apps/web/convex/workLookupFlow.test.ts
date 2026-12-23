import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { hunter, leadMagic } from "./lib/skipTrace";
import { workLookup } from "./lib/workLookup";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";

const company = "Mesa Copper LLC";
const domain = "mesacopper.com";
const email = "dreyes@" + domain;
const officer = { name: "Dana Reyes", title: "Manager", source: "tx-comptroller", address: "Midland, TX" };
const team = {
  url: "https://mesacopper.com/team", title: "Mesa Copper | Leadership",
  text: "Dana Reyes, Managing Member of Mesa Copper LLC, Midland, TX.",
};
const profile = {
  url: "https://www.linkedin.com/in/dana-reyes", title: "Dana Reyes - Managing Member at Mesa Copper LLC | LinkedIn",
  text: "Dana Reyes, Managing Member at Mesa Copper LLC, Midland TX.",
};
const exa = "https://mcp.exa.ai/mcp";
const finder = "https://api.leadmagic.io/v1/people/email-finder";
const hit = { email, status: "valid", first_name: "Dana", last_name: "Reyes", company_name: company, domain };
const miss = { email: null, status: "not_found", credits_consumed: 0 };

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// Exercise the public approval, scheduler, worker, reservation, receipt and saved
// cell together. Neither the work domain nor the profile is given to the worker.
async function fixture(person: typeof officer & { via?: string } = officer, owner = company) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  for (const key of [
    "TREG_TOKEN", "TREG_API_KEY", "TREG_TEAM_TOKEN", "TX_COMPTROLLER_API_KEY", "Sosdata", "SOSDATA_API_KEY",
    "OPENSOSDATA_API_KEY", "COBALT_API_KEY", "ANTHROPIC_API_KEY", "BATCHDATA_API_KEY", "Tracerfy", "TRACERFY_API_KEY",
    "ENFORMION_AP_NAME", "HUNTER_API_KEY", "ZEROBOUNCE_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID",
    "LEADOCEAN_FREE_API_KEY", "OUTREACH_LEADOCEAN_LIST_ID",
  ]) vi.stubEnv(key, "");
  vi.stubEnv("OUTREACH_SIMULATE", "off");
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("LEADMAGIC_API_KEY", "fixture-only");
  vi.stubEnv("MAILBOX_KEY", btoa("z".repeat(32)));
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ leadmagic: 20000 }));

  const responses: { pages: typeof team[]; answer: object; status?: number } = { pages: [team], answer: hit };
  const requests: Record<string, string>[] = [];
  const search: string[] = [];
  const network = vi.fn<typeof fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url) === finder) {
      requests.push(body);
      return Response.json(responses.answer, { status: responses.status ?? 200 });
    }
    if (String(url) !== exa) throw Error("Unexpected provider");
    const { id, method, params } = body;
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} } });
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list") return reply({ tools: [{ name: "web_search_exa", inputSchema: { type: "object" } }] });
    if (method === "tools/call" && params.name === "web_search_exa") {
      search.push(params.arguments.query);
      // Move past this search's pacing slot without firing the worker watchdog.
      vi.setSystemTime(Date.now() + 1001);
      return reply({ structuredContent: { results: responses.pages } });
    }
    throw Error("Unexpected search operation");
  });
  vi.stubGlobal("fetch", network);
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "operator@fixture.example");
  const at = new Date().toISOString();
  const insert = (key: string) => t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    const listId = await ctx.db.insert("outreachLists", {
      organizationId, title: "Investors", definition: { county: "Midland", who: "investor", companyOwned: true },
      createdAt: at, createdBy: userId, rowCount: 1, done: 0, truncated: false,
    });
    const contactId = await ctx.db.insert("outreachContacts", {
      organizationId, key, name: owner, company: owner, mailing: { city: "Midland", state: "TX" },
      properties: 5, totalValueCents: 0, why: "Investor", kinds: ["investor"], listIds: [listId],
      status: "new", createdAt: at, person, enrichment: {
        person: { status: "found", source: person.source }, phone: { status: "locked" }, email: { status: "locked" },
      },
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    return { listId, contactId };
  });
  const target = await insert("first");
  const enqueue = async ({ listId, contactId }: typeof target, runKey: string, capCents: number, repeatRecent = false) => {
    expect(await as.mutation(api.outreach.enrich, {
      organizationId, listId, contactIds: [contactId], fields: ["email"], providerBudget: { runKey, capCents },
      // Exercise the manual Try again path, including its duplicate-purchase guard.
      ...(repeatRecent && { sourceRetries: [{ contactId, repeatRecent }] }),
    })).toMatchObject({ queued: 1, costCents: 0 });
  };
  const run = async (runKey = "approved", capCents = 2, repeatRecent = false) => {
    await enqueue(target, runKey, capCents, repeatRecent);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
    expect(network.mock.calls.every(([url]) => [exa, finder].includes(String(url)))).toBe(true);
    return await t.run(async ctx => {
      const c = await ctx.db.get(target.contactId);
      expect(c?.person).toEqual(person);
      expect(c?.company).toBe(owner);
      expect(c?.phones).toBeUndefined();
      expect(c?.enrichment?.phone.status).toBe("locked");
      expect(c?.enrichment?.email.status).not.toBe("running");
      for (const table of ["walletTransactions", "outreachDncBatches", "outreachFreePasses", "outreachQueue"] as const)
        expect(await ctx.db.query(table).first()).toBeNull();
      return {
        contact: c,
        budgets: await ctx.db.query("outreachBudgets").collect(),
        receipts: await ctx.db.query("outreachReceipts").collect(),
      };
    });
  };
  const replay = (id: Id<"outreachReceipts">) => as.action(api.outreachReceipts.reprocess, { organizationId, listId: target.listId, id });
  return { run, requests, responses, search, replay, t, target, insert, enqueue };
}

test.each([
  ["an unresolved company", officer, []],
  ["a registered agent", { ...officer, title: "Registered agent" }, [team]],
  ["a first initial", { ...officer, name: "D Reyes" }, [team]],
] as const)("the email queue spends nothing for %s", async (_, person, pages) => {
  const { run, requests, responses } = await fixture(person);
  responses.pages = [...pages];
  const { budgets, receipts, contact } = await run();
  expect(requests).toEqual([]);
  expect(budgets).toMatchObject([{ usedMicros: 0, walletCents: 0 }]);
  expect(receipts).toEqual([]);
  expect(contact?.emails).toBeUndefined();
});

test("a funded email approval uses the confirmed domain after a zero cap refused the original request", async () => {
  const { run, requests, search } = await fixture();
  const denied = await run("no-funds", 0);
  expect(search.length).toBeGreaterThan(0);
  expect(requests).toEqual([]);
  expect(denied.budgets).toMatchObject([{ usedMicros: 0, blocked: 1 }]);
  const { budgets, receipts, contact } = await run();
  expect(requests).toMatchObject([{ first_name: "Dana", last_name: "Reyes", domain }]);
  expect(budgets).toMatchObject([{ usedMicros: 0 }, { usedMicros: 20000, walletCents: 0 }]);
  expect(receipts).toMatchObject([{ source: "leadmagic", saved: true, candidateEmails: 1 }]);
  expect(contact?.emails).toMatchObject([{ email, source: "leadmagic", verified: true }]);
});

test("a fresh approval cannot buy an identical miss again, but confirmed profile evidence improves the request", async () => {
  const { run, requests, responses } = await fixture();
  responses.answer = miss;
  const first = await run("first");
  expect(first.contact?.emails).toBeUndefined();
  expect(requests).toMatchObject([{ domain }]);
  const second = await run("second", 2, true);
  expect(requests).toHaveLength(1);
  expect(second.receipts).toHaveLength(1);
  expect(second.budgets).toMatchObject([{ usedMicros: 20000 }, { usedMicros: 0, blocked: 0 }]);
  responses.pages.push(profile);
  responses.answer = hit;
  const third = await run("improved", 2, true);
  expect(requests).toEqual([{ domain, first_name: "Dana", last_name: "Reyes" }, { domain, profile_url: profile.url }]);
  expect(third.contact?.emails).toMatchObject([{ email, source: "leadmagic", verified: true }]);
});

test.each([false, true])("a different business must be independently linked to the property owner (filing=%s)", async linked => {
  const { run, requests } = await fixture(linked ? { ...officer, via: company } : officer, "Harbor Hill Investments LLC");
  const { contact, budgets } = await run();
  expect(requests).toHaveLength(linked ? 1 : 0);
  expect(requests[0]?.domain).toBe(linked ? domain : undefined);
  expect(contact?.emails?.[0]?.email).toBe(linked ? email : undefined);
  expect(budgets[0].usedMicros).toBe(linked ? 20000 : 0);
});

test("a deliverable mailbox at a different company remains excluded on receipt review", async () => {
  const { run, requests, responses, replay } = await fixture();
  responses.answer = { ...hit, domain: "otherfirm.com", email: "dreyes@otherfirm.com" };
  const { contact, receipts } = await run();
  expect(contact?.emails).toBeUndefined();
  expect(receipts).toMatchObject([{ source: "leadmagic", review: true, candidateEmails: 0, saved: false }]);
  expect(await replay(receipts[0]._id)).toMatchObject({ candidateEmails: 0, candidatePhones: 0 });
  expect(requests).toHaveLength(1);
});

test("a missed profile lookup prevents another charge when a later search drops the profile", async () => {
  const { run, requests, responses } = await fixture();
  responses.pages.push(profile);
  responses.answer = miss;
  await run("profile");
  responses.pages = [team];
  const later = await run("name", 2, true);
  expect(requests).toEqual([{ domain, profile_url: profile.url }]);
  expect(later.receipts).toHaveLength(1);
  expect(later.budgets).toMatchObject([{ usedMicros: 20000 }, { usedMicros: 0 }]);
});

test("a rate limited finder request makes no immediate or scheduled repeat", async () => {
  const { run, requests, responses } = await fixture();
  responses.answer = { message: "Too many requests" };
  responses.status = 429;
  const { receipts, budgets, contact } = await run();
  expect(contact?.emails).toBeUndefined();
  expect(requests).toHaveLength(1);
  expect(receipts).toMatchObject([{ status: 429, saved: false }]);
  expect(budgets).toMatchObject([{ usedMicros: 20000 }]);
});

test("concurrent workers on different lists reserve the same person and business only once", async () => {
  const { t, target, insert, enqueue } = await fixture();
  const second = await insert("second");
  await Promise.all([enqueue(target, "first", 2), enqueue(second, "second", 2)]);
  // Race the final reservation directly, so pacing of unrelated public search
  // requests cannot serialize the two workers before the critical section.
  const jobs = await t.run(async ctx => {
    const rows = await ctx.db.query("outreachQueue").collect();
    for (const row of rows) await ctx.db.patch(row._id, { state: "active" });
    return rows;
  });
  expect(new Set(jobs.map(job => job.listId)).size).toBe(2);
  const claims = await Promise.all(jobs.map(async ({ _id: queueId, contactId, listId, budgetId }) => {
    const row = await t.query(internal.waterfallDiscovery.context, {
      job: { queueId, contactId, listId }, person: officer, fields: ["email"], resolveWork: true,
    });
    if (!row || typeof row !== "object" || !("identity" in row) || typeof row.identity !== "string")
      throw Error("Missing active lookup identity");
    const lookup = workLookup(async () => false);
    lookup.record({ company, person: officer.name, domain }, row.identity);
    const work = await lookup.attempt("leadmagic", {
      name: company, company, mailing: {}, person: officer, workEmail: { first: "Dana", last: "Reyes", company, domain },
    });
    return { queueId, budgetId: budgetId!, source: "leadmagic", work: work! };
  }));
  const answers = await Promise.all(claims.map(args => t.mutation(internal.waterfallDiscovery.reserveWork, args)));
  expect(answers.filter(r => r.ok)).toHaveLength(1);
  const budgets = await t.run(ctx => ctx.db.query("outreachBudgets").collect());
  expect(budgets.map(b => b.usedMicros).sort()).toEqual([0, 20000]);
  expect(fetch).not.toHaveBeenCalled();
});

test("Hunter needs the same evidence and uses the confirmed domain without a company fallback", async () => {
  const input = { name: company, company, person: officer, mailing: {} };
  const check = vi.fn(async () => false);
  const lookup = workLookup(check);
  const ask = vi.fn(async (url: RequestInfo | URL) => {
    expect(new URL(String(url)).hostname).toBe("api.hunter.io");
    return Response.json({ data: { ...hit, verification: { status: "valid" } } });
  });
  const finder = lookup.protect(hunter("fixture", ask));
  expect(await finder.trace(input)).toEqual({});
  expect(ask).not.toHaveBeenCalled();
  lookup.record({ domain, person: officer.name, company, profileUrl: profile.url }, "stamp");
  expect(await finder.trace(input)).toEqual({});
  expect(check).toHaveBeenCalledWith("stamp", email);
  const query = new URL(String(ask.mock.calls[0][0])).searchParams;
  expect(query.get("domain")).toBe(domain);
  expect(query.get("first_name")).toBe("Dana");
  expect(query.get("last_name")).toBe("Reyes");
  expect(query.has("company")).toBe(false);
  expect(query.has("profile_url")).toBe(false);
});

test.each([
  { profile_url: "https://www.linkedin.com/in/dana-reyes-unrelated" },
  { first_name: undefined, last_name: undefined },
  { first_name: "Devin" },
  { last_name: "Rivera" },
  { company_name: "Different Company LLC" },
  { email: "office@" + domain },
  { has_mx: false },
  { employment_verified: false },
])("a valid result cannot override conflicting profile or mailbox evidence %j", async overrides => {
  const lookup = workLookup(async () => true);
  lookup.record({ company, domain, profileUrl: profile.url, person: officer.name }, "stamp");
  const finder = lookup.protect(leadMagic("fixture", async () => Response.json({ ...hit, ...overrides })));
  expect(await finder.trace({ name: company, company, person: officer, mailing: {} })).toEqual({});
});

test("an oversized Midland investor approval is refused without creating a job or spending", async () => {
  const { t, target, enqueue } = await fixture();
  await expect(enqueue(target, "too-much", 1981)).rejects.toThrow(/19\.80/);
  await t.run(async ctx => {
    expect(await ctx.db.query("outreachBudgets").first()).toBeNull();
    expect(await ctx.db.query("outreachQueue").first()).toBeNull();
  });
  expect(fetch).not.toHaveBeenCalled();
});

const usaJobs = "https://usaskips.com/api/public/v1/jobs";
function enableSearch(rate = 20_000) {
  vi.stubEnv("LEADMAGIC_API_KEY", "");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: rate }));
  vi.stubEnv("USASKIPS_API_KEY", "usk_synthetic");
  vi.stubEnv("OUTREACH_USASKIPS_ENABLED", "true");
}

test.each(["approved", "no budget", "underpriced", "key added later", "free limit"])(
  "an email-only personal lookup follows the original queue and approval, %s", async scenario => {
    const person = { ...officer, name: "Reyes, Dana", address: "10 Test Street, Midland, TX 79701" };
    const { t, target, enqueue, responses } = await fixture(person);
    responses.pages = [];
    if (scenario !== "key added later") enableSearch(scenario === "underpriced" ? 19_999 : 20_000);
    const original = fetch;
    const operations: string[] = [];
    let ref: string | undefined;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === exa) {
        if (scenario === "free limit") return new Response("limited", { status: 429 });
        return original(url, init);
      }
      operations.push(String(url));
      if (url === usaJobs && init?.method === "POST") {
        const submitted = JSON.parse(String(init.body));
        ref = submitted.rows[0].id;
        expect(submitted.rows).toMatchObject([{ first_name: "Dana", last_name: "Reyes", zip: "79701" }]);
        return Response.json({ job_id: "fixture", credits_held: 1 });
      }
      if (url === usaJobs + "/fixture") return Response.json({ status: "completed" });
      if (url === usaJobs + "/fixture/results?page=1&size=500") return Response.json({
        results: [{ input: { id: ref }, result: { name: "Dana Reyes", current_address: person.address,
          phones: ["4325550100"], emails: ["dana@fixture.example"] } }],
      });
      throw Error("Unexpected provider");
    }));
    await enqueue(target, "one-approval", scenario === "no budget" ? 0 : 2);
    if (scenario === "key added later") enableSearch();
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
    const expected = scenario === "approved";
    expect(operations).toEqual(expected ? [usaJobs, usaJobs + "/fixture", usaJobs + "/fixture/results?page=1&size=500"] : []);
    await t.run(async ctx => {
      const contact = await ctx.db.get(target.contactId);
      expect(contact?.phones).toBeUndefined();
      expect(contact?.person).toEqual(person);
      expect(contact?.emails).toBeUndefined(); // no verifier, so it must stay private
      expect(contact?.enrichment?.phone.status).toBe("locked");
      const budget = await ctx.db.query("outreachBudgets").unique();
      expect(budget).toMatchObject({ usedMicros: expected ? 20_000 : 0, walletCents: 0 });
      const attempts = await ctx.db.query("outreachWorkAttempts").collect();
      expect(attempts).toHaveLength(expected ? 1 : 0);
      if (expected) expect((await ctx.db.query("outreachReceipts").collect()).filter(r => r.review)).toHaveLength(1);
      for (const table of ["walletTransactions", "outreachDncBatches", "outreachFreePasses", "outreachQueue"] as const)
        expect(await ctx.db.query(table).first()).toBeNull();
    });
  },
);

test("personal request deduplication is atomic across lists and requires a current email-only approval", async () => {
  const { t, target, insert, enqueue } = await fixture();
  enableSearch();
  const second = await insert("independent-list");
  await Promise.all([enqueue(target, "first", 2), enqueue(second, "second", 2)]);
  const jobs = await t.run(async ctx => {
    const rows = await ctx.db.query("outreachQueue").collect();
    for (const row of rows) await ctx.db.patch(row._id, { state: "active" });
    return rows;
  });
  const requests = await Promise.all(jobs.map(async ({ _id: queueId, contactId, listId, budgetId }) => {
    const row = await t.query(internal.waterfallDiscovery.context, {
      job: { queueId, contactId, listId }, person: officer, fields: ["email"],
    });
    if (!row?.identity) throw Error("Missing active lookup identity");
    return { queueId, budgetId: budgetId!, source: "usaskips", units: 1, phone: false,
      person: { identity: row.identity, fingerprint: "d".repeat(43) } };
  }));
  const reserve = internal.waterfallDiscovery.reservePerson;
  expect(await t.mutation(reserve, { ...requests[0], phone: true })).toMatchObject({ ok: false });
  expect(await t.mutation(reserve, { ...requests[0], source: "skipreach" })).toMatchObject({ ok: false });
  const results = await Promise.all(requests.map(args => t.mutation(reserve, args)));
  expect(results.filter(r => r.ok)).toHaveLength(1);
  expect((await t.run(ctx => ctx.db.query("outreachBudgets").collect())).map(b => b.usedMicros).sort()).toEqual([0, 20_000]);
  expect(fetch).not.toHaveBeenCalled();
});
