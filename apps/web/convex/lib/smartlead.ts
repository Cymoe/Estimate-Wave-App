// Smartlead (smartlead.ai), the tool that sends outreach email: its API as
// plain calls, the starter emails a new campaign begins with, the fill-ins
// each owner is sent with, and how its webhook events read. No database
// here; convex/sendingTool.ts runs it.
//
// The API (api.smartlead.ai, read Dec 2026): https://server.smartlead.ai/api/v1,
// the key as ?api_key=. An error never carries the address, which holds the key.

import { buyInquiry, landInquiry, starterTemplate, valuesFor, type Buying, type OwnerFacts, type Sender } from "./fillIns";

type Fetch = typeof fetch;
const BASE = "https://server.smartlead.ai/api/v1";
/** The most leads one add call takes (Smartlead allows 1,000; a smaller call fails smaller). */
export const LEADS_PER_CALL = 500;

export type Step = { subject: string; body: string; delayDays: number };
export type ToolCampaign = { id: number; name: string; status: string; createdAt?: string };
export type ToolLead = { email: string; first_name?: string; last_name?: string; company_name?: string; custom_fields: Record<string, string> };
/** The tool answered and said no: nothing was done. Any other failure may have gone through. */
export class ToolRefused extends Error {}
/** What a batch of owners came to, naming who is in the campaign when the tool says. */
export type Handed = Added & { leadIds?: Record<string, number>; problem?: string };
export type Added = { uploaded: number; already: number; invalid: number; blocked: number; unsubscribed: number; bounced: number; limit: boolean };

const num = (x: unknown) => (typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : 0);
const text = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);

const addedOf = (r: Record<string, unknown>): Added => ({
  uploaded: num(r.upload_count),
  already: num(r.already_added_to_campaign) + num(r.duplicate_count) + num(r.skipped_in_other_campaign_count),
  invalid: num(r.invalid_email_count),
  blocked: num(r.block_count),
  unsubscribed: num(r.unsubscribed_leads),
  bounced: num(r.bounce_count),
  limit: r.is_lead_limit_exhausted === true,
});

