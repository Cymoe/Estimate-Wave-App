// Email outreach: a company connects its own Gmail (send-only), the AI
// drafts a short first email and follow-ups to each owner picked, the
// contractor edits and approves, and the emails go from the company's own
// address on working days, a few minutes apart and within a daily limit.
// Replies come to an address the app owns (lib/emailOutreach.ts
// replyAddress): the owner is marked Replied, their follow-ups stop, they
// go to Leads with the reply, and the contractor gets the reply by email.
// Every email carries the company's postal address and a one-tap
// unsubscribe; an address that unsubscribes is never emailed again.
import { scoutBrief, scoutEvidence, scoutResult } from "./schema";
import { businessPhone, publicSource, type Evidence, type Review } from "./lib/scoutReview";
import { listsState, onDoNotCall } from "./calls";
import { completeRun, currentRun, priorBusinesses, registerPlan, weeklyDuplicates, weeklyKey, weeklyPlan } from "./scoutWeekly";
import { toolsUnlocked } from "./lib/tools";
import { parseCsv } from "./lib/ads";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, isSuperAdmin, nowIso, requireMember } from "./lib/access";
import { sendEmail } from "./lib/email";
import { openingLine, writeDraft, type Draft, type DraftInput } from "./lib/emailDraft";
import { FILL_INS, badFillIns, fill, landInquiry, starterTemplate, uses, valuesFor, type Sender } from "./lib/fillIns";
import {
  warmupFor,
  recordHealth,
  isOpen,
  DEFAULT_DAILY_CAP,
  FOLLOW_UP_DAYS,
  MAX_DAILY_CAP,
  NOT_EMAILED_TEXT,
  addressFor,
  recipientStillMatches,
  centralDay,
  footerOf,
  isAutoReply,
  isSampleAddress,
  plan,
  postalOf,
  replyAddress,
  replyText,
  type NotEmailed,
} from "./lib/emailOutreach";
import { authUrl, isRevoked, rawMessage, refreshAccess, sendRaw, setupMissing } from "./lib/gmail";
import { apiOrigin, randomToken, sha256 } from "./lib/oauth";
import { tidyCase } from "./lib/addressCase";
import { cityOf, knownCounty } from "./lib/outreach";
import { open } from "./lib/secretBox";
import { verifier, type Verdict } from "./lib/skipTrace";
import { roomFor, cellFor, cellsOf, contactForList, isSampleRun, leadFromReply, matchingLandParcel, requireList, requirePro } from "./outreach";
import { siteUrl } from "./delivery";

/** How many owners one batch drafts. */
export const BATCH_MAX = 100;
/** How many sends one run of the sender takes on (it runs every five minutes). */
const SEND_PER_RUN = 20;
/** How long a failed send waits before its one more try. */
const RETRY_MS = 15 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 3600 * 1000;

export const SIGNAL_WORDS: Record<string, string> = { code_violation: "Code violation", dilapidated: "Dilapidated building", demolition: "Demolition order", stalled_permit: "Stalled permit" };

async function liveMailbox(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">) {
  const all = await ctx.db.query("mailboxes").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect();
  return all.find((m) => !m.revokedAt) ?? null;
}
async function lastMailbox(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">) {
  const all = await ctx.db.query("mailboxes").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect();
  return all.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt))[0] ?? null;
}
const optedOut = async (ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, email: string) =>
  Boolean(await ctx.db.query("emailOptOuts").withIndex("by_organization_and_email", (q) => q.eq("organizationId", organizationId).eq("email", email.toLowerCase())).first());

/** How many emails each Central day already has from the company: what's booked and what went. */
async function bookedDays(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, includeScheduled = true) {
  const booked: Record<string, number> = {};
  let last = 0;
  for (const status of ["scheduled", "sending", "sent"] as const) {
    if (!includeScheduled && status === "scheduled") continue;
    const since = new Date(Date.now() - DAY_MS).toISOString();
    const rows = status === "sent"
      ? await ctx.db.query("outreachEmails").withIndex("by_org_sent", q => q.eq("organizationId", organizationId).gte("sentAt", since)).collect()
      : await ctx.db.query("outreachEmails").withIndex("by_organization_and_status", (q) => q.eq("organizationId", organizationId).eq("status", status)).collect();
    for (const r of rows) {
      if (r.sample || r.status !== status) continue;
      const at = status === "sending" ? Date.now() : status === "sent" ? (r.sentAt ? Date.parse(r.sentAt) : 0) : (r.sendAt ?? 0);
      if (!at || at < Date.now() - DAY_MS) continue;
      booked[centralDay(at)] = (booked[centralDay(at)] ?? 0) + 1;
      if (status !== "sent") last = Math.max(last, at);
    }
  }
  return { booked, last };
}

// ---- Connecting Gmail ----

/** For the Email settings and the Outreach drawer: the mailbox, what's missing before sending, and today's count. */
export const mailbox = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { organization } = await requireMember(ctx, organizationId);
    const live = await liveMailbox(ctx, organizationId);
    const last = live ?? (await lastMailbox(ctx, organizationId));
    const { booked } = await bookedDays(ctx, organizationId);
    return {
      supportsTestEmail: true,
      connected: live ? { email: live.email, name: live.name, warmup: warmupFor(live, Date.now()), dailyCap: live.dailyCap, connectedAt: live.connectedAt } : null,
      /** Disconnected, or Google took the permission back: what happened, to say so. */
      lost: !live && last?.revokedAt ? { email: last.email, why: last.lastError ?? "Disconnected" } : null,
      setupMissing: setupMissing(),
      postal: postalOf(organization) ?? null,
      replies: Boolean(process.env.REPLY_DOMAIN),
      today: booked[centralDay(Date.now())] ?? 0,
    };
  },
});

/** "Connect Gmail": where to send the person (Google's consent screen); they come back to `returnTo`. */
export const connectGmail = mutation({
  args: { organizationId: v.id("organizations"), returnTo: v.optional(v.string()) },
  handler: async (ctx, { organizationId, returnTo }) => {
    const { user } = await requireMember(ctx, organizationId, "admin");
    const missing = setupMissing();
    if (missing.length) fail("INVALID", `Email isn't set up on the server yet: ${missing.join(" and ")}`);
    const state = randomToken();
    await ctx.db.insert("mailboxStates", {
      stateHash: await sha256(state),
      userId: user._id,
      organizationId,
      returnTo: returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/settings/organization?tab=email",
      expiresAt: Date.now() + STATE_TTL_MS,
    });
    return authUrl(state);
  },
});

/** The callback's first step: the state it brought back, used up. */
export const takeState = internalMutation({
  args: { state: v.string() },
  handler: async (ctx, { state }) => {
    const row = await ctx.db.query("mailboxStates").withIndex("by_state", (q) => q.eq("stateHash", state)).first();
    if (!row) return null;
    await ctx.db.delete(row._id);
    if (row.expiresAt < Date.now()) return null;
    return { userId: row.userId, organizationId: row.organizationId, returnTo: row.returnTo };
  },
});

/** The callback's last step: the mailbox kept (the refresh token sealed), any earlier one let go, and paused sends planned again. */
export const saveMailbox = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    email: v.string(),
    name: v.optional(v.string()),
    refreshTokenEnc: v.string(),
    accessToken: v.string(),
    accessExpiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    const now = nowIso();
    const earlier = await ctx.db.query("mailboxes").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).collect();
    const cap = earlier.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt))[0]?.dailyCap ?? DEFAULT_DAILY_CAP;
    const warmup = earlier.find(m => m.email === args.email.toLowerCase())?.warmup;
    for (const m of earlier) if (!m.revokedAt) await ctx.db.patch(m._id, { revokedAt: now, lastError: "Another Gmail was connected" });
    const id = await ctx.db.insert("mailboxes", { ...args, email: args.email.toLowerCase(), dailyCap: cap, warmup, connectedAt: now });
    await replan(ctx, args.organizationId, "paused");
    return id;
  },
});

/** Sends of one status planned again from now (after a reconnect, or a pause), within the daily limit. */
async function replan(ctx: MutationCtx, organizationId: Id<"organizations">, status: "paused" | "scheduled") {
  const mailbox = await liveMailbox(ctx, organizationId);
  if (!mailbox) return 0;
  const rows = (await ctx.db.query("outreachEmails").withIndex("by_organization_and_status", (q) => q.eq("organizationId", organizationId).eq("status", status)).collect()).sort(
    (a, b) => (a.sendAt ?? 0) - (b.sendAt ?? 0),
  );
  if (rows.length === 0) return 0;
  // Remove the old reservations before booking replacements. Follow-ups
  // keep their earliest date even when a higher limit frees earlier slots.
  const { booked } = await bookedDays(ctx, organizationId, status === "paused");
  const cap = warmupFor(mailbox, Date.now()).limit;
  const earliest = rows.map(r => r.step > 0 || r.tries ? r.sendAt ?? 0 : 0);
  const times = plan(rows.length, { now: Date.now(), cap, booked, earliest });
  for (const [i, row] of rows.entries()) {
    await ctx.db.patch(row._id, { status: "scheduled", sendAt: times[i] });
  }
  return rows.length;
}

export const disconnect = mutation({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireMember(ctx, organizationId, "admin");
    const live = await liveMailbox(ctx, organizationId);
    if (!live) return null;
    await ctx.db.patch(live._id, { revokedAt: nowIso(), lastError: "Disconnected" });
    await pauseAll(ctx, organizationId);
    return null;
  },
});

async function pauseAll(ctx: MutationCtx, organizationId: Id<"organizations">) {
  for (const status of ["scheduled", "sending"] as const) {
    const rows = await ctx.db.query("outreachEmails").withIndex("by_organization_and_status", (q) => q.eq("organizationId", organizationId).eq("status", status)).collect();
    for (const r of rows) await ctx.db.patch(r._id, { status: "paused" });
  }
}

export const setDailyCap = mutation({
  args: { organizationId: v.id("organizations"), dailyCap: v.number() },
  handler: async (ctx, { organizationId, dailyCap }) => {
    await requireMember(ctx, organizationId, "admin");
    const live = await liveMailbox(ctx, organizationId);
    if (!live) fail("NOT_FOUND", "Connect Gmail first");
    const cap = Math.round(dailyCap);
    if (!(cap >= 1 && cap <= MAX_DAILY_CAP)) fail("INVALID", `Pick 1 to ${MAX_DAILY_CAP} a day`);
    if (cap === live.dailyCap) return null;
    const state = warmupFor(live, Date.now());
    await ctx.db.patch(live._id, { dailyCap: cap, warmup: { ...state, limit: Math.min(state.limit, cap), cleanDays: 0 } });
    await replan(ctx, organizationId, "scheduled");
    return null;
  },
});

// ---- The company's own template ----

type TemplateText = { subject: string; body: string; followUps: string[] };
const savedTemplate = (ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">) => ctx.db.query("emailTemplates").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first();

/** Who an outreach email is from: the person writing, the company, its trades and phone, the city it works in. */
export async function senderOf(ctx: QueryCtx | MutationCtx, org: Doc<"organizations">, writer: Doc<"users"> | null): Promise<Sender> {
  const trades: string[] = [];
  for (const slug of (org.leadTrades ?? []).slice(0, 4)) {
    const industry = await ctx.db.query("industries").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
    if (industry) trades.push(industry.name);
  }
  return { name: writer?.name ?? org.name, company: org.name, trades, phone: org.phone, city: cityOf(knownCounty(org.outreachCounty)), postal: postalOf(org) };
}

/** The company's template: the one it saved, or the starter it begins as; and the fill-ins it can use. */
export const template = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { user, organization } = await requireMember(ctx, organizationId);
    const saved = await savedTemplate(ctx, organizationId);
    const sender = await senderOf(ctx, organization, user);
    const t = saved ?? starterTemplate(sender);
    return { land: landInquiry(sender), subject: t.subject, body: t.body, followUps: [t.followUps[0] ?? "", t.followUps[1] ?? ""], saved: Boolean(saved), fillIns: [...FILL_INS] };
  },
});

const TEMPLATE_MAX = { subject: 150, body: 4000, followUp: 2000 };

