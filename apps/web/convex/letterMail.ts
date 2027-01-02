// Letters mailed for us through Thanks.io (lib/thanksio.ts): the owners picked on a list get the company's letter,
// printed in handwriting, in a stamped envelope. Nothing is ordered until the person has seen the price and a picture
// of the letter and says yes to that many letters at that price.
//
// Each owner is written down here before the order is placed, so a second tap, a retry or another list never mails them
// twice. When the answer to an order is lost we can't tell whether it went: it stays "unsure" and is never sent again.
//
// One Thanks.io account serves the deployment (THANKS_IO_API_KEY), so this is for Webb Leads staff.
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, query, type ActionCtx, type QueryCtx } from "./_generated/server";
import { fail, isStaff, nowIso, requireMember } from "./lib/access";
import type { Buying } from "./lib/fillIns";
import { cityOf, mailKey, ownerKey } from "./lib/outreach";
import { heldBack, kindOf, letterProblem } from "./lib/sellerLetter";
import { isCancelled, letterService, mailerFor, mailProblem, ThanksError, type Mailer, type Style } from "./lib/thanksio";
import { contactForList, matchingLandParcel, requireList, requirePro } from "./outreach";
import { mailingLetter } from "./schema";

/** The most letters one order takes. */
export const ORDER_MAX = 500;
/** How many owners one read covers. */
const PAGE = 50;
/** An order still "placing" after this long lost its answer. */
const LOST_AFTER = 15 * 60_000;

const connected = () => Boolean(process.env.THANKS_IO_API_KEY?.trim());
const listArgs = { organizationId: v.id("organizations"), listId: v.id("outreachLists") };
const contactIds = v.array(v.id("outreachContacts"));
/** One person at one address, however many lists they're on. */
const keyOf = (c: { name: string; mailing: Doc<"outreachContacts">["mailing"] }) => `${ownerKey(c.name)}|${mailKey(c.mailing) ?? ""}`;
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });

async function may(ctx: QueryCtx, organizationId: Id<"organizations">) {
  await requirePro(ctx, organizationId);
  const { user } = await requireMember(ctx, organizationId, "admin");
  if (!isStaff(user)) fail("FORBIDDEN", "Mailing letters is only switched on for Webb Leads staff so far");
  return user;
}

const mailedBefore = async (ctx: QueryCtx, organizationId: Id<"organizations">, contactId: Id<"outreachContacts">, key?: string) =>
  (await ctx.db.query("letterMails").withIndex("by_contact", (q) => q.eq("contactId", contactId)).filter((q) => q.eq(q.field("organizationId"), organizationId)).first()) ??
  (key ? await ctx.db.query("letterMails").withIndex("by_organization_and_key", (q) => q.eq("organizationId", organizationId).eq("key", key)).first() : null);

const mailedWhy = (m: Doc<"letterMails">) => `already mailed on ${dayOf(m.at)}${m.problem ? ` (${m.problem})` : ""}`;

/** For the letter sheet: whether letters can be mailed for us, and the latest orders. */
export const status = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { user } = await requireMember(ctx, organizationId);
    if (!isStaff(user)) return { allowed: false, connected: false, orders: [] };
    const orders = await ctx.db.query("letterOrders").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).order("desc").take(10);
    return {
      allowed: true,
      connected: connected(),
      orders: orders.map((o) => ({ id: o._id, at: o.at, count: o.count, cents: o.cents, state: o.state, status: o.status, problems: o.problems ?? 0 })),
    };
  },
});

/** Which of these owners have been mailed a letter, and when. */
export const mailed = query({
  args: { organizationId: v.id("organizations"), contactIds },
  handler: async (ctx, { organizationId, contactIds }) => {
    const { user } = await requireMember(ctx, organizationId);
    if (!isStaff(user)) return [];
    const rows = await Promise.all(contactIds.slice(0, 500).map(async (id) => ({ id, had: await mailedBefore(ctx, organizationId, id) })));
    return rows.flatMap(({ id, had }) => (had ? [{ owner: id, why: mailedWhy(had) }] : []));
  },
});

export const gate = internalQuery({
  args: { organizationId: v.id("organizations"), listId: v.optional(v.id("outreachLists")) },
  handler: async (ctx, { organizationId, listId }): Promise<{ userId: Id<"users">; city: string }> => {
    const user = await may(ctx, organizationId);
    if (!connected()) fail("INVALID", "Thanks.io isn't connected yet");
    const list = listId && (await requireList(ctx, organizationId, listId));
    return { userId: user._id, city: cityOf(list?.definition.county) };
  },
});

type Owner = { contactId: Id<"outreachContacts">; key: string; kind: Buying; name: string; company?: string; kinds: string[]; person?: { name: string }; mailing: Doc<"outreachContacts">["mailing"]; property?: { address: string; useCode: string }; status: string; why: string };
type Skip = { why: string; name: string };

