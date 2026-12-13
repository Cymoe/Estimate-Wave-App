// The lead-buyer funnel: apply → approved → signed in → funded → first lead. Ops → Companies shows how many
// companies reach each step, who is stuck where (with a Call link), and the Stripe and Twilio keys that payments
// and texts need. A daily run reminds a stuck company of its next step, twice at most per step.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, nowIso, requireStaff, requireSuperAdmin } from "./lib/access";
import { keysRow, stripeOn, textVia, textsOn } from "./lib/keys";
import { hasKey, seal } from "./lib/secretBox";
import { MIN_FUNDING_CENTS } from "./lib/funding";
import { loadedCents, toolsUnlocked } from "./lib/tools";
import { sendEmail, siteUrl } from "./delivery";
import { LINK_DAYS } from "./signInLinks";

const DAY_MS = 24 * 60 * 60 * 1000;

export type Stage = "sign_in" | "fund" | "bid" | "live";
/** Days stuck at a step before it shows under "Needs a nudge". */
export const NUDGE_DAYS: Record<Exclude<Stage, "live">, number> = { sign_in: 2, fund: 3, bid: 2 };
/** The reminders for a step go out this many days after the company reached it: two at most. */
export const REMIND_AT_DAYS = [2, 5];

/** Where an approved company's applicant signs in: the lead buyers' page, with the sign-in open. */
export const signInLink = (site = siteUrl()) => `${site}/lead-buyers?next=%2Fleads`;

// ---------------------------------------------------------------------------------------------------------------
// Keys

export const sealedKeys = internalQuery({ args: {}, handler: async (ctx) => await keysRow(ctx) });

/** Ops → Companies → Payments & texts: what is set, never the keys themselves. Owner only. */
export const keys = query({
  args: {},
  handler: async (ctx) => {
    await requireSuperAdmin(ctx);
    const row = await keysRow(ctx);
    return {
      canStore: hasKey(),
      stripe: {
        on: await stripeOn(ctx),
        fromEnv: Boolean(process.env.STRIPE_SECRET_KEY),
        hint: row?.stripeKeyHint ?? null,
        live: row?.stripeLive ?? null,
        webhook: Boolean(process.env.STRIPE_WEBHOOK_SECRET || row?.stripeWebhookEnc),
      },
      twilio: {
        on: await textsOn(ctx),
        fromEnv: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM),
        hint: row?.twilioTokenHint ?? null,
        from: process.env.TWILIO_FROM ?? row?.twilioFrom ?? null,
      },
    };
  },
});

/** For the public pages: whether lead alerts are texted as well as emailed. */
export const channels = query({
  args: {},
  handler: async (ctx) => ({
    texts: await textsOn(ctx),
    payments: await stripeOn(ctx),
    // Whether "Sign in with Google" can work: its client ID and secret are saved on the deployment.
    google: Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET),
  }),
});

export const ownerOnly = internalQuery({
  args: {},
  handler: async (ctx) => {
    await requireSuperAdmin(ctx);
    return true;
  },
});

async function patchKeys(ctx: MutationCtx, fields: Partial<Doc<"platformKeys">>) {
  const row = await keysRow(ctx);
  if (row) await ctx.db.patch(row._id, { ...fields, updatedAt: nowIso() });
  else await ctx.db.insert("platformKeys", { ...fields, updatedAt: nowIso() });
}

/** The events Stripe sends to /stripe/webhook: lead balances (funding.ts) and recruiting retainers. */
export const STRIPE_EVENTS = [
  "checkout.session.completed",
  "checkout.session.expired",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "invoice.paid",
  "invoice.payment_failed",
  "customer.subscription.deleted",
];

const stripeCall = async (key: string, path: string, init: RequestInit = {}) => {
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    ...init,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded", ...(init.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
  return { ok: res.ok, status: res.status, body };
};

/**
 * The owner pastes Stripe's secret key. Stripe is asked who the account is (fails on a wrong key), then the webhook
 * to this deployment is made through the API and its signing secret kept, so nobody copies a webhook secret.
 */
