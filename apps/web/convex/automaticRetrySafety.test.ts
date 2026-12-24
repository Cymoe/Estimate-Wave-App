import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { openBudget } from "./outreachCosts";
import { SAVED_REPLY_HOLD } from "./lib/sourceRetries";
import { personAttemptKey } from "./lib/personAlternatives";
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

test("a recent miss is visible on both Find paths, scoped to the reviewed source, and consumed once", async () => {
  const { t, owner, scope, target, snapshot, request } = await fixture(false);
  const { organizationId } = scope;
  await t.run(ctx => ctx.db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString(), walletBalanceCents: 1000 }));
  const read = async () => (await owner.as.query(api.outreach.contacts, { organizationId })).rows.find(r => r.id === target)!;
  expect((await read()).enrichment.email).not.toHaveProperty("retrySources");
  vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", "{}");
  expect((await read()).enrichment.email).not.toHaveProperty("retrySources");
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"leadmagic":20000,"hunter":20000}');
  expect((await read()).enrichment.email).toMatchObject({ retrySources: ["leadmagic"] });
  const page = await owner.as.query(api.outreach.contactsPage, { organizationId });
  expect(page.rows.find(r => r.id === target)?.enrichment.email).toMatchObject({ retrySources: ["leadmagic"] });
  const before = await snapshot();
  const args = {
    ...scope, contactIds: [target], fields: ["email" as const], sourceRetries: [{ contactId: target, email: ["leadmagic"] }],
    providerBudget: { runKey: "single-find", capCents: 2 },
  };
  vi.stubEnv("LEADMAGIC_API_KEY", "");
  vi.stubEnv("HUNTER_API_KEY", "fixture");
  expect(await owner.as.mutation(api.outreach.enrich, args)).toMatchObject({ queued: 0 });
  expect(await snapshot()).toEqual(before);
  vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
  expect(await owner.as.mutation(api.outreach.enrich, args)).toMatchObject({ queued: 1 });
  expect(await owner.as.mutation(api.outreach.enrich, args)).toMatchObject({ queued: 0 });
  expect((await snapshot()).queue).toMatchObject([{ retrySources: { email: ["leadmagic"] } }]);
  request.mockImplementation(async () => Response.json({ status: "not_found" }));
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(request).toHaveBeenCalledTimes(1);
  expect(String(request.mock.calls[0][0])).toContain("api.leadmagic.io");
  const after = await snapshot();
  expect(after.passes).toEqual(before.passes);
  expect(after.charges).toEqual([]);
  expect(after.budgets).toMatchObject([{ usedMicros: 20000 }]);
  expect((await read()).enrichment.email).toMatchObject({ status: "none", retrySources: ["hunter"] });
  expect(await owner.as.mutation(api.outreach.enrich, args)).toMatchObject({ queued: 0 });
  expect((await snapshot()).queue).toEqual([]);
});

test("an older investor approval can discover a new personal source without rebuying a bundled miss", async () => {
  const { t, owner, scope, target, snapshot, request } = await fixture();
  const { organizationId } = scope;
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("TRACERFY_API_KEY", "fixture");
  const prior = await t.run(ctx => openBudget(ctx, organizationId, owner.userId, scope.listId, { runKey: "previous", capCents: 1980 }));
  const at = new Date(Date.now() - 2 * 86400000).toISOString();
  await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at, walletBalanceCents: 1000 });
    await ctx.db.patch(target, { enrichment: {
      person: { status: "found" },
      phone: { status: "none", at, budgetId: prior, tries: [{ source: "tracerfy", outcome: "miss" }] },
      email: { status: "none", at, budgetId: prior, tries: [{ source: "tracerfy", outcome: "skipped", note: "Not connected" }] },
    } });
  });
  vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"usaskips":20000}');
  vi.stubEnv("OUTREACH_USASKIPS_ENABLED", "true");
  vi.stubEnv("USASKIPS_API_KEY", "usk_fixture");
  const view = await owner.as.query(api.outreach.contacts, { organizationId });
  const cells = view.rows.find(r => r.id === target)!.enrichment;
  expect(cells.phone).toMatchObject({ retrySources: ["usaskips"] });
  expect(cells.email).toMatchObject({ retrySources: ["usaskips"] });
  const before = await snapshot();
  const result = await owner.as.mutation(api.outreach.enrich, {
    ...scope, bulk: true, contactIds: [target], fields: ["phone", "email"],
    sourceRetries: [{ contactId: target, phone: ["usaskips", "tracerfy"], email: ["tracerfy"] }],
  });
  expect(result.queued).toBe(1);
  const after = await snapshot();
  expect(after.queue).toMatchObject([{ fields: ["phone"], retrySources: { phone: ["usaskips"] }, discovery: true, unified: true }]);
  expect(after.passes).toEqual(before.passes);
  expect(request).not.toHaveBeenCalled();
});

