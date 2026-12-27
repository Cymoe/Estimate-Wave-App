import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { FunctionArgs } from "convex/server";
import { setup, signUp } from "./test.setup";

const morning = Date.parse("2026-11-03T16:00:00Z");
const hour = 3_600_000;
const when = (hours: number) => new Date(morning + hours * hour).toISOString();
const trade = "commercial hvac";
const importId = "sales-test";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(morning);
});
afterEach(() => vi.useRealTimers());

async function start() {
  const t = setup();
  const owner = await signUp(t, "owner@example.com", { role: "super_admin" });
  const { organizationId, as } = owner;
  await t.run(ctx => ctx.db.patch(organizationId, { name: "Webb Leads", toolsUnlockedAt: when(-1) }));
  const rows = Array.from({ length: 10 }, (_, i) => ({
    phone: "432555010" + i, email: "office" + i + "@example.com", company: "Company " + i,
    trade: i === 0 ? "roofing" : trade, ...(i === 8 ? { notes: "01 · Start here. Ask for Avery Day, CEO. “Who follows up?”" } : {}),
  }));
  await as.mutation(api.prospects.importRows, { organizationId, importId, rows });
  const offices = await as.query(api.prospects.list, { organizationId, tab: "call" });
  const office = (i: number) => offices.find(p => p.phone === rows[i].phone)!;
  const workspace = () => as.query(api.webbSales.workspace, { organizationId });
  const draft = (i: number) => ({
    organizationId, id: office(i)._id, stage: "discovery" as const, nextAction: "Review quotes",
    nextAt: when(24), pilotAmount: 2500, monthlyAmount: 5000,
  });
  const save = (i: number, fields: Partial<FunctionArgs<typeof api.webbSales.save>> = {}) =>
    as.mutation(api.webbSales.save, { ...draft(i), ...fields });
  const log = (i: number, outcome: FunctionArgs<typeof api.prospects.log>["outcome"], callbackAt?: string) =>
    as.mutation(api.prospects.log, { organizationId, id: office(i)._id, outcome, callbackAt });
  const deal = async (i: number) => (await workspace()).pipeline.find(row => row.prospect.id === office(i)._id)!.deal!;
  return { t, ...owner, office, workspace, draft, save, log, deal };
}

test("owner identity is checked for reads and writes, and prospect IDs never cross organizations", async () => {
  const s = await start();
  const other = await signUp(s.t, "staff@example.com", { role: "staff" });
  await expect(s.as.query(api.webbSales.workspace, { organizationId: other.organizationId })).rejects.toThrow(/only available/);
  await expect(other.as.query(api.webbSales.workspace, { organizationId: s.organizationId })).rejects.toThrow(/access/);
  await expect(other.as.mutation(api.webbSales.save, s.draft(1))).rejects.toThrow(/access/);
  await other.as.mutation(api.prospects.importRows, { organizationId: other.organizationId, importId, rows: [
    { phone: "4325550150", company: "Different business", trade },
  ] });
  const [p] = await other.as.query(api.prospects.list, { organizationId: other.organizationId, tab: "call" });
  await expect(s.save(1, { id: p._id })).rejects.toThrow(/not found/);
  await s.t.run(ctx => ctx.db.patch(other.organizationId, { name: "Webb Leads" }));
  await expect(s.save(1)).rejects.toThrow(/only available/);
  await expect(s.workspace()).rejects.toThrow(/only available/);
});

