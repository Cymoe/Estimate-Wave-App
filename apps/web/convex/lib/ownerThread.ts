// What has passed between a company and one Outreach owner, whichever way it went: read from where each channel keeps
// its own record, so nothing is kept twice. `fileThread` keeps the one row per owner the Conversations page lists by.
// Its own file, free of the channels' files, so each of them can call it.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { PROSPECT_OUTCOME_LABEL } from "./prospects";

export type Moment = {
  id: string;
  at: string;
  kind: "email" | "reply" | "text" | "text_in" | "call" | "letter" | "note";
  /** What happened, in a few words. */
  what: string;
  /** What was written or said. */
  words?: string;
  /** Typed in by hand here, so it can be taken out again. */
  log?: Id<"ownerLog">;
  /** A text marked sent, which whoever marked it can take back. */
  text?: { id: Id<"ownerTexts">; by: Id<"users"> };
  /** Notes on Webb Leads' own sales calls: staff only. */
  staffWords?: string;
};
export type Due = { at: string; why: "reply" | "callback" };

export const CALL_WORDS = { answered: "Called, they answered", voicemail: "Called, left a voicemail", no_answer: "Called, no answer" } as const;
/** The most of each kind read for one owner. */
const EACH = 100;

/** Everything that has happened with an owner, the latest first. */
export async function momentsOf(ctx: QueryCtx | MutationCtx, c: Doc<"outreachContacts">): Promise<Moment[]> {
  const of = <T extends "outreachEmails" | "sendLeads" | "ownerTexts" | "letterMails" | "ownerLog">(table: T) =>
    ctx.db.query(table).withIndex("by_contact" as never, (q) => (q as unknown as { eq: (f: string, v: string) => never }).eq("contactId", c._id)).order("desc").take(EACH) as Promise<Doc<T>[]>;
  const [emails, tool, texts, letters, log, business] = await Promise.all([
    of("outreachEmails"), of("sendLeads"), of("ownerTexts"), of("letterMails"), of("ownerLog"),
    ctx.db.query("prospects").withIndex("by_contact", (q) => q.eq("contactId", c._id)).first(),
  ]);
  const out: Moment[] = [];
  for (const e of emails)
    if (e.status === "sent" && e.sentAt) out.push({ id: e._id, at: e.sentAt, kind: "email", what: e.sample ? "Sample email, not really sent" : e.step ? `Follow-up email ${e.step}` : "Email", words: `${e.subject}\n\n${e.body}` });
  for (const t of tool) {
    if (!t.sent && t.state !== "bounced") continue;
    const campaign = await ctx.db.query("sendCampaigns").withIndex("by_campaign", (q) => q.eq("campaignId", t.campaignId)).first();
    const sent = `${t.sent ?? 0} ${t.sent === 1 ? "email" : "emails"} from ${campaign?.name ?? "your campaign"}`;
    // Written here, so what the last one said is known.
    const last = t.batchId && t.sent ? emails.find((e) => e.campaignId === t.batchId && e.status === "handed" && e.step === t.sent! - 1) : undefined;
    out.push({ id: t._id, at: t.at, kind: "email", ...(last ? { words: `${last.subject}\n\n${last.body}` } : {}), what: t.state === "bounced" ? "Email bounced: that address doesn’t work" : t.state === "unsubscribed" ? `${sent}, then they unsubscribed` : sent });
  }
  for (const t of texts) out.push({ id: t._id, at: t.at, kind: "text", what: t.outcome === "stop" ? "Text. They asked you to stop" : "Text", words: t.words, ...(t.outcome === "sent" ? { text: { id: t._id, by: t.userId } } : {}) });
  for (const l of letters) {
    const order = await ctx.db.get(l.orderId);
    if (order?.state === "placed" || order?.state === "unsure") out.push({ id: l._id, at: l.at, kind: "letter", what: l.problem ? "Letter couldn’t be delivered" : order.state === "unsure" ? "Letter, not confirmed" : "Letter", words: l.problem });
  }
  for (const l of log) {
    const what = l.kind === "call" ? CALL_WORDS[l.outcome ?? "answered"] : { reply: "They replied by email", text_in: "They texted", note: "Note" }[l.kind];
    out.push({ id: l._id, at: l.at, kind: l.kind, what: l.stop ? `${what}. They asked you to stop` : what, words: l.words, ...(l.kind === "reply" && !l.userId ? {} : { log: l._id }) });
  }
  if (business)
    for (const p of await ctx.db.query("prospectCalls").withIndex("by_prospect", (q) => q.eq("prospectId", business._id)).order("desc").take(EACH))
      out.push({ id: p._id, at: p.at, kind: "call", what: `Called: ${PROSPECT_OUTCOME_LABEL[p.outcome].toLowerCase()}`, staffWords: p.note });
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

export const threadOf = (ctx: QueryCtx | MutationCtx, contactId: Id<"outreachContacts">) =>
  ctx.db.query("ownerThreads").withIndex("by_contact", (q) => q.eq("contactId", contactId)).first();

/**
 * Brings an owner's row up to date after something happened with them. `due` is when they next need attention; null is
 * never, and left out it stays as it was. An owner nothing has happened with has no row.
 */
export async function fileThread(ctx: MutationCtx, contactId: Id<"outreachContacts">, due?: Due | null) {
  const c = await ctx.db.get(contactId);
  const row = await threadOf(ctx, contactId);
  const last = c && (await momentsOf(ctx, c))[0];
  if (!c || !last) {
    if (row) await ctx.db.delete(row._id);
    return;
  }
  const said = last.words?.replace(/\s+/g, " ").trim();
  const now = {
    organizationId: c.organizationId, contactId, lastAt: last.at, lastKind: last.kind, line: (said && last.kind !== "email" ? `${last.what}: ${said}` : last.what).slice(0, 160),
    ...(due === undefined ? { dueAt: row?.dueAt, dueWhy: row?.dueWhy } : { dueAt: due?.at, dueWhy: due?.why }),
  };
  if (row) await ctx.db.patch(row._id, now);
  else await ctx.db.insert("ownerThreads", now);
}

/** Their reply, kept word for word, and waiting for an answer. */
export async function logReply(ctx: MutationCtx, c: Doc<"outreachContacts">, words: string, at: string) {
  await ctx.db.insert("ownerLog", { organizationId: c.organizationId, contactId: c._id, kind: "reply", words: words.slice(0, 4000), at });
  await fileThread(ctx, c._id, { at, why: "reply" });
}

/** An owner taken out of Outreach takes what was typed in about them along. */
export async function forgetThread(ctx: MutationCtx, contactId: Id<"outreachContacts">) {
  const row = await threadOf(ctx, contactId);
  if (row) await ctx.db.delete(row._id);
  for (const l of await ctx.db.query("ownerLog").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect()) await ctx.db.delete(l._id);
}
