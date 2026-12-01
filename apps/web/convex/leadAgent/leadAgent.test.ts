import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { forbiddenIn, promisesIn } from "../lib/ads";
import { DEFAULT_HOURS, canSendAt, claimsHuman, dayBeforeMorning, emailStopWord, isOurs, nextAllowed, openSlots, stateInWords } from "../lib/leadAgent";
import { wallClock } from "../recruiting/lib/time";
import { twilioSignature } from "../recruiting/lib/texts";
import { setup, signUp } from "../test.setup";
import { replyProblems } from "./agent";
import { handOffLine } from "./brief";

// Claude, played from a script: each call takes the next step. A step can look at the request first, or throw.
type Req = { system: string; messages: Anthropic.MessageParam[]; tools: Anthropic.Tool[] };
type Step = Anthropic.Message | ((req: Req) => Anthropic.Message);
const claude = vi.hoisted(() => ({ script: [] as unknown[], calls: [] as Array<{ system: string; messages: Array<{ role: string; content: unknown }>; tools: Array<{ name: string }> }> }));
vi.mock("./claude", () => ({
  MODEL: () => "test-model",
  createMessage: async (req: Req) => {
    claude.calls.push(JSON.parse(JSON.stringify(req)));
    const next = claude.script.shift() as Step | undefined;
    if (!next) throw new Error("fake Claude: the script ran out");
    return typeof next === "function" ? next(req) : next;
  },
}));

let n = 0;
const message = (content: Anthropic.ContentBlock[], stop: Anthropic.StopReason): Anthropic.Message =>
  ({ id: `msg_${++n}`, type: "message", role: "assistant", model: "test-model", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as Anthropic.Message;
const say = (text: string) => message([{ type: "text", text, citations: null } as Anthropic.TextBlock], "end_turn");
const use = (name: string, input: Record<string, unknown> = {}) => message([{ type: "tool_use", id: `tu_${++n}`, name, input } as Anthropic.ToolUseBlock], "tool_use");
const script = (...steps: Step[]) => claude.script.push(...steps);

// Monday Nov 9 2026, 10am in Chicago: inside sending hours.
const MONDAY_10AM_CT = Date.parse("2026-11-09T16:00:00.000Z");
const TZ = "America/Chicago";
const HOUR = 3_600_000;
const BRAND = "GoodFit Painting";
const LINE = handOffLine(BRAND);
const DANA = { phone: "+14325550101", email: "dana@example.com" };
const WEBHOOK_URL = "https://example.convex.site/twilio/sms";
const WEBHOOK_SECRET = `whsec_${btoa("webhook-secret-bytes-0123456789")}`;

type T = ReturnType<typeof setup>;

/** Twilio and Resend, stubbed: what was texted, and what was emailed (to homeowners and to staff). */
function stubNet(opts: { received?: Record<string, { from: string; subject: string; text: string }> } = {}) {
  const texts: Array<{ to: string; body: string }> = [];
  const emails: Array<{ to: string[]; subject: string; text: string; replyTo?: string; from: string; key: string }> = [];
  /** The key each received email was read back with. */
  const reads: string[] = [];
  const keyOf = (init?: RequestInit) => String((init?.headers as Record<string, string> | undefined)?.authorization ?? "").replace("Bearer ", "");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("api.twilio.com")) {
        const p = new URLSearchParams(String(init!.body));
        texts.push({ to: p.get("To")!, body: p.get("Body")! });
        return new Response(JSON.stringify({ sid: `SM${texts.length}` }), { status: 201 });
      }
      if (u.includes("api.resend.com/emails/receiving/")) {
        reads.push(keyOf(init));
        return new Response(JSON.stringify(opts.received?.[u.split("/").pop()!] ?? {}));
      }
      if (u.includes("api.resend.com/emails")) {
        const b = JSON.parse(String(init!.body));
        emails.push({ to: b.to, subject: b.subject, text: b.text, replyTo: b.reply_to, from: b.from, key: keyOf(init) });
        return new Response(JSON.stringify({ id: `em_${emails.length}` }));
      }
      throw new Error(`unexpected fetch to ${u}`);
    }),
  );
  /** Emails to a homeowner, not the ones telling staff. */
  const toHomeowner = (email = DANA.email) => emails.filter((e) => e.to.includes(email));
  const toStaff = () => emails.filter((e) => e.to.includes("owner@goodfit.example"));
  return { texts, emails, reads, toHomeowner, toStaff };
}

/** Lets scheduled work due in the next `ms` run, and what that schedules in turn, without jumping to far-off reminders. */
async function tick(t: T, ms = 0) {
  if (ms) vi.advanceTimersByTime(ms);
  for (let i = 0; i < 6; i++) {
    vi.advanceTimersByTime(20);
    await t.finishInProgressScheduledFunctions();
  }
}
/** Lets the clock run to a moment, firing what falls due on the way. */
const goTo = (iso: string) => vi.advanceTimersByTime(Date.parse(iso) - Date.now());
/** Long enough for a first message (it goes one to two minutes after the form). */
const FIRST = 125_000;

async function world(settings: { enabled?: boolean; smsEnabled?: boolean; emailEnabled?: boolean } = { enabled: true }) {
  const t = setup();
  const net = stubNet();
  const owner = await signUp(t, "owner@goodfit.example", { role: "super_admin" });
  if (Object.keys(settings).length) await owner.as.mutation(api.leadAgent.settings.save, settings);
  let leads = 0;
  /** A lead arriving from a Meta form, as the webhook and the Meta pull hand it to intake. */
  const lead = async (over: Record<string, unknown> = {}) =>
    (
      await t.mutation(internal.intake.receive, {
        payload: { full_name: "Dana Reyes", phone_number: "432-555-0101", email: DANA.email, city: "Midland", zip_code: "79705", leadgen_id: `L${++leads}`, campaign_name: "Painting leads", consent: "yes", ...over },
        source: "meta",
      })
    ).id as Id<"intakeLeads">;
  const sms = async (body: string, from = DANA.phone) => {
    const params = { From: from, To: "+14325559999", Body: body, MessageSid: `SM-in-${++n}` };
    const sig = await twilioSignature("tok", WEBHOOK_URL, params);
    return t.fetch("/twilio/sms", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig }, body: new URLSearchParams(params).toString() });
  };
  const thread = (id: Id<"intakeLeads">) =>
    t.run(async (ctx) => {
      const th = (await ctx.db.query("leadThreads").withIndex("by_intake", (q) => q.eq("intakeLeadId", id)).first())!;
      const messages = th ? await ctx.db.query("leadMessages").withIndex("by_thread", (q) => q.eq("threadId", th._id)).collect() : [];
      return { ...th, messages, attempts: (await ctx.db.get(id))!.attempts };
    });
  const sweep = async () => {
    await t.mutation(internal.leadAgent.followups.sweep, {});
    await tick(t);
  };
  return { t, net, owner, lead, sms, thread, sweep };
}

beforeEach(() => {
  for (const [k, val] of Object.entries({
    TWILIO_ACCOUNT_SID: "AC1",
    TWILIO_AUTH_TOKEN: "tok",
    TWILIO_FROM: "+14325559999",
    TWILIO_WEBHOOK_URL: WEBHOOK_URL,
    RESEND_API_KEY: "re_test",
    RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET,
    REPLY_DOMAIN: "reply.goodfit.example",
    ANTHROPIC_API_KEY: "test-key",
    CONSUMER_BRAND: BRAND,
  }))
    vi.stubEnv(k, val);
  vi.useFakeTimers({ now: MONDAY_10AM_CT, toFake: ["Date", "setTimeout", "clearTimeout"] });
  claude.script.length = 0;
  claude.calls.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the pure rules", () => {
  test("a lead is ours by city or by ZIP: Midland and Odessa only", () => {
    expect(isOurs({ city: "Midland" })).toBe(true);
    expect(isOurs({ city: "  odessa, TX " })).toBe(true);
    expect(isOurs({ city: "MIDLAND TX", zip: "75001" })).toBe(true);
    expect(isOurs({ zip: "79701" })).toBe(true);
    expect(isOurs({ zip: "79712" })).toBe(true);
    expect(isOurs({ zip: "79760-1234" })).toBe(true);
    expect(isOurs({ zip: "79769" })).toBe(true);
    expect(isOurs({ zip: "79713" })).toBe(false);
    expect(isOurs({ zip: "79759" })).toBe(false);
    expect(isOurs({ city: "Lubbock", zip: "79401" })).toBe(false);
    expect(isOurs({ city: "Big Spring" })).toBe(false);
    expect(isOurs({})).toBe(false);
    expect(isOurs({ city: null, zip: "abc" })).toBe(false);
  });

  test("open times: inside the weekly hours, a visit long, at least 18 hours out, two weeks ahead, never on a booked one", () => {
    const slots = openSlots({ hours: DEFAULT_HOURS, visitMinutes: 60, timezone: TZ, booked: [], now: MONDAY_10AM_CT });
    // Monday 5pm and 6pm are under 18 hours away: the first is Tuesday 5pm.
    expect(slots[0].start).toBe("2026-11-10T23:00:00.000Z");
    expect(slots[1].start).toBe("2026-11-11T00:00:00.000Z");
    for (const s of slots) {
      const at = wallClock(new Date(s.start), TZ);
      const day = new Date(Date.UTC(at.year, at.month - 1, at.day)).getUTCDay();
      expect(Date.parse(s.start)).toBeGreaterThanOrEqual(MONDAY_10AM_CT + 18 * HOUR);
      expect(Date.parse(s.start)).toBeLessThanOrEqual(MONDAY_10AM_CT + 14 * 24 * HOUR);
      expect(Date.parse(s.end) - Date.parse(s.start)).toBe(HOUR);
      expect(day).not.toBe(0);
      if (day === 6) expect(at.hour >= 9 && at.hour <= 14).toBe(true);
      else expect([17, 18]).toContain(at.hour);
      expect(at.minute).toBe(0);
    }
    // Two weeks: ten weekday evenings of two (less Monday's two, too soon), two Saturdays of six.
    expect(slots.length).toBe(9 * 2 + 2 * 6);
    const taken = openSlots({ hours: DEFAULT_HOURS, visitMinutes: 60, timezone: TZ, booked: [{ start: slots[0].start, end: slots[0].end }], now: MONDAY_10AM_CT });
    expect(taken.map((s) => s.start)).not.toContain(slots[0].start);
    expect(taken[0].start).toBe(slots[1].start);
    // A visit that overlaps half a slot takes it too.
    const half = openSlots({ hours: DEFAULT_HOURS, visitMinutes: 60, timezone: TZ, booked: [{ start: "2026-11-10T23:30:00.000Z", end: "2026-11-11T00:30:00.000Z" }], now: MONDAY_10AM_CT, limit: 1 });
    expect(half[0].start).toBe("2026-11-11T23:00:00.000Z");
    // Longer visits fit fewer times; no hours, no times.
    expect(openSlots({ hours: DEFAULT_HOURS, visitMinutes: 120, timezone: TZ, booked: [], now: MONDAY_10AM_CT }).length).toBe(9 + 2 * 3);
    expect(openSlots({ hours: [], visitMinutes: 60, timezone: TZ, booked: [], now: MONDAY_10AM_CT })).toEqual([]);
    // Across the March clock change the evening is still 5pm on the wall.
    const march = openSlots({ hours: DEFAULT_HOURS, visitMinutes: 60, timezone: TZ, booked: [], now: Date.parse("2027-03-12T16:00:00.000Z") });
    for (const s of march.filter((x) => new Date(x.start).getUTCDay() !== 6)) expect([17, 18, 9, 10, 11, 12, 13, 14]).toContain(wallClock(new Date(s.start), TZ).hour);
  });

  test("sending hours are 8am to 8pm; a message due outside them waits for 8am", () => {
    expect(canSendAt(new Date("2026-11-09T14:00:00.000Z"), TZ)).toBe(true); // 8:00am
    expect(canSendAt(new Date("2026-11-09T13:59:00.000Z"), TZ)).toBe(false); // 7:59am
    expect(canSendAt(new Date("2026-11-10T01:59:00.000Z"), TZ)).toBe(true); // 7:59pm
    expect(canSendAt(new Date("2026-11-10T02:00:00.000Z"), TZ)).toBe(false); // 8:00pm
    expect(nextAllowed(new Date("2026-11-10T04:00:00.000Z"), TZ).toISOString()).toBe("2026-11-10T14:00:00.000Z"); // 10pm → 8am next day
    expect(nextAllowed(new Date("2026-11-10T11:00:00.000Z"), TZ).toISOString()).toBe("2026-11-10T14:00:00.000Z"); // 5am → 8am same day
    expect(nextAllowed(new Date("2026-11-09T16:00:00.000Z"), TZ).toISOString()).toBe("2026-11-09T16:00:00.000Z");
    expect(dayBeforeMorning(new Date("2026-11-14T15:00:00.000Z"), TZ).toISOString()).toBe("2026-11-13T15:00:00.000Z"); // 9am the day before
  });

  test("the banned promises are the ad maker's own, without its style rules; a claim to be a person is caught too", () => {
    expect(promisesIn("It would be about $500 for the cabinets")).toEqual(["mentions a price or discount"]);
    expect(promisesIn("We can do 10% off")).toEqual(["mentions a price or discount"]);
    expect(promisesIn("All our work is guaranteed, with a warranty")).toEqual(["mentions a warranty or guarantee"]);
    expect(promisesIn("We'll have it done in 3 days")).toEqual(["mentions a completion time"]);
    // Fine in a conversation, though the ad maker bans them as style.
    expect(forbiddenIn("That sounds amazing")).not.toEqual([]);
    expect(promisesIn("That sounds amazing! Is your home in Midland?")).toEqual([]);
    expect(promisesIn("I have Tue, Nov 10 at 5:00 PM or Sat, Nov 14 at 9:00 AM. Which works?")).toEqual([]);
    expect(replyProblems("I'm a real person, promise")).toEqual(["says it is a person"]);
    expect(claimsHuman(`I'm ${BRAND}'s assistant. A person from the team can call you.`)).toBe(false);
    expect(emailStopWord("Unsubscribe")).toBe(true);
    expect(emailStopWord("STOP.\n\nSent from my iPhone")).toBe(true);
    expect(emailStopWord("Please don't stop, I want a visit")).toBe(false);
    expect(stateInWords({ status: "handed_off", handoffReason: "asked for a price" }, null, TZ)).toBe("Handed to you: asked for a price");
    expect(stateInWords({ status: "booked" }, { start: "2026-11-14T16:00:00.000Z" }, TZ)).toBe("Visit booked Sat, Nov 14 at 10:00 AM");
    expect(stateInWords({ status: "active", messages: 2 }, null, TZ)).toBe("Assistant is talking to them");
    expect(stateInWords({ status: "opted_out" }, null, TZ)).toContain("asked us to stop");
  });
});

