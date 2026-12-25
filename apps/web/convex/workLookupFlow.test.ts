import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { openBudget } from "./outreachCosts";
import { seal } from "./lib/secretBox";
import { addressFor } from "./lib/emailOutreach";
import { hunter, leadMagic } from "./lib/skipTrace";
import { workLookup } from "./lib/workLookup";
import { FREE_LIMIT, FREE_LIMIT_ERROR } from "./lib/sourceRetries";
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
  return { run, requests, responses, search, replay, t, target, insert, enqueue, as, organizationId, userId };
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

const usaTrace = "https://usaskips.com/api/public/v1/trace";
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
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === exa) {
        if (scenario === "free limit") return new Response("limited", { status: 429 });
        return original(url, init);
      }
      operations.push(String(url));
      if (url === usaTrace && init?.method === "POST") {
        const submitted = JSON.parse(String(init.body));
        expect(submitted).toMatchObject({ first_name: "Dana", last_name: "Reyes", zip: "79701" });
        expect(new Headers(init.headers).has("Idempotency-Key")).toBe(true);
        return Response.json({
          found: true, credits_charged: 1, name: "Dana Reyes", current_address: person.address,
          phones: [{ number: "4325550100", line_type: "Mobile" }], emails: ["dana@fixture.example"],
        });
      }
      throw Error("Unexpected provider");
    }));
    await enqueue(target, "one-approval", scenario === "no budget" ? 0 : 2);
    if (scenario === "key added later") enableSearch();
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
    // A free search at its limit must not strand the approved paid source.
    const expected = scenario === "approved" || scenario === "free limit";
    expect(operations).toEqual(expected ? [usaTrace] : []);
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
      if (expected) expect(await ctx.db.query("outreachReceipts").unique()).toMatchObject({
        review: true, billed: "hit", credits: 1, candidatePhones: 1, candidateEmails: 1,
      });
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

test.each(["both", "email only", "phone only", "miss"] as const)(
  "Find with a legacy phone miss and a newer email snapshot, %s", async mode => {
    const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
    const { t, target, responses, as, organizationId, userId } = await fixture(person);
    responses.pages = [];
    const { listId, contactId } = target;
    vi.stubEnv("TRACERFY_API_KEY", "mock-key");
    vi.stubEnv("TRACERFY_DNC_API_BASE", "https://mock.tracerfy.com/v2/api");
    vi.stubEnv("OUTREACH_FREE_EMAIL_ACCOUNTS", "reoon");
    vi.stubEnv("REOON_FREE_API_KEY", "fixture");
    const at = new Date(Date.now() - 86_400_000).toISOString();
    await t.run(async ctx => {
      await ctx.db.patch(organizationId, { walletBalanceCents: 1000, outreachFreeUsed: 5 });
      const old = await openBudget(ctx, organizationId, userId, listId, { runKey: "legacy", capCents: 1980 });
      await ctx.db.patch(old, { lookupSources: undefined });
      const newer = await openBudget(ctx, organizationId, userId, listId, { runKey: "email", capCents: 1980 });
      await ctx.db.patch(contactId, { enrichment: {
        person: { status: "found", source: person.source },
        phone: { status: "none", at, budgetId: old, tries: [{ source: "tracerfy", outcome: "miss" }] },
        email: { status: "none", at, budgetId: newer, tries: [{ source: "leadmagic", outcome: "miss" }] },
      } });
    });
    const read = async () => (await as.query(api.outreach.contactsPage, { organizationId })).rows.find(r => r.id === contactId)!;
    expect((await read()).enrichment.phone.retrySources).toBeUndefined();
    enableSearch();
    const preview = (await read()).enrichment;
    expect(preview.phone.retrySources).toEqual(["usaskips"]);
    expect(preview.email.retrySources).toEqual(["usaskips"]);
    expect(await t.run(ctx => ctx.db.query("outreachQueue").collect())).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    const original = fetch;
    const operations: string[] = [];
    const number = "4325550100";
    const mailbox = "dana@fixture.example";
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
      if (url === exa) return original(url, init);
      const path = new URL(String(url)).pathname;
      operations.push(path);
      if (url === usaTrace) return Response.json(mode === "miss" ? { found: false, credits_charged: 0 } : {
        found: true, credits_charged: 1, name: person.name, current_address: person.address,
        phones: [{ number, line_type: "Mobile" }], emails: [mailbox],
      });
      if (path === "/api/v1/check-account-balance/") return Response.json({
        status: "success", api_status: "active", remaining_daily_credits: 5, remaining_instant_credits: 0,
      });
      if (path === "/api/v1/verify") return Response.json({
        email: mailbox, verification_mode: "power", status: "safe", is_safe_to_send: true, is_deliverable: true,
        is_catch_all: false, is_spamtrap: false, is_disposable: false,
      });
      if (path === "/v2/api/dnc/scrub/") return Response.json({ dnc_queue_id: 1 });
      throw Error("Unexpected provider");
    }));
    const phone = mode !== "email only", email = mode !== "phone only";
    const result = await as.mutation(api.outreach.enrich, {
      organizationId, contactIds: [contactId], listId, bulk: true,
      fields: phone && email ? ["phone", "email"] : [phone ? "phone" : "email"],
      sourceRetries: [{ contactId, ...(email && { email: preview.email.retrySources }), ...(phone && { phone: preview.phone.retrySources }) }],
      providerBudget: { runKey: "new-search", capCents: 4 },
    });
    expect(result).toMatchObject({ queued: 1, costCents: phone ? 200 : 0 });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
    const saved = () => t.run(ctx => ctx.db.get(contactId));
    expect((await saved())?.phones).toBeUndefined();
    const foundEmail = email && mode !== "miss";
    if (foundEmail) expect((await saved())?.emails).toMatchObject([{ email: mailbox, verified: true, source: "usaskips" }]);
    else expect((await saved())?.emails).toBeUndefined();
    const receipt = await t.run(ctx => ctx.db.query("outreachReceipts").unique());
    expect(receipt).toMatchObject(mode === "miss"
      ? { review: false, billed: "miss", credits: 0, candidatePhones: 0, candidateEmails: 0 }
      : { billed: "hit", credits: 1, candidatePhones: 1, candidateEmails: 1 });
    const batch = await t.run(ctx => ctx.db.query("outreachDncBatches").unique());
    const screening = phone && mode !== "miss";
    if (screening) {
      const batchId = batch!._id;
      await t.action(internal.outreachDnc.submit, { batchId });
      await t.mutation(internal.outreachDnc.complete, { batchId, results: [{ number, dnc: false, litigator: false }] });
      await t.mutation(internal.outreachDnc.settle, { batchId });
      expect((await saved())?.phones).toMatchObject([{ number, source: "usaskips", type: "mobile" }]);
    } else expect(batch).toBeNull();
    expect(operations).toEqual(["/api/public/v1/trace",
      ...(foundEmail ? ["/api/v1/check-account-balance/", "/api/v1/verify"] : []),
      ...(screening ? ["/v2/api/dnc/scrub/"] : []),
    ]);
    expect(await t.run(ctx => ctx.db.get(receipt!.budgetId))).toMatchObject({
      usedMicros: screening ? 40_000 : 20_000, walletCents: screening ? 200 : 0,
      receipts: { responses: 1, saved: mode === "miss" ? 0 : 1, review: 0 },
    });
    expect(await t.run(ctx => ctx.db.query("outreachQueue").collect())).toEqual([]);
    expect(await t.run(ctx => ctx.db.query("outreachFreePasses").collect())).toEqual([]);
  },
);

