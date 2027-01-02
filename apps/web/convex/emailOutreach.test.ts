import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";
import { warmupFor, recordHealth, type Warmup, addressFor, centralDay, isAutoReply, isOpen, plan, replyText, svixOk, tokenFrom } from "./lib/emailOutreach";
import { mailKey } from "./lib/outreach";
import { rawMessage } from "./lib/gmail";
import { open, seal } from "./lib/secretBox";
import { templateDraft, writeDraft } from "./lib/emailDraft";

const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)));
const WEBHOOK = `whsec_${btoa("webhook-secret-bytes-0123456789")}`;
// Tuesday Nov 10 2026, 10am Central.
const NOW = Date.parse("2026-11-10T16:00:00.000Z");

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const decode = (raw: string) => {
  const text = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
  // The parts are base64 too: read them back for the asserts.
  return text.replace(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g, (_m, b: string) => `\r\n${new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\r\n/g, "")), (c) => c.charCodeAt(0)))}\r\n--`);
};

describe("email outreach's rules", () => {
  test("a refresh token is sealed so it can be read back, and only with the key", async () => {
    const sealed = await seal("1//refresh-token", KEY);
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain("refresh");
    expect(await open(sealed, KEY)).toBe("1//refresh-token");
    await expect(open(sealed, btoa("x".repeat(32)))).rejects.toThrow();
  });

  test("the message: footer, unsubscribe headers, reply address and threading", () => {
    const raw = decode(
      rawMessage({
        from: { name: "Jo Webb (Webb Roofing)", email: "jo@gmail.com" },
        to: "owner@oakplaza.com",
        subject: "About 12 Midkiff Rd",
        body: "Hi Robert,\n\nA quick note.",
        footer: "Webb Roofing · 1 Main St, Midland, TX 79701",
        unsubscribeUrl: "https://x.convex.site/u/tok",
        replyTo: "r-tok@replies.webbleads.com",
        messageId: "<tok.1@replies.webbleads.com>",
        inReplyTo: "<tok.0@replies.webbleads.com>",
      }),
    );
    expect(raw).toContain("From: Jo Webb (Webb Roofing) <jo@gmail.com>");
    expect(raw).toContain("Reply-To: r-tok@replies.webbleads.com");
    expect(raw).toContain("List-Unsubscribe: <https://x.convex.site/u/tok>");
    expect(raw).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    expect(raw).toContain("In-Reply-To: <tok.0@replies.webbleads.com>");
    expect(raw).toContain("Webb Roofing · 1 Main St, Midland, TX 79701\nDon't want these emails? Unsubscribe: https://x.convex.site/u/tok");
    expect(raw).toContain('<a href="https://x.convex.site/u/tok"');
  });

  test("the plan: working hours on weekdays, the daily limit, a few minutes apart", () => {
    const rand = () => 0;
    // Friday 4:55pm Central: two fit today, the third goes Monday at 8.
    const friday = Date.parse("2026-11-13T22:55:00.000Z");
    const times = plan(3, { now: friday, cap: 30, rand });
    expect(times.every(isOpen)).toBe(true);
    expect(times.map(centralDay)).toEqual(["2026-11-13", "2026-11-13", "2026-11-16"]);
    expect(times[1] - times[0]).toBe(3 * 60 * 1000);
    // A day already holding 29 takes one more, then the next day.
    const capped = plan(3, { now: NOW, cap: 30, booked: { "2026-11-10": 29 }, rand });
    expect(capped.map(centralDay)).toEqual(["2026-11-10", "2026-11-11", "2026-11-11"]);
  });

  test("who's emailed at which address, and reading a reply", async () => {
    expect(addressFor([{ email: "Wrong@x.com", nameMatch: false }, { email: "maybe@x.com" }, { email: "Sure@X.com", verified: true }])).toBe("sure@x.com");
    expect(addressFor([{ email: "bad@x.com", verified: false }])).toBeUndefined();
    expect(replyText("Yes, call me Thursday.\n\nOn Tue, Nov 10, 2026 at 10:02 AM Jo <jo@gmail.com> wrote:\n> Hi Robert")).toBe("Yes, call me Thursday.");
    expect(isAutoReply("Automatic reply: About 12 Midkiff Rd")).toBe(true);
    expect(isAutoReply("Re: About 12 Midkiff Rd", { "Auto-Submitted": "auto-replied" })).toBe(true);
    expect(isAutoReply("Re: About 12 Midkiff Rd")).toBe(false);
    expect(tokenFrom(["Owner <someone@x.com>", "r-abcdefgh123@replies.webbleads.com"])).toBe("abcdefgh123");
    const body = '{"type":"email.received"}';
    const sig = await sign(body, "msg_1", Math.floor(NOW / 1000));
    expect(await svixOk(WEBHOOK, { id: "msg_1", timestamp: String(Math.floor(NOW / 1000)), signature: sig }, body, NOW)).toBe(true);
    expect(await svixOk(WEBHOOK, { id: "msg_1", timestamp: String(Math.floor(NOW / 1000)), signature: sig }, body + " ", NOW)).toBe(false);
  });

  test("a draft: Claude's when it answers, the template when there's no key", async () => {
    const input = {
      owner: { name: "Oak Plaza LLC", company: "Oak Plaza LLC", person: { name: "Robert Vance", source: "comptroller" }, property: { address: "12 Midkiff Rd", city: "Midland", state: "TX" }, mailing: { address: "1 Main St", city: "Dallas", state: "TX" } },
      why: "Commercial building worth $3M",
      signals: ["Code violation, Roof in disrepair, Oct 2026"],
      sender: { name: "Jo Webb", company: "Webb Roofing", trades: ["Roofing"], phone: "432-555-0100", city: "Midland" },
      followUps: 2,
    };
    const t = templateDraft(input);
    expect(t).toMatchObject({ subject: "About 12 Midkiff Rd", by: "template" });
    expect(t.body).toMatch(/^Hi Robert,/);
    expect(t.body).toContain("Roof in disrepair");
    expect(t.followUps).toHaveLength(2);
    expect(await writeDraft(input, vi.fn(), {})).toMatchObject({ by: "template" });
    const ask = vi.fn(async () => ({ content: [{ type: "text", text: JSON.stringify({ subject: "Re: The roof at 12 Midkiff", body: "Hi Robert, ...", follow_ups: ["Nudge one"] }) }], stop_reason: "end_turn" }));
    const d = await writeDraft(input, ask, { ANTHROPIC_API_KEY: "k" });
    // No "Re:" tricks on a first email; a missing follow-up comes from the template.
    expect(d).toMatchObject({ subject: "The roof at 12 Midkiff", body: "Hi Robert, ...", by: "claude" });
    expect(d.followUps[0]).toBe("Nudge one");
    expect(d.followUps[1]).toBe(t.followUps[1]);
  });
});

async function sign(body: string, id: string, ts: number) {
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(WEBHOOK.replace("whsec_", "")), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return `v1,${btoa(String.fromCharCode(...mac))}`;
}

async function company(t: ReturnType<typeof setup>) {
  const co = await signUp(t, "jo@webbroofing.example");
  await t.run(async (ctx) => {
    await ctx.db.patch(co.organizationId, { toolsUnlockedAt: "2026-10-01T00:00:00.000Z", name: "Webb Roofing", phone: "432-555-0100" });
    await ctx.db.patch(co.userId, { name: "Jo Webb" });
  });
  return co;
}

