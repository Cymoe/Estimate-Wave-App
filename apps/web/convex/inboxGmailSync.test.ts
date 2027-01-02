import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { seal } from "./lib/secretBox";
import { REPLY_SCOPE } from "./inboxGmail";

const sync = internal.inboxGmailSync;
const email = "connected@company.test";
const recipient = "office@property.test";
const subject = "Vendor introduction";
const connectedAt = "2024-02-01T00:00:00.000Z";
const sentAt = "2024-01-21T00:00:00.000Z";
const received = "2024-02-05T02:00:00.000Z";

beforeEach(() => {
  vi.stubEnv("MAILBOX_KEY", btoa("k".repeat(32)));
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Network unavailable"); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function fixture() {
  const t = setup();
  const { userId, organizationId } = await signUp(t, email, { role: "super_admin" });
  const other = await signUp(t, "other@company.test");
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  const refreshTokenEnc = await seal("read-only-token");
  const ids = await t.run(async ({ db }) => {
    await db.patch(organizationId, { toolsUnlockedAt: sentAt });
    const mailboxId = await db.insert("mailboxes", {
      userId, organizationId, email, connectedAt, refreshTokenEnc: "original-sending-credential", dailyCap: 5,
    });
    const connectionId = await db.insert("inboxGmailConnections", {
      userId, organizationId, email, mailboxId, connectedAt, refreshTokenEnc,
    });
    const contactId = await db.insert("outreachContacts", {
      organizationId, name: "Office", key: "office", mailing: {}, properties: 0, totalValueCents: 0,
      kinds: ["custom"], listIds: [], why: "Example", status: "new", createdAt: sentAt,
      emails: [{ email: recipient, source: "csv" }],
    });
    const campaignId = await db.insert("emailCampaigns", {
      organizationId, createdBy: userId, createdAt: sentAt, followUps: [3], status: "sending",
    });
    const common = { organizationId, campaignId, contactId, to: recipient, subject, body: "Intro", replyToken: "example" };
    const emailId = await db.insert("outreachEmails", {
      ...common, step: 0, status: "sent", gmailId: "abc0", threadId: "thread1", sentAt, senderMailboxId: mailboxId,
    });
    const pending = await db.insert("outreachEmails", { ...common, step: 1, status: "scheduled", sendAt: 2e12 });
    const draft = await db.insert("outreachEmails", { ...common, step: 0, status: "draft" });
    return { mailboxId, contactId, connectionId, emailId, pending, draft };
  });
  const poll = () => t.action(sync.poll, {});
  const get = () => t.run(async ({ db }) => ({
    events: await db.query("inboxEvents").collect(),
    plans: await db.query("inboxPlans").collect(),
    suppressions: await db.query("emailOptOuts").collect(),
    jobs: await db.system.query("_scheduled_functions").collect(),
    connection: await db.get(ids.connectionId),
    original: await db.get(ids.mailboxId),
    draft: await db.get(ids.draft),
    pending: await db.get(ids.pending),
    contact: await db.get(ids.contactId),
  }));
  return { t, other, poll, get, ...ids };
}

function message(id: string, labels = ["INBOX"], changes: Record<string, string> = {}, at = received) {
  const headers = { From: "Pat <" + recipient + ">", To: email, Subject: "Re: " + subject, "In-Reply-To": "<origin@sender.test>", ...changes };
  return {
    id, threadId: "thread1", labelIds: labels, internalDate: String(Date.parse(at)),
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  };
}

function mailbox(options: { profile?: string; revoked?: boolean; words?: string; html?: boolean; wrongOrigin?: boolean } = {}) {
  const paths: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit) => {
    const u = new URL(input);
    paths.push(init.method + " " + u.host + u.pathname);
    if (u.host === "oauth2.googleapis.com") {
      if (!String(init.body).includes("read-only-token")) throw Error("Incorrect grant");
      return options.revoked ? Response.json({ error: "invalid_grant", error_description: "private" }, { status: 400 }) :
        Response.json({ access_token: "auth", scope: REPLY_SCOPE });
    }
    if (u.host !== "gmail.googleapis.com" || init.method !== "GET") throw Error("Unexpected request");
    if (u.pathname.endsWith("/profile")) return Response.json({ emailAddress: options.profile ?? email });
    if (u.pathname.endsWith("/threads/thread1") && u.searchParams.get("format") === "metadata") {
      return Response.json({
        id: "thread1",
        messages: [
          message("abc0", ["SENT"], { From: email, To: recipient, Subject: options.wrongOrigin ? "Unrelated" : subject, "Message-ID": "<origin@sender.test>" }, sentAt),
          message("draft", ["DRAFT"]), message("sent", ["SENT"]), message("spam", ["SPAM"]), message("deleted", ["TRASH"]),
          message("auto", ["INBOX"], { "Auto-Submitted": "auto-replied" }),
          message("wrong", ["INBOX"], { From: "someone@other.test" }),
          message("wrongrecipient", ["INBOX"], { To: "someone@other.test" }),
          message("forged", ["INBOX"], { From: recipient + " <other@elsewhere.test>" }),
          message("subject", ["INBOX"], { Subject: "Re: personal" }),
          message("other", ["INBOX"], { "In-Reply-To": "<something-else>" }),
          message("old", ["INBOX"], {}, sentAt),
          message("abc1"),
        ],
      });
    }
    if (u.pathname.endsWith("/messages/abc1")) {
      return Response.json({
        ...message("abc1"), payload: { mimeType: "multipart/mixed", parts: [
          { mimeType: "text/plain", filename: "private.txt", body: { data: btoa("not intended") } },
          { mimeType: options.html ? "text/html" : "text/plain", body: { data: btoa(options.words ?? "Send your vendor form.\nOn Monday wrote:\nUnsubscribe") } },
        ] },
      });
    }
    throw Error("Unexpected message");
  }));
  return paths;
}

