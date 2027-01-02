// Read the existing Outreach book. New records live only in the review center.
// There is no outbox, delivery transition, scheduler or provider call here.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { fail, nowIso } from "./lib/access";
import { centralDay } from "./lib/emailOutreach";
import { connectionOwner, enabledFor, inboxOwner, requireInbox } from "./lib/inboxAccess";
import { planFor, reviewAgain, revise, usPhone } from "./lib/inboxEvents";
import { historicalEvents, type HistoryEvent } from "./lib/inboxHistory";
import { separateLine, setupOrigin } from "./lib/inboxPhone";
import { lineConfigured } from "./lib/inboxLine";
import { planFollowUp, requestsStop } from "./lib/inboxPlan";
import { seenAs } from "./lib/ownersSeen";
import { requireList } from "./outreach";

const orgArg = { organizationId: v.id("organizations") };

export const available = query({
  args: orgArg,
  handler: async (ctx, { organizationId }) => {
    if (organizationId !== process.env.OUTREACH_INBOX_ORG_ID) return false;
    await requireInbox(ctx, organizationId);
    return true;
  },
});

export async function thread(ctx: QueryCtx, c: Doc<"outreachContacts">, sender: string, business: string) {
  const org = c.organizationId,
    id = c._id;
  const [history, entries, saved, stopped] = await Promise.all([
    historicalEvents(ctx, c),
    ctx.db
      .query("inboxEvents")
      .withIndex("by_contact", (q) => q.eq("organizationId", org).eq("contactId", id))
      .order("desc")
      .take(51),
    planFor(ctx, org, id),
    ctx.db
      .query("inboxEvents")
      .withIndex("by_stop", (q) => q.eq("organizationId", org).eq("contactId", id).eq("stop", true))
      .first(),
  ]);
  const phones = [...new Set(c.phones?.map((p) => usPhone(p.number)).filter(Boolean))];
  let restricted = history.restricted || !!stopped || phones.length > 12;
  for (const phone of phones.slice(0, 12)) {
    if (restricted) break;
    restricted = !!(await ctx.db
      .query("inboxEvents")
      .withIndex("by_phone_stop", (q) => q.eq("organizationId", org).eq("phone", phone).eq("stop", true))
      .first());
  }
  const local: HistoryEvent[] = entries.slice(0, 50).map((e) => ({
    id: e._id,
    at: e.at,
    channel: e.channel,
    direction: e.direction,
    body: e.body,
    status: e.status,
    draft: e.draft,
  }));
  const events = history.events.concat(local).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const name = c.company || c.name;
  // New evidence in a linked source supersedes a reminder even if it
  // arrived outside the center. A manual pause or a stop stays in force.
  const changed = !!saved && history.events.some((e) => !e.draft && e.channel !== "note" && e.at > saved.updatedAt);
  const plan = planFollowUp({
    today: centralDay(Date.now()),
    name,
    sender,
    business,
    events,
    restricted,
    paused: !!saved?.paused,
    done: !changed && !!saved?.done,
    due: changed ? undefined : saved?.due,
    task: changed ? undefined : saved?.task,
  });
  return {
    id,
    name,
    phone: phones[0],
    email: c.emails?.[0]?.email,
    person: c.person?.name,
    context: c.why?.slice(0, 1200),
    revision: saved?.revision ?? 0,
    plan,
    events,
    truncated: history.truncated || entries.length > 50,
  };
}

