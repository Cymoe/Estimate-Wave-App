import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FunctionArgs } from "convex/server";
import { api, internal } from "./_generated/api";
import { enabledFor } from "./lib/inboxAccess";
import { beforeReply, recordIncoming } from "./lib/inboxEvents";
import { setup, signUp } from "./test.setup";

const phone = "+14325550123";
const when = "2025-01-10T18:00:00.000Z";
const due = "2098-02-04";
type Edit = FunctionArgs<typeof api.inbox.manage>["edit"];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("A review must never contact a provider");
    }),
  );
  vi.stubEnv("REPLY_DOMAIN", "");
  vi.stubEnv("OUTREACH_INBOX_NUMBER", "");
});
afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(requests).toBe(0);
});

async function fixture() {
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "admin@example.test", { role: "super_admin" });
  const staff = await signUp(t, "staff@example.test", { role: "staff" });
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  const org = { organizationId };
  const book = { ...org, cursor: null, day: "2026-01-10" };
  const ids = await t.run(async ({ db }) => {
    const settings = { name: "Identical names", toolsUnlockedAt: when };
    await db.patch(organizationId, settings);
    await db.patch(staff.organizationId, settings);
    await db.insert("memberships", { ...org, userId: staff.userId, role: "admin", createdAt: when });
    const list = {
      title: "Research",
      definition: { county: "Midland", who: "custom" as const },
      rowCount: 1,
      done: 0,
      createdBy: userId,
      truncated: false,
      createdAt: when,
    };
    const listId = await db.insert("outreachLists", { ...org, ...list });
    const foreignList = await db.insert("outreachLists", { organizationId: staff.organizationId, ...list });
    const base = {
      name: "Office",
      key: "test",
      mailing: {},
      properties: 0,
      totalValueCents: 0,
      why: "Fixture",
      status: "new" as const,
      createdAt: when,
      phones: [{ number: "(432) 555-0123", type: "mobile" as const, source: "test" }],
    };
    const contactId = await db.insert("outreachContacts", { ...org, ...base, kinds: ["custom"], listIds: [listId] });
    const foreignContact = await db.insert("outreachContacts", {
      organizationId: staff.organizationId,
      ...base,
      kinds: ["custom"],
      listIds: [foreignList],
    });
    await db.insert("outreachMembers", { ...org, contactId, listId });
    return { contactId, listId, foreignList, foreignContact };
  });
  const page = () => as.query(api.inbox.page, { ...book, listId: ids.listId });
  const thread = async () => (await page()).rows[0];
  const manage = (revision: number, edit: Edit) => as.mutation(api.inbox.manage, { ...org, contactId: ids.contactId, revision, edit });
  const overview = () => as.query(api.inbox.overview, org);
  return { t, as, staff, userId, organizationId, org, book, page, thread, manage, overview, ...ids };
}

test("only the configured active company and its platform owner have access, including direct API calls", { timeout: 30000 }, async () => {
  const { as, t, org, book, staff, userId, contactId, foreignList, foreignContact, page, overview, manage } = await fixture();
  expect(await as.query(api.inbox.available, org)).toBe(true);
  expect(await as.query(api.inbox.available, { organizationId: staff.organizationId })).toBe(false);
  const edit = { kind: "pause" } as const;
  await expect(staff.as.query(api.inbox.available, org)).rejects.toThrow();
  await expect(staff.as.query(api.inbox.overview, org)).rejects.toThrow();
  await expect(staff.as.query(api.inbox.page, book)).rejects.toThrow();
  await expect(staff.as.mutation(api.inbox.manage, { ...org, contactId, revision: 0, edit })).rejects.toThrow();
  await expect(as.query(api.inbox.page, { ...book, organizationId: staff.organizationId })).rejects.toThrow();
  await expect(as.query(api.inbox.page, { ...book, listId: foreignList })).rejects.toThrow();
  await expect(as.mutation(api.inbox.manage, { ...org, contactId: foreignContact, revision: 0, edit })).rejects.toThrow();
  await expect(t.query(api.inbox.page, book)).rejects.toThrow();
  const assistant = t.withIdentity({ issuer: "fieldquote-assistant", subject: userId + "|assistant:other" });
  await expect(assistant.query(api.inbox.page, book)).rejects.toThrow(/unavailable/);
  await t.run((ctx) => ctx.db.patch(org.organizationId, { isActive: false }));
  await expect(page()).rejects.toThrow();
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", "");
  expect(await as.query(api.inbox.available, org)).toBe(false);
  await expect(page()).rejects.toThrow();
  await expect(overview()).rejects.toThrow();
  await expect(manage(0, edit)).rejects.toThrow();
  expect(await t.run((ctx) => ctx.db.query("inboxPlans").collect())).toEqual([]);
});