/** Of these owners, who can be written to as the list has them today, and why not the rest. */
export const planPage = internalQuery({
  args: { ...listArgs, contactIds },
  handler: async (ctx, { organizationId, listId, contactIds }): Promise<{ owners: Owner[]; skipped: Skip[] }> => {
    await may(ctx, organizationId);
    const list = await requireList(ctx, organizationId, listId);
    const { who, wholesale } = list.definition;
    if (who !== "land" && who !== "wholesale") fail("INVALID", "Letters go to the owners on a land or wholesale list");
    const asked: Buying = who === "land" || wholesale === "tax_land" ? "land" : "house";
    const owners: Owner[] = [];
    const skipped: Skip[] = [];
    for (const contactId of contactIds) {
      const saved = await ctx.db.get(contactId);
      if (!saved || saved.organizationId !== organizationId) continue;
      const c = await contactForList(ctx, saved, list);
      const off = !c || (who === "land" && !(await matchingLandParcel(ctx, c, list)));
      const before = c && (await mailedBefore(ctx, organizationId, contactId, keyOf(c)));
      const why = off ? "no longer on this list" : heldBack(c!) ?? (before ? mailedWhy(before) : undefined);
      if (why) skipped.push({ why, name: saved.name });
      else {
        const { name, company, kinds, mailing, status, why: reason } = c!;
        const person = c!.person && { name: c!.person.name };
        const property = c!.property && { address: c!.property.address, useCode: c!.property.useCode };
        owners.push({ contactId, key: keyOf(c!), kind: kindOf(c!, asked), name, company, kinds, person, mailing, property, status, why: reason });
      }
    }
    return { owners, skipped };
  },
});

const letterArgs = { ...listArgs, contactIds, letter: mailingLetter, style: v.number() };
type Ask = { organizationId: Id<"organizations">; listId: Id<"outreachLists">; contactIds: Id<"outreachContacts">[]; letter: Infer<typeof mailingLetter>; style: number };
type Part = { kind: Buying; owners: Owner[]; mailer: Mailer };

/** The first `limit` of these owners who can be written to, as one order for houses and one for land. */
async function plan(ctx: ActionCtx, a: Ask, limit: number, city: string) {
  const picked: Owner[] = [];
  const skipped: Skip[] = [];
  const seen = new Set<string>();
  const ids = [...new Set(a.contactIds)];
  for (let i = 0; i < ids.length && picked.length < limit; i += PAGE) {
    const page: { owners: Owner[]; skipped: Skip[] } = await ctx.runQuery(internal.letterMail.planPage, { organizationId: a.organizationId, listId: a.listId, contactIds: ids.slice(i, i + PAGE) });
    skipped.push(...page.skipped);
    for (const o of page.owners) {
      if (seen.has(o.key)) skipped.push({ why: "the same person at the same address", name: o.name });
      else if (picked.length < limit) {
        seen.add(o.key);
        picked.push(o);
      }
    }
  }
  const kinds = (["house", "land"] as const).filter((k) => picked.some((o) => o.kind === k));
  const problem = letterProblem(a.letter, kinds) ?? mailProblem(a.letter, kinds);
  if (problem) fail("INVALID", problem);
  const parts: Part[] = kinds.map((kind) => {
    const owners = picked.filter((o) => o.kind === kind);
    return { kind, owners, mailer: mailerFor(a.letter, kind, owners, city, a.style) };
  });
  return { picked, skipped, parts };
}

/** Thanks.io's own words for what went wrong, as something a person can read. */
async function asked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof ThanksError) fail("INVALID", `${e.message}. Nothing was ordered.`);
    throw e;
  }
}

async function price(parts: Part[]) {
  const each = [];
  for (const p of parts) {
    const e = await letterService().estimate(p.mailer);
    if (e.count !== p.owners.length) fail("INVALID", `Thanks.io priced ${e.count} letters instead of ${p.owners.length}. Nothing was ordered.`);
    each.push(e);
  }
  const cents = each.reduce((n, e) => n + e.cents, 0);
  const balanceCents = Math.min(...each.map((e) => e.balanceCents));
  return { cents, balanceCents, covered: each.every((e) => e.covered) && cents <= balanceCents, test: each.some((e) => e.test), each };
}

/** The handwritings to choose from. */
export const styles = action({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<Style[]> => {
    await ctx.runQuery(internal.letterMail.gate, { organizationId });
    return await asked(() => letterService().styles());
  },
});

