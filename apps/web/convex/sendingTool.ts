// Outreach email through a sending tool (Smartlead, lib/smartlead.ts): the
// contractor writes the campaign's emails there, with fill-ins; the app
// sends it the owners picked, each with their fill-ins, and hears back by
// webhook: a send marks the owner Emailed, a reply marks them Replied and
// sends them to Leads, a bounce flags the address, an unsubscribe is kept so
// they're never emailed again. The tool does the sending: several warmed-up
// mailboxes taking turns, on working days.
//
// One Smartlead account serves the deployment (SMARTLEAD_API_KEY), so this is
// for Webb Leads staff until each company can connect its own.

import { v, type ObjectType } from "convex/values";
import type { RegisteredQuery } from "convex/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, isStaff, nowIso, requireMember } from "./lib/access";
import { openingLine } from "./lib/emailDraft";
import { isAutoReply, isSampleAddress, recipientStillMatches, replyText } from "./lib/emailOutreach";
import { apiOrigin } from "./lib/oauth";
import { cityOf, knownCounty } from "./lib/outreach";
import { open, seal } from "./lib/secretBox";
import { FILL_INS, LEADS_PER_CALL, leadFor, newWebhookSecret, sendingTool, starterSequence, type Added, type OwnerForTool, type Sender, type ToolEvent } from "./lib/smartlead";
import { draftContexts, draftFacts, leftOut, optOutAddress, ownerReplied, senderOf, skippedText, sortOut, type LeftOut } from "./emailOutreach";
import { requirePro } from "./outreach";
import { seenIds } from "./lib/ownersSeen";
import { fileThread, logReply } from "./lib/ownerThread";
import { outreachListContext } from "./schema";

/** How many owners one push takes: what fits in one action with an opening sentence written for each. */
export const PUSH_MAX = 500;
/** How many opening sentences are written at once. */
const WRITE_TOGETHER = 6;

const connected = () => Boolean(process.env.SMARTLEAD_API_KEY);

/** For the Email sheet and settings: whether owners go out through the sending tool, and the fill-ins its emails can use. */
export const status = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { user } = await requireMember(ctx, organizationId);
    return { connected: connected() && isStaff(user), tool: "Smartlead", fillIns: [...FILL_INS] };
  },
});

/** Why an owner the Gmail route would email isn't sent to the tool. */
type NotSent = "sample" | "unchecked" | "unsure";
const NOT_SENT_TEXT: Record<NotSent, (n: number) => string> = {
  sample: (n) => `${n} ${n === 1 ? "has a sample address" : "have sample addresses"}`,
  unchecked: (n) => `${n} ${n === 1 ? "hasn't" : "haven't"} had their address checked yet`,
  unsure: (n) => `${n} ${n === 1 ? "has" : "have"} an address the checker couldn't confirm`,
};

/**
 * Which of these owners can go to the tool: those the Gmail route would email
 * (sortOut: an address, not opted out, not already emailed) whose address
 * passed the deliverability check. A bounce costs every mailbox its standing,
 * so an unchecked address waits, and one the checker couldn't confirm goes
 * only when asked for.
 */
