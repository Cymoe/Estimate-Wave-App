import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";

const owner = { company: "North", sender: "ops@north.test" };
const source = {
  ...owner, title: "Rental turns", county: "Midland",
  scout: { prompt: "Find rental managers", criteria: "Midland rental listings", offer: "Help between tenants" },
};
const registration = { ...owner, sourceTitle: source.title, target: 2, active: true };
const worker = internal.emailOutreach;
const weekly = api.scoutWeekly;
const monday = "2026-12-28";
const csv = (...names: string[]) => [
  "Prospect,Email,Subject,Body,Fit,Source",
  ...names.map(name => `${name},office@${name.toLowerCase()}.net,Repairs,Hello ${name},Midland rentals,https://${name.toLowerCase()}.net`),
].join("\n");

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(monday + "T14:00:00Z"), toFake: ["Date"] });
});
afterEach(() => { vi.useRealTimers(); });

async function fixture(initial = ["Acorn"]) {
  const t = setup();
  const { as, userId, organizationId } = await signUp(t, "admin@north.test");
  const mailboxId = await t.run(async ctx => {
    const now = new Date().toISOString();
    await ctx.db.patch(organizationId, { name: owner.company, toolsUnlockedAt: now });
    return ctx.db.insert("mailboxes", {
      organizationId, userId, email: owner.sender, refreshTokenEnc: "mock", connectedAt: now, dailyCap: 5,
    });
  });
  await t.mutation(worker.createResearchList, { ...source, csv: csv(...initial) });
  const [list] = await as.query(api.outreach.lists, { organizationId });
  const status = () => as.query(weekly.status, { organizationId });
  const due = () => t.query(worker.weeklyDue, owner);
  const register = () => t.mutation(worker.registerWeekly, registration);
  const request = async () => {
    const result = await due();
    if (!result.due) throw new Error("Expected a due search");
    const { title, county, scout, weekly } = result;
    return { ...owner, title, county, scout, weekly, csv: csv("Birch", "Cedar") };
  };
  return { t, as, organizationId, mailboxId, sourceId: list.id, status, due, register, request };
}

test("a saved search alone cannot activate a worker, and another company cannot control it", async () => {
  const { t, as, organizationId, sourceId, status, register } = await fixture();
  const other = await signUp(t, "other@south.test");
  expect(await status()).toBeNull();
  const args = { organizationId, sourceId, target: 2, active: true, revision: 0 };
  await expect(as.mutation(weekly.configure, args)).rejects.toThrow();
  for (const patch of [{ company: "South" }, { sourceTitle: "Missing" }, { target: 26 }]) {
    await expect(t.mutation(worker.registerWeekly, { ...registration, ...patch })).rejects.toThrow();
  }
  expect(await register()).toEqual({ registered: true });
  const saved = (await status())!;
  expect(saved).toMatchObject({ active: true, sourceId, target: 2, runs: [] });
  await register();
  expect(await status()).toEqual(saved);
  await expect(other.as.mutation(weekly.configure, { ...args, active: false, revision: saved.revision })).rejects.toThrow();
  await expect(other.as.query(weekly.status, { organizationId })).rejects.toThrow();
  await as.mutation(weekly.configure, { ...args, active: false, revision: saved.revision });
  const paused = (await status())!;
  await expect(register()).rejects.toThrow();
  const foreignId = await t.run(ctx => ctx.db.insert("outreachLists", {
    organizationId: other.organizationId, createdBy: other.userId, createdAt: new Date().toISOString(),
    definition: { county: "Midland", who: "custom" }, title: "Foreign", rowCount: 0, done: 0, truncated: false,
  }));
  for (const patch of [{ sourceId: foreignId }, { target: 0 }, { target: 1.5 }, { target: 26 }]) {
    await expect(as.mutation(weekly.configure, { ...args, revision: paused.revision, ...patch })).rejects.toThrow();
  }
  expect(await status()).toEqual(paused);
});