describe("the master switch", () => {
  test("it is off until the owner turns it on: nothing is sent, and turning it on does not reach back to old leads", async () => {
    const { t, net, owner, lead, sweep } = await world({});
    expect(await owner.as.query(api.leadAgent.settings.get, {})).toMatchObject({ enabled: false, smsEnabled: false, emailEnabled: true, visitMinutes: 60, timezone: TZ, canEdit: true });
    const id = await lead();
    await tick(t, FIRST);
    await sweep();
    expect(net.texts).toEqual([]);
    expect(net.emails).toEqual([]);
    expect(claude.calls).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("leadThreads").collect())).toEqual([]);

    // On now: the lead from before is left alone, through follow-up sweeps and days.
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: true, smsEnabled: true });
    await tick(t, FIRST);
    await sweep();
    vi.advanceTimersByTime(30 * HOUR);
    await sweep();
    expect(net.texts).toEqual([]);
    expect(net.emails).toEqual([]);
    expect(claude.calls).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(id)))!.attempts).toEqual([]);

    // A lead that arrives after it was turned on is written to.
    script(say("Hi Dana, this is GoodFit Painting's assistant. What would you like painted?"));
    await lead({ phone_number: "432-555-0188", email: "new@example.com" });
    await tick(t, FIRST);
    expect(net.texts.map((x) => x.to)).toEqual(["+14325550188"]);
  });

  test("only the owner changes the switches; staff can look", async () => {
    const { t, owner } = await world({});
    const staff = await signUp(t, "va@goodfit.example", { role: "staff" });
    const stranger = await signUp(t, "someone@else.example");
    await expect(staff.as.mutation(api.leadAgent.settings.save, { enabled: true })).rejects.toThrow();
    await expect(stranger.as.query(api.leadAgent.settings.get, {})).rejects.toThrow();
    expect(await staff.as.query(api.leadAgent.settings.get, {})).toMatchObject({ enabled: false, canEdit: false });
    await expect(owner.as.mutation(api.leadAgent.settings.save, { hours: [{ day: 1, from: "19:00", to: "17:00" }] })).rejects.toThrow(/close after it opens/);
    await owner.as.mutation(api.leadAgent.settings.save, { hours: [{ day: 2, from: "08:00", to: "12:00" }], visitMinutes: 90 });
    expect(await owner.as.query(api.leadAgent.settings.get, {})).toMatchObject({ enabled: false, hours: [{ day: 2, from: "08:00", to: "12:00" }], visitMinutes: 90 });
  });

  test("leads it may not write to are left alone: a repeat phone, a demo row, no consent, typed in by staff", async () => {
    const { t, net, owner, lead } = await world({ enabled: true });
    script(say("Hi Dana, this is GoodFit Painting's assistant. What would you like painted?"));
    await lead();
    await lead({ full_name: "Dana Again" }); // same phone: flagged as a duplicate
    await lead({ phone_number: "432-555-0102", email: "noconsent@example.com", consent: undefined });
    await lead({ phone_number: "432-555-0103", email: "said-no@example.com", consent: "no" });
    await owner.as.mutation(api.intake.create, { source: "call", name: "Called In", phone: "432-555-0104", email: "call@example.com" });
    await tick(t, FIRST);
    expect(await t.run(async (ctx) => (await ctx.db.query("leadThreads").collect()).length)).toBe(1);
    expect(net.toHomeowner().length).toBe(1);
    expect(net.emails.filter((e) => /noconsent|said-no|call@/.test(e.to.join())).length).toBe(0);
  });
});

describe("the first message", () => {
  test("with texting off, a new Midland lead gets it by email, a minute or two after the form", async () => {
    const { t, net, lead, thread } = await world({ enabled: true });
    script(say("Hi Dana, this is GoodFit Painting's assistant. Thanks for reaching out! What would you like painted?"));
    const id = await lead();
    await tick(t, 55_000);
    expect(net.emails).toEqual([]);
    await tick(t, 70_000);
    expect(net.texts).toEqual([]);
    const th = await thread(id);
    expect(net.toHomeowner()).toMatchObject([
      {
        to: [DANA.email],
        subject: `Your request to ${BRAND}`,
        text: expect.stringContaining("What would you like painted?"),
        replyTo: `r-${th.replyToken}@reply.goodfit.example`,
      },
    ]);
    expect(net.toHomeowner()[0].text).toContain('reply "unsubscribe"');
    expect(th).toMatchObject({ status: "active", ours: true, phone: DANA.phone, email: DANA.email });
    expect(th.messages).toMatchObject([{ direction: "out", channel: "email", by: "agent", providerId: "em_1" }]);
    expect(th.attempts).toMatchObject([{ outcome: "emailed", note: expect.stringContaining("Lead assistant: Hi Dana") }]);
    expect((await t.run((ctx) => ctx.db.get(id)))!.status).toBe("working");
    // Claude was told who it is, that the home is ours, and the rules.
    expect(claude.calls[0].system).toContain(`You are ${BRAND}'s assistant`);
    expect(claude.calls[0].system).toMatch(/Never state, estimate or hint at a price/);
    expect(JSON.stringify(claude.calls[0].messages)).toContain("The home IS in our area");
    expect(JSON.stringify(claude.calls[0].messages)).toContain("writing by email");
    expect(claude.calls[0].tools.map((x) => x.name)).toEqual(["save_lead", "get_open_times", "book_visit", "reschedule_visit", "cancel_visit", "hand_off", "not_interested"]);
  });

  test("when the reply address is taken away after it was turned on it still sends, and the settings say replies won't be seen", async () => {
    const { t, net, owner, lead } = await world({ enabled: true });
    vi.stubEnv("REPLY_DOMAIN", "");
    script(say("Hi Dana, what would you like painted?"));
    await lead();
    await tick(t, FIRST);
    expect(net.toHomeowner().length).toBe(1);
    expect(net.toHomeowner()[0].replyTo).toBeUndefined();
    expect((await owner.as.query(api.leadAgent.settings.get, {})).notes.join(" ")).toContain("replies by email aren't set up yet");
  });

  test("with texting on it goes by text, says how to stop, and the email backup only goes when the text gets no reply", async () => {
    const { t, net, lead, thread, sweep } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, this is GoodFit Painting's assistant. What would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    expect(net.texts).toEqual([{ to: DANA.phone, body: "Hi Dana, this is GoodFit Painting's assistant. What would you like painted? Reply STOP to opt out." }]);
    expect(net.toHomeowner()).toEqual([]);
    expect((await thread(id)).attempts).toMatchObject([{ outcome: "texted" }]);
    expect(JSON.stringify(claude.calls[0].messages)).toContain("writing by text message");

    // Three hours on: too soon for anything.
    vi.advanceTimersByTime(3 * HOUR);
    await sweep();
    expect(net.toHomeowner()).toEqual([]);
    // Past four hours with no reply: one email.
    script(say("Hi Dana, it's GoodFit Painting's assistant. I sent you a text earlier: what would you like painted?"));
    vi.advanceTimersByTime(HOUR + 5 * 60_000);
    await sweep();
    expect(net.texts.length).toBe(1);
    expect(net.toHomeowner().map((e) => e.text)).toEqual([expect.stringContaining("I sent you a text earlier")]);
    expect(claude.calls[1].messages.at(-1)!.content).toContain("Send one short, friendly email");
    expect((await thread(id)).messages.map((m) => m.channel)).toEqual(["sms", "email"]);
  });

  test("a homeowner who answered the text is followed up by text, never by the email backup", async () => {
    const { t, net, lead, sms, sweep } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, what would you like painted?"));
    await lead();
    await tick(t, FIRST);
    script(say("Got it. Is it your own home?"));
    await sms("My kitchen cabinets");
    await tick(t);
    expect(net.texts.map((x) => x.body)).toEqual([expect.stringContaining("what would you like painted?"), "Got it. Is it your own home?"]);
    script(say("Just checking in, Dana: is it your own home?"));
    vi.advanceTimersByTime(4 * HOUR + 60_000);
    await sweep();
    expect(net.texts.length).toBe(3);
    expect(net.toHomeowner()).toEqual([]);
  });
});