/** What mailing the next `limit` of these owners costs, and a picture of the first letter. Orders nothing. */
export const quote = action({
  args: { ...letterArgs, limit: v.number() },
  handler: async (ctx, { limit, ...a }): Promise<{ contactIds: Id<"outreachContacts">[]; cents: number; balanceCents: number; covered: boolean; test: boolean; previews: string[]; skipped: Skip[] }> => {
    const { city }: { city: string } = await ctx.runQuery(internal.letterMail.gate, { organizationId: a.organizationId, listId: a.listId });
    const { picked, skipped, parts } = await plan(ctx, { ...a, contactIds: a.contactIds.slice(0, 5000) }, Math.max(1, Math.min(ORDER_MAX, Math.floor(limit))), city);
    if (!picked.length) fail("INVALID", "Nobody here is left to write to.");
    return await asked(async () => {
      const { cents, balanceCents, covered, test } = await price(parts);
      const previews = (await Promise.all(parts.map((p) => letterService().preview(p.mailer)))).flat();
      if (!previews.length) fail("INVALID", "Thanks.io didn't send back a picture of the letter. Try again in a minute.");
      return { contactIds: picked.map((o) => o.contactId), cents, balanceCents, covered, test, previews, skipped };
    });
  },
});

/** Writes the owners down as mailed before anything is ordered. Nobody is on two orders. */
export const reserve = internalMutation({
  args: { organizationId: v.id("organizations"), userId: v.id("users"), parts: v.array(v.object({ cents: v.number(), owners: v.array(v.object({ contactId: v.id("outreachContacts"), key: v.string() })) })) },
  handler: async (ctx, { organizationId, userId, parts }): Promise<Id<"letterOrders">[]> => {
    await may(ctx, organizationId);
    const at = nowIso();
    const orders: Id<"letterOrders">[] = [];
    for (const p of parts) {
      const orderId = await ctx.db.insert("letterOrders", { organizationId, userId, at, count: p.owners.length, cents: p.cents, state: "placing" });
      orders.push(orderId);
      for (const { contactId, key } of p.owners) {
        const c = await ctx.db.get(contactId);
        // The list was checked a moment ago. What can have changed since is the person: a no, an opt-out, another order.
        if (!c || c.organizationId !== organizationId || heldBack({ ...c, why: "", property: { address: "", useCode: "" } }) || keyOf(c) !== key || (await mailedBefore(ctx, organizationId, contactId, key))) fail("INVALID", "An owner changed or was just mailed. Check the price again.");
        await ctx.db.insert("letterMails", { organizationId, contactId, key, orderId, at });
      }
    }
    return orders;
  },
});

const orderState = v.union(v.literal("placed"), v.literal("unsure"), v.literal("cancelled"), v.literal("refused"));
/** How an order stands. One that was cancelled or refused mailed nobody, so its owners can be written to again. */
export const settle = internalMutation({
  args: {
    orderId: v.id("letterOrders"), state: orderState, status: v.optional(v.string()), serviceId: v.optional(v.number()), cents: v.optional(v.number()),
    problems: v.optional(v.array(v.object({ key: v.string(), why: v.string() }))),
  },
  handler: async (ctx, { orderId, state, problems, ...change }) => {
    const order = await ctx.db.get(orderId);
    if (!order || order.state === "cancelled" || order.state === "refused") return;
    await ctx.db.patch(orderId, { state, ...change, ...(problems ? { problems: problems.length } : {}) });
    const mails = await ctx.db.query("letterMails").withIndex("by_order", (q) => q.eq("orderId", orderId)).collect();
    if (state === "cancelled" || state === "refused") for (const m of mails) await ctx.db.delete(m._id);
    else for (const p of problems ?? []) {
      for (const m of mails) if (m.key === p.key && m.problem !== p.why) await ctx.db.patch(m._id, { problem: p.why.slice(0, 200) });
    }
    if (order.state !== state || problems?.length) await ctx.scheduler.runAfter(0, internal.conversations.file, { contactIds: mails.map((m) => m.contactId) });
  },
});

/**
 * Orders the letters a quote priced. It goes only to exactly the owners quoted, at exactly the price quoted, with the
 * money already in the account.
 */