async function sortForTool(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, contactIds: Id<"outreachContacts">[], includeUnsure: boolean) {
  const { picks, skipped, who } = await sortOut(ctx, organizationId, contactIds);
  const ready: Array<{ contact: Doc<"outreachContacts">; to: string }> = [];
  const held: Partial<Record<NotSent, number>> = {};
  const heldWho: Partial<Record<NotSent, LeftOut[]>> = {};
  const hold = (why: NotSent, c: Doc<"outreachContacts">, note?: string) => {
    held[why] = (held[why] ?? 0) + 1;
    (heldWho[why] ??= []).push({ id: c._id, name: c.name, ...(note ? { note } : {}) });
  };
  for (const p of picks) {
    const address = (p.contact.emails ?? []).find((e) => e.email.trim().toLowerCase() === p.to);
    if (p.sample || isSampleAddress(p.to)) hold("sample", p.contact);
    else if (address?.verified === true || (address?.checked && includeUnsure)) ready.push({ contact: p.contact, to: p.to });
    else if (address?.checked) hold("unsure", p.contact, p.to);
    else hold("unchecked", p.contact, p.to);
  }
  const texts = [...skippedText(skipped), ...(Object.entries(held) as Array<[NotSent, number]>).map(([why, n]) => NOT_SENT_TEXT[why](n))];
  const left = [...leftOut(skipped, who), ...(Object.entries(held) as Array<[NotSent, number]>).map(([why, n]) => ({ why: NOT_SENT_TEXT[why](n), count: n, owners: (heldWho[why] ?? []).slice(0, 200) }))];
  return { ready, skipped: texts, left, unsure: held.unsure ?? 0 };
}

/** Before "Send to campaign": how many of these owners can go, and why the rest can't, naming them. */
export const check = query({
  args: { organizationId: v.id("organizations"), contactIds: v.array(v.id("outreachContacts")), includeUnsure: v.optional(v.boolean()) },
  handler: async (ctx, { organizationId, contactIds, includeUnsure = false }) => {
    const { user } = await requirePro(ctx, organizationId);
    const { ready, skipped, left, unsure } = await sortForTool(ctx, organizationId, await seenIds(ctx, user, contactIds.slice(0, 1000)), includeUnsure);
    return { count: ready.length, sample: 0, skipped, left, unsure };
  },
});

/** Who may use the tool for a company (its admin, with the tools unlocked, Webb Leads staff), and who the starter emails are from. */
export const gate = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<{ userId: Id<"users">; sender: Sender }> => {
    await requirePro(ctx, organizationId);
    const { user, organization: org } = await requireMember(ctx, organizationId, "admin");
    if (!isStaff(user)) fail("FORBIDDEN", "The sending tool is only switched on for Webb Leads staff so far");
    if (!connected()) fail("INVALID", "Smartlead isn't connected yet (SMARTLEAD_API_KEY)");
    return { userId: user._id, sender: await senderOf(ctx, org, user) };
  },
});

const rowOf = (ctx: QueryCtx | MutationCtx, campaignId: number) => ctx.db.query("sendCampaigns").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).first();

/** The campaign's record here: whose it is, and whether its webhook is in place. */
export const campaignRow = internalQuery({
  args: { campaignId: v.number() },
  handler: async (ctx, { campaignId }) => {
    const row = await rowOf(ctx, campaignId);
    return row ? { organizationId: row.organizationId, hooked: Boolean(row.secretEnc), secretEnc: row.secretEnc, personal: row.personal !== undefined } : null;
  },
});

/** Campaigns other companies have taken: never listed for, or sent to by, this one. */
export const takenElsewhere = internalQuery({
  args: { organizationId: v.id("organizations"), campaignIds: v.array(v.number()) },
  handler: async (ctx, { organizationId, campaignIds }) => {
    const taken: number[] = [];
    for (const id of campaignIds) {
      const row = await rowOf(ctx, id);
      if (row && row.organizationId !== organizationId) taken.push(id);
    }
    return taken;
  },
});

export const personalOnes = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<number[]> =>
    (await ctx.db.query("sendCampaigns").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).filter((c) => c.personal !== undefined).map((c) => c.campaignId),
});

export const saveCampaign = internalMutation({
  args: { organizationId: v.id("organizations"), campaignId: v.number(), name: v.string(), createdBy: v.id("users"), webhookId: v.number(), secretEnc: v.string() },
  handler: async (ctx, a) => {
    const row = await rowOf(ctx, a.campaignId);
    if (row && row.organizationId !== a.organizationId) fail("FORBIDDEN", "That campaign belongs to another company");
    if (row) await ctx.db.patch(row._id, { name: a.name, webhookId: a.webhookId, secretEnc: a.secretEnc });
    else await ctx.db.insert("sendCampaigns", { ...a, tool: "smartlead", createdAt: nowIso() });
  },
});

