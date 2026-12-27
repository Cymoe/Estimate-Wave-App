// Read-only suggestions. No sends, estimate changes or entries in the call log.
// Sales proposals have a required next step and already reach the owner via Today.
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { listsState, onDoNotCall } from "../calls";
import { nextReminderAt } from "../followUps";
import { emailOptedOut, phoneOptedOut } from "../leadAgent/threads";
import { fail } from "./access";
import type { Candidate } from "./automationRules";
import { callingHours } from "./calls";
import { centralDay } from "./emailOutreach";
import { money } from "./i18n";
import { normalizePhone } from "./intake";

type Org = Id<"organizations">;
type Client = Doc<"clients">;
type Estimate = Doc<"estimates">;
type History = {
  client: Client;
  latest: number;
  declined: number;
  touched: number;
  won?: { at: number; kind: string };
  open?: Estimate;
  busy?: boolean;
  suppress?: boolean;
};

const LIMIT = 500;
const DAY = 86_400_000;
// A date-only project end is a local business date. UTC midnight would
// move it back one Chicago day and make a dormant account eligible early.
const date = (s?: string) => s ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + "T18:00:00Z" : s) : 0;
// Use calendar days, including 23- and 25-hour days in Chicago.
const day = (ms: number) => Date.parse(centralDay(ms));
const mail = (email?: string) => email?.trim().toLowerCase();
const line = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);

function complete<T>(rows: T[]) {
  if (rows.length > LIMIT) fail("INVALID", "Review paused. Over 500 records in a source. A complete history is required.", "automation_history_limit");
  return rows;
}

function recordWin(history: History, at: number, kind: string) {
  if (!history.won || at > history.won.at) history.won = { at, kind };
}

async function histories(ctx: QueryCtx, organizationId: Org, now: number, dormant: boolean) {
  const org = await ctx.db.get(organizationId);
  if (!org?.isActive || org.isSample) return [];
  const clients = complete(await ctx.db.query("clients").withIndex("by_organization", q =>
    q.eq("organizationId", organizationId)).take(LIMIT + 1));
  if (!clients.length) return [];

  const byId = new Map<Client["_id"], History>();
  const byContact = new Map<string, History>();
  for (const client of clients) {
    const h: History = { client, latest: date(client.updatedAt), declined: 0, touched: 0 };
    byId.set(client._id, h);
    // Ambiguous client records could hide active work or a refusal on the other record.
    for (const key of [normalizePhone(client.phone), mail(client.email)]) {
      if (!key) continue;
      const other = byContact.get(key);
      if (other) other.suppress = h.suppress = true;
      byContact.set(key, h);
    }
  }

  const today = centralDay(now);
  const estimates = complete(await ctx.db.query("estimates").withIndex("by_organization_and_issue_date", q =>
    q.eq("organizationId", organizationId)).take(LIMIT + 1));
  for (const e of estimates) {
    const h = e.clientId && byId.get(e.clientId);
    if (!h) continue;
    const updated = date(e.updatedAt);
    h.touched = Math.max(h.touched, date(e.lastReminderAt), date(e.lastEmailedAt), date(e.sentAt));
    h.latest = Math.max(h.latest, updated, h.touched, date(e.firstOpenedAt), date(e.signedAt), date(e.approvedAt));
    if (e.status === "accepted") recordWin(h, date(e.signedAt ?? e.approvedAt ?? e.updatedAt), "Accepted estimate");
    if (e.status === "rejected") h.declined = Math.max(h.declined, updated);
    if (e.status === "draft") h.busy = true;
    if (e.status !== "opened" && e.status !== "sent") continue;
    if (e.expiryDate && e.expiryDate.slice(0, 10) < today) continue;
    if (!h.open || date(e.sentAt) > date(h.open.sentAt)) h.open = e;

    // Leave the existing estimate reminder service alone. Avoid overlapping
    // a reminder within 24 hours (or overdue) even on a different quote.
    const next = nextReminderAt(e, org.followUps, now);
    if (date(e.lastReminderAt) > now - DAY || (h.client.email && next !== null && (!Number.isFinite(next) || next < now + DAY))) h.suppress = true;
  }

  const leads = complete(await ctx.db.query("leads").withIndex("by_organization", q =>
    q.eq("organizationId", organizationId)).take(LIMIT + 1));
  for (const lead of leads) {
    // A newer inquiry from an existing customer may not be linked to the client yet.
    const matches = new Set([lead.clientId && byId.get(lead.clientId),
      byContact.get(normalizePhone(lead.phone) ?? ""), byContact.get(mail(lead.email) ?? "")]);
    for (const h of matches) {
      if (!h) continue;
      if (lead.isSample) { h.suppress = true; continue; }
      h.touched = Math.max(h.touched, date(lead.lastContactAt));
      h.latest = Math.max(h.latest, date(lead.updatedAt), h.touched);
      if (lead.status === "lost") h.declined = Math.max(h.declined, date(lead.updatedAt));
      else if (lead.status !== "won") h.busy = true;
      else if (lead.clientId === h.client._id) recordWin(h, date(lead.updatedAt), "Won lead");
    }
  }

  if (dormant) {
    const projects = complete(await ctx.db.query("projects").withIndex("by_organization", q =>
      q.eq("organizationId", organizationId)).take(LIMIT + 1));
    for (const project of projects) {
      const h = project.clientId && byId.get(project.clientId);
      if (!h) continue;
      h.latest = Math.max(h.latest, date(project.updatedAt), date(project.endDate));
      if (project.status === "completed") recordWin(h, date(project.updatedAt), "Completed project");
      else if (project.status !== "cancelled") h.busy = true;
      else h.declined = Math.max(h.declined, date(project.updatedAt));
    }
  }
  return [...byId.values()].filter(h => !h.suppress && Number.isFinite(h.latest));
}