test("a second manual list can still add a different recipient at the same business", async () => {
  const { t, register, status } = await fixture();
  await register();
  const manual = { ...source, title: "Additional contacts", csv: csv("Acorn").replace("office@", "leasing@") };
  expect((await t.mutation(worker.createResearchList, manual)).state).toBe("created");
  expect(await t.query(worker.verifyResearchList, manual)).toEqual({ members: 1, drafts: 1, scheduled: 0 });
  expect((await status())?.runs).toEqual([]);
});

test.each([
  ["2027-03-15", "2027-03-15T05:00:00Z"], // Central daylight time
  ["2027-11-08", "2027-11-08T06:00:00Z"], // Central standard time
])("only local Monday is eligible after the clock change on %s", async (date, start) => {
  const { register, due, status } = await fixture();
  vi.setSystemTime(Date.parse(start) - 1);
  await register();
  expect((await due()).due).toBe(false);
  expect((await status())?.nextDate).toBe(date);
  vi.setSystemTime(Date.parse(start));
  expect(await due()).toMatchObject({ due: true, weekly: { date } });
  vi.setSystemTime(Date.parse(start) + 86_400_000 - 1);
  expect((await due()).due).toBe(true);
  vi.setSystemTime(Date.parse(start) + 86_400_000);
  expect((await due()).due).toBe(false);
});

test("a pause cancels in-flight work and resuming cannot revive a stale request", async () => {
  const { t, as, organizationId, sourceId, register, status, due, request } = await fixture();
  await register();
  const input = await request();
  const pause = { organizationId, sourceId, target: 2, active: false, revision: input.weekly.revision };
  await as.mutation(weekly.configure, pause);
  expect((await due()).due).toBe(false);
  await expect(t.mutation(worker.createWeeklyResearchList, input)).rejects.toThrow();
  await expect(t.mutation(worker.emptyWeekly, { ...owner, weekly: input.weekly })).rejects.toThrow();
  await expect(as.mutation(weekly.configure, { ...pause, active: true })).rejects.toThrow();
  await as.mutation(weekly.configure, { ...pause, active: true, revision: (await status())!.revision });
  await expect(t.mutation(worker.createWeeklyResearchList, input)).rejects.toThrow();
  expect((await status())?.runs).toEqual([]);
});

test("a weekly save checks the live mailbox and source again", async () => {
  const { t, sourceId, mailboxId, register, request } = await fixture();
  await register();
  const input = await request();
  await t.run(ctx => ctx.db.patch(sourceId, { archivedAt: new Date().toISOString() }));
  await expect(t.mutation(worker.createWeeklyResearchList, input)).rejects.toThrow();
  await t.run(async ctx => {
    await ctx.db.patch(sourceId, { archivedAt: undefined });
    await ctx.db.patch(mailboxId, { revokedAt: new Date().toISOString() });
  });
  await expect(t.mutation(worker.createWeeklyResearchList, input)).rejects.toThrow();
});

test("reconnecting the same Gmail keeps the weekly search going, and another Gmail stops it", async () => {
  const { t, as, organizationId, mailboxId, sourceId, status, due, register, request } = await fixture();
  await register();
  const before = (await status())!;
  const connect = (email: string) => t.run(async ctx => {
    const { userId, refreshTokenEnc, dailyCap, connectedAt } = (await ctx.db.get(mailboxId))!;
    return ctx.db.insert("mailboxes", { organizationId, userId, email, refreshTokenEnc, dailyCap, connectedAt });
  });
  await as.mutation(api.emailOutreach.disconnect, { organizationId });
  expect((await status())!.issue).toBeTruthy();
  await expect(due()).rejects.toThrow();
  const again = await connect(owner.sender);
  expect(await status()).toEqual(before);
  await register();
  expect(await status()).toEqual(before);
  const input = await request();
  expect(await t.mutation(worker.createWeeklyResearchList, input)).toMatchObject({ state: "created" });
  // It can also be paused and resumed from Scout afterwards.
  const change = { organizationId, sourceId, target: 2 };
  await as.mutation(weekly.configure, { ...change, active: false, revision: before.revision });
  await as.mutation(weekly.configure, { ...change, active: true, revision: before.revision + 1 });
  expect((await status())!.issue).toBeUndefined();

  await t.run(ctx => ctx.db.patch(again, { revokedAt: new Date().toISOString() }));
  await connect("other@north.test");
  expect((await status())!.issue).toBeTruthy();
  await expect(t.query(worker.weeklyDue, { ...owner, sender: "other@north.test" })).rejects.toThrow();
});