describe("a conversation that ends in a visit", () => {
  test("the times offered are open ones, the visit is booked and confirmed, and nobody else can take it", async () => {
    const { t, net, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, this is GoodFit Painting's assistant. What would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);

    // They answer everything at once: the assistant saves it and looks up open times.
    let offered: Array<{ start: string; says: string }> = [];
    script(use("save_lead", { scope: "kitchen cabinets", size: "about 20 doors", owns_home: "yes", address: "12 Oak St, Midland", timeline: "next month", summary: "Kitchen cabinets, about 20 doors, owner, next month." }), use("get_open_times"), (req) => {
      const last = req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];
      offered = JSON.parse(last[0].content as string);
      return say(`Thanks! I can do ${offered[0].says} or ${offered[1].says}. Which works?`);
    });
    await sms("Kitchen cabinets, about 20 doors. It's my house at 12 Oak St. Next month would be great.");
    await tick(t);
    expect(offered.length).toBe(6);
    const now = Date.now();
    for (const o of offered) {
      const at = wallClock(new Date(o.start), TZ);
      const day = new Date(Date.UTC(at.year, at.month - 1, at.day)).getUTCDay();
      expect(Date.parse(o.start) - now).toBeGreaterThanOrEqual(18 * HOUR);
      if (day === 6) expect(at.hour >= 9 && at.hour < 15).toBe(true);
      else expect([1, 2, 3, 4, 5].includes(day) && (at.hour === 17 || at.hour === 18)).toBe(true);
    }
    expect(offered[0]).toEqual({ start: "2026-11-10T23:00:00.000Z", says: "Tue, Nov 10 at 5:00 PM" });
    expect(net.texts.at(-1)!.body).toBe("Thanks! I can do Tue, Nov 10 at 5:00 PM or Tue, Nov 10 at 6:00 PM. Which works?");
    expect((await thread(id)).learned).toEqual({ scope: "kitchen cabinets", size: "about 20 doors", ownsHome: "yes", address: "12 Oak St, Midland", timeline: "next month" });
    expect((await t.run((ctx) => ctx.db.get(id)))!).toMatchObject({ address: "12 Oak St, Midland", isOwner: true });

    // They pick one: it is booked, and the fixed confirmation goes instead of whatever the model adds.
    script(use("book_visit", { start: offered[0].start, address: "12 Oak St, Midland" }), say("This extra line is not sent."));
    await sms("5 on Tuesday works");
    await tick(t);
    const th = await thread(id);
    expect(th.status).toBe("booked");
    expect(net.texts.at(-1)!.body).toBe(`You're booked! ${BRAND} estimate visit: Tue, Nov 10 at 5:00 PM at 12 Oak St, Midland. Reply here if you need to change it.`);
    expect(net.texts.map((x) => x.body)).not.toContain("This extra line is not sent.");
    const visits = await t.run((ctx) => ctx.db.query("leadAppointments").collect());
    expect(visits).toMatchObject([{ intakeLeadId: id, threadId: th._id, start: "2026-11-10T23:00:00.000Z", end: "2026-11-11T00:00:00.000Z", address: "12 Oak St, Midland", status: "booked", createdBy: "agent" }]);
    expect(th.attempts.at(-1)).toMatchObject({ outcome: "texted", note: expect.stringContaining("You're booked!") });
    expect(net.toStaff().map((e) => e.subject)).toContain("Webb Leads Ops: Visit booked: Dana Reyes, Tue, Nov 10 at 5:00 PM");
    // The notice says what is being painted too, from what the assistant learned.
    expect(net.toStaff().find((e) => e.subject.includes("Visit booked"))!.text).toContain(
      "When: Tue, Nov 10 at 5:00 PM\nWho: Dana Reyes, 432-555-0101\nWhere: 12 Oak St, Midland\nWhat: kitchen cabinets, about 20 doors\nNotes: Kitchen cabinets, about 20 doors, owner, next month.",
    );

    // A second homeowner is never offered that time, and can't take it by asking for it.
    script(say("Hi Sam, what would you like painted?"));
    const other = await lead({ full_name: "Sam Ortiz", phone_number: "432-555-0102", email: "sam@example.com", city: "Odessa", zip_code: "79761" });
    await tick(t, FIRST);
    const second = await thread(other);
    const open = await t.query(internal.leadAgent.threads.openTimes, { threadId: second._id, limit: 50 });
    expect(open.map((o) => o.start)).not.toContain(offered[0].start);
    expect(open[0].start).toBe(offered[1].start);
    expect(await t.mutation(internal.leadAgent.threads.book, { threadId: second._id, start: offered[0].start, address: "9 Elm St" })).toEqual({ ok: false, error: expect.stringContaining("isn't open any more") });
    // Told so, the assistant offers again and books a free one.
    script(use("book_visit", { start: offered[0].start, address: "9 Elm St, Odessa" }), (req) => {
      const last = req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];
      expect(last[0].content).toContain("isn't open any more");
      return use("book_visit", { start: offered[1].start, address: "9 Elm St, Odessa" });
    }, say("unused"));
    await sms("Whole exterior. Can you come Tuesday at 5?", "+14325550102");
    await tick(t);
    expect((await t.run((ctx) => ctx.db.query("leadAppointments").collect())).filter((v) => v.status === "booked").map((v) => v.start).sort()).toEqual([offered[0].start, offered[1].start]);
    // A time that isn't in the open hours at all, or too soon, is refused as well.
    const third = await t.run(async (ctx) => ctx.db.insert("leadThreads", { intakeLeadId: other, status: "active", ours: true, nudges: 0, replyToken: "tok-third-123", learned: {}, createdAt: new Date().toISOString() }));
    expect((await t.mutation(internal.leadAgent.threads.book, { threadId: third, start: "2026-11-11T16:00:00.000Z", address: "1 A St" })).ok).toBe(false); // Wednesday 10am
    expect((await t.mutation(internal.leadAgent.threads.book, { threadId: third, start: "2026-11-09T23:00:00.000Z", address: "1 A St" })).ok).toBe(false); // tonight
    expect((await t.mutation(internal.leadAgent.threads.book, { threadId: third, start: "2026-11-11T23:00:00.000Z" })).ok).toBe(false); // no address
  });

  test("a visit put on one of our own company's leads by hand or by talking takes that time off what the assistant offers", async () => {
    const { t, owner, lead, thread } = await world({ enabled: true, smsEnabled: true });
    await owner.as.mutation(api.leadAgent.settings.save, { ownOrganizationId: owner.organizationId });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    const threadId = (await thread(id))._id;
    const open = async () => (await t.query(internal.leadAgent.threads.openTimes, { threadId, limit: 40 })).map((x) => x.start);
    const before = await open();
    expect(before.length).toBeGreaterThan(1);
    // The owner books someone else for the first of those times, straight onto the company's lead.
    const now = new Date().toISOString();
    await t.run((ctx) => ctx.db.insert("leads", { organizationId: owner.organizationId, userId: owner.userId, name: "Lee Park", status: "scheduled", appointmentAt: before[0], createdAt: now, updatedAt: now }));
    const after = await open();
    expect(after).not.toContain(before[0]);
    expect(after).toContain(before[1]);
    // And the assistant can't book it either.
    expect(await t.mutation(internal.leadAgent.threads.book, { threadId, start: before[0], address: "4 Elm St, Midland" })).toMatchObject({ ok: false });
    // A lead that was lost frees its time again.
    await t.run(async (ctx) => {
      const l = (await ctx.db.query("leads").collect()).find((x) => x.name === "Lee Park")!;
      await ctx.db.patch(l._id, { status: "lost" });
    });
    expect(await open()).toContain(before[0]);
  });

  test("a booked visit gets one reminder the morning before; a homeowner can move it or cancel it", async () => {
    const { t, net, owner, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    // Our own company is chosen, so a lead the assistant books a visit for goes into its Leads.
    await owner.as.mutation(api.leadAgent.settings.save, { ownOrganizationId: owner.organizationId });
    const ourLead = async () => (await t.run((ctx) => ctx.db.query("leads").withIndex("by_organization", (q) => q.eq("organizationId", owner.organizationId)).collect()))[0];
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    expect(await ourLead()).toBeUndefined();
    // Saturday Nov 14 at 10am.
    script(use("book_visit", { start: "2026-11-14T16:00:00.000Z", address: "12 Oak St" }), say("unused"));
    await sms("Exterior. 12 Oak St. Saturday at 10 please");
    await tick(t);
    expect(net.texts.at(-1)!.body).toContain("You're booked! GoodFit Painting estimate visit: Sat, Nov 14 at 10:00 AM at 12 Oak St.");
    expect(await owner.as.query(api.leadAgent.staff.upcoming, {})).toMatchObject([{ name: "Dana Reyes", phone: "432-555-0101", address: "12 Oak St", start: "2026-11-14T16:00:00.000Z" }]);

    // The lead is ours now: kept in our company's Leads, with the visit on it and its status moved on. That lead,
    // not anything typed on the Intake lead, is what the ad is counted by (Ops → Ads → Live).
    expect(await ourLead()).toMatchObject({ name: "Dana Reyes", intakeLeadId: id, appointmentAt: "2026-11-14T16:00:00.000Z", status: "scheduled" });
    expect((await t.run((ctx) => ctx.db.get(id)))!).toMatchObject({ status: "closed", disposition: "kept" });
    // They ask to move it to 11: the old time opens up, the reminder moves with it.
    script(use("reschedule_visit", { start: "2026-11-14T17:00:00.000Z" }), say("unused"));
    await sms("Can we make it 11 instead?");
    await tick(t);
    expect(net.texts.at(-1)!.body).toBe(`Done, your visit is moved. ${BRAND} estimate visit: Sat, Nov 14 at 11:00 AM at 12 Oak St. Reply here if you need to change it.`);
    expect((await t.run((ctx) => ctx.db.query("leadAppointments").collect())).map((v) => [v.start, v.status])).toEqual([
      ["2026-11-14T16:00:00.000Z", "cancelled"],
      ["2026-11-14T17:00:00.000Z", "booked"],
    ]);

    expect(await ourLead()).toMatchObject({ appointmentAt: "2026-11-14T17:00:00.000Z", status: "scheduled" });
    // Friday 9am: one reminder, for the new time only.
    const before = net.texts.length;
    goTo("2026-11-13T14:59:00.000Z");
    await tick(t);
    expect(net.texts.length).toBe(before);
    await tick(t, 2 * 60_000);
    expect(net.texts.slice(before).map((x) => x.body)).toEqual([`Reminder from ${BRAND}: your estimate visit is Sat, Nov 14 at 11:00 AM at 12 Oak St. Reply here if you need to change it.`]);
    expect((await t.run((ctx) => ctx.db.query("leadAppointments").collect()))[1].reminderSentAt).toBeDefined();

    // Then they cancel.
    script(use("cancel_visit"), say("No problem, your visit is cancelled. Reply here any time to set up a new one."));
    await sms("Something came up, I need to cancel");
    await tick(t);
    expect(net.texts.at(-1)!.body).toContain("your visit is cancelled");
    expect((await thread(id)).status).toBe("active");
    expect(await owner.as.query(api.leadAgent.staff.upcoming, {})).toEqual([]);
    // The owner was told each time, with everything needed to go: when, who and their phone, where, what.
    const notices = net.toStaff().filter((e) => e.subject.includes("Visit "));
    expect(notices.map((e) => e.subject)).toEqual([
      "Webb Leads Ops: Visit booked: Dana Reyes, Sat, Nov 14 at 10:00 AM",
      "Webb Leads Ops: Visit moved: Dana Reyes, Sat, Nov 14 at 11:00 AM",
      "Webb Leads Ops: Visit cancelled: Dana Reyes, Sat, Nov 14 at 11:00 AM",
    ]);
    expect(notices[0].text).toContain("When: Sat, Nov 14 at 10:00 AM\nWho: Dana Reyes, 432-555-0101\nWhere: 12 Oak St");
    expect(notices[1].text).toContain("Moved to Sat, Nov 14 at 11:00 AM. It was Sat, Nov 14 at 10:00 AM: that time is open again.\nWho: Dana Reyes, 432-555-0101\nWhere: 12 Oak St");
    expect(notices[2].text).toContain("The homeowner cancelled it. It was Sat, Nov 14 at 11:00 AM: that time is open again.\nWho: Dana Reyes, 432-555-0101\nWhere: 12 Oak St");
    for (const e of notices) expect(e.text).toContain("/ops?tab=intake");
    // The visit is off our company's lead, which goes back to contacted: one lead still, not a second.
    expect(await ourLead()).toMatchObject({ status: "contacted" });
    expect((await ourLead()).appointmentAt).toBeUndefined();
    expect(await t.run(async (ctx) => (await ctx.db.query("leads").collect()).length)).toBe(1);
  });

  test("staff can cancel a visit from the list, which frees the time and pauses the assistant", async () => {
    const { t, net, owner, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    const staff = await signUp(t, "va@goodfit.example", { role: "staff" });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    script(use("book_visit", { start: "2026-11-14T16:00:00.000Z", address: "12 Oak St" }), say("unused"));
    await sms("Exterior, 12 Oak St, Saturday at 10");
    await tick(t);
    const [visit] = await staff.as.query(api.leadAgent.staff.upcoming, {});
    await staff.as.mutation(api.leadAgent.staff.cancelVisit, { appointmentId: visit.id });
    expect(await owner.as.query(api.leadAgent.staff.upcoming, {})).toEqual([]);
    const th = await thread(id);
    expect(th).toMatchObject({ status: "active", paused: true });
    expect((await t.query(internal.leadAgent.threads.openTimes, { threadId: th._id, limit: 50 })).map((o) => o.start)).toContain("2026-11-14T16:00:00.000Z");
    await expect(staff.as.mutation(api.leadAgent.staff.cancelVisit, { appointmentId: visit.id })).rejects.toThrow();
    // The owner hears about it, and who did it, once.
    await tick(t);
    const cancelled = net.toStaff().filter((e) => e.subject.includes("Visit cancelled"));
    expect(cancelled.map((e) => e.subject)).toEqual(["Webb Leads Ops: Visit cancelled: Dana Reyes, Sat, Nov 14 at 10:00 AM"]);
    expect(cancelled[0].text).toContain("va cancelled it from the visits list. It was Sat, Nov 14 at 10:00 AM: that time is open again.\nWho: Dana Reyes, 432-555-0101\nWhere: 12 Oak St");
  });
});

describe("a lead outside Midland and Odessa", () => {
  test("is asked the same questions, never offered a visit, told a local company will reach out, and staff are told", async () => {
    const { t, net, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Lee, this is GoodFit Painting's assistant. What would you like painted?"));
    const id = await lead({ full_name: "Lee Park", city: "Lubbock", zip_code: "79401" });
    await tick(t, FIRST);
    expect((await thread(id)).ours).toBe(false);
    expect(JSON.stringify(claude.calls[0].messages)).toContain("The home is NOT in our area");
    expect(claude.calls[0].tools.map((x) => x.name)).toEqual(["save_lead", "hand_off", "not_interested"]);

    // Even if it tried, there is no booking for this lead.
    script(use("book_visit", { start: "2026-11-10T23:00:00.000Z", address: "4 Pine St, Lubbock" }), (req) => {
      const last = req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];
      expect(last[0].content).toContain("outside the area");
      return use("save_lead", { scope: "three bedrooms", owns_home: "yes", address: "4 Pine St, Lubbock", timeline: "this month", summary: "Three bedrooms, owner, this month.", qualified: true });
    }, say("Thanks, Lee! A local painting company will reach out to you about this."));
    await sms("Three bedrooms, it's my house, 4 Pine St, this month");
    await tick(t);
    expect(net.texts.at(-1)!.body).toBe("Thanks, Lee! A local painting company will reach out to you about this.");
    expect(await t.run((ctx) => ctx.db.query("leadAppointments").collect())).toEqual([]);
    const th = await thread(id);
    expect(th).toMatchObject({ status: "handed_off", handoffReason: "answered the questions: ready for you to confirm", summary: "Three bedrooms, owner, this month." });
    // Not confirmed, not sold: a person does that.
    const row = (await t.run((ctx) => ctx.db.get(id)))!;
    expect([row.status, row.confirmedLeadId]).toEqual(["working", undefined]);
    const told = net.toStaff().find((e) => e.subject.includes("handed you Lee Park"))!;
    expect(told.subject).toBe("Webb Leads Ops: The lead assistant handed you Lee Park: answered the questions: ready for you to confirm");
    expect(told.text).toContain("Three bedrooms, owner, this month.");
    expect(told.text).toContain("/ops?tab=intake");

    // The assistant is done: their next text goes to staff, not to Claude.
    const calls = claude.calls.length;
    await sms("ok thanks");
    await tick(t);
    expect(claude.calls.length).toBe(calls);
    expect(net.texts.at(-1)!.body).toContain("A local painting company");
    expect(net.toStaff().at(-1)!.subject).toBe("Webb Leads Ops: Lee Park replied");
  });
});

describe("asking us to stop", () => {
  test("STOP is answered once by the rules, and nothing more is ever sent: no reply, no follow-up, no text from staff", async () => {
    const { t, net, owner, lead, sms, thread, sweep } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    const res = await sms("Stop");
    expect(await res.text()).toContain("<Message>You&apos;re unsubscribed".replace("&apos;", "'"));
    await tick(t);
    const th = await thread(id);
    expect(th.status).toBe("opted_out");
    expect(await t.run((ctx) => ctx.db.query("leadOptOuts").collect())).toMatchObject([{ phone: DANA.phone }]);
    expect(th.messages.map((m) => [m.direction, m.by])).toEqual([["out", "agent"], ["in", "homeowner"], ["out", "agent"]]);
    expect(claude.calls.length).toBe(1);

    // More texts, days of silence, sweeps: nothing goes out by text or by email.
    const sent = net.texts.length;
    await sms("hello?");
    await tick(t);
    for (const wait of [5, 25, 73, 80]) {
      vi.advanceTimersByTime(wait * HOUR);
      await sweep();
    }
    expect(net.texts.length).toBe(sent);
    expect(net.toHomeowner()).toEqual([]);
    expect(claude.calls.length).toBe(1);

    // Staff can't text them either; the screen says why.
    await expect(owner.as.action(api.leadAgent.staff.send, { intakeLeadId: id, body: "Hi Dana, it's Myles", channel: "sms" })).rejects.toThrow(/asked us to stop/);
    await expect(owner.as.mutation(api.leadAgent.staff.setPaused, { intakeLeadId: id, paused: false })).rejects.toThrow(/asked us to stop/);
    expect(net.texts.length).toBe(sent);
    expect(await owner.as.query(api.leadAgent.staff.conversation, { intakeLeadId: id })).toMatchObject({ status: "opted_out", canText: false, state: expect.stringContaining("asked us to stop") });

    // A new form from the same number later: the number is still stopped, so its first message goes by email only.
    script(say("Hi Dana, what would you like painted this time?"));
    vi.advanceTimersByTime(60 * 24 * HOUR);
    vi.setSystemTime(new Date("2027-02-01T16:00:00.000Z"));
    await lead({ leadgen_id: "later" });
    await tick(t, FIRST);
    expect(net.texts.length).toBe(sent);
    expect(net.toHomeowner().length).toBe(1);
  });

  test("an email saying unsubscribe does the same for email, through the reply address", async () => {
    const t = setup();
    const net = stubNet({ received: { in_1: { from: "Dana <dana@example.com>", subject: "Re: Your request", text: "Unsubscribe\n\nOn Mon, Nov 9, 2026 GoodFit wrote:\n> Hi Dana" } } });
    const owner = await signUp(t, "owner@goodfit.example", { role: "super_admin" });
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = (await t.mutation(internal.intake.receive, { payload: { full_name: "Dana Reyes", email: DANA.email, city: "Midland", leadgen_id: "E1", campaign_name: "Painting", consent: "yes" }, source: "meta" })).id;
    await tick(t, FIRST);
    const token = (await t.run((ctx) => ctx.db.query("leadThreads").first()))!.replyToken;
    const body = JSON.stringify({ type: "email.received", data: { email_id: "in_1", from: DANA.email, to: [`r-${token}@reply.goodfit.example`], subject: "Re: Your request" } });
    const ts = Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(WEBHOOK_SECRET.replace("whsec_", "")), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`msg_1.${ts}.${body}`)));
    const res = await t.fetch("/email/inbound", { method: "POST", headers: { "svix-id": "msg_1", "svix-timestamp": String(ts), "svix-signature": `v1,${btoa(String.fromCharCode(...mac))}` }, body });
    expect(res.status).toBe(200);
    await tick(t);
    const th = (await t.run((ctx) => ctx.db.query("leadThreads").first()))!;
    expect(th.status).toBe("opted_out");
    expect(await t.run((ctx) => ctx.db.query("leadOptOuts").collect())).toMatchObject([{ email: DANA.email }]);
    expect((await t.run((ctx) => ctx.db.query("leadMessages").collect())).at(-1)).toMatchObject({ direction: "in", channel: "email", body: "Unsubscribe", by: "homeowner" });
    for (const wait of [5, 25, 73]) {
      vi.advanceTimersByTime(wait * HOUR);
      await t.mutation(internal.leadAgent.followups.sweep, {});
      await tick(t);
    }
    expect(net.toHomeowner().length).toBe(1);
    expect(claude.calls.length).toBe(1);
    await expect(owner.as.action(api.leadAgent.staff.send, { intakeLeadId: id, body: "Hi Dana" })).rejects.toThrow(/asked us to stop/);
    expect(net.toHomeowner().length).toBe(1);
  });

  test("an email reply that is an answer goes to the assistant, which answers by email; a token that isn't ours is left for email outreach", async () => {
    const { t, net, lead, thread } = await world({ enabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    const token = (await thread(id)).replyToken;
    expect(await t.mutation(internal.leadAgent.threads.inboundEmail, { token: "someoneelses1234", from: DANA.email, text: "hi" })).toEqual({ known: false });
    // An out-of-office isn't an answer.
    expect(await t.mutation(internal.leadAgent.threads.inboundEmail, { token, from: DANA.email, subject: "Automatic reply: away", text: "I am away" })).toEqual({ known: true });
    expect((await thread(id)).messages.length).toBe(1);
    script(say("Thanks! Is it your own home?"));
    expect(await t.mutation(internal.leadAgent.threads.inboundEmail, { token, from: DANA.email, subject: "Re: Your request", text: "The whole exterior.\n\nOn Mon, Nov 9, 2026 GoodFit wrote:\n> Hi Dana" })).toEqual({ known: true });
    await tick(t);
    expect((await thread(id)).messages.map((m) => [m.direction, m.channel, m.body])).toEqual([
      ["out", "email", "Hi Dana, what would you like painted?"],
      ["in", "email", "The whole exterior."],
      ["out", "email", "Thanks! Is it your own home?"],
    ]);
    expect(net.toHomeowner().length).toBe(2);
  });

  test("asking to stop in their own words stops everything, with no note sent after", async () => {
    const { t, net, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    script(use("hand_off", { reason: "asked us to stop contacting them", stop_requested: true }), say("Sorry to bother you!"));
    await sms("please quit texting me");
    await tick(t);
    expect(net.texts.length).toBe(1);
    expect((await thread(id)).status).toBe("opted_out");
    expect((await t.run((ctx) => ctx.db.query("leadOptOuts").collect())).length).toBe(2); // the phone and the email
  });
});

describe("sending hours", () => {
  test("a first message due at 10pm goes out after 8am; a late reply is stored at once and answered in the morning", async () => {
    vi.setSystemTime(new Date("2026-11-10T04:00:00.000Z")); // Monday 10pm
    const { t, net, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    script(say("Good morning Dana, this is GoodFit Painting's assistant. What would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    await tick(t, 6 * HOUR);
    expect(net.texts).toEqual([]);
    expect(claude.calls).toEqual([]);
    // 7:59am: still nothing. 8:03am: sent.
    goTo("2026-11-10T13:59:00.000Z");
    await tick(t);
    expect(net.texts).toEqual([]);
    await tick(t, 4 * 60_000);
    expect(net.texts.length).toBe(1);
    const first = (await thread(id)).messages[0];
    const at = wallClock(new Date(first.at), TZ);
    expect([at.day, at.hour]).toEqual([10, 8]);

    // They answer at 9:30pm: kept right away, answered after 8am.
    goTo("2026-11-11T03:30:00.000Z");
    script(say("Thanks! Is it your own home?"));
    await sms("the kitchen");
    await tick(t, 60_000);
    expect((await thread(id)).messages.map((m) => m.direction)).toEqual(["out", "in"]);
    expect((await thread(id)).replying).toBe(true);
    expect(net.texts.length).toBe(1);
    goTo("2026-11-11T13:59:30.000Z");
    await tick(t);
    expect(net.texts.length).toBe(1);
    await tick(t, 2 * 60_000);
    expect(net.texts.map((x) => x.body).at(-1)).toBe("Thanks! Is it your own home?");
    expect(wallClock(new Date((await thread(id)).messages.at(-1)!.at), TZ).hour).toBe(8);
    expect((await thread(id)).replying).toBe(false);
  });

  test("a message staff write at night waits for 8am too", async () => {
    const { t, net, owner, lead, thread } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    goTo("2026-11-10T03:00:00.000Z"); // 9pm
    expect(await owner.as.action(api.leadAgent.staff.send, { intakeLeadId: id, body: "Hi Dana, Myles here. Call me when you can." })).toEqual({ sent: false, scheduledFor: "2026-11-10T14:00:00.000Z" });
    await tick(t, HOUR);
    expect(net.texts.length).toBe(1);
    goTo("2026-11-10T13:59:50.000Z");
    await tick(t, 60_000);
    expect(net.texts.at(-1)).toEqual({ to: DANA.phone, body: "Hi Dana, Myles here. Call me when you can." });
    expect((await thread(id)).messages.at(-1)).toMatchObject({ by: "person", byName: "owner" });
  });
});

describe("handing off", () => {
  const cases: Array<[string, string, string]> = [
    ["a price question", "How much for 20 cabinet doors?", "asked for a price"],
    ["wanting to talk to a person", "Can I just talk to a real person?", "wants to talk to a person"],
    ["a complaint", "Your crew damaged my fence last year and I'm calling a lawyer", "upset: mentions damage and a lawyer"],
  ];
  test.each(cases)("%s hands off: one short note, staff told, and the assistant stays quiet after", async (_what, theirs, reason) => {
    const { t, net, owner, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    script(use("hand_off", { reason }), say("Our cabinet jobs usually run $3,000 or so, someone will call you within the hour."));
    await sms(theirs);
    await tick(t);
    // Whatever the model wrote is dropped: only the fixed line goes.
    expect(net.texts.map((x) => x.body).slice(1)).toEqual([LINE]);
    expect(LINE).toBe("Thanks! Someone from the GoodFit Painting team will be in touch.");
    const th = await thread(id);
    expect(th).toMatchObject({ status: "handed_off", handoffReason: reason, replying: false });
    const told = net.toStaff().find((e) => e.subject.includes("handed you"))!;
    expect(told.subject).toBe(`Webb Leads Ops: The lead assistant handed you Dana Reyes: ${reason}`);
    expect(told.text).toContain(`Dana Reyes: ${theirs}`);
    expect(await owner.as.query(api.leadAgent.staff.conversation, { intakeLeadId: id })).toMatchObject({ state: `Handed to you: ${reason}`, answering: false });

    // Quiet after: their texts are kept and passed to staff; no Claude, no reply, no follow-ups.
    const calls = claude.calls.length;
    await sms("hello??");
    await tick(t);
    vi.advanceTimersByTime(5 * HOUR);
    await t.mutation(internal.leadAgent.followups.sweep, {});
    await tick(t);
    expect(claude.calls.length).toBe(calls);
    expect(net.texts.length).toBe(2);
    expect((await thread(id)).messages.at(-1)).toMatchObject({ direction: "in", body: "hello??" });
    expect(net.toStaff().at(-1)!.text).toContain('Dana Reyes wrote: "hello??"');
  });

  test("an error in the middle of a turn hands off the same way", async () => {
    const { t, net, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    script(use("save_lead", { scope: "fence" }), () => {
      throw new Error("Claude is overloaded");
    });
    await sms("My fence");
    await tick(t);
    expect(net.texts.map((x) => x.body).slice(1)).toEqual([LINE]);
    expect(await thread(id)).toMatchObject({ status: "handed_off", handoffReason: "the assistant hit a problem (Claude is overloaded)", replying: false, learned: { scope: "fence" } });
    const calls = claude.calls.length;
    await sms("still there?");
    await tick(t);
    expect(claude.calls.length).toBe(calls);
    expect(net.texts.length).toBe(2);
  });

  test("a reply the texting service refuses is kept with its reason and handed off", async () => {
    const { t, net, lead, thread } = await world({ enabled: true, smsEnabled: true, emailEnabled: false });
    vi.stubEnv("TWILIO_FROM", "");
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    expect(net.texts).toEqual([]);
    const th = await thread(id);
    expect(th.status).toBe("handed_off");
    expect(th.messages.filter((m) => m.error).length).toBeGreaterThan(0);
    expect(th.attempts).toEqual([]);
    expect(net.toStaff().at(-1)!.subject).toContain("the assistant hit a problem");
  });

  test.each([
    ["a price", "Cabinets like yours usually run about $2,500.", "mentions a price or discount"],
    ["a guarantee", "Sure! All our work is guaranteed to last.", "mentions a warranty or guarantee"],
    ["a promise about timing", "We can have the whole house done in 2 days.", "mentions a completion time"],
    ["a claim to be a person", "Yes, I'm a real person here at the shop.", "says it is a person"],
  ])("a reply with %s is never sent: the turn hands off instead", async (_what, bad, problem) => {
    const { t, net, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    script(say(bad));
    await sms("My kitchen cabinets, what do you think?");
    await tick(t);
    expect(net.texts.map((x) => x.body).slice(1)).toEqual([LINE]);
    expect(net.emails.some((e) => e.to.includes(DANA.email))).toBe(false);
    const th = await thread(id);
    expect(th).toMatchObject({ status: "handed_off", handoffReason: `the assistant's reply wasn't sent because it ${problem}` });
    expect(th.messages.map((m) => m.body)).not.toContain(bad);
  });
});

describe("follow-ups", () => {
  test("three nudges after silence (4 hours, a day, three days), then closed as no reply with a line in the lead's history", async () => {
    const { t, net, lead, thread, sweep } = await world({ enabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    const sentAfter = async (hours: number, text?: string) => {
      if (text) script(say(text));
      vi.advanceTimersByTime(hours * HOUR);
      await sweep();
      return net.toHomeowner().length;
    };
    expect(await sentAfter(3)).toBe(1);
    expect(await sentAfter(1.1, "Hi Dana, just checking in: what would you like painted?")).toBe(2);
    expect(claude.calls.at(-1)!.messages.at(-1)!.content).toContain("Send follow-up 1 of 3");
    expect(await sentAfter(23)).toBe(2);
    expect(await sentAfter(1.1, "Still happy to help with your painting, Dana.")).toBe(3);
    expect(await sentAfter(71)).toBe(3);
    expect(await sentAfter(1.1, "Last note from me, Dana. Reply any time and we'll pick this up.")).toBe(4);
    expect(claude.calls.at(-1)!.messages.at(-1)!.content).toContain("Send follow-up 3 of 3");
    expect((await thread(id)).status).toBe("active");
    // Three more days of nothing: closed, never a fourth.
    expect(await sentAfter(71)).toBe(4);
    expect(await sentAfter(1.1)).toBe(4);
    const th = await thread(id);
    expect(th).toMatchObject({ status: "closed", closedReason: "no reply", nudges: 3 });
    expect(th.attempts.map((a) => a.outcome)).toEqual(["emailed", "emailed", "emailed", "emailed", "no_answer"]);
    expect(th.attempts.at(-1)!.note).toContain("no reply after three follow-ups");
    expect(await sentAfter(100)).toBe(4);
    expect(claude.calls.length).toBe(4);
  });

  test("a reply resets the count, and nothing is nudged while the assistant is switched off", async () => {
    const { t, net, owner, lead, thread, sweep } = await world({ enabled: true });
    script(say("Hi Dana, what would you like painted?"), say("Checking in, Dana!"));
    const id = await lead();
    await tick(t, FIRST);
    vi.advanceTimersByTime(4.1 * HOUR);
    await sweep();
    expect((await thread(id)).nudges).toBe(1);
    script(say("Thanks! Is it your own home?"));
    await t.mutation(internal.leadAgent.threads.inboundEmail, { token: (await thread(id)).replyToken, from: DANA.email, text: "The trim" });
    await tick(t);
    expect((await thread(id)).nudges).toBe(0);
    expect(net.toHomeowner().length).toBe(3);
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: false });
    vi.advanceTimersByTime(30 * HOUR);
    await sweep();
    expect(net.toHomeowner().length).toBe(3);
    // And a reply while it's off is kept and passed to staff, not answered.
    await t.mutation(internal.leadAgent.threads.inboundEmail, { token: (await thread(id)).replyToken, from: DANA.email, text: "Yes it's mine" });
    await tick(t);
    expect(net.toHomeowner().length).toBe(3);
    expect(net.toStaff().at(-1)!.subject).toBe("Webb Leads Ops: Dana Reyes replied");
  });
});

describe("staff taking over", () => {
  test("paused: the assistant is silent, a person's message goes out and is kept under their name; resumed: it answers again", async () => {
    const { t, net, owner, lead, sms, thread, sweep } = await world({ enabled: true, smsEnabled: true });
    const staff = await signUp(t, "maria@goodfit.example", { role: "staff" });
    await t.run((ctx) => ctx.db.patch(staff.userId, { name: "Maria Lopez" }));
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    expect(await staff.as.query(api.leadAgent.staff.conversation, { intakeLeadId: id })).toMatchObject({ state: "Assistant is talking to them", paused: false, answering: true, canText: true, canEmail: true, inOurArea: true });

    await staff.as.mutation(api.leadAgent.staff.setPaused, { intakeLeadId: id, paused: true });
    await sms("The living room");
    await tick(t);
    vi.advanceTimersByTime(5 * HOUR);
    await sweep();
    expect(claude.calls.length).toBe(1);
    expect(net.texts.length).toBe(1);
    expect(await staff.as.query(api.leadAgent.staff.conversation, { intakeLeadId: id })).toMatchObject({ state: "Assistant paused: you have this one", paused: true, answering: false });

    // The person writes: by text, then by email.
    expect(await staff.as.action(api.leadAgent.staff.send, { intakeLeadId: id, body: " Hi Dana, Maria here. I can come by Thursday. " })).toEqual({ sent: true });
    expect(net.texts.at(-1)).toEqual({ to: DANA.phone, body: "Hi Dana, Maria here. I can come by Thursday." });
    await staff.as.action(api.leadAgent.staff.send, { intakeLeadId: id, body: "Here is my direct line.", channel: "email" });
    expect(net.toHomeowner().at(-1)!.text).toContain("Here is my direct line.");
    const th = await thread(id);
    expect(th.messages.slice(-2)).toMatchObject([
      { direction: "out", channel: "sms", by: "person", byName: "Maria", body: "Hi Dana, Maria here. I can come by Thursday." },
      { direction: "out", channel: "email", by: "person", byName: "Maria" },
    ]);
    expect(th.attempts.slice(-2)).toMatchObject([
      { outcome: "texted", by: staff.userId, note: "Maria: Hi Dana, Maria here. I can come by Thursday." },
      { outcome: "emailed", by: staff.userId },
    ]);
    await expect(staff.as.action(api.leadAgent.staff.send, { intakeLeadId: id, body: "   " })).rejects.toThrow(/Write the message first/);
    const stranger = await signUp(t, "someone@else.example");
    await expect(stranger.as.action(api.leadAgent.staff.send, { intakeLeadId: id, body: "hi" })).rejects.toThrow();
    await expect(stranger.as.query(api.leadAgent.staff.conversation, { intakeLeadId: id })).rejects.toThrow();

    // Sending yourself pauses the assistant too; resuming lets it answer what they said last.
    await sms("Thursday is good");
    await tick(t);
    expect(claude.calls.length).toBe(1);
    script(say("Great, Dana. Anything else you'd like painted while we're there?"));
    await owner.as.mutation(api.leadAgent.staff.setPaused, { intakeLeadId: id, paused: false });
    await tick(t);
    expect(claude.calls.length).toBe(2);
    expect(JSON.stringify(claude.calls[1].messages)).toContain("[Maria wrote this while they had the conversation:] Hi Dana, Maria here.");
    expect(net.texts.at(-1)!.body).toBe("Great, Dana. Anything else you'd like painted while we're there?");
  });

  test("with texting switched off a person can't text from the app either; a lead the assistant never wrote to has no conversation", async () => {
    const { t, net, owner, lead } = await world({ enabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    await expect(owner.as.action(api.leadAgent.staff.send, { intakeLeadId: id, body: "hi", channel: "sms" })).rejects.toThrow(/Texting is switched off/);
    expect(net.texts).toEqual([]);
    const typed = (await owner.as.mutation(api.intake.create, { source: "manual", name: "Typed In", phone: "432-555-0177" })).id;
    expect(await owner.as.query(api.leadAgent.staff.conversation, { intakeLeadId: typed })).toBeNull();
    await expect(owner.as.action(api.leadAgent.staff.send, { intakeLeadId: typed, body: "hi" })).rejects.toThrow(/isn't talking to this lead/);
  });
});

describe("texts to the office number", () => {
  test("from a lead's number they reach the lead assistant; from anyone else the office line behaves as before", async () => {
    const { t, net, lead, sms, thread } = await world({ enabled: true, smsEnabled: true });
    // The office line's own user: a company owner with a mobile and the line on.
    const peak = await signUp(t, "owner@peak.example");
    await peak.as.mutation(api.users.setMobile, { mobile: "432-555-0100" });
    await peak.as.mutation(api.agent.configure, { organizationId: peak.organizationId, on: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);

    // A bad signature is refused whoever it claims to be from.
    const bad = await t.fetch("/twilio/sms", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "bad" }, body: new URLSearchParams({ From: DANA.phone, Body: "hi" }).toString() });
    expect(bad.status).toBe(403);
    expect((await thread(id)).messages.length).toBe(1);

    // The lead's number: stored on their conversation, answered by the lead assistant, nothing in the office line's log.
    script(say("Thanks! Is it your own home?"));
    const res = await sms("The kitchen");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    await tick(t);
    expect((await thread(id)).messages.map((m) => [m.direction, m.body])).toEqual([
      ["out", "Hi Dana, what would you like painted? Reply STOP to opt out."],
      ["in", "The kitchen"],
      ["out", "Thanks! Is it your own home?"],
    ]);
    expect(await t.run((ctx) => ctx.db.query("agentLog").collect())).toEqual([]);

    // The office line's owner texts HELP: the office line answers exactly as it did.
    const before = net.texts.length;
    const help = await sms("HELP", "+14325550100");
    expect(await help.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    await tick(t);
    expect(net.texts.slice(before)).toEqual([{ to: "+14325550100", body: expect.stringContaining("Reply YES") }]);
    expect((await t.run((ctx) => ctx.db.query("agentLog").collect())).map((l) => l.direction)).toEqual(["in", "out"]);
    expect(await t.run(async (ctx) => (await ctx.db.query("leadMessages").collect()).length)).toBe(3);

    // A stranger's number: nothing back, nothing stored with the leads, as before.
    const sent = net.texts.length;
    const calls = claude.calls.length;
    const stranger = await sms("who is this?", "+15125550199");
    expect(stranger.status).toBe(200);
    await tick(t);
    expect(net.texts.length).toBe(sent);
    expect(claude.calls.length).toBe(calls);
    expect(await t.run(async (ctx) => (await ctx.db.query("leadMessages").collect()).length)).toBe(3);

    // Once a lead's conversation is closed, their number is the office line's again.
    await t.mutation(internal.leadAgent.threads.close, { threadId: (await thread(id))._id, reason: "not interested", outcome: "reached" });
    expect(await t.query(internal.leadAgent.threads.hasOpenThread, { from: DANA.phone })).toBe(false);
  });
});

describe("not interested", () => {
  test("closes the conversation with a polite goodbye and a line in the lead's history", async () => {
    const { t, net, lead, sms, thread, sweep } = await world({ enabled: true, smsEnabled: true });
    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    script(use("not_interested", { reason: "already hired someone" }), say("No problem at all, Dana. Thanks for letting us know!"));
    await sms("We already hired someone, thanks");
    await tick(t);
    expect(net.texts.at(-1)!.body).toBe("No problem at all, Dana. Thanks for letting us know!");
    const th = await thread(id);
    expect(th).toMatchObject({ status: "closed", closedReason: "not interested: already hired someone" });
    expect(th.attempts.map((a) => a.note)).toContain("Lead assistant: not interested: already hired someone");
    vi.advanceTimersByTime(30 * HOUR);
    await sweep();
    expect(net.texts.length).toBe(2);
    expect(claude.calls.length).toBe(3);
  });
});

// ---- Email set up in the app, not on the deployment ----

const APP_KEY = "re_test_app_key_WXYZ";
const APP_SECRET = `whsec_${btoa("another-reply-secret-0123456789")}`;
const SENDER = "GoodFit Painting <hello@goodfitpainting.example>";

/** A deployment with no email settings of its own, and the lock that seals what is typed into the app. */
function noDeploymentEmail() {
  for (const k of ["RESEND_API_KEY", "RESEND_FROM", "REPLY_DOMAIN", "RESEND_WEBHOOK_SECRET"]) vi.stubEnv(k, "");
  vi.stubEnv("MAILBOX_KEY", btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))));
}

/** A reply arriving at /email/inbound, signed with `secret` as the email service signs it. */
async function inboundReply(t: T, secret: string, to: string, emailId = "in_1") {
  const body = JSON.stringify({ type: "email.received", data: { email_id: emailId, from: DANA.email, to: [to], subject: "Re: Your request" } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret.replace("whsec_", "")), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`msg_1.${ts}.${body}`)));
  return t.fetch("/email/inbound", { method: "POST", headers: { "svix-id": "msg_1", "svix-timestamp": String(ts), "svix-signature": `v1,${btoa(String.fromCharCode(...mac))}` }, body });
}

describe("email set up in the app", () => {
  test("the key and the reply secret are stored sealed and no query gives them back: only that they are set, and their last four", async () => {
    noDeploymentEmail();
    const { t, owner } = await world({});
    const staff = await signUp(t, "va@goodfit.example", { role: "staff" });
    expect((await owner.as.query(api.leadAgent.settings.get, {})).email).toMatchObject({ keySet: false, keyLast4: null, keyFrom: null, from: null, replyDomain: null, replySecretSet: false, canSend: false, canReceive: false });
    // The address replies are sent to, for the owner to copy into the email service.
    vi.stubEnv("CONVEX_SITE_URL", "https://x.convex.site/");
    expect((await owner.as.query(api.leadAgent.settings.get, {})).email.inboundUrl).toBe("https://x.convex.site/email/inbound");
    vi.stubEnv("CONVEX_SITE_URL", "");
    expect((await owner.as.query(api.leadAgent.settings.get, {})).email.inboundUrl).toBeNull();

    // Pasted with a space and "Bearer" in front: tidied, sealed, and only the end is said back.
    expect(await owner.as.action(api.leadAgent.email.saveKey, { key: `  Bearer ${APP_KEY} ` })).toEqual({ last4: "WXYZ" });
    expect(await owner.as.action(api.leadAgent.email.saveReplySecret, { secret: APP_SECRET })).toEqual({ last4: APP_SECRET.slice(-4) });
    await owner.as.mutation(api.leadAgent.email.saveSender, { from: `  ${SENDER} ` });
    await owner.as.mutation(api.leadAgent.email.saveReplyDomain, { domain: " @Reply.GoodFitPainting.example " });
    const row = (await t.run((ctx) => ctx.db.query("leadAgentSettings").first()))!;
    expect(row.emailKeyEnc).toMatch(/^v1\./);
    expect(row.replySecretEnc).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain(APP_KEY);
    expect(JSON.stringify(row)).not.toContain(APP_SECRET);
    expect(row).toMatchObject({ emailKeyLast4: "WXYZ", emailFrom: SENDER, replyDomain: "reply.goodfitpainting.example", enabled: false });

    for (const who of [owner, staff]) {
      const got = await who.as.query(api.leadAgent.settings.get, {});
      expect(got.email).toEqual({
        keySet: true,
        keyLast4: "WXYZ",
        keyFrom: "app",
        from: SENDER,
        fromFrom: "app",
        replyDomain: "reply.goodfitpainting.example",
        replyDomainFrom: "app",
        replySecretSet: true,
        replySecretLast4: APP_SECRET.slice(-4),
        replySecretFrom: "app",
        canSend: true,
        canReceive: true,
        inboundUrl: got.email.inboundUrl,
      });
      // Nothing the panel reads carries the key, the secret, or their sealed forms.
      const all = JSON.stringify(got);
      for (const secret of [APP_KEY, APP_SECRET, row.emailKeyEnc!, row.replySecretEnc!]) expect(all).not.toContain(secret);
      expect(got.notes.join(" ")).not.toContain("Email isn't set up");
    }

    // Taking each away again.
    await owner.as.mutation(api.leadAgent.email.removeReplySecret, {});
    expect((await owner.as.query(api.leadAgent.settings.get, {})).notes.join(" ")).toContain("Emails will go out, but replies by email aren't set up yet");
    await owner.as.mutation(api.leadAgent.email.removeKey, {});
    await owner.as.mutation(api.leadAgent.email.saveSender, { from: "" });
    await owner.as.mutation(api.leadAgent.email.saveReplyDomain, { domain: "" });
    const after = await owner.as.query(api.leadAgent.settings.get, {});
    expect(after.email).toMatchObject({ keySet: false, keyLast4: null, keyFrom: null, from: null, replyDomain: null, replySecretSet: false, canSend: false });
    expect(after.notes.join(" ")).toContain("Email isn't set up yet, so no emails will go out.");
    const cleared = (await t.run((ctx) => ctx.db.query("leadAgentSettings").first()))!;
    for (const field of ["emailKeyEnc", "emailKeyLast4", "emailFrom", "replyDomain", "replySecretEnc", "replySecretLast4"] as const) expect(cleared[field]).toBeUndefined();
  });

  test("only the owner saves, removes or tests; a value that can't be right is turned away and nothing is stored", async () => {
    noDeploymentEmail();
    const { t, owner } = await world({});
    const staff = await signUp(t, "va@goodfit.example", { role: "staff" });
    const stranger = await signUp(t, "someone@else.example");
    for (const who of [staff, stranger]) {
      await expect(who.as.action(api.leadAgent.email.saveKey, { key: APP_KEY })).rejects.toThrow();
      await expect(who.as.action(api.leadAgent.email.saveReplySecret, { secret: APP_SECRET })).rejects.toThrow();
      await expect(who.as.mutation(api.leadAgent.email.saveSender, { from: SENDER })).rejects.toThrow();
      await expect(who.as.mutation(api.leadAgent.email.saveReplyDomain, { domain: "reply.goodfit.example" })).rejects.toThrow();
      await expect(who.as.mutation(api.leadAgent.email.removeKey, {})).rejects.toThrow();
      await expect(who.as.mutation(api.leadAgent.email.removeReplySecret, {})).rejects.toThrow();
      await expect(who.as.action(api.leadAgent.email.sendTest, {})).rejects.toThrow();
    }
    await expect(owner.as.action(api.leadAgent.email.saveKey, { key: "re_short" })).rejects.toThrow(/doesn't look like an email key/);
    await expect(owner.as.action(api.leadAgent.email.saveKey, { key: "re_test two words here" })).rejects.toThrow(/doesn't look like an email key/);
    await expect(owner.as.action(api.leadAgent.email.saveReplySecret, { secret: "not a secret!!" })).rejects.toThrow(/doesn't look like a reply secret/);
    await expect(owner.as.mutation(api.leadAgent.email.saveSender, { from: "GoodFit Painting" })).rejects.toThrow(/sender address looks like/);
    await expect(owner.as.mutation(api.leadAgent.email.saveReplyDomain, { domain: "hello@goodfit.example" })).rejects.toThrow(/reply domain looks like/);
    expect(await t.run((ctx) => ctx.db.query("leadAgentSettings").collect())).toEqual([]);

    // Without the lock that seals it, a key is refused rather than stored in the open.
    vi.stubEnv("MAILBOX_KEY", "");
    await expect(owner.as.action(api.leadAgent.email.saveKey, { key: APP_KEY })).rejects.toThrow(/Nothing was saved/);
    expect(await t.run((ctx) => ctx.db.query("leadAgentSettings").collect())).toEqual([]);
  });

  test("the deployment's own key and sender win over the app's", async () => {
    vi.stubEnv("MAILBOX_KEY", btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))));
    const { net, owner } = await world({});
    await owner.as.action(api.leadAgent.email.saveKey, { key: APP_KEY });
    await owner.as.mutation(api.leadAgent.email.saveSender, { from: SENDER });
    // The deployment's key is never shown, not even its end.
    expect((await owner.as.query(api.leadAgent.settings.get, {})).email).toMatchObject({ keySet: true, keyFrom: "deployment", keyLast4: null, from: SENDER, fromFrom: "app", replyDomain: "reply.goodfit.example", replyDomainFrom: "deployment", canReceive: true });
    expect(await owner.as.action(api.leadAgent.email.sendTest, {})).toEqual({ status: "sent", to: "owner@goodfit.example" });
    // The deployment has a key but no sender of its own: its key, the app's sender.
    expect(net.emails.at(-1)).toMatchObject({ key: "re_test", from: SENDER });
    vi.stubEnv("RESEND_FROM", "Webb Leads <ops@webbleads.example>");
    await owner.as.action(api.leadAgent.email.sendTest, {});
    expect(net.emails.at(-1)).toMatchObject({ key: "re_test", from: "Webb Leads <ops@webbleads.example>" });
    expect((await owner.as.query(api.leadAgent.settings.get, {})).email).toMatchObject({ from: "Webb Leads <ops@webbleads.example>", fromFrom: "deployment" });
  });

  test("with no key anywhere nothing goes out, the panel says so, and the assistant can't be turned on", async () => {
    noDeploymentEmail();
    const { t, net, owner } = await world({});
    expect(await owner.as.action(api.leadAgent.email.sendTest, {})).toEqual({ status: "no_key" });
    expect(await t.action(internal.notify.send, { subject: "A notice", lines: ["One line."], path: "/ops?tab=intake" })).toMatchObject({ status: "skipped" });
    expect(net.emails).toEqual([]);
    const got = await owner.as.query(api.leadAgent.settings.get, {});
    expect(got.email).toMatchObject({ keySet: false, canSend: false, canReceive: false });
    expect(got.notes).toContain("Email isn't set up yet, so no emails will go out.");

    // Email only, and email can't send: refused. A key alone isn't enough either, with no way to hear back.
    await expect(owner.as.mutation(api.leadAgent.settings.save, { enabled: true })).rejects.toThrow(/has no way to write to a homeowner and hear back/);
    await owner.as.action(api.leadAgent.email.saveKey, { key: APP_KEY });
    await expect(owner.as.mutation(api.leadAgent.settings.save, { enabled: true })).rejects.toThrow(/has no way to write to a homeowner and hear back/);
    expect((await owner.as.query(api.leadAgent.settings.get, {})).enabled).toBe(false);
    // Texting off and email switched off: refused whatever is set up.
    await expect(owner.as.mutation(api.leadAgent.settings.save, { enabled: true, emailEnabled: false })).rejects.toThrow(/has no way/);
    // Replies set up: now it can.
    await owner.as.mutation(api.leadAgent.email.saveReplyDomain, { domain: "reply.goodfit.example" });
    await owner.as.action(api.leadAgent.email.saveReplySecret, { secret: APP_SECRET });
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: true });
    expect((await owner.as.query(api.leadAgent.settings.get, {})).enabled).toBe(true);
  });

  test("texting set up is enough to turn it on; texting switched on but not set up is not", async () => {
    noDeploymentEmail();
    const { owner } = await world({});
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: true, smsEnabled: true });
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: false });
    vi.stubEnv("TWILIO_FROM", "");
    await expect(owner.as.mutation(api.leadAgent.settings.save, { enabled: true })).rejects.toThrow(/has no way/);
    // Switches other than the master one still save while it is off.
    await owner.as.mutation(api.leadAgent.settings.save, { smsEnabled: false, visitMinutes: 45 });
    expect(await owner.as.query(api.leadAgent.settings.get, {})).toMatchObject({ enabled: false, smsEnabled: false, visitMinutes: 45 });
  });

  test("with only the app's key, a staff notice and the assistant's email go out with that key and sender, and replies come back to the app's reply domain", async () => {
    noDeploymentEmail();
    const { t, net, owner, lead, thread } = await world({});
    await owner.as.action(api.leadAgent.email.saveKey, { key: APP_KEY });
    await owner.as.mutation(api.leadAgent.email.saveSender, { from: SENDER });
    await owner.as.mutation(api.leadAgent.email.saveReplyDomain, { domain: "reply.goodfitpainting.example" });
    await owner.as.action(api.leadAgent.email.saveReplySecret, { secret: APP_SECRET });
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: true });

    expect(await t.action(internal.notify.send, { subject: "A notice", lines: ["One line."], path: "/ops?tab=intake" })).toMatchObject({ status: "sent" });
    expect(net.toStaff()).toMatchObject([{ subject: "Webb Leads Ops: A notice", key: APP_KEY, from: SENDER }]);

    script(say("Hi Dana, what would you like painted?"));
    const id = await lead();
    await tick(t, FIRST);
    const token = (await thread(id)).replyToken;
    expect(net.toHomeowner()).toMatchObject([{ key: APP_KEY, from: SENDER, replyTo: `r-${token}@reply.goodfitpainting.example` }]);
    expect((await thread(id)).messages).toMatchObject([{ direction: "out", channel: "email", providerId: "em_2" }]);
  });

  test("a reply is checked with the app's reply secret when the deployment has none, and read back with the app's key", async () => {
    noDeploymentEmail();
    const t = setup();
    const net = stubNet({ received: { in_1: { from: "Dana <dana@example.com>", subject: "Re: Your request", text: "The whole exterior.\n\nOn Mon, Nov 9, 2026 GoodFit wrote:\n> Hi Dana" } } });
    const owner = await signUp(t, "owner@goodfit.example", { role: "super_admin" });
    // Nothing saved yet: replies aren't set up at all.
    expect((await inboundReply(t, APP_SECRET, "r-sometoken1234@reply.goodfitpainting.example")).status).toBe(503);
    await owner.as.action(api.leadAgent.email.saveKey, { key: APP_KEY });
    await owner.as.mutation(api.leadAgent.email.saveReplyDomain, { domain: "reply.goodfitpainting.example" });
    await owner.as.action(api.leadAgent.email.saveReplySecret, { secret: APP_SECRET });
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: true });
    script(say("Hi Dana, what would you like painted?"));
    await t.mutation(internal.intake.receive, { payload: { full_name: "Dana Reyes", email: DANA.email, city: "Midland", leadgen_id: "E1", campaign_name: "Painting", consent: "yes" }, source: "meta" });
    await tick(t, FIRST);
    const th = (await t.run((ctx) => ctx.db.query("leadThreads").first()))!;
    const to = `r-${th.replyToken}@reply.goodfitpainting.example`;

    // Signed with some other secret: turned away, nothing read, nothing stored.
    expect((await inboundReply(t, WEBHOOK_SECRET, to)).status).toBe(403);
    expect(net.reads).toEqual([]);
    script(say("Thanks! Is it your own home?"));
    expect((await inboundReply(t, APP_SECRET, to)).status).toBe(200);
    await tick(t);
    expect(net.reads).toEqual([APP_KEY]);
    expect((await t.run((ctx) => ctx.db.query("leadMessages").collect())).map((m) => [m.direction, m.channel, m.body])).toEqual([
      ["out", "email", "Hi Dana, what would you like painted?"],
      ["in", "email", "The whole exterior."],
      ["out", "email", "Thanks! Is it your own home?"],
    ]);
  });

  test("the test email goes to the owner's own address and says in words why it didn't, when it didn't", async () => {
    noDeploymentEmail();
    const { net, owner } = await world({});
    await owner.as.action(api.leadAgent.email.saveKey, { key: APP_KEY });
    await owner.as.mutation(api.leadAgent.email.saveSender, { from: SENDER });
    expect(await owner.as.action(api.leadAgent.email.sendTest, {})).toEqual({ status: "sent", to: "owner@goodfit.example" });
    expect(net.emails).toMatchObject([{ to: ["owner@goodfit.example"], subject: "Test email: it works", key: APP_KEY, from: SENDER }]);
    expect(net.emails[0].text).toContain(`This is a test from ${BRAND}'s lead assistant.`);

    // The email service says no: its own reason comes back.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "The goodfitpainting.example domain is not verified." }), { status: 403 })));
    expect(await owner.as.action(api.leadAgent.email.sendTest, {})).toEqual({ status: "failed", to: "owner@goodfit.example", error: "The goodfitpainting.example domain is not verified." });
  });

  test("saving another setting keeps the email setup and our own company; taking the company away still works", async () => {
    noDeploymentEmail();
    const { t, owner } = await world({});
    await owner.as.action(api.leadAgent.email.saveKey, { key: APP_KEY });
    await owner.as.action(api.leadAgent.email.saveReplySecret, { secret: APP_SECRET });
    await owner.as.mutation(api.leadAgent.email.saveSender, { from: SENDER });
    await owner.as.mutation(api.leadAgent.email.saveReplyDomain, { domain: "reply.goodfitpainting.example" });
    await owner.as.mutation(api.leadAgent.settings.save, { ownOrganizationId: owner.organizationId });
    const before = (await t.run((ctx) => ctx.db.query("leadAgentSettings").first()))!;

    await owner.as.mutation(api.leadAgent.settings.save, { enabled: true, smsEnabled: true, visitMinutes: 90, hours: [{ day: 2, from: "08:00", to: "12:00" }] });
    await owner.as.mutation(api.leadAgent.settings.save, { enabled: false });
    const after = (await t.run((ctx) => ctx.db.query("leadAgentSettings").first()))!;
    expect(after).toMatchObject({
      emailKeyEnc: before.emailKeyEnc,
      emailKeyLast4: "WXYZ",
      emailFrom: SENDER,
      replyDomain: "reply.goodfitpainting.example",
      replySecretEnc: before.replySecretEnc,
      replySecretLast4: before.replySecretLast4,
      ownOrganizationId: owner.organizationId,
      visitMinutes: 90,
      smsEnabled: true,
    });
    expect(await owner.as.action(api.leadAgent.email.sendTest, {})).toMatchObject({ status: "sent" });

    // And the other way: saving the email setup leaves the switches alone.
    await owner.as.mutation(api.leadAgent.email.saveSender, { from: "hello@goodfitpainting.example" });
    expect((await t.run((ctx) => ctx.db.query("leadAgentSettings").first()))!).toMatchObject({ emailFrom: "hello@goodfitpainting.example", visitMinutes: 90, smsEnabled: true, ownOrganizationId: owner.organizationId });

    // Choosing no company takes the field off the row, as it did before.
    await owner.as.mutation(api.leadAgent.settings.save, { ownOrganizationId: null });
    const none = (await t.run((ctx) => ctx.db.query("leadAgentSettings").first()))!;
    expect(none.ownOrganizationId).toBeUndefined();
    expect(none.emailKeyLast4).toBe("WXYZ");
  });
});