async function recipients<T extends History>(ctx: QueryCtx, organizationId: Org, now: number, eligible: T[],
  draft: (h: T) => Candidate): Promise<Candidate[]> {
  if (!eligible.length) return [];
  const lists = await listsState(ctx);
  const results: Candidate[] = [];
  for (const h of eligible) {
    const c = h.client;
    const phone = normalizePhone(c.phone);
    const email = mail(c.email);
    if (!phone && !email) continue;
    if (email && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) continue;
    // A contact already in the sales queue stays there, including declined
    // and closed prospects. Never offer another channel to bypass a stop.
    if (phone && (
      await onDoNotCall(ctx, phone, lists) || await phoneOptedOut(ctx, "+1" + phone) ||
      await ctx.db.query("prospects").withIndex("by_phone", q =>
        q.eq("organizationId", organizationId).eq("phone", phone)).first()
    )) continue;
    if (email && (
      await emailOptedOut(ctx, email) ||
      await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email", q =>
        q.eq("organizationId", organizationId).eq("email", email)).first() ||
      await ctx.db.query("prospects").withIndex("by_business_email", q =>
        q.eq("organizationId", organizationId).eq("email", email)).first()
    )) continue;
    results.push({ ...draft(h), contact: line(c.name), email, phone, hold: phone ? callingHours(now).reason : undefined });
  }
  return results;
}

export async function recoveryCandidates(ctx: QueryCtx, organizationId: Org, now: number, days: number[]): Promise<Candidate[]> {
  const today = day(now);
  const cadence = [...days].sort((a, b) => b - a);
  const eligible = (await histories(ctx, organizationId, now, false)).flatMap(h => {
    const e = h.open;
    if (!e?.sentAt || e.signedAt || e.approvedAt || e.clientSignature || e.remindersOff || e.changeOrderQueuedAt) return [];
    const sent = date(e.sentAt);
    if (!Number.isFinite(sent) || h.declined >= sent || h.won && h.won.at >= sent) return [];
    const age = (today - day(sent)) / DAY;
    const step = cadence.find(d => d <= age);
    if (!step || age > cadence[0] || day(h.touched) >= day(sent) + step * DAY) return [];
    return [{ ...h, step, age, open: e }];
  }).sort((a, b) => b.open.totalAmount - a.open.totalAmount);
  return recipients(ctx, organizationId, now, eligible, h => {
    const { open: e, step, age, client: c } = h;
    const number = line(e.estimateNumber);
    const name = line(c.name).split(" ")[0];
    return {
      key: `estimate:${e._id}:${step}`,
      title: line(c.companyName || c.name),
      source: `Estimate ${number}`,
      reason: `${money(e.totalAmount)} · Sent ${age} ${age === 1 ? "day" : "days"} ago · Day ${step} follow-up`,
      draft: c.language === "es"
        ? `Hola ${name}, le escribo de Webb Leads sobre el presupuesto ${number}. ¿Qué le gustaría aclarar antes de decidir?`
        : `Hi ${name}, I’m following up from Webb Leads on estimate ${number}. What would be useful to clarify before you decide?`,
    };
  });
}

export async function reactivationCandidates(ctx: QueryCtx, organizationId: Org, now: number, dormantDays: number): Promise<Candidate[]> {
  const today = day(now);
  const eligible = (await histories(ctx, organizationId, now, true)).filter(h =>
    h.won && h.won.at > h.declined && !h.open && !h.busy && today - day(h.latest) >= dormantDays * DAY
  ).sort((a, b) => a.latest - b.latest);
  return recipients(ctx, organizationId, now, eligible, h => {
    const c = h.client;
    const name = line(c.name).split(" ")[0];
    return {
      key: `client:${c._id}:${h.latest}`,
      title: line(c.companyName || c.name),
      source: h.won!.kind,
      reason: `${(today - day(h.latest)) / DAY} days since the last recorded activity`,
      draft: c.language === "es"
        ? `Hola ${name}, le escribo de Webb Leads. ¿Hay algún proyecto nuevo en su negocio? ¿Hay algo en lo que podamos ayudar?`
        : `Hi ${name}, I’m checking in from Webb Leads. Are there any new priorities at your business that we could help with this month?`,
    };
  });
}