export function smartlead(key: string | undefined, fetchFn: Fetch = fetch, base = BASE) {
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    if (!key) throw new Error("Smartlead isn't connected (SMARTLEAD_API_KEY)");
    const response = await fetchFn(`${base}${path}${path.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(key)}`, {
      method,
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const said = (await response.json().catch(() => ({}))) as { message?: unknown; error?: unknown };
      const detail = text(said.message) ?? text(said.error) ?? (typeof said.error === "object" && said.error ? text((said.error as { message?: unknown }).message) : undefined);
      const message = `Smartlead: HTTP ${response.status}${detail ? ` (${detail.slice(0, 200)})` : ""}`;
      throw response.status >= 400 && response.status < 500 && response.status !== 408 ? new ToolRefused(message) : new Error(message);
    }
    return (await response.json()) as T;
  }
  return {
    connected: Boolean(key),
    /** Every campaign in the account, newest first. */
    campaigns: async (): Promise<ToolCampaign[]> => {
      const rows = await call<Array<{ id?: unknown; name?: unknown; status?: unknown; created_at?: unknown }>>("GET", "/campaigns/");
      return (Array.isArray(rows) ? rows : [])
        .filter((r) => typeof r.id === "number")
        .map((r) => ({ id: r.id as number, name: text(r.name) ?? "Untitled campaign", status: text(r.status) ?? "", createdAt: text(r.created_at) }));
    },
    /** A new campaign, as a draft: nothing is sent until it's started in Smartlead. */
    createCampaign: async (name: string): Promise<number> => {
      const made = await call<{ id?: unknown }>("POST", "/campaigns/create", { name });
      if (typeof made.id !== "number") throw new Error("Smartlead: the new campaign came back without an id");
      return made.id;
    },
    /** The campaign's emails, replacing whatever it had. */
    saveSequences: (campaignId: number, steps: Step[]) =>
      call<unknown>("POST", `/campaigns/${campaignId}/sequences`, {
        sequences: steps.map((s, i) => ({ id: null, seq_number: i + 1, subject: s.subject, email_body: s.body, seq_delay_details: { delay_in_days: s.delayDays } })),
      }),
    /** Weekdays, working hours, Central time. */
    saveSchedule: (campaignId: number) =>
      call<unknown>("POST", `/campaigns/${campaignId}/schedule`, { schedule: { timezone: "America/Chicago", days: [1, 2, 3, 4, 5], start_hour: "08:00", end_hour: "17:00", min_time_btw_emails: 10 } }),
    /** Plain text, no open or click tracking (both hurt delivery), follow-ups stop on a reply, an unsubscribe line on every email. */
    saveSettings: (campaignId: number) =>
      call<unknown>("POST", `/campaigns/${campaignId}/settings`, {
        track_settings: ["DONT_TRACK_EMAIL_OPEN", "DONT_TRACK_LINK_CLICK"],
        stop_lead_settings: "REPLY_TO_AN_EMAIL",
        send_as_plain_text: true,
        add_unsubscribe_tag: true,
        unsubscribe_text: "Unsubscribe",
      }),
    /** The mailboxes connected in Smartlead. */
    emailAccounts: async (): Promise<Array<{ id: number; email: string }>> => {
      const all: Array<{ id: number; email: string }> = [];
      for (let offset = 0; offset < 1000; offset += 100) {
        const rows = await call<Array<{ id?: unknown; from_email?: unknown }>>("GET", `/email-accounts/?limit=100${offset ? `&offset=${offset}` : ""}`);
        if (!Array.isArray(rows)) break;
        for (const r of rows) if (typeof r.id === "number") all.push({ id: r.id, email: text(r.from_email) ?? "" });
        if (rows.length < 100) break;
      }
      return all;
    },
    /** The most a mailbox sends a day, warm-up emails included. */
    setDailyLimit: (mailboxId: number, perDay: number) => call<unknown>("POST", `/email-accounts/${mailboxId}`, { max_email_per_day: perDay }),
    /** Warm-up emails, going up to this many a day. */
    setWarmup: (mailboxId: number, perDay: number) =>
      call<unknown>("POST", `/email-accounts/${mailboxId}/warmup`, { warmup_enabled: true, total_warmup_per_day: perDay, daily_rampup: 5, is_rampup_enabled: true }),
    /** Stops sending on these campaigns until they're started again in Smartlead. Returns how many it couldn't pause. */
    pauseCampaigns: async (ids: number[]): Promise<number> => {
      const r = await call<{ updated?: unknown }>("POST", "/campaigns/bulk-status", { campaign_ids: ids, status: "PAUSED" });
      return ids.length - (Array.isArray(r.updated) ? r.updated.length : 0);
    },
    /** Nothing more goes to one person in one campaign. */
    pauseLead: (campaignId: number, leadId: number) => call<unknown>("POST", `/campaigns/${campaignId}/leads/${leadId}/pause`),
    /** A person's id in Smartlead, by address. */
    leadId: async (email: string): Promise<number | undefined> => {
      const r = await call<{ id?: unknown }>("GET", `/leads/?email=${encodeURIComponent(email)}`);
      return num(r?.id) || undefined;
    },
    /**
     * Owners whose whole emails were written here. Adding the same ones to the same campaign again is safe: Smartlead
     * keeps one of each. It names who is in the campaign; `problem` is its reason for not taking them all.
     */
    handOver: async (campaignId: number, leads: ToolLead[]): Promise<Handed> => {
      const r = await call<Record<string, unknown>>("POST", `/campaigns/${campaignId}/leads`, { lead_list: leads, settings: { ignore_duplicate_leads_in_other_campaign: false, return_lead_ids: true } });
      const map = r.emailToLeadIdMap as Record<string, Record<string, unknown>> | undefined;
      const leadIds = map && typeof map === "object" ? Object.fromEntries(["newlyAddedLeads", "existingLeads"].flatMap((k) => Object.entries(map[k] ?? {})).map(([email, id]) => [email.trim().toLowerCase(), num(id)])) : undefined;
      const problem = r.ok === false ? (text(r.error) ?? text(r.message) ?? "it didn't take them all").slice(0, 200) : undefined;
      if (problem && !leadIds) throw num(r.upload_count) ? new Error(`Smartlead: ${problem}`) : new ToolRefused(`Smartlead: ${problem}`);
      return { ...addedOf(r), ...(leadIds ? { leadIds } : {}), ...(problem ? { problem } : {}) };
    },
    addEmailAccounts: (campaignId: number, ids: number[]) => call<unknown>("POST", `/campaigns/${campaignId}/email-accounts`, { email_account_ids: ids }),
    /** Up to LEADS_PER_CALL owners into a campaign. Smartlead leaves out its own blocked, bounced and unsubscribed addresses and says how many. */
    addLeads: async (campaignId: number, leads: ToolLead[]): Promise<Added> => {
      const r = await call<Record<string, unknown>>("POST", `/campaigns/${campaignId}/leads`, { lead_list: leads, settings: { ignore_duplicate_leads_in_other_campaign: false } });
      if (r.ok === false) throw new Error(`Smartlead: ${text(r.error) ?? text(r.message) ?? "the owners weren't added"}`.slice(0, 240));
      return addedOf(r);
    },
    /** Tells the app about sends, replies, bounces and unsubscribes on a campaign. Returns the webhook's id. */
    saveWebhook: async (campaignId: number, url: string): Promise<number> => {
      const made = await call<{ id?: unknown }>("POST", `/campaigns/${campaignId}/webhooks`, { id: null, name: "Estimate Wave", webhook_url: url, event_types: [...WEBHOOK_EVENTS] });
      if (typeof made.id !== "number") throw new Error("Smartlead: the webhook came back without an id");
      return made.id;
    },
    /** Signs the webhook's calls with our secret (Standard Webhooks), so nobody else can post as Smartlead. */
    signWebhook: (webhookId: number, secret: string) => call<unknown>("POST", `/webhook/${webhookId}/signing-secret`, { signing_secret: secret }),
  };
}