test.each(["wrong person", "do not pursue"])("a doubtful saved reply is not bought again and does not block the other sources, %s", async mode => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, target, enqueue, responses, organizationId, userId } = await fixture(person);
  const { listId, contactId } = target;
  responses.pages = [];
  enableSearch();
  vi.stubEnv("TRACERFY_API_KEY", "mock-key");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, tracerfy: 100_000 }));
  await t.run(async ctx => {
    const at = new Date(Date.now() - 10_000).toISOString();
    const budgetId = await openBudget(ctx, organizationId, userId, listId);
    const note = "Check the saved reply before buying another lookup.";
    const c = (await ctx.db.get(contactId))!;
    await ctx.db.patch(contactId, { enrichment: { ...c.enrichment!, email: { status: "failed", at, requestedBy: userId, budgetId, error: note,
      tries: [{ source: "lookup", outcome: "skipped", note }] } } });
    const queueId = await ctx.db.insert("outreachQueue", { organizationId, listId, contactId, at, budgetId, notBefore: 0, state: "active", fields: ["email"] });
    await ctx.db.delete(queueId);
    const file = await ctx.storage.store(new Blob([await seal(JSON.stringify({
      queueId, contactId, source: "tracerfy", status: 200, input: { name: company, company, mailing: {}, person },
      body: JSON.stringify({ hit: true, credits_deducted: 5, persons: [{ first_name: "Pat", last_name: "Stone", opted_out: true }, ...(mode === "do not pursue" ? [{ first_name: "Dana", last_name: "Reyes", opted_out: true }] : [])] }),
    }))]));
    await ctx.db.insert("outreachReceipts", { organizationId, listId, contactId, budgetId, source: "tracerfy", queueId, file, status: 200,
      saved: false, billed: "hit", credits: 5, review: true, candidatePhones: 0, candidateEmails: 0 });
  });
  const original = fetch;
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === exa) return original(url, init);
    asked.push(String(url));
    if (url !== usaTrace) throw Error("Bought twice");
    return Response.json({ found: false, credits_charged: 0 });
  }));
  vi.setSystemTime(Date.now() + 5000);
  await enqueue(target, "next", 24);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(asked).toEqual(mode === "wrong person" ? [usaTrace] : []);
  const cell = await t.run(async ctx => (await ctx.db.get(contactId))!.enrichment!.email);
  expect(cell.status).toBe(mode === "wrong person" ? "none" : "failed");
  if (mode === "wrong person") expect(cell.tries).toContainEqual({ source: "tracerfy", outcome: "skipped", note: "Earlier reply needs identity review" });
});

test.each([false, true])("a new reply about someone else is withheld and the next company is asked in the same lookup (do not pursue: %s)", async closed => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, target, enqueue, responses } = await fixture(person);
  responses.pages = [];
  enableSearch();
  vi.stubEnv("TRACERFY_API_KEY", "mock-key");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, tracerfy: 100_000 }));
  const original = fetch;
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === exa) return original(url, init);
    const usa = url === usaTrace;
    asked.push(usa ? "usaskips" : "tracerfy");
    return Response.json(usa
      ? { found: true, credits_charged: 1, name: closed ? "Dana Reyes" : "Pat Stone", current_address: "99 Other Road, Odessa, TX 79761", emails: ["pat@fixture.example"], opted_out: true }
      : { hit: false, credits_deducted: 0, persons: [] });
  }));
  await enqueue(target, "one-approval", 24);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(asked).toEqual(closed ? ["usaskips"] : ["usaskips", "tracerfy"]);
  const c = await t.run(ctx => ctx.db.get(target.contactId));
  expect(c?.emails).toBeUndefined();
  expect(JSON.stringify(c)).not.toContain("pat@");
  // Another tap buys neither of them again.
  await enqueue(target, "second-approval", 24);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(asked).toHaveLength(closed ? 1 : 2);
});