// Internal preflight and readback for the sealed owner workflow. No supplied
// organization, account edits, message delivery or contact data in the reply.
export const reviewSetup = internalQuery({
  args: { company: v.string(), listId: v.id("outreachLists") },
  handler: async (ctx, { company, listId }) => {
    const list = await ctx.db.get(listId);
    if (!list?.research || list.archivedAt || list.removing || list.definition.who !== "custom") return { blocked: "list" };
    const { organizationId } = list;
    const org = await ctx.db.get(organizationId);
    if (!company.trim() || !org || org.name !== company) return { blocked: "account" };
    const owner = await inboxOwner(ctx, organizationId);
    if (!owner) return { blocked: "scope" };
    if (list.createdBy !== owner._id) return { blocked: "creator" };
    const pin = process.env.OUTREACH_INBOX_ORG_ID;
    if (pin && pin !== organizationId) return { blocked: "otherPin" };
    if (process.env.OUTREACH_INBOX_NUMBER || process.env.OUTREACH_INBOX_FORWARD_TO ||
        process.env.OUTREACH_INBOX_ACCOUNT_SID || process.env.OUTREACH_INBOX_AUTH_TOKEN ||
        process.env.OUTREACH_INBOX_BASE_URL) return { blocked: "line" };
    const campaign = await ctx.db.get(list.research.campaignId);
    if (!campaign?.imported || campaign.organizationId !== organizationId || campaign.createdBy !== list.createdBy ||
        campaign.status !== "review" || campaign.approvedAt || campaign.followUps.length) return { blocked: "list" };

    // Exercise the same timeline builder the first page will use. Limit
    // the receipt to counts of visible threads and their unsent first drafts.
    const members = await ctx.db.query("outreachMembers").withIndex("by_list", q => q.eq("listId", listId)).order("desc").take(8);
    if (!members.length) return { blocked: "empty" };
    let drafts = 0;
    for (const member of members) {
      if (member.organizationId !== organizationId) return { blocked: "row" };
      const c = await ctx.db.get(member.contactId);
      if (!c || c.organizationId !== organizationId || !c.listIds.includes(listId) || !seenAs(owner, c)) return { blocked: "row" };
      const row = await thread(ctx, c, owner.name || "", org.name);
      const mail = await ctx.db.query("outreachEmails").withIndex("by_contact", q => q.eq("contactId", c._id)).order("desc").take(51);
      const first = mail.find(e => e.campaignId === campaign._id && e.organizationId === organizationId && e.step === 0);
      if (first?.status === "draft" && row.events.some(e => e.id === first._id && e.draft)) drafts++;
    }
    return { organizationId, enabled: await enabledFor(ctx, organizationId), threads: members.length, drafts };
  },
});

export const page = query({
  args: {
    ...orgArg,
    cursor: v.union(v.string(), v.null()),
    listId: v.optional(v.id("outreachLists")),
    // Invalidate the subscription at Central midnight, without relying on a client date for decisions.
    day: v.string(),
  },
  handler: async (ctx, { organizationId: org, cursor, listId }) => {
    const user = await requireInbox(ctx, org);
    const business = (await ctx.db.get(org))!.name;
    const list = listId && (await requireList(ctx, org, listId));
    const opts = { numItems: 8, cursor };
    const batch = list
      ? await ctx.db
          .query("outreachMembers")
          .withIndex("by_list", (q) => q.eq("listId", list._id))
          .order("desc")
          .paginate(opts)
      : await ctx.db
          .query("outreachContacts")
          .withIndex("by_organization", (q) => q.eq("organizationId", org))
          .order("desc")
          .paginate(opts);
    const contacts = await Promise.all(
      batch.page.map(async (item) => {
        if (item.organizationId !== org) return null;
        const c = "contactId" in item ? await ctx.db.get(item.contactId) : item;
        return c && c.organizationId === org && (!list || c.listIds.includes(list._id)) ? seenAs(user, c) : null;
      }),
    );
    const rows = await Promise.all(contacts.flatMap((c) => (c ? [thread(ctx, c, user.name || "", business)] : [])));
    return { rows, cursor: batch.isDone ? null : batch.continueCursor, title: list?.title, business };
  },
});

export const overview = query({
  args: orgArg,
  handler: async (ctx, { organizationId: org }) => {
    await requireInbox(ctx, org);
    const unmatched = await ctx.db
      .query("inboxEvents")
      .withIndex("by_contact", (q) => q.eq("organizationId", org).eq("contactId", undefined))
      .order("desc")
      .take(51);
    const mailbox = await ctx.db
      .query("mailboxes")
      .withIndex("by_organization", (q) => q.eq("organizationId", org))
      .filter((q) => q.eq(q.field("revokedAt"), undefined))
      .first();
    const owner = await connectionOwner(ctx, org);
    const phone = await ctx.db.query("inboxPhoneConnections").withIndex("by_organization", q => q.eq("organizationId", org)).unique();
    const replies = await ctx.db.query("inboxGmailConnections").withIndex("by_organization", q => q.eq("organizationId", org)).unique();
    const fixed = lineConfigured(org) && await enabledFor(ctx, org, true);
    const managed = !!phone && phone.userId === owner?._id && phone.status === "connected" &&
      phone.origin === setupOrigin() && separateLine(phone);
    const reading = !!replies && replies.userId === owner?._id && replies.mailboxId === mailbox?._id &&
      replies.email === mailbox?.email.toLowerCase();
    const replyState = reading ? replies.error ?? "connected" as const : replies ? "reconnect" as const : "off" as const;
    const phoneState = fixed || managed ? "connected" as const : phone ? "pending" as const : "off" as const;
    return {
      unmatched: unmatched.slice(0, 50).map((e) => ({
        id: e._id,
        at: e.at,
        phone: e.phone,
        body: e.body,
        channel: e.channel,
        status: e.status,
        stop: e.stop,
      })),
      more: unmatched.length > 50,
      number: fixed ? process.env.OUTREACH_INBOX_NUMBER : managed ? phone.number : undefined,
      setup: {
        phone: phoneState, forwardTo: managed ? phone.forwardTo : undefined, canConnect: !!owner,
        gmail: replyState, lastCheckedAt: reading ? replies.lastCheckedAt : undefined,
      },
      mailbox: mailbox?.email,
      capture: !!process.env.REPLY_DOMAIN,
    };
  },
});