function validateTemplate(t: TemplateText): TemplateText {
  const subject = t.subject.trim().replace(/^(re|fwd?):\s*/i, "");
  const body = t.body.trim();
  const followUps = t.followUps.slice(0, FOLLOW_UP_DAYS.length).map((f) => f.trim());
  if (!subject || !body) fail("INVALID", "A template needs a subject and an email");
  if (followUps.length < FOLLOW_UP_DAYS.length || followUps.some((f) => !f)) fail("INVALID", "Write both follow-ups: they're only sent when follow-ups are on");
  if (subject.length > TEMPLATE_MAX.subject || body.length > TEMPLATE_MAX.body || followUps.some((f) => f.length > TEMPLATE_MAX.followUp)) fail("INVALID", "That's too long for an email");
  const bad = badFillIns([subject, body, ...followUps].join("\n"));
  if (bad.length) fail("INVALID", `${bad.join(", ")} isn't a fill-in. Use ${FILL_INS.map((f) => `{{${f}}}`).join(", ")}`);
  return { subject, body, followUps };
}

/** Saves the company's template. A fill-in that doesn't exist is refused by name, so no email goes out with "{{frist_name}}" in it. */
export const saveTemplate = mutation({
  args: { organizationId: v.id("organizations"), subject: v.string(), body: v.string(), followUps: v.array(v.string()) },
  handler: async (ctx, { organizationId, ...t }) => {
    const { user } = await requireMember(ctx, organizationId, "admin");
    const { subject, body, followUps } = validateTemplate(t);
    const row = await savedTemplate(ctx, organizationId);
    const next = { subject, body, followUps, updatedBy: user._id, updatedAt: nowIso() };
    if (row) await ctx.db.patch(row._id, next);
    else await ctx.db.insert("emailTemplates", { organizationId, ...next });
    return null;
  },
});

/** The template a batch was started with, for the drafts' writer. Null when the AI writes each one. */
export const templateOf = internalQuery({
  args: { campaignId: v.id("emailCampaigns") },
  handler: async (ctx, { campaignId }): Promise<TemplateText | null> => (await ctx.db.get(campaignId))?.template ?? null,
});

/** One owner's emails from the template: every fill-in replaced, the opening sentence written for them when the template asks for one. */
async function fromTemplate(t: TemplateText, to: string, d: DraftInput): Promise<Draft> {
  const all = [t.subject, t.body, ...t.followUps].join("\n");
  const values = valuesFor({
    email: to,
    name: d.owner.name,
    company: d.owner.company,
    person: d.owner.person?.name,
    property: d.owner.property?.address,
    city: d.owner.property?.city ?? d.sender.city,
    why: d.why,
    openingLine: uses(all, "opening_line") ? await openingLine(d) : undefined,
  });
  return { subject: fill(t.subject, values).slice(0, 150), body: fill(t.body, values), followUps: t.followUps.slice(0, d.followUps).map((f) => fill(f, values)), by: "template" };
}

function validRecipient(recipient: string) {
  const [local, domain, ...extra] = recipient.split("@");
  return !(
    recipient.length > 254 ||
    extra.length ||
    !domain?.includes(".") ||
    local.length > 64 ||
    !/^[a-z0-9_%+'-]+(?:\.[a-z0-9_%+'-]+)*$/.test(local) ||
    !domain.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
  );
}
/** Only the four content columns can influence a draft. Never accept status, footer or timing from CSV. */
function campaignRows(csv: string, requireEvidence = false) {
  if (csv.length > 500000) fail("INVALID", "Choose a CSV under 500,000 characters.");
  // The shared ad importer tolerates unfinished quotes. Reject them here to avoid joining recipients.
  if (!/^(?:"(?:[^"]|"")*"|[^",\r\n]*)(?:[,\r\n](?:"(?:[^"]|"")*"|[^",\r\n]*))*$/.test(csv.replace(/^\uFEFF/, "")))
    fail("INVALID", "Check the quotation marks in the CSV.");
  const [header, ...rows] = parseCsv(csv).filter((row) => row.some((cell) => cell.trim()));
  const fields = header?.map((cell) => cell.trim().toLowerCase()) ?? [];
  if (!["prospect", "email", "subject", "body"].every((key) => fields.filter((field) => field === key).length === 1))
    fail("INVALID", "Include Prospect, Email, Subject and Body exactly once.");
  if (!rows.length || rows.length > BATCH_MAX) fail("INVALID", "Choose a CSV with 1 to 100 prospects.");
  return rows.map((row, i) => {
    const get = (key: string) => row[fields.indexOf(key)]?.trim() ?? "";
    const name = get("prospect"),
      to = get("email").toLowerCase(),
      subject = get("subject"),
      body = get("body");
    if (
      row.length !== fields.length ||
      !name ||
      name.length > 180 ||
      !validRecipient(to) ||
      isSampleAddress(to) ||
      !subject ||
      subject.length > 120 ||
      /[\r\n]/.test(name + subject) ||
      !body ||
      body.length > 4000 ||
      Array.from(name + subject + body).some((c) => c.charCodeAt(0) < 32 && !"\r\n\t".includes(c))
    )
      fail(
        "INVALID",
        `Check prospect ${i + 1}. Use one real email address, a name, a single-line subject up to 120 characters and a body up to 4,000 characters.`,
      );
    if (requireEvidence && (!get("fit") || !/^https?:\/\/[^\s/]+/i.test(get("source")) ||
        get("fit").length + get("source").length + 3 > 1000))
      fail("INVALID", "Each Scout prospect needs a reason and a source link.");
    return { name, to, subject, body, why: [get("fit"), get("source")].filter(Boolean).join(" · ").slice(0, 1000) || "Imported campaign" };
  });
}

async function checkImport(ctx: QueryCtx, organizationId: Id<"organizations">, csv: string) {
  const seen = new Set<string>();
  const ready = [];
  const skipped: string[] = [];
  for (const row of campaignRows(csv)) {
    const { to } = row;
    if (seen.has(to)) {
      skipped.push(to + " — repeated in file");
      continue;
    }
    seen.add(to);
    if (await optedOut(ctx, organizationId, to)) {
      skipped.push(to + " — opted out");
      continue;
    }
    const previous = await ctx.db
      .query("outreachEmails")
      .withIndex("by_org_to", (q) => q.eq("organizationId", organizationId).eq("to", to))
      .filter((q) => q.neq(q.field("status"), "cancelled"))
      .first();
    if (previous) {
      skipped.push(to + " — already in Outreach email history");
      continue;
    }
    const key = "csv:" + to;
    const contact = await ctx.db
      .query("outreachContacts")
      .withIndex("by_organization_and_key", (q) => q.eq("organizationId", organizationId).eq("key", key))
      .first();
    if (contact && (contact.email || contact.status !== "new" || contact.name !== row.name || addressFor(contact.emails, contact.person?.name) !== to)) {
      skipped.push(to + " — check existing contact");
      continue;
    }
    ready.push({ ...row, key, contactId: contact?._id });
  }
  return { ready, skipped };
}

const importArgs = { organizationId: v.id("organizations"), csv: v.string() };
export const previewImport = query({
  args: importArgs,
  handler: async (ctx, { organizationId, csv }) => {
    await requirePro(ctx, organizationId);
    await requireMember(ctx, organizationId, "admin");
    return checkImport(ctx, organizationId, csv);
  },
});

export const saveImport = mutation({
  args: importArgs,
  handler: async (ctx, { organizationId, csv }) => {
    const { user } = await requirePro(ctx, organizationId);
    await requireMember(ctx, organizationId, "admin");
    const { ready, skipped } = await checkImport(ctx, organizationId, csv);
    if (!ready.length) fail("INVALID", "No new recipients left. Check saved drafts and email history.");
    const { campaignId } = await storeDrafts(ctx, organizationId, user._id, ready);
    return { campaignId, skipped };
  },
});

async function storeDrafts(ctx: MutationCtx, organizationId: Id<"organizations">, createdBy: Id<"users">,
  ready: Awaited<ReturnType<typeof checkImport>>["ready"],
  research?: { title: string; county: string; digest: string; scout?: Scout }) {
    const now = nowIso();
    const campaignId = await ctx.db.insert("emailCampaigns", {
      organizationId,
      createdBy,
      createdAt: now,
      followUps: [],
      status: "review",
      imported: true,
    });
    const listId = research && await ctx.db.insert("outreachLists", {
      organizationId, createdBy, createdAt: now, title: research.title,
      definition: { county: research.county, who: "custom" },
      research: { campaignId, digest: research.digest, scout: research.scout },
      rowCount: ready.length, total: ready.length, done: 0, truncated: false,
    });
    for (const row of ready) {
      const contactId =
        row.contactId ??
        (await ctx.db.insert("outreachContacts", {
          organizationId,
          key: row.key,
          name: row.name,
          mailing: {},
          properties: 0,
          totalValueCents: 0,
          why: row.why,
          kinds: listId ? ["custom"] : [],
          listIds: listId ? [listId] : [],
          onLists: listId ? 1 : 0,
          status: "new",
          emails: [{ email: row.to, source: "csv" }],
          createdAt: now,
        }));
      if (listId) {
        if (row.contactId) fail("INVALID", "Research requires a new contact.");
        await ctx.db.insert("outreachMembers", { organizationId, listId, contactId });
      }
      await ctx.db.insert("outreachEmails", {
        organizationId,
        campaignId,
        contactId,
        step: 0,
        to: row.to,
        subject: row.subject,
        body: row.body,
        status: "draft",
        replyToken: randomToken(18),
      });
      await ctx.db.patch(contactId, { email: { state: "drafted", at: now }, updatedAt: now });
    }
    return { campaignId, listId };
}

export const savedImports = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireMember(ctx, organizationId, "admin");
    const batches = await ctx.db
      .query("emailCampaigns")
      .withIndex("by_org_import_status", (q) => q.eq("organizationId", organizationId).eq("imported", true).eq("status", "review"))
      .order("desc")
      .take(50);
    return (
      await Promise.all(
        batches.map(async (b) => {
          const first = await ctx.db
            .query("outreachEmails")
            .withIndex("by_campaign", (q) => q.eq("campaignId", b._id))
            .filter((q) => q.eq(q.field("status"), "draft"))
            .first();
          return first ? [{ id: b._id, first: first.to, createdAt: b.createdAt }] : [];
        }),
      )
    ).flat();
  },
});

// ---- Drafting ----

type Pick = { contact: Doc<"outreachContacts">; to: string; sample: boolean };

/** Which of these owners can be emailed now, and why the others can't: how many for each reason, and who. */
export async function sortOut(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, contactIds: Id<"outreachContacts">[]) {
  const picks: Pick[] = [];
  const skipped: Partial<Record<NotEmailed, number>> = {};
  const who: Partial<Record<NotEmailed, LeftOut[]>> = {};
  const skip = (why: NotEmailed, contact: Doc<"outreachContacts">, note?: string) => {
    skipped[why] = (skipped[why] ?? 0) + 1;
    (who[why] ??= []).push({ id: contact._id, name: contact.name, ...(note ? { note } : {}) });
  };
  for (const id of new Set(contactIds)) {
    const contact = await ctx.db.get(id);
    if (!contact || contact.organizationId !== organizationId) continue;
    const to = addressFor(contact.emails, contact.person?.name);
    const state = contact.email?.state;
    if (state === "opted_out") skip("opted_out", contact);
    else if (state === "emailed" || state === "replied") skip("emailed", contact, state === "replied" ? "replied" : undefined);
    else if (state === "scheduled") skip("in_progress", contact);
    else if (!to) {
      const emails = contact.emails ?? [];
      if (emails.length === 0) skip("no_email", contact);
      else if (emails.some(e => !recipientStillMatches(contact, e.email))) skip("other_officer", contact);
      else skip("bad_email", contact, emails.map((e) => `${e.email}: ${e.nameMatch === false ? "belongs to someone else" : "failed the check"}`).join(", "));
    } else if (await optedOut(ctx, organizationId, to)) skip("opted_out", contact);
    else picks.push({ contact, to, sample: isSampleRun(contact) || Boolean(cellFor(cellsOf(contact), "email").simulated) || isSampleAddress(to) });
  }
  return { picks, skipped, who };
}

export type LeftOut = { id: Id<"outreachContacts">; name: string; note?: string };
export const skippedText = (skipped: Partial<Record<NotEmailed, number>>) => (Object.entries(skipped) as Array<[NotEmailed, number]>).map(([why, n]) => NOT_EMAILED_TEXT[why](n));
/** Each reason with the owners it covers, in the order they came up; at most LEFT_NAMES names a reason. */
const LEFT_NAMES = 200;
export const leftOut = (skipped: Partial<Record<NotEmailed, number>>, who: Partial<Record<NotEmailed, LeftOut[]>>) =>
  (Object.entries(skipped) as Array<[NotEmailed, number]>).map(([why, n]) => ({ why: NOT_EMAILED_TEXT[why](n), count: n, owners: (who[why] ?? []).slice(0, LEFT_NAMES) }));

