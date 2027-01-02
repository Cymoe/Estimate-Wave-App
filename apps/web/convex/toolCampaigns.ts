// Emails written and approved here, one person at a time, sent by Smartlead. Each approved draft goes over word for word
// and is frozen here as it goes, so Gmail can never send it too. If Smartlead doesn't answer, the same people can be
// handed to the same campaign again: it keeps one of each. The mailboxes belong to one company each.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { campaignOf, optedOut, stillLand } from "./emailOutreach";
import { fail, isStaff, nowIso } from "./lib/access";
import { addressFor, footerOf, isSampleAddress, postalOf, recipientStillMatches } from "./lib/emailOutreach";
import { greetingName } from "./lib/fillIns";
import { ToolRefused, personalLead, personalSequence, sendingTool, type Handed, type ToolLead } from "./lib/smartlead";
import { FIRST_SENDING } from "./lib/toolRamp";
import { requirePro } from "./outreach";
import { adopt } from "./sendingTool";

type Org = Id<"organizations">;
type Held = "unchecked" | "changed" | "stopped" | "sample" | "land";
const HELD_TEXT: Record<Held, (n: number) => string> = {
  unchecked: (n) => `${n} ${n === 1 ? "has an address" : "have addresses"} not confirmed as working`,
  changed: (n) => `${n} ${n === 1 ? "has" : "have"} a different address now`,
  stopped: (n) => `${n} ${n === 1 ? "has" : "have"} replied, unsubscribed or already been emailed`,
  sample: (n) => `${n} ${n === 1 ? "has a sample address" : "have sample addresses"}`,
  land: (n) => `${n} no longer ${n === 1 ? "matches" : "match"} the land list`,
};

const batchEmails = (ctx: QueryCtx | MutationCtx, batchId: Id<"emailCampaigns">) => ctx.db.query("outreachEmails").withIndex("by_campaign", (q) => q.eq("campaignId", batchId)).collect();
const mailboxesOf = (ctx: QueryCtx | MutationCtx, organizationId: Org) => ctx.db.query("toolMailboxes").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect();

type Ready = { contact: Doc<"outreachContacts">; emails: Doc<"outreachEmails">[] };
/** Whose drafts in a batch can go now, each with all their emails in order, and why the others can't. */
async function sortBatch(ctx: QueryCtx | MutationCtx, batch: Doc<"emailCampaigns">, includeUnsure: boolean) {
  const byOwner = new Map<Id<"outreachContacts">, Doc<"outreachEmails">[]>();
  let writing = 0;
  for (const e of await batchEmails(ctx, batch._id)) {
    if (e.status !== "draft") continue;
    if (e.writing) writing++;
    byOwner.set(e.contactId, [...(byOwner.get(e.contactId) ?? []), e]);
  }
  const ready: Ready[] = [];
  const held: Partial<Record<Held, number>> = {};
  const hold = (why: Held) => void (held[why] = (held[why] ?? 0) + 1);
  for (const [contactId, list] of byOwner) {
    const emails = list.sort((a, b) => a.step - b.step);
    const first = emails[0];
    const c = await ctx.db.get(contactId);
    const address = c?.emails?.find((e) => e.email.trim().toLowerCase() === first.to.trim().toLowerCase());
    if (!c || c.organizationId !== batch.organizationId || !recipientStillMatches(c, first.to) || addressFor(c.emails, c.person?.name) !== first.to) hold("changed");
    else if (c.email?.state !== "drafted" || c.status === "skip" || (await optedOut(ctx, batch.organizationId, first.to))) hold("stopped");
    else if (first.sample || isSampleAddress(first.to)) hold("sample");
    else if (!(await stillLand(ctx, first, c))) hold("land");
    else if (address?.verified !== true && !includeUnsure) hold("unchecked");
    else ready.push({ contact: c, emails });
  }
  return { ready, held, writing };
}

/** Before handing a batch over: who can go, who can't and why, and anyone still waiting on an answer from Smartlead. */
export const check = query({
  args: { organizationId: v.id("organizations"), batchId: v.id("emailCampaigns"), includeUnsure: v.boolean() },
  handler: async (ctx, { organizationId, batchId, includeUnsure }) => {
    await requirePro(ctx, organizationId);
    const batch = await campaignOf(ctx, organizationId, batchId);
    const { ready, held } = await sortBatch(ctx, batch, includeUnsure);
    const unsure = await unconfirmedOf(ctx, batch);
    return {
      count: ready.length,
      left: (Object.entries(held) as Array<[Held, number]>).map(([why, n]) => HELD_TEXT[why](n)),
      unchecked: held.unchecked ?? 0,
      unconfirmed: unsure.length ? { campaignId: unsure[0].campaignId, count: unsure.length } : null,
    };
  },
});

