import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setup, signUp } from "./test.setup";
import { twilioSignature } from "./recruiting/lib/texts";
import { lineConfigured } from "./lib/inboxLine";

const origin = "https://inbox.example";
const voice = "/outreach/inbox/voice",
  status = voice + "/status",
  sms = "/outreach/inbox/sms";
const token = "test-only-token";
const dedicated = "+14325550151",
  forward = "+14325550152";
const base = { AccountSid: "AC" + "a".repeat(32), From: "+14325550153", To: dedicated };
const call = { ...base, CallSid: "CA" + "a".repeat(32), Direction: "inbound", CallStatus: "ringing" };
const text = { ...base, MessageSid: "SM" + "a".repeat(32), Body: "Can we talk?", SmsStatus: "received" };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw Error("Unexpected outbound request");
    }),
  );
});
afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(requests).toBe(0);
});

async function fixture() {
  const t = setup();
  const { organizationId } = await signUp(t, "owner@example.com", { role: "super_admin" });
  await t.run((ctx) => ctx.db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString() }));
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  vi.stubEnv("OUTREACH_INBOX_BASE_URL", origin);
  vi.stubEnv("OUTREACH_INBOX_NUMBER", dedicated);
  vi.stubEnv("OUTREACH_INBOX_FORWARD_TO", forward);
  vi.stubEnv("OUTREACH_INBOX_ACCOUNT_SID", base.AccountSid);
  vi.stubEnv("OUTREACH_INBOX_AUTH_TOKEN", token);

  const post = async (path: string, fields: Record<string, string>, signature?: string, append = "") =>
    t.fetch(path, {
      method: "POST",
      body: new URLSearchParams(fields).toString() + append,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature ?? (await twilioSignature(token, origin + path, fields)),
      },
    });
  const events = () => t.run((ctx) => ctx.db.query("inboxEvents").collect());
  return { t, organizationId, post, events };
}

test(
  "only inbound calls to the dedicated number get the configured forward, and a signed outcome updates one call",
  { timeout: 30000 },
  async () => {
    const { post, events, organizationId } = await fixture();
    expect(lineConfigured(organizationId)).toBe(true);
    expect(lineConfigured("another")).toBe(false);
    const first = await post(voice, { ...call, ForwardTo: "+14325550154" });
    expect(first.status).toBe(200);
    const xml = await first.text();
    expect(xml).toContain('action="' + origin + status + '"');
    expect(xml).toContain(">" + forward + "</Dial>");
    expect(xml).not.toMatch(/Record|Message|0154/);
    expect(await events()).toMatchObject([{ status: "ringing", organizationId, channel: "call", phone: call.From }]);
    const outcome = { ...call, CallStatus: "in-progress", DialCallStatus: "no-answer" };
    expect((await post(status, outcome, "invalid")).status).toBe(403);
    expect((await post(status, { ...outcome, DialCallStatus: "invented" })).status).toBe(400);
    expect(await events()).toMatchObject([{ status: "ringing" }]);
    expect(await (await post(status, outcome)).text()).toBe("<Response></Response>");
    await post(status, outcome);
    await post(voice, call);
    expect(await events()).toMatchObject([{ status: "no-answer", providerId: call.CallSid, direction: "in" }]);
  },
);

test("anonymous callers are never assigned by an empty phone number", async () => {
  const { post, events } = await fixture();
  expect((await post(voice, { ...call, From: "anonymous" })).status).toBe(200);
  const [record] = await events();
  expect(record.phone).toBe("");
  expect(record.contactId).toBeUndefined();
  expect((await post(sms, { ...text, From: "anonymous" })).status).toBe(400);
});

