import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { REPLY_SCOPE } from "./inboxGmail";
import { sha256 } from "./lib/oauth";
import { open } from "./lib/secretBox";
import { setup, signUp } from "./test.setup";

const email = "team@example.test";
beforeEach(() => {
  vi.stubEnv("AUTH_GOOGLE_ID", "test-client");
  vi.stubEnv("AUTH_GOOGLE_SECRET", "test-secret");
  vi.stubEnv("MAILBOX_KEY", btoa("i".repeat(32)));
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Unexpected external request"); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function fixture() {
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "admin@example.test", { role: "super_admin" });
  const org = { organizationId };
  const other = await signUp(t, "other@example.test");
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  const mailboxId = await t.run(async ({ db }) => {
    await db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString() });
    return db.insert("mailboxes", { organizationId, userId, email, dailyCap: 5, connectedAt: new Date().toISOString(), refreshTokenEnc: "test-sender" });
  });
  const start = async () => new URL((await as.mutation(api.inboxGmail.start, org)).url);
  const state = (url: URL) => url.searchParams.get("state")!;
  const callback = async (url: URL, flow = "code=sample") => {
    const res = await t.fetch("/google/gmail/callback?state=" + state(url) + "&" + flow, { redirect: "manual" });
    return new URL(res.headers.get("location")!).searchParams.get("replies");
  };
  const inspect = () => t.run(async ({ db }) => ({
    mailbox: await db.get(mailboxId),
    queues: await db.query("outreachEmails").collect(),
    campaigns: await db.query("emailCampaigns").collect(),
    scheduled: await db.system.query("_scheduled_functions").collect(),
  }));
  const saved = () => t.run(({ db }) => db.query("inboxGmailConnections").unique());
  const google = (account = email, scope = REPLY_SCOPE) => {
    const fetcher = vi.fn(async (url: string) => {
      if (url !== "https://oauth2.googleapis.com/token") throw Error("Unexpected API");
      return Response.json({ access_token: "test-access", refresh_token: "test-refresh", scope,
        id_token: "x." + btoa(JSON.stringify({ email: account })) + ".y" });
    });
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  };
  return { t, as, org, userId, other, mailboxId, start, state, callback, inspect, saved, google };
}

test("reply access is separate from sending, confirmed once and removable", { timeout: 30000 }, async () => {
  const f = await fixture();
  const before = await f.inspect();
  const url = await f.start();
  expect(url.origin).toBe("https://accounts.google.com");
  expect(url.searchParams.get("scope")).toBe("openid email " + REPLY_SCOPE);
  expect(url.searchParams.get("login_hint")).toBe(email);
  expect(url.searchParams.get("include_granted_scopes")).toBe("false");
  const mock = f.google();
  expect(await f.callback(url)).toBe("connected");
  expect(await f.callback(url)).toBe("expired");
  expect(mock).toHaveBeenCalledTimes(1);
  const row = await f.saved();
  expect(row?.mailboxId).toBe(f.mailboxId);
  expect(await open(row!.refreshTokenEnc)).toBe("test-refresh");
  const status = await f.as.query(api.inbox.overview, f.org);
  expect(status.setup).toMatchObject({ gmail: "connected", phone: "off" });
  expect(JSON.stringify(status)).not.toContain("test-");
  await f.as.mutation(api.inboxGmail.disconnect, f.org);
  expect(await f.saved()).toBeNull();
  expect(await f.inspect()).toEqual(before);
  expect(mock).toHaveBeenCalledTimes(1);
});

test("no grant on denial, stale state, wrong address, wrong scope or company", async () => {
  const f = await fixture();
  const before = await f.inspect();
  await expect(f.other.as.mutation(api.inboxGmail.start, f.org)).rejects.toThrow();
  await expect(f.as.mutation(api.inboxGmail.start, { organizationId: f.other.organizationId })).rejects.toThrow();
  const stale = await f.start();
  const newest = await f.start();
  expect(await f.callback(stale)).toBe("expired");
  expect(await f.callback(newest, "error=access_denied")).toBe("denied");
  expect(fetch).not.toHaveBeenCalled();
  f.google("different@example.test");
  expect(await f.callback(await f.start())).toBe("wrong");
  f.google(email, "openid email https://www.googleapis.com/auth/gmail.send");
  expect(await f.callback(await f.start())).toBe("failed");
  const interrupted = await f.start();
  const id = await f.t.mutation(internal.inboxGmail.claim, { hash: await sha256(f.state(interrupted)) });
  await f.as.mutation(api.inboxGmail.disconnect, f.org);
  expect(await f.t.mutation(internal.inboxGmail.complete, { id: id!, email, refreshTokenEnc: "test" })).toBe("expired");
  expect(await f.saved()).toBeNull();
  expect(await f.inspect()).toEqual(before);
});