test("after a new company name or Gmail the owner sees what changed, and turning it back on uses today's", async () => {
  const { t, as, organizationId, mailboxId, sourceId, status, due, register } = await fixture();
  await register();
  const change = { organizationId, sourceId, target: 2 };
  const restart = async () => {
    await as.mutation(weekly.configure, { ...change, active: false, revision: (await status())!.revision });
    const paused = (await status())!;
    expect(paused.issue).toBeUndefined();
    await as.mutation(weekly.configure, { ...change, active: true, revision: paused.revision });
    const on = (await status())!;
    expect(on.issue).toBeUndefined();
    expect(on.nextDate).toBeTruthy();
  };

  await t.run(ctx => ctx.db.patch(organizationId, { name: "North Homes" }));
  const renamed = (await status())!;
  expect(renamed.issue).toContain("called North.");
  expect(renamed.nextDate).toBeUndefined();
  await expect(t.query(worker.weeklyDue, { ...owner, company: "North Homes" })).rejects.toThrow();
  await restart();
  expect(await t.query(worker.weeklyDue, { ...owner, company: "North Homes" })).toMatchObject({ due: true });
  await expect(due()).rejects.toThrow();

  await t.run(async ctx => {
    await ctx.db.patch(mailboxId, { email: owner.sender, revokedAt: new Date().toISOString() });
    const { userId, refreshTokenEnc, dailyCap, connectedAt } = (await ctx.db.get(mailboxId))!;
    await ctx.db.insert("mailboxes", { organizationId, userId, email: "new@north.test", refreshTokenEnc, dailyCap, connectedAt });
  });
  expect((await status())!.issue).toContain(`${owner.sender}, and new@north.test is connected now`);
  await restart();
  expect(await t.query(worker.weeklyDue, { sender: "new@north.test", company: "North Homes" })).toMatchObject({ due: true });

  // Gmail from another login, or none at all, can't be taken over.
  const other = await signUp(t, "other@south.test");
  await t.run(async ctx => {
    for (const box of await ctx.db.query("mailboxes").collect()) await ctx.db.patch(box._id, { userId: other.userId });
  });
  const stuck = (await status())!;
  expect(stuck.issue).toContain("different login");
  await as.mutation(weekly.configure, { ...change, active: false, revision: stuck.revision });
  await expect(as.mutation(weekly.configure, { ...change, active: true, revision: stuck.revision + 1 })).rejects.toThrow();
});

test("ordinary members cannot change the search or complete a run after admin access is lost", async () => {
  const { t, as, organizationId, sourceId, register, request } = await fixture();
  await register();
  const input = await request();
  await t.run(async ctx => {
    const membership = await ctx.db.query("memberships").unique();
    await ctx.db.patch(membership!._id, { role: "member" });
  });
  await expect(as.mutation(weekly.configure, {
    organizationId, sourceId, target: 2, active: false, revision: input.weekly.revision,
  })).rejects.toThrow();
  await expect(t.mutation(worker.createWeeklyResearchList, input)).rejects.toThrow();
  await expect(t.mutation(worker.emptyWeekly, { ...owner, weekly: input.weekly })).rejects.toThrow();
});

test("a mismatched brief, over-limit batch, missing source, existing or opted-out contact blocks the whole save", async () => {
  const { t, organizationId, register, request, status } = await fixture();
  await register();
  const input = await request();
  await t.run(ctx => ctx.db.insert("emailOptOuts", {
    organizationId, email: "office@pine.net", at: new Date().toISOString(), how: "reply",
  }));
  for (const patch of [
    { title: "Other" }, { county: "Other" }, { scout: { ...source.scout, offer: "Different" } },
    { weekly: { ...input.weekly, date: "2026-12-21" } }, { csv: csv("Birch", "Cedar", "Elm") },
    { csv: input.csv.replace("https://cedar.net", "") }, { csv: csv("Birch", "Birch") },
    { csv: csv("Birch", "Acorn") }, { csv: csv("Birch", "Pine") },
    { csv: input.csv.replace("Cedar,", "ACORN LLC,") }, // Same business with a new domain.
    { csv: input.csv.replace("office@cedar.net", "leasing@acorn.net") }, // Same operator with a new name.
  ]) {
    await expect(t.mutation(worker.createWeeklyResearchList, { ...input, ...patch })).rejects.toThrow();
  }
  expect((await status())?.runs).toEqual([]);
  expect(await t.run(ctx => ctx.db.query("outreachEmails").collect())).toHaveLength(1);
  expect(await t.run(ctx => ctx.db.query("outreachLists").collect())).toHaveLength(1);
});