test("today puts scheduled work first, then the oldest untouched HVAC office, regardless of brief badges", async () => {
  const s = await start();
  await s.t.run(ctx => ctx.db.patch(s.office(1).contactId!, { person: { name: "Avery Day", title: "CEO", source: "csv" } }));
  await s.save(5, { nextAt: when(1) });
  await s.save(9, { nextAt: when(24) });
  vi.setSystemTime(morning - 24 * hour);
  await s.log(0, "callback", when(-1));
  vi.setSystemTime(morning);
  const first = await s.workspace();
  expect(first.today).toHaveLength(5);
  expect(first.today.slice(0, 3).map(row => row.prospect.company)).toEqual(["Company 0", "Company 5", "Company 1"]);
  expect(first.today[1].blocked).toMatch(/later/);
  expect(first.today[2].prospect).toMatchObject({ contactName: "Avery Day", contactTitle: "CEO", email: "office1@example.com" });
  expect(first.pipeline).toHaveLength(2);
  expect(first.callsDone).toBe(0);
  await s.log(0, "voicemail");
  await s.log(0, "no_answer");
  const moved = await s.workspace();
  expect(moved.callsDone).toBe(1);
  expect(moved.today).toHaveLength(5);
  expect(moved.today.filter(r => r.done)).toHaveLength(1);
  expect(moved.today[0].prospect.lastOutcome).toBe("no_answer");
});

test("actual calls count once, edits alone never create calls, and the same brief survives reload", async () => {
  const s = await start();
  await s.log(2, "interested");
  expect((await s.workspace()).pipeline[0].deal).toBeUndefined();
  await s.save(2, { logCall: false });
  await s.save(1, { logCall: true, note: "Booked a call for tomorrow." });
  await expect(s.save(1, { logCall: true })).rejects.toThrow(/changed/);
  expect((await s.workspace()).callsDone).toBe(2);
  expect((await s.as.query(api.prospects.open, { organizationId: s.organizationId, id: s.office(1)._id })).calls)
    .toMatchObject([{ outcome: "interested", note: "Booked a call for tomorrow." }]);
  for (const i of [3, 4, 5]) await s.log(i, "no_answer");
  const result = await s.workspace();
  expect(result.today).toHaveLength(5);
  expect(result.today.every(r => r.done)).toBe(true);
  expect(result).toEqual(await s.workspace());
});

test("pipeline cash and MRR reflect recorded payments and active retainers only", async () => {
  const s = await start();
  const change = async (stage: FunctionArgs<typeof api.webbSales.save>["stage"], more = {}) =>
    s.save(1, { stage, expectedUpdatedAt: (await s.deal(1)).updatedAt, ...more });
  await s.save(1, { stage: "pilot_proposed" });
  await s.save(2, { stage: "retainer_proposed" });
  expect(await s.workspace()).toMatchObject({ callsDone: 0, pilotCash: 0, activeMrr: 0 });
  await expect(change("pilot_active")).rejects.toThrow(/payment/);
  await change("pilot_paid");
  const paid = (await s.deal(1)).pilotPaidAt;
  await change("pilot_active");
  await change("retainer_proposed");
  expect(await s.workspace()).toMatchObject({ pilotCash: 2500, activeMrr: 0 });
  await change("active", { pilotAmount: 2599.99 });
  expect((await s.deal(1)).pilotPaidAt).toBe(paid);
  expect(await s.workspace()).toMatchObject({ pilotCash: 2599.99, activeMrr: 5000 });
  await s.log(1, "voicemail");
  await s.log(1, "callback", when(2));
  expect(await s.deal(1)).toMatchObject({ stage: "active", nextAction: "Call back", nextAt: when(2) });
  await s.log(1, "do_not_call");
  expect((await s.workspace()).activeMrr).toBe(5000);
  await expect(change("active")).rejects.toThrow(/not to be called/);
  await change("closed");
  expect(await s.workspace()).toMatchObject({ pilotCash: 2500, activeMrr: 0 });
  expect((await s.deal(1)).nextAt).toBeUndefined();
  await change("closed", { clearPilotPayment: true, pilotAmount: 0 });
  expect((await s.workspace()).pilotCash).toBe(0);
});