test("owners resume after USASkips is topped up, without buying anyone twice", async () => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, target, as, organizationId, userId } = await fixture(person);
  const { listId, contactId: first } = target;
  enableSearch();
  const other = { ...person, name: "Pat Stone", address: "20 Test Street, Midland, TX 79701" };
  const second = await t.run(async ctx => {
    const c = (await ctx.db.get(first))!;
    const name = "Juniper Slate LLC";
    const id = await ctx.db.insert("outreachContacts", {
      organizationId, key: "second", name, company: name, person: other, mailing: c.mailing, properties: c.properties,
      totalValueCents: 0, why: c.why, kinds: c.kinds, listIds: c.listIds, status: c.status, createdAt: c.createdAt, enrichment: c.enrichment,
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId: id });
    return id;
  });
  // An ordinary owner in the same request, with no street USASkips could search.
  const ordinary = await t.run(async ctx => {
    const c = (await ctx.db.get(first))!;
    const name = "Birch Harbor LLC";
    const id = await ctx.db.insert("outreachContacts", {
      organizationId, key: "ordinary", name, company: name, person: { ...officer, name: "Lee Marsh" }, mailing: c.mailing, properties: c.properties,
      totalValueCents: 0, why: c.why, kinds: c.kinds, listIds: c.listIds, status: c.status, createdAt: c.createdAt, enrichment: c.enrichment,
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId: id });
    return id;
  });
  const at = new Date(Date.now() - 10_000).toISOString();
  const reason = "Check the saved reply before buying another lookup.";
  const receipts = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { walletBalanceCents: 1000 });
    const budgetId = await openBudget(ctx, organizationId, userId, listId, { runKey: "earlier", capCents: 24 });
    const cell = { status: "failed" as const, at, requestedBy: userId, budgetId, error: reason,
      tries: [{ source: "lookup", outcome: "skipped" as const, note: reason }] };
    const ids = [];
    for (const contactId of [first, second]) {
      const c = (await ctx.db.get(contactId))!;
      await ctx.db.patch(contactId, { enrichment: { ...c.enrichment!, phone: cell, email: cell } });
      const queueId = await ctx.db.insert("outreachQueue", { organizationId, listId, contactId, at, budgetId, notBefore: 0, state: "active", fields: ["phone", "email"] });
      await ctx.db.delete(queueId);
      const file = await ctx.storage.store(new Blob([await seal(JSON.stringify({
        queueId, contactId, source: "enformion", status: 200, input: { name: c.name, company: c.company, mailing: {}, person: c.person },
        body: JSON.stringify({ isError: false, person: { firstName: "Other", lastName: "Example" } }),
      }))]));
      ids.push(await ctx.db.insert("outreachReceipts", {
        organizationId, listId, contactId, budgetId, source: "enformion", queueId, file, status: 200, saved: false,
        billed: "unknown", review: true, candidatePhones: 0, candidateEmails: 0,
      }));
    }
    return ids;
  });
  vi.setSystemTime(Date.now() + 5000);
  for (const id of receipts) await as.action(api.outreachReceipts.reprocess, { organizationId, listId, id });
  let credit = false, timeout = false;
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) !== usaTrace) throw Error("Unapproved provider");
    asked.push(String(init?.body).includes("Dana") ? "first" : "second");
    if (timeout) return new Response("", { status: 504 });
    return credit ? Response.json({ found: false, credits_charged: 0 }) : Response.json({ error: "Insufficient credits" }, { status: 402 });
  }));
  const holds = () => t.run(ctx => ctx.db.query("sourceCredit").collect());
  const find = async (runKey: string, ids: Id<"outreachContacts">[]) => {
    const { queued } = await as.mutation(api.outreach.enrich, {
      organizationId, listId, contactIds: ids, bulk: true, fields: ["phone", "email"], providerBudget: { runKey, capCents: 24 },
    });
    // Let the shared USASkips slot and its two-second gap pass while a worker waits.
    const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
    return queued;
  };
  // Out of credit: refused, and nobody asks again straight away.
  await find("no-credit", [first]);
  expect(asked).toEqual(["first"]);
  expect((await holds()).map(h => h.source)).toEqual(["usaskips"]);
  await find("too-soon", [first]);
  expect(asked).toHaveLength(1);
  // After the cooldown one owner checks the account.
  vi.setSystemTime(Date.now() + 11 * 60_000);
  // An owner who never reaches USASkips leaves the check for one who does.
  credit = true;
  expect(await find("topped-up", [ordinary, first])).toBe(2);
  expect(asked).toEqual(["first", "first"]);
  expect(await holds()).toEqual([]);
  // A timeout may have been billed, so it is never sent a second time.
  timeout = true;
  expect(await find("rest", [second])).toBe(1);
  expect(asked).toHaveLength(3);
  vi.setSystemTime(Date.now() + 11 * 60_000);
  await find("again", [first, second]);
  expect(asked).toHaveLength(3);
  expect(await t.run(ctx => ctx.db.query("walletTransactions").collect())).toEqual([]);
});

