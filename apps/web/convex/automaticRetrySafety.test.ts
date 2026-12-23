import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { openBudget } from "./outreachCosts";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function fixture(investor = true) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  for (const key of [
    "LEADMAGIC_API_KEY", "HUNTER_API_KEY", "BATCHDATA_API_KEY", "Tracerfy", "TRACERFY_API_KEY",
    "ENFORMION_AP_NAME", "ZEROBOUNCE_API_KEY", "TREG_TOKEN", "TREG_API_KEY", "TREG_TEAM_TOKEN",
    "ANTHROPIC_API_KEY", "TRESTLE_API_KEY", "TWILIO_ACCOUNT_SID",
  ]) vi.stubEnv(key, "");
  vi.stubEnv("OUTREACH_SIMULATE", "off");
  vi.stubEnv("MAILBOX_KEY", btoa("z".repeat(32)));
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "off");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"leadmagic":20000,"leadmagic-mobile":100000,"hunter":20000}');
  const request = vi.fn<typeof fetch>(async url => {
    if (String(url) !== "https://api.leadmagic.io/v1/people/email-finder") throw Error("Unexpected provider");
    return Response.json({ status: "valid", email: "dana@fixture.example" });
  });
  vi.stubGlobal("fetch", request);
  const t = setup();
  const staff = await signUp(t, "staff@test.example", { role: "staff" });
  const owner = await signUp(t, "owner@test.example");
  const other = await signUp(t, "another@test.example");
  const { organizationId, userId } = owner;
  const at = new Date().toISOString();
  const missing = (...sources: string[]) => ({
    status: "none" as const, at, tries: sources.map(source => ({ source, outcome: "skipped" as const, note: "Not connected" })),
  });
  const { listId, target } = await t.run(async ctx => {
    const listId = await ctx.db.insert("outreachLists", {
      organizationId, title: "Fixture", definition: { county: "Midland", who: investor ? "investor" : "commercial" },
      createdAt: at, createdBy: userId, rowCount: 3, done: 0, truncated: false,
    });
    async function insert(key: string, org = organizationId, phone = false) {
      const company = "Fixture " + key + " LLC";
      const contactId = await ctx.db.insert("outreachContacts", {
        organizationId: org, key, name: company, company, mailing: {}, properties: 4, totalValueCents: 0,
        why: "Fixture", kinds: [investor ? "investor" : "commercial"], listIds: org === organizationId ? [listId] : [],
        status: "new", createdAt: at, updatedAt: at, person: { name: "Dana Reyes", source: "roll" },
        enrichment: {
          person: { status: "found", source: "roll" }, email: missing("leadmagic", "hunter"),
          phone: phone ? missing("leadmagic-mobile") : { status: "locked" },
        },
      });
      if (org === organizationId) await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
      return contactId;
    }
    const target = await insert("Target");
    await insert("Other", other.organizationId, true);
    // A stopped pass can have moved the protected contacts out of the current page.
    for (const automatic of [false, true]) {
      const id = await insert(automatic ? "Individual" : "General", organizationId, true);
      await ctx.db.insert("outreachFreePasses", {
        organizationId, requestedBy: userId, title: "Stopped", automatic, state: "stopped",
        ids: [], deferred: automatic ? [id] : [], missing: automatic ? [] : [id],
        generation: 2, total: 1, cursor: 0, blocked: [], updated: Date.now(), round: 1,
        skipped: 0, errors: 0, emails: 0, people: 0, screen: [], missingCompanies: 1,
        noEmail: 1, neither: 1, emailOnly: [], screened: 0, submitted: 0,
      });
    }
    return { listId, target };
  });
  const scope = { organizationId, listId };
  const snapshot = () => t.run(async ctx => ({
    contacts: await ctx.db.query("outreachContacts").collect(),
    passes: await ctx.db.query("outreachFreePasses").collect(),
    queue: await ctx.db.query("outreachQueue").collect(),
    budgets: await ctx.db.query("outreachBudgets").collect(),
    receipts: await ctx.db.query("outreachReceipts").collect(),
    charges: await ctx.db.query("walletTransactions").collect(),
    screens: await ctx.db.query("outreachDncBatches").collect(),
  }));
  const preview = () => staff.as.mutation(api.outreach.retryNewSources, { ...scope, dryRun: true });
  return { t, staff, owner, scope, target, snapshot, preview, request };
}

