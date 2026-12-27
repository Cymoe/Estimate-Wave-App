import { expect, test } from "vitest";
import type { Doc } from "./_generated/dataModel";
import { reactivationCandidates, recoveryCandidates } from "./lib/automationCandidates";
import { setup, signUp } from "./test.setup";

// The third calendar day crosses the spring change in Chicago.
const now = Date.parse("2026-03-10T13:00:00Z"); // Tue 8am
const DAY = 86_400_000;
const ago = (days: number) => new Date(now - days * DAY).toISOString();

async function start() {
  const t = setup();
  const { organizationId, userId } = await signUp(t, "owner@webb.example", { role: "super_admin" });
  const owner = { organizationId, userId };
  const clientId = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { name: "Webb Leads" });
    return ctx.db.insert("clients", {
      ...owner, name: "Riley Gomez", companyName: "Example Mechanical", email: " Office@Example.Test ",
      phone: "(432) 555-0100", createdAt: ago(150), updatedAt: ago(150),
    });
  });
  const linked = { ...owner, clientId, createdAt: ago(140), updatedAt: ago(120) };
  const estimate = (age: number, fields: Partial<Doc<"estimates">> = {}) => t.run(ctx => ctx.db.insert("estimates", {
    ...linked, issueDate: ago(age).slice(0, 10), estimateNumber: "E-123", status: "sent", subtotal: 12500,
    totalAmount: 12500, items: [], taxRate: 0, taxAmount: 0, sentAt: ago(age), updatedAt: ago(age), ...fields,
  }));
  const recover = (when = now, days = [3, 7, 14, 30]) => t.run(ctx => recoveryCandidates(ctx, organizationId, when, days));
  const reactivate = (threshold = 90) => t.run(ctx => reactivationCandidates(ctx, organizationId, now, threshold));
  return { ...linked, t, linked, estimate, recover, reactivate };
}

test("one current milestone for the latest estimate, no day stacking or invented activity", async () => {
  const s = await start();
  await s.estimate(8, { estimateNumber: "Older" });
  const id = await s.estimate(2, { status: "opened", sentAt: "2026-03-07T14:00:00Z" });
  expect(await s.recover(now - DAY)).toEqual([]);
  const first = await s.recover();
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({
    title: "Example Mechanical", contact: "Riley Gomez", email: "office@example.test", phone: "4325550100",
    source: "Estimate E-123", reason: expect.stringMatching(/\$12,500.*Day 3/), hold: expect.stringMatching(/Central/),
    draft: expect.stringMatching(/Riley.*Webb Leads.*E-123/),
  });
  expect((await s.recover(now + DAY))[0].key).toBe(first[0].key);
  expect((await s.recover(now + 4 * DAY))[0].key).not.toBe(first[0].key);
  expect(await s.recover(now + 28 * DAY)).toEqual([]);
  await s.t.run(ctx => ctx.db.patch(id, { status: "accepted", signedAt: ago(0) }));
  expect(await s.recover()).toEqual([]);
  expect(await s.t.run(ctx => ctx.db.query("activityLogs").collect())).toEqual([]);
  expect(await s.t.run(ctx => ctx.db.query("prospectCalls").collect())).toEqual([]);
});

test("custom days and opt-outs apply immediately, including signed, expired and paused estimates", async () => {
  const s = await start();
  const id = await s.estimate(2);
  expect(await s.recover()).toEqual([]);
  expect(await s.recover(now, [2, 5])).toHaveLength(1);
  for (const patch of [
    { status: "rejected" }, { status: "draft" }, { status: "expired" }, { expiryDate: "2026-03-09" },
    { remindersOff: true }, { approvedAt: ago(1) }, { signedAt: ago(1) }, { sentAt: undefined },
  ] as const) {
    const before = (await s.t.run(ctx => ctx.db.get(id)))!;
    await s.t.run(ctx => ctx.db.patch(id, patch));
    expect(await s.recover(now, [2, 5])).toEqual([]);
    await s.t.run(ctx => ctx.db.replace(id, before));
  }
});

test("a reminder due later today or already sent at this milestone excludes a duplicate prompt", async () => {
  const s = await start();
  const id = await s.estimate(3, { shareToken: "private", sentAt: "2026-03-07T20:00:00Z" });
  expect(await s.recover()).toEqual([]);
  await s.t.run(ctx => ctx.db.patch(id, { remindersSent: 1, lastReminderAt: ago(0) }));
  expect(await s.recover(now + DAY)).toEqual([]);
  await s.t.run(ctx => ctx.db.patch(id, { remindersSent: 2, lastReminderAt: new Date(now + 3 * DAY).toISOString() }));
  expect(await s.recover(now + 4 * DAY)).toHaveLength(1);
});