type Tool = ReturnType<typeof sendingTool>;

/** Makes a campaign this company's and points its webhook here, signed with a secret of our own. Once per campaign. */
export async function adopt(ctx: ActionCtx, tool: Tool, organizationId: Id<"organizations">, userId: Id<"users">, campaignId: number, name: string) {
  const row: { organizationId: Id<"organizations">; hooked: boolean } | null = await ctx.runQuery(internal.sendingTool.campaignRow, { campaignId });
  if (row && row.organizationId !== organizationId) throw new Error("That campaign belongs to another company");
  if (row?.hooked) return;
  const secret = newWebhookSecret();
  const webhookId = await tool.saveWebhook(campaignId, `${apiOrigin()}/smartlead/notify`);
  await tool.signWebhook(webhookId, secret);
  await ctx.runMutation(internal.sendingTool.saveCampaign, { organizationId, campaignId, name, createdBy: userId, webhookId, secretEnc: await seal(secret) });
}

/** The campaigns owners can be sent to: the account's, newest first, without archived ones or another company's. */
export const campaigns = action({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<Array<{ id: number; name: string; status: string }>> => {
    await ctx.runQuery(internal.sendingTool.gate, { organizationId });
    const all = (await sendingTool().campaigns()).filter((c) => c.status !== "ARCHIVED");
    const taken = new Set<number>(await ctx.runQuery(internal.sendingTool.takenElsewhere, { organizationId, campaignIds: all.map((c) => c.id).slice(0, 200) }));
    // One made for emails written here has no words of its own: only those go to it (toolCampaigns.ts).
    const personal = new Set<number>(await ctx.runQuery(internal.sendingTool.personalOnes, { organizationId }));
    return all.filter((c) => !taken.has(c.id) && !personal.has(c.id)).map((c) => ({ id: c.id, name: c.name, status: c.status }));
  },
});

/**
 * A new campaign, as a draft, with three starter emails to edit in Smartlead,
 * weekday working hours, plain text, and the mailboxes picked (or those the
 * company already uses): never another company's.
 * Nothing is sent until it's started there.
 */
export const newCampaign = action({
  args: { organizationId: v.id("organizations"), name: v.string(), land: v.optional(v.boolean()), buying: v.optional(v.union(v.literal("house"), v.literal("land"))), mailboxIds: v.optional(v.array(v.number())), warm: v.optional(v.boolean()) },
  handler: async (ctx, { organizationId, name, land, buying, mailboxIds, warm = false }): Promise<{ id: number; name: string; mailboxes: number; todo: string[] }> => {
    const { userId, sender }: { userId: Id<"users">; sender: Sender } = await ctx.runQuery(internal.sendingTool.gate, { organizationId });
    const title = name.trim().slice(0, 120);
    if (!title) throw new Error("Give the campaign a name");
    const tool = sendingTool();
    const id = await tool.createCampaign(title);
    await tool.saveSequences(id, starterSequence(sender, land, buying));
    // The campaign and its emails exist now. The rest can each be set by hand in Smartlead, so a step that fails is
    // said, not fatal: the campaign isn't left half-made and unseen.
    const todo: string[] = [];
    const attempt = async (what: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        console.warn(`sendingTool.newCampaign: ${what}: ${e instanceof Error ? e.message : String(e)}`);
        todo.push(what);
      }
    };
    await attempt("Set its sending days and hours", () => tool.saveSchedule(id));
    await attempt("Check its settings (plain text, stop on reply, unsubscribe link)", () => tool.saveSettings(id));
    let mailboxes = 0;
    await attempt("Add your mailboxes to it", async () => {
      const ids: number[] = mailboxIds ?? (await ctx.runQuery(internal.toolCampaigns.claimed, { organizationId }));
      const picked = (await tool.emailAccounts()).filter((m) => ids.includes(m.id));
      if (!picked.length) throw new Error("no mailboxes picked");
      await ctx.runMutation(internal.toolCampaigns.claim, { organizationId, mailboxes: picked, warm });
      if (await ctx.runAction(internal.toolRamp.apply, { organizationId })) throw new Error("the daily limits weren't set");
      await adopt(ctx, tool, organizationId, userId, id, title);
      const sending: number[] = await ctx.runMutation(internal.toolCampaigns.picked, { organizationId, campaignId: id, mailboxIds: picked.map((m) => m.id) });
      if (sending.length) await tool.addEmailAccounts(id, sending);
      mailboxes = picked.length;
    });
    // Without this, replies wouldn't come back; sending owners to the campaign tries it again.
    await attempt("Replies aren't connected yet: sending owners to it will try again", () => adopt(ctx, tool, organizationId, userId, id, title));
    return { id, name: title, mailboxes, todo };
  },
});