test("imports only verified inbound replies once, pauses follow-ups and never sends, edits drafts or schedules an alert", async () => {
  const { get, poll, contactId } = await fixture();
  const before = await get();
  const requests = mailbox();
  await poll();
  await poll();
  const after = await get();
  expect(after.events).toHaveLength(1);
  expect(after.events[0]).toMatchObject({
    contactId, channel: "email", direction: "in", body: "Send your vendor form.", at: received, status: "Reply", stop: false,
  });
  expect(after.plans).toHaveLength(1);
  expect(after.plans[0].revision).toBe(1);
  expect(after.suppressions).toEqual([]);
  expect(after.pending?.status).toBe("cancelled");
  expect(after.draft).toEqual(before.draft);
  expect(after.original).toEqual(before.original);
  expect(after.contact).toEqual(before.contact);
  expect(after.jobs).toEqual([]);
  expect(after.connection?.lastCheckedAt).toBeTruthy();
  expect(requests.filter(x => x.includes("/messages/"))).toEqual(["GET gmail.googleapis.com/gmail/v1/users/me/messages/abc1"]);
  expect(requests.filter(x => x.startsWith("POST"))).toEqual(Array(2).fill("POST oauth2.googleapis.com/token"));
});

test("a genuine HTML opt-out blocks further contact and never quotes the original email", async () => {
  const { get, poll } = await fixture();
  mailbox({ words: "<p>Please unsubscribe me.</p><blockquote>Quoted message</blockquote>", html: true });
  await poll();
  const { events, suppressions } = await get();
  expect(events[0]).toMatchObject({ body: "Please unsubscribe me.", stop: true });
  expect(suppressions[0]).toMatchObject({ email: recipient, how: "reply" });
});

test("no grant use when scope changes, a mailbox is replaced or the send is a draft or sample", async () => {
  const { t, other, mailboxId, emailId, poll } = await fixture();
  await t.run(({ db }) => db.patch(emailId, { sample: true }));
  await poll();
  await t.run(({ db }) => db.patch(emailId, { status: "draft", sample: false }));
  await poll();
  await t.run(async ({ db }) => {
    await db.patch(emailId, { status: "sent" });
    await db.patch(mailboxId, { revokedAt: received });
  });
  await poll();
  await t.run(({ db }) => db.patch(mailboxId, { revokedAt: undefined, userId: other.userId }));
  await poll();
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", other.organizationId);
  await poll();
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", "");
  await poll();
  expect(fetch).not.toHaveBeenCalled();
});

test("provider's sent copy has to match the original Outreach subject", async () => {
  const { poll, get } = await fixture();
  const requests = mailbox({ wrongOrigin: true });
  await poll();
  expect(requests.some(x => x.includes("/messages/"))).toBe(false);
  expect((await get()).events).toEqual([]);
});

test.each([{ revoked: true }, { profile: "other@company.test" }])("revocation or wrong profile fails closed without affecting send credentials", async (options) => {
  const { poll, get } = await fixture();
  const before = await get();
  const requests = mailbox(options);
  await poll();
  await poll();
  const after = await get();
  expect(requests.some(x => x.includes("/threads/"))).toBe(false);
  expect(after.connection?.error).toBe("reconnect");
  expect(after.original).toEqual(before.original);
  expect(after.events).toEqual([]);
});

test("a disconnect during a Gmail read cancels the in-flight write", async () => {
  const { t, get, emailId, connectionId } = await fixture();
  await t.run(({ db }) => db.delete(connectionId));
  await t.mutation(sync.saveReply, {
    connectionId, connectedAt, emailId, gmailId: "abc0", threadId: "thread1", to: recipient,
    message: "abc1", at: received, body: "Do not contact me",
  });
  const after = await get();
  expect(after.events).toEqual([]);
  expect(after.suppressions).toEqual([]);
  expect(after.pending?.status).toBe("scheduled");
});

test("bounded pages advance past sample rows and come back to the newest sends", async () => {
  const { t, emailId, get, poll } = await fixture();
  await t.run(async ({ db }) => {
    const e = (await db.get(emailId))!;
    for (let i = 0; i < 10; i++) {
      await db.insert("outreachEmails", {
        organizationId: e.organizationId, campaignId: e.campaignId, contactId: e.contactId, step: 0,
        to: e.to, subject, body: "Example", replyToken: "fake", status: "sent", sentAt: received, sample: true,
      });
    }
  });
  const requests = mailbox();
  await poll();
  expect(requests).toEqual([]);
  expect((await get()).connection?.cursor).toBeTruthy();
  await poll();
  const result = await get();
  expect(result.events).toHaveLength(1);
  expect(result.connection?.cursor).toBeUndefined();
});
