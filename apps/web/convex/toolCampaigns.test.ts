import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { nextMove, RAMP, toolLimit } from "./lib/toolRamp";
import { setup, signUp } from "./test.setup";

const AT = "2027-01-04T18:00:00.000Z";
const DAY = 86_400_000;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(AT) });
  vi.stubEnv("SMARTLEAD_API_KEY", "sl-key");
  vi.stubEnv("MAILBOX_KEY", btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))));
  vi.stubEnv("CONVEX_SITE_URL", "https://x.convex.site");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Call = { path: string; body: Record<string, never> & { lead_list?: Array<{ email: string; custom_fields: Record<string, string> }> } };
type Answer = (path: string, body: Call["body"]) => Response | undefined;
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
/** Smartlead as its API pages describe it. `answer` stands in for any one call. */
function fake(answer: Answer = () => undefined) {
  const calls: Call[] = [];
  let next = 70;
  const state = { answer };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const u = new URL(url);
    const path = u.pathname.replace("/api/v1", "");
    const body = init?.body ? JSON.parse(init.body) : {};
    if (init?.method === "POST") calls.push({ path, body });
    const own = state.answer(path, body);
    if (own) return own;
    if (path === "/email-accounts/") return json([{ id: 1, from_email: "a@boom.example" }, { id: 2, from_email: "b@boom.example" }, { id: 3, from_email: "c@land.example" }]);
    if (path === "/campaigns/create") return json({ id: ++next });
    if (path.endsWith("/webhooks")) return json({ id: 900 });
    if (path === "/campaigns/") return json([{ id: 71, name: "x", status: "ACTIVE" }, { id: 500, name: "someone else's", status: "ACTIVE" }]);
    if (path === "/campaigns/bulk-status") return json({ ok: true, updated: body.campaign_ids, failed: [] });
    if (path === "/leads/") return json({ id: 4242 });
    if (path.endsWith("/leads")) return json({ ok: true, upload_count: body.lead_list.length, emailToLeadIdMap: { newlyAddedLeads: Object.fromEntries(body.lead_list.map((l: { email: string }, i: number) => [l.email, 1000 + i])), existingLeads: {}, existingLeadsInOtherCampaigns: {} } });
    return json({ ok: true });
  }));
  return { calls, state, to: (end: string) => calls.filter((c) => c.path.endsWith(end)) };
}

