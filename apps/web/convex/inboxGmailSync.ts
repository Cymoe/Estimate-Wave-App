// Read-only Gmail authorization is independent of the sending mailbox.
// No public sync endpoint, arbitrary account parameter, send or notification.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { recipientStillMatches } from "./lib/emailOutreach";
import { isRevoked, refreshAccess } from "./lib/gmail";
import { connectionOwner } from "./lib/inboxAccess";
import { REPLY_SCOPE } from "./inboxGmail";
import { reviewAgain, revise } from "./lib/inboxEvents";
import { candidates, gmailId, readReply, ReconnectGmail, verifyProfile, type Anchor } from "./lib/inboxGmailSync";
import { requestsStop } from "./lib/inboxPlan";
import { open } from "./lib/secretBox";

type Link = Doc<"inboxGmailConnections">;
type Target = Anchor & { emailId: Id<"outreachEmails"> };
type Batch = {
  connectionId: Link["_id"];
  connectedAt: string;
  email: string;
  refreshTokenEnc: string;
  cursor: string | null;
  targets: Target[];
};
const binding = { connectionId: v.id("inboxGmailConnections"), connectedAt: v.string() };

async function active(ctx: QueryCtx, expected?: Pick<Batch, "connectionId" | "connectedAt">) {
  const org = ctx.db.normalizeId("organizations", process.env.OUTREACH_INBOX_ORG_ID ?? "");
  if (!org) return null;
  const link = await ctx.db.query("inboxGmailConnections").withIndex("by_organization", q => q.eq("organizationId", org)).unique();
  if (!link || link.error === "reconnect" || (expected && (link._id !== expected.connectionId || link.connectedAt !== expected.connectedAt))) return null;
  const owner = await connectionOwner(ctx, org);
  if (!owner || owner._id !== link.userId) return null;
  const box = await ctx.db.get(link.mailboxId);
  if (!box || box.organizationId !== org || box.revokedAt || box.userId !== link.userId || box.email.toLowerCase() !== link.email) return null;
  return link;
}

// Bind the Gmail identifiers to a live, unambiguous contact and sender.
// Repeat this check after network reads in case a contact was moved.
async function target(ctx: QueryCtx, link: Link, e: Doc<"outreachEmails">): Promise<Target | null> {
  if (e.organizationId !== link.organizationId || e.status !== "sent" || e.writing || e.sample || !e.sentAt ||
      !e.gmailId || !e.threadId || !gmailId(e.gmailId) || !gmailId(e.threadId) || e.senderMailboxId !== link.mailboxId) return null;
  const to = e.to.trim().toLowerCase();
  if (to === link.email || !Number.isFinite(Date.parse(e.sentAt))) return null;
  const c = await ctx.db.get(e.contactId);
  if (!c || c.organizationId !== link.organizationId || !c.emails?.some(x => x.email.trim().toLowerCase() === to) ||
      !recipientStillMatches(c, to)) return null;
  const campaign = await ctx.db.get(e.campaignId);
  if (campaign?.organizationId !== link.organizationId) return null;
  return { emailId: e._id, to, subject: e.subject, sentAt: e.sentAt, gmailId: e.gmailId, threadId: e.threadId };
}

export const next = internalQuery({
  args: {},
  handler: async (ctx): Promise<Batch | null> => {
    const link = await active(ctx);
    if (!link) return null;
    const page = await ctx.db.query("outreachEmails")
      .withIndex("by_org_sent", q => q.eq("organizationId", link.organizationId).gt("sentAt", undefined))
      .order("desc").paginate({ numItems: 10, cursor: link.cursor ?? null });
    const targets: Target[] = [];
    for (const e of page.page) {
      const item = await target(ctx, link, e);
      if (item) targets.push(item);
    }
    return {
      connectionId: link._id, email: link.email, connectedAt: link.connectedAt, refreshTokenEnc: link.refreshTokenEnc,
      targets, cursor: page.isDone ? null : page.continueCursor,
    };
  },
});

function seen(ctx: QueryCtx, org: Id<"organizations">, id: string) {
  return ctx.db.query("inboxEvents").withIndex("by_provider", q => q.eq("organizationId", org).eq("providerId", "gmail:" + id)).first();
}

// Retry-safe. Do not re-download replies that the timeline already has.
export const pending = internalQuery({
  args: { ...binding, ids: v.array(v.string()) },
  handler: async (ctx, args) => {
    const link = await active(ctx, args);
    if (!link) return null;
    const ids = [];
    for (const id of args.ids.slice(0, 100)) {
      if (gmailId(id) && !(await seen(ctx, link.organizationId, id))) ids.push(id);
      if (ids.length === 4) break;
    }
    return ids;
  },
});