type Planned = { contactId: Id<"outreachContacts">; listContext?: Doc<"sendLeads">["listContext"]; owner: OwnerForTool; facts: { land?: boolean; why: string; signals: string[]; research?: string; mailing: Doc<"outreachContacts">["mailing"] } };

/** The owners a push takes, each with their fill-ins and the facts an opening sentence is written from. */
export const pushPlan = internalQuery({
  args: { organizationId: v.id("organizations"), contactIds: v.array(v.id("outreachContacts")), listId: v.optional(v.id("outreachLists")), includeUnsure: v.boolean() },
  handler: async (ctx, { organizationId, contactIds, listId, includeUnsure }): Promise<{ owners: Planned[]; skipped: string[]; more: number }> => {
    const org = (await ctx.db.get(organizationId))!;
    const city = cityOf(knownCounty(org.outreachCounty));
    const { ready, skipped } = await sortForTool(ctx, organizationId, contactIds, includeUnsure);
    const picks = ready.slice(0, PUSH_MAX);
    const contexts = await draftContexts(ctx, organizationId, listId, picks);
    const owners = picks.map(({ contact: c, to }) => {
      const listContext = contexts.get(c._id);
      const { owner, ...facts } = draftFacts(c, listContext, city);
      return {
        contactId: c._id,
        listContext,
        owner: { email: to, name: owner.name, company: owner.company, person: owner.person?.name, property: owner.property?.address, city: owner.property?.city ?? city, why: facts.why },
        facts: { ...facts, mailing: owner.mailing },
      };
    });
    return { owners, skipped, more: ready.length - owners.length };
  },
});

// Opening lines can take time. Revalidate both the recipient and the
// greeting from the plan immediately before handing off the batch.
const officerArgs = { organizationId: v.id("organizations"), picks: v.array(v.object({
  contactId: v.id("outreachContacts"), to: v.string(), name: v.optional(v.string()),
})) };
export const checkOfficers: RegisteredQuery<"internal", ObjectType<typeof officerArgs>, Promise<boolean>> = internalQuery({
  args: officerArgs,
  handler: async (ctx, { organizationId, picks }): Promise<boolean> => {
    for (const { contactId, to, name } of picks) {
      const c = await ctx.db.get(contactId);
      if (!c || c.organizationId !== organizationId || !recipientStillMatches(c, to) ||
          !recipientStillMatches({ emails: c.emails, person: name ? { name } : undefined }, to)) return false;
    }
    return true;
  },
});

