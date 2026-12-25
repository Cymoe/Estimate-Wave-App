import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seal } from "./lib/secretBox";
import { setup, signUp } from "./test.setup";

const lists = internal.usaLists;
const person = (n: number) => ({ first_name: "Test", last_name: "Person" + n, street: n + " Test St", city: "Midland", state: "TX", zip: "79701" });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.stubEnv("MAILBOX_KEY", btoa("z".repeat(32)));
  vi.stubEnv("USASKIPS_API_KEY", "usk_synthetic");
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function people(count: number) {
  const t = setup();
  const { organizationId, userId } = await signUp(t, "lists@fixture.example");
  const at = new Date().toISOString();
  const boxes = await Promise.all(Array.from({ length: count }, (_, n) => seal(JSON.stringify({ input: { name: "Test" }, person: person(n) }))));
  const ids: Id<"usaskipsRows">[] = [];
  const join = async (box: string) => {
    const ids = await t.run(async ctx => {
      const budgetId = await ctx.db.insert("outreachBudgets", { organizationId, runKey: box.slice(-20), capCents: 100, usedMicros: 0, blocked: 0,
        verifiedEmails: 0, callablePhones: 0, walletCents: 0, providers: [], requestedBy: userId } as never);
      const contactId = await ctx.db.insert("outreachContacts", { organizationId, key: box.slice(-20), name: "Test", mailing: {}, properties: 1,
        totalValueCents: 0, why: "Test", kinds: ["investor"], listIds: [], status: "new", createdAt: at } as never);
      const queueId = await ctx.db.insert("outreachQueue", { organizationId, contactId, budgetId, fields: ["email"], at, state: "active", notBefore: 0 } as never);
      return { queueId, contactId };
    });
    return await t.mutation(lists.join, { ...ids, box });
  };
  for (const box of boxes) ids.push(await join(box));
  return { t, ids };
}
const answer = (rows: { id: string }[]) => rows.map((r, i) => i ? { id: r.id, found: false } : { id: r.id, found: true, name: "Test Person", current_address: "0 Test St, Midland TX 79701", phones: [{ number: "4325550123" }], emails: [] });

test("the first list is five people, and once it reads well the rest go together", async () => {
  const { t, ids } = await people(48);
  const sizes: number[] = [];
  let rows: { id: string }[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === "POST") { rows = JSON.parse(String(init.body)).rows; sizes.push(rows.length); return Response.json({ job_id: "job-" + sizes.length }); }
    return Response.json(String(url).includes("/results") ? { results: answer(rows) } : { status: "completed" });
  }));
  const pulse = setInterval(() => vi.advanceTimersByTime(1_000), 1);
  const got = new Set<string>();
  for (let i = 0; got.size < ids.length && i < 2_000; i++) {
    for (const id of ids) if (!got.has(id) && (await t.mutation(lists.take, { id, leave: false }))?.status === 200) got.add(id);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  clearInterval(pulse);
  expect(got.size).toBe(48);
  expect(sizes).toEqual([5, 43]);
}, 30_000);

test("too few credits sends the people it can cover, then says so for the rest", async () => {
  const { t, ids } = await people(4);
  let credits = 2;
  let rows: { id: string }[] = [];
  const bought: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === "POST") {
      const ask = JSON.parse(String(init.body)).rows;
      if (ask.length > credits) return new Response("Not enough credits", { status: 402 });
      rows = ask; credits -= ask.length; bought.push(...ask.map((r: { id: string }) => r.id));
      return Response.json({ job_id: "job" });
    }
    return Response.json(String(url).includes("/results") ? { results: answer(rows) } : { status: "completed" });
  }));
  const pulse = setInterval(() => vi.advanceTimersByTime(1_000), 1);
  const got = new Map<string, number>();
  for (let i = 0; got.size < 4 && i < 2_000; i++) {
    for (const id of ids) if (!got.has(id)) { const r = await t.mutation(lists.take, { id, leave: false }); if (r) got.set(id, r.status); }
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  clearInterval(pulse);
  expect([...got.values()].sort()).toEqual([200, 200, 402, 402]);
  expect(new Set(bought).size).toBe(bought.length);
}, 30_000);

test("one person alone gets the quick single trace; company joins a list; off means one at a time", async () => {
  const t = setup();
  expect(await t.mutation(lists.route, {})).toHaveProperty("token");
  expect(await t.mutation(lists.route, {})).toEqual({ list: true });
  vi.stubEnv("OUTREACH_USASKIPS_LISTS", "off");
  expect(await t.mutation(lists.route, {})).toHaveProperty("waitMs");
});

test("two lists out of credit never wait on each other", async () => {
  const { t, ids } = await people(2);
  const [first, second] = await t.run(async ctx => {
    const made = [];
    for (const row of ids) {
      const id = await ctx.db.insert("usaskipsLists", { key: "key-" + row, busyUntil: 0, tries: 0 });
      await ctx.db.patch(row, { state: "sent", listId: id });
      made.push(id);
    }
    return made;
  });
  // A list already accepted may still hand credits back, so it is worth the wait.
  await t.run(ctx => ctx.db.patch(second, { remote: "job" }));
  await t.mutation(lists.short, { id: first });
  expect(await t.mutation(lists.take, { id: ids[0], leave: false })).toBeNull();
  await t.run(ctx => ctx.db.patch(second, { remote: undefined }));
  await t.mutation(lists.short, { id: first });
  expect(await t.mutation(lists.take, { id: ids[0], leave: false })).toMatchObject({ status: 402 });
});
