import { FREE_LIMIT } from "./lib/sourceRetries";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { openBudget } from "./outreachCosts";
import { setup, signUp } from "./test.setup";

const company = "Mesa Ridge LLC";
const domain = "mesaridge.com";
const email = "dana@" + domain;
const mailing = { address: "42 MAIN ST", city: "Midland", state: "TX", zip: "79701" };

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// Drive the actual queue worker. Both officer discovery and the domain
// fallback can request the same tool and arguments after a rejected mailbox.
async function fixture(valid: boolean, phone = false) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  vi.stubEnv("TREG_TOKEN", "fixture-only");
  const network = vi.fn<typeof fetch>(async (url) => {
    const route = String(url).split("/call/")[1]?.split(":")[0];
    const headers = { "X-Treg-Cost-Micro": "0" };
    if (!route?.startsWith("treg.")) return Response.json({}, { headers });
    const provider = route === "treg.people.email.verify" ? "leadmagic" : "hunter";
    const output = route === "treg.companies.search" ? { companies: [{ name: company, domain, ...mailing }] }
      : route === "treg.people.email.find" ? { email }
      : route === "treg.people.email.verify" ? { valid, status: valid ? "valid" : "invalid" } : undefined;
    return Response.json({
      _treg: { served_by: provider, charged_micro: 0, outcome: output ? "hit" : "miss", domain_match: true },
      output,
    }, { headers: { ...headers, "X-Treg-Served-By": provider } });
  });
  vi.stubGlobal("fetch", network);
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "staff@fixture.test", { role: "staff" });
  const at = new Date().toISOString();
  const fields: ("email" | "phone")[] = phone ? ["email", "phone"] : ["email"];
  const { listId, contactId, queueId } = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at });
    await ctx.db.insert("sourcePace", { source: "exa-keyless", nextAt: Date.now() + 3600000 });
    const listId = await ctx.db.insert("outreachLists", {
      organizationId, title: "Fixture", definition: { county: "Midland", who: "investor" },
      createdAt: at, createdBy: userId, rowCount: 1, done: 0, truncated: false,
    });
    const budgetId = await openBudget(ctx, organizationId, userId, listId, { runKey: "offline", capCents: 0 });
    const contactId = await ctx.db.insert("outreachContacts", {
      organizationId, key: "fixture", name: company, company, mailing, properties: 5, totalValueCents: 0,
      why: "Investor", kinds: ["investor"], listIds: [listId], status: "new", createdAt: at,
      person: { name: "Dana Reyes", source: "roll", address: "42 MAIN ST, MIDLAND, TX 79701" },
      enrichment: { person: { status: "found" }, phone: phone ? { status: "running", at, requestedBy: userId, budgetId } : { status: "locked" },
        email: { status: "running", at, requestedBy: userId, budgetId } },
    });
    await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
    const queueId = await ctx.db.insert("outreachQueue", {
      organizationId, listId, contactId, at, fields, state: "active", budgetId,
      unified: true, discovery: true, notBefore: Date.now(),
    });
    return { listId, contactId, queueId };
  });
  const job = { contactId, queueId, listId };
  // Free calls take turns a moment apart, so time has to move.
  const run = async () => {
    const pulse = setInterval(() => vi.advanceTimersByTime(250), 5);
    await t.action(internal.skipTrace.trace, { ...job, fields, unified: true, discovery: true }).finally(() => clearInterval(pulse));
  };
  const read = () => t.run(ctx => ctx.db.get(contactId));
  const sources = async (id = organizationId) =>
    (await as.query(api.outreach.sources, { organizationId: id })).find(row => row.name === "treg")?.tregActivity;
  return { t, network, organizationId, job, run, read, sources };
}