export const saveStripeKey = action({
  args: { key: v.string() },
  handler: async (ctx, { key }): Promise<{ live: boolean }> => {
    await ctx.runQuery(internal.funnel.ownerOnly, {});
    if (!hasKey()) fail("INVALID", "MAILBOX_KEY isn't set on the deployment, so keys can't be stored safely.");
    const clean = key.trim();
    if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/.test(clean)) fail("INVALID", 'A Stripe secret key starts with "sk_test_" or "sk_live_". Copy it from Stripe → Developers → API keys.');
    const account = await stripeCall(clean, "/account");
    if (!account.ok) fail("INVALID", `Stripe didn't accept that key. ${account.body.error?.message ?? ""}`.trim());
    const site = process.env.CONVEX_SITE_URL;
    if (!site) fail("INVALID", "The deployment's address (CONVEX_SITE_URL) is missing, so Stripe can't be told where to send payments.");
    const old: Doc<"platformKeys"> | null = await ctx.runQuery(internal.funnel.sealedKeys, {});
    if (old?.stripeWebhookId) await stripeCall(clean, `/webhook_endpoints/${old.stripeWebhookId}`, { method: "DELETE" }).catch(() => undefined);
    const form = new URLSearchParams({ url: `${site}/stripe/webhook`, description: "Webb Leads: lead balances and retainers" });
    for (const e of STRIPE_EVENTS) form.append("enabled_events[]", e);
    const hook = await stripeCall(clean, "/webhook_endpoints", { method: "POST", body: form.toString() });
    if (!hook.ok || typeof hook.body.secret !== "string") fail("INVALID", `Stripe took the key but wouldn't add the webhook. ${hook.body.error?.message ?? ""}`.trim());
    const live = clean.includes("_live_");
    await ctx.runMutation(internal.funnel.storeStripe, {
      keyEnc: await seal(clean),
      hint: clean.slice(-4),
      live,
      webhookEnc: await seal(hook.body.secret as string),
      webhookId: String(hook.body.id),
    });
    return { live };
  },
});

export const storeStripe = internalMutation({
  args: { keyEnc: v.string(), hint: v.string(), live: v.boolean(), webhookEnc: v.string(), webhookId: v.string() },
  handler: async (ctx, a) => {
    await patchKeys(ctx, { stripeKeyEnc: a.keyEnc, stripeKeyHint: a.hint, stripeLive: a.live, stripeWebhookEnc: a.webhookEnc, stripeWebhookId: a.webhookId });
  },
});

/** Forgets the stored Stripe key (the webhook stays in Stripe until it is deleted there). */
export const removeStripeKey = mutation({
  args: {},
  handler: async (ctx) => {
    await requireSuperAdmin(ctx);
    await patchKeys(ctx, { stripeKeyEnc: undefined, stripeKeyHint: undefined, stripeLive: undefined, stripeWebhookEnc: undefined, stripeWebhookId: undefined });
    return null;
  },
});

/** "+14325550100" from what was typed, or null. */
export const e164 = (s: string) => {
  const d = s.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `+1${d}` : null;
};

