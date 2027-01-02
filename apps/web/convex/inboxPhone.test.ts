import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { open } from "./lib/secretBox";
import { setup, signUp } from "./test.setup";

const origin = "https://test-inbox.convex.site";
const accountSid = "AC" + "a".repeat(32);
const phoneSid = "PN" + "b".repeat(32);
const number = "+14325550123";
const forwardTo = "+14325550124";
const token = "c".repeat(32);
const time = "2026-03-01T00:00:00.000Z";
const apiBase = "https://api.twilio.com/2010-04-01/Accounts/" + accountSid;
const inventoryUrl = apiBase + "/AvailablePhoneNumbers/US/Local.json?AreaCode=432&VoiceEnabled=true&SmsEnabled=true&PageSize=5";
const servicesUrl = "https://messaging.twilio.com/v1/Services?PageSize=1";
const postUrl = apiBase + "/IncomingPhoneNumbers/" + phoneSid + ".json";
const hooks = {
  voice_url: origin + "/outreach/inbox/voice", voice_method: "POST",
  sms_url: origin + "/outreach/inbox/sms", sms_method: "POST",
};

beforeEach(() => {
  vi.stubEnv("CONVEX_SITE_URL", origin);
  vi.stubEnv("MAILBOX_KEY", btoa("x".repeat(32)));
  for (const key of ["ACCOUNT_SID", "AUTH_TOKEN", "BASE_URL", "FORWARD_TO", "NUMBER"]) vi.stubEnv("OUTREACH_INBOX_" + key, "");
  for (const prefix of ["TWILIO_", "RECRUIT_TWILIO_"]) {
    for (const key of ["ACCOUNT_SID", "AUTH_TOKEN", "FROM"]) vi.stubEnv(prefix + key, "");
  }
  // Default denial. No real network call is possible.
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Unexpected network request"); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function fixture() {
  const t = setup();
  const { as, userId } = await signUp(t, "owner@example.test", { role: "super_admin" });
  const other = await signUp(t, "company@example.test");
  const organizationId = other.organizationId;
  const mailbox = await t.run(async ({ db }) => {
    await db.patch(organizationId, { toolsUnlockedAt: time });
    return db.insert("mailboxes", { organizationId, userId, connectedAt: time, email: "service@example.test", refreshTokenEnc: "sealed", dailyCap: 1 });
  });
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  const args = { organizationId, number, forwardTo, accountSid, token };
  const connect = (extra: Partial<typeof args> = {}) => as.action(api.inboxPhone.connect, { ...args, ...extra });
  const stored = () => t.run(({ db }) => db.query("inboxPhoneConnections").collect());
  const inventory = { organizationId, accountSid, token };
  const search = (extra: Partial<typeof inventory> = {}) => as.action(api.inboxPhone.findNumbers, { ...inventory, ...extra });
  return { t, as, other, userId, mailbox, args, connect, stored, inventory, search };
}

function mockTwilio() {
  const line: Record<string, unknown> = {
    sid: phoneSid, account_sid: accountSid, phone_number: number, iso_country: "US", status: "in-use",
    voice_caller_id_lookup: false, capabilities: { voice: true, SMS: true },
    voice_url: "https://demo.twilio.com/welcome/voice/", sms_url: "https://demo.twilio.com/welcome/sms/reply/",
  };
  const service: { services: unknown[]; meta: { next_page_url: string | null } } = { services: [], meta: { next_page_url: null } };
  const account = { sid: accountSid, status: "active", type: "Full", owner_account_sid: "AC" + "2".repeat(32) };
  const stock: { available_phone_numbers: unknown[] } = { available_phone_numbers: [] };
  const numbers = { incoming_phone_numbers: [line], next_page_uri: null };
  const patch = vi.fn(async () => { Object.assign(line, hooks); });
  const unexpected: string[] = [];
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (init.redirect !== "error" || (init.headers as Record<string, string>).authorization !== "Basic " + btoa(accountSid + ":" + token))
      unexpected.push("unsafe request");
    if (init.method === "GET" && url === apiBase + ".json") return Response.json(account);
    if (init.method === "GET" && url === inventoryUrl) return Response.json(stock);
    if (init.method === "GET" && url === servicesUrl) return Response.json(service);
    if (init.method === "GET" && url === apiBase + "/IncomingPhoneNumbers.json?PageSize=2") return Response.json(numbers);
    if (init.method === "POST" && url === postUrl) {
      await patch();
      return Response.json(line);
    }
    unexpected.push(url);
    throw Error("Unexpected network request");
  });
  vi.stubGlobal("fetch", request);
  return { request, service, account, numbers, line, patch, unexpected, stock };
}

