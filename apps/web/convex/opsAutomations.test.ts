import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { schedule, workflows, type Workflow } from "./lib/automationRules";
import { setup, signUp } from "./test.setup";

const ops = api.opsAutomations;
const morning = Date.parse("2026-11-03T14:00:00Z"); // 8 AM Chicago
const hour = 3_600_000;
const day = 24 * hour;
const ago = (days: number) => new Date(morning - days * day).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(morning);
});
afterEach(() => vi.useRealTimers());

async function fixture() {
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "owner@example.com", { role: "super_admin" });
  await t.run(ctx => ctx.db.patch(organizationId, { name: "Webb Leads", toolsUnlockedAt: ago(1) }));
  const run = (kind: Workflow) => as.mutation(ops.runNow, { kind });
  const tick = (kind: Workflow) => t.mutation(internal.opsAutomations.scheduled, { kind });
  const view = () => as.query(ops.dashboard, {});
  const taskHistory = () => t.run(ctx => ctx.db.query("opsAutomationRuns").collect());
  const customer = (org = organizationId, user = userId) => t.run(async ctx => {
    const fields = { organizationId: org, userId: user, createdAt: ago(100), updatedAt: ago(100) };
    const clientId = await ctx.db.insert("clients", { ...fields, name: "Avery Day", email: "avery@example.com" });
    const estimate = await ctx.db.insert("estimates", {
      ...fields, clientId, status: "sent", estimateNumber: "Q7", issueDate: ago(7), sentAt: ago(7), updatedAt: ago(7),
      subtotal: 2300, totalAmount: 2300, taxRate: 0, taxAmount: 0, items: [],
    });
    const client = await ctx.db.insert("clients", { ...fields, name: "Ari Lee", email: "ari@example.com" });
    const job = await ctx.db.insert("projects", { ...fields, name: "Service", clientId: client, status: "completed" });
    return { estimate, client, job };
  });
  const offices = async () => {
    await as.mutation(api.prospects.importRows, { organizationId, importId: "test-batch", rows:
      Array.from({ length: 7 }, (_, i) => ({
        phone: "432555010" + i, company: "Office " + i, trade: "commercial hvac",
        notes: "Ask for Avery, Director. “Who handles renewals?” Sells service plans. https://example.com/service",
      })),
    });
  };
  return { t, as, organizationId, userId, run, tick, view, taskHistory, customer, offices };
}

test("only the actual owner gets the operator controls, never staff, members or a delegated assistant", async () => {
  const s = await fixture();
  const staff = await signUp(s.t, "staff@example.com", { role: "staff" });
  const other = await signUp(s.t, "client@example.com");
  const assistant = s.t.withIdentity({ subject: s.userId + "|agent", issuer: "fieldquote-assistant" });
  for (const actor of [staff.as, other.as, assistant, s.t]) {
    await expect(actor.query(ops.dashboard, {})).rejects.toThrow();
    await expect(actor.mutation(ops.configure, { kind: "recovery", enabled: false })).rejects.toThrow();
    await expect(actor.mutation(ops.runNow, { kind: "development" })).rejects.toThrow();
    await expect(actor.mutation(ops.review, { kind: "development", key: "x" })).rejects.toThrow();
  }
  await s.customer(other.organizationId, other.userId);
  await expect(s.run("recovery")).resolves.toMatchObject({ count: 0 });
  await expect(s.run("reactivation")).resolves.toMatchObject({ count: 0 });
  expect((await s.taskHistory()).every(r => r.organizationId === s.organizationId)).toBe(true);
  await s.t.run(ctx => ctx.db.patch(other.organizationId, { name: "Webb Leads" }));
  await expect(s.view()).rejects.toThrow();
  expect(await s.tick("development")).toBeNull();
  expect(await s.taskHistory()).toHaveLength(2);
});

test("scheduled jobs fail closed on loss of eligibility without changing another account", async () => {
  const s = await fixture();
  for (const patch of [{ isSample: true }, { isActive: false }, { name: "Renamed" }, { toolsUnlockedAt: undefined }]) {
    await s.t.run(ctx => ctx.db.patch(s.organizationId, {
      name: "Webb Leads", isActive: true, toolsUnlockedAt: ago(1), isSample: false, ...patch,
    }));
    for (const kind of workflows) expect(await s.tick(kind)).toBeNull();
    await expect(s.run("recovery")).rejects.toThrow();
  }
  expect(await s.taskHistory()).toHaveLength(0);
});