/** People handed over whom Smartlead never confirmed. */
async function unconfirmedOf(ctx: QueryCtx | MutationCtx, batch: Doc<"emailCampaigns">) {
  const rows: Doc<"sendLeads">[] = [];
  for (const e of await batchEmails(ctx, batch._id)) {
    if (e.step !== 0 || e.status !== "handed") continue;
    const row = (await ctx.db.query("sendLeads").withIndex("by_contact", (q) => q.eq("contactId", e.contactId)).collect()).find((l) => l.batchId === batch._id && l.unconfirmed);
    if (row) rows.push(row);
  }
  return rows;
}

const leadOf = (c: Doc<"outreachContacts">, to: string, emails: Doc<"outreachEmails">[]): ToolLead => {
  const first = greetingName({ name: c.name, company: c.company, person: c.person?.name });
  return personalLead(to, { ...(first === "there" ? {} : { first }), last: c.person?.name.trim().split(/\s+/).slice(1).join(" "), company: c.company }, emails);
};

/**
 * Freezes the batch's ready drafts and returns exactly what goes over. Everything is checked here, in the one step that
 * takes them, so a draft can't be edited, emailed from Gmail or handed over twice in between.
 */
export const take = internalMutation({
  args: { organizationId: v.id("organizations"), batchId: v.id("emailCampaigns"), campaignId: v.number(), includeUnsure: v.boolean() },
  handler: async (ctx, { organizationId, batchId, campaignId, includeUnsure }): Promise<ToolLead[]> => {
    const batch = await campaignOf(ctx, organizationId, batchId);
    const campaign = await ctx.db.query("sendCampaigns").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).first();
    if (!campaign || campaign.organizationId !== organizationId || campaign.personal !== batch.followUps.length) fail("INVALID", "That campaign isn't made for these emails. Start a new one.");
    const org = (await ctx.db.get(organizationId))!;
    if (!postalOf(org)) fail("INVALID", "Add the company's street address first: the law asks every email to carry it");
    const waiting = await unconfirmedOf(ctx, batch);
    if (waiting.length) {
      if (waiting[0].campaignId !== campaignId) fail("INVALID", "Smartlead hasn't confirmed the last ones yet. Try those again first.");
      const left: Doc<"sendLeads">[] = [];
      for (const row of waiting) {
        // Asked to be left alone since: never added again, and taken out in case Smartlead did get them.
        const c = await ctx.db.get(row.contactId);
        if (c && c.email?.state !== "opted_out" && c.email?.state !== "replied" && !(await optedOut(ctx, organizationId, row.email))) left.push(row);
        else {
          await ctx.db.patch(row._id, { unconfirmed: undefined });
          await ctx.scheduler.runAfter(0, internal.toolCampaigns.leave, { contactId: row.contactId });
        }
      }
      return await Promise.all(left.map(async (row) => {
        const emails = (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", row.contactId)).collect()).filter((e) => e.campaignId === batchId && e.status === "handed").sort((a, b) => a.step - b.step);
        return leadOf((await ctx.db.get(row.contactId))!, row.email, emails);
      }));
    }
    const { ready, writing } = await sortBatch(ctx, batch, includeUnsure);
    if (writing) fail("INVALID", "Still writing; one moment");
    if (!ready.length) fail("INVALID", "None of these can go yet");
    const now = nowIso();
    const leads: ToolLead[] = [];
    for (const { contact, emails } of ready) {
      const to = emails[0].to;
      if (emails.length !== batch.followUps.length + 1 || emails.some((e) => !e.body.trim()) || !emails[0].subject.trim()) fail("INVALID", `The emails to ${contact.name} aren't complete. Edit them or take them out.`);
      // Smartlead would read these as a blank to fill.
      if (emails.some((e) => /\{\{|\}\}/.test(e.subject + e.body))) fail("INVALID", `Take the {{ }} out of the emails to ${contact.name}.`);
      if (await ctx.db.query("sendLeads").withIndex("by_campaign_and_email", (q) => q.eq("campaignId", campaignId).eq("email", to.toLowerCase())).first()) fail("INVALID", `${contact.name} is in that campaign already. Take them out of this batch.`);
      for (const e of emails) await ctx.db.patch(e._id, { status: "handed" });
      await ctx.db.insert("sendLeads", { organizationId, contactId: contact._id, listContext: emails[0].listContext, campaignId, email: to.toLowerCase(), state: "queued", at: now, batchId, unconfirmed: true });
      await ctx.db.patch(contact._id, { email: { state: "scheduled", at: now }, updatedAt: now });
      leads.push(leadOf(contact, to, emails));
    }
    await finish(ctx, batchId);
    return leads;
  },
});