test.each(["reached", "never reached"])("an owner USASkips cannot get to goes back in line under the same approval, %s", async mode => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, target, enqueue, responses } = await fixture(person);
  responses.pages = [];
  enableSearch();
  const original = fetch;
  let asked = 0;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === exa) return original(url, init);
    if (url !== usaTrace) throw Error("Unexpected provider");
    asked++;
    return Response.json({ found: false, credits_charged: 0 });
  }));
  vi.stubEnv("OUTREACH_USASKIPS_LISTS", "off");
  // Other owners hold the one shared USASkips slot past this worker's time.
  await t.run(ctx => ctx.db.insert("sourcePace", { source: "usaskips-trace", nextAt: Date.now() + (mode === "reached" ? 9 : 600) * 60_000 }));
  await enqueue(target, "one-approval", 2);
  const pulse = setInterval(() => vi.advanceTimersByTime(5_000), 1);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0), 5_000).finally(() => clearInterval(pulse));
  expect(asked).toBe(mode === "reached" ? 1 : 0);
  await t.run(async ctx => {
    const cell = (await ctx.db.get(target.contactId))!.enrichment!.email;
    expect(cell.status).toBe(mode === "reached" ? "none" : "failed");
    expect(await ctx.db.query("outreachBudgets").collect()).toMatchObject([{ usedMicros: mode === "reached" ? 20_000 : 0, walletCents: 0 }]);
    expect(await ctx.db.query("outreachWorkAttempts").collect()).toHaveLength(mode === "reached" ? 1 : 0);
    expect(await ctx.db.query("outreachQueue").first()).toBeNull();
  });
}, 20_000);

const usaJobs = "https://usaskips.com/api/public/v1/jobs";
test.each(["read", "late", "unreadable", "refused", "no credit", "dropped"])("people who need USASkips together go in as one list, %s", async mode => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, target, enqueue, responses } = await fixture(person);
  responses.pages = [];
  enableSearch();
  const original = fetch;
  const keys: string[] = [];
  let singles = 0;
  let sent: { id: string }[] = [];
  let ready = Infinity;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === exa) return original(url, init);
    const found = { found: false };
    if (url === usaTrace) { singles++; return Response.json({ ...found, credits_charged: 0 }); }
    if (url === usaJobs) {
      const body = JSON.parse(String(init!.body));
      expect(body.rows).toMatchObject([{ first_name: "Dana", last_name: "Reyes", zip: "79701" }]);
      keys.push(new Headers(init!.headers).get("Idempotency-Key")!);
      if (mode === "refused") return new Response("no", { status: 422 });
      if (mode === "no credit") return new Response("no", { status: 402 });
      if (mode === "dropped" && keys.length === 1) throw Error("connection lost");
      sent = body.rows;
      ready = Date.now() + (mode === "late" ? 14 : 1) * 60_000;
      return Response.json({ job_id: "one-list", status: "pending", credits_held: 1 });
    }
    if (url === usaJobs + "/one-list") return Response.json({ status: Date.now() < ready ? "processing" : "completed" });
    if (String(url).startsWith(usaJobs + "/one-list/results")) return Response.json({
      results: mode === "unreadable" ? [{ something: "else" }] : [{ id: sent[0].id, ...found }] });
    throw Error("Unexpected provider " + url);
  }));
  // Someone else is on the single line, so this owner joins a list.
  await t.run(ctx => ctx.db.insert("sourcePace", { source: "usaskips-trace", nextAt: Date.now() + 60_000 }));
  await enqueue(target, "one-approval", 2);
  const pulse = setInterval(() => vi.advanceTimersByTime(1_000), 1);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0), 5_000).finally(() => clearInterval(pulse));
  // One purchase, however long it took and whatever was retried.
  expect(keys).toHaveLength(mode === "dropped" ? 2 : 1);
  expect(new Set(keys).size).toBe(1);
  expect(singles).toBe(mode === "refused" ? 1 : 0);
  await t.run(async ctx => {
    expect(await ctx.db.query("outreachBudgets").collect()).toMatchObject([{ usedMicros: 20_000, walletCents: 0 }]);
    expect(await ctx.db.query("outreachWorkAttempts").collect()).toHaveLength(1);
    const receipts = await ctx.db.query("outreachReceipts").collect();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject(mode === "unreadable" ? { status: 200, review: true } :
      mode === "no credit" ? { status: 402 } : { status: 200, billed: "miss", review: false });
    expect((await ctx.db.get(target.contactId))!.enrichment!.email.status).toBe(mode === "unreadable" || mode === "no credit" ? "failed" : "none");
    for (const table of ["usaskipsRows", "usaskipsLists", "outreachQueue"] as const) expect(await ctx.db.query(table).collect()).toEqual([]);
    const lists = await ctx.db.query("sourcePace").withIndex("by_source", q => q.eq("source", "usaskips-list")).unique();
    expect(lists?.reason).toBe(mode === "unreadable" || mode === "refused" ? "off" : undefined);
  });
}, 30_000);