async function owner(t: ReturnType<typeof setup>, organizationId: Id<"organizations">, key: string, over: Record<string, unknown> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("outreachContacts", {
      organizationId,
      key,
      name: "Oak Plaza LLC",
      company: "Oak Plaza LLC",
      mailing: { address: "1 MAIN ST", city: "DALLAS", state: "TX", zip: "75201" },
      property: { parcelId: (await ctx.db.insert("parcels", { county: "Midland", cadId: `R-${key}`, useCode: "F1", siteAddress: "12 MIDKIFF RD", addressKey: "12 MIDKIFF RD", owner: "OAK PLAZA LLC", mailing: {}, ownerOccupied: false, companyOwned: true, importedAt: "2026-11-01T00:00:00.000Z" })) as Id<"parcels">, address: "12 Midkiff Rd", useCode: "F1", valueCents: 300_000_000 },
      properties: 1,
      totalValueCents: 300_000_000,
      why: "Commercial building worth $3M",
      kinds: ["commercial"],
      listIds: [],
      status: "new",
      person: { name: "Robert Vance", source: "comptroller" },
      emails: [{ email: `${key}@oakplaza.com`, source: "batchdata", verified: true }],
      createdAt: "2026-11-05T00:00:00.000Z",
      ...over,
    }),
  );
}

/** Google, answering the token call (with an id token for jo@gmail.com) and the send call. */
function fakeGoogle(opts: { revoked?: boolean } = {}) {
  const sent: Array<{ raw: string; threadId?: string }> = [];
  const idToken = `x.${btoa(JSON.stringify({ email: "jo@gmail.com", name: "Jo Webb" }))}.y`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        if (opts.revoked && String(init?.body).includes("refresh_token")) return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Token has been expired or revoked." }), { status: 400 });
        return new Response(JSON.stringify({ access_token: "ya29.access", expires_in: 3599, refresh_token: "1//refresh", scope: "openid email https://www.googleapis.com/auth/gmail.send", id_token: idToken }), { status: 200 });
      }
      if (url.startsWith("https://gmail.googleapis.com/")) {
        const body = JSON.parse(String(init?.body)) as { raw: string; threadId?: string };
        sent.push(body);
        return new Response(JSON.stringify({ id: `m${sent.length}`, threadId: body.threadId ?? `t${sent.length}` }), { status: 200 });
      }
      if (url.startsWith("https://api.resend.com/emails/receiving/")) {
        return new Response(JSON.stringify({ from: "Robert Vance <a@oakplaza.com>", subject: "Re: About 12 Midkiff Rd", text: "Sure, call me Thursday at 2.\n\nOn Tue, Nov 10, 2026 Jo wrote:\n> Hi Robert", headers: {} }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }),
  );
  return sent;
}

async function connect(t: ReturnType<typeof setup>, co: Awaited<ReturnType<typeof company>>) {
  const url = new URL(await co.as.mutation(api.emailOutreach.connectGmail, { organizationId: co.organizationId, returnTo: "/outreach" }));
  expect(url.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/gmail.send");
  expect(url.searchParams.get("access_type")).toBe("offline");
  expect(url.searchParams.get("prompt")?.split(" ").sort()).toEqual(["consent", "select_account"]);
  expect(url.searchParams.has("login_hint")).toBe(false);
  const res = await t.fetch(`/google/gmail/callback?state=${url.searchParams.get("state")}&code=4/abc`, { redirect: "manual" });
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toMatch(/\/outreach\?gmail=connected$/);
}

test("a one-time Gmail test checks the sender and recipient without starting Outreach", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("AUTH_GOOGLE_ID", "client");
  vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
  vi.stubEnv("MAILBOX_KEY", KEY);
  const t = setup();
  const co = await company(t);
  const organizationId = co.organizationId;
  const sent = fakeGoogle();
  await connect(t, co);
  const args = { organizationId, to: "test+check@example.org", expectedFrom: "jo@gmail.com" };
  const send = api.emailOutreach.sendTest;
  await expect(co.as.action(send, args)).rejects.toThrow(/street address/);
  await t.run(async ctx => ctx.db.patch(organizationId, { address: "1 Main St", city: "Midland", state: "TX" }));
  await expect(t.action(send, args)).rejects.toThrow();
  await expect(co.as.action(send, { ...args, expectedFrom: "other@example.org" })).rejects.toThrow(/connected Gmail/);
  for (const to of ["a@example.com,b@example.com", "a@example.com\r\nBcc: b@example.com", "bad"]) {
    await expect(co.as.action(send, { ...args, to })).rejects.toThrow(/one valid/);
  }
  await co.as.action(send, args);
  await expect(co.as.action(send, args)).rejects.toThrow(/minute/);
  expect(sent).toHaveLength(1);
  const mail = decode(sent[0].raw);
  expect(mail).toContain("jo@gmail.com");
  expect(mail).toContain("To: test+check@example.org");
  expect(mail).toContain("one-time test");
  expect(mail).toContain("1 Main St");
  expect(mail).not.toContain("Unsubscribe");
  await t.run(async ctx => {
    for (const table of ["emailCampaigns", "outreachEmails", "outreachContacts", "leads"] as const) {
      expect(await ctx.db.query(table).collect()).toHaveLength(0);
    }
  });
  vi.setSystemTime(Date.now() + 61_000);
  const blocked = fakeGoogle({ revoked: true });
  await expect(co.as.action(send, args)).rejects.toThrow(/Reconnect Gmail/);
  expect(blocked).toHaveLength(0);
});

describe("Gmail warm-up", () => {
  test("only completed active days count, with no idle jumps or cap override", () => {
    const box: { dailyCap: number; warmup?: Warmup } = { dailyCap: 30 };
    const day = 86_400_000;
    expect(warmupFor(box, NOW).limit).toBe(5);
    for (const offset of [0, 1, 2, 3, 6]) {
      for (let i = 0; i < 5; i++) box.warmup = recordHealth(box, NOW + offset * day, "accepted");
      expect(box.warmup?.limit).toBe(5);
    }
    expect(warmupFor(box, NOW + 7 * day)).toMatchObject({ limit: 10, cleanDays: 0 });
    expect(warmupFor(box, NOW + 30 * day).limit).toBe(10);
    expect(warmupFor({ ...box, dailyCap: 8 }, NOW + 7 * day).limit).toBe(8);
    expect(warmupFor({ dailyCap: 3 }, NOW).limit).toBe(3);
    box.warmup = recordHealth(box, NOW + 7 * day, "error");
    box.warmup = recordHealth(box, NOW + 7 * day, "accepted");
    expect(warmupFor(box, NOW + 8 * day)).toMatchObject({ limit: 5, cleanDays: 0 });
  });

  test("the sixth day expands a queued batch, then an error drops the limit and reserves a retry", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("AUTH_GOOGLE_ID", "client");
    vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
    vi.stubEnv("MAILBOX_KEY", KEY);
    const t = setup();
    const co = await company(t);
    const organizationId = co.organizationId;
    fakeGoogle();
    await connect(t, co);
    await t.run(async ctx => ctx.db.patch(organizationId, { address: "1 Main St", city: "Midland", state: "TX" }));
    const contactIds = [];
    for (let i = 0; i < 8; i++) contactIds.push(await owner(t, organizationId, "queue" + i));
    const { campaignId } = await co.as.mutation(api.emailOutreach.start, { organizationId, contactIds, followUps: false });
    await t.finishAllScheduledFunctions(() => {});
    await co.as.mutation(api.emailOutreach.approve, { organizationId, campaignId: campaignId! });
    const first = await t.run(async ctx => {
      const box = (await ctx.db.query("mailboxes").collect())[0];
      await ctx.db.patch(box._id, { warmup: { day: "2026-11-09", accepted: true, limit: 5, cleanDays: 4 } });
      return (await ctx.db.query("outreachEmails").collect()).find(e => e.sendAt === NOW)!;
    });
    const today = async () => (await t.run(async ctx => ctx.db.query("outreachEmails").collect())).filter(e => centralDay(e.sendAt!) === centralDay(NOW));
    const emailId = first._id;
    await t.mutation(internal.emailOutreach.claim, { emailId });
    expect(await today()).toHaveLength(8);
    await t.mutation(internal.emailOutreach.markFailed, { emailId, error: "temporary failure" });
    expect(await today()).toHaveLength(5);
    expect(await t.run(async ctx => ctx.db.get(emailId))).toMatchObject({ status: "scheduled", tries: 1 });
    const info = await co.as.query(api.emailOutreach.mailbox, { organizationId });
    expect(info.connected?.warmup).toMatchObject({ limit: 5, issue: "error", cleanDays: 0 });
  });

  test("caps an overdue queue, counts follow-ups and retries, and keeps progress on reconnect", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("AUTH_GOOGLE_ID", "client");
    vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
    vi.stubEnv("MAILBOX_KEY", KEY);
    const t = setup();
    const co = await company(t);
    const organizationId = co.organizationId;
    const sent = fakeGoogle();
    await connect(t, co);
    await t.run(async ctx => ctx.db.patch(organizationId, { address: "1 Main St", city: "Midland", state: "TX" }));
    const contactIds = [];
    for (let i = 0; i < 7; i++) contactIds.push(await owner(t, organizationId, "warm" + i));
    const { campaignId } = await co.as.mutation(api.emailOutreach.start, { organizationId, contactIds, followUps: false });
    await t.finishAllScheduledFunctions(() => {});
    const view = await co.as.query(api.emailOutreach.campaign, { organizationId, campaignId: campaignId! });
    expect(view.mailbox?.dailyCap).toBe(5);
    await co.as.mutation(api.emailOutreach.approve, { organizationId, campaignId: campaignId! });
    const rows = await t.run(async ctx => ctx.db.query("outreachEmails").collect());
    expect(rows.filter(r => centralDay(r.sendAt!) === centralDay(NOW))).toHaveLength(5);
    await t.run(async ctx => {
      for (const r of rows) await ctx.db.patch(r._id, { sendAt: NOW });
      await ctx.db.patch(rows[0]._id, { step: 1 });
      await ctx.db.patch(rows[1]._id, { tries: 1 });
    });
    expect(await t.action(internal.emailOutreach.sendDue, {})).toEqual({ sent: 5 });
    expect(sent).toHaveLength(5);
    const status = () => co.as.query(api.emailOutreach.mailbox, { organizationId });
    expect(await status()).toMatchObject({ today: 5, connected: { dailyCap: 30, warmup: { limit: 5, accepted: true } } });
    await co.as.mutation(api.emailOutreach.disconnect, { organizationId });
    vi.setSystemTime(NOW + 86_400_000);
    await connect(t, co);
    expect((await status()).connected?.warmup).toMatchObject({ limit: 5, cleanDays: 1 });
    await t.mutation(internal.emailOutreach.optOut, { token: rows[0].replyToken });
    expect((await status()).connected?.warmup).toMatchObject({ cleanDays: 0, issue: "unsubscribe" });
    await co.as.mutation(api.emailOutreach.setDailyCap, { organizationId, dailyCap: 2 });
    expect((await status()).connected?.warmup.limit).toBe(2);
  });
});