test("only sets the two incoming hooks, verifies readback, seals credentials and never queues delivery", { timeout: 30000 }, async () => {
  const { connect, stored, t } = await fixture();
  const { request, unexpected, patch, line } = mockTwilio();
  delete line.iso_country;
  const result = await connect();
  expect(result.ok).toBe(true);
  expect(JSON.stringify(result)).not.toContain(token);
  const [row] = await stored();
  expect(row).toMatchObject({ status: "connected", number, forwardTo, phoneSid, accountSid, origin });
  expect(JSON.stringify(row)).not.toContain(token);
  expect(await open(row.tokenEnc)).toBe(token);
  const posts = request.mock.calls.filter(([, init]) => init.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0][0]).toBe(postUrl);
  expect(Object.fromEntries(new URLSearchParams(String(posts[0][1].body)))).toEqual({
    VoiceUrl: hooks.voice_url, VoiceMethod: "POST", SmsUrl: hooks.sms_url, SmsMethod: "POST",
  });
  expect((await connect()).ok).toBe(true);
  expect((await connect({ forwardTo: "+14325550125" })).ok).toBe(false);
  expect(patch).toHaveBeenCalledTimes(1);
  expect(unexpected).toEqual([]);
  expect(await stored()).toEqual([row]);
  expect(await t.run(({ db }) => db.query("inboxEvents").collect())).toEqual([]);
  expect(await t.run(({ db }) => db.system.query("_scheduled_functions").collect())).toEqual([]);
});

test("refuses unauthorized callers, wrong pin, shared line, shared account and invalid destinations before any network access", async () => {
  const { connect, t, other, args, userId, stored, mailbox } = await fixture();
  expect((await other.as.action(api.inboxPhone.connect, args)).ok).toBe(false);
  expect((await t.action(api.inboxPhone.connect, args)).ok).toBe(false);
  const agent = t.withIdentity({ subject: userId + "|assistant:other", issuer: "fieldquote-assistant" });
  expect((await agent.action(api.inboxPhone.connect, args)).ok).toBe(false);
  for (const extra of [{ number: forwardTo }, { number: "+12125550123" }, { forwardTo: "+19005550124" },
    { forwardTo: "+14329110124" }, { token: "invalid" }, { accountSid: "../../other" }]) {
    expect((await connect(extra)).ok).toBe(false);
  }
  for (const [key, value] of [["TWILIO_ACCOUNT_SID", accountSid], ["RECRUIT_TWILIO_FROM", "(432) 555-0124"],
    ["RECRUIT_TWILIO_AUTH_TOKEN", token], ["OUTREACH_INBOX_NUMBER", number], ["OUTREACH_INBOX_BASE_URL", origin]]) {
    vi.stubEnv(key, value);
    expect((await connect()).ok).toBe(false);
    vi.stubEnv(key, "");
  }
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", "other");
  expect((await connect()).ok).toBe(false);
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", args.organizationId);
  await t.run(({ db }) => db.patch(mailbox, { revokedAt: time }));
  expect((await connect()).ok).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect(await stored()).toEqual([]);
});

