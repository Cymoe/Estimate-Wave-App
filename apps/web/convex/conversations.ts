// The Conversations page: everyone a company has been in touch with from Outreach, who is waiting for an answer, and one
// history a person (lib/ownerThread.ts). Nothing here sends anything. Calls and texts on a person's own phone, and
// answers written in Gmail, are only known when someone adds them.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { addAsked } from "./calls";
import { optOutAddress, stopFor } from "./emailOutreach";
import { fail, isStaff, nowIso } from "./lib/access";
import { normalizePhone } from "./lib/intake";
import { callOk } from "./lib/ownerText";
import { fileThread, momentsOf, threadOf, type Due } from "./lib/ownerThread";
import { seenAs } from "./lib/ownersSeen";
import { requirePro } from "./outreach";
import { inCampaign } from "./toolCampaigns";

const PAGE_MAX = 500;
const DAY_MS = 86_400_000;
const ownerArgs = { organizationId: v.id("organizations"), contactId: v.id("outreachContacts") };

/** An owner this person may see, and the person. */
async function mine(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, contactId: Id<"outreachContacts">) {
  const { user } = await requirePro(ctx, organizationId);
  const c = await ctx.db.get(contactId);
  const seen = c && c.organizationId === organizationId ? seenAs(user, c) : null;
  if (!c || !seen) fail("NOT_FOUND", "That owner isn't here any more");
  return { user, c, seen };
}

/** Needing attention by `now`, the longest waiting first; or everyone, the latest first. */
export const list = query({
  args: { organizationId: v.id("organizations"), waiting: v.boolean(), now: v.string(), limit: v.number() },
  handler: async (ctx, { organizationId, waiting, now, limit }) => {
    const { user } = await requirePro(ctx, organizationId);
    const size = Math.max(1, Math.min(PAGE_MAX, Math.floor(limit)));
    const rows = waiting
      ? await ctx.db.query("ownerThreads").withIndex("by_organization_and_due", (q) => q.eq("organizationId", organizationId).gt("dueAt", "").lte("dueAt", now)).take(size + 1)
      : await ctx.db.query("ownerThreads").withIndex("by_organization_and_last", (q) => q.eq("organizationId", organizationId)).order("desc").take(size + 1);
    const people = await Promise.all(rows.slice(0, size).map(async (r) => {
      const c = await ctx.db.get(r.contactId);
      const seen = c && seenAs(user, c);
      return seen ? [{ owner: c._id, name: seen.name, person: seen.person?.name, lastAt: r.lastAt, kind: r.lastKind, line: r.line, dueAt: r.dueAt, dueWhy: r.dueWhy }] : [];
    }));
    return { people: people.flat(), more: rows.length > size };
  },
});