test("draft review, notes, calls and reminders touch only the inbox and never queue delivery", async () => {
  const { t, page, thread, manage, overview, org, contactId, userId } = await fixture();
  const snapshot = () =>
    t.run(async ({ db }) => ({
      contact: await db.get(contactId),
      campaign: await db.query("emailCampaigns").collect(),
      email: await db.query("outreachEmails").collect(),
      texts: await db.query("ownerTexts").collect(),
      calls: await db.query("prospectCalls").collect(),
      jobs: await db.system.query("_scheduled_functions").collect(),
    }));
  await t.run(async ({ db }) => {
    const campaignId = await db.insert("emailCampaigns", {
      ...org,
      createdBy: userId,
      createdAt: when,
      followUps: [],
      status: "review",
      imported: true,
    });
    await db.insert("outreachEmails", {
      ...org,
      contactId,
      campaignId,
      step: 0,
      to: "someone@example.test",
      subject: "Vendor requirements",
      body: "Saved research draft",
      replyToken: "secret-reply-token",
      status: "draft",
    });
    await db.insert("mailboxes", {
      ...org,
      userId,
      email: "us@example.test",
      dailyCap: 5,
      connectedAt: when,
      refreshTokenEnc: "secret-mail-token",
    });
  });
  const before = await snapshot();
  expect(await overview()).toMatchObject({ unmatched: [], capture: false, mailbox: "us@example.test" });
  expect((await overview()).number).toBeUndefined();
  expect(JSON.stringify([await page(), await overview()])).not.toContain("secret-");
  expect(await thread()).toMatchObject({ revision: 0, events: [{ draft: true, body: "Saved research draft" }], plan: { state: "review" } });
  await manage(0, { kind: "draft", channel: "email", body: "A separate idea" });
  await expect(manage(0, { kind: "pause" })).rejects.toThrow(/changed/);
  await manage(1, { kind: "draft", channel: "text", body: "Internal draft" });
  await manage(2, { kind: "log", channel: "call", status: "Voicemail", body: "Asked for information" });
  expect((await thread()).plan).toMatchObject({ state: "planned", title: "Review a callback" });
  await manage(3, { kind: "remind", due, task: "Check for a reply" });
  await manage(4, { kind: "log", channel: "note", status: "Note", body: "Track the next step" });
  expect((await thread()).plan).toMatchObject({ state: "planned", due, title: "Check for a reply" });
  await manage(5, { kind: "pause" });
  expect((await thread()).plan.state).toBe("paused");
  await manage(6, { kind: "resume" });
  expect((await thread()).plan.due).toBe(due);
  await manage(7, { kind: "complete" });
  expect((await thread()).plan.state).toBe("done");
  await manage(8, { kind: "reopen" });
  await manage(9, { kind: "log", channel: "email", status: "Received", body: "Can we see a quote?" });
  const row = await thread();
  expect(row).toMatchObject({ revision: 10, plan: { state: "review" } });
  expect(row.events.filter((e) => e.draft)).toHaveLength(3);
  expect(row.events.filter((e) => e.direction === "out" && !e.draft)).toEqual([expect.objectContaining({ status: "Voicemail" })]);
  expect(await snapshot()).toEqual(before);
});

test("malformed history and invalid reminders fail without changing the conversation", async () => {
  const { manage, thread } = await fixture();
  await expect(manage(0, { kind: "log", status: "Sent", channel: "call", body: "invalid" })).rejects.toThrow();
  await expect(manage(0, { kind: "draft", channel: "call", body: " " })).rejects.toThrow();
  await expect(manage(0, { kind: "draft", channel: "email", body: "x".repeat(4001) })).rejects.toThrow();
  await expect(manage(0, { kind: "remind", due: "2098-02-31", task: "Review" })).rejects.toThrow();
  await expect(manage(0, { kind: "remind", due: "2001-01-01", task: "Review" })).rejects.toThrow();
  expect(await thread()).toMatchObject({ revision: 0, events: [] });
});