/** Before "Email these": how many of these owners can be emailed, and why the rest can't, naming them. */
export const check = query({
  args: { organizationId: v.id("organizations"), contactIds: v.array(v.id("outreachContacts")) },
  handler: async (ctx, { organizationId, contactIds }) => {
    await requirePro(ctx, organizationId);
    const { picks, skipped, who } = await sortOut(ctx, organizationId, contactIds.slice(0, 1000));
    return { count: picks.length, sample: picks.filter((p) => p.sample).length, skipped: skippedText(skipped), left: leftOut(skipped, who) };
  },
});

type ListContext = NonNullable<Doc<"outreachEmails">["listContext"]>;

/** Recheck the selected list on the server before making drafts or handing owners to a sending tool.
 * Keep the parcel on the draft so later edits to the shared contact cannot change what the email is about. */
export async function draftContexts(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, listId: Id<"outreachLists"> | undefined, picks: Array<{ contact: Doc<"outreachContacts"> }>) {
  const contexts = new Map<Id<"outreachContacts">, ListContext>();
  if (!listId) return contexts;
  const list = await requireList(ctx, organizationId, listId);
  const land = list.definition.who === "land";
  await Promise.all(picks.map(async ({ contact }) => {
    const scoped = await contactForList(ctx, contact, list);
    if (!scoped || (land && (!scoped.property?.address || !(await matchingLandParcel(ctx, scoped, list))))) {
      fail("INVALID", `${contact.name} no longer matches this list. Refresh the list and try again.`);
    }
    if (land || scoped.property?.parcelId !== contact.property?.parcelId || scoped.why !== contact.why) {
      contexts.set(contact._id, {
        listId, land, county: list.definition.county, property: scoped.property, why: scoped.why,
        properties: scoped.properties, totalValueCents: scoped.totalValueCents,
      });
    }
  }));
  return contexts;
}

/** Project only onto the draft or new lead. The shared contact keeps its original property. */
function withListContext(contact: Doc<"outreachContacts">, context?: ListContext): Doc<"outreachContacts"> {
  if (!context) return contact;
  const { property, why, properties, totalValueCents } = context;
  return { ...contact, property, why, properties, totalValueCents };
}

/** A parcel might change hands, be developed or leave the list while a draft or follow-up waits. */
async function stillLand(ctx: QueryCtx, email: Doc<"outreachEmails">, contact?: Doc<"outreachContacts">) {
  const context = email.listContext;
  if (!context?.land) return true;
  const list = await ctx.db.get(context.listId);
  if (!list || list.organizationId !== email.organizationId) return false;
  const c = contact ?? await ctx.db.get(email.contactId);
  if (!c) return false;
  return matchingLandParcel(ctx, withListContext(c, context), list);
}

/** Research, mailing addresses and code cases can describe another property owned by this contact. */
export function draftFacts(c: Doc<"outreachContacts">, context: ListContext | undefined, city: string): Omit<DraftInput, "sender" | "followUps"> {
  const address = tidyCase(context ? context.property?.address : c.property?.address);
  return {
    owner: {
      name: c.name,
      company: c.company,
      person: c.person && !cellFor(cellsOf(c), "person").simulated ? { name: c.person.name, title: c.person.title, source: c.person.source } : undefined,
      property: address ? { address, city: context ? cityOf(context.county) : city, state: "TX" } : undefined,
      mailing: context ? {} : { ...c.mailing, address: tidyCase(c.mailing.address), city: tidyCase(c.mailing.city) },
    },
    land: context?.land,
    why: context?.why ?? c.why,
    signals: context ? [] : (c.signals ?? []).slice(0, 2).map((s) => `${SIGNAL_WORDS[s.kind] ?? s.kind}, ${s.detail}, ${new Date(s.date).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}`),
    research: !context && c.research && !cellFor(cellsOf(c), "research").simulated && !isSampleRun(c) && !/^NOTHING FOUND/i.test(c.research.answer) ? c.research.answer : undefined,
  };
}

