import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { open } from "./lib/secretBox";
import { openBudget } from "./outreachCosts";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const named = { first_name: "Dana", last_name: "Reyes" };
const email = "held@example.test";
const hit = (people: unknown[]) => ({ hit: true, credits_deducted: 5, persons: people });
const empty = { hit: false, credits_deducted: 0, persons: [] };
const held = hit([{ ...named, emails: [{ address: email }], phones: [{ phone: "4325550119", dnc: true }] }]);

async function fixture() {
  vi.useFakeTimers({ now: Date.parse("2026-12-22T10:00Z"), toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubEnv("MAILBOX_KEY", btoa("z".repeat(32)));
  vi.stubEnv("TRACERFY_API_KEY", "private-test-token");
  const network = vi.fn(async (): Promise<Response> => { throw new Error("Unexpected provider request"); });
  vi.stubGlobal("fetch", network);
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "test@fixture.test");
  const at = new Date().toISOString();
  const listId = await t.run(ctx => ctx.db.insert("outreachLists", {
    organizationId, title: "Test", definition: { county: "Midland", who: "land" }, createdAt: at,
    rowCount: 0, done: 0, createdBy: userId, truncated: false,
  }));
  const scope = { organizationId, listId };
  const budgetId = await t.run(ctx => openBudget(ctx, organizationId, userId, listId, { runKey: "offline", capCents: 1980 }));
  const report = () => as.query(api.outreachCosts.latest, scope);
  const review = () => as.query(api.outreachReceipts.review, scope);
  const rows = () => t.run(ctx => ctx.db.query("outreachReceipts").collect());
  let n = 0;
  async function submit(reply: unknown) {
    n++;
    const fields = ["email" as const];
    const { queueId, contactId } = await t.run(async ctx => {
      const locked = { status: "locked" as const };
      const contactId = await ctx.db.insert("outreachContacts", {
        organizationId, key: "seller:REYES" + n, name: "REYES DANA",
        mailing: { address: "1 Test St", city: "Midland", state: "TX" },
        kinds: [], listIds: [listId], properties: 0, totalValueCents: 0, why: "Fixture", status: "new", createdAt: at,
        enrichment: { person: locked, phone: locked, research: locked,
          email: { status: "running", at, requestedBy: userId, budgetId } },
      });
      const queueId = await ctx.db.insert("outreachQueue", {
        ...scope, at, contactId, fields, state: "active", budgetId, unified: true, notBefore: Date.now(),
      });
      return { queueId, contactId };
    });
    network.mockResolvedValueOnce(Response.json(reply, { headers: { "x-request-id": "req_test" + n } }));
    await t.action(internal.skipTrace.trace, { queueId, contactId, listId, fields, unified: true });
    return contactId;
  }
  return { as, scope, t, report, review, rows, submit, network, budgetId, userId };
}

test("38 synthetic lookups, four billed replies and one save reconcile. Reprocessing cannot spend or publish", async () => {
  const { as, scope, t, report, review, rows, submit, network } = await fixture();
  const saved = await submit(hit([{ ...named, emails: ["one@example.test", "two@example.test"] }]));
  const candidate = await submit(held);
  const wrong = await submit(hit([{ ...named, first_name: "Pat", emails: ["wrong@example.test"] }]));
  await submit(hit([]));
  for (let n = 4; n < 38; n++) await submit(empty);
  expect(network).toHaveBeenCalledTimes(38);
  const before = await report();
  expect(before).toMatchObject({
    active: false, usedMicros: 3800000, walletCents: 0, hasReceiptReview: true,
    receipts: { responses: 38, billedHits: 4, credits: 20, saved: 1, review: 3 },
  });
  expect((await t.run(ctx => ctx.db.get(saved)))?.emails).toHaveLength(2);
  expect((await t.run(ctx => ctx.db.get(wrong)))?.emails).toBeUndefined();
  const page = await review();
  expect(page.rows).toHaveLength(3);
  const row = (await rows()).find(r => r.contactId === candidate)!;
  expect(row.requestId).toBe("req_test2");
  expect(page.rows.find(item => item.id === row._id)?.requestId).toBe("req_test2");
  const raw = await t.run(async ctx => (await ctx.storage.get(row.file!))!.text());
  expect(raw.startsWith("v1.")).toBe(true);
  expect(await open(raw)).toContain(email);
  expect(await open(raw)).not.toContain("private-test-token");
  expect(JSON.stringify([page, before, row, raw])).not.toContain(email);
  expect(JSON.stringify(page)).not.toContain(row.file!);
  const snapshot = await t.run(ctx => ctx.db.get(candidate));
  for (let n = 0; n < 2; n++) {
    const held = await as.action(api.outreachReceipts.reprocess, { ...scope, id: row._id });
    expect(held).toMatchObject({ candidateEmails: 1, candidatePhones: 1 });
    expect(JSON.stringify(held)).not.toContain(email);
  }
  const updated = await t.run(ctx => ctx.db.get(row._id));
  expect(JSON.parse(await open(updated!.recoveredBox!)).found.phones[0]).toMatchObject({ dnc: true });
  expect(await report()).toEqual(before);
  expect(await t.run(ctx => ctx.db.get(candidate))).toEqual(snapshot);
  for (const table of ["outreachQueue", "outreachDncBatches", "walletTransactions", "outreachFreePasses"] as const)
    expect(await t.run(ctx => ctx.db.query(table).collect())).toEqual([]);
  expect(network).toHaveBeenCalledTimes(38);
}, 15000);

test("another tenant, ordinary member, changed owner, expired or unreadable receipt cannot reuse private data", async () => {
  const { as, scope, t, review, rows, submit, network } = await fixture();
  const c = await submit(held);
  const [r] = await rows();
  const selection = { ...scope, id: r._id };
  const second = await signUp(t, "other@fixture.test");
  await expect(second.as.query(api.outreachReceipts.review, scope)).rejects.toThrow();
  await expect(second.as.action(api.outreachReceipts.reprocess, selection)).rejects.toThrow();
  await expect(as.action(api.outreachReceipts.reprocess, { organizationId: scope.organizationId, id: r._id })).rejects.toThrow();
  await t.run(async ctx => {
    await ctx.db.insert("memberships", { organizationId: scope.organizationId, userId: second.userId, role: "member", createdAt: new Date().toISOString() });
  });
  await expect(second.as.action(api.outreachReceipts.reprocess, selection)).rejects.toThrow();
  expect((await second.as.query(api.outreachCosts.latest, scope))?.hasReceiptReview).toBeFalsy();
  vi.stubEnv("MAILBOX_KEY", btoa("y".repeat(32)));
  await expect(as.action(api.outreachReceipts.reprocess, selection)).rejects.toThrow();
  vi.stubEnv("MAILBOX_KEY", btoa("z".repeat(32)));
  await t.run(ctx => ctx.db.patch(c, { name: "CHANGED" }));
  await expect(as.action(api.outreachReceipts.reprocess, selection)).rejects.toThrow();
  await t.run(ctx => ctx.db.patch(c, { name: "REYES DANA", listIds: [] }));
  expect((await review()).rows).toHaveLength(0);
  await expect(as.action(api.outreachReceipts.reprocess, selection)).rejects.toThrow();
  await t.run(ctx => ctx.db.patch(c, { listIds: [scope.listId] }));
  await as.action(api.outreachReceipts.reprocess, selection);
  vi.setSystemTime(Date.now() + 15 * 86400000);
  await expect(as.action(api.outreachReceipts.reprocess, selection)).rejects.toThrow();
  await t.mutation(internal.outreachReceipts.expire, { id: r._id });
  expect((await rows())[0]).not.toHaveProperty("file");
  expect((await rows())[0]).not.toHaveProperty("recoveredBox");
  expect(await t.run(ctx => ctx.storage.get(r.file!))).toBeNull();
  expect(network).toHaveBeenCalledTimes(1);
});

test("missing private storage key blocks the first request and reservation", async () => {
  const { submit, rows, report, network } = await fixture();
  vi.stubEnv("MAILBOX_KEY", "invalid");
  await submit(held);
  expect(network).not.toHaveBeenCalled();
  expect(await rows()).toEqual([]);
  expect(await report()).toMatchObject({ usedMicros: 0, walletCents: 0, providers: [] });
});
