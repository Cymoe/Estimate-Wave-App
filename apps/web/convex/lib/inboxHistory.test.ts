import { expect, test } from "vitest";
import { setup, signUp } from "../test.setup";
import { historicalEvents } from "./inboxHistory";

const phone = "4325550118";
const email = "facilities@example.test";
const day = (n: number) => new Date(Date.UTC(2026, 11, n, 16)).toISOString();

async function fixture() {
  const t = setup();
  const { as, userId, organizationId } = await signUp(t, "staff@example.test", { role: "staff" });
  const other = await signUp(t, "other@example.test");
  const ids = await t.run(async ({ db }) => {
    const contactId = await db.insert("outreachContacts", {
      organizationId,
      key: "business:" + phone,
      name: "Sample trades",
      status: "new",
      createdAt: day(1),
      properties: 0,
      totalValueCents: 0,
      mailing: {},
      why: "Fixture",
      kinds: ["custom"],
      listIds: [],
      phones: [{ number: phone, type: "landline", source: "csv" }],
      emails: [{ email, source: "csv" }],
    });
    const prospectId = await db.insert("prospects", {
      organizationId,
      contactId,
      importId: "test",
      company: "Sample trades",
      phone,
      trade: "Trade",
      status: "to_call",
      place: 0,
      createdBy: userId,
      createdAt: day(1),
      updatedAt: day(1),
    });
    const campaignId = await db.insert("emailCampaigns", {
      organizationId,
      createdBy: userId,
      createdAt: day(1),
      followUps: [],
      status: "review",
      imported: true,
    });
    return { contactId, prospectId, campaignId };
  });
  const read = () => as.run(async (ctx) => historicalEvents(ctx, (await ctx.db.get(ids.contactId))!));
  return { t, userId, organizationId, other, read, ...ids };
}

test("one chronological timeline with unsent research, actual attempts and a single captured reply, never access tokens or shortcut taps", async () => {
  const { t, userId, organizationId, contactId, prospectId, campaignId, read } = await fixture();
  await t.run(async ({ db }) => {
    const base = { organizationId, campaignId, contactId, step: 0, to: email, subject: "Vendor list", replyToken: "not-for-display" };
    await db.insert("outreachEmails", { ...base, body: "Sent message", status: "sent", sentAt: day(3), gmailId: "private-id" });
    await db.insert("outreachEmails", { ...base, body: "Preview", status: "draft" });
    await db.insert("outreachEmails", { ...base, body: "Cancelled", status: "cancelled" });
    await db.insert("outreachEmails", { ...base, body: "Simulation", status: "sent", sample: true });
    await db.insert("prospectCalls", {
      organizationId,
      prospectId,
      callerId: userId,
      outcome: "voicemail",
      note: "Left a message",
      at: day(4),
    });
    await db.insert("ownerTexts", { organizationId, contactId, userId, phone, at: day(5), outcome: "sent" });
    const leadId = await db.insert("leads", {
      organizationId,
      userId,
      name: "Sample trades",
      status: "new",
      createdAt: day(1),
      updatedAt: day(8),
      notes: "Vendor file pending",
      contacts: 10,
      texts: 6,
    });
    await db.patch(contactId, {
      leadId,
      note: "Office open weekdays",
      updatedAt: day(7),
      touches: [{ at: day(2), status: "no_answer" }],
      email: { state: "replied", replyText: "Email requirements", at: day(6) },
    });
  });
  const { events, restricted, truncated } = await read();
  expect(restricted || truncated).toBe(false);
  expect(events.map((e) => e.at)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map(day));
  expect(events.map((e) => e.status)).toEqual([
    "Draft",
    "No answer",
    "Sent",
    "Left voicemail",
    "Sent from phone",
    "Reply",
    "Note · contact updated",
    "Notes · linked lead updated",
  ]);
  expect(events[0]).toMatchObject({ draft: true, subject: "Vendor list", body: "Preview" });
  expect(events.filter((e) => e.direction === "in")).toEqual([expect.objectContaining({ channel: "email", body: "Email requirements" })]);
  expect(JSON.stringify(events)).not.toMatch(/not-for-display|private-id/);
});

test("foreign activity, a mismatched campaign, a different lead and a phone-only match cannot enter the timeline", async () => {
  const { t, userId, organizationId, other, contactId, prospectId, campaignId, read } = await fixture();
  await t.run(async ({ db }) => {
    const foreign = other.organizationId;
    const base = {
      organizationId,
      campaignId,
      contactId,
      step: 0,
      to: email,
      subject: "Private",
      body: "Private",
      status: "sent" as const,
      sentAt: day(3),
      replyToken: "token",
    };
    await db.insert("outreachEmails", { ...base, organizationId: foreign });
    const elsewhere = await db.insert("emailCampaigns", {
      organizationId: foreign,
      createdBy: other.userId,
      createdAt: day(1),
      followUps: [],
      status: "review",
    });
    await db.insert("outreachEmails", { ...base, campaignId: elsewhere });
    await db.insert("prospectCalls", { organizationId: foreign, prospectId, callerId: other.userId, outcome: "do_not_call", at: day(3) });
    await db.insert("ownerTexts", { organizationId: foreign, contactId, userId: other.userId, phone, at: day(2), outcome: "stop" });
    await db.insert("emailOptOuts", { organizationId: foreign, email, at: day(2), how: "reply" });
    const leadId = await db.insert("leads", {
      organizationId: foreign,
      userId: other.userId,
      name: "Private",
      status: "new",
      notes: "Private",
      createdAt: day(1),
      updatedAt: day(2),
    });
    await db.patch(contactId, { leadId });
  });
  expect(await read()).toEqual({ events: [], restricted: false, truncated: false });
  await t.run(async ({ db }) => {
    await db.patch(prospectId, { contactId: undefined, status: "do_not_call" });
    await db.insert("prospectCalls", { organizationId, prospectId, callerId: userId, outcome: "do_not_call", at: day(4) });
  });
  expect(await read()).toEqual({ events: [], restricted: false, truncated: false });
});

test("an address opt-out survives a later reply and phone restrictions are honored without displaying a DNC record", async () => {
  const { t, organizationId, contactId, read } = await fixture();
  const opt = await t.run(async ({ db }) => {
    await db.patch(contactId, { email: { state: "replied", replyText: "Following up", at: day(6) } });
    return db.insert("emailOptOuts", { organizationId, email, at: day(3), how: "unsubscribe" });
  });
  expect((await read()).restricted).toBe(true);
  await t.run(async ({ db }) => {
    await db.delete(opt);
    await db.insert("doNotCall", { phone, list: "asked", addedAt: day(4), note: "private reason" });
  });
  const result = await read();
  expect(result.restricted).toBe(true);
  expect(JSON.stringify(result)).not.toContain("private reason");
});

test("long logs are bounded, keep the newest records, and do not fabricate inbound SMS from a manual opt-out", async () => {
  const { t, organizationId, contactId, userId, read } = await fixture();
  await t.run(async ({ db }) => {
    for (let i = 1; i <= 23; i++) {
      await db.insert("ownerTexts", { organizationId, contactId, userId, phone, at: day(i), outcome: i === 23 ? "stop" : "sent" });
    }
  });
  const result = await read();
  expect(result).toMatchObject({ restricted: true, truncated: true });
  expect(result.events).toHaveLength(20);
  expect(result.events.at(-1)).toMatchObject({ direction: "internal", status: "Opted out", at: day(23) });
});