/** "Email these": a batch of drafts, written in the background; the drawer watches them land. */
export const start = mutation({
  /** useTemplate: each draft is the company's saved template, filled in for the owner, instead of written by the AI. */
  args: { organizationId: v.id("organizations"), contactIds: v.array(v.id("outreachContacts")), listId: v.optional(v.id("outreachLists")), followUps: v.optional(v.boolean()), useTemplate: v.optional(v.boolean()), campaignTemplate: v.optional(v.object({ subject: v.string(), body: v.string(), followUps: v.array(v.string()) })) },
  handler: async (ctx, { organizationId, contactIds, listId, followUps = true, useTemplate = false, campaignTemplate }) => {
    const { user } = await requirePro(ctx, organizationId);
    await requireMember(ctx, organizationId, "admin");
    const saved = campaignTemplate ? validateTemplate(campaignTemplate) : useTemplate ? await savedTemplate(ctx, organizationId) : null;
    if (useTemplate && !saved) fail("INVALID", "Save your template first");
    const { picks: all, skipped } = await sortOut(ctx, organizationId, contactIds);
    const picks = all.slice(0, BATCH_MAX);
    const contexts = await draftContexts(ctx, organizationId, listId, picks);
    if (picks.length === 0) return { campaignId: null, count: 0, skipped: skippedText(skipped), more: 0 };
    const now = nowIso();
    const campaignId = await ctx.db.insert("emailCampaigns", {
      organizationId,
      createdBy: user._id,
      createdAt: now,
      followUps: followUps ? FOLLOW_UP_DAYS : [],
      status: "drafting",
      ...(saved ? { template: { subject: saved.subject, body: saved.body, followUps: saved.followUps } } : {}),
    });
    for (const p of picks) {
      // An earlier batch's unsent drafts for this owner give way to this one.
      for (const old of await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", p.contact._id)).collect()) if (old.status === "draft") await ctx.db.patch(old._id, { status: "cancelled" });
      await ctx.db.insert("outreachEmails", {
        organizationId,
        campaignId,
        contactId: p.contact._id,
        listContext: contexts.get(p.contact._id),
        step: 0,
        to: p.to,
        subject: "",
        body: "",
        sample: p.sample || undefined,
        writing: true,
        status: "draft",
        replyToken: randomToken(18),
      });
      await ctx.db.patch(p.contact._id, { email: { state: "drafted", at: now }, updatedAt: now });
    }
    await ctx.scheduler.runAfter(0, internal.emailOutreach.writeDrafts, { campaignId });
    return { campaignId, count: picks.length, skipped: skippedText(skipped), more: all.length - picks.length };
  },
});

/** What each draft is written from: the owner, the property and its records, the research, and who's writing. */
export const draftJobs = internalQuery({
  args: { campaignId: v.id("emailCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const campaign = await ctx.db.get(campaignId);
    if (!campaign) return [];
    const org = (await ctx.db.get(campaign.organizationId))!;
    const writer = await ctx.db.get(campaign.createdBy);
    const { trades, city, ...who } = await senderOf(ctx, org, writer);
    const emails = (await ctx.db.query("outreachEmails").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).collect()).filter((e) => e.step === 0 && e.writing && e.status === "draft");
    const jobs: Array<{ emailId: Id<"outreachEmails">; to: string; input: DraftInput }> = [];
    for (const e of emails) {
      const c = await ctx.db.get(e.contactId);
      if (!c || !recipientStillMatches(c, e.to)) continue;
      jobs.push({
        emailId: e._id,
        to: e.to,
        input: {
          ...draftFacts(c, e.listContext, city),
          sender: { name: who.name, company: who.company, trades, phone: who.phone, city },
          followUps: campaign.followUps.length,
        },
      });
    }
    return jobs;
  },
});

/** Writes the batch's drafts, a few at a time, each landing on its card as it's done. */
export const writeDrafts = internalAction({
  args: { campaignId: v.id("emailCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const jobs: Array<{ emailId: Id<"outreachEmails">; to: string; input: DraftInput }> = await ctx.runQuery(internal.emailOutreach.draftJobs, { campaignId });
    const template: TemplateText | null = await ctx.runQuery(internal.emailOutreach.templateOf, { campaignId });
    for (let i = 0; i < jobs.length; i += 4) {
      await Promise.all(
        jobs.slice(i, i + 4).map(async (job) => {
          const d = template ? await fromTemplate(template, job.to, job.input) : await writeDraft(job.input);
          await ctx.runMutation(internal.emailOutreach.fillDraft, { emailId: job.emailId, subject: d.subject, body: d.body, followUps: d.followUps, by: d.by });
        }),
      );
    }
    await ctx.runMutation(internal.emailOutreach.doneDrafting, { campaignId });
  },
});

export const fillDraft = internalMutation({
  args: { emailId: v.id("outreachEmails"), subject: v.string(), body: v.string(), followUps: v.array(v.string()), by: v.union(v.literal("claude"), v.literal("template")) },
  handler: async (ctx, { emailId, subject, body, followUps, by }) => {
    const e = await ctx.db.get(emailId);
    if (!e || e.status !== "draft") return;
    await ctx.db.patch(emailId, { subject, body, by, writing: undefined });
    for (const [i, text] of followUps.entries()) {
      await ctx.db.insert("outreachEmails", {
        organizationId: e.organizationId,
        campaignId: e.campaignId,
        contactId: e.contactId,
        step: i + 1,
        to: e.to,
        subject: `Re: ${subject}`,
        body: text,
        sample: e.sample,
        by,
        status: "draft",
        replyToken: e.replyToken,
      });
    }
  },
});

export const doneDrafting = internalMutation({
  args: { campaignId: v.id("emailCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const c = await ctx.db.get(campaignId);
    if (c?.status !== "drafting") return;
    // A new lookup may have changed the recipient while drafts were written.
    const drafts = await ctx.db.query("outreachEmails").withIndex("by_campaign", q => q.eq("campaignId", campaignId)).collect();
    for (const e of drafts) {
      if (e.step || e.status !== "draft") continue;
      const contact = await ctx.db.get(e.contactId);
      if (!contact || !recipientStillMatches(contact, e.to)) await dropFromCampaign(ctx, campaignId, e.contactId);
    }
    await ctx.db.patch(campaignId, { status: "review" });
  },
});

async function campaignOf(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">, campaignId: Id<"emailCampaigns">) {
  const campaign = await ctx.db.get(campaignId);
  if (!campaign || campaign.organizationId !== organizationId) fail("NOT_FOUND", "No such email batch");
  return campaign;
}

/** The drawer: each owner's drafts (or sends), the mailbox, and when the batch would go if approved now. */
export const campaign = query({
  args: { organizationId: v.id("organizations"), campaignId: v.id("emailCampaigns") },
  handler: async (ctx, { organizationId, campaignId }) => {
    const { organization } = await requireMember(ctx, organizationId);
    const campaign = await campaignOf(ctx, organizationId, campaignId);
    const emails = (await ctx.db.query("outreachEmails").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).collect()).filter((e) => e.status !== "cancelled");
    const byContact = new Map<Id<"outreachContacts">, Doc<"outreachEmails">[]>();
    for (const e of emails) byContact.set(e.contactId, [...(byContact.get(e.contactId) ?? []), e]);
    const owners = [];
    const dnc = campaign.scoutRun && await listsState(ctx);
    for (const [contactId, list] of byContact) {
      const c = await ctx.db.get(contactId);
      if (!c) continue;
      const first = list.find((e) => e.step === 0);
      const context = first?.listContext;
      let scout = first?.scout?.result;
      if (campaign.scoutRun && first && (!scout || first.scout?.recipient !== first.to ||
          c.organizationId !== organizationId || c.email?.state === "opted_out" ||
          !scoutMatches(c, first.to, scout.status === "valid") || await optedOut(ctx, organizationId, first.to)))
        scout = { status: "blocked", score: 0, reason: "Recipient changed or suppressed." };
      if (scout?.phone && dnc && (await onDoNotCall(ctx, scout.phone.number.slice(2), dnc) ||
          c.phones?.some(p => (p.dnc || p.litigator) && businessPhone(p.number) === scout?.phone?.number)))
        scout = { ...scout, phone: undefined };
      if (scout?.alternate && (await optedOut(ctx, organizationId, scout.alternate.email) ||
          await reservedAddress(ctx, organizationId, scout.alternate.email, first?._id)))
        scout = { ...scout, alternate: undefined, score: 0, reason: "Alternative no longer eligible." };
      owners.push({
        contactId,
        name: recipientStillMatches(c, list[0].to) ? c.person?.name ?? c.name : c.name,
        company: c.company,
        property: tidyCase(context ? context.property?.address : c.property?.address),
        to: list[0].to,
        researchNote: campaign.imported ? c.why : undefined,
        scout,
        sample: Boolean(list[0].sample),
        replied: c.email?.state === "replied",
        emails: list.sort((a, b) => a.step - b.step).map((e) => ({ id: e._id, step: e.step, subject: e.subject, body: e.body, status: e.status, writing: Boolean(e.writing), sendAt: e.sendAt, sentAt: e.sentAt, error: e.error })),
      });
    }
    const mailbox = await liveMailbox(ctx, organizationId);
    if (campaign.scoutRun) owners.sort((a, b) => (b.scout?.score ?? 0) - (a.scout?.score ?? 0));
    const firsts = owners.filter((o) => o.emails[0]?.status === "draft").length;
    let schedule: { first: number; last: number; days: number } | null = null;
    if (mailbox && firsts > 0) {
      const { booked, last } = await bookedDays(ctx, organizationId);
      const times = plan(firsts, { now: Date.now(), cap: warmupFor(mailbox, Date.now()).limit, booked, after: last, rand: () => 0.5 });
      schedule = { first: times[0], last: times[times.length - 1], days: new Set(times.map(centralDay)).size };
    }
    return {
      id: campaign._id,
      status: campaign.status,
      followUps: campaign.followUps,
      owners,
      writing: owners.filter((o) => o.emails[0]?.writing).length,
      mailbox: mailbox ? { email: mailbox.email, dailyCap: warmupFor(mailbox, Date.now()).limit } : null,
      postal: postalOf(organization) ?? null,
      footer: footerOf(organization),
      schedule,
    };
  },
});

export const editDraft = mutation({
  args: { organizationId: v.id("organizations"), emailId: v.id("outreachEmails"), subject: v.optional(v.string()), body: v.optional(v.string()) },
  handler: async (ctx, { organizationId, emailId, subject, body }) => {
    await requireMember(ctx, organizationId, "admin");
    const e = await ctx.db.get(emailId);
    if (!e || e.organizationId !== organizationId) fail("NOT_FOUND", "No such email");
    if (e.status !== "draft" && e.status !== "waiting") fail("INVALID", "That email has already gone");
    const patch: Partial<Doc<"outreachEmails">> = {};
    if (subject !== undefined) patch.subject = subject.trim().slice(0, 120) || e.subject;
    if (body !== undefined) patch.body = body.trim().slice(0, 4000) || e.body;
    await ctx.db.patch(emailId, patch);
    // The follow-ups keep the first email's subject, as replies in its thread.
    if (e.step === 0 && patch.subject) {
      for (const f of await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", e.contactId)).collect()) {
        if (f.campaignId === e.campaignId && f.step > 0 && (f.status === "draft" || f.status === "waiting")) await ctx.db.patch(f._id, { subject: `Re: ${patch.subject}` });
      }
    }
    return null;
  },
});

/** Takes an owner out of the batch before it goes. */
export const removeOwner = mutation({
  args: { organizationId: v.id("organizations"), campaignId: v.id("emailCampaigns"), contactId: v.id("outreachContacts") },
  handler: async (ctx, { organizationId, campaignId, contactId }) => {
    await requireMember(ctx, organizationId, "admin");
    await campaignOf(ctx, organizationId, campaignId);
    await dropFromCampaign(ctx, campaignId, contactId);
    return null;
  },
});

async function dropFromCampaign(ctx: MutationCtx, campaignId: Id<"emailCampaigns">, contactId: Id<"outreachContacts">) {
  let sent = false;
  for (const e of await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect()) {
    if (e.campaignId !== campaignId) continue;
    if (e.status === "sent") sent = true;
    else if (e.status !== "cancelled" && e.status !== "failed") await ctx.db.patch(e._id, { status: "cancelled" });
  }
  const c = await ctx.db.get(contactId);
  if (c && !sent && (c.email?.state === "drafted" || c.email?.state === "scheduled")) await ctx.db.patch(contactId, { email: undefined, updatedAt: nowIso() });
}

/** Closes the drawer without sending: the drafts go, and the owners can be emailed later. */
export const discard = mutation({
  args: { organizationId: v.id("organizations"), campaignId: v.id("emailCampaigns") },
  handler: async (ctx, { organizationId, campaignId }) => {
    await requireMember(ctx, organizationId, "admin");
    const campaign = await campaignOf(ctx, organizationId, campaignId);
    if (campaign.status !== "drafting" && campaign.status !== "review") return null;
    const contactIds = new Set((await ctx.db.query("outreachEmails").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).collect()).map((e) => e.contactId));
    for (const id of contactIds) await dropFromCampaign(ctx, campaignId, id);
    await ctx.db.patch(campaignId, { status: "cancelled" });
    return null;
  },
});

/** "Approve and send": the first emails planned out over working days within the limit; the follow-ups wait for theirs to go. */
export const approve = mutation({
  args: { organizationId: v.id("organizations"), campaignId: v.id("emailCampaigns") },
  handler: async (ctx, { organizationId, campaignId }) => {
    const { organization } = await requireMember(ctx, organizationId, "admin");
    const campaign = await campaignOf(ctx, organizationId, campaignId);
    if (campaign.status !== "review" && campaign.status !== "drafting") fail("INVALID", "This batch has already been approved");
    const mailbox = await liveMailbox(ctx, organizationId);
    if (!mailbox) fail("INVALID", "Connect Gmail first");
    if (!postalOf(organization)) fail("INVALID", "Add the company's street address first: the law asks every email to carry it");
    const emails = (await ctx.db.query("outreachEmails").withIndex("by_campaign", (q) => q.eq("campaignId", campaignId)).collect()).filter((e) => e.status === "draft");
    if (emails.some((e) => e.writing)) fail("INVALID", "Still writing; one moment");
    const firsts = emails.filter((e) => e.step === 0);
    if (firsts.length === 0) fail("INVALID", "No emails left in this batch");
    for (const e of firsts) {
      if (campaign.scoutRun && (e.scout?.recipient !== e.to || e.scout.result.status !== "valid" ||
          !e.scout.result.checkedAt || !e.scout.result.provider))
        fail("INVALID", "Scout needs a verified address for every remaining draft.");
      const contact = await ctx.db.get(e.contactId);
      if (!contact || contact.organizationId !== organizationId || !recipientStillMatches(contact, e.to))
        fail("INVALID", "A recipient changed. Remove that recipient before approval.");
      if (campaign.imported) {
        if (contact.email?.state !== "drafted" ||
            contact.status !== "new" || addressFor(contact.emails, contact.person?.name) !== e.to || await optedOut(ctx, organizationId, e.to)) {
          fail("INVALID", "A recipient changed or opted out. Remove that recipient before approval.");
        }
      }
      if (!(await stillLand(ctx, e))) fail("INVALID", `The parcel ${e.listContext?.property?.address ?? "on this draft"} no longer matches. Remove its owner from this batch before approving.`);
    }
    const { booked, last } = await bookedDays(ctx, organizationId);
    const times = plan(firsts.length, { now: Date.now(), cap: warmupFor(mailbox, Date.now()).limit, booked, after: last });
    const now = nowIso();
    for (const [i, e] of firsts.entries()) {
      await ctx.db.patch(e._id, { status: "scheduled", sendAt: times[i] });
      await ctx.db.patch(e.contactId, { email: { state: "scheduled", at: now }, updatedAt: now });
    }
    for (const e of emails) if (e.step > 0) await ctx.db.patch(e._id, { status: "waiting" });
    await ctx.db.patch(campaignId, { status: "sending", approvedAt: now });
    return { count: firsts.length, first: times[0], last: times[times.length - 1] };
  },
});

// ---- Sending ----

export const due = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) =>
    (await ctx.db.query("outreachEmails").withIndex("by_status_and_send_at", (q) => q.eq("status", "scheduled").lte("sendAt", now)).take(SEND_PER_RUN)).map((e) => e._id),
});

/**
 * One send, taken for sending: checked once more (the owner hasn't replied
 * or unsubscribed, the mailbox is still connected) and marked "sending" so a
 * second run doesn't take it too. A sample address goes through as sent
 * without leaving. Returns what the action needs, or null to skip it.
 */
