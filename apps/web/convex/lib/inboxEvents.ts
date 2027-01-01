import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { enabledFor } from "./inboxAccess";
import { requestsStop } from "./inboxPlan";

export const usPhone = (phone: string) => {
  const digits = phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return /^\d{10}$/.test(digits) ? "+1" + digits : "";
};

export const planFor = (ctx: QueryCtx, org: Id<"organizations">, id: Id<"outreachContacts">) =>
  ctx.db
    .query("inboxPlans")
    .withIndex("by_contact", (q) => q.eq("organizationId", org).eq("contactId", id))
    .unique();

export async function revise(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  contactId: Id<"outreachContacts">,
  values: { paused?: boolean; done?: boolean; due?: string; task?: string; by?: Id<"users"> },
) {
  const plan = await planFor(ctx, organizationId, contactId);
  const next = { updatedAt: new Date().toISOString(), revision: (plan?.revision ?? 0) + 1, ...values };
  if (plan) await ctx.db.patch(plan._id, next);
  else await ctx.db.insert("inboxPlans", { organizationId, contactId, paused: false, done: false, ...next });
}

export const reviewAgain = { due: undefined, task: undefined, done: false };

// Incoming events never call the existing SMS agent. Only a unique structured
// number can be auto-linked. Larger books and uncertain matches go to review.
export async function recordIncoming(
  ctx: MutationCtx,
  event: {
    organizationId: Id<"organizations">;
    providerId: string;
    channel: "call" | "text";
    phone: string;
    body: string;
    status: string;
    stop: boolean;
  },
) {
  const { organizationId: org, providerId, phone, channel, status, body } = event;
  const prior = await ctx.db
    .query("inboxEvents")
    .withIndex("by_provider", (q) => q.eq("organizationId", org).eq("providerId", providerId))
    .unique();
  if (prior) {
    if (prior.phone === phone && prior.channel === "call" && channel === "call" && prior.status === "ringing" && status !== "ringing") {
      await ctx.db.patch(prior._id, { status, body });
      if (prior.contactId) await revise(ctx, org, prior.contactId, {});
    }
    return;
  }
  let contactId: Id<"outreachContacts"> | undefined;
  if (phone && usPhone(phone) === phone) {
    const contacts = await ctx.db
      .query("outreachContacts")
      .withIndex("by_organization", (q) => q.eq("organizationId", org))
      .take(151);
    if (contacts.length <= 150) {
      const matching = contacts.filter((c) => c.phones?.some((p) => usPhone(p.number) === phone));
      if (matching.length === 1) contactId = matching[0]._id;
    }
  }
  const stop = event.stop || (channel === "text" && requestsStop(body));
  await ctx.db.insert("inboxEvents", { ...event, contactId, stop, direction: "in", at: new Date().toISOString() });
  if (contactId) await revise(ctx, org, contactId, reviewAgain);
}

// Outreach's email badge keeps the most recent reply only. Preserve the
// previous one when that badge is replaced, for this single tenant. Never
// access the mail provider or enroll anyone in a campaign.
export async function beforeReply(ctx: MutationCtx, c: Doc<"outreachContacts">, words: string) {
  const { organizationId, _id: contactId, email } = c;
  if (!(await enabledFor(ctx, organizationId))) return;
  if (email?.state === "replied" && email.replyText && email.replyText !== words) {
    await ctx.db.insert("inboxEvents", {
      organizationId,
      contactId,
      channel: "email",
      status: "Reply",
      direction: "in",
      at: email.at,
      body: email.replyText.slice(0, 8000),
      stop: requestsStop(email.replyText),
    });
  }
  await revise(ctx, organizationId, contactId, reviewAgain);
}