test("an old address book entry is insufficient. Completed work and latest activity determine eligibility", async () => {
  const s = await start();
  expect(await s.reactivate()).toEqual([]);
  const project = await s.t.run(ctx => ctx.db.insert("projects", {
    ...s.linked, name: "Service agreement", status: "completed", updatedAt: ago(90),
  }));
  expect(await s.reactivate(91)).toEqual([]);
  const first = await s.reactivate();
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ source: "Completed project", reason: expect.stringMatching(/^90 days/) });
  await s.t.run(ctx => ctx.db.patch(s.clientId, { language: "es" }));
  expect((await s.reactivate())[0]).toMatchObject({ key: first[0].key, draft: expect.stringMatching(/^Hola Riley/) });
  const lead = await s.t.run(ctx => ctx.db.insert("leads", {
    ...s.linked, clientId: undefined, email: "office@example.test", name: "Riley", status: "contacted", lastContactAt: ago(1),
  }));
  expect(await s.reactivate()).toEqual([]);
  await s.t.run(ctx => ctx.db.delete(lead));
  await s.t.run(ctx => ctx.db.patch(project, { status: "in_progress" }));
  expect(await s.reactivate()).toEqual([]);
  await s.t.run(ctx => ctx.db.patch(project, { status: "completed" }));
  await s.estimate(7);
  expect(await s.reactivate()).toEqual([]);
  expect(await s.recover()).toHaveLength(1);
});

test("won leads and accepted estimates count, samples and later declines do not", async () => {
  const s = await start();
  const lead = await s.t.run(ctx => ctx.db.insert("leads", { ...s.linked, name: "Riley", status: "won", isSample: true }));
  expect(await s.reactivate()).toEqual([]);
  await s.t.run(ctx => ctx.db.patch(lead, { isSample: false }));
  expect((await s.reactivate())[0].source).toBe("Won lead");
  await s.estimate(105, { status: "accepted", approvedAt: ago(103) });
  expect((await s.reactivate())[0].source).toBe("Accepted estimate");
  await s.estimate(99, { status: "rejected" });
  expect(await s.reactivate()).toEqual([]);
});

test("suppressions and cross-account links prevent contact leakage", async () => {
  const s = await start();
  const other = await signUp(s.t, "other@tenant.example");
  await s.estimate(7, { organizationId: other.organizationId });
  expect(await s.recover()).toEqual([]);
  await s.estimate(7);
  const optOut = await s.t.run(ctx => ctx.db.insert("emailOptOuts", {
    organizationId: other.organizationId, email: "office@example.test", how: "unsubscribe", at: ago(5),
  }));
  expect(await s.recover()).toHaveLength(1);
  await s.t.run(ctx => ctx.db.patch(optOut, { organizationId: s.organizationId }));
  expect(await s.recover()).toEqual([]);
  await s.t.run(ctx => ctx.db.delete(optOut));
  const stop = await s.t.run(ctx => ctx.db.insert("leadOptOuts", { phone: "+14325550100", at: ago(5) }));
  expect(await s.recover()).toEqual([]);
  await s.t.run(ctx => ctx.db.delete(stop));
  const dnc = await s.t.run(ctx => ctx.db.insert("doNotCall", { phone: "4325550100", list: "asked", addedAt: ago(1) }));
  expect(await s.recover()).toEqual([]);
  await s.t.run(ctx => ctx.db.delete(dnc));
  await s.t.run(ctx => ctx.db.insert("prospects", {
    organizationId: s.organizationId, company: "Example Mechanical", importId: "a", trade: "commercial hvac",
    phone: "4325550100", status: "not_interested", place: 0, createdBy: s.userId, createdAt: ago(5), updatedAt: ago(1),
  }));
  expect(await s.recover()).toEqual([]);
});

test("duplicate client contacts and an incomplete scan never produce a recommendation", async () => {
  const s = await start();
  await s.estimate(7);
  await s.t.run(ctx => ctx.db.insert("clients", {
    organizationId: s.organizationId, userId: s.userId, name: "Another record", phone: "+1 432-555-0100",
    createdAt: ago(7), updatedAt: ago(7),
  }));
  expect(await s.recover()).toEqual([]);
  await s.t.run(async ctx => {
    for (let i = 0; i < 499; i++) {
      await ctx.db.insert("clients", {
        organizationId: s.organizationId, userId: s.userId, name: "Example " + i,
        createdAt: ago(7), updatedAt: ago(7),
      });
    }
  });
  await expect(s.recover()).rejects.toThrow(/Over 500 records/);
  await expect(s.reactivate()).rejects.toThrow(/Over 500 records/);
});

test("a date-only project end counts on the correct Central day", async () => {
  const s = await start();
  await s.t.run(ctx => ctx.db.insert("projects", {
    ...s.linked, name: "Service", status: "completed", endDate: "2025-12-11",
  }));
  expect(await s.reactivate(90)).toEqual([]);
  expect(await s.reactivate(89)).toHaveLength(1);
});