test("text, opt-out and provider retries never trigger a reply, a global block or an outbound task", async () => {
  const { post, events, t } = await fixture();
  const stop = { ...text, MessageSid: "SM" + "b".repeat(32), Body: "Please stop texting me." };
  const flagged = { ...text, MessageSid: "SM" + "c".repeat(32), Body: "Fin", OptOutType: "STOP" };
  for (const msg of [text, text, stop, flagged]) {
    const result = await post(sms, msg);
    expect(result.status).toBe(200);
    expect(await result.text()).toBe("<Response></Response>");
  }
  expect(await events()).toMatchObject([
    { channel: "text", status: "received", body: text.Body, stop: false },
    { channel: "text", status: "stopped", stop: true },
    { channel: "text", status: "stopped", stop: true },
  ]);
  expect(await t.run((ctx) => ctx.db.query("doNotCall").collect())).toHaveLength(0);
  expect(await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toHaveLength(0);
});

test("invalid signatures, account, number, direction, form and tenant never reach the inbox or dial", async () => {
  const { post, events, t, organizationId } = await fixture();
  expect((await post(voice, call, "invalid")).status).toBe(403);
  expect((await post(sms, text, await twilioSignature(token, origin + voice, text))).status).toBe(403);
  expect((await post(sms, { ...text, To: forward })).status).toBe(403);
  expect((await post(voice, { ...call, AccountSid: "AC" + "f".repeat(32) })).status).toBe(403);
  expect((await post(voice, { ...call, Direction: "outbound-dial" })).status).toBe(400);
  expect((await post(voice, call, undefined, "&To=duplicate")).status).toBe(400);
  expect((await post(sms, { ...text, SmsStatus: "sent" })).status).toBe(400);
  await t.run((ctx) => ctx.db.patch(organizationId, { isActive: false }));
  expect((await post(voice, call)).status).toBe(403);
  expect(await events()).toHaveLength(0);
});

test("missing, insecure, recycled or looping configuration leaves the line off even when an office line exists", async () => {
  const { post, events } = await fixture();
  vi.stubEnv("TWILIO_AUTH_TOKEN", token);
  for (const [name, value] of [
    ["OUTREACH_INBOX_AUTH_TOKEN", ""],
    ["OUTREACH_INBOX_FORWARD_TO", dedicated],
    ["OUTREACH_INBOX_NUMBER", "+12145550111"],
    ["TWILIO_FROM", dedicated],
    ["OUTREACH_INBOX_BASE_URL", "http://inbox.example"],
    ["OUTREACH_INBOX_FORWARD_TO", "+1</Dial>"],
  ]) {
    const prior = process.env[name];
    vi.stubEnv(name, value);
    expect(lineConfigured()).toBe(false);
    expect((await post(voice, call)).status).toBe(503);
    vi.stubEnv(name, prior);
  }
  expect(await events()).toHaveLength(0);
});

test("signed incoming events use only a connected, verified managed line with its own secret", async () => {
  const { post, t, events } = await fixture();
  const { seal } = await import("./lib/secretBox");
  vi.stubEnv("MAILBOX_KEY", btoa("m".repeat(32)));
  vi.stubEnv("CONVEX_SITE_URL", origin);
  for (const suffix of ["BASE_URL", "NUMBER", "FORWARD_TO", "ACCOUNT_SID", "AUTH_TOKEN"]) vi.stubEnv("OUTREACH_INBOX_" + suffix, "");
  const owner = await t.run(ctx => ctx.db.query("users").unique());
  const managed = await signUp(t, "company@example.test");
  const organizationId = managed.organizationId;
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  const tokenEnc = await seal(token);
  const { mailboxId, connectionId } = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString() });
    const userId = owner!._id;
    const connectedAt = new Date().toISOString();
    const mailboxId = await ctx.db.insert("mailboxes", { organizationId, userId, email: "mail@example.test", connectedAt, refreshTokenEnc: "fixture", dailyCap: 1 });
    const connectionId = await ctx.db.insert("inboxPhoneConnections", {
      organizationId, userId, number: dedicated, forwardTo: forward, accountSid: base.AccountSid, phoneSid: "PN" + "b".repeat(32),
      tokenEnc, origin, connectedAt, status: "pending",
    });
    return { mailboxId, connectionId };
  });
  expect((await post(voice, call)).status).toBe(503);
  await t.run(ctx => ctx.db.patch(connectionId, { status: "connected" }));
  expect((await post(voice, call, "wrong")).status).toBe(403);
  expect((await post(voice, { ...call, From: forward })).status).toBe(403);
  const dial = await post(voice, call);
  expect(dial.status).toBe(200);
  expect(await dial.text()).toContain(">" + forward + "</Dial>");
  expect(await (await post(sms, text)).text()).toBe("<Response></Response>");
  await post(sms, text);
  expect(await events()).toHaveLength(2);
  expect((await events()).every(e => e.organizationId === organizationId)).toBe(true);
  await t.run(ctx => ctx.db.patch(mailboxId, { revokedAt: new Date().toISOString() }));
  expect((await post(voice, call)).status).toBe(503);
});