test("do not call, declines and retry limits stay off the new queue, hours only block dialing", async () => {
  const s = await start();
  vi.setSystemTime(morning - 24 * hour);
  await s.as.mutation(api.calls.addDoNotCall, { phone: s.office(8).phone });
  await s.save(1);
  await s.log(1, "not_interested");
  await s.log(2, "callback", when(-12));
  for (let j = 0; j < 3; j++) await s.log(2, "voicemail");
  vi.setSystemTime(morning - 4 * hour);
  const result = await s.workspace();
  expect(result.hours.open).toBe(false);
  expect(result.today.every(r => r.blocked && !["Company 8", "Company 1", "Company 2"].includes(r.prospect.company))).toBe(true);
  expect(result.today).toHaveLength(5);
  expect((await s.deal(1)).stage).toBe("closed");
  await expect(s.save(8, { logCall: true })).rejects.toThrow(/not to be called/);
  await expect(s.save(3, { logCall: true })).rejects.toThrow(/allowed/);
  expect((await s.workspace()).callsDone).toBe(0);
});

test("open actions require dated, bounded next steps and realistic dollar amounts", async () => {
  const s = await start();
  for (const invalid of [{ nextAction: "   " }, { nextAt: "tomorrow" }, { monthlyAmount: -1 }, { pilotAmount: 1.005 },
    { monthlyAmount: Infinity }, { note: "x".repeat(1001) }]) {
    await expect(s.save(1, invalid)).rejects.toThrow();
  }
  await expect(s.save(1, { stage: "active", monthlyAmount: 0 })).rejects.toThrow(/fee/);
  await expect(s.save(1, { stage: "pilot_paid", clearPilotPayment: true })).rejects.toThrow(/payment/);
  expect((await s.workspace()).pipeline).toEqual([]);
  await s.save(1);
  await s.as.mutation(api.prospects.undoImport, { organizationId: s.organizationId, importId });
  expect((await s.workspace()).pipeline[0].prospect.id).toBe(s.office(1)._id);
});

test("fall-back day starts before the second 1 AM, and only this caller's activity counts", async () => {
  const s = await start();
  const colleague = await signUp(s.t, "coworker@example.com", { role: "staff" });
  await s.t.run(ctx => ctx.db.insert("memberships", {
    organizationId: s.organizationId, userId: colleague.userId, role: "member", createdAt: when(-1),
  }));
  vi.setSystemTime(Date.parse("2026-11-01T05:30:00Z"));
  await s.log(1, "interested");
  await colleague.as.mutation(api.prospects.log, { organizationId: s.organizationId, id: s.office(2)._id, outcome: "interested" });
  vi.setSystemTime(Date.parse("2026-11-01T18:00:00Z"));
  expect(await s.workspace()).toMatchObject({ callsDone: 1 });
  expect((await s.workspace()).pipeline).toHaveLength(2);
});

test("a requested same-day callback stays visible after five distinct companies without inflating progress", async () => {
  const s = await start();
  for (let i = 1; i <= 5; i++) await s.log(i, "voicemail");
  await s.log(6, "callback", when(1));
  const next = await s.workspace();
  expect(next.callsDone).toBe(5);
  expect(next.today).toHaveLength(5);
  expect(next.today[0]).toMatchObject({ done: true, prospect: { status: "callback", place: morning + hour } });
  expect(next.today[0].blocked).toMatch(/later/);
  vi.setSystemTime(morning + hour);
  expect((await s.workspace()).today[0].blocked).toBeUndefined();
});

test("Outreach opt-outs, suspect phones, and removed contacts are skipped without spending one of the five", async () => {
  const s = await start();
  await s.t.run(async ctx => {
    await ctx.db.patch(s.office(8).contactId!, { email: { state: "opted_out", at: when(-1) } });
    await ctx.db.patch(s.office(1).contactId!, {
      phones: [{ number: s.office(1).phone, source: "csv", type: "unknown", line: "work", unchecked: true }],
    });
    await ctx.db.patch(s.office(2).contactId!, { listIds: [] });
  });
  const result = await s.workspace();
  expect(result.today).toHaveLength(5);
  expect(result.today.every(r => !["Company 1", "Company 2", "Company 8"].includes(r.prospect.company))).toBe(true);
  await expect(s.save(8)).rejects.toThrow(/opted out/);
  await expect(s.save(1)).rejects.toThrow(/flagged/);
  await expect(s.save(2)).rejects.toThrow(/no longer/);
});