/** A batch with no drafts left has been dealt with; one that got some back is open again. */
async function finish(ctx: MutationCtx, batchId: Id<"emailCampaigns">) {
  const drafts = (await batchEmails(ctx, batchId)).some((e) => e.status === "draft");
  await ctx.db.patch(batchId, drafts ? { status: "review" } : { status: "done", approvedAt: nowIso() });
}

/**
 * What Smartlead said about the people handed over. Those it has are settled. Those it left out, or all of them when it
 * said no: their drafts come back (`again`), or are marked as refused for good.
 */
export const settle = internalMutation({
  args: { batchId: v.id("emailCampaigns"), campaignId: v.number(), emails: v.array(v.string()), leadIds: v.optional(v.record(v.string(), v.number())), refused: v.optional(v.boolean()), again: v.boolean() },
  handler: async (ctx, { batchId, campaignId, emails, leadIds, refused, again }): Promise<{ inCampaign: number }> => {
    let inCampaign = 0;
    for (const email of emails) {
      const row = await ctx.db.query("sendLeads").withIndex("by_campaign_and_email", (q) => q.eq("campaignId", campaignId).eq("email", email)).first();
      if (!row || row.batchId !== batchId) continue;
      const leadId = leadIds?.[email];
      if (!refused && (!leadIds || leadId !== undefined)) {
        await ctx.db.patch(row._id, { unconfirmed: undefined, ...(leadId ? { leadId } : {}) });
        inCampaign++;
        continue;
      }
      if (!row.unconfirmed || row.state !== "queued") continue;
      await ctx.db.delete(row._id);
      const c = await ctx.db.get(row.contactId);
      for (const e of await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", row.contactId)).collect())
        if (e.campaignId === batchId && e.status === "handed") await ctx.db.patch(e._id, again ? { status: "draft" } : { status: "failed", error: "Smartlead has this address blocked, bounced or in another campaign" });
      if (c?.email?.state === "scheduled") await ctx.db.patch(c._id, { email: again ? { state: "drafted", at: nowIso() } : undefined, updatedAt: nowIso() });
    }
    await finish(ctx, batchId);
    return { inCampaign };
  },
});

/** "Approve": the batch's emails go to a campaign. Anything Smartlead can't confirm is kept as that, never sent twice. */
export const handOver = action({
  args: { organizationId: v.id("organizations"), batchId: v.id("emailCampaigns"), campaignId: v.number(), includeUnsure: v.boolean() },
  handler: async (ctx, { organizationId, batchId, campaignId, includeUnsure }): Promise<{ sent: number; refused: number; problem?: string }> => {
    const { userId }: { userId: Id<"users"> } = await ctx.runQuery(internal.sendingTool.gate, { organizationId });
    const tool = sendingTool();
    // Replies and stops have to come back before anyone is written to.
    await adopt(ctx, tool, organizationId, userId, campaignId, `Campaign ${campaignId}`);
    const leads: ToolLead[] = await ctx.runMutation(internal.toolCampaigns.take, { organizationId, batchId, campaignId, includeUnsure });
    if (!leads.length) return { sent: 0, refused: 0 };
    const emails = leads.map((l) => l.email);
    let r: Handed;
    try {
      r = await tool.handOver(campaignId, leads);
    } catch (e) {
      if (e instanceof ToolRefused) await ctx.runMutation(internal.toolCampaigns.settle, { batchId, campaignId, emails, refused: true, again: true });
      else console.warn(`toolCampaigns.handOver: ${e instanceof Error ? e.message : String(e)}`);
      fail("INVALID", e instanceof ToolRefused ? `${e.message}. Your drafts are still here.` : "Smartlead didn't answer, so it may or may not have them. Tap Try again: nobody is added twice.");
    }
    const { inCampaign }: { inCampaign: number } = await ctx.runMutation(internal.toolCampaigns.settle, { batchId, campaignId, emails, ...(r.leadIds ? { leadIds: r.leadIds } : {}), again: r.limit });
    return { sent: inCampaign, refused: emails.length - inCampaign, ...(r.problem ? { problem: r.problem } : {}) };
  },
});

// ---- Mailboxes, one company each ----

/** The mailboxes in Smartlead this company can use: its own, and any nobody has taken. */
export const mailboxes = action({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<Array<{ id: number; email: string; mine: boolean }>> => {
    await ctx.runQuery(internal.sendingTool.gate, { organizationId });
    const all = await sendingTool().emailAccounts();
    const owners: Record<string, Org> = await ctx.runQuery(internal.toolCampaigns.ownersOf, { ids: all.map((m) => m.id) });
    return all.filter((m) => !owners[m.id] || owners[m.id] === organizationId).map((m) => ({ ...m, mine: owners[m.id] === organizationId }));
  },
});

export const ownersOf = internalQuery({
  args: { ids: v.array(v.number()) },
  handler: async (ctx, { ids }): Promise<Record<string, Org>> => {
    const out: Record<string, Org> = {};
    for (const id of ids) {
      const row = await ctx.db.query("toolMailboxes").withIndex("by_mailbox", (q) => q.eq("mailboxId", id)).first();
      if (row) out[id] = row.organizationId;
    }
    return out;
  },
});

/** Makes mailboxes this company's, for good, and starts them at the bottom of the ramp (or past warm-up, when told they're warm). */
export const claim = internalMutation({
  args: { organizationId: v.id("organizations"), mailboxes: v.array(v.object({ id: v.number(), email: v.string() })), warm: v.boolean() },
  handler: async (ctx, { organizationId, mailboxes: list, warm }) => {
    const now = nowIso();
    for (const m of list) {
      const row = await ctx.db.query("toolMailboxes").withIndex("by_mailbox", (q) => q.eq("mailboxId", m.id)).first();
      if (row && row.organizationId !== organizationId) fail("FORBIDDEN", `${m.email} sends for another company`);
      if (!row) await ctx.db.insert("toolMailboxes", { organizationId, mailboxId: m.id, email: m.email, step: warm ? FIRST_SENDING : 0, stepAt: now, createdAt: now });
    }
  },
});

/** Which of a campaign's mailboxes may send already; the others are kept for when they've warmed up. */
export const picked = internalMutation({
  args: { organizationId: v.id("organizations"), campaignId: v.number(), mailboxIds: v.array(v.number()), followUps: v.optional(v.number()) },
  handler: async (ctx, { organizationId, campaignId, mailboxIds, followUps }): Promise<number[]> => {
    const row = await ctx.db.query("sendCampaigns").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).first();
    if (!row || row.organizationId !== organizationId) fail("NOT_FOUND", "No such campaign");
    await ctx.db.patch(row._id, { mailboxIds, ...(followUps === undefined ? {} : { personal: followUps }) });
    return (await mailboxesOf(ctx, organizationId)).filter((m) => mailboxIds.includes(m.mailboxId) && m.step >= FIRST_SENDING).map((m) => m.mailboxId);
  },
});