test("shared accounts and non-default routing are never overwritten", async () => {
  const { connect, stored } = await fixture();
  for (const edit of [
    { account_sid: "AC" + "1".repeat(32) }, { status: "pending" }, { iso_country: "CA" }, { phone_number: forwardTo },
    { capabilities: { voice: true, SMS: false } }, { capabilities: { voice: false, sms: true } },
    { voice_url: "https://other.example/" }, { sms_url: "https://demo.twilio.com.evil.example/welcome/sms/reply" },
    { trunk_sid: "TK" }, { voice_fallback_url: "https://fallback.example" }, { sms_fallback_url: "https://fallback.example" },
    { voice_application_sid: "AP" }, { sms_application_sid: "AP" }, { messaging_service_sid: "MG" },
    { status_callback: "https://other.example" }, { voice_caller_id_lookup: true },
  ]) {
    const { line, patch } = mockTwilio();
    Object.assign(line, edit);
    expect((await connect()).ok).toBe(false);
    expect(patch).not.toHaveBeenCalled();
  }
  const { service, numbers, line, account, patch } = mockTwilio();
  service.services.push({ sid: "MG" });
  expect((await connect()).ok).toBe(false);
  service.services.length = 0;
  numbers.incoming_phone_numbers.push(line);
  expect((await connect()).ok).toBe(false);
  numbers.incoming_phone_numbers.pop();
  account.type = "Trial";
  expect((await connect()).ok).toBe(false);
  Object.assign(account, { type: "Full", auth_token: "1".repeat(32) });
  expect((await connect()).ok).toBe(false);
  expect(patch).not.toHaveBeenCalled();
  expect(await stored()).toEqual([]);
});

test("a missing confirmation stays pending and only the same verified setup can recover without another write", async () => {
  const { connect, stored } = await fixture();
  const { patch, line } = mockTwilio();
  patch.mockRejectedValueOnce(new Error("secret " + token));
  const reply = await connect();
  expect(reply.ok).toBe(false);
  expect(JSON.stringify(reply)).not.toContain(token);
  expect(await stored()).toMatchObject([{ status: "pending" }]);
  Object.assign(line, hooks);
  expect((await connect({ forwardTo: "+14325550125" })).ok).toBe(false);
  expect((await connect()).ok).toBe(true);
  expect(await stored()).toMatchObject([{ status: "connected" }]);
  expect(patch).toHaveBeenCalledTimes(1);
});

test("rejects partial routing and a changed mailbox before activation", async () => {
  const { connect, stored, t, mailbox } = await fixture();
  const { patch, line } = mockTwilio();
  patch.mockImplementationOnce(async () => { Object.assign(line, { voice_url: hooks.voice_url, voice_method: "POST" }); });
  expect((await connect()).ok).toBe(false);
  expect(await stored()).toMatchObject([{ status: "pending" }]);
  Object.assign(line, hooks);
  await t.run(({ db }) => db.patch(mailbox, { revokedAt: time }));
  expect((await connect()).ok).toBe(false);
  expect(await stored()).toMatchObject([{ status: "pending" }]);
  expect(patch).toHaveBeenCalledTimes(1);
});

test("432 inventory only returns distinct US voice and SMS numbers, with no orders, storage, or follow-ups", async () => {
  const { search, stored, t } = await fixture();
  const { request, unexpected, numbers, stock, line } = mockTwilio();
  numbers.incoming_phone_numbers.length = 0;
  stock.available_phone_numbers.push(
    line, line, { ...line, phone_number: "+12125550101" }, { ...line, capabilities: { voice: true, SMS: false } },
    { ...line, phone_number: "+14325550105", capabilities: { voice: true, sms: true } },
  );
  const result = await search();
  expect(result).toMatchObject({ ok: true, numbers: [number, "+14325550105"] });
  expect(JSON.stringify(result)).not.toContain(accountSid);
  expect(JSON.stringify(result)).not.toContain(token);
  expect(request.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    [apiBase + ".json", "GET"], [servicesUrl, "GET"],
    [apiBase + "/IncomingPhoneNumbers.json?PageSize=2", "GET"], [inventoryUrl, "GET"],
  ]);
  expect(unexpected).toEqual([]);
  expect(await stored()).toEqual([]);
  expect(await t.run(({ db }) => db.system.query("_scheduled_functions").collect())).toEqual([]);
});