describe("emailing owners from the company's Gmail", () => {
  test("paused: nothing goes, not follow-ups, a retry or after reconnecting; resumed, each goes once", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("AUTH_GOOGLE_ID", "client");
    vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
    vi.stubEnv("MAILBOX_KEY", KEY);
    const t = setup();
    const co = await company(t);
    const organizationId = co.organizationId;
    const sent = fakeGoogle();
    await connect(t, co);
    await t.run(async (ctx) => ctx.db.patch(organizationId, { address: "1 Main St", city: "Midland", state: "TX" }));
    const ids = [await owner(t, organizationId, "pa"), await owner(t, organizationId, "pb"), await owner(t, organizationId, "pc", { emails: [{ email: "pc@oakplaza.com", source: "x" }] })];
    const { campaignId } = await co.as.mutation(api.emailOutreach.start, { organizationId, contactIds: ids, followUps: true });
    await t.finishAllScheduledFunctions(() => {});
    const view = await co.as.query(api.emailOutreach.campaign, { organizationId, campaignId: campaignId! });
    expect(view.owners.map((o) => o.unchecked).sort()).toEqual([false, false, true]);
    const pause = (paused: boolean) => co.as.mutation(api.emailOutreach.setPaused, { organizationId, paused });
    await pause(true);
    await expect(co.as.mutation(api.emailOutreach.approve, { organizationId, campaignId: campaignId! })).rejects.toThrow("Resume it first");
    await pause(false);
    await co.as.mutation(api.emailOutreach.approve, { organizationId, campaignId: campaignId! });
    const rows = () => t.run((ctx) => ctx.db.query("outreachEmails").collect());
    const firsts = (await rows()).filter((e) => e.step === 0);
    // One is with Google when it's paused, and another is failing there.
    await t.run(async (ctx) => { for (const e of firsts) await ctx.db.patch(e._id, { sendAt: NOW }); });
    expect(await t.mutation(internal.emailOutreach.claim, { emailId: firsts[0]._id })).not.toBeNull();
    expect(await t.mutation(internal.emailOutreach.claim, { emailId: firsts[1]._id })).not.toBeNull();
    await pause(true);
    const status = async (id: Id<"outreachEmails">) => (await rows()).find((e) => e._id === id)!.status;
    expect(await status(firsts[0]._id)).toBe("sending");
    expect(await status(firsts[2]._id)).toBe("paused");
    await t.mutation(internal.emailOutreach.markSent, { emailId: firsts[0]._id, gmailId: "m", threadId: "th", messageId: "<x>" });
    await t.mutation(internal.emailOutreach.markFailed, { emailId: firsts[1]._id, error: "busy" });
    await co.as.mutation(api.emailOutreach.setDailyCap, { organizationId, dailyCap: 20 });
    await co.as.mutation(api.emailOutreach.disconnect, { organizationId });
    await connect(t, co);
    expect((await co.as.query(api.emailOutreach.mailbox, { organizationId })).paused).toBe(true);
    expect((await rows()).filter((e) => e.status === "scheduled")).toEqual([]);
    vi.setSystemTime(NOW + 14 * 86_400_000);
    await t.action(internal.emailOutreach.sendDue, {});
    expect(sent).toEqual([]);

    vi.setSystemTime(NOW + 3_600_000);
    await pause(false);
    const after = await rows();
    expect(after.filter((e) => e.status === "scheduled")).toHaveLength(4);
    // Its follow-ups keep their days.
    expect(after.filter((e) => e.contactId === firsts[0].contactId && e.step > 0).every((e) => e.sendAt! > NOW + 2 * 86_400_000)).toBe(true);
    vi.setSystemTime(NOW + 7_200_000);
    await t.action(internal.emailOutreach.sendDue, {});
    await t.action(internal.emailOutreach.sendDue, {});
    expect(sent).toHaveLength(2);
    expect(await status(firsts[0]._id)).toBe("sent");
  });

  test("connect, draft, approve, send from Gmail with follow-ups planned; nothing for owners who can't be emailed", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("AUTH_GOOGLE_ID", "client");
    vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
    vi.stubEnv("MAILBOX_KEY", KEY);
    vi.stubEnv("REPLY_DOMAIN", "replies.webbleads.com");
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    const sent = fakeGoogle();

    // Before setup is complete, connecting says what's missing.
    vi.stubEnv("MAILBOX_KEY", "");
    await expect(co.as.mutation(api.emailOutreach.connectGmail, { organizationId: org })).rejects.toThrow(/MAILBOX_KEY/);
    vi.stubEnv("MAILBOX_KEY", KEY);
    await connect(t, co);
    await t.run(async (ctx) => {
      const [m] = await ctx.db.query("mailboxes").collect();
      expect(m).toMatchObject({ organizationId: org, email: "jo@gmail.com", dailyCap: 30 });
      expect(m.refreshTokenEnc).not.toContain("refresh");
      expect(await open(m.refreshTokenEnc, KEY)).toBe("1//refresh");
    });
    expect(await co.as.query(api.emailOutreach.mailbox, { organizationId: org })).toMatchObject({ connected: { email: "jo@gmail.com", dailyCap: 30 }, postal: null, replies: true });

    const a = await owner(t, org, "a");
    const none = await owner(t, org, "b", { emails: [] });
    const gone = await owner(t, org, "c");
    await t.run(async (ctx) => ctx.db.insert("emailOptOuts", { organizationId: org, email: "c@oakplaza.com", at: "2026-11-01T00:00:00.000Z", how: "unsubscribe" }));
    expect(await co.as.query(api.emailOutreach.check, { organizationId: org, contactIds: [a, none, gone] })).toEqual({
      count: 1,
      sample: 0,
      skipped: ["1 has no email yet: find phones & emails first", "1 asked not to be emailed"],
      left: [
        { why: "1 has no email yet: find phones & emails first", count: 1, owners: [{ id: none, name: expect.any(String) }] },
        { why: "1 asked not to be emailed", count: 1, owners: [{ id: gone, name: expect.any(String) }] },
      ],
    });
    // An owner whose only address is someone else's, or failed the check, has an email but isn't sent one; it says so rather than "no email yet".
    const theirs = await owner(t, org, "d", { emails: [{ email: "d@x.com", source: "batchdata", nameMatch: false }] });
    const failed = await owner(t, org, "e", { emails: [{ email: "e@x.com", source: "batchdata", grade: "F" }] });
    expect(await co.as.query(api.emailOutreach.check, { organizationId: org, contactIds: [a, theirs, failed] })).toMatchObject({
      count: 1,
      sample: 0,
      skipped: ["2 have only an address that failed the check or belongs to someone else"],
      // And who: each owner, with the address and what was wrong with it.
      left: [
        {
          why: "2 have only an address that failed the check or belongs to someone else",
          count: 2,
          owners: [
            { id: theirs, name: expect.any(String), note: "d@x.com: belongs to someone else" },
            { id: failed, name: expect.any(String), note: "e@x.com: failed the check" },
          ],
        },
      ],
    });

    const started = await co.as.mutation(api.emailOutreach.start, { organizationId: org, contactIds: [a, none, gone] });
    expect(started).toMatchObject({ count: 1, more: 0 });
    const campaignId = started.campaignId!;
    await t.finishAllScheduledFunctions(() => {});
    const view = await co.as.query(api.emailOutreach.campaign, { organizationId: org, campaignId });
    expect(view.status).toBe("review");
    expect(view.writing).toBe(0);
    expect(view.owners).toHaveLength(1);
    expect(view.owners[0]).toMatchObject({ name: "Robert Vance", to: "a@oakplaza.com", property: "12 Midkiff Rd" });
    expect(view.owners[0].emails.map((e) => [e.step, e.subject])).toEqual([
      [0, "About 12 Midkiff Rd"],
      [1, "Re: About 12 Midkiff Rd"],
      [2, "Re: About 12 Midkiff Rd"],
    ]);
    // Editing the first email's subject carries to the follow-ups.
    await co.as.mutation(api.emailOutreach.editDraft, { organizationId: org, emailId: view.owners[0].emails[0].id, subject: "Your roof at 12 Midkiff" });

    // No street address yet: the law's footer can't be written, so nothing is approved.
    await expect(co.as.mutation(api.emailOutreach.approve, { organizationId: org, campaignId })).rejects.toThrow(/street address/);
    await t.run(async (ctx) => ctx.db.patch(org, { address: "1 Main St", city: "Midland", state: "TX", zip: "79701" }));
    const approved = await co.as.mutation(api.emailOutreach.approve, { organizationId: org, campaignId });
    expect(approved.count).toBe(1);
    expect(isOpen(approved.first)).toBe(true);
    await t.run(async (ctx) => { expect((await ctx.db.get(a))!.email?.state).toBe("scheduled"); });

    // Its time comes: sent from Gmail, the owner marked emailed, the follow-ups planned 3 and 7 days on.
    vi.setSystemTime(approved.first + 1000);
    expect(await t.action(internal.emailOutreach.sendDue, {})).toEqual({ sent: 1 });
    expect(sent).toHaveLength(1);
    const mail = decode(sent[0].raw);
    expect(mail).toContain("Subject: Your roof at 12 Midkiff");
    expect(mail).toContain("To: a@oakplaza.com");
    expect(mail).toMatch(/Reply-To: r-[\w-]+@replies\.webbleads\.com/);
    expect(mail).toContain("Webb Roofing · 1 Main St, Midland, TX 79701");
    await t.run(async (ctx) => {
      expect((await ctx.db.get(a))!.email?.state).toBe("emailed");
      const emails = await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", a)).collect();
      const [first, f1, f2] = emails.sort((x, y) => x.step - y.step);
      expect(first).toMatchObject({ status: "sent", gmailId: "m1", threadId: "t1" });
      expect(f1).toMatchObject({ status: "scheduled", threadId: "t1", subject: "Re: Your roof at 12 Midkiff" });
      expect(Math.round((f1.sendAt! - approved.first) / 86_400_000)).toBe(3);
      expect(Math.round((f2.sendAt! - approved.first) / 86_400_000)).toBe(7);
    });
    // The first follow-up goes in the same Gmail thread.
    const f1At = await t.run(async (ctx) => (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", a)).collect()).find((e) => e.step === 1)!.sendAt!);
    vi.setSystemTime(f1At + 1000);
    expect(await t.action(internal.emailOutreach.sendDue, {})).toEqual({ sent: 1 });
    expect(sent[1].threadId).toBe("t1");
    expect(decode(sent[1].raw)).toMatch(/In-Reply-To: <[\w-]+\.0@replies\.webbleads\.com>/);
  });

  test("a reply: Replied, follow-ups stopped, to Leads with the reply, and the contractor told; an out-of-office changes nothing", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("AUTH_GOOGLE_ID", "client");
    vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
    vi.stubEnv("MAILBOX_KEY", KEY);
    vi.stubEnv("REPLY_DOMAIN", "replies.webbleads.com");
    vi.stubEnv("RESEND_WEBHOOK_SECRET", WEBHOOK);
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    fakeGoogle();
    await connect(t, co);
    await t.run(async (ctx) => ctx.db.patch(org, { address: "1 Main St", city: "Midland", state: "TX" }));
    const a = await owner(t, org, "a");
    const { campaignId } = await co.as.mutation(api.emailOutreach.start, { organizationId: org, contactIds: [a] });
    await t.finishAllScheduledFunctions(() => {});
    const approved = await co.as.mutation(api.emailOutreach.approve, { organizationId: org, campaignId: campaignId! });
    vi.setSystemTime(approved.first + 1000);
    await t.action(internal.emailOutreach.sendDue, {});
    const token = await t.run(async (ctx) => (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", a)).first())!.replyToken);

    const deliver = async (payload: object, opts: { badSig?: boolean } = {}) => {
      const body = JSON.stringify(payload);
      const ts = Math.floor(Date.now() / 1000);
      return t.fetch("/email/inbound", { method: "POST", headers: { "svix-id": "msg_1", "svix-timestamp": String(ts), "svix-signature": opts.badSig ? "v1,bad" : await sign(body, "msg_1", ts) }, body });
    };
    const event = { type: "email.received", data: { email_id: "in_1", from: "a@oakplaza.com", to: [`r-${token}@replies.webbleads.com`], subject: "Re: About 12 Midkiff Rd" } };
    expect((await deliver(event, { badSig: true })).status).toBe(403);
    expect((await deliver(event)).status).toBe(200);
    await t.finishAllScheduledFunctions(() => {});
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(a))!;
      expect(c.email).toMatchObject({ state: "replied", replyText: "Sure, call me Thursday at 2." });
      expect(c.status).toBe("lead");
      const lead = (await ctx.db.get(c.leadId!))!;
      expect(lead.notes).toContain('replied to your email: "Sure, call me Thursday at 2."');
      const emails = await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", a)).collect();
      expect(emails.filter((e) => e.step > 0).map((e) => e.status)).toEqual(["cancelled", "cancelled"]);
    });
    // The owner's sheet shows the email and the reply.
    const mine = await co.as.query(api.emailOutreach.ofOwner, { organizationId: org, contactId: a });
    expect(mine).toMatchObject({ state: "replied", replyText: "Sure, call me Thursday at 2." });
    expect(mine!.emails.map((e) => [e.step, e.status])).toEqual([[0, "sent"]]);

    // An out-of-office to another owner changes nothing.
    const b = await owner(t, org, "b");
    await t.run(async (ctx) => {
      const campaignId2 = await ctx.db.insert("emailCampaigns", { organizationId: org, createdBy: co.userId, createdAt: "2026-11-10T00:00:00.000Z", followUps: [], status: "sending" });
      await ctx.db.insert("outreachEmails", { organizationId: org, campaignId: campaignId2, contactId: b, step: 0, to: "b@oakplaza.com", subject: "Hi", body: "Hi", status: "sent", replyToken: "tokenforb123" });
    });
    expect(await t.mutation(internal.emailOutreach.recordReply, { token: "tokenforb123", from: "b@oakplaza.com", subject: "Automatic reply: Hi", text: "I'm away" })).toEqual({ ok: false, why: "auto-reply" });
    await t.run(async (ctx) => { expect((await ctx.db.get(b))!.email).toBeUndefined(); });
  });

  test("unsubscribe: the link asks, the one-click POST does it; that address is never emailed again", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    const a = await owner(t, org, "a");
    const token = await t.run(async (ctx) => {
      const campaignId = await ctx.db.insert("emailCampaigns", { organizationId: org, createdBy: co.userId, createdAt: "2026-11-10T00:00:00.000Z", followUps: [3], status: "sending" });
      await ctx.db.insert("outreachEmails", { organizationId: org, campaignId, contactId: a, step: 0, to: "a@oakplaza.com", subject: "Hi", body: "Hi", status: "sent", replyToken: "unsubtoken123" });
      await ctx.db.insert("outreachEmails", { organizationId: org, campaignId, contactId: a, step: 1, to: "a@oakplaza.com", subject: "Re: Hi", body: "Hi", status: "scheduled", sendAt: NOW + 3 * 86_400_000, replyToken: "unsubtoken123" });
      return "unsubtoken123";
    });
    const page = await t.fetch(`/u/${token}`);
    expect(await page.text()).toContain("Stop these emails?");
    await t.run(async (ctx) => { expect(await ctx.db.query("emailOptOuts").collect()).toHaveLength(0); });
    const done = await t.fetch(`/u/${token}`, { method: "POST" });
    expect(await done.text()).toContain("Webb Roofing won't email you again.");
    await t.run(async (ctx) => {
      expect(await ctx.db.query("emailOptOuts").collect()).toMatchObject([{ email: "a@oakplaza.com", how: "unsubscribe" }]);
      expect((await ctx.db.get(a))!.email?.state).toBe("opted_out");
      const f = (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", a)).collect()).find((e) => e.step === 1)!;
      expect(f.status).toBe("cancelled");
    });
    expect((await co.as.query(api.emailOutreach.check, { organizationId: org, contactIds: [a] })).skipped).toEqual(["1 asked not to be emailed"]);
  });

  test("Google takes the permission back: the mailbox shows as lost, sends wait, and a reconnect plans them again", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("AUTH_GOOGLE_ID", "client");
    vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
    vi.stubEnv("MAILBOX_KEY", KEY);
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    fakeGoogle();
    await connect(t, co);
    await t.run(async (ctx) => {
      await ctx.db.patch(org, { address: "1 Main St", city: "Midland", state: "TX" });
      // An expired access token, so the send has to refresh it.
      const [m] = await ctx.db.query("mailboxes").collect();
      await ctx.db.patch(m._id, { accessExpiresAt: 0 });
    });
    const a = await owner(t, org, "a");
    const { campaignId } = await co.as.mutation(api.emailOutreach.start, { organizationId: org, contactIds: [a], followUps: false });
    await t.finishAllScheduledFunctions(() => {});
    const approved = await co.as.mutation(api.emailOutreach.approve, { organizationId: org, campaignId: campaignId! });
    fakeGoogle({ revoked: true });
    vi.setSystemTime(approved.first + 1000);
    expect(await t.action(internal.emailOutreach.sendDue, {})).toEqual({ sent: 0 });
    expect(await co.as.query(api.emailOutreach.mailbox, { organizationId: org })).toMatchObject({ connected: null, lost: { email: "jo@gmail.com" } });
    await t.run(async (ctx) => { expect((await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", a)).first())!.status).toBe("paused"); });
    fakeGoogle();
    await connect(t, co);
    await t.run(async (ctx) => { expect((await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", a)).first())!.status).toBe("scheduled"); });
  });
});

describe("where email stands", () => {
  test("readiness counts who can be emailed and what setup is missing, without names", async () => {
    vi.stubEnv("AUTH_GOOGLE_ID", "");
    vi.stubEnv("REPLY_DOMAIN", "replies.example.org");
    const t = setup();
    const co = await company(t);
    await owner(t, co.organizationId, "ready");
    await owner(t, co.organizationId, "unverified", { emails: [{ email: "x@oakplaza.com", source: "tracerfy" }] });
    await owner(t, co.organizationId, "noemail", { emails: [] });
    await owner(t, co.organizationId, "bad", { emails: [{ email: "y@oakplaza.com", source: "tracerfy", nameMatch: false }] });
    await owner(t, co.organizationId, "done", { email: { state: "emailed", at: "2026-11-06T00:00:00.000Z" } });
    const r = await t.action(internal.emailOutreach.readiness, { organizationId: co.organizationId });
    expect(r.setupMissing.join(" ")).toContain("AUTH_GOOGLE_ID");
    expect(r.replies).toBe(true);
    expect(r.companies[0]).toMatchObject({ gmailConnected: false });
    expect(r.companies[0].owners).toEqual({ withEmail: 4, ready: 2, readyVerified: 1, readyWithPerson: 2, bad_email: 1, emailed: 1, personNoEmail: 1 });
    expect(r).toMatchObject({ addressCheck: false, emailFinder: false, sendingTool: false });
    expect(JSON.stringify(r)).not.toContain("Oak Plaza");
  });
});

describe("checking saved addresses", () => {
  const checkerSays = (by: Record<string, string>) => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const email = new URL(url).searchParams.get("email") ?? "";
        asked.push(email);
        if (by[email] === "broke") return new Response(JSON.stringify({ error: "Invalid API key or your account ran out of credits" }), { status: 200 });
        return new Response(JSON.stringify({ status: by[email] ?? "unknown" }), { status: 200 });
      }),
    );
    return asked;
  };
  const emailsOf = async (t: ReturnType<typeof setup>, id: Id<"outreachContacts">) => (await t.run((ctx) => ctx.db.get(id)))!.emails;

  test("good ones are verified, dead ones flagged and the next one tried; nothing is paid for twice", async () => {
    const t = setup();
    const co = await company(t);
    const already = await owner(t, co.organizationId, "already");
    const good = await owner(t, co.organizationId, "good", { emails: [{ email: "good@oakplaza.com", source: "tracerfy" }] });
    const dead = await owner(t, co.organizationId, "dead", { emails: [{ email: "dead@oakplaza.com", source: "tracerfy" }, { email: "next@oakplaza.com", source: "enformion" }] });
    const unsure = await owner(t, co.organizationId, "unsure", { emails: [{ email: "any@oakplaza.com", source: "tracerfy" }] });
    await owner(t, co.organizationId, "sent", { emails: [{ email: "sent@oakplaza.com", source: "tracerfy" }], email: { state: "emailed", at: "2026-11-06T00:00:00.000Z" } });

    // Without a checker: the count, and nothing asked.
    let asked = checkerSays({});
    expect(await t.action(internal.emailOutreach.checkAddresses, { dryRun: true })).toMatchObject({ owners: 3, checked: 0, dryRun: true, connected: false });
    expect(await t.action(internal.emailOutreach.checkAddresses, {})).toMatchObject({ checked: 0, left: 3, stopped: expect.stringContaining("ZEROBOUNCE_API_KEY") });
    expect(asked).toEqual([]);

    vi.stubEnv("ZEROBOUNCE_API_KEY", "zb-key");
    asked = checkerSays({ "good@oakplaza.com": "valid", "dead@oakplaza.com": "invalid", "next@oakplaza.com": "valid", "any@oakplaza.com": "catch-all" });
    const r = await t.action(internal.emailOutreach.checkAddresses, { organizationId: co.organizationId });
    expect(r).toEqual({ owners: 3, checked: 4, valid: 2, invalid: 1, unsure: 1, left: 0 });
    expect(JSON.stringify(r)).not.toContain("oakplaza");
    expect(await emailsOf(t, good)).toEqual([{ email: "good@oakplaza.com", source: "tracerfy", verified: true }]);
    expect(await emailsOf(t, dead)).toEqual([{ email: "dead@oakplaza.com", source: "tracerfy", verified: false }, { email: "next@oakplaza.com", source: "enformion", verified: true }]);
    expect(await emailsOf(t, unsure)).toEqual([{ email: "any@oakplaza.com", source: "tracerfy", checked: "catch-all" }]);
    expect(addressFor(await emailsOf(t, dead))).toBe("next@oakplaza.com");
    expect((await emailsOf(t, already))![0].verified).toBe(true);

    // A second run has nothing left to check.
    asked.length = 0;
    expect(await t.action(internal.emailOutreach.checkAddresses, {})).toMatchObject({ owners: 0, checked: 0, left: 0 });
    expect(asked).toEqual([]);
  });

  test("out of credit stops the run and keeps what was learned", async () => {
    vi.stubEnv("ZEROBOUNCE_API_KEY", "zb-key");
    const t = setup();
    const co = await company(t);
    const a = await owner(t, co.organizationId, "a", { emails: [{ email: "a@oakplaza.com", source: "tracerfy" }] });
    const b = await owner(t, co.organizationId, "b", { emails: [{ email: "b@oakplaza.com", source: "tracerfy" }] });
    checkerSays({ "a@oakplaza.com": "valid", "b@oakplaza.com": "broke" });
    const r = await t.action(internal.emailOutreach.checkAddresses, {});
    expect(r).toMatchObject({ checked: 1, valid: 1, left: 1, stopped: expect.stringContaining("credits") });
    expect((await emailsOf(t, a))![0].verified).toBe(true);
    expect(await emailsOf(t, b)).toEqual([{ email: "b@oakplaza.com", source: "tracerfy" }]);
  });
});

describe("drafting from a saved land list", () => {
  async function mixedOwner() {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    const t = setup();
    const { as, organizationId, userId } = await company(t);
    await t.run(async (ctx) => {
      for (const [useCode, siteAddress, marketValueCents] of [
        ["F1", "1 BUILDING DR", 60_000_000],
        ["C1", "2 LOT WAY", 2_000_000],
        ["D1", "3 FARM WAY", 4_000_000],
      ] as const) {
        await ctx.db.insert("parcels", {
          county: "Midland", cadId: useCode, useCode, siteAddress, addressKey: siteAddress, marketValueCents,
          owner: "TEST TRACTS LLC", ownerOccupied: false, companyOwned: true, mailing: { address: "1 BUILDING DR", city: "MIDLAND", state: "TX" },
          importedAt: "2026-11-01T00:00:00.000Z",
        });
      }
    });
    await t.mutation(internal.parcels.fileOwners, {});
    await t.finishAllScheduledFunctions(() => {});
    expect((await t.action(internal.outreachRebuild.rebuild, {})).error).toBeUndefined();
    await t.finishAllScheduledFunctions(() => {});
    await as.mutation(api.outreach.create, { organizationId, definition: { county: "Midland", who: "commercial" } });
    const { listId } = await as.mutation(api.outreach.create, { organizationId, definition: { county: "Midland", who: "land", land: "lot" } });
    const contact = await t.run((ctx) => ctx.db.query("outreachContacts").unique());
    expect(contact?.property?.useCode).toBe("F1");
    const id = contact!._id;
    await t.run((ctx) => ctx.db.patch(id, {
      emails: [{ email: "owner@tracts.invalid", source: "batchdata", verified: true }],
      research: { question: "What do they own?", answer: "Building on 1 Building Dr", sources: [], at: "2026-11-01" },
      signals: [{ kind: "code_violation", detail: "Roof damage", date: "2026-11-01", importedAt: "2026-11-02" }],
    }));
    const input = { organizationId, listId, contactIds: [id] };
    return { t, as, organizationId, userId, id, input };
  }

  test("Gmail and Smartlead use only the selected lot for a shared owner, including replies", async () => {
    const { t, as, organizationId, id, input } = await mixedOwner();
    const plan = await t.query(internal.sendingTool.pushPlan, { ...input, includeUnsure: false });
    expect(plan.owners[0]).toMatchObject({
      owner: { property: "2 Lot Way", why: expect.stringMatching(/vacant lot/i) },
      facts: { signals: [], mailing: {}, land: true },
      listContext: { property: { useCode: "C1" }, totalValueCents: 2_000_000 },
    });
    expect(JSON.stringify(plan.owners)).not.toMatch(/Building Dr|Farm Way|Roof damage/i);

    const { land } = await as.query(api.emailOutreach.template, { organizationId });
    const { campaignId } = await as.mutation(api.emailOutreach.start, { ...input, useTemplate: true, campaignTemplate: land });
    await t.finishAllScheduledFunctions(() => {});
    const view = await as.query(api.emailOutreach.campaign, { organizationId, campaignId: campaignId! });
    expect(view.status).toBe("review");
    expect(view.owners[0].property).toBe("2 Lot Way");
    expect(view.owners[0].emails).toHaveLength(3);
    for (const email of view.owners[0].emails) {
      expect(email.body).toContain("2 Lot Way");
      expect(email.subject).toContain("2 Lot Way");
      expect(email.body).not.toMatch(/Building Dr|Farm Way|Roof damage/i);
    }
    const message = await t.run((ctx) => ctx.db.get(view.owners[0].emails[0].id));
    const reply = await t.mutation(internal.emailOutreach.recordReply, { token: message!.replyToken, from: "owner@tracts.invalid", text: "Yes, I can answer questions." });
    expect(reply.ok).toBe(true);
    const lead = await t.run((ctx) => ctx.db.query("leads").unique());
    expect(lead?.address).toBe("2 Lot Way");
    expect(lead?.notes).toMatch(/vacant lot/i);
    expect((await t.run((ctx) => ctx.db.get(id)))?.property?.useCode).toBe("F1");
  });

  test("a parcel that changes hands or becomes a building stops a draft, approval, send or push", async () => {
    const { t, as, organizationId, userId, input } = await mixedOwner();
    const lot = await t.run(async (ctx) => {
      await ctx.db.insert("mailboxes", { organizationId, userId, email: "test@sender.invalid", refreshTokenEnc: "test", dailyCap: 20, connectedAt: "2026-11-01" });
      await ctx.db.patch(organizationId, { address: "1 Main St", city: "Midland", state: "TX" });
      return (await ctx.db.query("parcels").withIndex("by_cad_id", (q) => q.eq("cadId", "C1")).unique())!;
    });
    const { campaignId } = await as.mutation(api.emailOutreach.start, input);
    await t.finishAllScheduledFunctions(() => {});
    const view = await as.query(api.emailOutreach.campaign, { organizationId, campaignId: campaignId! });
    expect(view.owners[0].emails[0].body).toContain("land at 2 Lot Way");
    const approve = () => as.mutation(api.emailOutreach.approve, { organizationId, campaignId: campaignId! });
    await t.run((ctx) => ctx.db.patch(lot._id, { useCode: "A1" }));
    await expect(approve()).rejects.toThrow(/no longer matches/);
    await expect(as.mutation(api.emailOutreach.start, input)).rejects.toThrow(/no longer matches/);
    await expect(t.query(internal.sendingTool.pushPlan, { ...input, includeUnsure: false })).rejects.toThrow(/no longer matches/);
    await t.run((ctx) => ctx.db.patch(lot._id, { useCode: "C1" }));
    expect((await approve()).count).toBe(1);
    await t.run((ctx) => ctx.db.patch(lot._id, { owner: "NEW OWNER", ownerKey: "NEW OWNER|" }));
    expect(await t.mutation(internal.emailOutreach.claim, { emailId: view.owners[0].emails[0].id })).toBeNull();
    expect((await t.run((ctx) => ctx.db.query("outreachEmails").collect())).map((e) => e.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
  });

  test("a foreign or unrelated list is rejected before drafting or preparing a push", async () => {
    const t = setup();
    const { as, organizationId } = await company(t);
    const other = await signUp(t, "other@example.org");
    const contactId = await owner(t, organizationId, "elsewhere");
    for (const org of [organizationId, other.organizationId]) {
      const listId = await t.run((ctx) => ctx.db.insert("outreachLists", {
        organizationId: org, title: "Lots", definition: { county: "Midland", who: "land", land: "lot" },
        rowCount: 0, done: 0, truncated: false, createdBy: other.userId, createdAt: "2026-11-01",
      }));
      const args = { organizationId, contactIds: [contactId], listId };
      await expect(as.mutation(api.emailOutreach.start, args)).rejects.toThrow(/list/);
      await expect(t.query(internal.sendingTool.pushPlan, { ...args, includeUnsure: false })).rejects.toThrow(/list/);
    }
    expect(await t.run((ctx) => ctx.db.query("outreachEmails").collect())).toEqual([]);
  });
});

describe("the company's own template", () => {
  test("starts as the starter emails, refuses a fill-in that doesn't exist, and fills each owner's drafts", async () => {
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    const a = await owner(t, org, "a");
    const b = await owner(t, org, "b", { person: undefined, name: "NUKA HIVA LLC", company: "NUKA HIVA LLC" });

    const starter = await co.as.query(api.emailOutreach.template, { organizationId: org });
    expect(starter).toMatchObject({ saved: false, subject: "About {{property_address}}", fillIns: ["first_name", "company_name", "property_address", "city", "opening_line", "why"] });
    expect(starter.body).toContain("I'm Jo with Webb Roofing.");
    expect(starter.followUps).toHaveLength(2);
    // Nothing saved yet: a batch can't be started from a template.
    await expect(co.as.mutation(api.emailOutreach.start, { organizationId: org, contactIds: [a], useTemplate: true })).rejects.toThrow(/Save your template first/);

    const mine = { subject: "Re: Painting at {{property_address}}", body: "Hi {{ first_name }},\n\n{{opening_line}}\n\nWe paint buildings like {{company_name}}'s in {{city}}.\n\nJo", followUps: ["Hi {{first_name}}, any thoughts on {{property_address}}?", "Last note, {{first_name}}."] };
    await expect(co.as.mutation(api.emailOutreach.saveTemplate, { organizationId: org, ...mine, body: "Hi {{frist_name}}" })).rejects.toThrow(/\{\{frist_name\}\} isn't a fill-in/);
    await expect(co.as.mutation(api.emailOutreach.saveTemplate, { organizationId: org, ...mine, body: "Hi {{first_name}" })).rejects.toThrow(/on its own/);
    await expect(co.as.mutation(api.emailOutreach.saveTemplate, { organizationId: org, ...mine, followUps: ["One only"] })).rejects.toThrow(/both follow-ups/);
    await co.as.mutation(api.emailOutreach.saveTemplate, { organizationId: org, ...mine });
    // "Re:" on a first email is a trick: it's taken off.
    expect(await co.as.query(api.emailOutreach.template, { organizationId: org })).toMatchObject({ saved: true, subject: "Painting at {{property_address}}", body: mine.body });

    const started = await co.as.mutation(api.emailOutreach.start, { organizationId: org, contactIds: [a, b], useTemplate: true });
    expect(started.count).toBe(2);
    // The template is edited after the batch began: the batch keeps the one it started with.
    await co.as.mutation(api.emailOutreach.saveTemplate, { organizationId: org, ...mine, subject: "Changed" });
    await t.finishAllScheduledFunctions(() => {});
    const view = await co.as.query(api.emailOutreach.campaign, { organizationId: org, campaignId: started.campaignId! });
    expect(view.status).toBe("review");
    const [first, second] = view.owners;
    expect(first.emails.map((e) => [e.step, e.subject, e.body])).toEqual([
      [0, "Painting at 12 Midkiff Rd", "Hi Robert,\n\nI'm reaching out about your property at 12 Midkiff Rd.\n\nWe paint buildings like Oak Plaza LLC's in Midland.\n\nJo"],
      [1, "Re: Painting at 12 Midkiff Rd", "Hi Robert, any thoughts on 12 Midkiff Rd?"],
      [2, "Re: Painting at 12 Midkiff Rd", "Last note, Robert."],
    ]);
    // A company with nobody named is greeted plainly, never with a hole.
    expect(second.emails[0].body).toContain("Hi there,");
    expect(second.emails[0].body).toContain("NUKA HIVA LLC's");
    expect(JSON.stringify(view.owners)).not.toContain("{{");

    // With follow-ups off, only the first email is drafted.
    const c = await owner(t, org, "c");
    const solo = await co.as.mutation(api.emailOutreach.start, { organizationId: org, contactIds: [c], followUps: false, useTemplate: true });
    await t.finishAllScheduledFunctions(() => {});
    expect((await co.as.query(api.emailOutreach.campaign, { organizationId: org, campaignId: solo.campaignId! })).owners[0].emails.map((e) => e.subject)).toEqual(["Changed"]);
  });

  test("the opening sentence is written for each owner when the template asks for one", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ content: [{ type: "text", text: "I noticed the commercial building at 12 Midkiff Rd and wanted to introduce our crew." }], stop_reason: "end_turn" }), { status: 200 })),
    );
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    const a = await owner(t, org, "a");
    await co.as.mutation(api.emailOutreach.saveTemplate, { organizationId: org, subject: "About {{property_address}}", body: "Hi {{first_name}},\n\n{{opening_line}}\n\nJo", followUps: ["One", "Two"] });
    const { campaignId } = await co.as.mutation(api.emailOutreach.start, { organizationId: org, contactIds: [a], useTemplate: true });
    await t.finishAllScheduledFunctions(() => {});
    const view = await co.as.query(api.emailOutreach.campaign, { organizationId: org, campaignId: campaignId! });
    expect(view.owners[0].emails[0].body).toBe("Hi Robert,\n\nI noticed the commercial building at 12 Midkiff Rd and wanted to introduce our crew.\n\nJo");
    // A template without the fill-in asks the assistant for nothing.
    (globalThis.fetch as unknown as { mockClear: () => void }).mockClear();
    await co.as.mutation(api.emailOutreach.saveTemplate, { organizationId: org, subject: "Hello", body: "Hi {{first_name}}", followUps: ["One", "Two"] });
    const b = await owner(t, org, "b");
    await co.as.mutation(api.emailOutreach.start, { organizationId: org, contactIds: [b], useTemplate: true });
    await t.finishAllScheduledFunctions(() => {});
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("CSV campaign review", () => {
  test("previews without writing, skips repeats and opt-outs, resumes drafts and never books a send", async () => {
    const t = setup();
    const co = await company(t);
    const { organizationId } = co;
    await t.run((ctx) => ctx.db.insert("emailOptOuts", { organizationId, email: "stop@office.biz", at: new Date().toISOString(), how: "reply" }));
    const csv =
      '\uFEFFProspect,Email,Subject,Body,Status,Footer\r\n"Oak, LLC",Jo@Office.biz,Hello,"Hi, Jo\n""Quote""",scheduled,ignore\r\nRepeat,jo@office.biz,x,y,,\r\nStop,stop@office.biz,x,y,,';
    const input = { organizationId, csv };
    const other = await signUp(t, "other@different.example");
    await expect(other.as.query(api.emailOutreach.previewImport, input)).rejects.toThrow();
    await expect(other.as.mutation(api.emailOutreach.saveImport, input)).rejects.toThrow();
    const preview = await co.as.query(api.emailOutreach.previewImport, input);
    expect(preview.ready).toHaveLength(1);
    expect(preview.skipped).toHaveLength(2);
    expect(await t.run((ctx) => ctx.db.query("outreachContacts").collect())).toHaveLength(0);
    await expect(t.mutation(api.emailOutreach.saveImport, input)).rejects.toThrow();
    const { campaignId } = await co.as.mutation(api.emailOutreach.saveImport, input);
    expect(await co.as.query(api.emailOutreach.savedImports, { organizationId })).toMatchObject([{ id: campaignId }]);
    await expect(co.as.mutation(api.emailOutreach.saveImport, input)).rejects.toThrow(/No new recipients/);
    const emails = await t.run((ctx) => ctx.db.query("outreachEmails").collect());
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ to: "jo@office.biz", status: "draft", step: 0, body: 'Hi, Jo\n"Quote"' });
    expect(emails[0].sendAt).toBeUndefined();
    await co.as.mutation(api.emailOutreach.discard, { organizationId, campaignId });
    expect(await co.as.query(api.emailOutreach.savedImports, { organizationId })).toEqual([]);
    expect((await co.as.query(api.emailOutreach.previewImport, input)).ready).toHaveLength(1);
  });
  test("rejects malformed CSV and header injection atomically", async () => {
    const t = setup();
    const { as, organizationId } = await company(t);
    for (const tail of ["a,b,c,d", 'a,user@office.biz,"Hi\nBcc: evil",test', 'a,user@office.biz,x,"unfinished']) {
      await expect(
        as.mutation(api.emailOutreach.saveImport, { organizationId, csv: "Prospect,Email,Subject,Body\nGood,g@office.biz,x,y\n" + tail }),
      ).rejects.toThrow();
    }
    expect(await t.run((ctx) => ctx.db.query("emailCampaigns").collect())).toEqual([]);
  });
});