test("Gmail aliases cannot bypass history or opt-outs, while different people may use Gmail", async () => {
  const { t, organizationId, register, request } = await fixture();
  await t.mutation(worker.createResearchList, {
    ...source, title: "Past research", csv: csv("Spruce").replace("office@spruce.net", "sprucehomes@gmail.com"),
  });
  await t.run(ctx => ctx.db.insert("emailOptOuts", {
    organizationId, email: "pinehomes@gmail.com", at: new Date().toISOString(), how: "reply",
  }));
  await register();
  const input = await request();
  const addresses = (second: string) => ({
    ...input,
    csv: input.csv.replace("office@birch.net", "birchhomes@gmail.com").replace("office@cedar.net", second),
  });
  for (const alias of ["spruce.homes+leasing@gmail.com", "pine.homes+turns@gmail.com", "birch.homes+leasing@gmail.com"]) {
    await expect(t.mutation(worker.createWeeklyResearchList, addresses(alias))).rejects.toThrow();
  }
  expect((await t.mutation(worker.createWeeklyResearchList, addresses("cedarhomes@gmail.com"))).state).toBe("created");
});

test("one verified review batch per week, with no scheduled messages or follow-ups", async () => {
  const { t, register, due, status, request } = await fixture();
  await register();
  expect(await due()).toMatchObject({ due: true, target: 2, scout: source.scout, exclude: ["Acorn"] });
  const input = await request();
  expect((await t.mutation(worker.createWeeklyResearchList, input)).state).toBe("created");
  expect((await t.mutation(worker.createWeeklyResearchList, input)).state).toBe("existing");
  expect(await t.query(worker.verifyWeeklyResearchList, input)).toEqual({ members: 2, drafts: 2, scheduled: 0 });
  await expect(t.mutation(worker.createWeeklyResearchList, { ...input, csv: csv("Elm") })).rejects.toThrow();
  await expect(t.mutation(worker.emptyWeekly, { ...owner, weekly: input.weekly })).rejects.toThrow();
  expect((await due()).due).toBe(false);
  expect(await status()).toMatchObject({
    nextDate: "2027-01-04", runs: [{ count: 2, date: monday, title: input.title, listId: expect.any(String) }],
  });
  const messages = await t.run(ctx => ctx.db.query("outreachEmails").collect());
  expect(messages).toHaveLength(3);
  for (const email of messages) {
    expect(email.status).toBe("draft");
    expect(email.sendAt).toBeUndefined();
    expect(email.sentAt).toBeUndefined();
  }
  for (const batch of await t.run(ctx => ctx.db.query("emailCampaigns").collect())) {
    expect(batch).toMatchObject({ status: "review", followUps: [] });
    expect(batch.approvedAt).toBeUndefined();
  }
  vi.setSystemTime(Date.parse("2027-01-04T14:00:00Z"));
  expect(await due()).toMatchObject({ due: true, exclude: expect.arrayContaining(["Acorn", "Birch", "Cedar"]) });
});

