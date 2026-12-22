import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CREDIT_WAIT, creditWaitError } from "./lib/skipTrace";
import { STOPPED_ERROR } from "./outreach";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const source = "tracerfy";

async function fixture(source = "tracerfy") {
  // Keep the scheduler under test control, including the interval between queueing and dispatch.
  vi.useFakeTimers({ now: Date.parse("2026-11-05T15:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("TRACERFY_API_KEY", "mock");
  vi.stubEnv("ENFORMION_AP_NAME", "mock");
  vi.stubEnv("ENFORMION_AP_PASSWORD", "mock");
  const request = vi.fn(async () => Response.json({ message: "Unexpected request" }, { status: 402 }));
  vi.stubGlobal("fetch", request);
  const t = setup();
  const { as, userId, organizationId } = await signUp(t, "admin@mock.example");
  const now = new Date().toISOString();
  await t.run((ctx) => ctx.db.patch(organizationId, { toolsUnlockedAt: now, walletBalanceCents: 1000 }));

  async function waiting(key: string, field: "phone" | "email" = "phone") {
    vi.advanceTimersByTime(1);
    const at = new Date().toISOString();
    const failed = {
      status: "failed" as const,
      at,
      requestedBy: userId,
      error: creditWaitError(source),
      tries: [{ source, outcome: "skipped" as const, note: CREDIT_WAIT }],
    };
    const locked = { status: "locked" as const };
    return t.run((ctx) =>
      ctx.db.insert("outreachContacts", {
        organizationId,
        key,
        name: "Test Owner",
        mailing: { address: "1 TEST ST", city: "Midland", state: "TX" },
        properties: 1,
        totalValueCents: 0,
        why: "Land",
        kinds: ["land"],
        listIds: [],
        status: "new",
        createdAt: at,
        updatedAt: at,
        enrichment: {
          phone: field === "phone" ? failed : locked,
          email: field === "email" ? failed : locked,
          person: locked,
        },
      }),
    );
  }

  async function pause(contactId: Id<"outreachContacts">, automatic = false) {
    const passId = await as.mutation(api.freePass.start, {
      organizationId,
      contactIds: [contactId],
      automatic,
      title: "Synthetic land",
    });
    await as.mutation(api.freePass.control, { organizationId, passId, generation: 0, action: "stop" });
    const read = () => t.run((ctx) => ctx.db.get(passId));
    const stopped = await read();
    expect(stopped?.state).toBe("stopped");
    return async () => expect(await read()).toEqual(stopped);
  }

  const addHold = () =>
    t.run((ctx) =>
      ctx.db.insert("sourceCredit", {
        source,
        since: now,
        note: "Insufficient credits",
        probeAt: Date.now() - 1,
      }),
    );
  const queue = () => t.run((ctx) => ctx.db.query("outreachQueue").collect());
  const cells = (id: Id<"outreachContacts">) => t.run(async (ctx) => (await ctx.db.get(id))?.enrichment);
  const checkNoCharges = async () => {
    expect(request).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.query("walletTransactions").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("outreachDncBatches").collect())).toEqual([]);
  };
  return { t, waiting, pause, queue, cells, addHold, checkNoCharges, organizationId };
}

test("deployment health shows scoped pass totals without starting a job or printing contacts", async () => {
  const { t, waiting, pause, organizationId, checkNoCharges } = await fixture();
  const id = await waiting("private");
  const unchanged = await pause(id);
  vi.stubEnv("OUTREACH_AGE_ORG_ID", organizationId);
  vi.stubEnv("OUTREACH_LEADOCEAN_LIST_ID", "");
  const result = await t.query(internal.outreach.readiness, {});
  expect(result.passStatus).toEqual([{ mode: "general", state: "stopped", total: 1, screened: 0, submitted: 0, inQueue: 0 }]);
  await unchanged();
  await checkNoCharges();
});

test("a credit check leaves a paused land owner and the provider hold alone", async () => {
  const { t, waiting, pause, queue, cells, addHold, checkNoCharges } = await fixture();
  const owner = await waiting("paused");
  const before = await cells(owner);
  const unchanged = await pause(owner);
  await addHold();
  expect(await t.mutation(internal.outreach.probeCreditHolds, {})).toEqual({ probing: 0 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.query(internal.outreach.creditHolds, {})).toEqual([source]);
  expect(await queue()).toEqual([]);
  expect(await cells(owner)).toEqual(before);
  await unchanged();
  await checkNoCharges();
});

test.each(["probe", "resume"])("%s skips both paused passes and reaches an older unrelated owner", async (mode) => {
  const source = "enformion";
  const { t, waiting, pause, queue, cells, addHold, checkNoCharges } = await fixture(source);
  const eligible = await waiting("eligible", "email");
  const manual = await waiting("manual");
  const automatic = await waiting("automatic", "email");
  const before = [await cells(manual), await cells(automatic)];
  const manualUnchanged = await pause(manual);
  const automaticUnchanged = await pause(automatic, true);
  if (mode === "probe") {
    await addHold();
    expect(await t.mutation(internal.outreach.probeCreditHolds, {})).toEqual({ probing: 1 });
  } else {
    expect(await t.mutation(internal.outreach.resumeCreditWaits, { source })).toEqual({ resumed: 1 });
  }
  expect(await queue()).toMatchObject([{ contactId: eligible, fields: ["email"], state: "queued" }]);
  expect([await cells(manual), await cells(automatic)]).toEqual(before);
  await manualUnchanged();
  await automaticUnchanged();
  await checkNoCharges();
});

test.each(["queued", "dispatched"])(
  "a pause while the retry is %s releases the phone before any provider call",
  async (stage) => {
    const { t, waiting, pause, queue, cells, checkNoCharges } = await fixture();
    const owner = await waiting("paused-later");
    const before = await cells(owner);
    vi.advanceTimersByTime(10);
    expect(await t.mutation(internal.outreach.resumeCreditWaits, { source })).toEqual({ resumed: 1 });
    expect(await queue()).toMatchObject([{ contactId: owner, state: "queued" }]);
    if (stage === "dispatched") {
      expect(await t.mutation(internal.outreach.pump, {})).toEqual({ started: 1 });
      expect(await queue()).toMatchObject([{ contactId: owner, state: "active" }]);
    }
    const unchanged = await pause(owner);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
    expect(await queue()).toEqual([]);
    expect(await cells(owner)).toEqual(before);
    await unchanged();
    await checkNoCharges();
  },
);

test("a credit job queued before the upgrade respects a subsequent pause, even without a retry snapshot", async () => {
  const { t, waiting, pause, queue, cells, checkNoCharges } = await fixture();
  const owner = await waiting("legacy");
  const original = await cells(owner);
  await t.mutation(internal.outreach.resumeCreditWaits, { source });
  const [old] = await queue();
  await t.run((ctx) => ctx.db.patch(old._id, { retryCells: undefined }));
  const unchanged = await pause(owner);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(await queue()).toEqual([]);
  expect(await cells(owner)).toMatchObject({
    phone: { status: "failed", error: STOPPED_ERROR, requestedBy: original?.phone.requestedBy },
    email: original?.email,
    person: original?.person,
  });
  await unchanged();
  await checkNoCharges();
});

test("retiring a paused retry does not overwrite a newer result", async () => {
  const { t, waiting, pause, queue, cells, checkNoCharges } = await fixture();
  const owner = await waiting("new-result", "email");
  await t.mutation(internal.outreach.resumeCreditWaits, { source });
  const unchanged = await pause(owner, true);
  const current = await cells(owner);
  if (!current) throw new Error("Missing synthetic owner");
  const newer = { ...current, email: { status: "found" as const, at: new Date(Date.now() + 1).toISOString() } };
  await t.run((ctx) => ctx.db.patch(owner, { enrichment: newer }));
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(await queue()).toEqual([]);
  expect(await cells(owner)).toEqual(newer);
  await unchanged();
  await checkNoCharges();
});

test("a company hold protects waiting contacts even when only present in an officer or verification queue", async () => {
  const { t, waiting, pause, queue, addHold, checkNoCharges } = await fixture();
  const owner = await waiting("company");
  const officer = await waiting("officer");
  const review = await waiting("review");
  const saved = await waiting("verify", "email");
  await pause(owner);
  await t.run(async ctx => {
    const p = (await ctx.db.query("outreachFreePasses").unique())!;
    const companyListId = await ctx.db.insert("outreachLists", {
      organizationId: p.organizationId, createdBy: p.requestedBy, title: "Synthetic companies",
      definition: { county: "Midland", who: "investor", companyOwned: true, minParcels: 5 },
      rowCount: 4, done: 0, truncated: false, createdAt: new Date().toISOString(),
    });
    await ctx.db.patch(p._id, {
      companyListId, total: 4, officers: { groups: [[officer]], index: 0, started: Date.now() },
      oceanRemaining: [[review]],
      savedChecks: { queue: [{ email: "test@example.org", contacts: [saved] }],
        total: 1, attempts: 0, valid: 0, invalid: 0, unsure: 0, skipped: 0 },
    });
  });
  await addHold();
  expect(await t.mutation(internal.outreach.probeCreditHolds, {})).toEqual({ probing: 0 });
  expect(await t.mutation(internal.outreach.resumeCreditWaits, { source })).toEqual({ resumed: 0 });
  expect(await queue()).toEqual([]);
  await checkNoCharges();
});

test("a paused pass still protects earlier owners after a new round narrows its work list", async () => {
  const { t, waiting, pause, queue, checkNoCharges } = await fixture();
  const missing = await waiting("missing");
  const email = await waiting("email", "email");
  const screen = await waiting("screen");
  const pending = await waiting("pending");
  const retry = await waiting("retry");
  await pause(retry);
  await t.run(async (ctx) => {
    const pass = await ctx.db.query("outreachFreePasses").unique();
    if (!pass) throw new Error("Missing synthetic pass");
    await ctx.db.patch(pass._id, {
      total: 5,
      round: 1,
      ids: [retry],
      missing: [missing],
      emailOnly: [email],
      screen: [screen],
      deferred: [pending],
    });
  });
  expect(await t.mutation(internal.outreach.resumeCreditWaits, { source })).toEqual({ resumed: 0 });
  expect(await queue()).toEqual([]);
  await checkNoCharges();
});