/** The owners the tool took: each kept against the campaign (its events are matched here) and marked as on its way. */
export const pushed = internalMutation({
  args: { organizationId: v.id("organizations"), campaignId: v.number(), owners: v.array(v.object({ contactId: v.id("outreachContacts"), email: v.string(), listContext: v.optional(outreachListContext) })) },
  handler: async (ctx, { organizationId, campaignId, owners }) => {
    const now = nowIso();
    for (const o of owners) {
      const had = await ctx.db.query("sendLeads").withIndex("by_campaign_and_email", (q) => q.eq("campaignId", campaignId).eq("email", o.email)).first();
      if (!had) await ctx.db.insert("sendLeads", { organizationId, contactId: o.contactId, listContext: o.listContext, campaignId, email: o.email, state: "queued", at: now });
      const c = await ctx.db.get(o.contactId);
      if (c && c.organizationId === organizationId && c.email?.state !== "replied" && c.email?.state !== "opted_out") await ctx.db.patch(c._id, { email: { state: "scheduled", at: now }, updatedAt: now });
    }
  },
});

/**
 * "Send to campaign": the owners picked go to the campaign with their
 * fill-ins. Those who can't be emailed, or whose address hasn't passed the
 * check, are left out and counted. `openingLines` has the assistant write
 * each owner's opening sentence; without it a plain one is used.
 */
export const push = action({
  args: {
    organizationId: v.id("organizations"),
    contactIds: v.array(v.id("outreachContacts")),
    listId: v.optional(v.id("outreachLists")),
    campaignId: v.number(),
    campaignName: v.string(),
    includeUnsure: v.optional(v.boolean()),
    openingLines: v.optional(v.boolean()),
  },
  handler: async (ctx, { organizationId, contactIds, listId, campaignId, campaignName, includeUnsure = false, openingLines = false }): Promise<{ sent: number; added: Added; skipped: string[]; more: number }> => {
    const { userId }: { userId: Id<"users"> } = await ctx.runQuery(internal.sendingTool.gate, { organizationId });
    const plan: { owners: Planned[]; skipped: string[]; more: number } = await ctx.runQuery(internal.sendingTool.pushPlan, { organizationId, contactIds, listId, includeUnsure });
    const added: Added = { uploaded: 0, already: 0, invalid: 0, blocked: 0, unsubscribed: 0, bounced: 0, limit: false };
    if (plan.owners.length === 0) return { sent: 0, added, skipped: plan.skipped, more: plan.more };
    if ((await ctx.runQuery(internal.sendingTool.campaignRow, { campaignId }))?.personal) fail("INVALID", "That campaign only carries emails written one by one. Pick another.");
    const tool = sendingTool();
    await adopt(ctx, tool, organizationId, userId, campaignId, campaignName.trim().slice(0, 120) || `Campaign ${campaignId}`);
    if (openingLines) {
      for (let i = 0; i < plan.owners.length; i += WRITE_TOGETHER) {
        await Promise.all(
          plan.owners.slice(i, i + WRITE_TOGETHER).map(async (p) => {
            p.owner.openingLine = await openingLine({
              owner: { name: p.owner.name, company: p.owner.company, person: p.owner.person ? { name: p.owner.person, source: "outreach" } : undefined, property: p.owner.property ? { address: p.owner.property, city: p.owner.city, state: "TX" } : undefined, mailing: p.facts.mailing },
              land: p.facts.land,
              why: p.facts.why,
              signals: p.facts.signals,
              research: p.facts.research,
            });
          }),
        );
      }
    }
    let sent = 0;
    for (let i = 0; i < plan.owners.length; i += LEADS_PER_CALL) {
      const batch = plan.owners.slice(i, i + LEADS_PER_CALL);
      const picks = batch.map(p => ({ contactId: p.contactId, to: p.owner.email, name: p.owner.person }));
      if (!await ctx.runQuery(internal.sendingTool.checkOfficers, { organizationId, picks }))
        fail("INVALID", "A recipient changed. Refresh the list before sending.");
      const r = await tool.addLeads(campaignId, batch.map((p) => leadFor(p.owner)));
      for (const k of ["uploaded", "already", "invalid", "blocked", "unsubscribed", "bounced"] as const) added[k] += r[k];
      added.limit ||= r.limit;
      await ctx.runMutation(internal.sendingTool.pushed, { organizationId, campaignId, owners: batch.map((p) => ({ contactId: p.contactId, listContext: p.listContext, email: p.owner.email })) });
      sent += batch.length;
    }
    return { sent, added, skipped: plan.skipped, more: plan.more };
  },
});