test("a fresh approval cannot silently repeat a recent miss without the explicit single-owner override", async () => {
  const { t, owner, scope, target, snapshot, request } = await fixture(false);
  await t.run(ctx => ctx.db.patch(scope.organizationId, { toolsUnlockedAt: new Date().toISOString(), walletBalanceCents: 1000 }));
  const args = {
    ...scope, contactIds: [target], fields: ["email" as const],
    providerBudget: { runKey: "manual-repeat", capCents: 1980 },
  };
  expect(await owner.as.mutation(api.outreach.enrich, args)).toMatchObject({ queued: 0 });
  const manual = { ...args, sourceRetries: [{ contactId: target, repeatRecent: true }] };
  expect(await owner.as.mutation(api.outreach.enrich, { ...manual, bulk: true })).toMatchObject({ queued: 0 });
  expect((await snapshot()).budgets).toEqual([]);
  expect(await owner.as.mutation(api.outreach.enrich, manual)).toMatchObject({ queued: 1 });
  expect((await snapshot()).queue).toHaveLength(1);
  expect(request).not.toHaveBeenCalled();
});

test.each(["legacy email", "connected snapshot", "tried", "simulated", "already found", "no proof", "stale quote"] as const)(
  "a bundled offer only bridges absent history before confirmation, %s", async scenario => {
    const { t, owner, target, scope, snapshot, request } = await fixture();
    const { organizationId, listId } = scope;
    vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
    vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"usaskips":20000,"leadmagic":20000}');
    const at = new Date().toISOString();
    const prior = await t.run(ctx => openBudget(ctx, organizationId, owner.userId, listId));
    vi.stubEnv("USASKIPS_API_KEY", "usk_fixture");
    vi.stubEnv("OUTREACH_USASKIPS_ENABLED", "true");
    vi.stubEnv("LEADMAGIC_API_KEY", "fixture");
    await t.run(async ctx => {
      const newer = await openBudget(ctx, organizationId, owner.userId, listId);
      await ctx.db.patch(organizationId, { toolsUnlockedAt: at, walletBalanceCents: 1000, outreachFreeUsed: 5 });
      await ctx.db.patch(target, { enrichment: {
        person: { status: "found" },
        phone: { status: "none", at, budgetId: scenario === "no proof" ? undefined : prior },
        email: {
          status: scenario === "already found" ? "found" : "none", at,
          simulated: scenario === "simulated", budgetId: scenario === "connected snapshot" ? newer : undefined,
          tries: scenario === "tried" ? [{ source: "usaskips", outcome: "miss" }] : [],
        },
      } });
    });
    const before = await snapshot();
    const row = (await owner.as.query(api.outreach.contacts, { organizationId })).rows.find(r => r.id === target)!;
    const paired = scenario === "legacy email" || scenario === "stale quote";
    expect(row.enrichment.email.retrySources).toEqual(paired ? ["usaskips"] : undefined);
    expect(row.enrichment.phone.retrySources).toEqual(["tried", "no proof"].includes(scenario) ? undefined : ["usaskips"]);
    if (scenario === "stale quote") {
      vi.stubEnv("OUTREACH_USASKIPS_ENABLED", "false");
      expect(await owner.as.mutation(api.outreach.enrich, {
        ...scope, contactIds: [target], bulk: true, fields: ["phone", "email"],
        sourceRetries: [{ contactId: target, phone: ["usaskips"], email: ["usaskips"] }],
        providerBudget: { runKey: "stale-bundle", capCents: 4 },
      })).toMatchObject({ queued: 0, costCents: 0 });
    }
    expect(await snapshot()).toEqual(before);
    expect(request).not.toHaveBeenCalled();
  },
);