test("inventory refuses shared credentials or missing owner access before making any request", async () => {
  const { inventory, search, t, other, mailbox, userId } = await fixture();
  expect((await other.as.action(api.inboxPhone.findNumbers, inventory)).ok).toBe(false);
  expect((await t.action(api.inboxPhone.findNumbers, inventory)).ok).toBe(false);
  const agent = t.withIdentity({ subject: userId + "|assistant:other", issuer: "fieldquote-assistant" });
  expect((await agent.action(api.inboxPhone.findNumbers, inventory)).ok).toBe(false);
  for (const [key, value] of [["TWILIO_ACCOUNT_SID", accountSid], ["RECRUIT_TWILIO_ACCOUNT_SID", accountSid],
    ["TWILIO_AUTH_TOKEN", token], ["RECRUIT_TWILIO_AUTH_TOKEN", token], ["OUTREACH_INBOX_NUMBER", number]]) {
    vi.stubEnv(key, value);
    expect((await search()).ok).toBe(false);
    vi.stubEnv(key, "");
  }
  expect((await search({ accountSid: "../account" })).ok).toBe(false);
  expect((await search({ token: "invalid" })).ok).toBe(false);
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", "other");
  expect((await search()).ok).toBe(false);
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", inventory.organizationId);
  const shared = await t.run(({ db }) => db.insert("platformKeys", { twilioSid: accountSid, updatedAt: time }));
  expect((await search()).ok).toBe(false);
  await t.run(async ({ db }) => { await db.delete(shared); await db.patch(mailbox, { revokedAt: time }); });
  expect((await search()).ok).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

test("only an active paid, empty subaccount can request inventory", async () => {
  const { search, stored } = await fixture();
  for (const edit of [
    { owner_account_sid: accountSid }, { owner_account_sid: undefined }, { owner_account_sid: "malformed" },
    { type: "Trial" }, { status: "suspended" }, { sid: "AC" + "2".repeat(32) },
  ]) {
    const { account, numbers, request } = mockTwilio();
    Object.assign(account, edit);
    numbers.incoming_phone_numbers.length = 0;
    expect((await search()).ok).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  }
  const { service, numbers, request } = mockTwilio();
  expect((await search()).ok).toBe(false);
  numbers.incoming_phone_numbers.length = 0;
  service.services.push({});
  expect((await search()).ok).toBe(false);
  expect(request.mock.calls.some(([url]) => url === inventoryUrl)).toBe(false);
  expect(await stored()).toEqual([]);
});

test("empty inventory is distinct from failed checks, and the owner is rechecked before revealing results", async () => {
  const { search, t, mailbox } = await fixture();
  const { numbers, stock, line, request } = mockTwilio();
  numbers.incoming_phone_numbers.length = 0;
  expect(await search()).toMatchObject({ ok: true, numbers: [] });
  stock.available_phone_numbers.push({ ...line, iso_country: "CA" }, { ...line, capabilities: { voice: false, SMS: true } });
  expect(await search()).toMatchObject({ ok: false, numbers: [] });
  request.mockRejectedValueOnce(new Error("secret " + token));
  const result = await search();
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain(token);
  request.mockImplementationOnce(async () => {
    await t.run(({ db }) => db.patch(mailbox, { revokedAt: time }));
    return Response.json({ sid: accountSid, status: "active", type: "Full", owner_account_sid: "AC" + "2".repeat(32) });
  });
  stock.available_phone_numbers.push(line);
  expect(await search()).toMatchObject({ ok: false, numbers: [] });
});