/**
 * One webhook event from the tool, already checked as really its own. A send
 * marks the owner Emailed; a reply marks them Replied, stops the rest and
 * sends them to Leads; a bounce flags the address so it's never tried again;
 * an unsubscribe is kept so this company never emails the address again.
 */
export const event = internalMutation({
  args: { campaignId: v.number(), type: v.union(v.literal("sent"), v.literal("reply"), v.literal("bounce"), v.literal("unsubscribe")), email: v.string(), text: v.optional(v.string()), subject: v.optional(v.string()) },
  handler: async (ctx, e: ToolEvent) => {
    const row = await ctx.db.query("sendLeads").withIndex("by_campaign_and_email", (q) => q.eq("campaignId", e.campaignId).eq("email", e.email)).first();
    if (!row) return { ok: false as const, why: "unknown owner" };
    const contact = await ctx.db.get(row.contactId);
    if (!contact) return { ok: false as const, why: "owner gone" };
    const now = nowIso();
    const settled = contact.email?.state === "replied" || contact.email?.state === "opted_out";
    if (e.type === "sent") {
      await ctx.db.patch(row._id, { state: row.state === "queued" ? "sent" : row.state, sent: (row.sent ?? 0) + 1, unconfirmed: undefined, at: now });
      if (!settled && contact.email?.state !== "emailed") await ctx.db.patch(contact._id, { email: { state: "emailed", at: now }, updatedAt: now });
      await fileThread(ctx, contact._id);
      return { ok: true as const };
    }
    if (e.type === "reply") {
      if (isAutoReply(e.subject)) return { ok: false as const, why: "auto-reply" };
      if (row.state === "replied") {
        // They're in Leads already. What they wrote this time is kept, once, and waits for an answer.
        const words = replyText(e.text ?? "");
        const [last] = await ctx.db.query("ownerLog").withIndex("by_contact", (q) => q.eq("contactId", contact._id)).order("desc").take(1);
        if (words && last?.words !== words.slice(0, 4000)) await logReply(ctx, contact, words, now);
        return { ok: false as const, why: "already replied" };
      }
      const campaign = await rowOf(ctx, e.campaignId);
      if (!campaign) return { ok: false as const, why: "unknown campaign" };
      const leadId = await ownerReplied(ctx, { contact, listContext: row.listContext, to: e.email, by: campaign.createdBy, from: e.email, subject: e.subject ?? "your email", words: replyText(e.text ?? "") || "(no text)" });
      await ctx.db.patch(row._id, { state: "replied", at: now });
      return { ok: true as const, leadId };
    }
    if (e.type === "bounce") {
      const emails = (contact.emails ?? []).map((x) => (x.email.trim().toLowerCase() === e.email ? { ...x, verified: false } : x));
      // Not reached: their email state is cleared, so another address of theirs can still be tried.
      await ctx.db.patch(contact._id, { emails, ...(settled ? {} : { email: undefined }), updatedAt: now });
      await ctx.db.patch(row._id, { state: "bounced", at: now });
      await fileThread(ctx, contact._id);
      return { ok: true as const };
    }
    await optOutAddress(ctx, contact.organizationId, e.email);
    if (contact.email?.state !== "replied") await ctx.db.patch(contact._id, { email: { state: "opted_out", at: now }, updatedAt: now });
    await ctx.db.patch(row._id, { state: "unsubscribed", at: now });
    await fileThread(ctx, contact._id);
    return { ok: true as const };
  },
});

/** The secret a campaign's webhook calls are signed with, for the route that checks them. Null when the campaign isn't ours. */
export async function webhookSecret(secretEnc: string | undefined): Promise<string | null> {
  if (!secretEnc) return null;
  try {
    return await open(secretEnc);
  } catch {
    return null;
  }
}
