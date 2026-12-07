// Smartlead (smartlead.ai), the tool that sends outreach email: its API as
// plain calls, the starter emails a new campaign begins with, the fill-ins
// each owner is sent with, and how its webhook events read. No database
// here; convex/sendingTool.ts runs it.
//
// The API (api.smartlead.ai, read Dec 2026): https://server.smartlead.ai/api/v1,
// the key as ?api_key=. An error never carries the address, which holds the key.

type Fetch = typeof fetch;
const BASE = "https://server.smartlead.ai/api/v1";
/** The most leads one add call takes (Smartlead allows 1,000; a smaller call fails smaller). */
export const LEADS_PER_CALL = 500;

export type Step = { subject: string; body: string; delayDays: number };
export type ToolCampaign = { id: number; name: string; status: string; createdAt?: string };
export type ToolLead = { email: string; first_name?: string; last_name?: string; company_name?: string; custom_fields: Record<string, string> };
export type Added = { uploaded: number; already: number; invalid: number; blocked: number; unsubscribed: number; bounced: number; limit: boolean };

const num = (x: unknown) => (typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : 0);
const text = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);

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
      throw new Error(`Smartlead: HTTP ${response.status}${detail ? ` (${detail.slice(0, 200)})` : ""}`);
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
      const rows = await call<Array<{ id?: unknown; from_email?: unknown }>>("GET", "/email-accounts/?limit=100");
      return (Array.isArray(rows) ? rows : []).filter((r) => typeof r.id === "number").map((r) => ({ id: r.id as number, email: text(r.from_email) ?? "" }));
    },
    addEmailAccounts: (campaignId: number, ids: number[]) => call<unknown>("POST", `/campaigns/${campaignId}/email-accounts`, { email_account_ids: ids }),
    /** Up to LEADS_PER_CALL owners into a campaign. Smartlead leaves out its own blocked, bounced and unsubscribed addresses and says how many. */
    addLeads: async (campaignId: number, leads: ToolLead[]): Promise<Added> => {
      const r = await call<Record<string, unknown>>("POST", `/campaigns/${campaignId}/leads`, { lead_list: leads, settings: { ignore_duplicate_leads_in_other_campaign: false } });
      if (r.ok === false) throw new Error(`Smartlead: ${text(r.error) ?? text(r.message) ?? "the owners weren't added"}`.slice(0, 240));
      return {
        uploaded: num(r.upload_count),
        already: num(r.already_added_to_campaign) + num(r.duplicate_count) + num(r.skipped_in_other_campaign_count),
        invalid: num(r.invalid_email_count),
        blocked: num(r.block_count),
        unsubscribed: num(r.unsubscribed_leads),
        bounced: num(r.bounce_count),
        limit: r.is_lead_limit_exhausted === true,
      };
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

// ---- The fill-ins each owner is sent with ----

/** The fill-ins a campaign's emails can use, as {{name}}: what the screen lists and the starter emails use. */
export const FILL_INS = ["first_name", "company_name", "property_address", "city", "opening_line", "why"] as const;

export type OwnerForTool = {
  email: string;
  /** The owner's name on the roll. */
  name: string;
  company?: string;
  /** The person behind a company, first name first. */
  person?: string;
  /** The property's street address, tidied ("1200 N Garfield St"). */
  property?: string;
  city: string;
  why?: string;
  /** One sentence written for this owner; a plain one stands in when there's none. */
  openingLine?: string;
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
/** The first name to greet: the named person's, or a person-owner's (the roll writes surname first); "there" otherwise. */
export function greetingName(o: Pick<OwnerForTool, "name" | "company" | "person">): string {
  const words = (s: string) => s.trim().split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'’-]+$/.test(w));
  if (o.person) return words(o.person)[0] ? cap(words(o.person)[0]) : "there";
  if (o.company) return "there";
  const w = words(o.name);
  return w.length >= 2 ? cap(w[1]) : "there";
}

/** The plain sentence an email opens with when nothing was written for the owner. */
export const plainOpening = (o: Pick<OwnerForTool, "property" | "city">) =>
  o.property ? `I'm reaching out about your property at ${o.property}.` : `I'm reaching out to property owners in ${o.city}.`;

/** One owner as Smartlead takes them. Every fill-in has a value, so an email never goes out with a hole in it. */
export function leadFor(o: OwnerForTool): ToolLead {
  const first = greetingName(o);
  const last = o.person ? o.person.trim().split(/\s+/).slice(1).join(" ") : "";
  return {
    email: o.email.trim().toLowerCase(),
    first_name: first,
    ...(last ? { last_name: last } : {}),
    company_name: o.company ?? o.name,
    custom_fields: {
      property_address: o.property ?? `your property in ${o.city}`,
      city: o.city,
      why: o.why ?? "",
      opening_line: text(o.openingLine)?.replace(/\s+/g, " ").slice(0, 400) ?? plainOpening(o),
    },
  };
}

// ---- The starter emails ----

export type Sender = { name: string; company: string; trades: string[]; phone?: string; city: string; postal?: string };
const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");

/**
 * The three emails a new campaign starts with, for the contractor to edit in
 * Smartlead: a short first email and two nudges, 3 and 7 days on. Plain and
 * true: no prices, promises or past work. The company's postal address ends
 * each one (the law asks for it); Smartlead adds the unsubscribe line.
 */
export function starterSequence(s: Sender): Step[] {
  const me = s.name.trim().split(/\s+/)[0] || s.company;
  const work = s.trades.length ? `${s.trades.slice(0, 2).join(" and ").toLowerCase()} work` : "work";
  const sign = [s.name, s.company, s.phone].filter(Boolean).join("\n");
  const foot = s.postal ? `\n\n${s.company} · ${s.postal}` : "";
  return [
    {
      subject: "About {{property_address}}",
      delayDays: 0,
      body: html(`Hi {{first_name}},\n\n{{opening_line}}\n\nI'm ${me} with ${s.company}. We do ${work} around ${s.city}, and I'd be glad to take a look and put together a free quote if anything's on your list this year.\n\nWould a quick call this week work?\n\n${sign}${foot}`),
    },
    {
      subject: "",
      delayDays: 3,
      body: html(`Hi {{first_name}},\n\nJust following up on my note about {{property_address}}. Happy to take a quick look whenever it suits you.\n\n${me}${foot}`),
    },
    {
      subject: "",
      delayDays: 7,
      body: html(`Hi {{first_name}},\n\nI'll leave it here so I'm not filling your inbox. If anything comes up at {{property_address}}, ${s.phone ? `you can reach me at ${s.phone}` : "just reply to this email"}.\n\n${me}${foot}`),
    },
  ];
}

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