async function world(t = setup(), email = "jo@boom.example") {
  const co = await signUp(t, email, { role: "staff" });
  const { organizationId } = co;
  await t.run((ctx) => ctx.db.patch(organizationId, { toolsUnlockedAt: AT, name: "Boom Services", address: "1 Main St", city: "Midland", state: "TX", zip: "79701" }));
  const batchId = await t.run((ctx) => ctx.db.insert("emailCampaigns", { organizationId, createdBy: co.userId, createdAt: AT, followUps: [3, 7], status: "review" }));
  const draft = (name: string, over: Record<string, unknown> = {}) => t.run(async (ctx) => {
    const to = `${name.toLowerCase()}@owner.test.com`;
    const contactId = await ctx.db.insert("outreachContacts", {
      organizationId, key: `k-${name}`, name: `${name} LLC`, company: `${name} LLC`, mailing: {}, properties: 1, totalValueCents: 1, why: "Owns rentals", kinds: ["investor"], listIds: [], status: "new",
      emails: [{ email: to, source: "x", verified: true }], email: { state: "drafted", at: AT }, createdAt: AT, ...over,
    } as never);
    for (const [step, body] of [`Hi ${name},\n\nYour <4 units> & more`, "First nudge", "Last nudge"].entries())
      await ctx.db.insert("outreachEmails", { organizationId, campaignId: batchId, contactId, step, to, subject: step ? `Re: About ${name}` : `About ${name}`, body, status: "draft", replyToken: "t" });
    return contactId;
  });
  const create = (mailboxIds = [1, 2], warm = false) => co.as.action(api.toolCampaigns.create, { organizationId, batchId, name: "Apartments", mailboxIds, warm });
  const go = (campaignId: number, includeUnsure = false) => co.as.action(api.toolCampaigns.handOver, { organizationId, batchId, campaignId, includeUnsure });
  const statuses = async (id: Id<"outreachContacts">) => (await t.run((ctx) => ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", id)).collect())).map((e) => e.status);
  return { t, co, organizationId, batchId, draft, create, go, statuses };
}

describe("emails written here, sent by Smartlead", () => {
  test("each person's own words go over, in a campaign with only the mailboxes picked and nothing started", async () => {
    const w = await world();
    const sl = fake();
    const id = await w.draft("Oak");
    const { id: campaign } = await w.create([1], true);
    expect(sl.to(`/${campaign}/sequences`)[0].body).toEqual({ sequences: [
      { id: null, seq_number: 1, subject: "{{subject_1}}", email_body: "{{body_1}}<br><br>Boom Services · 1 Main St, Midland, TX 79701", seq_delay_details: { delay_in_days: 0 } },
      { id: null, seq_number: 2, subject: "", email_body: "{{body_2}}<br><br>Boom Services · 1 Main St, Midland, TX 79701", seq_delay_details: { delay_in_days: 3 } },
      { id: null, seq_number: 3, subject: "", email_body: "{{body_3}}<br><br>Boom Services · 1 Main St, Midland, TX 79701", seq_delay_details: { delay_in_days: 4 } },
    ] });
    expect(sl.to(`/${campaign}/email-accounts`)[0].body).toEqual({ email_account_ids: [1] });
    expect(sl.calls.some((c) => c.path.endsWith("/status"))).toBe(false);
    // The limits are on before the campaign exists.
    expect(sl.calls.findIndex((c) => c.path === "/email-accounts/1")).toBeLessThan(sl.calls.findIndex((c) => c.path === "/campaigns/create"));

    expect(await w.go(campaign)).toEqual({ sent: 1, refused: 0 });
    expect(sl.to("/leads")[0].body.lead_list).toEqual([{ email: "oak@owner.test.com", company_name: "Oak LLC", custom_fields: { subject_1: "About Oak", body_1: "Hi Oak,<br><br>Your &lt;4 units&gt; &amp; more", body_2: "First nudge", body_3: "Last nudge" } }]);
    // Frozen: not editable, not Gmail's, not sent again, and not undone by closing the drawer.
    expect(await w.statuses(id)).toEqual(["handed", "handed", "handed"]);
    await expect(w.go(campaign)).rejects.toThrow("None of these can go yet");
    await expect(w.co.as.mutation(api.emailOutreach.approve, { organizationId: w.organizationId, campaignId: w.batchId })).rejects.toThrow();
    await w.co.as.mutation(api.emailOutreach.removeOwner, { organizationId: w.organizationId, campaignId: w.batchId, contactId: id });
    expect(await w.statuses(id)).toEqual(["handed", "handed", "handed"]);
    expect(sl.to("/leads")).toHaveLength(1);
  });

  test("no answer keeps them as unconfirmed; trying again sends the same people to the same campaign", async () => {
    const w = await world();
    const sl = fake();
    const id = await w.draft("Oak");
    const { id: campaign } = await w.create();
    sl.state.answer = (path) => (path.endsWith("/leads") ? json({}, 502) : undefined);
    await expect(w.go(campaign)).rejects.toThrow("may or may not have them");
    expect(await w.statuses(id)).toEqual(["handed", "handed", "handed"]);
    expect((await w.co.as.query(api.toolCampaigns.check, { organizationId: w.organizationId, batchId: w.batchId, includeUnsure: false })).unconfirmed).toEqual({ campaignId: campaign, count: 1 });
    sl.state.answer = (path) => (path.endsWith("/leads") ? json({ ok: true, upload_count: 0, duplicate_count: 1, emailToLeadIdMap: { newlyAddedLeads: {}, existingLeads: { "oak@owner.test.com": 9 }, existingLeadsInOtherCampaigns: {} } }) : undefined);
    expect(await w.go(campaign)).toEqual({ sent: 1, refused: 0 });
    const [a, b] = sl.to("/leads");
    expect(b.body.lead_list).toEqual(a.body.lead_list);
    expect(await w.t.run((ctx) => ctx.db.query("sendLeads").collect())).toMatchObject([{ leadId: 9, state: "queued" }]);
  });

  test("someone who asks to stop before it's confirmed isn't added when it's tried again", async () => {
    const w = await world();
    const sl = fake();
    const oak = await w.draft("Oak");
    await w.draft("Elm");
    const { id: campaign } = await w.create();
    sl.state.answer = (path) => (path.endsWith("/leads") ? json({}, 502) : undefined);
    await expect(w.go(campaign)).rejects.toThrow("may or may not have them");
    await w.co.as.mutation(api.conversations.add, { organizationId: w.organizationId, contactId: oak, kind: "text_in", words: "", stop: true });
    sl.state.answer = () => undefined;
    expect(await w.go(campaign)).toEqual({ sent: 1, refused: 0 });
    expect(sl.to("/leads").at(-1)!.body.lead_list!.map((l) => l.email)).toEqual(["elm@owner.test.com"]);
    await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sl.to("/leads/4242/pause").length).toBeGreaterThan(0);
  });

  test("told no, every draft comes back; someone it has blocked is marked and the rest go", async () => {
    const w = await world();
    const sl = fake();
    const oak = await w.draft("Oak");
    const elm = await w.draft("Elm");
    const { id: campaign } = await w.create();
    sl.state.answer = (path) => (path.endsWith("/leads") ? json({ message: "Plan expired" }, 403) : undefined);
    await expect(w.go(campaign)).rejects.toThrow("Your drafts are still here");
    expect(await w.statuses(oak)).toEqual(["draft", "draft", "draft"]);
    sl.state.answer = (path) => (path.endsWith("/leads") ? json({ ok: true, upload_count: 1, block_count: 1, emailToLeadIdMap: { newlyAddedLeads: { "oak@owner.test.com": 1 } } }) : undefined);
    expect(await w.go(campaign)).toEqual({ sent: 1, refused: 1 });
    expect(await w.statuses(oak)).toEqual(["handed", "handed", "handed"]);
    expect(await w.statuses(elm)).toEqual(["failed", "failed", "failed"]);
  });

  test("an unconfirmed address waits unless asked for; someone who opted out never goes", async () => {
    const w = await world();
    const sl = fake();
    const unsure = await w.draft("Ash", { emails: [{ email: "ash@owner.test.com", source: "x" }] });
    const out = await w.draft("Fir");
    await w.t.run((ctx) => ctx.db.insert("emailOptOuts", { organizationId: w.organizationId, email: "fir@owner.test.com", at: AT, how: "reply" }));
    const { id: campaign } = await w.create();
    const ask = { organizationId: w.organizationId, batchId: w.batchId };
    expect(await w.co.as.query(api.toolCampaigns.check, { ...ask, includeUnsure: false })).toMatchObject({ count: 0, unchecked: 1 });
    await expect(w.go(campaign)).rejects.toThrow("None of these can go yet");
    expect(await w.go(campaign, true)).toEqual({ sent: 1, refused: 0 });
    expect(sl.to("/leads")[0].body.lead_list!.map((l) => l.email)).toEqual(["ash@owner.test.com"]);
    expect(await w.statuses(unsure)).toEqual(["handed", "handed", "handed"]);
    expect(await w.statuses(out)).toEqual(["draft", "draft", "draft"]);
  });

  test("a mailbox is one company's: another can't see it or send from it, nor use the campaign", async () => {
    const w = await world();
    fake();
    await w.draft("Oak");
    const { id: campaign } = await w.create([1, 2]);
    const land = await world(w.t, "pat@land.example");
    await land.draft("Elm");
    expect(await land.co.as.action(api.toolCampaigns.mailboxes, { organizationId: land.organizationId })).toEqual([{ id: 3, email: "c@land.example", mine: false }]);
    await expect(land.create([1])).rejects.toThrow("another company");
    await expect(land.go(campaign)).rejects.toThrow("another company");
    await land.create([3]);
    // The shared-email route keeps to the company's own too, and isn't offered a campaign that has no words.
    const shared = await land.co.as.action(api.sendingTool.newCampaign, { organizationId: land.organizationId, name: "Shared" });
    expect(shared.mailboxes).toBe(1);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("sendCampaigns").collect()).find((c) => c.campaignId === shared.id)!.mailboxIds)).toEqual([3]);
    expect((await w.co.as.action(api.sendingTool.campaigns, { organizationId: w.organizationId })).map((c) => c.id)).not.toContain(campaign);
  });

  test("asking to stop takes them out of Smartlead, tried again until it works", async () => {
    const w = await world();
    const sl = fake();
    const id = await w.draft("Oak");
    const { id: campaign } = await w.create();
    await w.go(campaign);
    await w.t.mutation(internal.sendingTool.event, { campaignId: campaign, type: "sent", email: "oak@owner.test.com" });
    const thread = async () => (await w.co.as.query(api.conversations.thread, { organizationId: w.organizationId, contactId: id }))!;
    expect((await thread()).moments[0].words).toContain("About Oak\n\nHi Oak,");
    expect((await thread()).coming.map((c) => [c.subject, c.status])).toEqual([["Follow-up 1", "handed"], ["Follow-up 2", "handed"]]);
    let down = true;
    sl.state.answer = (path) => (path.endsWith("/pause") && down ? json({}, 500) : undefined);
    expect(await w.co.as.mutation(api.conversations.add, { organizationId: w.organizationId, contactId: id, kind: "text_in", words: "", stop: true })).toEqual({ stillInCampaign: true });
    await vi.advanceTimersByTimeAsync(10);
    await w.t.finishInProgressScheduledFunctions();
    expect((await thread()).stillInCampaign).toBe(true);
    down = false;
    await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sl.to(`/${campaign}/leads/1000/pause`).length).toBeGreaterThan(1);
    expect(await thread()).toMatchObject({ stillInCampaign: false, coming: [] });
  });
});