test("settings validate cadence, time and workflow. Pausing leaves the other schedules intact", async () => {
  const s = await fixture();
  const kind = "recovery";
  const d = await s.view();
  expect(d.days).toEqual([3, 7, 14, 30]);
  expect(d.dormantDays).toBe(90);
  expect(d.queue).toEqual([]);
  expect(d.history).toEqual([]);
  for (const fields of [{ hour: 19 }, { hour: 5 }, { hour: 8.5 }, { days: [] }, { days: [1, 1] },
    { days: [7, 3] }, { days: [2.5] }, { days: [91] }, { days: [1, 2, 3, 4, 5, 6, 7] }, { dormantDays: 90 }]) {
    await expect(s.as.mutation(ops.configure, { kind, ...fields })).rejects.toThrow();
  }
  await expect(s.as.mutation(ops.configure, { kind: "development", days: [1] })).rejects.toThrow();
  await expect(s.as.mutation(ops.configure, { kind: "reactivation", dormantDays: 29 })).rejects.toThrow();
  await s.as.mutation(ops.configure, { kind, enabled: false, hour: 10, days: [5, 14] });
  expect((await s.view()).workflows[0]).toMatchObject({ enabled: false, hour: 10, nextAt: null });
  await expect(s.run(kind)).rejects.toThrow(/Resume/);
  expect(await s.tick(kind)).toBeNull();
  expect(await s.tick("reactivation")).toMatchObject({ status: "success" });
  await s.as.mutation(ops.configure, { kind, enabled: true });
  expect((await s.view()).days).toEqual([5, 14]);
  expect((await s.view()).workflows[0].nextAt).toBe(morning + 2 * hour);
  expect(await s.tick(kind)).toBeNull();
  vi.setSystemTime(morning + 2 * hour);
  expect(await s.tick(kind)).toMatchObject({ trigger: "scheduled" });
  expect(await s.tick(kind)).toBeNull();
  await s.as.mutation(ops.configure, { kind, hour: 11 });
  vi.setSystemTime(morning + 3 * hour);
  expect(await s.tick(kind)).toBeNull();
  vi.setSystemTime(morning + day + 3 * hour);
  expect(await s.tick(kind)).toMatchObject({ trigger: "scheduled" });
  expect(await s.taskHistory()).toHaveLength(3);
});

test.each([
  ["2026-03-07T14:00:00Z", 23], ["2026-10-31T13:00:00Z", 25],
])("the 8 AM job survives the Central clock change after %s", (value, hours) => {
  const at = Date.parse(value);
  const next = at + hours * hour;
  expect(schedule(at - 1, 8)).toEqual({ nextAt: at, due: false });
  expect(schedule(at, 8)).toEqual({ nextAt: next, due: true });
  expect(schedule(at + 1, 8, at).due).toBe(false);
  expect(schedule(next, 8, at).due).toBe(true);
});

test("both customer workflows use current records, suppress reviewed keys on rerun and respect fresh events", async () => {
  const s = await fixture();
  const { estimate, client } = await s.customer();
  expect(await s.run("recovery")).toMatchObject({ status: "success", count: 1 });
  await s.as.mutation(ops.configure, { kind: "reactivation", dormantDays: 110 });
  expect(await s.run("reactivation")).toMatchObject({ count: 0 });
  await s.as.mutation(ops.configure, { kind: "reactivation", dormantDays: 90 });
  expect(await s.run("reactivation")).toMatchObject({ count: 1 });
  const d = await s.view();
  expect(d.queue.map(q => q.kind)).toEqual(["recovery", "reactivation"]);
  expect(d.queue[0].draft).toContain("Q7");
  const { key, kind } = d.queue[0];
  await expect(s.as.mutation(ops.review, { kind: "reactivation", key })).rejects.toThrow(/no longer/);
  await s.as.mutation(ops.review, { kind, key });
  await s.as.mutation(ops.review, { kind, key });
  expect(await s.run("recovery")).toMatchObject({ count: 0 });
  expect((await s.view()).queue).toHaveLength(1);
  await s.t.run(ctx => ctx.db.patch(client, { updatedAt: ago(1) }));
  expect((await s.view()).queue).toEqual([]);
  vi.setSystemTime(morning + 7 * day);
  expect(await s.run("recovery")).toMatchObject({ count: 1 });
  expect((await s.view()).queue[0].key).not.toBe(key);
  await s.t.run(ctx => ctx.db.patch(estimate, { status: "accepted" }));
  expect((await s.view()).queue).toEqual([]);
  expect(JSON.stringify(await s.taskHistory())).not.toMatch(/Avery|@example|Q7|Ari Lee/);
});