test("connecting keys never starts the old hourly retry, including stale dispatches and uncapped fields", async () => {
  const { t, owner, scope, snapshot, preview, request } = await fixture();
  const before = await snapshot();
  expect(await preview()).toMatchObject({ asked: 0 });
  vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
  vi.stubEnv("HUNTER_API_KEY", "fixture");
  await expect(owner.as.mutation(api.outreach.retryNewSources, scope)).rejects.toThrow();
  const review = await preview();
  expect(review).toMatchObject({ asked: 1, dryRun: true });
  expect(review.sources.sort()).toEqual(["hunter", "leadmagic"]);
  expect(await snapshot()).toEqual(before);

  for (const args of [{}, { dryRun: false }, { dryRun: true }]) {
    const report = await t.mutation(internal.outreach.tryNewSources, args);
    expect(report).toMatchObject({ asked: args.dryRun ? 2 : 0, dryRun: true });
    expect(await snapshot()).toEqual(before);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(request).not.toHaveBeenCalled();
  }
  expect(await snapshot()).toEqual(before);
});

test.each([
  { capCents: 0, priced: true, expected: 0 },
  { capCents: 2, priced: false, expected: 0 },
  { capCents: 2, priced: true, expected: 1 },
])("a staff retry uses only its approved list and rate ($capCents cents, priced=$priced)", async ({ capCents, priced, expected }) => {
  const { t, staff, scope, target, snapshot, request } = await fixture(false);
  vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
  if (!priced) vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", "{}");
  const before = await snapshot();
  const providerBudget = { capCents, runKey: "staff-approved" };
  expect(await staff.as.mutation(api.outreach.retryNewSources, { ...scope, providerBudget }))
    .toMatchObject({ asked: 1, dryRun: false, sources: ["leadmagic"] });
  const queued = await snapshot();
  expect(queued.queue).toMatchObject([{ ...scope, fields: ["email"], contactId: target,
    budgetId: queued.budgets[0]._id, staffRetryBy: staff.userId }]);
  // Dispatch only work already due. The watchdog is for a later time.
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  const after = await snapshot();
  expect(request).toHaveBeenCalledTimes(expected);
  expect(after.budgets).toMatchObject([{ ...scope, ...providerBudget, usedMicros: expected * 20000, walletCents: 0 }]);
  expect(after.receipts).toHaveLength(expected);
  if (!expected) expect(after.budgets[0].blocked).toBeGreaterThan(0);
  expect(after.contacts.find(c => c._id === target)?.emails?.[0]?.email).toBe(expected ? "dana@fixture.example" : undefined);
  expect(after.contacts.filter(c => c._id !== target)).toEqual(before.contacts.filter(c => c._id !== target));
  expect(after.passes).toEqual(before.passes);
  expect(after.queue).toEqual([]);
  expect(after.charges).toEqual([]);
  expect(after.screens).toEqual([]);
});