/** One owner's whole history, and how to reach them. */
export const thread = query({
  args: ownerArgs,
  handler: async (ctx, { organizationId, contactId }) => {
    const { user } = await requirePro(ctx, organizationId);
    const c = await ctx.db.get(contactId);
    const seen = c && c.organizationId === organizationId ? seenAs(user, c) : null;
    if (!c || !seen) return null;
    const row = await threadOf(ctx, contactId);
    const numbers = [...new Map((seen.phones ?? []).flatMap((p) => {
      const number = normalizePhone(p.number);
      return number ? [[number, p] as const] : [];
    }))];
    const asked = await Promise.all(numbers.map(async ([n]) => (await ctx.db.query("doNotCall").withIndex("by_phone", (q) => q.eq("phone", n)).collect()).some((r) => r.list === "asked")));
    const stopped = asked.some(Boolean);
    const optedOut = c.email?.state === "opted_out";
    // Emails on their way or stuck, as their sheet has always shown; and those Smartlead has still to send.
    const leads = (await ctx.db.query("sendLeads").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect()).filter((l) => (l.state === "queued" || l.state === "sent") && !l.pausedAt);
    const coming = (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect())
      .filter((e) => ["scheduled", "waiting", "paused", "failed", "sending"].includes(e.status) || (e.status === "handed" && leads.some((l) => l.batchId === e.campaignId && e.step >= (l.sent ?? 0))))
      .map((e) => ({ id: e._id, subject: e.step === 0 ? e.subject : `Follow-up ${e.step}`, status: e.status, sendAt: e.sendAt, error: e.error }));
    return {
      name: seen.name,
      person: seen.person?.name,
      address: seen.property?.address,
      note: seen.note,
      lead: seen.leadId,
      // Numbers nobody should ring aren't offered.
      phones: stopped ? [] : numbers.filter(([, p]) => callOk(p)).slice(0, 3).map(([number, p]) => ({ number, mobile: p.type === "mobile" })),
      email: optedOut ? undefined : (seen.emails ?? []).find((e) => e.verified !== false)?.email,
      stopped, optedOut,
      /** Asked to stop, but Smartlead hasn't taken them out yet. */
      stillInCampaign: (stopped || optedOut || c.email?.state === "replied") && leads.length > 0,
      dueAt: row?.dueAt,
      dueWhy: row?.dueWhy,
      coming,
      moments: (await momentsOf(ctx, c)).map(({ staffWords, text, ...m }) => ({ ...m, text: text?.by === user._id ? text.id : undefined, words: m.words ?? (isStaff(user) ? staffWords : undefined) })),
    };
  },
});

/** They asked to be left alone: no texts or calls to their numbers, no emails to their addresses, no letters. */
async function leaveAlone(ctx: MutationCtx, c: Doc<"outreachContacts">, by: Id<"users">): Promise<boolean> {
  const now = nowIso();
  for (const n of new Set((c.phones ?? []).map((p) => normalizePhone(p.number)))) if (n) await addAsked(ctx, n, by, "Asked to stop");
  for (const e of c.emails ?? []) await optOutAddress(ctx, c.organizationId, e.email, "reply");
  await stopFor(ctx, c._id);
  await ctx.db.patch(c._id, {
    phones: c.phones?.map((p) => ({ ...p, dnc: true })),
    email: { ...(c.email?.replyText ? { replyText: c.email.replyText } : {}), state: "opted_out", at: now },
    updatedAt: now,
  });
  // Smartlead goes on by itself, so they're taken out of its campaigns too. Until that works their page says so.
  const going = await inCampaign(ctx, c._id);
  if (going) await ctx.scheduler.runAfter(0, internal.toolCampaigns.leave, { contactId: c._id });
  return going;
}

/** They wrote back to an inbox the app doesn't see: nothing more goes to them by itself. True if Smartlead has still to stop. */
async function wroteBack(ctx: MutationCtx, c: Doc<"outreachContacts">, words: string, at: string): Promise<boolean> {
  await stopFor(ctx, c._id);
  if (c.email?.state !== "opted_out") await ctx.db.patch(c._id, { email: { state: "replied", at, ...(words ? { replyText: words } : {}) }, updatedAt: at });
  const going = await inCampaign(ctx, c._id);
  if (going) await ctx.scheduler.runAfter(0, internal.toolCampaigns.leave, { contactId: c._id });
  return going;
}

