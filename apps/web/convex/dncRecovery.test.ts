import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { FREE_LOOKUPS } from "./lib/outreach";
import { DNC_REUSE_MS } from "./outreach";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const numbers = ["4325550101", "4325550102"];
const rate = { source: "tracerfy-dnc", units: 2, usedMicros: 40_000, blocked: 0 };
const error = "Incomplete or inconsistent Tracerfy bulk DNC results.";
const api = "https://mock.tracerfy.com/v2/api";
const download = "https://mock.tracerfy.com/report.csv";

async function fixture(report = numbers, blocked = false) {
  vi.useFakeTimers();
  vi.stubEnv("Tracerfy", "");
  vi.stubEnv("TRACERFY_API_KEY", "test-key");
  vi.stubEnv("TRACERFY_DNC_API_BASE", api);
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method !== "GET") throw new Error("Only reads are allowed");
    if (url === api + "/dnc/queue/7") return Response.json({
      id: 7, pending: false, phones_checked: 2, phones_clean: blocked ? 1 : 2, download_url: download,
    });
    if (url !== download || init.headers) throw new Error("Unexpected download");
    return new Response([
      "phone,label,national_dnc,state_dnc,state_dnc_list,litigator,is_clean",
      ...report.map(number => number + (blocked && number === numbers[1] ? ",,Y,N,,N,No" : ",,N,N,,N,Yes")),
    ].join("\r\n"));
  });
  vi.stubGlobal("fetch", fetchMock);
  const t = setup();
  const { userId, organizationId } = await signUp(t, "recovery@example.test");
  const at = new Date().toISOString();
  const { listId, budgetId, retryIds, owners } = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at, walletBalanceCents: 1000, outreachFreeUsed: FREE_LOOKUPS });
    const listId = await ctx.db.insert("outreachLists", {
      organizationId, title: "Investors", createdBy: userId, createdAt: at, rowCount: 2, truncated: false, done: 0,
      definition: { who: "investor", county: "Midland", companyOwned: true, minParcels: 5 },
    });
    const budgetId = await ctx.db.insert("outreachBudgets", {
      organizationId, listId, requestedBy: userId, runKey: "recovery", capCents: 1980, usedMicros: rate.usedMicros,
      providers: [rate], blocked: 0, walletCents: 0, callablePhones: 0, verifiedEmails: 0,
    });
    const owners: Id<"outreachContacts">[] = [];
    const retryIds: Id<"outreachDncRetries">[] = [];
    for (const [i, number] of numbers.entries()) {
      const name = "Synthetic " + i + " LLC";
      const tries = [{ source: "tracerfy", outcome: "hit" as const }];
      const contactId = await ctx.db.insert("outreachContacts", {
        organizationId, name, company: name, key: name, mailing: {}, properties: 5, totalValueCents: 0,
        why: "Test", kinds: ["investor"], listIds: [listId], status: "new", createdAt: at,
        enrichment: {
          phone: { status: "failed", at, requestedBy: userId, budgetId, error,
            tries: [...tries, { source: rate.source, outcome: "error", note: error }] },
          email: { status: "none", at, requestedBy: userId, budgetId }, person: { status: "locked" },
        },
      });
      owners.push(contactId);
      await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
      const phone = { number, type: "mobile" as const, source: "tracerfy" };
      retryIds.push(await ctx.db.insert("outreachDncRetries", {
        contactId, screen: { source: "tracerfy", tries, phones: [
          phone, { ...phone, number: "432555011" + i, dnc: true }, { ...phone, number: "432555012" + i, litigator: true },
        ] },
      }));
    }
    return { listId, budgetId, retryIds, owners };
  });
  const recover = (apply?: boolean) => t.action(internal.outreachDnc.recoverCompleted, { listId, budgetId, retryIds, jobId: 7, apply });
  const snapshot = () => t.run(async ctx => ({
    owners: await Promise.all(owners.map(id => ctx.db.get(id))),
    retries: await ctx.db.query("outreachDncRetries").collect(),
    budget: await ctx.db.get(budgetId),
    wallet: (await ctx.db.get(organizationId))!.walletBalanceCents,
    transactions: await ctx.db.query("walletTransactions").collect(),
    queue: await ctx.db.query("outreachQueue").collect(),
    batches: await ctx.db.query("outreachDncBatches").collect(),
    messages: await ctx.db.query("outreachEmails").collect(),
  }));
  return { t, owners, at, budgetId, recover, snapshot, fetchMock };
}

test("previews without writes, restores only matched clear numbers once, and never bills or sends", async () => {
  const { recover, snapshot, fetchMock } = await fixture([...numbers].reverse());
  const before = await snapshot();
  await expect(recover()).resolves.toMatchObject({ owners: 2, callable: 2, applied: false });
  expect(await snapshot()).toEqual(before);
  await expect(recover(true)).resolves.toMatchObject({ owners: 2, callable: 2, applied: true });
  const after = await snapshot();
  expect(after).toMatchObject({
    retries: [], wallet: 1000, transactions: [], queue: [], batches: [], messages: [],
    budget: { providers: [rate], usedMicros: 40_000, walletCents: 0, callablePhones: 2 },
  });
  for (const [i, c] of after.owners.entries()) {
    expect(c?.phones).toMatchObject([{ number: numbers[i], dnc: false, litigator: false }]);
    expect(c?.enrichment?.phone).toMatchObject({ status: "found", chargedCents: 0, budgetId: before.budget!._id });
    expect(c?.enrichment?.email).toEqual(before.owners[i]?.enrichment?.email);
  }
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([api + "/dnc/queue/7", download, api + "/dnc/queue/7", download]);
  await expect(recover(true)).rejects.toThrow();
  expect(await snapshot()).toEqual(after);
  expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
});

test.each(["wrong number", "expired", "superseded", "opted out", "local block", "vendor block", "cross-org", "wrong units"])(
  "rejects the entire recovery without side effects for %s", async scenario => {
    const { t, owners, at, budgetId, recover, snapshot, fetchMock } =
      await fixture(scenario === "wrong number" ? [numbers[0], "4325550199"] : numbers, scenario === "vendor block");
    if (scenario === "expired") vi.setSystemTime(Date.now() + DNC_REUSE_MS + 1000);
    if (scenario === "superseded") await t.run(async ctx => {
      const cells = (await ctx.db.get(owners[1]))!.enrichment!;
      await ctx.db.patch(owners[1], { enrichment: { ...cells, phone: { ...cells.phone, at: new Date(Date.now() - 5000).toISOString() } } });
    });
    if (scenario === "opted out") await t.run(ctx => ctx.db.patch(owners[1], { email: { state: "opted_out", at } }));
    if (scenario === "local block") await t.run(ctx => ctx.db.insert("doNotCall", { phone: numbers[1], list: "asked", addedAt: at }));
    if (scenario === "cross-org") {
      const other = await signUp(t, "other@example.test");
      await t.run(ctx => ctx.db.patch(owners[1], { organizationId: other.organizationId }));
    }
    if (scenario === "wrong units") await t.run(ctx => ctx.db.patch(budgetId, { providers: [{ ...rate, units: 1 }] }));
    const before = await snapshot();
    await expect(recover(true)).rejects.toThrow(/does not match/);
    expect(await snapshot()).toEqual(before);
    expect(fetchMock.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  },
);