test("a stale organization cannot change an existing opportunity through the ordinary call log", async () => {
  const s = await start();
  await s.save(3, { stage: "qualified" });
  await s.t.run(ctx => ctx.db.patch(s.organizationId, { name: "Other" }));
  await s.log(3, "callback", when(2));
  const [same] = await s.t.run(ctx => ctx.db.query("webbSalesDeals").collect());
  expect(same.nextAt).toEqual(when(24));
  await expect(s.workspace()).rejects.toThrow(/only available/);
});

const request = { company: "Webb Leads", date: "2026-11-03" };

test("the app, morning reruns and afternoon share one ordered assignment and owner-only progress", async () => {
  const s = await start();
  const { t, as, organizationId } = s;
  const prepare = () => as.mutation(api.webbSales.startToday, { organizationId });
  const brief = () => t.mutation(internal.webbSales.dailyBrief, request);
  const check = () => t.query(internal.webbSales.dailyCheck, request);
  await expect(check()).rejects.toThrow(/no assignment/);
  expect(await t.run(ctx => ctx.db.query("webbSalesDays").collect())).toHaveLength(0);
  await s.save(6, { nextAt: when(3) });
  vi.setSystemTime(morning - 24 * hour);
  await s.log(9, "callback", when(-1));
  vi.setSystemTime(morning);
  await prepare();
  const first = await brief();
  const expected = [9, 6, 1, 2, 3].map(i => s.office(i).phone);
  expect(first.rows.map(r => r.phone)).toEqual(expected);
  expect(first.rows[0].callbackAt).toBe(when(-1));
  expect(first.rows[1].nextAction).toBe("Review quotes");
  expect(first.remaining).toBe(7);
  expect(first.replenished).toBe(0);
  expect(JSON.stringify(first)).not.toContain("pilotAmount");
  await s.log(3, "voicemail");
  await s.log(3, "no_answer");
  await s.log(4, "interested"); // Outside the assignment.
  await s.log(1, "callback", when(2));
  await s.save(5, { nextAt: when(-2) });
  const colleague = await signUp(t, "team@example.com", { role: "staff" });
  await t.run(ctx => ctx.db.insert("memberships", {
    organizationId, userId: colleague.userId, role: "member", createdAt: when(-1),
  }));
  await colleague.as.mutation(api.prospects.log, { organizationId, id: s.office(2)._id, outcome: "voicemail" });
  await as.mutation(api.prospects.importRows, { organizationId, importId: "more-webb-companies", rows: [
    { phone: "4325550199", company: "New arrival", trade, tier: "A" },
  ] });
  await prepare();
  vi.setSystemTime(morning + 5 * hour);
  const afternoon = await check();
  const page = await s.workspace();
  expect(page.today.map(r => r.prospect.phone)).toEqual(expected);
  expect(page.callsDone).toBe(2);
  expect(afternoon.rows.map(r => r.phone)).toEqual(expected);
  expect(afternoon.rows.map(r => r.attempts)).toEqual([0, 0, 1, 0, 2]);
  expect(afternoon.rows[2]).toMatchObject({ outcome: "callback", callbackAt: when(2) });
  expect(afternoon.rows[3].blocked).toMatch(/teammate/);
  expect(afternoon.rows[4].outcome).toBe("no_answer");
  expect(await brief()).toEqual(afternoon);
  expect(await t.run(ctx => ctx.db.query("webbSalesDays").collect())).toHaveLength(1);
});

