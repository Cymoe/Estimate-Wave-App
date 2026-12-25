// Texting Outreach owners one at a time from a person's own phone. Nothing here sends a text: the page opens Messages
// with it written, and the person sends it and says what happened. This decides who may be texted and keeps the record,
// so nobody is texted twice and someone who says stop never is again.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { addAsked, listsState, onDoNotCall } from "./calls";
import { fail, nowIso } from "./lib/access";
import { tidyCase } from "./lib/addressCase";
import { callingHours, centralMidnight } from "./lib/calls";
import { normalizePhone } from "./lib/intake";
import { greetingName, leaveAlone, TEXT_BODY, textNumber, textProblem } from "./lib/ownerText";
import { seenAs } from "./lib/ownersSeen";
import { cellsOf, contactForList, requireList, requirePro } from "./outreach";

type Ctx = QueryCtx | MutationCtx;
/** The most owners asked about at once. */
export const TEXT_PAGE = 200;
/** Texts a company sends in a day: a personal phone sending more starts to look like a blast to the carrier. */
export const TEXTS_A_DAY = 50;

const textsTo = (ctx: Ctx, organizationId: Id<"organizations">, phone: string) =>
  ctx.db.query("ownerTexts").withIndex("by_organization_and_phone", (q) => q.eq("organizationId", organizationId).eq("phone", phone)).first();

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
    if (c && seenAs(user, c)) out.push({ phone: r.phone, name: c.name, at: r.at });
  }
  return out;
}

const savedTemplate = (ctx: Ctx, organizationId: Id<"organizations">) =>
  ctx.db.query("textTemplates").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).unique();

/** Worked elsewhere or asked for no more: not someone to text now. */
const setAside = (c: Doc<"outreachContacts">) => Boolean(c.leadId) || Boolean(c.clientId) || ["skip", "lead", "not_interested"].includes(c.status) || leaveAlone(c) || c.email?.state === "opted_out" || c.email?.state === "replied";

/** The company's message (the starting one until it's saved), today's count, and whether it's a time to text. */
export const status = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { user } = await requirePro(ctx, organizationId);
    const saved = await savedTemplate(ctx, organizationId);
    const hours = callingHours();
    return {
      template: saved ? { sender: saved.sender, body: saved.body } : { sender: user.name?.trim().split(/\s+/)[0] ?? "", body: TEXT_BODY },
      saved: Boolean(saved),
      sentToday: await sentToday(ctx, organizationId),
      perDay: TEXTS_A_DAY,
      // The latest texts, to mark who wrote back asking for no more.
      recent: await recent(ctx, organizationId, user),
      closed: hours.open ? undefined : hours.reason?.replace("Calls are allowed", "You can text"),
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

/** Of these owners, the ones who can be texted, in the order asked, and how many of the rest were left out and why. */
export const next = query({
  args: { organizationId: v.id("organizations"), contactIds: v.array(v.id("outreachContacts")), listId: v.optional(v.id("outreachLists")) },
  handler: async (ctx, { organizationId, contactIds, listId }) => {
    const { user } = await requirePro(ctx, organizationId);
    if (contactIds.length > TEXT_PAGE) fail("INVALID", "Too many owners at once");
    const list = listId ? await requireList(ctx, organizationId, listId) : null;
    const lists = await listsState(ctx);
    const leftOut = { number: 0, blocked: 0, texted: 0, aside: 0 };
    const owners: Array<{ contactId: Id<"outreachContacts">; name: string; first: string; address?: string; phone: string }> = [];
    for (const id of new Set(contactIds)) {
      const c = await ctx.db.get(id);
      const seen = c && seenAs(user, c);
      if (!c || !seen || c.organizationId !== organizationId) continue;
      if (setAside(c)) {
        leftOut.aside++;
        continue;
      }
      const t = textNumber({ phones: c.phones ?? [], enrichment: { phone: cellsOf(c).phone } });
      const phone = "phone" in t ? normalizePhone(t.phone) : undefined;
      if (!phone) {
        leftOut["leftOut" in t && t.leftOut === "flagged" ? "blocked" : "number"]++;
        continue;
      }
      if (await onDoNotCall(ctx, phone, lists)) {
        leftOut.blocked++;
        continue;
      }
      // One text a number, however many owners share it (a couple, a person and their LLC).
      if (owners.some((o) => o.phone === phone) || (await textsTo(ctx, organizationId, phone))) {
        leftOut.texted++;
        continue;
      }
      // The property the open list picked them for.
      const shown = list ? await contactForList(ctx, c, list) : c;
      if (!shown) continue;
      const address = shown.property?.address?.trim();
      owners.push({
        contactId: id,
        name: c.name,
        first: greetingName(seen, seen.phones?.find((p) => normalizePhone(p.number) === phone)),
        // A tract with no house number reads as nonsense in a text.
        address: address && /^\d+\s+\S/.test(address) ? tidyCase(address) : undefined,
        phone,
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
    if (!c || c.organizationId !== organizationId || !seenAs(user, c) || setAside(c)) return { blocked: "Skip this one. They were taken off the line since you opened it." };
    const normalized = normalizePhone(phone);
    if (!normalized || (await onDoNotCall(ctx, normalized, await listsState(ctx)))) return { blocked: "This number is on a Do Not Call list." };
    if (await textsTo(ctx, organizationId, normalized)) return { blocked: "This number was texted already." };
    if ((await sentToday(ctx, organizationId)) >= TEXTS_A_DAY) return { blocked: `That's ${TEXTS_A_DAY} texts today. Pick it up again tomorrow.` };
    const hours = callingHours();
    return hours.open ? {} : { blocked: hours.reason?.replace("Calls are allowed", "You can text") };
  },
});

/**
 * The person sent the text. It has happened, so it is always kept, past the day's limit or not: what isn't recorded
 * would be sent again. Once a number: a second tap gives the same record back.
 */
export const sent = mutation({
  args: { organizationId: v.id("organizations"), contactId: v.id("outreachContacts"), phone: v.string() },
  handler: async (ctx, { organizationId, contactId, phone }): Promise<Id<"ownerTexts">> => {
    const { user } = await requirePro(ctx, organizationId);
    const c = await ctx.db.get(contactId);
    const normalized = normalizePhone(phone);
    if (!c || c.organizationId !== organizationId || !seenAs(user, c) || !normalized || !c.phones?.some((p) => normalizePhone(p.number) === normalized))
      fail("NOT_FOUND", "That owner isn't here any more");
    const before = await textsTo(ctx, organizationId, normalized);
    if (before) return before._id;
    const at = nowIso();
    await ctx.db.patch(contactId, { texted: at, updatedAt: at });
    return await ctx.db.insert("ownerTexts", { organizationId, contactId, phone: normalized, userId: user._id, at, outcome: "sent" });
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
    if (c?.texted === row.at) await ctx.db.patch(c._id, { texted: undefined, updatedAt: nowIso() });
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
    const row = await textsTo(ctx, organizationId, normalized);
    const c = row && (await ctx.db.get(row.contactId));
    if (!row) fail("NOT_FOUND", "You haven't texted that number from here. Check the number and try again.");
    await addAsked(ctx, normalized, user._id, "Asked to stop, by text");
    await ctx.db.patch(row._id, { outcome: "stop" });
    // Their number reads Do Not Call on the page too, so its Call and Text buttons go.
    if (c && c.organizationId === organizationId)
      await ctx.db.patch(c._id, { phones: c.phones?.map((p) => (normalizePhone(p.number) === normalized ? { ...p, dnc: true } : p)), updatedAt: nowIso() });
    return { name: c && seenAs(user, c) ? c.name : "" };
  },
});