/** The owner pastes Twilio's Account SID, auth token and the number texts go from; Twilio checks the pair. */
export const saveTwilio = action({
  args: { sid: v.string(), token: v.string(), from: v.string() },
  handler: async (ctx, { sid, token, from }) => {
    await ctx.runQuery(internal.funnel.ownerOnly, {});
    if (!hasKey()) fail("INVALID", "MAILBOX_KEY isn't set on the deployment, so keys can't be stored safely.");
    const s = sid.trim();
    const t = token.trim();
    const number = e164(from);
    if (!/^AC[0-9a-f]{32}$/i.test(s)) fail("INVALID", 'The Account SID starts with "AC" and is 34 characters. It is on the Twilio console\'s home page.');
    if (!/^[0-9a-f]{32}$/i.test(t)) fail("INVALID", "The auth token is 32 letters and numbers, under the Account SID in the Twilio console.");
    if (!number) fail("INVALID", "Enter the Twilio number texts go from, with its area code.");
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${s}.json`, { headers: { authorization: `Basic ${btoa(`${s}:${t}`)}` } });
    if (!res.ok) fail("INVALID", res.status === 401 ? "Twilio didn't accept that Account SID and auth token." : `Twilio said ${res.status}.`);
    await ctx.runMutation(internal.funnel.storeTwilio, { sid: s, tokenEnc: await seal(t), hint: t.slice(-4), from: number! });
    return null;
  },
});

export const storeTwilio = internalMutation({
  args: { sid: v.string(), tokenEnc: v.string(), hint: v.string(), from: v.string() },
  handler: async (ctx, a) => {
    await patchKeys(ctx, { twilioSid: a.sid, twilioTokenEnc: a.tokenEnc, twilioTokenHint: a.hint, twilioFrom: a.from });
  },
});

export const removeTwilio = mutation({
  args: {},
  handler: async (ctx) => {
    await requireSuperAdmin(ctx);
    await patchKeys(ctx, { twilioSid: undefined, twilioTokenEnc: undefined, twilioTokenHint: undefined, twilioFrom: undefined });
    return null;
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Where each approved company is

export interface Progress {
  application: Doc<"companyApplications">;
  organization: Doc<"organizations">;
  signedInAt?: string;
  fundedAt?: string;
  firstLeadAt?: string;
  stage: Stage;
  /** When the company reached its current step. */
  since: string;
}

const earliest = (xs: string[]) => (xs.length ? xs.sort()[0] : undefined);

/** An approved application's company: signed in (a member with the applied email), funded, bidding, buying. */
export async function progressOf(ctx: QueryCtx, application: Doc<"companyApplications">): Promise<Progress | null> {
  if (application.status !== "approved" || !application.organizationId) return null;
  const organization = await ctx.db.get(application.organizationId);
  if (!organization || !organization.isActive || organization.isSample) return null;
  const user = await ctx.db
    .query("users")
    .withIndex("email", (q) => q.eq("email", application.email))
    .unique();
  const membership = user
    ? await ctx.db
        .query("memberships")
        .withIndex("by_organization_and_user", (q) => q.eq("organizationId", organization._id).eq("userId", user._id))
        .first()
    : null;
  const txs = (await ctx.db.query("walletTransactions").withIndex("by_organization", (q) => q.eq("organizationId", organization._id)).take(1000)).filter((t) => !t.isSample);
  const bids = (await ctx.db.query("standingBids").withIndex("by_organization", (q) => q.eq("organizationId", organization._id)).take(50)).filter((b) => !b.isSample);
  const signedInAt = membership?.createdAt;
  const fundedAt = earliest(txs.filter((t) => t.type === "top_up").map((t) => t.createdAt));
  const firstLeadAt = earliest(txs.filter((t) => t.type === "lead_charge").map((t) => t.createdAt));
  const approvedAt = application.decidedAt ?? application.createdAt;
  const [stage, since]: [Stage, string] = !signedInAt
    ? ["sign_in", approvedAt]
    : !fundedAt
      ? ["fund", signedInAt]
      : bids.length === 0 && !firstLeadAt
        ? ["bid", fundedAt]
        : ["live", firstLeadAt ?? fundedAt];
  return { application, organization, signedInAt, fundedAt, firstLeadAt, stage, since };
}

const allApplications = (ctx: QueryCtx) => ctx.db.query("companyApplications").take(2000);

/** For the last 30 and 90 days: of the companies that applied, how many reached each step. Staff. */
export const counts = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const apps = await allApplications(ctx);
    const progress = new Map<Id<"companyApplications">, Progress | null>();
    for (const a of apps) progress.set(a._id, await progressOf(ctx, a));
    const window = (days: number) => {
      const cutoff = new Date(Date.now() - days * DAY_MS).toISOString();
      const cohort = apps.filter((a) => a.createdAt >= cutoff);
      const reached = (f: (p: Progress) => boolean) => cohort.filter((a) => { const p = progress.get(a._id); return p ? f(p) : false; }).length;
      return {
        days,
        applied: cohort.length,
        waiting: cohort.filter((a) => a.status === "new").length,
        approved: cohort.filter((a) => a.status === "approved").length,
        signedIn: reached((p) => Boolean(p.signedInAt)),
        funded: reached((p) => Boolean(p.fundedAt)),
        firstLead: reached((p) => Boolean(p.firstLeadAt)),
      };
    };
    return [window(30), window(90)];
  },
});

const daysSince = (iso: string, now = Date.now()) => Math.floor((now - Date.parse(iso)) / DAY_MS);

/** Approved companies stuck at a step long enough to call: newest stall last. Staff. */
export const nudges = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const rows = [];
    for (const a of await allApplications(ctx)) {
      const p = await progressOf(ctx, a);
      if (!p || p.stage === "live") continue;
      const days = daysSince(p.since);
      if (days < NUDGE_DAYS[p.stage]) continue;
      rows.push({
        applicationId: a._id,
        organizationId: p.organization._id,
        companyName: p.organization.name,
        contactName: a.contactName,
        phone: a.phone,
        email: a.email,
        county: a.county,
        stage: p.stage,
        days,
        reminders: (a.reminders ?? []).filter((r) => r.stage === p.stage).length,
      });
    }
    return rows.sort((x, y) => y.days - x.days);
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Reminders

interface DueReminder {
  applicationId: Id<"companyApplications">;
  organizationId: Id<"organizations">;
  decidedBy?: Id<"users">;
  stage: Stage;
  companyName: string;
  firstName: string;
  email: string;
  phone: string;
  county: string;
}

/** The companies a reminder is due for today, with what it needs to say. */
export const dueReminders = internalQuery({
  args: {},
  handler: async (ctx): Promise<DueReminder[]> => {
    const payments = await stripeOn(ctx);
    const due: DueReminder[] = [];
    for (const a of await allApplications(ctx)) {
      const p = await progressOf(ctx, a);
      if (!p || p.stage === "live") continue;
      // Nothing to pay with yet: the owner calls instead.
      if (p.stage === "fund" && !payments) continue;
      const sent = (a.reminders ?? []).filter((r) => r.stage === p.stage).length;
      if (sent >= REMIND_AT_DAYS.length || daysSince(p.since) < REMIND_AT_DAYS[sent]) continue;
      due.push({ applicationId: a._id, organizationId: p.organization._id, decidedBy: a.decidedBy, stage: p.stage, companyName: p.organization.name, firstName: a.contactName.trim().split(/\s+/)[0], email: a.email, phone: a.phone, county: a.county });
    }
    return due;
  },
});

export const stampReminder = internalMutation({
  args: { id: v.id("companyApplications"), stage: v.string(), channels: v.array(v.string()) },
  handler: async (ctx, { id, stage, channels }) => {
    const a = await ctx.db.get(id);
    if (a) await ctx.db.patch(id, { reminders: [...(a.reminders ?? []), { stage, at: nowIso(), channels }] });
  },
});

const button = (href: string, label: string) =>
  `<p style="margin:14px 0"><a href="${href}" style="display:inline-block;padding:10px 16px;background:#336699;color:#fff;text-decoration:none;border-radius:4px">${label}</a></p>`;

/** What a reminder says for a step: the email's lines, its button, and the text. */
export function reminderFor(stage: Exclude<Stage, "live">, r: { firstName: string; companyName: string; email: string; county: string }, link: string) {
  const site = siteUrl();
  if (stage === "sign_in")
    return {
      subject: `${r.companyName}'s Webb Leads account is ready`,
      lines: [`${r.firstName}, ${r.companyName} is set up on Webb Leads and waiting for you.`, `Tap Sign in below and you're in. No password needed. The button works once, for ${LINK_DAYS} days.`],
      label: "Sign in",
      text: `Webb Leads: ${r.companyName} is set up and waiting. Check your email (${r.email}) for your sign-in link, or sign in here: ${signInLink()}`,
    };
  if (stage === "fund")
    return {
      subject: `Load ${r.companyName}'s lead balance`,
      lines: [`${r.firstName}, ${r.companyName} is signed in. Load your lead balance so the next confirmed lead in ${r.county} County can be yours.`, "$5,000 to start, or $7,500 (+5% bonus) or $10,000 (+10% bonus)."],
      label: "Load your balance",
      text: `Webb Leads: load ${r.companyName}'s lead balance so the next confirmed lead in ${r.county} County can be yours: ${link}`,
    };
  return {
    subject: `Set ${r.companyName}'s bids`,
    lines: [`${r.firstName}, your balance is loaded. Set what you'll pay per lead, and confirmed leads in ${r.county} County come to you first.`, `Or buy from the Marketplace: ${site}/marketplace`],
    label: "Set your bids",
    text: `Webb Leads: your balance is loaded. Set your bids so ${r.county} County leads come to you first: ${link}`,
  };
}

/** Daily: each stuck company hears its next step, by email and (when set up) text. */
export const remind = internalAction({
  args: {},
  handler: async (ctx): Promise<{ due: number; sent: number }> => {
    const due: DueReminder[] = await ctx.runQuery(internal.funnel.dueReminders, {});
    let sent = 0;
    for (const r of due) {
      const stage = r.stage as Exclude<Stage, "live">;
      const link =
        stage === "sign_in"
          ? // One tap and they're in. The text keeps the plain page: a one-time link is easily burned by a preview.
            await ctx.runMutation(internal.signInLinks.create, { email: r.email })
          : stage === "fund"
            ? `${siteUrl()}/fund/${await ctx.runMutation(internal.funding.linkFor, { organizationId: r.organizationId, createdBy: r.decidedBy })}`
            : `${siteUrl()}/bids`;
      const m = reminderFor(stage, r, link);
      const channels: string[] = [];
      const mail = await sendEmail([r.email], {
        subject: m.subject,
        text: [...m.lines, "", link].join("\n\n"),
        html: `<div style="font-family:sans-serif;font-size:15px;line-height:1.5">${m.lines.map((l) => `<p style="margin:0 0 10px">${l}</p>`).join("")}${button(link, m.label)}</div>`,
      });
      if (mail.status === "sent") channels.push("email");
      const to = e164(r.phone);
      if (to && (await textVia(ctx, to, m.text)).status === "sent") channels.push("text");
      if (channels.length === 0) continue;
      await ctx.runMutation(internal.funnel.stampReminder, { id: r.applicationId, stage, channels });
      sent++;
    }
    return { due: due.length, sent };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Test companies

/** Run from the deploy workflow: what a test company's balance, payments and stage are. Only companies named "TEST …". */
export const testCompany = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const org = await ctx.db.get(organizationId);
    if (!org || !org.name.startsWith("TEST ")) return null;
    const txs = await ctx.db.query("walletTransactions").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).take(100);
    const requests = await ctx.db.query("fundingRequests").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).take(20);
    const application = (await ctx.db.query("companyApplications").take(2000)).find((a) => a.organizationId === organizationId);
    return {
      name: org.name,
      active: org.isActive,
      balanceCents: org.walletBalanceCents ?? 0,
      transactions: txs.map((t) => ({ type: t.type, amountCents: t.amountCents, method: t.method ?? null })),
      links: requests.map((r) => ({ status: r.status, amountCents: r.amountCents ?? null, method: r.method ?? null })),
      stage: application ? ((await progressOf(ctx, application))?.stage ?? null) : null,
    };
  },
});