test.each([false, true])("a previously scheduled automatic retry restores the old field even with a budget ($0)", async hasBudget => {
  const { t, scope, owner, target, snapshot, request } = await fixture();
  const before = await snapshot();
  const prior = before.contacts.find(c => c._id === target)!.enrichment!;
  await t.run(async ctx => {
    const at = new Date().toISOString();
    const budgetId = hasBudget ? await openBudget(ctx, scope.organizationId, owner.userId, scope.listId,
      { runKey: "old-budget", capCents: 1980 }) : undefined;
    await ctx.db.patch(target, {
      enrichment: { ...prior, email: { status: "running", at, budgetId } },
    });
    await ctx.db.insert("outreachQueue", {
      ...scope, budgetId, contactId: target, fields: ["email"], at,
      state: "queued", notBefore: Date.now(), free: true, retryCells: { email: prior.email },
    });
  });
  vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
  await t.mutation(internal.outreach.pump, {});
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  const after = await snapshot();
  expect(after.contacts.find(c => c._id === target)?.enrichment).toEqual(prior);
  expect(after.budgets.map(b => b.usedMicros)).toEqual(hasBudget ? [0] : []);
  expect(after.passes).toEqual(before.passes);
  expect(after.queue).toEqual([]);
  expect(after.receipts).toEqual([]);
  expect(after.charges).toEqual([]);
  expect(after.screens).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});

test.each(["delay", "later page", "pre-upgrade", "legacy"])(
  "an existing lookup cannot inherit new LeadMagic access (%s)", async mode => {
    const { t, staff, scope, target, snapshot, request } = await fixture();
    vi.stubEnv("HUNTER_API_KEY", "fixture");
    const providerBudget = { runKey: "fixed-approval", capCents: 100 };
    const budgetId = await t.run(ctx => openBudget(ctx, scope.organizationId, staff.userId, scope.listId, providerBudget));
    if (mode === "later page") vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
    await staff.as.mutation(api.outreach.retryNewSources, { ...scope, providerBudget });
    const { queue: [job] } = await snapshot();
    expect(job.budgetId).toBe(budgetId);
    if (mode === "delay") {
      await t.run(ctx => ctx.db.patch(job._id, { state: "active" }));
      const queued = await t.mutation(internal.outreach.tryAgainLater, {
        queueId: job._id, contactId: target, field: "email", attempt: 0,
        source: "hunter", tries: [{ source: "hunter", outcome: "error", note: "HTTP 429" }],
      });
      expect(queued).toEqual(["email"]);
      await t.mutation(internal.outreach.lookupDone, { queueId: job._id });
      const retry = (await snapshot()).queue[0];
      expect(retry).toMatchObject({ budgetId, attempt: 1, staffRetryBy: staff.userId });
      vi.setSystemTime(retry.notBefore + 1);
    } else if (mode === "pre-upgrade" || mode === "legacy") {
      await t.run(async ctx => {
        await ctx.db.patch(budgetId, { lookupSources: undefined });
        if (mode === "legacy") await ctx.db.patch(job._id, {
          budgetId: undefined, retryCells: undefined, staffRetryBy: undefined,
        });
      });
    }
    vi.stubEnv("HUNTER_API_KEY", "");
    vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
    await t.mutation(internal.outreach.pump, {});
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
    const after = await snapshot();
    expect(after.queue).toEqual([]);
    expect(after.budgets).toMatchObject([{ usedMicros: 0, blocked: 0 }]);
    expect(after.charges).toEqual([]);
    expect(after.receipts).toEqual([]);
    expect(after.screens).toEqual([]);
    expect(request).not.toHaveBeenCalled();
    expect(after.contacts.find(c => c._id === target)?.enrichment?.email.tries)
      .toContainEqual({ source: "leadmagic", outcome: "skipped", note: "Not connected" });
  },
);

test("a staff retry with discovery disabled cannot use a bare investor LLC even with credits", async () => {
  const { t, staff, scope, snapshot, request } = await fixture();
  vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
  await staff.as.mutation(api.outreach.retryNewSources, {
    ...scope, providerBudget: { capCents: 20, runKey: "reviewed" },
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  const after = await snapshot();
  expect(request).not.toHaveBeenCalled();
  expect(after.budgets).toMatchObject([{ usedMicros: 0, blocked: 0, walletCents: 0 }]);
  expect(after.queue).toEqual([]);
  expect(after.receipts).toEqual([]);
});