export const claimed = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<number[]> => (await mailboxesOf(ctx, organizationId)).map((m) => m.mailboxId),
});

/** What a new campaign for written emails needs, or why it can't be made. */
export const newPlan = internalQuery({
  args: { organizationId: v.id("organizations"), batchId: v.id("emailCampaigns") },
  handler: async (ctx, { organizationId, batchId }) => {
    const batch = await campaignOf(ctx, organizationId, batchId);
    const org = (await ctx.db.get(organizationId))!;
    if (!postalOf(org)) fail("INVALID", "Add the company's street address first: the law asks every email to carry it");
    return { days: batch.followUps, footer: footerOf(org) };
  },
});

/**
 * A campaign, as a draft, that carries emails written here: weekday working hours, plain text, stop on a reply, and only
 * the mailboxes picked. Every step has to work, or it isn't offered: nothing goes until it's started in Smartlead.
 */
export const create = action({
  args: { organizationId: v.id("organizations"), batchId: v.id("emailCampaigns"), name: v.string(), mailboxIds: v.array(v.number()), warm: v.boolean() },
  handler: async (ctx, { organizationId, batchId, name, mailboxIds, warm }): Promise<{ id: number; name: string }> => {
    const { userId }: { userId: Id<"users"> } = await ctx.runQuery(internal.sendingTool.gate, { organizationId });
    const title = name.trim().slice(0, 120);
    if (!title) fail("INVALID", "Give the campaign a name");
    const { days, footer }: { days: number[]; footer: string } = await ctx.runQuery(internal.toolCampaigns.newPlan, { organizationId, batchId });
    const tool = sendingTool();
    const picked = (await tool.emailAccounts()).filter((m) => mailboxIds.includes(m.id));
    if (!picked.length || picked.length !== new Set(mailboxIds).size) fail("INVALID", "Pick the mailboxes it sends from");
    await ctx.runMutation(internal.toolCampaigns.claim, { organizationId, mailboxes: picked, warm });
    // The limits go on first: a mailbox never sends more than its week allows.
    const failed: number = await ctx.runAction(internal.toolRamp.apply, { organizationId });
    if (failed) fail("INVALID", "Smartlead didn't take the daily limits. Nothing was made; try again in a minute.");
    const id = await tool.createCampaign(title);
    await tool.saveSequences(id, personalSequence(footer, days));
    await tool.saveSchedule(id);
    await tool.saveSettings(id);
    await adopt(ctx, tool, organizationId, userId, id, title);
    const sending: number[] = await ctx.runMutation(internal.toolCampaigns.picked, { organizationId, campaignId: id, mailboxIds: picked.map((m) => m.id), followUps: days.length });
    if (sending.length) await tool.addEmailAccounts(id, sending);
    return { id, name: title };
  },
});