/**
 * Run from the deploy workflow: takes a test company out of the numbers. Its money, payment links, application,
 * memberships and invites go; the company is switched off. Refuses any company not named "TEST …".
 */
/**
 * The one-off move to "the tools come with the leads". Run with dry: true first to see the counts.
 * - Companies approved from an application get the county they applied for and the buyer mark.
 * - The tools are unlocked for every company that already earned them: it has loaded the lead minimum in real
 *   money, the owner comped it on the old plan (active at $0, e.g. the owner's own shop), or it was paying the old
 *   $99 plan (kept, and named in the result so the owner sees who).
 */
export const backfillTools = internalMutation({
  args: { dry: v.optional(v.boolean()) },
  handler: async (ctx, { dry }) => {
    const approved = (await ctx.db.query("companyApplications").collect()).filter((a) => a.status === "approved" && a.organizationId);
    let buyers = 0;
    for (const a of approved) {
      const organization = await ctx.db.get(a.organizationId!);
      if (!organization || (organization.buyerOnly && organization.leadCounty)) continue;
      if (!dry) await ctx.db.patch(organization._id, { buyerOnly: true, leadCounty: organization.leadCounty ?? a.county });
      buyers++;
    }
    const now = nowIso();
    const unlocked = { funded: [] as string[], comped: [] as string[], paying: [] as string[] };
    for (const organization of await ctx.db.query("organizations").collect()) {
      if (!organization.isActive || organization.isSample || toolsUnlocked(organization)) continue;
      const plan = organization.plan;
      const why =
        (await loadedCents(ctx, organization)) >= MIN_FUNDING_CENTS
          ? ("funded" as const)
          : plan?.status === "active" && plan.monthlyCents === 0
            ? ("comped" as const)
            : plan?.status === "active"
              ? ("paying" as const)
              : null;
      if (!why) continue;
      unlocked[why].push(organization.name);
      if (!dry) await ctx.db.patch(organization._id, { toolsUnlockedAt: now, toolsUnlockedBy: why === "funded" ? "funded" : "owner" });
    }
    return { dry: Boolean(dry), buyers, unlocked };
  },
});

