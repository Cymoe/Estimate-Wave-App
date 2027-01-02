// Texting Outreach owners one at a time from a person's own phone. Nothing here sends a text: the page opens Messages
// with it written, and the person sends it and says what happened. This decides who may be texted and keeps the record,
// so nobody is texted twice and someone who says stop never is again.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { addAsked, listsState, onDoNotCall } from "./calls";
import { fail, nowIso } from "./lib/access";
import { tidyCase } from "./lib/addressCase";
import { centralMidnight } from "./lib/calls";
import { normalizePhone } from "./lib/intake";
import { greetingName, ON_DNC, TEXT_BODY, textNumber, textProblem } from "./lib/ownerText";
import { fileThread, threadOf } from "./lib/ownerThread";
import { seenAs } from "./lib/ownersSeen";
import { cellsOf, contactForList, requireList, requirePro } from "./outreach";

type Ctx = QueryCtx | MutationCtx;
/** The most owners asked about at once. */
export const TEXT_PAGE = 200;

/** Every text to a number, the latest first. */
const textsTo = (ctx: Ctx, organizationId: Id<"organizations">, phone: string) =>
  ctx.db.query("ownerTexts").withIndex("by_organization_and_phone", (q) => q.eq("organizationId", organizationId).eq("phone", phone)).order("desc").collect();

async function sentToday(ctx: Ctx, organizationId: Id<"organizations">, now = Date.now()) {
  const rows = await ctx.db
    .query("ownerTexts")
    .withIndex("by_organization_and_at", (q) => q.eq("organizationId", organizationId).gte("at", new Date(centralMidnight(now)).toISOString()))
    .collect();
  return rows.filter((r) => r.outcome === "sent").length;
}

async function recent(ctx: Ctx, organizationId: Id<"organizations">, user: Doc<"users">) {
  const rows = await ctx.db.query("ownerTexts").withIndex("by_organization_and_at", (q) => q.eq("organizationId", organizationId)).order("desc").take(50);
  const out: Array<{ phone: string; name: string; at: string }> = [];
  for (const r of rows) {
    const c = r.outcome === "sent" ? await ctx.db.get(r.contactId) : null;
    if (c && seenAs(user, c) && !out.some((o) => o.phone === r.phone)) out.push({ phone: r.phone, name: c.name, at: r.at });
  }
  return out;
}

const savedTemplate = (ctx: Ctx, organizationId: Id<"organizations">) =>
  ctx.db.query("textTemplates").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).unique();

const phonesOf = (c: Doc<"outreachContacts">) => [...new Set((c.phones ?? []).map((p) => normalizePhone(p.number)).filter((p): p is string => Boolean(p)))];

/**
 * Why an owner isn't brought up: the owner of the business skipped them by hand, or marked that they asked to stop (at
 * any of their numbers). Nothing else leaves anyone out; the rest is a note for the person texting.
 */
async function notNow(ctx: Ctx, c: Doc<"outreachContacts">): Promise<"skipped" | "stopped" | undefined> {
  if (c.status === "skip") return "skipped";
  for (const phone of phonesOf(c)) {
    const listed = await ctx.db.query("doNotCall").withIndex("by_phone", (q) => q.eq("phone", phone)).collect();
    if (listed.some((r) => r.list === "asked")) return "stopped";
  }
  return undefined;
}

/** What else to know before texting them: where they stand with the company. */
const standing = (c: Doc<"outreachContacts">) =>
  [
    c.clientId ? "Already a client" : c.leadId && "Already in Leads",
    c.status === "not_interested" && "Marked not interested",
    c.email?.state === "opted_out" ? "Unsubscribed from your emails" : c.email?.state === "replied" && "Answered your email",
  ].filter((n): n is string => Boolean(n));

