import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { validateSelection } from "./inboxSmartlead";
import { open } from "./lib/secretBox";
import { setup, signUp } from "./test.setup";

const service = api.inboxSmartlead;
const key = "dedicated-fixture";
const email = "office@example.test";
const at = "2026-01-23T16:32:00.000Z";
const active = {
  id: 72, from_email: email, is_smtp_success: true, is_imap_success: true, message_per_day: 19,
  warmup_details: { max_email_per_day: 42 }, password: "must not leave provider",
};
const mailbox = { id: active.id, email, active: true, cap: 19 };

beforeEach(() => {
  vi.stubEnv("MAILBOX_KEY", btoa("x".repeat(32)));
  vi.stubEnv("SMARTLEAD_API_KEY", "shared-fixture");
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Unexpected fetch"); }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function fixture() {
  const t = setup();
  const { as, userId, organizationId: otherId } = await signUp(t, "owner@example.test", { role: "super_admin" });
  const other = await signUp(t, "company@example.test");
  const organizationId = other.organizationId;
  const primary = { userId, organizationId, connectedAt: at, email: "main@example.test", refreshTokenEnc: "mock", dailyCap: 5 };
  const mailboxId = await t.run(async ({ db }) => {
    await db.patch(organizationId, { toolsUnlockedAt: at });
    return db.insert("mailboxes", primary);
  });
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  const args = { organizationId, key, emails: [email], revision: 0 };
  const connect = (changes: Partial<typeof args> = {}) => as.action(service.connect, { ...args, ...changes });
  const refresh = (revision = 1) => as.action(service.refresh, { organizationId, revision });
  const disconnect = (revision = 1) => as.mutation(service.disconnect, { organizationId, revision });
  const status = () => as.query(service.status, { organizationId });
  const stored = () => t.run(({ db }) => db.query("inboxSmartleadConnections").unique());
  const selection = (revision = 1, ids = [mailbox.id]) => as.run(ctx => validateSelection(ctx, organizationId, userId, revision, ids));
  return { t, as, other, otherId, userId, primary, mailboxId, args, connect, refresh, disconnect, status, stored, selection };
}

const returns = (rows: unknown = [active], status = 200) => vi.mocked(fetch).mockResolvedValueOnce(Response.json(rows, { status }));

test("GET-only, explicit list, sealed credential, no irrelevant or secret fields or enrollment", { timeout: 30000 }, async () => {
  const { connect, status, stored, selection, t } = await fixture();
  expect(await status()).toEqual({ connected: false, revision: 0, mailboxes: [] });
  const excluded = { ...active, from_email: "unrelated@example.test", id: 87 };
  returns([excluded, active]);
  const result = await connect({ emails: ["  OFFICE@example.test "] });
  expect(result.ok).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("https://server.smartlead.ai/api/v1/email-accounts/?limit=100&offset=0", {
    method: "GET", redirect: "error", signal: expect.anything(),
    headers: { Accept: "application/json", "X-API-Key": key },
  });
  const row = await stored();
  expect(row?.mailboxes).toEqual([mailbox]);
  expect(await open(row!.keyEnc!)).toBe(key);
  const visible = await status();
  expect(visible).toEqual({ revision: 1, connected: true, mailboxes: [mailbox], checkedAt: expect.any(String) });
  for (const secret of [key, "shared-fixture", active.password, excluded.from_email])
    expect(JSON.stringify({ row, result, visible })).not.toContain(secret);
  expect(await selection()).toEqual([mailbox]);
  for (const ids of [[], [excluded.id], [mailbox.id, mailbox.id]]) await expect(selection(1, ids)).rejects.toThrow();
  expect(await t.run(async ({ db }) => Promise.all([
    db.query("sendCampaigns").first(), db.query("sendLeads").first(), db.system.query("_scheduled_functions").first(),
  ]))).toEqual([null, null, null]);
});

test("company pin, mailbox owner, assistant exclusion and access apply before any request", async () => {
  const { t, other, as, args, otherId, userId, connect, stored, status, mailboxId } = await fixture();
  expect((await connect({ organizationId: otherId })).ok).toBe(false);
  expect((await other.as.action(service.connect, args)).ok).toBe(false);
  await expect(other.as.query(service.status, { organizationId: args.organizationId })).rejects.toThrow();
  await expect(as.query(service.status, { organizationId: otherId })).rejects.toThrow();
  const assistant = t.withIdentity({ issuer: "fieldquote-assistant", subject: userId + "|assistant" });
  expect((await assistant.action(service.connect, args)).ok).toBe(false);
  await t.run(({ db }) => db.patch(mailboxId, { revokedAt: at }));
  await expect(status()).rejects.toThrow();
  expect((await connect()).ok).toBe(false);
  expect(await stored()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("no blank, malformed, shared or unsealable credentials or implicit address selection", async () => {
  const { connect, stored } = await fixture();
  for (const bad of ["", " shared-fixture ", "header\nvalue", "token with spaces", "x".repeat(1025)])
    expect((await connect({ key: bad })).ok).toBe(false);
  for (const emails of [[], [email, email.toUpperCase()], ["invalid"], Array.from({ length: 11 }, (_, i) => i + email)])
    expect((await connect({ emails })).ok).toBe(false);
  vi.stubEnv("MAILBOX_KEY", "");
  expect((await connect()).ok).toBe(false);
  expect(await stored()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("errors, redirects, ambiguity and partial matches cannot import mailboxes or reveal provider details", async () => {
  const { connect, stored } = await fixture();
  for (const invalid of [
    [], { results: [active] }, [{ ...active, id: "72" }], [{ ...active, message_per_day: -1 }],
    [{ ...active, message_per_day: 4.5 }], [active, active], [active, { ...active, id: 73 }],
  ]) {
    returns(invalid);
    expect((await connect()).ok).toBe(false);
  }
  returns();
  expect((await connect({ emails: [email, "missing@example.test"] })).ok).toBe(false);
  returns({ error: key }, 401);
  returns({ error: key }, 302);
  vi.mocked(fetch).mockRejectedValueOnce(Error(key));
  for (let i = 0; i < 3; i++) {
    const result = await connect();
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(key);
  }
  expect(await stored()).toBeNull();
});

test("inventory pages beyond the first are checked for both allowed addresses and conflicts", async () => {
  const { connect, refresh, status } = await fixture();
  const page = Array.from({ length: 100 }, (_, i) => ({ ...active, id: i + 100, from_email: i + "@example.test" }));
  returns(page);
  returns();
  expect((await connect()).ok).toBe(true);
  expect(vi.mocked(fetch).mock.calls[1][0]).toBe("https://server.smartlead.ai/api/v1/email-accounts/?limit=100&offset=100");
  const prior = await status();
  returns([active, ...page.slice(1)]);
  returns([{ ...active, id: 91 }]);
  expect((await refresh()).ok).toBe(false);
  expect(await status()).toEqual(prior);
});

test("replacing the mailbox during lookup or after linking closes the previous grant", async () => {
  const { t, mailboxId, primary, connect, refresh, stored, selection, status } = await fixture();
  let current = mailboxId;
  const replace = async () => t.run(async ({ db }) => {
    await db.patch(current, { revokedAt: at });
    current = await db.insert("mailboxes", primary);
  });
  vi.mocked(fetch).mockImplementationOnce(async () => {
    await replace();
    return Response.json([active]);
  });
  expect((await connect()).ok).toBe(false);
  expect(await stored()).toBeNull();
  returns();
  expect((await connect()).ok).toBe(true);
  await replace();
  expect(await status()).toEqual({ revision: 1, connected: false, mailboxes: [] });
  expect((await refresh()).ok).toBe(false);
  await expect(selection()).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("unchanged checks preserve a draft revision while changed limits and keys invalidate it", async () => {
  const { connect, refresh, selection, status } = await fixture();
  returns();
  expect((await connect()).ok).toBe(true);
  returns();
  expect((await refresh()).ok).toBe(true);
  expect(await selection()).toEqual([mailbox]);
  returns([{ ...active, message_per_day: 17 }]);
  expect((await refresh()).ok).toBe(true);
  expect((await status()).revision).toBe(2);
  await expect(selection()).rejects.toThrow();
  expect((await selection(2))[0].cap).toBe(17);
  returns([{ ...active, message_per_day: 17 }]);
  expect((await connect({ revision: 2, key: "another-fixture" })).ok).toBe(true);
  await expect(selection(2)).rejects.toThrow();
  expect((await status()).revision).toBe(3);
});

test("missing, unhealthy or reassigned senders require fresh verification before selection", async () => {
  for (const rows of [
    [], [{ ...active, from_email: "other@example.test" }], [{ ...active, id: 99 }],
    [{ ...active, is_smtp_success: false }], [{ ...active, is_imap_success: "true" }], [{ ...active, message_per_day: 0 }],
  ]) {
    const { connect, refresh, selection, status } = await fixture();
    returns();
    await connect();
    returns(rows);
    expect((await refresh()).ok).toBe(true);
    expect((await status()).mailboxes).toMatchObject([{ id: mailbox.id, email, active: false }]);
    await expect(selection()).rejects.toThrow();
    await expect(selection(2)).rejects.toThrow();
  }
});

test("network failure preserves a dated snapshot, revoked access clears the encrypted grant", async () => {
  const { connect, refresh, stored, status } = await fixture();
  returns();
  await connect();
  const prior = await status();
  returns({ message: key }, 503);
  expect((await refresh()).ok).toBe(false);
  expect(await status()).toEqual(prior);
  returns({ message: key }, 403);
  expect((await refresh()).ok).toBe(false);
  expect(await status()).toEqual({ revision: 2, connected: false, mailboxes: [] });
  expect((await stored())?.keyEnc).toBeUndefined();
});

test("disconnect wins a race with refresh and stale edits cannot reconnect", async () => {
  const { connect, refresh, disconnect, status, stored } = await fixture();
  returns();
  await connect();
  vi.mocked(fetch).mockImplementationOnce(async () => {
    await disconnect();
    return Response.json([active]);
  });
  expect((await refresh()).ok).toBe(false);
  expect(await status()).toEqual({ revision: 2, connected: false, mailboxes: [] });
  expect((await stored())?.keyEnc).toBeUndefined();
  expect((await connect({ revision: 1 })).ok).toBe(false);
  expect((await disconnect(0)).ok).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
});