test("recorded opt-outs block follow-up without changing other accounts or hiding history", async () => {
  const { t, manage, thread } = await fixture();
  await manage(0, { kind: "log", channel: "text", status: "Received", body: "Please stop" });
  expect((await thread()).plan.state).toBe("blocked");
  await expect(manage(1, { kind: "draft", channel: "text", body: "Should fail" })).rejects.toThrow();
  await expect(manage(1, { kind: "remind", due, task: "Should fail" })).rejects.toThrow();
  await expect(manage(1, { kind: "resume" })).rejects.toThrow();
  await manage(1, { kind: "log", channel: "note", status: "Note", body: "Documented opt-out" });
  expect((await thread()).events).toHaveLength(2);
  expect(await t.run((ctx) => ctx.db.query("doNotCall").collect())).toEqual([]);
});

test("one normalized match in this account receives the reply once, replacing the saved reminder", async () => {
  const { t, org, thread, manage, overview } = await fixture();
  await manage(0, { kind: "remind", due, task: "Check status" });
  const receive = () =>
    t.run((ctx) =>
      recordIncoming(ctx, {
        ...org,
        providerId: "one",
        channel: "text",
        phone,
        body: "How much would this cost?",
        status: "received",
        stop: false,
      }),
    );
  await receive();
  await receive();
  expect(await thread()).toMatchObject({
    revision: 2,
    plan: { state: "review" },
    events: [{ direction: "in", channel: "text", body: "How much would this cost?" }],
  });
  await expect(manage(1, { kind: "complete" })).rejects.toThrow(/changed/);
  expect((await overview()).unmatched).toEqual([]);
});

test("ambiguous inbound traffic stays unmatched until explicitly linked once by the owner, only in this account", async () => {
  const { t, staff, org, thread, manage, overview, as, book } = await fixture();
  const foreign = await t.run(async (ctx) => {
    await ctx.db.insert("outreachContacts", {
      ...org,
      key: "duplicate",
      name: "Second company",
      mailing: {},
      properties: 0,
      totalValueCents: 0,
      why: "Fixture",
      kinds: ["custom"],
      listIds: [],
      status: "new",
      createdAt: when,
      phones: [{ number: phone, type: "mobile", source: "csv" }],
    });
    const call = { ...org, providerId: "two", channel: "call" as const, phone, body: "Incoming call", status: "ringing", stop: false };
    await recordIncoming(ctx, call);
    return ctx.db.insert("inboxEvents", { ...call, organizationId: staff.organizationId, direction: "in", at: when, body: "Foreign call" });
  });
  expect((await thread()).events).toEqual([]);
  const queue = (await overview()).unmatched;
  expect(queue).toEqual([expect.objectContaining({ body: "Incoming call", channel: "call" })]);
  await expect(manage(0, { kind: "link", eventId: foreign })).rejects.toThrow();
  await manage(0, { kind: "link", eventId: queue[0].id });
  expect((await thread()).events).toMatchObject([{ channel: "call", direction: "in", body: "Incoming call" }]);
  expect((await overview()).unmatched).toEqual([]);
  await expect(manage(1, { kind: "link", eventId: queue[0].id })).rejects.toThrow();
  await t.run((ctx) =>
    recordIncoming(ctx, { ...org, providerId: "three", channel: "text", phone, body: "STOP", status: "received", stop: true }),
  );
  const all = await as.query(api.inbox.page, book);
  expect(all.rows).toHaveLength(2);
  expect(all.rows.every((r) => r.plan.state === "blocked")).toBe(true);
  expect((await overview()).unmatched).toMatchObject([{ stop: true }]);
});

test("only inbound requests and explicit opt-outs stop follow-up, never our own boilerplate or notes", async () => {
  const { manage, thread } = await fixture();
  await manage(0, {
    kind: "log",
    channel: "email",
    status: "Sent",
    body: "Introduction.\nIf you prefer, reply 'remove me from your list'.",
  });
  await manage(1, { kind: "log", channel: "note", status: "Note", body: "Do not call before the vendor meeting." });
  await manage(2, { kind: "draft", channel: "text", body: "STOP" });
  expect((await thread()).plan.state).toBe("planned");
  await manage(3, { kind: "log", channel: "call", status: "Do not contact", body: "" });
  expect((await thread()).plan.state).toBe("blocked");
});