test.each(["no key", "account", "key refused", "client", "older key only"])("a free search at its limit never holds an owner up, %s", async mode => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, target, enqueue, responses, requests, userId } = await fixture(person);
  responses.answer = hit;
  enableSearch();
  vi.stubEnv("LEADMAGIC_API_KEY", "fixture-only");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, leadmagic: 20_000 }));
  const olderOnly = mode === "older key only";
  if (mode !== "no key") {
    vi.stubEnv("OUTREACH_EXA_STARTER_ONLY", "true");
    vi.stubEnv("OUTREACH_EXA_STARTER_KEY", "older-key");
    if (!olderOnly) vi.stubEnv("OUTREACH_EXA_KEY", "owner-key");
  }
  if (mode !== "client" && !olderOnly) await t.run(ctx => ctx.db.patch(userId, { role: "super_admin" }));
  // Counting the older key's 100 searches, only one more falls inside the month's credit.
  const month = new Date().toISOString().slice(0, 7);
  await t.run(async ctx => {
    await ctx.db.insert("outreachLiteUsage", { month, reserved: 100 });
    await ctx.db.insert("outreachLiteUsage", { month: "owner-" + month, reserved: 9_706_000 });
  });
  const original = fetch;
  let asked = 0, account = 0;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === exa) return new Response("limited", { status: 429 });
    if (String(url) === "https://api.exa.ai/search") {
      account++;
      expect(new Headers(init?.headers).get("x-api-key")).toBe(olderOnly ? "older-key" : "owner-key");
      if (mode === "key refused") return new Response("", { status: 401 });
      return Response.json({ results: responses.pages.map(p => ({ ...p, highlights: [p.text] })), costDollars: { total: 0.004 } });
    }
    if (String(url) === finder) return original(url, init);
    if (url !== usaTrace) throw Error("Unexpected provider");
    asked++;
    return Response.json({ found: false, credits_charged: 0 });
  }));
  await enqueue(target, "one-approval", 50);
  const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
  const cell = await t.run(async ctx => (await ctx.db.get(target.contactId))!.enrichment!.email);
  const [budget] = await t.run(ctx => ctx.db.query("outreachBudgets").collect());
  const exaCost = budget.providers.find(p => p.source === "exa-account");
  // With the website found, the email comes before USASkips has to be paid.
  expect(asked).toBe(mode === "account" || olderOnly ? 0 : 1);
  if (mode === "account" || olderOnly) {
    // The company website the account found is what lets LeadMagic be asked.
    expect(requests).toHaveLength(1);
    expect(cell).toMatchObject({ status: "found", source: "leadmagic" });
    expect(account).toBeGreaterThan(1);
    if (olderOnly) expect(exaCost).toBeUndefined();
    else expect(exaCost).toMatchObject({ units: account, usedMicros: account * 4_000, freeMicros: 4_000 });
  } else {
    expect(account).toBe(mode === "key refused" ? 1 : 0);
    expect(exaCost).toBeUndefined();
    expect(cell).toMatchObject({ status: "failed", error: FREE_LIMIT_ERROR });
    // Another tap finishes only what was left.
    vi.setSystemTime(Date.now() + 40_000);
    await enqueue(target, "second-approval", 5);
    expect(await t.run(ctx => ctx.db.query("outreachQueue").collect())).toMatchObject([{ asked: ["usaskips"] }]);
  }
  expect(await t.run(ctx => ctx.db.query("walletTransactions").collect())).toEqual([]);
});

test("another try reads the owner's paid Exa answers instead of buying them again, for 30 days", async () => {
  const { t, target, enqueue, responses, userId } = await fixture();
  responses.pages = [];
  vi.stubEnv("LEADMAGIC_API_KEY", "");
  vi.stubEnv("OUTREACH_EXA_KEY", "owner-key");
  await t.run(ctx => ctx.db.patch(userId, { role: "super_admin" }));
  let bought = 0;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async url => {
    if (String(url) === exa) return new Response("limited", { status: 429 });
    if (String(url) !== "https://api.exa.ai/search") throw Error("Unexpected provider");
    bought++;
    return Response.json({ results: [], costDollars: { total: 0.004 } });
  }));
  const go = async (key: string) => {
    const before = bought;
    // As another free search's limit leaves it: open to another try.
    await t.run(async ctx => {
      const c = (await ctx.db.get(target.contactId))!;
      await ctx.db.patch(c._id, { enrichment: { ...c.enrichment!, email: { status: "failed", error: FREE_LIMIT_ERROR, tries: [
        { source: "exa", outcome: "miss" }, { source: "treg", outcome: "skipped", note: FREE_LIMIT }] } } });
    });
    await enqueue(target, key, 5);
    const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
    return bought - before;
  };
  const first = await go("first-try");
  expect(first).toBeGreaterThan(0);
  expect(await go("second-try")).toBe(0);
  const budgets = await t.run(ctx => ctx.db.query("outreachBudgets").collect());
  expect(budgets.map(b => b.usedMicros)).toEqual([first * 4_000, 0]);
  vi.setSystemTime(Date.now() + 31 * 86_400_000);
  expect(await go("next-month")).toBe(first);
  expect(await t.run(ctx => ctx.db.query("outreachExaPages").collect())).toHaveLength(first);
}, 30_000);

test("an owner still waiting for a free search from before finishes at the next turn of the queue", async () => {
  const { t, target, enqueue } = await fixture();
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => new Response("limited", { status: 429 })));
  await enqueue(target, "waiting", 0);
  await t.run(async ctx => {
    const job = (await ctx.db.query("outreachQueue").first())!;
    await ctx.db.patch(job._id, { state: "queued", startedAt: undefined, freeWaits: 3, notBefore: Date.now() + 50 * 60_000 });
  });
  const from = Date.now();
  await t.mutation(internal.outreach.pump, {});
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(Date.now() - from).toBeLessThan(60_000);
  expect(await t.run(ctx => ctx.db.query("outreachQueue").first())).toBeNull();
  expect(await t.run(async ctx => (await ctx.db.get(target.contactId))!.enrichment!.email.status)).toBe("failed");
});

