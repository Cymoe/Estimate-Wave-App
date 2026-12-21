import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { providers } from "./lib/individualProviders";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const phone = "4325550142";
const email = "test@example.com";
const good = () =>
  Response.json(
    { _treg: { served_by: "test", charged_micro: 0, outcome: "hit" }, output: { valid: true, status: "valid" } },
    { headers: { "X-Treg-Cost-Micro": "0", "X-Treg-Served-By": "test" } },
  );
async function fixture() {
  vi.useFakeTimers({ now: Date.parse("2026-11-05T16:00:00Z"), toFake: ["Date"] });
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("TREG_TOKEN", "test");
  vi.stubEnv("Tracerfy", "test");
  const request = vi.fn<typeof fetch>().mockImplementation(async () => good());
  vi.stubGlobal("fetch", request);
  const t = setup();
  const { as, organizationId } = await signUp(t, "operator@test.example");
  const ids = await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, {
      toolsUnlockedAt: new Date().toISOString(),
      outreachFreeUsed: 5,
      walletBalanceCents: 10000,
    });
    const rows = [];
    for (const name of ["Test Jamie", "Test Taylor", "Example Trust", "Test Casey"]) {
      rows.push(
        await ctx.db.insert("outreachContacts", {
          organizationId,
          key: name,
          name,
          mailing: { address: "1 Test Ln", city: "Midland", state: "TX", zip: "79706" },
          properties: 1,
          totalValueCents: 0,
          why: "land",
          listIds: [],
          kinds: ["land"],
          status: "new",
          createdAt: new Date().toISOString(),
        }),
      );
    }
    await ctx.db.patch(rows[3], { mailing: {} });
    return rows;
  });
  const start = () => as.mutation(api.freePass.start, { organizationId, contactIds: [...ids, ...ids], title: "Test only" });
  const finish = () => t.finishAllScheduledFunctions(() => {});
  const passId = await start();
  await finish();
  const base = { passId, organizationId };
  const status = () => as.query(api.individualPass.status, base);
  const pass = () => as.query(api.freePass.status, { organizationId });
  const prepare = (provider = "leadpost", limit = 2, freeUnits = 14) =>
    as.mutation(api.individualPass.prepare, { ...base, provider, freeUnits, limit, confirmedFreeOnly: true });
  const open = async () => {
    const args = { ...base, batchId: await prepare() };
    const rows = await as.query(api.individualPass.rows, args);
    return { args, rows };
  };
  return { t, as, organizationId, base, ids, request, start, finish, prepare, open, pass, status };
}

