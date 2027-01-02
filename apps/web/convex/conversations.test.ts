import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";

const AT = "2027-01-04T18:00:00.000Z";
const LATER = "2027-03-01T00:00:00.000Z";
beforeEach(() => void vi.useFakeTimers({ now: new Date(AT) }));
afterEach(() => void vi.useRealTimers());
const tick = (ms = 1000) => vi.setSystemTime(Date.now() + ms);

async function world(role: "staff" | null = null) {
  const t = setup();
  const co = await signUp(t, "jo@sample.example", role ? { role } : {});
  const { organizationId } = co;
  await t.run((ctx) => ctx.db.patch(organizationId, { toolsUnlockedAt: AT }));
  const owner = (name: string, over: Record<string, unknown> = {}) =>
    t.run((ctx) => ctx.db.insert("outreachContacts", {
      organizationId, key: `k-${name}`, name, mailing: { address: "9 OAK AVE", city: "DALLAS", state: "TX", zip: "75201" }, properties: 1, totalValueCents: 100, why: "Owns rentals",
      kinds: ["investor"], listIds: [], status: "new", phones: [{ number: "4325550101", type: "mobile", source: "x" }], emails: [{ email: "pat@owner.example", source: "x", verified: true }], createdAt: AT, ...over,
    } as never));
  const list = (waiting: boolean, now = new Date().toISOString(), limit = 50) => co.as.query(api.conversations.list, { organizationId, waiting, now, limit });
  const thread = async (contactId: Id<"outreachContacts">) => (await co.as.query(api.conversations.thread, { organizationId, contactId }))!;
  const add = (contactId: Id<"outreachContacts">, m: Record<string, unknown>) => co.as.mutation(api.conversations.add, { organizationId, contactId, words: "", ...m } as never);
  const campaign = (contactId: Id<"outreachContacts">, email = "pat@owner.example") =>
    t.run(async (ctx) => {
      await ctx.db.insert("sendCampaigns", { organizationId, tool: "smartlead", campaignId: 77, name: "January", createdBy: co.userId, createdAt: AT });
      await ctx.db.insert("sendLeads", { organizationId, contactId, campaignId: 77, email, state: "queued", at: AT });
    });
  const event = (type: string, text?: string) => t.mutation(internal.sendingTool.event, { campaignId: 77, type, email: "pat@owner.example", ...(text ? { text } : {}) } as never);
  return { t, co, organizationId, owner, list, thread, add, campaign, event };
}