test("the morning may start first, including outside calling hours. Restrictions stay live without substitutions", async () => {
  const s = await start();
  vi.setSystemTime(morning - 2 * hour);
  const first = await s.t.mutation(internal.webbSales.dailyBrief, request);
  expect(first.rows).toHaveLength(5);
  expect(first.rows.every(r => !!r.blocked)).toBe(true);
  await s.as.mutation(api.webbSales.startToday, { organizationId: s.organizationId });
  vi.setSystemTime(morning);
  await s.as.mutation(api.calls.addDoNotCall, { phone: s.office(1).phone });
  const check = await s.t.query(internal.webbSales.dailyCheck, request);
  expect(check.rows.map(r => r.phone)).toEqual(first.rows.map(r => r.phone));
  expect(check.rows[0].blocked).toMatch(/not to be called/);
  expect(check.rows[1].blocked).toBeUndefined();
  expect((await s.workspace()).today[0].blocked).toBe(check.rows[0].blocked);
  await s.t.run(ctx => ctx.db.delete(s.office(2)._id));
  const after = await s.t.query(internal.webbSales.dailyCheck, request);
  expect(after.rows.map(r => r.phone)).toEqual(first.rows.filter(r => r.phone !== s.office(2).phone).map(r => r.phone));
  expect((await s.workspace()).today.map(r => r.prospect.phone)).toEqual(after.rows.map(r => r.phone));
});

test("rollover, ownership, missing and stale assignments fail closed", async () => {
  const s = await start();
  const other = await signUp(s.t, "staff@example.com", { role: "staff" });
  await expect(other.as.mutation(api.webbSales.startToday, { organizationId: other.organizationId })).rejects.toThrow();
  await expect(s.t.mutation(internal.webbSales.dailyBrief, { ...request, company: "Fake" })).rejects.toThrow();
  await expect(s.t.mutation(internal.webbSales.dailyBrief, { ...request, date: "2026-11-04" })).rejects.toThrow();
  await s.t.mutation(internal.webbSales.dailyBrief, request);
  await s.log(1, "voicemail");
  vi.setSystemTime(Date.parse("2026-11-04T05:59:59Z"));
  expect((await s.t.query(internal.webbSales.dailyCheck, request)).rows[0].attempts).toBe(1);
  vi.setSystemTime(Date.parse("2026-11-04T06:00:00Z"));
  await expect(s.t.query(internal.webbSales.dailyCheck, request)).rejects.toThrow(/Central/);
  const tomorrow = { ...request, date: "2026-11-04" };
  await expect(s.t.query(internal.webbSales.dailyCheck, tomorrow)).rejects.toThrow(/no assignment/);
  const next = await s.t.mutation(internal.webbSales.dailyBrief, tomorrow);
  expect(next.rows[0]).toMatchObject({ phone: s.office(2).phone, attempts: 0 });
  await s.t.run(ctx => ctx.db.patch(s.organizationId, { toolsUnlockedAt: undefined }));
  await expect(s.t.query(internal.webbSales.dailyCheck, tomorrow)).rejects.toThrow();
});

test("an empty or short day stays honest and does not pull a cold roofing company or duplicates", async () => {
  const s = await start();
  await s.t.run(async ctx => {
    for (let i = 3; i <= 9; i++) await ctx.db.patch(s.office(i)._id, { status: "not_interested" });
    await ctx.db.patch(s.office(2)._id, { company: "Company 1 LLC" });
  });
  const first = await s.t.mutation(internal.webbSales.dailyBrief, request);
  expect(first.rows).toHaveLength(1);
  expect(first.remaining).toBe(1);
  await s.log(1, "no_answer");
  await s.t.run(ctx => ctx.db.patch(s.office(2)._id, { status: "wrong_number" }));
  expect((await s.t.query(internal.webbSales.dailyCheck, request)).remaining).toBe(0);
});