test("a company pass never hands off individuals on its own, each stage is capped and scoped", async () => {
  const { as, base, request, t, prepare, open, start, status } = await fixture();
  expect((await status()).batch).toBeNull();
  expect(request).not.toHaveBeenCalled();
  for (const p of providers) {
    await expect(prepare(p.id, Math.floor(p.cap / p.perRow) + 1, p.cap)).rejects.toThrow(/allowance/);
  }
  await expect(prepare("leadpost", 2, 13)).rejects.toThrow(/allowance/);
  await expect(prepare("unknown", 1, 1)).rejects.toThrow(/Unknown/);
  const { args, rows } = await open();
  expect(rows.map((r) => r.first)).toEqual(["Jamie", "Taylor"]);
  expect(rows[0].ref).not.toBe(rows[1].ref);
  expect((await status()).stages[0].reserved).toBe(14);
  await expect(prepare()).rejects.toThrow(/current batch/);
  await expect(start()).rejects.toThrow(/individual owner batch/);
  const { as: other } = await signUp(t, "other@test.example");
  await expect(other.query(api.individualPass.rows, args)).rejects.toThrow();
  await expect(other.query(api.individualPass.status, base)).rejects.toThrow();
  await expect(
    as.mutation(api.individualPass.reconcile, { ...args, confirmed: true, results: [{ ref: "other", email }] }),
  ).rejects.toThrow(/reference/);
  await expect(
    as.mutation(api.individualPass.reconcile, {
      ...args,
      confirmed: true,
      results: [{ ref: rows[0].ref }, { ref: rows[0].ref }],
    }),
  ).rejects.toThrow(/reference/);
  expect(request).not.toHaveBeenCalled();
});
test("private phones, deliverable email only, deduplicated handoff to the next source and no wallet or DNC job", async () => {
  const { t, as, ids, base, request, open, finish, pass, status, prepare } = await fixture();
  const { args, rows } = await open();
  const results = [
    { ref: rows[1].ref, phone: "(432) 555-0188", blocked: true },
    { ref: rows[0].ref, email, phone },
  ];
  await as.mutation(api.individualPass.reconcile, { ...args, confirmed: true, results });
  await finish();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe("https://treg.to/call/treg.people.email.verify:free");
  expect(new Headers(request.mock.calls[0][1]?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
  expect(await pass()).toMatchObject({
    screen: 1,
    emails: 1,
    missing: 3,
    noEmail: 3,
    neither: 3,
    screenCents: 100,
    totalCents: 400,
  });
  expect((await status()).batch).toMatchObject({ state: "closed", emails: 1, phones: 1, rejected: 1 });
  expect(JSON.stringify(await status())).not.toContain(phone);
  await t.run(async (ctx) => {
    expect((await ctx.db.get(ids[0]))?.phones).toBeUndefined();
    expect((await ctx.db.get(ids[0]))?.emails).toEqual([{ email, source: "leadpost", verified: true }]);
    expect((await ctx.db.query("outreachFreeCandidates").unique())?.phone?.number).toBe(phone);
    expect(await ctx.db.query("outreachQueue").first()).toBeNull();
    expect(await ctx.db.query("walletTransactions").first()).toBeNull();
  });
  await expect(as.mutation(api.individualPass.reconcile, { ...args, confirmed: true, results })).rejects.toThrow();
  await expect(prepare()).rejects.toThrow(/No eligible/);
  const next = await prepare("spur", 2, 6);
  expect((await as.query(api.individualPass.rows, { ...base, batchId: next })).map((r) => r.first)).toEqual(["Taylor"]);
});
test("quota pauses verification, retry refuses a billed receipt, no contact after opt out", async () => {
  const { open, as, t, ids, finish, status, request } = await fixture();
  const { args, rows } = await open();
  request.mockResolvedValueOnce(new Response("", { status: 429 }));
  await as.mutation(api.individualPass.reconcile, { ...args, confirmed: true, results: [{ ref: rows[0].ref, email }] });
  await finish();
  expect((await status()).batch).toMatchObject({ state: "paused", pending: 1 });
  const paid = good();
  paid.headers.set("X-Treg-Cost-Micro", "1");
  request.mockResolvedValueOnce(paid);
  await as.mutation(api.individualPass.manage, { ...args, action: "retry" });
  await finish();
  expect((await status()).batch?.state).toBe("paused");
  await t.run((ctx) => ctx.db.patch(ids[0], { status: "skip" }));
  await as.mutation(api.individualPass.manage, { ...args, action: "retry" });
  await finish();
  expect((await status()).batch?.state).toBe("closed");
  expect(request).toHaveBeenCalledTimes(2);
  expect((await t.run((ctx) => ctx.db.get(ids[0])))?.emails).toBeUndefined();
});
test("a stale identity cannot receive another owner's data, reservations remain after abandon", async () => {
  const { open, as, t, ids, finish, status, request, prepare, base } = await fixture();
  const { args, rows } = await open();
  await t.run((ctx) => ctx.db.patch(ids[0], { name: "Changed Name" }));
  await as.mutation(api.individualPass.reconcile, { ...args, confirmed: true, results: [{ ref: rows[0].ref, email, phone }] });
  await finish();
  expect((await status()).batch).toMatchObject({ state: "closed", skipped: 1, phones: 0, emails: 0 });
  expect(request).not.toHaveBeenCalled();
  const batchId = await prepare("usaskips", 1, 1);
  await as.mutation(api.individualPass.manage, { ...base, batchId, action: "close" });
  vi.setSystemTime(Date.parse("2026-12-01T10:00:00Z"));
  const after = await status();
  expect(after.stages[0].reserved).toBe(0);
  expect(after.stages[3].reserved).toBe(1);
});

test("unmatched owners move through all five sources in order without ever starting another lookup", async () => {
  const { t, as, ids, base, request, pass, prepare, status } = await fixture();
  await t.run(async (ctx) => {
    const parcelId = await ctx.db.insert("parcels", {
      county: "Midland",
      cadId: "R000123456",
      accounts: ["R000123456"],
      siteAddress: "1 TEST LN",
      addressKey: "1 TEST LN",
      useCode: "C1",
      acres: 1,
      owner: "TEST JAMIE",
      mailing: { address: "1 Test Ln", state: "TX" },
      ownerOccupied: false,
      companyOwned: false,
      importedAt: new Date().toISOString(),
    });
    await ctx.db.patch(ids[0], { property: { parcelId, address: "1 TEST LN", useCode: "C1" } });
  });
  for (const p of providers) {
    const batchId = await prepare(p.id, 1, p.cap);
    const args = { ...base, batchId };
    const [row] = await as.query(api.individualPass.rows, args);
    expect(row.first).toBe("Jamie");
    expect(row.parcel).toBe(p.property ? "R000123456" : undefined);
    expect((await pass())?.batchOpen).toBe(true);
    await as.mutation(api.individualPass.reconcile, { ...args, confirmed: true, results: [] });
    expect((await status()).batch?.state).toBe("closed");
  }
  expect((await pass())?.batchOpen).toBe(false);
  expect(request).not.toHaveBeenCalled();
});