export const claim = internalMutation({
  args: { emailId: v.id("outreachEmails") },
  handler: async (ctx, { emailId }) => {
    const e = await ctx.db.get(emailId);
    if (!e || e.status !== "scheduled") return null;
    const contact = await ctx.db.get(e.contactId);
    if (!contact || contact.email?.state === "replied" || contact.email?.state === "opted_out" || (await optedOut(ctx, e.organizationId, e.to))) {
      await ctx.db.patch(emailId, { status: "cancelled" });
      return null;
    }
    const first = e.step > 0 ? (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", e.contactId)).collect()).find((x) => x.campaignId === e.campaignId && x.step === 0) : undefined;
    if (!recipientStillMatches(contact, e.to) || !(await stillLand(ctx, first ?? e, contact))) {
      await dropFromCampaign(ctx, e.campaignId, e.contactId);
      return null;
    }
    const mailbox = await liveMailbox(ctx, e.organizationId);
    if (!mailbox) {
      await ctx.db.patch(emailId, { status: "paused" });
      return null;
    }
    const org = (await ctx.db.get(e.organizationId))!;
    if (!postalOf(org)) {
      await ctx.db.patch(emailId, { status: "paused", error: "The company's street address is missing" });
      return null;
    }
    if (e.sample) {
      await sent(ctx, e, { gmailId: undefined, threadId: undefined, messageId: undefined });
      return null;
    }
    // Recheck inside the atomic claim. Old schedules, retries and concurrent
    // workers all share today's allowance, including sends already in flight.
    const now = Date.now();
    if ((e.sendAt ?? 0) > now) return null;
    const state = warmupFor(mailbox, now);
    const { booked } = await bookedDays(ctx, e.organizationId, false);
    if (!isOpen(now) || (booked[state.day] ?? 0) >= state.limit) {
      await replan(ctx, e.organizationId, "scheduled");
      return null;
    }
    await ctx.db.patch(emailId, { status: "sending", senderMailboxId: mailbox._id });
    if (state.limit !== (mailbox.warmup?.limit ?? 5)) {
      await ctx.db.patch(mailbox._id, { warmup: state });
      await replan(ctx, e.organizationId, "scheduled");
    }
    const domain = process.env.REPLY_DOMAIN ?? "webbleads.com";
    return {
      mailbox: { id: mailbox._id, email: mailbox.email, name: mailbox.name, refreshTokenEnc: mailbox.refreshTokenEnc, accessToken: mailbox.accessToken, accessExpiresAt: mailbox.accessExpiresAt },
      fromName: mailbox.name ? `${mailbox.name} (${org.name})` : org.name,
      to: e.to,
      subject: e.subject,
      body: e.body,
      footer: footerOf(org),
      unsubscribeUrl: `${apiOrigin()}/u/${e.replyToken}`,
      replyTo: replyAddress(e.replyToken),
      messageId: `<${e.replyToken}.${e.step}@${domain}>`,
      inReplyTo: first ? (first.messageId ?? `<${e.replyToken}.0@${domain}>`) : undefined,
      threadId: first?.threadId,
    };
  },
});

/** A send gone: the owner marked emailed, and after a first email, its follow-ups planned from the day it went. */
async function sent(ctx: MutationCtx, e: Doc<"outreachEmails">, ids: { gmailId?: string; threadId?: string; messageId?: string }) {
  const now = nowIso();
  await ctx.db.patch(e._id, { status: "sent", sentAt: now, error: undefined, ...ids });
  await ctx.db.patch(e.contactId, { email: { state: "emailed", at: now }, updatedAt: now });
  if (e.step !== 0) return;
  const campaign = await ctx.db.get(e.campaignId);
  const days = campaign?.followUps ?? [];
  const mailbox = await liveMailbox(ctx, e.organizationId);
  const waiting = (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", e.contactId)).collect()).filter((x) => x.campaignId === e.campaignId && x.status === "waiting");
  for (const f of waiting) {
    const after = days[f.step - 1];
    if (after === undefined) continue;
    const { booked } = await bookedDays(ctx, e.organizationId);
    const [at] = plan(1, { now: Date.now() + after * DAY_MS, cap: mailbox ? warmupFor(mailbox, Date.now()).limit : 5, booked });
    await ctx.db.patch(f._id, { status: "scheduled", sendAt: at, ...(ids.threadId ? { threadId: ids.threadId } : {}) });
  }
}

async function noteHealth(ctx: MutationCtx, e: Doc<"outreachEmails">, event: "accepted" | "error" | "unsubscribe") {
  if (!e.senderMailboxId || e.sample) return;
  const box = await liveMailbox(ctx, e.organizationId);
  if (!box) return;
  const sender = box._id === e.senderMailboxId ? box : await ctx.db.get(e.senderMailboxId);
  if (sender?.email !== box.email) return;
  const warmup = recordHealth(box, Date.now(), event);
  await ctx.db.patch(box._id, { warmup });
  if (warmup.limit !== (box.warmup?.limit ?? 5)) await replan(ctx, e.organizationId, "scheduled");
}

export const markSent = internalMutation({
  args: { emailId: v.id("outreachEmails"), gmailId: v.string(), threadId: v.string(), messageId: v.string() },
  handler: async (ctx, { emailId, ...ids }) => {
    const e = await ctx.db.get(emailId);
    if (!e || e.status === "sent") return;
    await noteHealth(ctx, e, "accepted");
    await sent(ctx, e, ids);
  },
});

/** A send that didn't go: tried once more a little later, then left failed with Google's reason. */
export const markFailed = internalMutation({
  args: { emailId: v.id("outreachEmails"), error: v.string() },
  handler: async (ctx, { emailId, error }) => {
    const e = await ctx.db.get(emailId);
    if (!e) return;
    const tries = (e.tries ?? 0) + 1;
    // Release the in-flight slot before reserving the retry at the reduced limit.
    await ctx.db.patch(emailId, { status: "failed", tries, error });
    await noteHealth(ctx, e, "error");
    if (tries >= 2) return;
    const mailbox = await liveMailbox(ctx, e.organizationId);
    if (!mailbox) {
      await ctx.db.patch(emailId, { status: "paused" });
      return;
    }
    const { booked } = await bookedDays(ctx, e.organizationId);
    const [sendAt] = plan(1, { now: Date.now() + RETRY_MS, cap: warmupFor(mailbox, Date.now()).limit, booked });
    await ctx.db.patch(emailId, { status: "scheduled", sendAt });
  },
});

/** Google took the permission back: the mailbox shows as lost, and every send waits for a reconnect. */
export const mailboxLost = internalMutation({
  args: { mailboxId: v.id("mailboxes"), error: v.string() },
  handler: async (ctx, { mailboxId, error }) => {
    const m = await ctx.db.get(mailboxId);
    if (!m || m.revokedAt) return;
    await ctx.db.patch(mailboxId, { revokedAt: nowIso(), lastError: `Gmail stopped allowing sends (${error}). Connect it again.` });
    await pauseAll(ctx, m.organizationId);
  },
});

export const saveAccess = internalMutation({
  args: { mailboxId: v.id("mailboxes"), accessToken: v.string(), accessExpiresAt: v.number() },
  handler: async (ctx, { mailboxId, ...access }) => {
    await ctx.db.patch(mailboxId, access);
  },
});

const testArgs = { organizationId: v.id("organizations"), to: v.string(), expectedFrom: v.string() };

// Reserve before contacting Google so concurrent taps cannot send twice.
export const reserveTest = internalMutation({
  args: testArgs,
  handler: async (ctx, { organizationId, to, expectedFrom }) => {
    const { organization } = await requireMember(ctx, organizationId, "admin");
    const box = await liveMailbox(ctx, organizationId);
    if (!box || box.email !== expectedFrom) fail("INVALID", "Check the connected Gmail address and try again.");
    if (!postalOf(organization)) fail("INVALID", "Add your company's street address under General first.");
    const recipient = to.trim().toLowerCase();
    if (!validRecipient(recipient)) {
      fail("INVALID", "Enter one valid email address.");
    }
    if (await optedOut(ctx, organizationId, recipient)) fail("INVALID", "That address has opted out.");
    const now = Date.now();
    const attempts = (box.testAttempts ?? []).filter(at => now - at < 86_400_000);
    if (attempts.length >= 5) fail("INVALID", "Only five tests are allowed in 24 hours.");
    if (attempts.some(at => now - at < 60_000)) fail("INVALID", "Wait a minute between tests.");
    await ctx.db.patch(box._id, { testAttempts: [...attempts, now] });
    return {
      recipient, refreshTokenEnc: box.refreshTokenEnc, footer: footerOf(organization),
      from: { email: box.email, name: box.name ? `${box.name} (${organization.name})` : organization.name },
    };
  },
});

export const sendTest = action({
  args: testArgs,
  handler: async (ctx, args): Promise<null> => {
    const job = await ctx.runMutation(internal.emailOutreach.reserveTest, args);
    try {
      const token = await refreshAccess(await open(job.refreshTokenEnc));
      await sendRaw(token.access, rawMessage({
        from: job.from, to: job.recipient, footer: job.footer,
        subject: "Webb Leads delivery test",
        body: "This is a one-time test of your Outreach Gmail connection. No reply is needed.",
        messageId: `<${randomToken()}@webbleads.com>`,
        unsubscribeUrl: null,
      }));
    } catch (err) {
      if (isRevoked(err)) fail("INVALID", "Reconnect Gmail before sending another test.");
      fail("INVALID", "Gmail did not confirm the send. Check the inbox and spam before trying again.");
    }
    return null;
  },
});

/** Every five minutes (crons.ts): the sends whose time has come, from each company's own Gmail. */
export const sendDue = internalAction({
  args: {},
  handler: async (ctx) => {
    const ids = await ctx.runQuery(internal.emailOutreach.due, { now: Date.now() });
    let sentCount = 0;
    const access = new Map<string, string>();
    for (const emailId of ids) {
      const job = await ctx.runMutation(internal.emailOutreach.claim, { emailId });
      if (!job) continue;
      try {
        let token = access.get(job.mailbox.id) ?? (job.mailbox.accessToken && (job.mailbox.accessExpiresAt ?? 0) > Date.now() + 60_000 ? job.mailbox.accessToken : undefined);
        if (!token) {
          const fresh = await refreshAccess(await open(job.mailbox.refreshTokenEnc));
          token = fresh.access;
          await ctx.runMutation(internal.emailOutreach.saveAccess, { mailboxId: job.mailbox.id, accessToken: fresh.access, accessExpiresAt: fresh.expiresAt });
        }
        access.set(job.mailbox.id, token);
        const raw = rawMessage({
          from: { name: job.fromName, email: job.mailbox.email },
          to: job.to,
          subject: job.subject,
          body: job.body,
          footer: job.footer,
          unsubscribeUrl: job.unsubscribeUrl,
          replyTo: job.replyTo,
          messageId: job.messageId,
          inReplyTo: job.inReplyTo,
        });
        const out = await sendRaw(token, raw, job.threadId);
        await ctx.runMutation(internal.emailOutreach.markSent, { emailId, gmailId: out.id, threadId: out.threadId, messageId: job.messageId });
        sentCount++;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (isRevoked(e)) {
          await ctx.runMutation(internal.emailOutreach.mailboxLost, { mailboxId: job.mailbox.id, error: message });
          access.delete(job.mailbox.id);
        } else await ctx.runMutation(internal.emailOutreach.markFailed, { emailId, error: message });
      }
    }
    return { sent: sentCount };
  },
});

// ---- Unsubscribe and replies ----

/** An unsubscribe from an email's link: never emailed again by that company, and nothing more goes. */
export const optOut = internalMutation({
  args: { token: v.string(), how: v.optional(v.union(v.literal("unsubscribe"), v.literal("reply"))) },
  handler: async (ctx, { token, how = "unsubscribe" }) => {
    const e = await ctx.db.query("outreachEmails").withIndex("by_reply_token", (q) => q.eq("replyToken", token)).first();
    if (!e) return null;
    const org = await ctx.db.get(e.organizationId);
    if (!(await optedOut(ctx, e.organizationId, e.to))) {
      await ctx.db.insert("emailOptOuts", { organizationId: e.organizationId, email: e.to.toLowerCase(), at: nowIso(), how });
      await noteHealth(ctx, e, "unsubscribe");
    }
    await stopFor(ctx, e.contactId);
    const c = await ctx.db.get(e.contactId);
    if (c && c.email?.state !== "replied") await ctx.db.patch(e.contactId, { email: { state: "opted_out", at: nowIso() }, updatedAt: nowIso() });
    return { company: org?.name ?? "the sender" };
  },
});

/** Nothing more goes to this owner: every send not yet gone is cancelled. */
async function stopFor(ctx: MutationCtx, contactId: Id<"outreachContacts">) {
  for (const x of await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect()) {
    if (x.status === "scheduled" || x.status === "waiting" || x.status === "paused" || x.status === "draft") await ctx.db.patch(x._id, { status: "cancelled" });
  }
}

/**
 * An owner answered an outreach email, however it was sent (the company's
 * Gmail, or the sending tool): nothing more goes to them, they're marked
 * Replied with their words, sent to Leads with the reply, and the contractor
 * is told by email. "Remove me" also opts the address out.
 */
export async function ownerReplied(ctx: MutationCtx, a: { contact: Doc<"outreachContacts">; listContext?: ListContext; to: string; by: Id<"users">; from: string; subject: string; words: string }): Promise<Id<"leads">> {
  const { contact, words } = a;
  const now = nowIso();
  await stopFor(ctx, contact._id);
  if (STOP_WORDS.test(words) && !(await optedOut(ctx, contact.organizationId, a.to))) await ctx.db.insert("emailOptOuts", { organizationId: contact.organizationId, email: a.to.toLowerCase(), at: now, how: "reply" });
  await ctx.db.patch(contact._id, { email: { state: "replied", at: now, replyText: words }, updatedAt: now });
  const current = (await ctx.db.get(contact._id))!;
  const leadId = await leadFromReply(ctx, withListContext(current, a.listContext), a.by, words);
  // The contractor hears at their connected Gmail, or at their own login's address.
  const tell = (await lastMailbox(ctx, contact.organizationId))?.email ?? (await ctx.db.get(a.by))?.email;
  if (tell) {
    await ctx.scheduler.runAfter(0, internal.emailOutreach.tellContractor, {
      to: tell,
      owner: recipientStillMatches(contact, a.to) ? contact.person?.name ?? contact.name : contact.name,
      company: contact.company,
      from: a.from,
      subject: a.subject,
      words,
      leadUrl: `${siteUrl()}/leads?lead=${leadId}`,
    });
  }
  return leadId;
}

/** An address that asked not to be emailed again by this company, by any route. */
export async function optOutAddress(ctx: MutationCtx, organizationId: Id<"organizations">, email: string, how: "unsubscribe" | "reply" = "unsubscribe") {
  if (!(await optedOut(ctx, organizationId, email))) await ctx.db.insert("emailOptOuts", { organizationId, email: email.toLowerCase(), at: nowIso(), how });
}

const STOP_WORDS = /\b(unsubscribe|remove me|stop emailing|do not (contact|email)|don'?t (contact|email))\b/i;

/**
 * An owner's reply, from the reply address (http.ts /email/inbound): marked
 * Replied with their words, their follow-ups stopped, sent to Leads with the
 * reply, and the contractor told by email so they can answer from Gmail. An
 * out-of-office note changes nothing; "remove me" also opts them out.
 */
export const recordReply = internalMutation({
  args: { token: v.string(), from: v.string(), subject: v.optional(v.string()), text: v.string(), headers: v.optional(v.record(v.string(), v.string())) },
  handler: async (ctx, { token, from, subject, text, headers }) => {
    const e = await ctx.db.query("outreachEmails").withIndex("by_reply_token", (q) => q.eq("replyToken", token)).first();
    if (!e) return { ok: false as const, why: "unknown token" };
    if (isAutoReply(subject, headers)) return { ok: false as const, why: "auto-reply" };
    const contact = await ctx.db.get(e.contactId);
    if (!contact) return { ok: false as const, why: "owner gone" };
    const words = replyText(text) || "(no text)";
    const campaign = await ctx.db.get(e.campaignId);
    if (STOP_WORDS.test(words) && !(await optedOut(ctx, e.organizationId, e.to))) await noteHealth(ctx, e, "unsubscribe");
    const leadId = await ownerReplied(ctx, { contact, listContext: e.listContext, to: e.to, by: campaign!.createdBy, from, subject: subject ?? e.subject, words });
    return { ok: true as const, leadId };
  },
});

/** The reply, to the contractor's own inbox: Reply-To is the owner, so answering from Gmail reaches them. */
export const tellContractor = internalAction({
  args: { to: v.string(), owner: v.string(), company: v.optional(v.string()), from: v.string(), subject: v.string(), words: v.string(), leadUrl: v.string() },
  handler: async (_ctx, a) => {
    const who = a.company && a.company !== a.owner ? `${a.owner} (${a.company})` : a.owner;
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    await sendEmail([a.to], {
      subject: `${who} replied: ${a.subject.replace(/^re:\s*/i, "")}`,
      text: `${who} replied to your email:\n\n${a.words}\n\nReply to this email to answer them from your own inbox. They're on your Leads page now: ${a.leadUrl}`,
      html: `<p>${esc(who)} replied to your email:</p><blockquote style="margin:0 0 16px;padding:8px 12px;border-left:3px solid #ccc;color:#333">${esc(a.words).replace(/\n/g, "<br>")}</blockquote><p>Reply to this email to answer them from your own inbox. They're on your <a href="${a.leadUrl}">Leads page</a> now.</p>`,
      replyTo: a.from,
    });
  },
});

// ---- For the owners on the Outreach page ----

/** An owner's emails, newest batch first, for their sheet. */
export const ofOwner = query({
  args: { organizationId: v.id("organizations"), contactId: v.id("outreachContacts") },
  handler: async (ctx, { organizationId, contactId }) => {
    await requireMember(ctx, organizationId);
    const c = await ctx.db.get(contactId);
    if (!c || c.organizationId !== organizationId) return null;
    const emails = (await ctx.db.query("outreachEmails").withIndex("by_contact", (q) => q.eq("contactId", contactId)).collect())
      .filter((e) => e.status !== "cancelled" && e.status !== "draft")
      .sort((a, b) => (a.sentAt ?? String(a.sendAt ?? "")).localeCompare(b.sentAt ?? String(b.sendAt ?? "")) || a.step - b.step);
    return {
      state: c.email?.state,
      replyText: c.email?.replyText,
      repliedAt: c.email?.state === "replied" ? c.email.at : undefined,
      emails: emails.map((e) => ({ id: e._id, step: e.step, to: e.to, subject: e.subject, body: e.body, status: e.status, sendAt: e.sendAt, sentAt: e.sentAt, sample: Boolean(e.sample), error: e.error })),
    };
  },
});

// ---- Where email stands (from a cloud session: counts only) ----

const READY_PAGE = 300;

/** One page of a company's owners: how many can be emailed now, and why the others can't. */
export const readinessPage = internalQuery({
  args: { organizationId: v.id("organizations"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { organizationId, cursor }) => {
    const page = await ctx.db.query("outreachContacts").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).paginate({ cursor, numItems: READY_PAGE });
    const counts: Record<string, number> = {};
    const add = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);
    for (const c of page.page) {
      if ((c.emails ?? []).length === 0) {
        // A named person and no address: who an email finder (LeadMagic, Hunter) can help.
        if (c.person && !isSampleRun(c)) add("personNoEmail");
        continue;
      }
      add("withEmail");
      const to = addressFor(c.emails, c.person?.name);
      const state = c.email?.state;
      if (state === "opted_out") add("opted_out");
      else if (state === "emailed" || state === "replied") add("emailed");
      else if (state === "scheduled" || state === "drafted") add("in_progress");
      else if (!to) add("bad_email");
      else if (isSampleRun(c) || isSampleAddress(to)) add("sample");
      else if (await optedOut(ctx, organizationId, to)) add("opted_out");
      else {
        add("ready");
        if ((c.emails ?? []).some((e) => e.email === to && e.verified === true)) add("readyVerified");
        if (c.person) add("readyWithPerson");
      }
    }
    return { counts, cursor: page.continueCursor, done: page.isDone };
  },
});

/** The company's mailbox and the server's email setup: what's missing before sending. */
async function loadReadiness(ctx: QueryCtx, { organizationId }: { organizationId?: Id<"organizations"> }) {
    const orgs = organizationId ? [organizationId] : (await ctx.db.query("organizations").take(50)).map((o) => o._id);
    const companies = [];
    for (const id of orgs) {
      const has = await ctx.db.query("outreachContacts").withIndex("by_organization", (q) => q.eq("organizationId", id)).first();
      if (!has && !organizationId) continue;
      const org = await ctx.db.get(id);
      const live = await liveMailbox(ctx, id);
      const last = live ?? (await lastMailbox(ctx, id));
      companies.push({
        organizationId: id,
        gmailConnected: Boolean(live),
        gmailLost: !live && Boolean(last?.revokedAt),
        dailyCap: live ? warmupFor(live, Date.now()).limit : null,
        postalAddress: Boolean(org && postalOf(org)),
      });
    }
    return {
      setupMissing: setupMissing(),
      replies: Boolean(process.env.REPLY_DOMAIN),
      replyWebhook: Boolean(process.env.RESEND_WEBHOOK_SECRET),
      addressCheck: Boolean(process.env.ZEROBOUNCE_API_KEY),
      emailFinder: Boolean(process.env.LEADMAGIC_API_KEY),
      sendingTool: Boolean(process.env.SMARTLEAD_API_KEY),
      companies,
    };
}

export const readinessSetup = internalQuery({
  args: { organizationId: v.optional(v.id("organizations")) },
  handler: loadReadiness,
});

/** Where email outreach stands for each company with owners: setup, mailbox, and owners ready to email. Counts only. */
export const readiness = internalAction({
  args: { organizationId: v.optional(v.id("organizations")) },
  handler: async (ctx, { organizationId }) => {
    const setup: Awaited<ReturnType<typeof loadReadiness>> = await ctx.runQuery(internal.emailOutreach.readinessSetup, { organizationId });
    const companies = [];
    for (const co of setup.companies) {
      const owners: Record<string, number> = {};
      let cursor: string | null = null;
      for (let i = 0; i < 1000; i++) {
        const page: { counts: Record<string, number>; cursor: string; done: boolean } = await ctx.runQuery(internal.emailOutreach.readinessPage, { organizationId: co.organizationId, cursor });
        for (const [k, n] of Object.entries(page.counts)) owners[k] = (owners[k] ?? 0) + n;
        if (page.done) break;
        cursor = page.cursor;
      }
      companies.push({ ...co, owners });
    }
    return { ...setup, companies };
  },
});

// ---- Checking saved addresses before they're emailed ----

/** How many of one owner's addresses a run checks: a dead first one gives way to the next. */
const CHECK_PER_OWNER = 3;
/** A run stops taking on owners after this long, well inside an action's ten minutes. */
const CHECK_BUDGET_MS = 7 * 60 * 1000;

/** An owner's addresses still worth checking, in the order they'd be emailed: not flagged, not checked before. */
const uncheckedOf = (c: Doc<"outreachContacts">) => {
  const ok = (c.emails ?? []).filter((e) => e.nameMatch !== false && e.verified !== false && e.grade !== "F");
  // An address already known good is the one that gets emailed: nothing to check.
  if (ok.some((e) => e.verified === true)) return [];
  // The first of them has had its check and is kept: the owner is emailed there.
  if (ok[0]?.checked) return [];
  return ok.filter((e) => !e.checked && !isSampleAddress(e.email)).map((e) => e.email);
};

/** One page of a company's owners: those whose address hasn't been checked, with the addresses to check. */
export const uncheckedPage = internalQuery({
  args: { organizationId: v.id("organizations"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { organizationId, cursor }) => {
    const page = await ctx.db.query("outreachContacts").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).paginate({ cursor, numItems: READY_PAGE });
    const owners: Array<{ id: Id<"outreachContacts">; emails: string[] }> = [];
    for (const c of page.page) {
      const state = c.email?.state;
      if (state === "opted_out" || state === "emailed" || state === "replied" || isSampleRun(c)) continue;
      const emails = uncheckedOf(c).slice(0, CHECK_PER_OWNER);
      if (emails.length) owners.push({ id: c._id, emails });
    }
    return { owners, cursor: page.continueCursor, done: page.isDone };
  },
});

/** What the checker said about an owner's addresses: good ones verified, dead ones flagged, the rest marked as checked. */
export const saveAddressChecks = internalMutation({
  args: { contactId: v.id("outreachContacts"), verdicts: v.array(v.object({ email: v.string(), verdict: v.string() })) },
  handler: async (ctx, { contactId, verdicts }) => {
    const c = await ctx.db.get(contactId);
    if (!c) return;
    const by = new Map(verdicts.map((x) => [x.email, x.verdict]));
    const emails = (c.emails ?? []).map((e) => {
      const verdict = by.get(e.email);
      if (!verdict) return e;
      if (verdict === "valid") return { ...e, verified: true };
      if (verdict === "invalid") return { ...e, verified: false };
      return { ...e, checked: verdict };
    });
    await ctx.db.patch(contactId, { emails, updatedAt: nowIso() });
  },
});

/**
 * Runs the saved addresses that were never checked through the deliverability
 * checker, so a dead one isn't emailed. Paid, a check an address: `dryRun`
 * says how many it would check. Counts only; run it again while `left` is above 0.
 */
export const checkAddresses = internalAction({
  args: { organizationId: v.optional(v.id("organizations")), limit: v.optional(v.number()), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { organizationId, limit = 300, dryRun }) => {
    const checker = verifier(process.env);
    const setup = await ctx.runQuery(internal.emailOutreach.readinessSetup, { organizationId });
    const owners: Array<{ id: Id<"outreachContacts">; emails: string[] }> = [];
    for (const co of setup.companies) {
      let cursor: string | null = null;
      for (let i = 0; i < 1000; i++) {
        const page: { owners: Array<{ id: Id<"outreachContacts">; emails: string[] }>; cursor: string; done: boolean } = await ctx.runQuery(internal.emailOutreach.uncheckedPage, { organizationId: co.organizationId, cursor });
        owners.push(...page.owners);
        if (page.done) break;
        cursor = page.cursor;
      }
    }
    const counts = { owners: owners.length, checked: 0, valid: 0, invalid: 0, unsure: 0, left: owners.length };
    if (dryRun) return { ...counts, dryRun: true, connected: checker.connected };
    if (!checker.connected) return { ...counts, stopped: "The address checker isn't connected (ZEROBOUNCE_API_KEY)" };
    const started = Date.now();
    let stopped: string | undefined;
    for (const owner of owners.slice(0, limit)) {
      if (Date.now() - started > CHECK_BUDGET_MS) break;
      const verdicts: Array<{ email: string; verdict: Verdict }> = [];
      try {
        for (const email of owner.emails) {
          const verdict = await checker.verify(email);
          verdicts.push({ email, verdict });
          counts.checked++;
          if (verdict === "valid") counts.valid++;
          else if (verdict === "invalid") counts.invalid++;
          else counts.unsure++;
          // A live or can't-say address is where the owner is emailed: the rest aren't needed.
          if (verdict !== "invalid") break;
        }
      } catch (e) {
        // No credit, a bad key or the checker down: keep what was learned and stop there.
        stopped = e instanceof Error ? e.message : String(e);
      }
      if (verdicts.length) await ctx.runMutation(internal.emailOutreach.saveAddressChecks, { contactId: owner.id, verdicts });
      if (stopped) break;
      counts.left--;
    }
    return { ...counts, ...(stopped ? { stopped } : {}) };
  },
});

// Only reachable with deployment credentials. The agent runner accepts no user,
// organization ID, schedule, approval, verification status or function name.
const researchArgs = {
  sender: v.string(), company: v.string(), title: v.string(), county: v.string(), csv: v.string(),
};
type ResearchRequest = { sender: string; company: string; title: string; county: string; csv: string };
async function researchAccount(ctx: QueryCtx, { sender, company }: { sender: string; company: string }) {
  if (!validRecipient(sender) || !company.trim()) fail("INVALID", "Check research account.");
  const mailbox = await ctx.db.query("mailboxes").filter(q =>
    q.and(q.eq(q.field("email"), sender.toLowerCase()), q.eq(q.field("revokedAt"), undefined))).unique();
  if (!mailbox) fail("FORBIDDEN", "Missing mailbox.");
  const { organizationId, userId } = mailbox;
  const org = await ctx.db.get(organizationId);
  if (!org?.isActive || org.name !== company || !toolsUnlocked(org) || !await mailboxAdmin(ctx, mailbox) ||
      (await liveMailbox(ctx, organizationId))?._id !== mailbox._id) fail("FORBIDDEN", "Check company and mailbox admin.");
  return { organizationId, userId, mailboxId: mailbox._id };
}

async function mailboxAdmin(ctx: QueryCtx, { organizationId, userId }: Doc<"mailboxes">) {
  const member = await ctx.db.query("memberships").withIndex("by_organization_and_user", q =>
    q.eq("organizationId", organizationId).eq("userId", userId)).unique();
  // Same admin rule as requireMember(ctx, organizationId, "admin") for
  // the verified mailbox connector. Never accept a caller-supplied user.
  const connector = await ctx.db.get(userId);
  return !!connector && (isSuperAdmin(connector) || member?.role === "owner" || member?.role === "admin");
}
async function researchTarget(ctx: QueryCtx, request: ResearchRequest) {
  const { sender, company, title, county, csv } = request;
  if (!title.trim() || title.length > 100 || !county.trim() || county.length > 60 ||
      /[\r\n]/.test(title + county)) fail("INVALID", "Check list details.");
  const account = await researchAccount(ctx, request);
  const { organizationId } = account;
  const digest = await sha256(JSON.stringify([sender, company, title, county, csv]));
  const lists = await ctx.db.query("outreachLists").withIndex("by_organization", q => q.eq("organizationId", organizationId)).collect();
  const existing = lists.find(l => l.research?.digest === digest);
  return { ...account, digest, existing, titleTaken: lists.some(l => l.title.trim().toLowerCase() === title.trim().toLowerCase()) };
}

type Scout = NonNullable<NonNullable<Doc<"outreachLists">["research"]>["scout"]>;
function checkScout(scout: Scout, csv: string) {
  if (Object.values(scout).some(value => !value.trim() || value.length > 2000))
    fail("INVALID", "Provide a search, criteria and offer up to 2,000 characters each.");
  campaignRows(csv, true);
}
function sameScout(a: Scout | undefined, b: Scout) {
  return a?.prompt === b.prompt && a.criteria === b.criteria && a.offer === b.offer;
}

async function saveNewResearch(ctx: MutationCtx, request: ResearchRequest & { scout?: Scout },
  target: Awaited<ReturnType<typeof researchTarget>>, weekly = false) {
  const { organizationId, userId, digest, titleTaken } = target;
  if (titleTaken) fail("INVALID", "A list already uses this title.");
  const { ready, skipped } = await checkImport(ctx, organizationId, request.csv);
  // All or nothing. Never drop a recipient silently or refile an existing contact.
  if (skipped.length || ready.some(r => r.contactId)) fail("INVALID", "Check duplicate, suppressed or existing recipients.");
  await roomFor(ctx, organizationId, ready.length);
  const recipients = new Set(ready.map(r => r.to));
  const duplicate = weekly ? await weeklyDuplicates(ctx, organizationId, ready) : undefined;
  for await (const c of ctx.db.query("outreachContacts").withIndex("by_organization", q => q.eq("organizationId", organizationId))) {
    if (duplicate?.(c) || c.emails?.some(e => recipients.has(e.email.trim().toLowerCase()))) fail("INVALID", "Existing contact needs review.");
  }
  const { listId, campaignId } = await storeDrafts(ctx, organizationId, userId, ready,
    { title: request.title, county: request.county, digest, scout: request.scout });
  if (!listId) fail("INVALID", "Research list missing.");
  if (request.scout) {
    const emails = await campaignDrafts(ctx, campaignId);
    await startReview(ctx, campaignId, listId, digest, emails, new Map(), target, request.sender);
  }
  return { listId, count: ready.length };
}

export const createResearchList = internalMutation({
  args: { ...researchArgs, scout: v.optional(scoutBrief) },
  handler: async (ctx, request) => {
    const target = await researchTarget(ctx, request);
    if (request.scout) {
      checkScout(request.scout, request.csv);
      if (target.existing && !sameScout(target.existing.research?.scout, request.scout))
        fail("INVALID", "Search differs from the saved list.");
    }
    if (target.existing) return { state: "existing" };
    await saveNewResearch(ctx, request, target);
    return { state: "created" };
  },
});

// The exact original input identifies the list and guards against overwriting manual edits.
// Validate every row before patching any of them, including on a retry.
async function researchReview(ctx: QueryCtx, request: ResearchRequest, editCsv?: string) {
  const { existing: list, organizationId, userId } = await researchTarget(ctx, request);
  if (!list?.research || list.removing || list.archivedAt) fail("NOT_FOUND", "Missing research list.");
  const { campaignId } = list.research;
  const batch = await ctx.db.get(campaignId);
  const rows = campaignRows(request.csv);
  const emails = await ctx.db.query("outreachEmails").withIndex("by_campaign", q => q.eq("campaignId", campaignId)).collect();
  const members = await ctx.db.query("outreachMembers").withIndex("by_list", q => q.eq("listId", list._id)).collect();
  if (batch?.status !== "review" || batch.organizationId !== organizationId || batch.followUps.length || batch.approvedAt ||
      members.length !== rows.length || list.rowCount !== rows.length || emails.length !== rows.length ||
      new Set(emails.map(e => e.contactId)).size !== rows.length) fail("INVALID", "Check saved campaign.");
  const patches = [];
  const edits = editCsv === undefined ? [] : campaignRows(editCsv);
  const byRecipient = new Map(edits.map(e => [e.to, e]));
  if (byRecipient.size !== edits.length) fail("INVALID", "Duplicate draft edit.");
  for (const row of rows) {
    const email = emails.find(e => e.to === row.to);
    if (!email || email.organizationId !== organizationId || email.status !== "draft" || email.sendAt != null || email.sentAt != null ||
        email.step !== 0 ||
        !members.some(m => m.contactId === email.contactId && m.organizationId === organizationId)) fail("INVALID", "Check saved drafts.");
    const contact = await ctx.db.get(email.contactId);
    if (!contact || contact.organizationId !== organizationId || !contact.listIds.includes(list._id) ||
        contact.name !== row.name || contact.why !== row.why) fail("INVALID", "Check saved contact.");
    const edit = byRecipient.get(row.to);
    const original = email.subject === row.subject && email.body === row.body;
    if (!edit) {
      if (!original) fail("INVALID", "An unselected draft changed.");
      continue;
    }
    byRecipient.delete(row.to);
    if (!batch.imported || batch.createdBy !== userId || row.name !== edit.name ||
        contact.status !== "new" || contact.email?.state !== "drafted" || addressFor(contact.emails, contact.person?.name) !== row.to ||
        await optedOut(ctx, organizationId, row.to)) fail("INVALID", "Check draft recipient.");
    if (email.subject === edit.subject && email.body === edit.body) continue;
    if (!original) fail("INVALID", "A draft changed since import.");
    patches.push({ id: email._id, subject: edit.subject, body: edit.body });
  }
  if (byRecipient.size) fail("INVALID", "Recipient outside the saved list.");
  return { members: members.length, drafts: emails.length, scheduled: 0, patches, list };
}

export const editResearchDrafts = internalMutation({
  args: { ...researchArgs, editCsv: v.string() },
  handler: async (ctx, { editCsv, ...request }) => {
    const { patches } = await researchReview(ctx, request, editCsv);
    for (const { id, subject, body } of patches) await ctx.db.patch(id, { subject, body });
    return { state: patches.length ? "edited" : "existing" };
  },
});

// Attach only to the exact existing review. editCsv describes already saved text,
// never edits to apply. A missing list or stale draft must not create a second campaign.
export const attachScout = internalMutation({
  args: { ...researchArgs, scout: scoutBrief, editCsv: v.optional(v.string()) },
  handler: async (ctx, { scout, editCsv, ...request }) => {
    checkScout(scout, request.csv);
    const { patches, list } = await researchReview(ctx, request, editCsv);
    if (patches.length || !list.research) fail("INVALID", "Check current drafts.");
    if (list.research.scout) {
      if (!sameScout(list.research.scout, scout)) fail("INVALID", "Search already saved.");
      return { state: "existing" };
    }
    await ctx.db.patch(list._id, { research: { ...list.research, scout } });
    return { state: "attached" };
  },
});

// Separate read after commit. No recipient information in the runner log.
export const verifyResearchList = internalQuery({
  args: { ...researchArgs, editCsv: v.optional(v.string()), scout: v.optional(scoutBrief) },
  handler: async (ctx, { editCsv, scout, ...request }) => {
    const { patches, list, ...counts } = await researchReview(ctx, request, editCsv);
    if (scout && !sameScout(list.research?.scout, scout)) fail("INVALID", "Search not confirmed.");
    if (patches.length) fail("INVALID", "Draft changes not confirmed.");
    return counts;
  },
});

// Weekly Scout goes through the same owner-only sealed channel. Browsers can
// pause a plan but cannot provision an agent, complete runs or submit drafts.
const ownerArgs = { company: v.string(), sender: v.string() };
const weeklyArgs = { ...researchArgs, scout: scoutBrief, weekly: weeklyKey };
export const registerWeekly = internalMutation({
  args: { ...ownerArgs, sourceTitle: v.string(), target: v.number(), active: v.boolean() },
  handler: async (ctx, input) => registerPlan(ctx, await researchAccount(ctx, input),
    input.company, input.sourceTitle, input.target, input.active),
});

export const weeklyDue = internalQuery({
  args: ownerArgs,
  handler: async (ctx, input) => {
    const account = await researchAccount(ctx, input);
    const run = await currentRun(ctx, account, input.company);
    if (!run.due) return run;
    const { due, title, county, scout, target, weekly } = run;
    const brief = { due, title, county, scout, target, weekly };
    const budget = 22000 - new TextEncoder().encode(JSON.stringify(brief)).length;
    return { ...brief, ...await priorBusinesses(ctx, account.organizationId, budget) };
  },
});

function sameWeek(a: { date: string; revision: number }, b: { date: string; revision: number }) {
  return a.date === b.date && a.revision === b.revision;
}

export const emptyWeekly = internalMutation({
  args: { ...ownerArgs, weekly: weeklyKey },
  handler: async (ctx, input) => {
    const account = await researchAccount(ctx, input);
    const run = await currentRun(ctx, account, input.company);
    if (!run.due) {
      const last = (await weeklyPlan(ctx, account.organizationId))?.runs[0];
      if (last && sameWeek(last, input.weekly) && last.count === 0) return { empty: true };
      fail("INVALID", "This search is no longer due.");
    }
    if (!sameWeek(run.weekly, input.weekly)) fail("INVALID", "Check the research date and settings.");
    await completeRun(ctx, run.plan, run.weekly.date, run.title, 0);
    return { empty: true };
  },
});

export const createWeeklyResearchList = internalMutation({
  args: weeklyArgs,
  handler: async (ctx, input) => {
    const account = await researchTarget(ctx, input);
    const run = await currentRun(ctx, account, input.company);
    if (account.existing) {
      const previous = (await weeklyPlan(ctx, account.organizationId))?.runs.find(r => sameWeek(r, input.weekly));
      if (previous?.listId !== account.existing._id || !sameScout(account.existing.research?.scout, input.scout))
        fail("INVALID", "Check the existing run.");
      return { state: "existing" };
    }
    if (!run.due || !sameWeek(run.weekly, input.weekly) || run.title !== input.title ||
        run.county !== input.county || !sameScout(input.scout, run.scout))
      fail("INVALID", "Weekly research changed or is no longer due.");
    checkScout(input.scout, input.csv);
    if (campaignRows(input.csv).length > run.target) fail("INVALID", "Check the weekly limit.");
    const saved = await saveNewResearch(ctx, input, account, true);
    await completeRun(ctx, run.plan, run.weekly.date, run.title, saved.count, saved.listId);
    return { state: "created" };
  },
});

export const verifyWeeklyResearchList = internalQuery({
  args: weeklyArgs,
  handler: async (ctx, input) => {
    const { members, drafts, scheduled, list } = await researchReview(ctx, input);
    const receipt = (await weeklyPlan(ctx, list.organizationId))?.runs.find(r => sameWeek(r, input.weekly));
    if (receipt?.listId !== list._id || receipt.count !== drafts || !sameScout(list.research?.scout, input.scout))
      fail("INVALID", "Weekly save could not be verified.");
    return { members, drafts, scheduled };
  },
});

// Scout contact checks are isolated from message scheduling, paid lookups
// and the owner/parcel workflow. One draft per action bounds retries.
const reviewArgs = {
  sender: v.string(), company: v.string(), title: v.string(),
  rows: v.array(v.object({ name: v.string(), email: v.string(), ...scoutEvidence })),
};
type ReviewRequest = { sender: string; company: string; title: string; rows: (Evidence & { name: string; email: string })[] };
const campaignDrafts = (ctx: QueryCtx, campaignId: Id<"emailCampaigns">) =>
  ctx.db.query("outreachEmails").withIndex("by_campaign", q => q.eq("campaignId", campaignId)).take(101);

async function startReview(ctx: MutationCtx, campaignId: Id<"emailCampaigns">, listId: Id<"outreachLists">,
  digest: string, emails: Doc<"outreachEmails">[], evidence: Map<string, Evidence>,
  { mailboxId, userId }: Awaited<ReturnType<typeof researchAccount>>, sender: string) {
  const job = await ctx.scheduler.runAfter(0, internal.skipTrace.scoutContact, { campaignId, digest });
  await ctx.db.patch(campaignId, { scoutRun: { listId, digest, job, mailboxId, userId, sender: sender.toLowerCase() } });
  for (const e of emails) {
    await ctx.db.patch(e._id, { scout: { recipient: e.to, hints: evidence.get(e.to),
      result: { status: "pending", score: 0, reason: "Checking the saved recipient." } } });
  }
}

async function reviewTarget(ctx: QueryCtx, input: ReviewRequest) {
  const account = await researchAccount(ctx, input);
  const { organizationId } = account;
  const lists = (await ctx.db.query("outreachLists").withIndex("by_organization",
    q => q.eq("organizationId", organizationId)).collect()).filter(l => l.title === input.title);
  const list = lists[0];
  if (lists.length !== 1 || !list?.research || list.removing || list.archivedAt ||
      !input.rows.length || input.rows.length > 100 || list.rowCount !== input.rows.length)
    fail("INVALID", "Check the saved research list.");
  const { campaignId } = list.research;
  const batch = await campaignOf(ctx, organizationId, campaignId);
  const emails = await campaignDrafts(ctx, campaignId);
  const members = await ctx.db.query("outreachMembers").withIndex("by_list", q => q.eq("listId", list._id)).take(101);
  if (!batch.imported || batch.status !== "review" || batch.followUps.length || batch.approvedAt ||
      emails.length !== input.rows.length || members.length !== emails.length ||
      new Set(emails.map(e => e.contactId)).size !== emails.length) fail("INVALID", "Check the draft count.");
  const evidence = new Map<string, Evidence>();
  const used = new Set(emails.map(e => e.to));
  for (const row of input.rows) {
    const { name, phone, hold } = row;
    const email = row.email.toLowerCase();
    const alternate = row.alternate && { email: row.alternate.email.toLowerCase(), source: row.alternate.source };
    const e = emails.find(row => row.to === email);
    if (!e || e.organizationId !== organizationId || e.step !== 0 || e.status !== "draft" || e.sendAt != null ||
        e.sentAt != null || e.writing || e.sample || evidence.has(email) ||
        !members.some(m => m.contactId === e.contactId && m.organizationId === organizationId))
      fail("INVALID", "Drafts changed.");
    const c = await ctx.db.get(e.contactId);
    if (!c || c.name !== name || c.organizationId !== organizationId || !c.listIds.includes(list._id))
      fail("INVALID", "Prospect changed.");
    if (phone && (businessPhone(phone.number) !== phone.number || !publicSource(phone.source)))
      fail("INVALID", "Check the public business number.");
    if (alternate) {
      if (used.has(alternate.email) || !validRecipient(alternate.email) || !publicSource(alternate.source))
        fail("INVALID", "Check the alternative.");
      used.add(alternate.email);
    }
    evidence.set(email, { phone, alternate, hold });
  }
  // An automatic review has no supplied evidence. The same rows in any
  // order can resume it, without changing a hold or starting a second worker.
  const digest = input.rows.some(r => r.phone || r.alternate || r.hold)
    ? await sha256(JSON.stringify([list.research.digest, emails.map(e => [e.to, evidence.get(e.to)])]))
    : list.research.digest;
  const run = batch.scoutRun;
  if (run && (run.digest !== digest || run.listId !== list._id || run.mailboxId !== account.mailboxId ||
      run.userId !== account.userId || run.sender !== input.sender.toLowerCase()))
    fail("INVALID", "This review already has a different request.");
  return { batch, digest, list, emails, evidence, account };
}

export const requestScoutReview = internalMutation({
  args: reviewArgs,
  handler: async (ctx, input) => {
    const { batch, list, digest, emails, evidence, account } = await reviewTarget(ctx, input);
    if (batch.scoutRun) {
      const job = await ctx.db.system.get(batch.scoutRun.job);
      if (job?.state.kind === "pending" || job?.state.kind === "inProgress") return { state: "existing" };
      const unfinished = emails.filter(e => e.scout && ["pending", "unavailable"].includes(e.scout.result.status));
      if (!unfinished.length) return { state: "existing" };
      await startReview(ctx, batch._id, list._id, digest, unfinished, evidence, account, input.sender);
      return { state: "existing" };
    }
    await startReview(ctx, batch._id, list._id, digest, emails, evidence, account, input.sender);
    return { state: "started" };
  },
});

export const verifyScoutReview = internalQuery({
  args: reviewArgs,
  handler: async (ctx, input) => {
    const { batch, emails } = await reviewTarget(ctx, input);
    if (!batch.scoutRun || emails.some(e => e.scout?.recipient !== e.to)) fail("INVALID", "Review missing.");
    return { members: emails.length, drafts: emails.length, scheduled: 0 };
  },
});

const runArgs = { campaignId: v.id("emailCampaigns"), digest: v.string() };
type Run = { campaignId: Id<"emailCampaigns">; digest: string };
function scoutMatches(c: Doc<"outreachContacts">, to: string, requireEligible: boolean) {
  return recipientStillMatches(c, to) && !!c.emails?.some(a => a.email.trim().toLowerCase() === to &&
    a.nameMatch !== false && a.grade !== "F" && (!requireEligible || a.verified !== false)) &&
    (!requireEligible || addressFor(c.emails, c.person?.name) === to);
}
async function pendingScout(ctx: QueryCtx, { campaignId, digest }: Run) {
  const batch = await ctx.db.get(campaignId);
  if (!batch?.imported || batch.status !== "review" || batch.approvedAt || batch.scoutRun?.digest !== digest) return;
  const list = await ctx.db.get(batch.scoutRun.listId);
  if (!list || list.archivedAt || list.removing || list.organizationId !== batch.organizationId ||
      list.research?.campaignId !== campaignId) return;
  const org = await ctx.db.get(batch.organizationId);
  const mailbox = await liveMailbox(ctx, batch.organizationId);
  const run = batch.scoutRun;
  if (!org?.isActive || !toolsUnlocked(org) || !mailbox || mailbox._id !== run.mailboxId ||
      mailbox.email !== run.sender || mailbox.userId !== run.userId || !await mailboxAdmin(ctx, mailbox)) return;
  const emails = await campaignDrafts(ctx, campaignId);
  const e = emails.find(d => d.scout?.result.status === "pending" && d.status === "draft");
  if (!e?.scout || e.sentAt != null || e.sendAt != null || e.step !== 0 || e.organizationId !== list.organizationId) return;
  const c = await ctx.db.get(e.contactId);
  const allowed = c && c.organizationId === list.organizationId && c.listIds.includes(list._id) &&
    c.status === "new" && c.email?.state === "drafted" && e.scout.recipient === e.to &&
    scoutMatches(c, e.to, true) && !await optedOut(ctx, list.organizationId, e.to);
  return { e, emails, c: allowed ? c : null, list, run };
}

type Pending = NonNullable<Awaited<ReturnType<typeof pendingScout>>>;
async function reservedAddress(ctx: QueryCtx, org: Id<"organizations">, email: string, own?: Id<"outreachEmails">) {
  if (await ctx.db.query("outreachEmails").withIndex("by_org_to", q =>
    q.eq("organizationId", org).eq("to", email)).first()) return true;
  const match = await ctx.db.query("outreachEmails").withIndex("by_org_suggestion", q =>
    q.eq("organizationId", org).eq("scout.result.alternate.email", email)).first();
  return !!match && match._id !== own;
}
async function eligibleAlternative(ctx: QueryCtx, { e, emails }: Pending, email: string) {
  if (!validRecipient(email) || emails.some(d => d.to === email || d.scout?.result.alternate?.email === email) ||
      await optedOut(ctx, e.organizationId, email) || await reservedAddress(ctx, e.organizationId, email)) return false;
  for await (const c of ctx.db.query("outreachContacts").withIndex("by_organization",
      q => q.eq("organizationId", e.organizationId))) {
    if (c.emails?.some(a => a.email.trim().toLowerCase() === email)) return false;
  }
  return true;
}

export const nextScout = internalQuery({
  args: runArgs,
  handler: async (ctx, args) => {
    const job = await pendingScout(ctx, args);
    if (!job) return null;
    const { e, c, list } = job;
    return { id: e._id, hints: c ? e.scout?.hints ?? {} : { hold: "blocked" as const },
      input: { email: e.to, name: c?.name ?? "", why: c?.why ?? "", county: list.definition.county } };
  },
});

const rowArgs = { ...runArgs, id: v.id("outreachEmails") };
export const scoutEligible = internalQuery({
  args: { ...rowArgs, email: v.string() },
  handler: async (ctx, args) => {
    const job = await pendingScout(ctx, args);
    return !!job?.c && job.e._id === args.id && (args.email === job.e.to || await eligibleAlternative(ctx, job, args.email));
  },
});

export const recordScout = internalMutation({
  args: { ...rowArgs, result: scoutResult },
  handler: async (ctx, args) => {
    const { campaignId, digest } = args;
    const job = await pendingScout(ctx, args);
    if (!job) return;
    const { e, c } = job;
    if (e._id === args.id && e.scout) {
      let result: Review = args.result;
      if (!c || result.status === "pending" || e.scout.hints?.hold === "blocked" ||
          (result.status === "valid" && (e.scout.hints?.hold || !result.provider || !result.checkedAt)))
        result = { status: "blocked", score: 0, reason: "Recipient changed or suppressed." };
      if (result.alternate && !await eligibleAlternative(ctx, job, result.alternate.email))
        result = { ...result, alternate: undefined, score: 0, reason: "Alternative already used or suppressed." };
      if (result.phone && (await onDoNotCall(ctx, result.phone.number.slice(2), await listsState(ctx)) ||
          c?.phones?.some(p => (p.dnc || p.litigator) && businessPhone(p.number) === result.phone?.number)))
        result = { ...result, phone: undefined };
      // Record the same mailbox check on the matching saved contact only.
      // Never revive a rejected identity or overwrite an unrelated waterfall hit.
      if (c?.emails && result.status !== "unavailable" &&
          (result.status !== "blocked" || e.scout.hints?.hold === "blocked" || result.provider)) {
        const emails = c.emails.map(a => {
          if (a.email.trim().toLowerCase() !== e.to || a.nameMatch === false || a.grade === "F" || a.verified === false) return a;
          if (result.status === "valid") return { ...a, verified: true, checked: undefined };
          if (result.status === "unsure" && e.scout?.hints?.hold !== "risk")
            return { ...a, checked: "unknown", verified: undefined };
          return { ...a, verified: false, checked: undefined };
        });
        await ctx.db.patch(c._id, { emails, updatedAt: nowIso() });
      }
      await ctx.db.patch(e._id, { scout: { recipient: e.scout.recipient, result } });
    }
    // If the current draft was removed mid-check, continue at its successor.
    const next = await ctx.scheduler.runAfter(0, internal.skipTrace.scoutContact, { campaignId, digest });
    await ctx.db.patch(campaignId, { scoutRun: { ...job.run, job: next } });
  },
});