test.each(["single field", "different scope", "no approval", "prior request", "already tried", "indirect officer", "expired", "status changed", "hold"])(
  "a held bundle needs an untried direct request and a current restricted offer, %s", async mode => {
    const { t, owner, target, scope, snapshot, request } = await fixture();
    const { organizationId, listId } = scope;
    vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
    vi.stubEnv("OUTREACH_PROVIDER_MAX_MICROS", '{"usaskips":20000}');
    vi.stubEnv("USASKIPS_API_KEY", "usk_fixture");
    vi.stubEnv("OUTREACH_USASKIPS_ENABLED", "true");
    const providerBudget = { runKey: "existing", capCents: 24 };
    const at = new Date().toISOString();
    const person = { name: "Dana Reyes", address: "10 Test Street, Midland, TX 79701", source: "tx-comptroller" };
    const id = await t.run(async ctx => {
      await ctx.db.patch(organizationId, { toolsUnlockedAt: at, walletBalanceCents: 1000 });
      const budgetId = await openBudget(ctx, organizationId, owner.userId, listId, providerBudget);
      const cell = { status: "failed" as const, at, requestedBy: owner.userId, budgetId, error: SAVED_REPLY_HOLD,
        tries: [{ source: "lookup", outcome: "skipped" as const, note: SAVED_REPLY_HOLD }] };
      await ctx.db.patch(target, { person, enrichment: {
        person: { status: "found", source: person.source }, phone: cell, email: {
          ...cell, tries: [...cell.tries, { source: "reoon", outcome: "miss" as const }],
        },
      } });
      const queueId = await ctx.db.insert("outreachQueue", {
        ...scope, contactId: target, at, budgetId, notBefore: 0, state: "active", fields: ["phone", "email"],
      });
      await ctx.db.delete(queueId);
      const file = await ctx.storage.store(new Blob(["mock"]));
      return ctx.db.insert("outreachReceipts", {
        ...scope, budgetId, contactId: target, queueId, file, source: "enformion", status: 200, saved: false,
        billed: "unknown", review: true, candidatePhones: 0, candidateEmails: 0,
        reason: "The response did not identify a single matching person.",
      });
    });
    vi.setSystemTime(Date.now() + 5000);
    await t.run(ctx => ctx.db.patch(id, { reviewedAt: Date.now() }));
    const view = async () => (await owner.as.query(api.outreach.contactsPage, scope)).rows.find(r => r.id === target)!.enrichment;
    expect((await view()).email.retrySources).toEqual(["usaskips"]);
    await t.run(async ctx => {
      const c = (await ctx.db.get(target))!;
      if (mode === "prior request") {
        const key = await personAttemptKey("usaskips", { name: c.name, company: c.company, person, mailing: {} });
        await ctx.db.insert("outreachWorkAttempts", { organizationId, fingerprint: "person:usaskips:" + key });
      }
      if (mode === "indirect officer") await ctx.db.patch(target, { person: { ...person, via: "Other LLC" } });
      if (mode === "status changed") await ctx.db.patch(id, { candidatePhones: 1 });
      if (mode === "already tried") await ctx.db.patch(target, { enrichment: { ...c.enrichment!, phone: {
        ...c.enrichment!.phone, tries: [{ source: "usaskips", outcome: "miss" }, ...c.enrichment!.phone.tries!],
      } } });
    });
    if (mode === "expired") vi.setSystemTime(Date.now() + 15 * 86400000);
    if (mode === "hold") vi.stubEnv("OUTREACH_USASKIPS_ENABLED", "false");
    const before = await snapshot();
    const result = await owner.as.mutation(api.outreach.enrich, {
      organizationId, listId: mode === "different scope" ? null : listId, contactIds: [target], fields: ["email"],
      sourceRetries: [{ contactId: target, email: ["usaskips"] }],
      ...(mode !== "no approval" && { providerBudget }),
    });
    const after = await snapshot();
    if (mode === "single field") {
      expect(result).toMatchObject({ queued: 1, costCents: 0 });
      expect(after.queue).toMatchObject([{ fields: ["email"], retrySources: { email: ["usaskips"] }, budgetId: before.budgets[0]._id }]);
      expect(after.budgets).toHaveLength(1);
      expect(after.passes).toEqual(before.passes);
    } else {
      expect(result).toMatchObject({ queued: 0, costCents: 0 });
      expect(after).toEqual(before);
    }
    expect(request).not.toHaveBeenCalled();
  },
);