describe("how much a mailbox may send", () => {
  const now = Date.parse(AT);
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  test("two weeks of warm-up, then a step a week to 30; bounces hold it or bring it down", () => {
    expect(RAMP).toEqual([0, 0, 5, 10, 15, 20, 25, 30]);
    const good = { reached: 100, bounced: 1 };
    expect(nextMove({ step: 0, stepAt: ago(6) }, good, now)).toBeNull();
    expect(nextMove({ step: 0, stepAt: ago(7) }, { reached: 0, bounced: 0 }, now)?.step).toBe(1);
    expect(nextMove({ step: 2, stepAt: ago(7) }, good, now)).toEqual({ step: 3, note: "" });
    expect(nextMove({ step: 2, stepAt: ago(7) }, { reached: 5, bounced: 0 }, now)).toMatchObject({ step: 2, note: expect.stringContaining("Not enough") });
    expect(nextMove({ step: 3, stepAt: ago(7) }, { reached: 100, bounced: 4 }, now)).toMatchObject({ step: 3 });
    // Down at once, even when held.
    expect(nextMove({ step: 4, stepAt: ago(1), held: true }, { reached: 100, bounced: 6 }, now)).toMatchObject({ step: 3 });
    expect(nextMove({ step: 4, stepAt: ago(9), held: true }, good, now)).toBeNull();
    expect(nextMove({ step: 7, stepAt: ago(30) }, good, now)).toBeNull();
  });

  test("each morning Smartlead is told first; a failed call changes nothing and is tried again", async () => {
    const w = await world();
    const sl = fake();
    await w.draft("Oak");
    const { id: campaign } = await w.create([1]);
    // Warming up, it isn't on the campaign: started early, nothing could go.
    expect(sl.to(`/${campaign}/email-accounts`)).toEqual([]);
    expect(sl.to("/email-accounts/1")[0].body).toEqual({ max_email_per_day: 20 });
    const ramp = async () => (await w.co.as.query(api.toolRamp.status, { organizationId: w.organizationId }))!;
    expect(await ramp()).toMatchObject({ perDay: 0, next: { at: "2027-01-18T18:00:00.000Z", perDay: 5 }, top: 30 });
    const morning = async (days: number) => {
      vi.setSystemTime(Date.now() + days * DAY);
      await w.t.action(internal.toolRamp.daily, {});
    };
    await morning(7);
    sl.state.answer = (path) => (path === "/email-accounts/1" ? json({}, 500) : undefined);
    await morning(7);
    expect((await ramp()).perDay).toBe(0);
    sl.state.answer = () => undefined;
    await morning(1);
    expect(sl.to("/email-accounts/1").at(-1)!.body).toEqual({ max_email_per_day: toolLimit(2) });
    expect(await ramp()).toMatchObject({ perDay: 5, next: { perDay: 10 } });
    expect(sl.to(`/${campaign}/email-accounts`).map((c) => c.body)).toEqual([{ email_account_ids: [1] }]);
    // Nothing sent that week: it stays.
    await morning(7);
    expect(await ramp()).toMatchObject({ perDay: 5, mailboxes: [{ note: "Not enough sent this week to go up yet" }] });
    await w.co.as.mutation(api.toolRamp.hold, { organizationId: w.organizationId, held: true });
    expect(await ramp()).toMatchObject({ held: true, next: null });
  });

  test("pausing stops this company's running campaigns and nobody else's", async () => {
    const w = await world();
    const sl = fake();
    await w.draft("Oak");
    expect((await w.create()).id).toBe(71);
    expect(await w.co.as.action(api.toolRamp.pause, { organizationId: w.organizationId })).toEqual({ paused: 1 });
    expect(sl.to("/bulk-status")[0].body).toEqual({ campaign_ids: [71], status: "PAUSED" });
  });
});