/** The company's message (the starting one until it's saved) and today's count. When and how many to text is the person's call. */
export const status = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { user } = await requirePro(ctx, organizationId);
    const saved = await savedTemplate(ctx, organizationId);
    return {
      template: saved ? { sender: saved.sender, body: saved.body } : { sender: user.name?.trim().split(/\s+/)[0] ?? "", body: TEXT_BODY },
      saved: Boolean(saved),
      sentToday: await sentToday(ctx, organizationId),
      // No limit any more: only pages still open from before show it.
      perDay: 50,
      // The latest texts, to mark who wrote back asking for no more.
      recent: await recent(ctx, organizationId, user),
    };
  },
});

export const saveTemplate = mutation({
  args: { organizationId: v.id("organizations"), sender: v.string(), body: v.string() },
  handler: async (ctx, { organizationId, sender, body }) => {
    const { user } = await requirePro(ctx, organizationId);
    const t = { sender: sender.trim().slice(0, 60), body: body.trim() };
    const problem = textProblem(t);
    if (problem) fail("INVALID", problem);
    const row = await savedTemplate(ctx, organizationId);
    const next = { ...t, updatedBy: user._id, updatedAt: nowIso() };
    if (row) await ctx.db.patch(row._id, next);
    else await ctx.db.insert("textTemplates", { organizationId, ...next });
    return null;
  },
});

/** Every one of these owners, in the order asked, but the ones marked off by hand (counted). One with no mobile comes up with no phone. */
export const next = query({
  args: { organizationId: v.id("organizations"), contactIds: v.array(v.id("outreachContacts")), listId: v.optional(v.id("outreachLists")) },
  handler: async (ctx, { organizationId, contactIds, listId }) => {
    const { user } = await requirePro(ctx, organizationId);
    if (contactIds.length > TEXT_PAGE) fail("INVALID", "Too many owners at once");
    const list = listId ? await requireList(ctx, organizationId, listId) : null;
    const lists = await listsState(ctx);
    const leftOut = { stopped: 0, skipped: 0 };
    const owners: Array<{ contactId: Id<"outreachContacts">; name: string; first: string; address?: string; phone: string; notes: string[]; texted?: string }> = [];
    for (const id of new Set(contactIds)) {
      const c = await ctx.db.get(id);
      const seen = c && seenAs(user, c);
      if (!c || !seen || c.organizationId !== organizationId) continue;
      const why = await notNow(ctx, c);
      if (why) {
        leftOut[why]++;
        continue;
      }
      const best = textNumber({ phones: c.phones ?? [], enrichment: { phone: cellsOf(c).phone } });
      const phone = (best && normalizePhone(best.phone)) || "";
      // The uploaded national or Texas list.
      const listed = phone && !best?.notes.includes(ON_DNC) && (await onDoNotCall(ctx, phone, lists));
      // The property the open list picked them for.
      const shown = (list && (await contactForList(ctx, c, list))) || c;
      const address = shown.property?.address?.trim();
      owners.push({
        contactId: id,
        name: c.name,
        first: greetingName(seen, seen.phones?.find((p) => normalizePhone(p.number) === phone)),
        // A tract with no house number reads as nonsense in a text.
        address: address && /^\d+\s+\S/.test(address) ? tidyCase(address) : undefined,
        phone,
        notes: [...(phone && best ? best.notes : ["No mobile number found"]), ...(listed ? [ON_DNC] : []), ...standing(c)],
        texted: c.texted ?? (phone ? (await textsTo(ctx, organizationId, phone))[0]?.at : undefined),
      });
    }
    return { owners, leftOut };
  },
});

/** Whether this text may be opened now: asked as the owner comes up, so a number that asked to stop a minute ago is caught. */
export const check = query({
  args: { organizationId: v.id("organizations"), contactId: v.id("outreachContacts"), phone: v.string() },
  handler: async (ctx, { organizationId, contactId, phone }): Promise<{ blocked?: string }> => {
    const { user } = await requirePro(ctx, organizationId);
    const c = await ctx.db.get(contactId);
    if (!c || c.organizationId !== organizationId || !seenAs(user, c) || !phonesOf(c).includes(normalizePhone(phone) ?? "")) return { blocked: "This owner isn't here any more. Go to the next one." };
    const why = await notNow(ctx, c);
    if (why) return { blocked: { skipped: "You skipped this owner.", stopped: "They asked you to stop." }[why] };
    return {};
  },
});