export const order = action({
  args: { ...letterArgs, cents: v.number() },
  handler: async (ctx, { cents, ...a }): Promise<{ mailed: number; test: boolean; problem?: string }> => {
    const { userId, city }: { userId: Id<"users">; city: string } = await ctx.runQuery(internal.letterMail.gate, { organizationId: a.organizationId, listId: a.listId });
    if (!a.contactIds.length || a.contactIds.length > ORDER_MAX) fail("INVALID", `One order takes 1 to ${ORDER_MAX} letters.`);
    const { picked, parts } = await plan(ctx, a, ORDER_MAX, city);
    if (picked.length !== a.contactIds.length) fail("INVALID", "An owner changed or was just mailed. Check the price again.");
    const now = await asked(() => price(parts));
    if (now.cents !== cents) fail("INVALID", "The price changed. Check it again.");
    if (!now.covered) fail("INVALID", "There isn't enough money in the Thanks.io account. Add some there, then try again.");
    const ids: Id<"letterOrders">[] = await ctx.runMutation(internal.letterMail.reserve, {
      organizationId: a.organizationId, userId,
      parts: parts.map((p, i) => ({ cents: now.each[i].cents, owners: p.owners.map(({ contactId, key }) => ({ contactId, key })) })),
    });
    let mailed = 0;
    const problems: string[] = [];
    for (const [i, p] of parts.entries()) {
      const orderId = ids[i];
      try {
        const made = await letterService().send({ ...p.mailer, metadata: { letter_order: orderId } });
        // Thanks.io's test mode takes an order and cancels it at once.
        const state = isCancelled(made.status) ? ("cancelled" as const) : ("placed" as const);
        await ctx.runMutation(internal.letterMail.settle, { orderId, state, status: made.status, serviceId: made.id, cents: made.cents });
        mailed += p.owners.length;
      } catch (e) {
        const refused = e instanceof ThanksError && e.refused;
        await ctx.runMutation(internal.letterMail.settle, { orderId, state: refused ? "refused" : "unsure" });
        problems.push(
          !refused ? `Thanks.io didn't confirm ${p.owners.length} of the letters. They may have gone, so they won't be sent again. Tap Check on the order.`
          : e.status === 409 ? `The same order was placed under 2 minutes ago, so ${p.owners.length} weren't ordered. Wait 2 minutes and try again.`
          : `${e.message}. ${p.owners.length} weren't ordered.`,
        );
      }
    }
    return { mailed, test: now.test, ...(problems.length ? { problem: problems.join(" ") } : {}) };
  },
});

export const orderFor = internalQuery({
  args: { organizationId: v.id("organizations"), orderId: v.id("letterOrders") },
  handler: async (ctx, { organizationId, orderId }): Promise<Doc<"letterOrders">> => {
    await may(ctx, organizationId);
    const order = await ctx.db.get(orderId);
    if (!order || order.organizationId !== organizationId) fail("NOT_FOUND", "That order isn't here");
    return order!;
  },
});

const orderArgs = { organizationId: v.id("organizations"), orderId: v.id("letterOrders") };

/** Asks Thanks.io how an order is getting on. */
export const refresh = action({
  args: orderArgs,
  handler: async (ctx, a): Promise<{ problem?: string }> => {
    const order: Doc<"letterOrders"> = await ctx.runQuery(internal.letterMail.orderFor, a);
    if (order.state === "cancelled" || order.state === "refused") return {};
    const settle = (change: { state: "placed" | "unsure" | "cancelled"; status?: string; serviceId?: number; cents?: number; problems?: Array<{ key: string; why: string }> }) =>
      ctx.runMutation(internal.letterMail.settle, { orderId: a.orderId, ...change });
    try {
      let id = order.serviceId;
      if (id === undefined) {
        if (order.state === "placing" && Date.now() - Date.parse(order.at) < LOST_AFTER) return { problem: "It's still being ordered. Check again in a few minutes." };
        const found = await letterService().find(a.orderId);
        if (!found) {
          await settle({ state: "unsure" });
          return { problem: "Thanks.io doesn't show this order. Look in your Thanks.io account before writing to these owners again." };
        }
        id = found.id;
      }
      const t = await letterService().track(id);
      const problems = t.problems.map((p) => ({ key: keyOf({ name: p.name, mailing: { address: p.address, zip: p.postal } }), why: p.why }));
      await settle({ state: isCancelled(t.status) ? "cancelled" : "placed", status: t.status, serviceId: id, cents: t.cents, problems });
      return {};
    } catch (e) {
      if (e instanceof ThanksError) return { problem: `${e.message}. Try again in a minute.` };
      throw e;
    }
  },
});

/** Stops an order that hasn't gone to print. Its owners can be written to again. */
export const cancel = action({
  args: orderArgs,
  handler: async (ctx, a): Promise<{ cancelled: boolean; problem?: string }> => {
    const order: Doc<"letterOrders"> = await ctx.runQuery(internal.letterMail.orderFor, a);
    if (order.state === "cancelled") return { cancelled: true };
    if (order.serviceId === undefined) return { cancelled: false, problem: "Thanks.io hasn't confirmed this order. Tap Check first." };
    try {
      const done = await letterService().cancel(order.serviceId);
      if (!done.cancelled) return { cancelled: false, problem: "It's too late to cancel: the letters have gone to print." };
      await ctx.runMutation(internal.letterMail.settle, { orderId: a.orderId, state: "cancelled", status: done.status });
      return { cancelled: true };
    } catch (e) {
      if (e instanceof ThanksError) return { cancelled: false, problem: `${e.message}. It may not be cancelled: tap Check.` };
      throw e;
    }
  },
});