test("replacing the captured reply keeps earlier words and reopens review in the pinned account only", async () => {
  const { t, manage, thread, contactId, foreignContact } = await fixture();
  await manage(0, { kind: "complete" });
  const earlier = { state: "replied" as const, at: when, replyText: "First request" };
  await t.run(async (ctx) => {
    for (const id of [contactId, foreignContact]) {
      await ctx.db.patch(id, { email: earlier });
      await beforeReply(ctx, (await ctx.db.get(id))!, "Second request");
      await ctx.db.patch(id, { email: { ...earlier, at: new Date().toISOString(), replyText: "Second request" } });
    }
  });
  const next = await thread();
  expect(next.events.map((e) => e.body)).toEqual(["First request", "Second request"]);
  expect(next.plan.state).toBe("review");
  expect(next.revision).toBe(2);
  expect(await t.run((ctx) => ctx.db.query("inboxEvents").collect())).toHaveLength(1);
});

test("sealed setup checks the saved list, visible drafts and owner without exposing contacts or changing the app", async () => {
  const { t, as, userId, organizationId, listId, contactId, staff, org } = await fixture();
  const company = "Identical names";
  const check = () => t.query(internal.inbox.reviewSetup, { company, listId });
  expect(await check()).toEqual({ blocked: "list" });
  const campaignId = await t.run(async ({ db }) => {
    const campaignId = await db.insert("emailCampaigns", {
      ...org, createdBy: userId, createdAt: when, followUps: [], status: "review", imported: true,
    });
    await db.patch(listId, { research: { campaignId, digest: "example" } });
    await db.insert("outreachEmails", {
      ...org, contactId, campaignId, step: 0, to: "private@example.test", subject: "Draft", body: "Review",
      replyToken: "fixture", status: "draft",
    });
    return campaignId;
  });
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", "");
  const valid = { organizationId, enabled: false, threads: 1, drafts: 1 };
  expect(await check()).toEqual(valid);
  expect(await as.query(api.inbox.available, org)).toBe(false);
  expect(await t.query(internal.inbox.reviewSetup, { company: "Different", listId })).toEqual({ blocked: "account" });
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", staff.organizationId);
  expect(await check()).toEqual({ blocked: "otherPin" });
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  expect(await check()).toEqual({ ...valid, enabled: true });
  expect(await as.query(api.inbox.available, { organizationId: staff.organizationId })).toBe(false);
  vi.stubEnv("OUTREACH_INBOX_FORWARD_TO", phone);
  expect(await check()).toEqual({ blocked: "line" });
  vi.stubEnv("OUTREACH_INBOX_FORWARD_TO", "");
  await t.run(({ db }) => db.patch(campaignId, { status: "sending" }));
  expect(await check()).toEqual({ blocked: "list" });
  await t.run(({ db }) => db.patch(organizationId, { isActive: false }));
  expect(await check()).toEqual({ blocked: "scope" });
});

test("a managed review requires the exact platform owner, private pin and their active mailbox, without granting phone access", async () => {
  const { t, as, staff, userId, foreignList, organizationId } = await fixture();
  const managed = { organizationId: staff.organizationId };
  const setupArgs = { company: "Identical names", listId: foreignList };
  const mailbox = await t.run(async ({ db }) => {
    const campaignId = await db.insert("emailCampaigns", {
      ...managed, createdBy: userId, createdAt: when, followUps: [], status: "review", imported: true,
    });
    await db.patch(foreignList, { research: { campaignId, digest: "example" } });
    return db.insert("mailboxes", {
      ...managed, userId: staff.userId, email: "mail@example.test", dailyCap: 5, connectedAt: when, refreshTokenEnc: "mock",
    });
  });
  const check = () => t.query(internal.inbox.reviewSetup, setupArgs);
  expect(await check()).toEqual({ blocked: "scope" });
  await t.run(({ db }) => db.patch(mailbox, { userId }));
  expect(await check()).toEqual({ blocked: "otherPin" });
  expect(await as.query(api.inbox.available, managed)).toBe(false);
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", managed.organizationId);
  expect(await as.query(api.inbox.available, managed)).toBe(true);
  expect(await as.query(api.inbox.available, { organizationId })).toBe(false);
  await expect(staff.as.query(api.inbox.overview, managed)).rejects.toThrow();
  expect(await t.run(ctx => enabledFor(ctx, managed.organizationId, true))).toBe(false);
  await t.run(({ db }) => db.patch(foreignList, { createdBy: staff.userId }));
  expect(await check()).toEqual({ blocked: "creator" });
  await t.run(({ db }) => db.patch(mailbox, { revokedAt: when }));
  await expect(as.query(api.inbox.overview, managed)).rejects.toThrow();
});