/**
 * The person sent the text. It has happened, so it is always kept: what isn't recorded
 * would look unsent. A second tap within a minute gives the same record back.
 */
export const sent = mutation({
  args: { organizationId: v.id("organizations"), contactId: v.id("outreachContacts"), phone: v.string(), words: v.optional(v.string()) },
  handler: async (ctx, { organizationId, contactId, phone, words }): Promise<Id<"ownerTexts">> => {
    const { user } = await requirePro(ctx, organizationId);
    const c = await ctx.db.get(contactId);
    const normalized = normalizePhone(phone);
    if (!c || c.organizationId !== organizationId || !seenAs(user, c) || !normalized || !c.phones?.some((p) => normalizePhone(p.number) === normalized))
      fail("NOT_FOUND", "That owner isn't here any more");
    const [before] = await textsTo(ctx, organizationId, normalized);
    if (before?.contactId === contactId && Date.now() - Date.parse(before.at) < 60_000 && !words?.trim()) return before._id;
    const at = nowIso();
    await ctx.db.patch(contactId, { texted: at, updatedAt: at });
    const id = await ctx.db.insert("ownerTexts", { organizationId, contactId, phone: normalized, userId: user._id, at, outcome: "sent", ...(words?.trim() ? { words: words.trim().slice(0, 4000) } : {}) });
    // A text to someone who wrote back is the answer; a day set to call them back stands.
    await fileThread(ctx, contactId, (await threadOf(ctx, contactId))?.dueWhy === "reply" ? null : undefined);
    return id;
  },
});

/** "Sent" tapped by mistake: the owner can come up again. */
export const undoSent = mutation({
  args: { organizationId: v.id("organizations"), id: v.id("ownerTexts") },
  handler: async (ctx, { organizationId, id }) => {
    const { user } = await requirePro(ctx, organizationId);
    const row = await ctx.db.get(id);
    if (!row || row.organizationId !== organizationId || row.userId !== user._id || row.outcome !== "sent") fail("NOT_FOUND", "There is nothing to undo");
    await ctx.db.delete(id);
    const c = await ctx.db.get(row.contactId);
    if (c?.texted === row.at) await ctx.db.patch(c._id, { texted: (await textsTo(ctx, organizationId, row.phone)).find((r) => r.contactId === c._id)?.at, updatedAt: nowIso() });
    await fileThread(ctx, row.contactId);
    return null;
  },
});

/** Someone this company texted said stop: never texted or called again, by anyone. Asked for by the number the reply came from. */
export const stop = mutation({
  args: { organizationId: v.id("organizations"), phone: v.string() },
  handler: async (ctx, { organizationId, phone }): Promise<{ name: string }> => {
    const { user } = await requirePro(ctx, organizationId);
    const normalized = normalizePhone(phone);
    if (!normalized) fail("INVALID", "Enter a 10-digit phone number");
    const rows = await textsTo(ctx, organizationId, normalized);
    const c = rows[0] && (await ctx.db.get(rows[0].contactId));
    if (!rows.length) fail("NOT_FOUND", "You haven't texted that number from here. Check the number and try again.");
    await addAsked(ctx, normalized, user._id, "Asked to stop, by text");
    for (const row of rows) await ctx.db.patch(row._id, { outcome: "stop" });
    // Their number reads Do Not Call on the page too, so its Call and Text buttons go.
    if (c && c.organizationId === organizationId)
      await ctx.db.patch(c._id, { phones: c.phones?.map((p) => (normalizePhone(p.number) === normalized ? { ...p, dnc: true } : p)), updatedAt: nowIso() });
    for (const id of new Set(rows.map((r) => r.contactId))) await fileThread(ctx, id, null);
    return { name: c && seenAs(user, c) ? c.name : "" };
  },
});