test("an owner already marked as a miss while the free searches were limited opens again at once", async () => {
  const { t, target, enqueue } = await fixture();
  await t.run(async ctx => {
    const c = (await ctx.db.get(target.contactId))!;
    await ctx.db.patch(c._id, { enrichment: { ...c.enrichment!, email: { status: "none", at: new Date().toISOString(), tries: [
      { source: "exa", outcome: "skipped", note: FREE_LIMIT }, { source: "usaskips", outcome: "miss", note: "No match" },
    ] } } });
  });
  await enqueue(target, "finish", 2);
  expect(await t.run(ctx => ctx.db.query("outreachQueue").collect())).toMatchObject([{ fields: ["email"], asked: ["usaskips"] }]);
});

test.each([false, true])("the platform owner sees a labeled Do Not Call number after the other sources had their turn, whatever the replies say about them (opted out: %s)", async optedOut => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, target, as, responses, organizationId, userId } = await fixture(person);
  const { listId, contactId } = target;
  responses.pages = [];
  enableSearch();
  vi.stubEnv("TRACERFY_API_KEY", "mock-key");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, tracerfy: 100_000, "tracerfy-dnc": 20_000 }));
  await t.run(ctx => ctx.db.patch(userId, { role: "super_admin" }));
  const original = fetch;
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === exa) return original(url, init);
    asked.push(url === usaTrace ? "usaskips" : String(url).includes("dnc") ? "check" : "tracerfy");
    return Response.json(url === usaTrace
      ? { found: true, credits_charged: 1, name: person.name, current_address: person.address, phones: [{ number: "4325550123", line_type: "Mobile", dnc: true }] }
      : optedOut ? { hit: true, credits_deducted: 5, persons: [{ first_name: "Dana", last_name: "Reyes", opted_out: true }] }
      : { hit: false, credits_deducted: 0, persons: [] });
  }));
  await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [contactId], fields: ["phone"], providerBudget: { runKey: "flagged" } });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  const batch = await t.run(ctx => ctx.db.query("outreachDncBatches").unique());
  await t.action(internal.outreachDnc.submit, { batchId: batch!._id });
  await t.mutation(internal.outreachDnc.settle, { batchId: batch!._id });
  // Already known to be on the list, so nothing is paid to check it.
  expect(asked).toEqual(["usaskips", "tracerfy"]);
  const c = (await t.run(ctx => ctx.db.get(contactId)))!;
  expect(c.enrichment!.phone.status).toBe("found");
  expect(c.phones).toMatchObject([{ number: "4325550123", dnc: true, source: "usaskips" }]);
  expect(c.phones![0].marked).toBeUndefined();
});

test.each(["live", "saved"])("the platform owner gets a person marked opted out, labeled and never emailed on its own, %s reply", async mode => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, target, as, responses, organizationId, userId } = await fixture(person);
  const { listId, contactId } = target;
  responses.pages = [];
  enableSearch();
  vi.stubEnv("TRACERFY_API_KEY", "mock-key");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, tracerfy: 100_000, "tracerfy-dnc": 20_000 }));
  const original = fetch;
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === exa) return original(url, init);
    asked.push(url === usaTrace ? "usaskips" : "tracerfy");
    return Response.json(url === usaTrace
      ? { found: true, credits_charged: 1, name: person.name, current_address: person.address, opted_out: true,
          phones: [{ number: "4325550123", line_type: "Mobile", dnc: true }], emails: ["dana@fixture.example"] }
      : { hit: false, credits_deducted: 0, persons: [] });
  }));
  const find = async (runKey: string) => {
    await as.mutation(api.outreach.enrich, { organizationId, listId, contactIds: [contactId], fields: ["phone", "email"], providerBudget: { runKey } });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  };
  if (mode === "saved") {
    // Another account still leaves this person alone. The owner then reads the same paid reply.
    await find("before");
    expect(asked).toEqual(["usaskips"]);
    expect((await t.run(ctx => ctx.db.get(contactId)))!.emails).toBeUndefined();
    vi.setSystemTime(Date.now() + 40_000);
  }
  await t.run(ctx => ctx.db.patch(userId, { role: "super_admin" }));
  await find("owner");
  expect(asked).toEqual(["usaskips", "tracerfy"]);
  const batch = await t.run(ctx => ctx.db.query("outreachDncBatches").unique());
  await t.action(internal.outreachDnc.submit, { batchId: batch!._id });
  await t.mutation(internal.outreachDnc.settle, { batchId: batch!._id });
  const c = (await t.run(ctx => ctx.db.get(contactId)))!;
  expect(c.phones).toMatchObject([{ number: "4325550123", dnc: true, marked: "opted out" }]);
  expect(c.emails).toMatchObject([{ email: "dana@fixture.example", marked: "opted out" }]);
  expect(addressFor(c.emails, c.person?.name)).toBeUndefined();
});

test.each(["owner", "client"])("a lookup never asks Claude who runs a company, %s", async who => {
  const { t, as, organizationId, target, responses, userId } = await fixture();
  responses.pages = [];
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-only");
  vi.stubEnv("LEADMAGIC_API_KEY", "");
  if (who === "owner") await t.run(ctx => ctx.db.patch(userId, { role: "super_admin" }));
  vi.stubEnv("TX_COMPTROLLER_API_KEY", "fixture-only");
  const at = new Date().toISOString();
  // As the rejected key left it: the next Find settles it instead of offering Try again for good.
  const failed = { status: "failed" as const, at, error: "claude: invalid x-api-key", tries: [{ source: "claude", outcome: "error" as const, note: "invalid x-api-key" }] };
  await t.run(ctx => ctx.db.patch(target.contactId, { person: undefined, enrichment: { person: failed, phone: { status: "locked" }, email: { status: "locked" } } }));
  const original = fetch;
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    asked.push(String(url));
    return /comptroller|data\.texas\.gov/.test(String(url)) ? Response.json({ data: [] }) : original(url, init);
  }));
  await as.mutation(api.outreach.enrich, { organizationId, listId: target.listId, contactIds: [target.contactId], fields: ["person", "email"], providerBudget: { runKey: "find", capCents: 5 } });
  const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
  expect(asked.filter(u => u.includes("anthropic"))).toEqual([]);
  const { person } = (await as.query(api.outreach.contacts, { organizationId })).rows[0].enrichment;
  expect(person.status).toBe("none");
  expect(person.tries?.some(x => x.source === "claude")).toBe(false);
  expect(person).not.toHaveProperty("retrySources");
});