describe("contacts found under another officer", () => {
  const alternate = { matchedOfficer: "Pat Lane", email: "pat@oakplaza.test", source: "enformion", verified: true };
  const primary = { matchedOfficer: "Robert Vance", email: "rob@oakplaza.test", source: "enformion", verified: true };
  const phone = { matchedOfficer: "Pat Lane", number: "4325550156", type: "mobile" as const, source: "tracerfy" };

  test("an unlabelled duplicate cannot turn an alternate into a primary recipient", () => {
    expect(addressFor([alternate], primary.matchedOfficer)).toBeUndefined();
    expect(addressFor([alternate, { email: " PAT@OAKPLAZA.TEST " }], primary.matchedOfficer)).toBeUndefined();
    expect(addressFor([alternate, primary], " Robert   VANCE ")).toBe(primary.email);
    expect(addressFor([primary], "Robert Vance Jr.")).toBeUndefined();
    expect(addressFor([{ ...primary, matchedOfficer: "Dana Reyes" }], "Reyes, Dana")).toBe(primary.email);
    const junior = { ...primary, matchedOfficer: "Dana L Reyes Jr" };
    expect(addressFor([junior], "Reyes, Dana L., Jr.")).toBe(primary.email);
    expect(addressFor([junior], "Reyes, Dana L. Sr.")).toBeUndefined();
    expect(addressFor([junior], "Reyes, Dana")).toBeUndefined();
    expect(addressFor([primary])).toBeUndefined();
  });

  test("no alternate greeting, Smartlead handoff, shared lookup, or primary lead attribution", async () => {
    const t = setup();
    const { as, organizationId } = await company(t);
    const mail = mailKey({ address: "1 MAIN ST", zip: "75201" });
    const stamp = { status: "found", source: "tracerfy", at: new Date(NOW).toISOString() };
    const contactId = await owner(t, organizationId, "alternate", { emails: [alternate], phones: [phone], mail,
      enrichment: { person: stamp, phone: stamp, email: stamp } });
    const other = await owner(t, organizationId, "sister", { mail, emails: [] });
    const args = { organizationId, contactIds: [contactId] };
    expect(await as.query(api.emailOutreach.check, args)).toMatchObject({ count: 0, skipped: [expect.stringMatching(/different decision maker/)] });
    expect(await as.mutation(api.emailOutreach.start, args)).toMatchObject({ count: 0, campaignId: null });
    expect(await t.query(internal.sendingTool.pushPlan, { ...args, includeUnsure: true })).toMatchObject({ owners: [] });
    const person = { name: "Robert Vance", source: "comptroller" };
    for (const field of ["phone", "email"] as const)
      expect(await t.query(internal.outreach.sharedLookup, { contactId: other, person, field })).toBeNull();
    const leadId = await as.mutation(api.outreach.sendToLeads, { organizationId, contactId });
    const lead = await t.run(ctx => ctx.db.get(leadId));
    expect(lead?.name).toBe("Robert Vance");
    expect(lead?.phone).toBeUndefined();
    expect(lead?.email).toBeUndefined();
    await t.run(ctx => ctx.db.patch(contactId, { emails: [alternate, primary] }));
    const shared = await t.query(internal.outreach.sharedLookup, { contactId: other, person, field: "email" });
    expect(shared?.emails).toEqual([primary]);
  });

  test("an existing draft or follow-up cannot go out after the officer attribution changes", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const t = setup();
    const { as, organizationId, userId } = await company(t);
    const contactId = await owner(t, organizationId, "change", { emails: [alternate, primary] });
    const { campaignId } = await as.mutation(api.emailOutreach.start, { organizationId, contactIds: [contactId] });
    const args = { campaignId: campaignId! };
    const jobs = await t.query(internal.emailOutreach.draftJobs, args);
    expect(jobs).toMatchObject([{ to: primary.email, input: { owner: { person: { name: "Robert Vance" } } } }]);
    const emailId = jobs[0].emailId;
    await t.mutation(internal.emailOutreach.fillDraft, { emailId, subject: "Hello", body: "Hi Robert", followUps: ["Hi Robert again"], by: "template" });
    await t.mutation(internal.emailOutreach.doneDrafting, args);
    const picks = [{ contactId, to: primary.email, name: primary.matchedOfficer }];
    expect(await t.query(internal.sendingTool.checkOfficers, { organizationId, picks })).toBe(true);
    await t.run(async ctx => {
      await ctx.db.patch(organizationId, { address: "1 Example St", city: "Midland", state: "TX", zip: "79701" });
      await ctx.db.insert("mailboxes", { organizationId, userId, dailyCap: 5, email: "test@mock.test",
        refreshTokenEnc: "inert", connectedAt: new Date(NOW).toISOString() });
      await ctx.db.patch(contactId, { emails: [{ ...primary, matchedOfficer: alternate.matchedOfficer }] });
    });
    expect(await t.query(internal.sendingTool.checkOfficers, { organizationId, picks })).toBe(false);
    await expect(as.mutation(api.emailOutreach.approve, { ...args, organizationId })).rejects.toThrow(/recipient changed/i);
    await t.run(ctx => ctx.db.patch(emailId, { status: "scheduled", sendAt: NOW }));
    expect(await t.mutation(internal.emailOutreach.claim, { emailId })).toBeNull();
    expect((await t.run(ctx => ctx.db.query("outreachEmails").collect())).map(e => e.status)).toEqual(["cancelled", "cancelled"]);
    vi.clearAllTimers();
  });
});
