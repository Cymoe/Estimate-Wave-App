// Read-through projection only. The caller has authorized this account and
// contact. Never join on a recipient address, a matching name or a phone alone.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { listsState } from "../calls";
import { requireStaff } from "./access";
import { normalizePhone } from "./intake";
import { PROSPECT_OUTCOME_LABEL } from "./prospects";

export type HistoryEvent = {
  id: string;
  channel: "call" | "text" | "email" | "note";
  direction: "in" | "out" | "internal";
  at: string;
  status: string;
  body: string;
  subject?: string;
  draft?: boolean;
};

const MAX_PER_SOURCE = 20;
const MAX_ADDRESSES = 12;
const MAX_BODY = 8000;
const limited = (v: string, n: number) => (v.length > n ? v.slice(0, n) + "…" : v);
type Contact = Doc<"outreachContacts">;

// ownerTexts.stop patches old rows, retaining their original timestamps.
// Those are text log dates, never the time or wording of a customer's STOP.
async function suppressed(ctx: QueryCtx, contact: Contact, addresses: Set<string>) {
  const numbers = new Set<string>();
  for (const entry of contact.phones ?? []) {
    if (entry.dnc || entry.litigator || entry.unchecked || entry.marked) return true;
    const phone = normalizePhone(entry.number);
    if (phone) numbers.add(phone);
  }
  if (/^business:\d{10}$/.test(contact.key)) numbers.add(contact.key.slice(9));
  for (const entry of contact.emails ?? []) {
    if (entry.marked) return true;
    addresses.add(entry.email.trim().toLowerCase());
  }
  // An unusually large set requires review, never infer the other entries are clean.
  if (numbers.size > MAX_ADDRESSES || addresses.size > MAX_ADDRESSES) return true;
  if (numbers.size) {
    const uploads = await listsState(ctx);
    for (const phone of numbers) {
      const rows = await ctx.db
        .query("doNotCall")
        .withIndex("by_phone", (q) => q.eq("phone", phone))
        .take(MAX_PER_SOURCE + 1);
      if (
        rows.length > MAX_PER_SOURCE ||
        rows.some((r) => r.list === "asked" || (r.batchId && uploads.some((u) => u.list === r.list && u.batchId === r.batchId)))
      )
        return true;
    }
  }
  for (const email of addresses) {
    if (
      await ctx.db
        .query("emailOptOuts")
        .withIndex("by_organization_and_email", (q) => q.eq("organizationId", contact.organizationId).eq("email", email))
        .first()
    )
      return true;
  }
  return false;
}