export const saveReply = internalMutation({
  args: {
    ...binding, emailId: v.id("outreachEmails"), gmailId: v.string(), threadId: v.string(), to: v.string(),
    message: v.string(), at: v.string(), body: v.string(),
  },
  handler: async (ctx, args) => {
    const link = await active(ctx, args);
    if (!link || !gmailId(args.message) || args.message === args.gmailId || !args.body.trim() || args.body.length > 4000) return;
    const { organizationId } = link;
    const e = await ctx.db.get(args.emailId);
    if (!e) return;
    const anchor = await target(ctx, link, e);
    if (!anchor || anchor.to !== args.to || anchor.gmailId !== args.gmailId || anchor.threadId !== args.threadId) return;
    const time = Date.parse(args.at);
    if (!(time >= Date.parse(anchor.sentAt) && time >= Date.parse(link.connectedAt) && time <= Date.now())) return;
    if (await seen(ctx, organizationId, args.message)) return;
    const { contactId } = e;
    const stop = requestsStop(args.body) || /\b(?:unsubscribe|remove me|stop emailing)\b/i.test(args.body);
    await ctx.db.insert("inboxEvents", {
      organizationId, contactId, providerId: "gmail:" + args.message, channel: "email",
      direction: "in", status: "Reply", body: args.body, at: args.at, stop,
    });
    if (stop && !(await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email",
      q => q.eq("organizationId", organizationId).eq("email", args.to)).first())) {
      await ctx.db.insert("emailOptOuts", { organizationId, email: args.to, at: args.at, how: "reply" });
    }
    // Do not call the campaign reply handler, which also creates a Lead
    // and sends a notification. Keep review drafts and contact fields intact.
    for await (const row of ctx.db.query("outreachEmails").withIndex("by_contact", q => q.eq("contactId", contactId))) {
      if (row.organizationId === organizationId && !row.sample && (row.step > 0 || stop) &&
          ["scheduled", "paused", "waiting"].includes(row.status)) await ctx.db.patch(row._id, { status: "cancelled" });
    }
    await revise(ctx, organizationId, contactId, reviewAgain);
  },
});

export const finish = internalMutation({
  args: {
    ...binding, cursor: v.union(v.string(), v.null()), error: v.optional(v.union(v.literal("reconnect"), v.literal("retry"))),
  },
  handler: async (ctx, args) => {
    const link = await active(ctx, args);
    if (!link) return;
    // A transient problem with one thread must not starve later pages.
    await ctx.db.patch(link._id, {
      error: args.error, cursor: args.cursor ?? undefined,
      ...(args.error ? {} : { lastCheckedAt: new Date().toISOString() }),
    });
  },
});

export const poll = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const batch: Batch | null = await ctx.runQuery(internal.inboxGmailSync.next, {});
    if (!batch) return;
    const { connectionId, connectedAt, cursor, email } = batch;
    const ref = { connectionId, connectedAt };
    let error: Link["error"];
    try {
      if (batch.targets.length) {
        const token = await refreshAccess(await open(batch.refreshTokenEnc));
        if (!token.scope.split(/\s+/).includes(REPLY_SCOPE)) throw new ReconnectGmail();
        await verifyProfile(token.access, email);
        for (const anchor of batch.targets) {
          try {
            const replies = await candidates(token.access, anchor, email, connectedAt);
            if (!replies.length) continue;
            const ids: string[] | null = await ctx.runQuery(internal.inboxGmailSync.pending, { ...ref, ids: replies.map(m => m.id) });
            if (!ids) return;
            for (const reply of replies) {
              if (!ids.includes(reply.id)) continue;
              const body = await readReply(token.access, anchor.threadId, reply);
              if (!body) continue;
              const { emailId, gmailId, threadId, to } = anchor;
              await ctx.runMutation(internal.inboxGmailSync.saveReply, {
                ...ref, emailId, gmailId, threadId, to, message: reply.id, at: reply.at, body,
              });
            }
          } catch (cause) {
            if (cause instanceof ReconnectGmail) throw cause;
            error = "retry";
          }
        }
      }
    } catch (cause) {
      // Never store or log provider response bodies, credentials or addresses.
      error = cause instanceof ReconnectGmail || isRevoked(cause) ? "reconnect" : "retry";
    }
    await ctx.runMutation(internal.inboxGmailSync.finish, { ...ref, cursor, ...(error && { error }) });
  },
});