// ---- Telling the owner ----

describe("telling the owner", () => {
  /** A lead posted to the intake webhook, as Zapier or a form posts it. */
  const post = async (t: T, payload: Record<string, unknown>) => {
    const res = await t.fetch("/intake/lead?key=s3cret&source=meta", { method: "POST", body: JSON.stringify(payload) });
    await tick(t);
    return res.status;
  };
  const MIDLAND = { full_name: "Dana Reyes", phone_number: "432-555-0101", email: DANA.email, city: "Midland", zip_code: "79705", what_would_you_like_painted: "cabinets", timeline: "next month", leadgen_id: "N1", consent: "yes" };

  test("a new lead in Midland or Odessa: one notice with who they are, how to reach them and what they want; not for one out of the area, a duplicate or a repeat", async () => {
    vi.stubEnv("INTAKE_KEY", "s3cret");
    vi.stubEnv("SITE_URL", "https://app.example");
    const { t, net } = await world({});
    expect(await post(t, MIDLAND)).toBe(201);
    expect(net.toStaff().map((e) => e.subject)).toEqual(["Webb Leads Ops: New lead of yours: Dana Reyes, cabinets"]);
    expect(net.toStaff()[0].text).toBe(
      [
        "Phone: 432-555-0101 · dana@example.com",
        "Where: Midland, 79705",
        "What they want: cabinets · next month",
        "Nobody has written to them yet: it is in Intake waiting for a call.",
        "",
        "https://app.example/ops?tab=intake",
      ].join("\n"),
    );
    // No mobile saved for the owner: no text is sent to anyone.
    expect(net.texts).toEqual([]);

    // The form firing again for the same lead is not news.
    expect(await post(t, MIDLAND)).toBe(200);
    expect(net.toStaff().length).toBe(1);

    // Outside Midland and Odessa: the general notice, as before.
    expect(await post(t, { ...MIDLAND, full_name: "Lee Park", phone_number: "806-555-0102", email: "lee@example.com", city: "Lubbock", zip_code: "79401", leadgen_id: "N2" })).toBe(201);
    expect(net.toStaff().map((e) => e.subject)[1]).toMatch(/^Webb Leads Ops: New lead to confirm: Lee Park/);

    // The same phone again under a new id is a possible duplicate: the general notice, never "of yours".
    expect(await post(t, { ...MIDLAND, leadgen_id: "N3" })).toBe(201);
    expect(net.toStaff().map((e) => e.subject)[2]).toMatch(/^Webb Leads Ops: New lead to confirm: Dana Reyes/);
    expect(net.toStaff().length).toBe(3);
    expect(net.toStaff().filter((e) => e.subject.includes("of yours")).length).toBe(1);
  });

  test("with the assistant on, the notice says it is writing to them; an Odessa ZIP alone counts", async () => {
    vi.stubEnv("INTAKE_KEY", "s3cret");
    const { t, net } = await world({ enabled: true });
    script(say("Hi Sam, what would you like painted?"));
    expect(await post(t, { full_name: "Sam Ortiz", phone_number: "432-555-0102", email: "sam@example.com", zip_code: "79761", leadgen_id: "N9", consent: "yes" })).toBe(201);
    const notice = net.toStaff().find((e) => e.subject.includes("of yours"))!;
    expect(notice.subject).toBe("Webb Leads Ops: New lead of yours: Sam Ortiz");
    expect(notice.text).toContain("Where: 79761");
    expect(notice.text).toContain("What they want: not said yet");
    expect(notice.text).toContain("The assistant is writing to them now to set up an estimate visit.");
  });

  test("the owner's own mobile gets the same words by text: a new lead, a visit booked; never in test mode, never a made-up number", async () => {
    vi.stubEnv("INTAKE_KEY", "s3cret");
    const { t, net, owner, lead, sms } = await world({ enabled: true, smsEnabled: true });
    const staff = await signUp(t, "va@goodfit.example", { role: "staff" });
    const OWNER_MOBILE = "+14325550000";
    // The number the owner saved for himself (Company settings → Notifications). Staff's is not texted.
    await t.run(async (ctx) => {
      await ctx.db.patch(owner.userId, { mobile: OWNER_MOBILE });
      await ctx.db.patch(staff.userId, { mobile: "+14325550001" });
    });
    const toOwner = () => net.texts.filter((x) => x.to === OWNER_MOBILE).map((x) => x.body);

    // An ordinary staff notice is an email only.
    await t.action(internal.notify.send, { subject: "A notice", lines: ["One line."], path: "/ops?tab=intake" });
    expect(toOwner()).toEqual([]);

    await post(t, { ...MIDLAND, phone_number: "432-555-0177", email: "pat@example.com", full_name: "Pat Lin", consent: undefined });
    expect(toOwner()).toEqual(["New lead of yours: Pat Lin, cabinets\nPhone: 432-555-0177 · pat@example.com\nWhere: Midland, 79705\nWhat they want: cabinets · next month\nNobody has written to them yet: it is in Intake waiting for a call."]);
    expect(net.texts.filter((x) => x.to === "+14325550001")).toEqual([]);

    script(say("Hi Dana, what would you like painted?"));
    await lead();
    await tick(t, FIRST);
    script(use("book_visit", { start: "2026-11-14T16:00:00.000Z", address: "12 Oak St" }), say("unused"));
    await sms("Exterior, 12 Oak St, Saturday at 10");
    await tick(t);
    expect(toOwner().at(-1)).toBe("Visit booked: Dana Reyes, Sat, Nov 14 at 10:00 AM\nWhen: Sat, Nov 14 at 10:00 AM\nWho: Dana Reyes, 432-555-0101\nWhere: 12 Oak St");

    // Test mode: nothing real is texted, to the owner either.
    vi.stubEnv("LEAD_SMS_MODE", "simulate");
    const before = net.texts.length;
    await post(t, { ...MIDLAND, phone_number: "432-555-0178", email: "kim@example.com", full_name: "Kim Vo", leadgen_id: "N5", consent: undefined });
    expect(net.toStaff().at(-1)!.subject).toBe("Webb Leads Ops: New lead of yours: Kim Vo, cabinets");
    expect(net.texts.length).toBe(before);
  });
});