test("the scheduler, both briefs and Today share one assignment with no duplicate research, calls or imports", async () => {
  const s = await fixture();
  await s.offices();
  const kind = "development";
  const daily = { company: "Webb Leads", date: "2026-11-03" };
  const unchanged = () => s.t.run(async ctx => ({
    prospects: await ctx.db.query("prospects").collect(),
    contacts: await ctx.db.query("outreachContacts").collect(),
    log: await ctx.db.query("prospectCalls").collect(),
  }));
  const before = await unchanged();
  const first = await s.tick(kind);
  expect(first).toMatchObject({ status: "success", count: 5 });
  expect(first?.summary).toContain("Below the morning refill threshold");
  const am = await s.t.mutation(internal.webbSales.dailyBrief, daily);
  const pm = await s.t.query(internal.webbSales.dailyCheck, daily);
  const today = await s.as.query(api.webbSales.workspace, { organizationId: s.organizationId });
  const d = await s.view();
  const names = d.queue.map(r => r.title);
  expect(names).toEqual(today.today.map(r => r.prospect.company));
  expect(names).toEqual(am.rows.map(r => r.company));
  expect(names).toEqual(pm.rows.map(r => r.company));
  expect(d.queue[0].draft).toContain("owner with Webb Leads");
  expect(d.queue[0].draft).toContain("Who handles renewals?");
  expect(d.queue[0].source).toBe("https://example.com/service");
  expect(d.queue[0].hold).toContain("9am");
  expect(await s.tick(kind)).toBeNull();
  const key = d.queue[0].key;
  await s.as.mutation(ops.review, { kind, key });
  expect(await s.run(kind)).toMatchObject({ count: 4 });
  expect(await unchanged()).toEqual(before);
  expect(await s.t.run(ctx => ctx.db.query("webbSalesDays").collect())).toHaveLength(1);
  vi.setSystemTime(morning + hour);
  expect((await s.view()).queue[0].hold).toBeUndefined();
  const office = today.today[1].prospect;
  await s.as.mutation(api.prospects.log, { organizationId: s.organizationId, id: office.id, outcome: "voicemail" });
  await s.t.run(ctx => ctx.db.patch(today.today[2].prospect.id, { status: "do_not_call" }));
  expect((await s.view()).queue.map(q => q.title)).toEqual(names.slice(3));
  expect(await s.run(kind)).toMatchObject({ count: 2 });
  expect((await s.view()).queue.map(q => q.title)).toEqual(names.slice(3));
  vi.setSystemTime(morning + day);
  expect((await s.as.query(ops.dashboard, { tick: morning })).queue).toEqual([]);
  expect(await s.tick(kind)).toMatchObject({ status: "success" });
  expect(await s.t.run(ctx => ctx.db.query("webbSalesDays").collect())).toHaveLength(2);
});

test("a previously saved empty assignment stays empty when offices are imported later", async () => {
  const s = await fixture();
  await s.as.mutation(api.webbSales.startToday, { organizationId: s.organizationId });
  await s.offices();
  expect(await s.run("development")).toMatchObject({ status: "success", count: 0 });
  expect((await s.view()).queue).toEqual([]);
});

test("a failed history scan records a safe error and does not stop another workflow", async () => {
  const s = await fixture();
  await s.t.run(async ctx => {
    for (let i = 0; i < 501; i++) {
      await ctx.db.insert("clients", { name: "Example", organizationId: s.organizationId, userId: s.userId,
        createdAt: ago(4), updatedAt: ago(4) });
    }
  });
  const failure = await s.tick("recovery");
  expect(failure).toMatchObject({ status: "error", count: 0 });
  expect(failure?.summary).toContain("500");
  expect(await s.tick("recovery")).toBeNull();
  expect(await s.tick("development")).toMatchObject({ status: "success" });
  expect((await s.view()).workflows[0].last).toEqual(failure);
});

test("the production readiness check verifies all schedules without writing any records or disclosing customer data", async () => {
  const s = await fixture();
  const check = () => s.t.query(internal.opsAutomations.readiness, {});
  vi.setSystemTime(morning - hour);
  expect(await check()).toEqual(workflows.map(kind => ({ kind, enabled: true, nextAt: ago(0) })));
  expect(await s.taskHistory()).toEqual([]);
  expect(await s.t.run(ctx => ctx.db.query("webbSalesDays").collect())).toEqual([]);
  await s.as.mutation(ops.configure, { kind: "recovery", enabled: false });
  await expect(check()).rejects.toThrow(/active schedule/);
  await s.t.run(ctx => ctx.db.patch(s.organizationId, { isActive: false }));
  await expect(check()).rejects.toThrow(/single active/);
});