test.each([true, false])("the Treg breakdown counts each request once regardless of final mailbox acceptance (%s)", async valid => {
  const { t, organizationId, network, run, read, sources } = await fixture(valid);
  await run();
  const contact = await read();
  const cell = contact?.enrichment?.email;
  const routes = network.mock.calls.map(([url]) => String(url).split("/call/")[1]?.split(":")[0]);
  for (const [url, init] of network.mock.calls) {
    expect(String(url)).toMatch(/^https:\/\/treg\.to\/call\/[a-z.-]+:free(?:\?|$)/);
    expect(new Headers(init?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
  }
  for (const route of ["treg.companies.search", "treg.people.email.find", "treg.people.email.verify"])
    expect(routes.filter(r => r === route)).toHaveLength(1);
  expect(contact?.emails?.[0]?.email).toBe(valid ? email : undefined);
  if (!valid) expect(cell?.tries?.map(trial => trial.source)).toEqual(expect.arrayContaining(["linked", "treg"]));

  const activity = await sources();
  expect(activity).toEqual(expect.arrayContaining([
    { provider: "hunter", route: "treg.companies.search", hit: 1, miss: 0, unknown: 0, error: 0 },
    { provider: "hunter", route: "treg.people.email.find", hit: 1, miss: 0, unknown: 0, error: 0 },
    { provider: "leadmagic", route: "treg.people.email.verify", hit: 1, miss: 0, unknown: 0, error: 0 },
  ]));
  expect(activity?.reduce((n, r) => n + r.hit + r.miss + r.unknown + r.error, 0)).toBe(network.mock.calls.length);
  expect(cell?.tregActivity).toHaveLength(activity!.length);
  expect(cell?.tregActivity).toEqual(expect.arrayContaining(activity!));
  expect(contact?.enrichment?.phone.tregActivity).toBeUndefined();
  const rows = await t.run(ctx => ctx.db.query("outreachTregStats").collect());
  expect(rows).toHaveLength(activity!.length);
  expect(rows.every(r => r.organizationId === organizationId)).toBe(true);
  expect(JSON.stringify([rows, activity])).not.toMatch(/fixture-only|mesaridge|dana@|42 MAIN ST/i);

  const other = await signUp(t, "member@fixture.test");
  expect((await sources(other.organizationId)) ?? []).toEqual([]);
  await expect(other.as.query(api.outreach.sources, { organizationId })).rejects.toThrow();
  expect(await t.run(ctx => ctx.db.query("outreachBudgets").unique())).toMatchObject({ usedMicros: 0 });
  for (const table of ["walletTransactions", "outreachDncBatches", "outreachFreePasses"] as const)
    expect(await t.run(ctx => ctx.db.query(table).collect())).toEqual([]);
  // Exa is at its limit here. Without a mailbox the owner still finishes, and stays open to another try.
  expect(await t.run(ctx => ctx.db.query("outreachQueue").collect())).toEqual([]);
  if (!valid) expect(cell).toMatchObject({ status: "failed", tries: expect.arrayContaining([expect.objectContaining({ source: "exa", note: FREE_LIMIT })]) });
});

test("stale, mismatched or repeated writes cannot inflate results or overwrite another lookup", async () => {
  const { t, network, organizationId, job, read, sources } = await fixture(true, true);
  const item = { route: "treg.people.phone.find", provider: "leadmagic", outcome: "hit" as const };
  const calls = [item, { ...item, outcome: "miss" as const }, { ...item, provider: email }, { ...item, route: email }];
  const { queueId, contactId } = job;
  const record = () => t.mutation(internal.outreach.recordTreg, { ...job, calls });
  const before = await read();
  await t.mutation(internal.outreach.recordTreg, { queueId, contactId, calls }); // Missing list scope.
  await t.run(ctx => ctx.db.patch(queueId, { at: "older-request" }));
  await record();
  const other = await signUp(t, "other@fixture.test");
  await t.run(ctx => ctx.db.patch(queueId, { at: before!.createdAt, organizationId: other.organizationId }));
  await record();
  expect(await read()).toEqual(before);
  expect(await t.run(ctx => ctx.db.query("outreachTregStats").collect())).toEqual([]);

  await t.run(ctx => ctx.db.patch(queueId, { organizationId }));
  await record();
  await record();
  const expected = [{ route: item.route, provider: item.provider, hit: 1, miss: 1, unknown: 0, error: 0 }];
  expect(await sources()).toEqual(expected);
  expect((await read())?.enrichment?.phone.tregActivity).toEqual(expected);
  expect((await read())?.enrichment?.email.tregActivity).toBeUndefined();

  // The DNC queue moves the field to a new timestamp. A failed screen
  // should keep this lookup's diagnostics, without exposing the phone.
  vi.stubEnv("TRACERFY_API_KEY", "");
  await t.mutation(internal.outreachDnc.stage, { queueId, screen: {
    source: "treg", phones: [{ number: "4325550119", source: "treg", type: "mobile" }], tries: [],
  } });
  const batch = await t.run(ctx => ctx.db.query("outreachDncBatches").unique());
  const batchId = batch!._id;
  expect(await t.mutation(internal.outreachDnc.claim, { batchId })).toBeNull();
  await t.mutation(internal.outreachDnc.settle, { batchId });
  const after = await read();
  expect(after?.enrichment?.phone).toMatchObject({ status: "failed", tregActivity: expected });
  expect(after?.phones).toBeUndefined();
  expect(await sources()).toEqual(expected);
  expect(network).not.toHaveBeenCalled();
});

test.each(["a few seconds", "used up today"])("a free tool that says slow down: %s", async mode => {
  const { t, network, run, read } = await fixture(true);
  const answer = network.getMockImplementation()!;
  const at: number[] = [];
  network.mockImplementation(async (url, init) => {
    if (!String(url).includes("treg.people.email.find")) return answer(url, init);
    at.push(Date.now());
    if (mode === "used up today") return Response.json({ error: { code: "trial_allowance_reached" }, detail: "42 MAIN ST" }, { status: 429, headers: { "Retry-After": "7200" } });
    return at.length === 1 ? Response.json({ error: { code: "share_busy", retry_after_s: 9 } }, { status: 429 }) : answer(url, init);
  });
  const started = Date.now();
  await run();
  const contact = await read();
  const paces = await t.run(ctx => ctx.db.query("sourcePace").collect());
  const paused = paces.filter(p => p.source.startsWith("treg:"));
  if (mode === "a few seconds") {
    expect(at.length).toBe(2);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(9_000);
    expect(contact?.emails?.[0]?.email).toBe(email);
    expect(paused).toEqual([]);
  } else {
    // Asked once. The other tools still had their turn, and the owner stays open to another try.
    expect(at.length).toBe(1);
    expect(network.mock.calls.some(([url]) => String(url).includes("treg.companies.search"))).toBe(true);
    expect(paused).toMatchObject([{ source: "treg:treg.people.email.find", reason: "trial_allowance_reached" }]);
    expect(paused[0].nextAt).toBeGreaterThan(started + 7_000_000);
    expect(JSON.stringify(paused)).not.toContain("MAIN");
    expect(contact?.enrichment?.email).toMatchObject({ status: "failed", tries: expect.arrayContaining([expect.objectContaining({ note: FREE_LIMIT })]) });
  }
  for (const [url, init] of network.mock.calls) {
    expect(String(url)).toContain(":free");
    expect(new Headers(init?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
  }
});