const log = v.object({
  kind: v.literal("log"),
  channel: v.union(v.literal("call"), v.literal("email"), v.literal("text"), v.literal("note")),
  status: v.union(
    v.literal("Connected"),
    v.literal("No answer"),
    v.literal("Voicemail"),
    v.literal("Incoming call"),
    v.literal("Received"),
    v.literal("Sent"),
    v.literal("Note"),
    v.literal("Do not contact"),
  ),
  body: v.string(),
});
const edit = v.union(
  log,
  v.object({ kind: v.literal("draft"), channel: v.union(v.literal("call"), v.literal("text"), v.literal("email")), body: v.string() }),
  v.object({ kind: v.literal("remind"), due: v.string(), task: v.string() }),
  v.object({ kind: v.literal("link"), eventId: v.id("inboxEvents") }),
  v.object({ kind: v.union(v.literal("pause"), v.literal("resume"), v.literal("complete"), v.literal("reopen")) }),
);

export const manage = mutation({
  args: { ...orgArg, contactId: v.id("outreachContacts"), revision: v.number(), edit },
  handler: async (ctx, { organizationId: org, contactId, revision, edit: action }) => {
    const user = await requireInbox(ctx, org);
    const c = await ctx.db.get(contactId);
    if (!c || c.organizationId !== org || !seenAs(user, c)) fail("NOT_FOUND", "Unknown conversation.");
    const row = await thread(ctx, c, user.name || "", (await ctx.db.get(org))!.name);
    if (revision !== row.revision) fail("INVALID", "This conversation changed. Review it again.");
    const by = user._id,
      at = nowIso();
    if (action.kind === "link") {
      const event = await ctx.db.get(action.eventId);
      if (!event || event.organizationId !== org || event.contactId || !event.providerId) fail("INVALID", "That item is unavailable.");
      await ctx.db.patch(event._id, { contactId, by });
      return await revise(ctx, org, contactId, { ...reviewAgain, by });
    }
    if (row.plan.state === "blocked" && action.kind !== "log") fail("FORBIDDEN", "Follow-up is blocked.");
    if (action.kind === "log" || action.kind === "draft") {
      const { channel } = action;
      const body = action.body.trim();
      const draft = action.kind === "draft";
      const status = draft ? "Draft" : action.status;
      if (!draft) {
        const valid =
          channel === "call"
            ? ["Connected", "No answer", "Voicemail", "Incoming call", "Do not contact"]
            : channel === "note"
              ? ["Note", "Do not contact"]
              : ["Received", "Sent", "Do not contact"];
        if (!valid.includes(status)) fail("INVALID", "Check the activity type.");
      }
      if (body.length > 4000 || (!body && (draft || channel !== "call") && status !== "Do not contact"))
        fail("INVALID", "Enter up to 4,000 characters.");
      const direction =
        draft || channel === "note" ? "internal" : ["Received", "Incoming call", "Do not contact"].includes(status) ? "in" : "out";
      const stop = !draft && (status === "Do not contact" || (status === "Received" && requestsStop(body)));
      await ctx.db.insert("inboxEvents", {
        organizationId: org,
        contactId,
        by,
        at,
        channel,
        body,
        direction,
        draft,
        status,
        stop,
        ...(stop && (channel === "text" || channel === "call") && row.phone && { phone: row.phone }),
      });
      return await revise(ctx, org, contactId, { by, ...(!draft && channel !== "note" ? reviewAgain : {}) });
    }
    if (action.kind === "remind") {
      const task = action.task.trim(),
        due = action.due;
      if (
        !/^\d{4}-\d\d-\d\d$/.test(due) ||
        !Number.isFinite(Date.parse(due)) ||
        new Date(due).toISOString().slice(0, 10) !== due ||
        due < centralDay(Date.now()) ||
        !task ||
        task.length > 180
      )
        fail("INVALID", "Choose today or later and a short reminder.");
      return await revise(ctx, org, contactId, { by, due, task, done: false, paused: false });
    }
    if (action.kind === "pause") return await revise(ctx, org, contactId, { by, paused: true });
    if (action.kind === "resume") return await revise(ctx, org, contactId, { by, paused: false });
    await revise(ctx, org, contactId, { by, ...reviewAgain, done: action.kind === "complete", paused: false });
  },
});