export async function historicalEvents(
  ctx: QueryCtx,
  contact: Contact,
): Promise<{
  events: HistoryEvent[];
  restricted: boolean;
  truncated: boolean;
}> {
  const { _id: id, organizationId: org } = contact;
  const events: HistoryEvent[] = [];
  const addresses = new Set<string>();
  let restricted = ["skip", "not_interested"].includes(contact.status) || contact.email?.state === "opted_out";
  let truncated = false;
  function recent<T>(rows: T[]) {
    truncated ||= rows.length > MAX_PER_SOURCE;
    return rows.slice(0, MAX_PER_SOURCE);
  }
  function add(event: HistoryEvent) {
    if (!Number.isFinite(Date.parse(event.at))) {
      truncated = true;
      return;
    }
    truncated ||= event.body.length > MAX_BODY;
    events.push({ ...event, body: limited(event.body, MAX_BODY) });
  }
  const [emails, texts, lead, manual] = await Promise.all([
    ctx.db
      .query("outreachEmails")
      .withIndex("by_contact", (q) => q.eq("contactId", id))
      .order("desc")
      .take(MAX_PER_SOURCE + 1),
    ctx.db
      .query("ownerTexts")
      .withIndex("by_contact", (q) => q.eq("contactId", id))
      .order("desc")
      .take(MAX_PER_SOURCE + 1),
    contact.leadId ? ctx.db.get(contact.leadId) : null,
    ctx.db
      .query("ownerLog")
      .withIndex("by_contact", (q) => q.eq("contactId", id))
      .order("desc")
      .take(MAX_PER_SOURCE + 1),
  ]);

  const campaigns = new Map<string, Doc<"emailCampaigns"> | null>();
  for (const e of recent(emails)) {
    if (e.organizationId !== org || e.sample || e.writing || e.status === "cancelled") continue;
    if (!campaigns.has(e.campaignId)) campaigns.set(e.campaignId, await ctx.db.get(e.campaignId));
    const campaign = campaigns.get(e.campaignId);
    if (!campaign || campaign.organizationId !== org || (e.status === "draft" && campaign.status === "cancelled")) continue;
    addresses.add(e.to.trim().toLowerCase());
    const draft = e.status === "draft";
    add({
      id: e._id,
      channel: "email",
      direction: draft || e.status === "sent" ? "out" : "internal",
      at: e.sentAt ?? campaign.createdAt,
      status: e.status[0].toUpperCase() + e.status.slice(1),
      subject: limited(e.subject, 500),
      body: e.body,
      ...(draft && { draft: true }),
    });
  }
  // The private campaign and its Communications view must observe a reply
  // or stop logged in Conversations. Keep only one copy of the contact snapshot.
  for (const row of recent(manual)) {
    if (row.organizationId !== org) continue;
    restricted ||= !!row.stop;
    if (row.kind === "reply" && contact.email?.state === "replied" && contact.email.at === row.at) continue;
    const inbound = row.kind === "reply" || row.kind === "text_in";
    const call = row.kind === "call";
    const outcome = row.outcome === "voicemail" ? "Voicemail" : row.outcome === "no_answer" ? "No answer" : "Answered";
    add({
      id: row._id,
      at: row.at,
      channel: call ? "call" : row.kind === "text_in" ? "text" : row.kind === "reply" ? "email" : "note",
      direction: inbound ? "in" : call ? "out" : "internal",
      status: row.stop ? "Opted out" : inbound ? "Reply" : call ? outcome : "Note",
      body: row.words ?? "",
    });
  }
  if (contact.email?.state === "replied" || contact.email?.state === "opted_out") {
    const reply = contact.email.state === "replied";
    add({
      id: "email:" + id,
      channel: "email",
      at: contact.email.at,
      direction: reply ? "in" : "internal",
      status: reply ? "Reply" : "Opted out",
      body: reply ? (contact.email.replyText ?? "") : "",
    });
  }
  for (const row of recent(texts)) {
    if (row.organizationId !== org) continue;
    const stopped = row.outcome === "stop";
    restricted ||= stopped;
    add({
      id: row._id,
      channel: "text",
      direction: stopped ? "internal" : "out",
      at: row.at,
      status: stopped ? "Opted out" : "Sent from phone",
      body: stopped ? "Text log for a number later marked as opted out." : "Marked sent manually. Message content was not saved.",
    });
  }

  if (/^business:\d{10}$/.test(contact.key)) {
    // The linked prospect call log is staff-only. Never use platform-wide
    // outboundCalls, which cannot be scoped to the selected company.
    await requireStaff(ctx);
    const business = await ctx.db
      .query("prospects")
      .withIndex("by_phone", (q) => q.eq("organizationId", org).eq("phone", contact.key.slice(9)))
      .first();
    if (business?.contactId === id) {
      restricted ||= ["do_not_call", "not_interested", "wrong_number"].includes(business.status);
      const calls = await ctx.db
        .query("prospectCalls")
        .withIndex("by_prospect", (q) => q.eq("prospectId", business._id))
        .order("desc")
        .take(MAX_PER_SOURCE + 1);
      for (const row of recent(calls)) {
        if (row.organizationId !== org) continue;
        restricted ||= row.outcome === "do_not_call";
        add({
          id: row._id,
          channel: "call",
          direction: "out",
          at: row.at,
          status: PROSPECT_OUTCOME_LABEL[row.outcome],
          body: row.note ?? "",
        });
      }
    }
  }
  const touches = [...(contact.touches ?? [])].sort((a, b) => b.at.localeCompare(a.at));
  recent(touches).forEach((row, i) => {
    const status =
      row.status in PROSPECT_OUTCOME_LABEL
        ? PROSPECT_OUTCOME_LABEL[row.status as keyof typeof PROSPECT_OUTCOME_LABEL]
        : row.status[0].toUpperCase() + row.status.slice(1);
    add({ id: "touch:" + id + ":" + row.at + ":" + i, channel: "call", direction: "out", at: row.at, status, body: row.note ?? "" });
  });

  // Only record update times are available here. A lead's cumulative call
  // and text counters record shortcut taps and are not conversation events.
  if (contact.note?.trim())
    add({
      id: "note:" + id,
      channel: "note",
      direction: "internal",
      at: contact.updatedAt ?? contact.createdAt,
      status: "Note · contact updated",
      body: contact.note,
    });
  if (lead && lead.organizationId === org && !lead.isSample && lead.notes?.trim() && lead.notes !== contact.note) {
    add({
      id: "lead:" + lead._id,
      channel: "note",
      direction: "internal",
      at: lead.updatedAt,
      status: "Notes · linked lead updated",
      body: lead.notes,
    });
  }
  restricted ||= await suppressed(ctx, contact, addresses);
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  return { events, restricted, truncated };
}