/** Something that happened away from the app: a call, a text or email from them, or a note. */
export const add = mutation({
  args: {
    ...ownerArgs,
    kind: v.union(v.literal("call"), v.literal("text_in"), v.literal("email_in"), v.literal("note")),
    outcome: v.optional(v.union(v.literal("answered"), v.literal("voicemail"), v.literal("no_answer"))),
    words: v.string(),
    callBackAt: v.optional(v.string()),
    stop: v.optional(v.boolean()),
  },
  handler: async (ctx, { organizationId, contactId, kind, outcome, words, callBackAt, stop = false }): Promise<{ stillInCampaign: boolean }> => {
    const { user } = await mine(ctx, organizationId, contactId);
    const said = words.trim().slice(0, 4000);
    if (!said && kind !== "call" && kind !== "email_in" && !stop) fail("INVALID", kind === "note" ? "Write the note first" : "Write what they said first");
    const at = nowIso();
    const back = callBackAt ? Date.parse(callBackAt) : undefined;
    if (back !== undefined && !(back > Date.now())) fail("INVALID", "Pick a later day to call back");
    await ctx.db.insert("ownerLog", {
      organizationId, contactId, kind: kind === "email_in" ? "reply" : kind, at, userId: user._id,
      ...(said ? { words: said } : {}), ...(kind === "call" ? { outcome: outcome ?? "answered" } : {}), ...(stop ? { stop } : {}),
    });
    // An owner someone has written about stays when their list is deleted.
    await ctx.db.patch(contactId, { talked: at, updatedAt: at });
    const emailed = kind === "email_in" && (await wroteBack(ctx, (await ctx.db.get(contactId))!, said, at));
    const stillInCampaign = stop ? await leaveAlone(ctx, (await ctx.db.get(contactId))!, user._id) : emailed;
    // A call or a stop settles what was waiting; a note leaves it, and a text or email from them waits for an answer.
    const due: Due | null | undefined = stop ? null : back !== undefined ? { at: new Date(back).toISOString(), why: "callback" } : kind === "text_in" || kind === "email_in" ? { at, why: "reply" } : kind === "call" && outcome !== "no_answer" && outcome !== "voicemail" ? null : undefined;
    await fileThread(ctx, contactId, due);
    return { stillInCampaign };
  },
});

/** Something added by mistake. A stop it recorded still stands. */
export const remove = mutation({
  args: { organizationId: v.id("organizations"), id: v.id("ownerLog") },
  handler: async (ctx, { organizationId, id }) => {
    const row = await ctx.db.get(id);
    if (!row || row.organizationId !== organizationId || (row.kind === "reply" && !row.userId)) fail("NOT_FOUND", "That isn't here any more");
    await mine(ctx, organizationId, row.contactId);
    await ctx.db.delete(id);
    const thread = await threadOf(ctx, row.contactId);
    // What it was waiting for goes with it: their text, or the day it set.
    await fileThread(ctx, row.contactId, thread?.dueAt && (thread.dueAt === row.at || thread.dueWhy === "callback") ? null : undefined);
    return null;
  },
});

/** Dealt with: no longer waiting. */
export const done = mutation({
  args: ownerArgs,
  handler: async (ctx, { organizationId, contactId }) => {
    await mine(ctx, organizationId, contactId);
    await fileThread(ctx, contactId, null);
    return null;
  },
});

/** Owners whose letters were just ordered or cancelled, some at a time. */
export const file = internalMutation({
  args: { contactIds: v.array(v.id("outreachContacts")) },
  handler: async (ctx, { contactIds }) => {
    for (const id of contactIds.slice(0, 50)) await fileThread(ctx, id);
    if (contactIds.length > 50) await ctx.scheduler.runAfter(0, internal.conversations.file, { contactIds: contactIds.slice(50) });
  },
});

/**
 * Run on deploy: a row for every owner already written to, texted or called, and the last reply of each kept in their
 * history. A reply from the last 30 days waits for attention. Safe to run again: an owner already filed is left alone,
 * so one marked Done never comes back. In the background.
 */
export const backfill = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor }): Promise<{ filed: number; done: boolean }> => {
    const page = await ctx.db.query("outreachContacts").paginate({ cursor: cursor ?? null, numItems: 100 });
    let filed = 0;
    for (const c of page.page) {
      if (!c.email && !c.texted && !c.key.startsWith("business:")) continue;
      if (await threadOf(ctx, c._id)) continue;
      const at = c.email?.at;
      if (at && c.email?.state === "replied") {
        await ctx.db.insert("ownerLog", { organizationId: c.organizationId, contactId: c._id, kind: "reply", words: c.email.replyText, at });
        await fileThread(ctx, c._id, Date.now() - Date.parse(at) < 30 * DAY_MS ? { at, why: "reply" } : null);
      } else await fileThread(ctx, c._id);
      filed++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.conversations.backfill, { cursor: page.continueCursor });
    return { filed, done: page.isDone };
  },
});