test("a 25-prospect week excludes both earlier 25-prospect batches and retries without extra drafts", async () => {
  const names = (prefix: string) => Array.from({ length: 25 }, (_, index) => prefix + index);
  const first = names("Spruce");
  const second = names("Aspen");
  const next = names("Rowan");
  const { t, due, request } = await fixture(first);
  const sourceTitle = "More rental turns";
  await t.mutation(worker.createResearchList, { ...source, title: sourceTitle, csv: csv(...second) });
  await t.mutation(worker.registerWeekly, { ...registration, sourceTitle, target: 25 });
  const result = await due();
  if (!result.due) throw new Error("Expected a due search");
  expect(result.target).toBe(25);
  expect(result.exclude.slice().sort()).toEqual([...first, ...second].sort());
  const input = { ...await request(), csv: csv(...next) };
  for (const duplicate of [first[0], second[24]]) {
    await expect(t.mutation(worker.createWeeklyResearchList, {
      ...input, csv: csv(...next.slice(1), duplicate),
    })).rejects.toThrow();
  }
  expect((await t.mutation(worker.createWeeklyResearchList, input)).state).toBe("created");
  expect((await t.mutation(worker.createWeeklyResearchList, input)).state).toBe("existing");
  expect(await t.query(worker.verifyWeeklyResearchList, input)).toEqual({ members: 25, drafts: 25, scheduled: 0 });
  const messages = await t.run(ctx => ctx.db.query("outreachEmails").collect());
  expect(messages).toHaveLength(75);
  expect(messages.every(m => m.status === "draft" && !m.sendAt && !m.sentAt)).toBe(true);
});

test("no qualified results closes only this Monday without an empty campaign", async () => {
  const { t, register, request, status, due } = await fixture();
  await register();
  const input = await request();
  const empty = { ...owner, weekly: input.weekly };
  expect(await t.mutation(worker.emptyWeekly, empty)).toEqual({ empty: true });
  expect((await due()).due).toBe(false);
  expect(await status()).toMatchObject({ nextDate: "2027-01-04", runs: [{ count: 0, date: monday }] });
  await expect(t.mutation(worker.createWeeklyResearchList, input)).rejects.toThrow();
  expect(await t.run(ctx => ctx.db.query("emailCampaigns").collect())).toHaveLength(1);
  vi.setSystemTime(Date.parse("2027-01-04T14:00:00Z"));
  expect((await due()).due).toBe(true);
});

test("switching saved searches after a completed Monday waits until the following week", async () => {
  const { t, as, organizationId, sourceId, register, status, due, request } = await fixture();
  await register();
  await t.mutation(worker.createWeeklyResearchList, await request());
  const title = "Apartment turns";
  const scout = { ...source.scout, prompt: "Find apartment managers" };
  await t.mutation(worker.createResearchList, { ...source, title, scout, csv: csv("Willow") });
  const second = (await as.query(api.outreach.lists, { organizationId })).find(list => list.title === title)!;
  await as.mutation(weekly.configure, {
    organizationId, sourceId, active: false, revision: (await status())!.revision, target: 2,
  });
  await as.mutation(weekly.configure, {
    organizationId, sourceId: second.id, active: true, revision: (await status())!.revision, target: 1,
  });
  expect((await due()).due).toBe(false);
  expect((await status())?.nextDate).toBe("2027-01-04");
  vi.setSystemTime(Date.parse("2027-01-04T14:00:00Z"));
  expect(await due()).toMatchObject({ due: true, scout, target: 1 });
});

test("a Monday afternoon signup waits until next Monday and reports a missed run", async () => {
  const { register, due, status } = await fixture();
  vi.setSystemTime(Date.parse("2026-12-28T22:00:00Z"));
  await register();
  expect((await due()).due).toBe(false);
  expect((await status())?.nextDate).toBe("2027-01-04");
  vi.setSystemTime(Date.parse("2026-12-29T22:00:00Z"));
  expect((await status())?.issue).toBeUndefined();
  vi.setSystemTime(Date.parse("2027-01-05T14:00:00Z"));
  expect((await status())?.issue).toContain("No result");
  expect((await due()).due).toBe(false);
});

test("a second manual list remains independent of weekly business deduplication", async () => {
  const { t, register, status } = await fixture();
  await register();
  const second = { ...source, title: "Individual research", csv: csv("Other").replace("office@other.net", "second@acorn.net") };
  expect((await t.mutation(worker.createResearchList, second)).state).toBe("created");
  expect(await t.query(worker.verifyResearchList, second)).toEqual({ members: 1, drafts: 1, scheduled: 0 });
  expect((await status())?.runs).toEqual([]);
});
