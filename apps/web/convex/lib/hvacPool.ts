import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { listsState } from "../calls";
import { callRestriction, callsOf, linkedBusiness, missesIn } from "../prospects";
import { MAX_TRIES } from "./calls";
import { normalizePhone } from "./intake";
import { searchable } from "./prospects";
import { smartName } from "./smartImport";

type Office = Doc<"prospects">;
type Lists = Awaited<ReturnType<typeof listsState>>;
export const HVAC = "commercial hvac";
export const officeKey = (p: Pick<Office, "company">) =>
  smartName(searchable(p.company)).replace(/ (?:company|corporation|limited)$/, "").replace(/\band\b/g, "").replace(/ /g, "") || p.company.trim().toLowerCase();

export function todayPlan(ctx: QueryCtx, organizationId: Id<"organizations">, date: string) {
  return ctx.db.query("webbSalesDays")
    .withIndex("by_day", q => q.eq("organizationId", organizationId).eq("date", date)).unique();
}

export async function checkOffice(ctx: QueryCtx, p: Office, lists: Lists, now: number) {
  const contact = await linkedBusiness(ctx, p);
  let reason = await callRestriction(ctx, p.phone, p, lists, contact);
  if (!reason && (p.status === "not_interested" || contact?.status === "not_interested" || contact?.email?.state === "opted_out"))
    reason = "This company declined or opted out.";
  if (!reason && !contact?.phones?.some(line => normalizePhone(line.number) === p.phone))
    reason = "This number is no longer on the company record.";
  if (!reason) {
    let listed = false;
    for (const id of contact?.listIds ?? []) {
      const list = await ctx.db.get(id);
      if (list?.organizationId !== p.organizationId || list.prospectTrade !== p.trade || list.archivedAt || list.removing) continue;
      const member = await ctx.db.query("outreachMembers")
        .withIndex("by_list_contact", q => q.eq("listId", id).eq("contactId", contact!._id)).first();
      if (member?.organizationId === p.organizationId) {
        listed = true;
        break;
      }
    }
    if (!listed) reason = "This office is no longer on its Outreach list.";
  }
  if (!reason && p.lastCalledAt && missesIn(await callsOf(ctx, p._id, MAX_TRIES), now) >= MAX_TRIES)
    reason = "This number has reached the unanswered call limit.";
  return { contact, reason };
}

// Both the five and the refill gate use this same eligible inventory. Index order
// keeps older companies ahead of new imports. An interrupted scan never authorizes a refill.
export async function uncontacted(ctx: QueryCtx, organizationId: Id<"organizations">,
  limit: number, lists: Lists, exclude = new Set<string>()) {
  const now = Date.now();
  const result: Office[] = [];
  const names = new Set(exclude);
  const phones = new Set<string>();
  const candidates = ctx.db.query("prospects").withIndex("by_trade_first_call", q =>
    q.eq("organizationId", organizationId).eq("trade", HVAC).eq("status", "to_call").eq("lastCalledAt", undefined));
  for await (const p of candidates) {
    if (p.webbDealId || p.lastOutcome || p.place > now || names.has(officeKey(p)) || phones.has(p.phone)) continue;
    const { contact, reason } = await checkOffice(ctx, p, lists, now);
    if (reason || !contact || contact.status !== "new" || contact.touches?.length || contact.leadId) continue;
    if ((await callsOf(ctx, p._id, 1)).length) continue;
    result.push(p);
    names.add(officeKey(p));
    phones.add(p.phone);
    if (result.length >= limit) break;
  }
  return result;
}

// 50 means at least 50. Never estimate remaining stock from a partial roster.
export async function remainingHvac(ctx: QueryCtx, organizationId: Id<"organizations">): Promise<number> {
  return (await uncontacted(ctx, organizationId, 50, await listsState(ctx))).length;
}