const maybe = "may be someone else";
test.each([
  ["address", { found: true, credits_charged: 1, name: "Dana Reyes", current_address: "99 Other Ave, Austin, TX 78701" }, "address doesn't match, " + maybe],
  ["name", { found: true, credits_charged: 1, name: "Pat Stone", current_address: "10 Test Street, Midland, TX 79701" }, "listed under another name, " + maybe],
  ["client", { found: true, credits_charged: 1, name: "Pat Stone", current_address: "10 Test Street, Midland, TX 79701" }, undefined],
  ["saved", { found: true, credits_charged: 1, name: "Pat Stone", current_address: "10 Test Street, Midland, TX 79701" }, "listed under another name, " + maybe],
] as const)("a paid reply that doesn't clearly match is shown with its label, never bought twice, %s", async (mode, reply, label) => {
  const person = { ...officer, address: "10 Test Street, Midland, TX 79701" };
  const { t, as, organizationId, target, responses, userId } = await fixture(person);
  responses.pages = [];
  enableSearch();
  const role = () => t.run(ctx => ctx.db.patch(userId, { role: "super_admin" }));
  if (mode === "address" || mode === "name") await role();
  const original = fetch;
  let bought = 0;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (url !== usaTrace) return original(url, init);
    bought++;
    return Response.json({ ...reply, phones: [], emails: ["found@fixture.example"] });
  }));
  const find = async (runKey: string) => {
    await as.mutation(api.outreach.enrich, { organizationId, listId: target.listId, contactIds: [target.contactId], bulk: true, fields: ["email"], providerBudget: { runKey, capCents: 24 } });
    const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
    return (await t.run(ctx => ctx.db.get(target.contactId)))!;
  };
  let c = await find("first");
  if (mode === "saved") {
    // Set aside before this change, then found again on the next Find.
    expect(c.emails).toBeUndefined();
    await role();
    vi.setSystemTime(Date.now() + 5_000);
    c = await find("second");
  }
  expect(bought).toBe(1);
  if (!label) return void expect(c.emails).toBeUndefined();
  expect(c.enrichment?.email.status).toBe("found");
  expect(c.emails).toMatchObject([{ email: "found@fixture.example", source: "usaskips", marked: label }]);
  expect(addressFor(c.emails)).toBeUndefined();
});

test.each(["enformion", "tracerfy", "better"])("a reply about another name shows from any source, now or from an earlier Find, unless a better one arrives, %s", async mode => {
  const { t, as, organizationId, target, responses, userId } = await fixture({ ...officer, address: "10 Test Street, Midland, TX 79701" });
  responses.pages = [];
  enableSearch();
  if (mode !== "better") vi.stubEnv("USASKIPS_API_KEY", "");
  else vi.stubEnv("ZEROBOUNCE_API_KEY", "mock-key");
  if (mode === "enformion") { vi.stubEnv("ENFORMION_AP_NAME", "mock-name"); vi.stubEnv("ENFORMION_AP_PASSWORD", "mock-key"); }
  else vi.stubEnv("TRACERFY_API_KEY", "mock-key");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, tracerfy: 100_000, enformion: 250_000, zerobounce: 10_000 }));
  const role = (role: "super_admin" | "user") => t.run(ctx => ctx.db.patch(userId, { role }));
  const original = fetch;
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === exa) return original(url, init);
    if (String(url).includes("zerobounce")) return Response.json({ status: "valid" });
    asked.push(String(url));
    if (url === usaTrace) return Response.json({ found: true, credits_charged: 1, name: "Pat Stone", current_address: "10 Test Street, Midland, TX 79701", phones: [], emails: ["other@fixture.example"] });
    if (mode === "enformion") return Response.json({ isError: false, person: { name: { firstName: "Pat", lastName: "Stone" }, phones: [], emails: [{ email: "other@fixture.example" }] } });
    const right = mode === "better";
    return Response.json({ hit: true, credits_deducted: 5, persons: [{ first_name: right ? "Dana" : "Pat", last_name: right ? "Reyes" : "Stone", phones: [], emails: [right ? "right@fixture.example" : "other@fixture.example"] }] });
  }));
  const find = async (runKey: string) => {
    await as.mutation(api.outreach.enrich, { organizationId, listId: target.listId, contactIds: [target.contactId], bulk: true, fields: ["email"], providerBudget: { runKey, capCents: 60 } });
    const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
    return (await t.run(ctx => ctx.db.get(target.contactId)))!;
  };
  if (mode === "better") {
    await role("super_admin");
    const c = await find("first");
    expect(c.emails?.map(e => [e.email, e.marked])).toEqual([["right@fixture.example", undefined]]);
    return;
  }
  // A client's lookup holds it back; the platform's owner finds the saved reply without another purchase.
  expect((await find("first")).emails).toBeUndefined();
  expect(asked).toHaveLength(1);
  await role("super_admin");
  vi.setSystemTime(Date.now() + 5_000);
  const c = await find("second");
  expect(asked).toHaveLength(1);
  expect(c.emails).toMatchObject([{ email: "other@fixture.example", source: mode, marked: "listed under another name, " + maybe }]);
  // Sending the owner to Leads leaves the doubtful email out.
  await as.mutation(api.outreach.sendToLeads, { organizationId, contactId: target.contactId });
  const leads = await t.run(ctx => ctx.db.query("leads").collect());
  expect(leads).toHaveLength(1);
  expect(JSON.stringify(leads)).not.toContain("other@");
});