/** The campaigns a batch can go to: this company's, made for written emails with the same number of follow-ups. */
export const forBatch = query({
  args: { organizationId: v.id("organizations"), batchId: v.id("emailCampaigns") },
  handler: async (ctx, { organizationId, batchId }) => {
    const { user } = await requirePro(ctx, organizationId);
    if (!isStaff(user)) return [];
    const batch = await campaignOf(ctx, organizationId, batchId);
    const rows = await ctx.db.query("sendCampaigns").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).order("desc").take(200);
    return rows.filter((r) => r.personal === batch.followUps.length).map((r) => ({ id: r.campaignId, name: r.name }));
  },
});

// ---- Someone who asked to be left alone ----

const PAUSE_TRIES = [1, 10, 60, 360];
const stillGoing = (l: Doc<"sendLeads">) => (l.state === "queued" || l.state === "sent") && !l.pausedAt;

export const toPause = internalQuery({
  args: { contactId: v.id("outreachContacts") },
  handler: async (ctx, { contactId }) =>
    (await ctx.db.query("sendLeads").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect()).filter(stillGoing).map((l) => ({ id: l._id, campaignId: l.campaignId, email: l.email, leadId: l.leadId })),
});
export const paused = internalMutation({
  args: { id: v.id("sendLeads"), leadId: v.number() },
  handler: async (ctx, { id, leadId }) => {
    if (await ctx.db.get(id)) await ctx.db.patch(id, { leadId, pausedAt: nowIso() });
  },
});
/** Takes someone out of every campaign they're in there. Tried again for some hours; until it works, their page says so. */
export const leave = internalAction({
  args: { contactId: v.id("outreachContacts"), tries: v.optional(v.number()) },
  handler: async (ctx, { contactId, tries = 0 }): Promise<null> => {
    const rows: Array<{ id: Id<"sendLeads">; campaignId: number; email: string; leadId?: number }> = await ctx.runQuery(internal.toolCampaigns.toPause, { contactId });
    const tool = sendingTool();
    let failed = false;
    for (const r of rows) {
      try {
        const leadId = r.leadId ?? (await tool.leadId(r.email));
        if (!leadId) throw new Error("no such lead");
        await tool.pauseLead(r.campaignId, leadId);
        await ctx.runMutation(internal.toolCampaigns.paused, { id: r.id, leadId });
      } catch (e) {
        failed = true;
        console.warn(`toolCampaigns.leave: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failed && tries < PAUSE_TRIES.length) await ctx.scheduler.runAfter(PAUSE_TRIES[tries] * 60_000, internal.toolCampaigns.leave, { contactId, tries: tries + 1 });
    return null;
  },
});

/** Whether someone is still in a campaign there that would go on writing to them. */
export const inCampaign = async (ctx: QueryCtx | MutationCtx, contactId: Id<"outreachContacts">) => (await ctx.db.query("sendLeads").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect()).some(stillGoing);