export const WEBHOOK_EVENTS = ["EMAIL_SENT", "EMAIL_REPLY", "EMAIL_BOUNCE", "LEAD_UNSUBSCRIBED"] as const;
/** The deployment's Smartlead, from SMARTLEAD_API_KEY. */
export const sendingTool = (env: Record<string, string | undefined> = process.env, fetchFn: Fetch = fetch) => smartlead(env.SMARTLEAD_API_KEY, fetchFn);

/** A secret for signing a webhook: "whsec_" and 32 random bytes, as Smartlead asks. */
export function newWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return `whsec_${btoa(s)}`;
}

// ---- The fill-ins each owner is sent with, and the starter emails ----

export { FILL_INS, greetingName, plainOpening, type OwnerFacts as OwnerForTool, type Sender } from "./fillIns";

/** One owner as Smartlead takes them. Every fill-in has a value, so an email never goes out with a hole in it. */
export function leadFor(o: OwnerFacts): ToolLead {
  const v = valuesFor(o);
  const last = o.person ? o.person.trim().split(/\s+/).slice(1).join(" ") : "";
  return {
    email: o.email.trim().toLowerCase(),
    first_name: v.first_name,
    ...(last ? { last_name: last } : {}),
    company_name: v.company_name,
    custom_fields: { property_address: v.property_address, city: v.city, why: v.why, opening_line: v.opening_line },
  };
}

const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");

/**
 * The three emails a new campaign starts with, for the contractor to edit in
 * Smartlead: the starter template (lib/fillIns.ts), 3 and 7 days apart. The
 * company's postal address ends each one (the law asks for it); Smartlead
 * adds the unsubscribe line. A wholesale list's campaign starts with one email
 * asking to buy: follow-ups there are for the person to add.
 */
export function starterSequence(s: Sender, land = false, buying?: Buying): Step[] {
  const t = buying ? buyInquiry(s, buying) : land ? landInquiry(s) : starterTemplate(s);
  const foot = s.postal ? `\n\n${s.company} · ${s.postal}` : "";
  const first = { subject: t.subject, delayDays: 0, body: html(t.body + foot) };
  if (buying) return [first];
  return [
    first,
    { subject: "", delayDays: 3, body: html(t.followUps[0] + foot) },
    { subject: "", delayDays: 7, body: html(t.followUps[1] + foot) },
  ];
}

/**
 * A campaign for emails written here in full, one person at a time: each step is only that person's own subject and
 * words, with the company's address under them. `days` are counted from the first email, as the app's own follow-ups are;
 * Smartlead counts each from the one before.
 */
export const personalSequence = (footer: string, days: number[]): Step[] =>
  [0, ...days].map((day, i, all) => ({ subject: i ? "" : "{{subject_1}}", body: `{{body_${i + 1}}}${html(`\n\n${footer}`)}`, delayDays: i ? day - all[i - 1] : 0 }));

/** One person with their own emails, the first one first. */
export const personalLead = (email: string, name: { first?: string; last?: string; company?: string }, emails: Array<{ subject: string; body: string }>): ToolLead => ({
  email: email.trim().toLowerCase(),
  ...(name.first ? { first_name: name.first } : {}),
  ...(name.last ? { last_name: name.last } : {}),
  ...(name.company ? { company_name: name.company } : {}),
  custom_fields: { subject_1: emails[0].subject, ...Object.fromEntries(emails.map((e, i) => [`body_${i + 1}`, html(e.body.trim())])) },
});

// ---- Webhook events ----

export type ToolEvent = { type: "sent" | "reply" | "bounce" | "unsubscribe"; campaignId: number; email: string; text?: string; subject?: string };

const plain = (h: string) =>
  h
    .replace(/<(br|\/p|\/div)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"');

/** A webhook call as an event we act on, or undefined for one we don't (an open, a click, a payload with no owner). */
export function eventOf(body: unknown): ToolEvent | undefined {
  if (!body || typeof body !== "object") return undefined;
  const b = body as Record<string, unknown>;
  const kinds: Record<string, ToolEvent["type"]> = { EMAIL_SENT: "sent", EMAIL_REPLY: "reply", EMAIL_BOUNCE: "bounce", LEAD_UNSUBSCRIBED: "unsubscribe" };
  const type = kinds[String(b.event_type ?? "")];
  const campaignId = num(b.campaign_id);
  // The owner's address: the "to" of a send, a reply or a bounce; an unsubscribe names it lead_email.
  const email = (text(b.to_email) ?? text(b.lead_email))?.toLowerCase();
  if (!type || !campaignId || !email) return undefined;
  if (type !== "reply") return { type, campaignId, email };
  const message = (b.reply_message && typeof b.reply_message === "object" ? b.reply_message : {}) as Record<string, unknown>;
  const words = text(message.text) ?? (text(b.reply_body) ? plain(text(b.reply_body)!) : undefined) ?? text(b.preview_text) ?? "";
  return { type, campaignId, email, text: words, subject: text(b.subject) ?? text(message.subject) };
}

/** The campaign a webhook call names, read before its signature is checked (to find that campaign's secret). */
export const campaignOf = (body: unknown): number | undefined => (body && typeof body === "object" ? num((body as Record<string, unknown>).campaign_id) || undefined : undefined);