const street79 = { address: "10 Test Street", city: "Midland", state: "TX", zip: "79701" };
test.each(["trust", "estate", "nobody", "client estate"])("a trust or estate is searched as the person it names, %s", async mode => {
  const { t, as, organizationId, target, responses, userId } = await fixture();
  responses.pages = [];
  enableSearch();
  vi.stubEnv("ZEROBOUNCE_API_KEY", "mock-key");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, zerobounce: 10_000 }));
  const name = mode === "trust" ? "Dana C Reyes Living Trust" : mode.endsWith("estate") ? "Reyes Dana Estate" : "Reyes Family Trust";
  await t.run(async ctx => {
    if (mode !== "client estate") await ctx.db.patch(userId, { role: "super_admin" });
    await ctx.db.patch(target.contactId, { name, company: undefined, person: undefined, mailing: street79, enrichment: { person: { status: "locked" }, phone: { status: "locked" }, email: { status: "locked" } } });
  });
  const original = fetch;
  const asked: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).includes("zerobounce")) return Response.json({ status: "valid" });
    if (url !== usaTrace) return original(url, init);
    asked.push(JSON.parse(String(init?.body)));
    return Response.json({ found: true, credits_charged: 1, name: "Dana Reyes", current_address: "10 Test Street, Midland, TX 79701", phones: [], emails: ["dana@fixture.example"] });
  }));
  await as.mutation(api.outreach.enrich, { organizationId, listId: target.listId, contactIds: [target.contactId], bulk: true, fields: ["email"], providerBudget: { runKey: "find", capCents: 24 } });
  const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
  const c = (await t.run(ctx => ctx.db.get(target.contactId)))!;
  expect(c.name).toBe(name);
  if (mode === "nobody" || mode === "client estate") {
    expect(asked).toEqual([]);
    expect(c.enrichment?.email).toMatchObject({ status: "none" });
    expect(c.enrichment?.email.error).toBeUndefined();
    return;
  }
  expect(asked).toHaveLength(1);
  expect(JSON.stringify(asked[0])).toMatch(/"Dana".*"Reyes"/i);
  expect(c.emails).toMatchObject([{ email: "dana@fixture.example" }]);
  expect(c.emails![0].marked).toBe(mode === "estate" ? "from an estate, may have died" : undefined);
  expect(!!addressFor(c.emails)).toBe(mode === "trust");
});

test.each(["valid", "invalid", "client"])("an email nobody could check is shown, never emailed, and checked by the next Find without buying it again, %s", async mode => {
  const { t, as, organizationId, target, responses, userId } = await fixture({ ...officer, address: "10 Test Street, Midland, TX 79701" });
  responses.pages = [];
  enableSearch();
  if (mode !== "client") await t.run(ctx => ctx.db.patch(userId, { role: "super_admin" }));
  const original = fetch;
  let bought = 0;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).includes("zerobounce")) return Response.json({ status: mode });
    if (url !== usaTrace) return original(url, init);
    bought++;
    return Response.json({ found: true, credits_charged: 1, name: "Dana Reyes", current_address: "10 Test Street, Midland, TX 79701", phones: [], emails: ["dana@fixture.example"] });
  }));
  const find = async (runKey: string) => {
    const { queued } = await as.mutation(api.outreach.enrich, { organizationId, listId: target.listId, contactIds: [target.contactId], bulk: true, fields: ["email"], providerBudget: { runKey, capCents: 24 } });
    expect(queued).toBe(1);
    const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0)).finally(() => clearInterval(pulse));
    return (await t.run(ctx => ctx.db.get(target.contactId)))!;
  };
  let c = await find("first");
  if (mode === "client") return void expect(c.emails).toBeUndefined();
  const shown = { email: "dana@fixture.example", source: "usaskips", marked: "not verified yet" };
  expect(c.emails).toMatchObject([shown]);
  expect(c.enrichment?.email).toMatchObject({ status: "found", unchecked: true });
  expect(addressFor(c.emails, c.person?.name)).toBeUndefined();
  // Still no check to be had: it stays on the page.
  vi.setSystemTime(Date.now() + 5_000);
  c = await find("second");
  expect(c.emails).toMatchObject([shown]);
  vi.stubEnv("ZEROBOUNCE_API_KEY", "mock-key");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", JSON.stringify({ usaskips: 20_000, zerobounce: 10_000 }));
  vi.setSystemTime(Date.now() + 5_000);
  c = await find("third");
  expect(bought).toBe(1);
  if (mode === "invalid") {
    expect(c.emails ?? []).toEqual([]);
    expect(c.enrichment?.email.status).toBe("none");
    return;
  }
  expect(c.emails).toMatchObject([{ email: "dana@fixture.example", verified: true }]);
  expect(c.emails![0].marked).toBeUndefined();
  expect(c.enrichment?.email.unchecked).toBeUndefined();
  expect(addressFor(c.emails, c.person?.name)).toBe("dana@fixture.example");
});