describe("the Conversations page", () => {
  test("an email out, two replies and a text make one history; a reply waits until it is answered", async () => {
    const w = await world();
    const id = await w.owner("SMITH PAT");
    await w.campaign(id);
    await w.event("sent");
    expect((await w.list(false)).people).toMatchObject([{ owner: id, kind: "email", line: "1 email from January" }]);
    expect((await w.list(true)).people).toEqual([]);
    tick();
    await w.event("reply", "What would you charge?");
    tick();
    await w.event("reply", "Also, are you insured?");
    await w.event("reply", "Also, are you insured?");
    const waiting = (await w.list(true)).people;
    expect(waiting).toMatchObject([{ owner: id, kind: "reply", dueWhy: "reply", line: "They replied by email: Also, are you insured?" }]);
    expect((await w.thread(id)).moments.filter((m) => m.kind === "reply").map((m) => m.words)).toEqual(["Also, are you insured?", "What would you charge?"]);
    // One lead, however many replies.
    expect(await w.t.run((ctx) => ctx.db.query("leads").collect())).toHaveLength(1);

    // A text back is the answer.
    tick();
    const text = await w.co.as.mutation(api.ownerTexts.sent, { organizationId: w.organizationId, contactId: id, phone: "4325550101", words: "Yes, we are" });
    expect((await w.list(true)).people).toEqual([]);
    expect((await w.list(false)).people).toMatchObject([{ kind: "text", line: "Text: Yes, we are" }]);
    expect((await w.thread(id)).moments[0].text).toBe(text);
    await w.co.as.mutation(api.ownerTexts.undoSent, { organizationId: w.organizationId, id: text });
    expect((await w.list(false)).people[0].kind).toBe("reply");
  });

  test("a call back shows only once it's due, and a later call settles it", async () => {
    const w = await world();
    const id = await w.owner("SMITH PAT");
    await expect(w.add(id, { kind: "call", callBackAt: "2027-01-01T15:00:00.000Z" })).rejects.toThrow("later day");
    await expect(w.add(id, { kind: "note" })).rejects.toThrow("Write the note");
    await w.add(id, { kind: "call", outcome: "no_answer", callBackAt: "2027-01-06T15:00:00.000Z" });
    expect((await w.list(true)).people).toEqual([]);
    expect((await w.list(true, "2027-01-06T15:00:00.000Z")).people).toMatchObject([{ owner: id, dueWhy: "callback" }]);
    tick();
    await w.add(id, { kind: "note", words: "Has four rentals" });
    expect((await w.list(true, LATER)).people).toHaveLength(1);
    tick();
    await w.add(id, { kind: "call", outcome: "answered", words: "Send a price" });
    expect((await w.list(true, LATER)).people).toEqual([]);
    expect((await w.thread(id)).moments.map((m) => m.what)).toEqual(["Called, they answered", "Note", "Called, no answer"]);
  });

  test("a text from them waits, and taking a mistake out takes that with it", async () => {
    const w = await world();
    const id = await w.owner("SMITH PAT");
    await w.add(id, { kind: "text_in", words: "Who is this?" });
    expect((await w.list(true)).people).toHaveLength(1);
    const [m] = (await w.thread(id)).moments;
    await w.co.as.mutation(api.conversations.remove, { organizationId: w.organizationId, id: m.log! });
    expect((await w.list(false)).people).toEqual([]);
  });

  test("they emailed an inbox the app can't see: what was coming stops, and they wait for an answer", async () => {
    const w = await world();
    const id = await w.owner("SMITH PAT");
    await w.t.run(async (ctx) => {
      const campaignId = await ctx.db.insert("emailCampaigns", { organizationId: w.organizationId, createdBy: w.co.userId, createdAt: AT, followUps: [3], status: "sending" });
      await ctx.db.insert("outreachEmails", { organizationId: w.organizationId, campaignId, contactId: id, step: 1, to: "pat@owner.example", subject: "Re", body: "Nudge", status: "scheduled", replyToken: "t" });
    });
    expect(await w.add(id, { kind: "email_in", words: "Call me Friday" })).toEqual({ stillInCampaign: false });
    expect(await w.t.run(async (ctx) => [(await ctx.db.query("outreachEmails").first())!.status, (await ctx.db.get(id))!.email?.state])).toEqual(["cancelled", "replied"]);
    expect((await w.list(true)).people).toMatchObject([{ dueWhy: "reply", line: "They replied by email: Call me Friday" }]);
    // Not a stop: they can still be written to by hand.
    expect(await w.thread(id)).toMatchObject({ optedOut: false, stopped: false, email: "pat@owner.example" });
    const [m] = (await w.thread(id)).moments;
    await w.co.as.mutation(api.conversations.remove, { organizationId: w.organizationId, id: m.log! });
    expect((await w.list(true)).people).toEqual([]);
    // In Smartlead, they're taken out there too; asked to stop, it's a stop.
    const other = await w.owner("JONES LEE");
    await w.campaign(other, "lee@owner.example");
    expect(await w.add(other, { kind: "email_in" })).toEqual({ stillInCampaign: true });
    await w.add(other, { kind: "email_in", stop: true });
    expect(await w.thread(other)).toMatchObject({ optedOut: true });
  });

  test("asked to stop: no texts, emails or letters from here, and a word about a campaign still going", async () => {
    const w = await world();
    const id = await w.owner("SMITH PAT");
    await w.campaign(id);
    await w.event("sent");
    tick();
    expect(await w.add(id, { kind: "text_in", stop: true })).toEqual({ stillInCampaign: true });
    const thread = await w.thread(id);
    expect(thread).toMatchObject({ stopped: true, optedOut: true, phones: [] });
    expect(thread.email).toBeUndefined();
    expect(thread.dueAt).toBeUndefined();
    expect((await w.co.as.query(api.ownerTexts.check, { organizationId: w.organizationId, contactId: id, phone: "4325550101" })).blocked).toBe("They asked you to stop.");
    expect(await w.t.run((ctx) => ctx.db.query("emailOptOuts").collect())).toMatchObject([{ email: "pat@owner.example" }]);
  });

  test("a letter shows once ordered and goes when the order is cancelled", async () => {
    const w = await world("staff");
    const id = await w.owner("SMITH PAT");
    const orderId = await w.t.run(async (ctx) => {
      const orderId = await ctx.db.insert("letterOrders", { organizationId: w.organizationId, userId: w.co.userId, at: AT, count: 1, cents: 256, state: "placing" });
      await ctx.db.insert("letterMails", { organizationId: w.organizationId, contactId: id, key: "k", orderId, at: AT });
      return orderId;
    });
    const settle = async (state: "placed" | "cancelled") => {
      await w.t.mutation(internal.letterMail.settle, { orderId, state });
      await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    await settle("placed");
    expect((await w.list(false)).people).toMatchObject([{ owner: id, kind: "letter", line: "Letter" }]);
    await settle("cancelled");
    expect((await w.list(false)).people).toEqual([]);
  });

  test("a sales call from Calls is here too; its notes are for staff, and its callback waits for its day", async () => {
    const w = await world("staff");
    const id = await w.owner("OAK PLAZA LLC");
    const prospectId = await w.t.run((ctx) => ctx.db.insert("prospects", {
      organizationId: w.organizationId, importId: "i", company: "Oak Plaza LLC", phone: "4325550101", trade: "roofing", contactId: id, status: "to_call", place: 1, createdBy: w.co.userId, createdAt: AT, updatedAt: AT,
    }));
    await w.co.as.mutation(api.prospects.log, { organizationId: w.organizationId, id: prospectId, outcome: "callback", note: "Ask for Pat", callbackAt: "2027-01-05T18:00:00.000Z" });
    expect((await w.list(true)).people).toEqual([]);
    expect((await w.list(true, LATER)).people).toMatchObject([{ owner: id, line: "Called: call back" }]);
    expect((await w.thread(id)).moments[0].words).toBe("Ask for Pat");
    await w.t.run((ctx) => ctx.db.patch(w.co.userId, { role: undefined }));
    expect((await w.thread(id)).moments[0].words).toBeUndefined();
  });

  test("wholesale owners are staff's alone, and another company sees nobody", async () => {
    const w = await world("staff");
    const id = await w.owner("SMITH PAT", { kinds: ["wholesale"] });
    await w.add(id, { kind: "note", words: "Behind on taxes" });
    expect((await w.list(false)).people).toHaveLength(1);
    await w.t.run((ctx) => ctx.db.patch(w.co.userId, { role: undefined }));
    expect((await w.list(false)).people).toEqual([]);
    expect(await w.co.as.query(api.conversations.thread, { organizationId: w.organizationId, contactId: id })).toBeNull();
    await expect(w.add(id, { kind: "note", words: "x" })).rejects.toThrow("isn't here");

    const other = await signUp(w.t, "other@co.example");
    await expect(other.as.query(api.conversations.list, { organizationId: w.organizationId, waiting: false, now: LATER, limit: 5 })).rejects.toThrow();
    await w.t.run((ctx) => ctx.db.patch(other.organizationId, { toolsUnlockedAt: AT }));
    expect(await other.as.query(api.conversations.thread, { organizationId: other.organizationId, contactId: id })).toBeNull();
  });

  test("what came before is filed once: only a fresh reply waits, and one marked done stays done", async () => {
    const w = await world();
    const fresh = await w.owner("FRESH", { email: { state: "replied", at: "2026-12-30T00:00:00.000Z", replyText: "Call me" } });
    const old = await w.owner("OLD", { email: { state: "replied", at: "2026-10-01T00:00:00.000Z", replyText: "No thanks" } });
    await w.owner("NOBODY");
    const fill = async () => {
      await w.t.mutation(internal.conversations.backfill, {});
      await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    await fill();
    expect((await w.list(false)).people.map((p) => p.owner)).toEqual([fresh, old]);
    expect((await w.list(true)).people.map((p) => p.owner)).toEqual([fresh]);
    await w.co.as.mutation(api.conversations.done, { organizationId: w.organizationId, contactId: fresh });
    await fill();
    expect((await w.list(true)).people).toEqual([]);
    expect((await w.thread(fresh)).moments).toHaveLength(1);
  });
});