export const clearTestCompany = internalMutation({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const org = await ctx.db.get(organizationId);
    if (!org || !org.name.startsWith("TEST ")) fail("INVALID", 'Only a company named "TEST …" can be cleared this way');
    let removed = 0;
    const drop = async (ids: Array<Id<any>>) => {
      for (const id of ids) {
        await ctx.db.delete(id);
        removed++;
      }
    };
    await drop((await ctx.db.query("walletTransactions").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).take(500)).map((r) => r._id));
    await drop((await ctx.db.query("fundingRequests").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).take(100)).map((r) => r._id));
    await drop((await ctx.db.query("fundingPayments").take(5000)).filter((r) => r.organizationId === organizationId).map((r) => r._id));
    await drop((await ctx.db.query("standingBids").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).take(100)).map((r) => r._id));
    await drop((await ctx.db.query("memberships").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).take(100)).map((r) => r._id));
    await drop((await ctx.db.query("companyInvites").take(5000)).filter((r) => r.organizationId === organizationId).map((r) => r._id));
    await drop((await ctx.db.query("companyApplications").take(2000)).filter((r) => r.organizationId === organizationId).map((r) => r._id));
    await ctx.db.patch(organizationId, { isActive: false, walletBalanceCents: 0, updatedAt: nowIso() });
    return { removed, switchedOff: true };
  },
});
