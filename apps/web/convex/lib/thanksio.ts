// Thanks.io (thanks.io), which prints a letter in handwriting, puts it in a stamped envelope and mails it: its API as
// plain calls, and one of our letters in the form it takes. No database here; convex/letterMail.ts runs it.
//
// The API (docs.thanks.io, read Jan 2027): https://api.thanks.io/api/v2, the key as a Bearer token. Money is in cents.
// Nothing on an order makes a repeat of it safe, so a send whose answer never came is never tried again.
import { tidyCase } from "./addressCase";
import type { Buying } from "./fillIns";
import type { Mailing } from "./outreach";
import { wordsFor, type Letter } from "./sellerLetter";

type Fetch = typeof fetch;
const BASE = "https://api.thanks.io/api/v2";

/** `refused`: Thanks.io said no, so nothing was ordered. Otherwise an order may have gone through. */
export class ThanksError extends Error {
  constructor(message: string, readonly refused: boolean, readonly status?: number) {
    super(message);
  }
}

export type Recipient = { name: string; address: string; city: string; province: string; postal_code: string; country: "US" } & Record<`custom${number}`, string>;
export type Mailer = {
  message: string;
  recipients: Recipient[];
  handwriting_style_id: number;
  handwriting_color: "blue";
  postage_class: "first_class";
  append_or_current_resident: false;
  return_name: string; return_address: string; return_address2?: string; return_city: string; return_state: string; return_postal_code: string;
  metadata?: Record<string, string>;
};
export type Style = { id: number; name: string; sample: string };
export type Estimate = { count: number; cents: number; balanceCents: number; covered: boolean; test: boolean };
type Person = { name: string; address: string; postal: string; why: string };
export type Tracked = { status: string; cents?: number; problems: Person[] };

const obj = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const array = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const list = (x: unknown) => array(x).map(obj);
export const isCancelled = (status: string) => /^cancell?ed$/.test(status);
const text = (x: unknown) => (typeof x === "string" ? x.trim() : typeof x === "number" ? String(x) : "");
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const https = (x: unknown) => (/^https:\/\//.test(text(x)) ? text(x) : "");
/** "Reviewing", "Printing", "Shipped"…, in lower case. */
const statusOf = (order: Record<string, unknown>) => (text(order.display_status) || text(order.status)).toLowerCase();
/** What an order costs: the final figure once there is one. */
const centsOf = (order: Record<string, unknown>) => num(order.order_total) ?? num(order.grand_total) ?? num(order.authorization_total);

export function thanksio(key: string | undefined, fetchFn: Fetch = fetch) {
  async function call(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Record<string, unknown>> {
    if (!key) throw new ThanksError("Thanks.io isn't connected yet", true);
    let response: Response;
    try {
      response = await fetchFn(`${BASE}${path}`, {
        method,
        headers: { Accept: "application/json", Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch {
      throw new ThanksError("Thanks.io didn't answer", false);
    }
    const said = obj(await response.json().catch(() => undefined));
    if (!response.ok) {
      const why = text(said.message) || text(obj(said.error).message) || text(said.error);
      const refused = response.status >= 400 && response.status < 500 && response.status !== 408;
      const words = response.status === 401 || response.status === 403 ? "Thanks.io didn't accept our key" : `Thanks.io said no (${response.status})${why ? `: ${why.split(key).join("…").slice(0, 200)}` : ""}`;
      throw new ThanksError(refused ? words : "Thanks.io had a problem", refused, response.status);
    }
    return said;
  }
  const order = (x: Record<string, unknown>) => ({ id: num(x.id), status: statusOf(x), cents: centsOf(x) });
  return {
    /** The handwritings to choose from, less the typefaces and other alphabets. */
    styles: async (): Promise<Style[]> =>
      list((await call("GET", "/handwriting-styles")).data)
        .filter((s) => ["Realistic", "AI", "Bold"].includes(text(s.type)))
        .flatMap((s) => (num(s.handwriting_style_id) === undefined ? [] : [{ id: num(s.handwriting_style_id)!, name: text(s.name), sample: https(s.sample) }])),
    /** What these letters cost, and what's in the account. Orders nothing. */
    estimate: async (m: Mailer): Promise<Estimate> => {
      const d = obj((await call("POST", "/estimate/windowlessletter", m)).data);
      const [count, cents, balanceCents] = [num(d.total_recipients), num(d.total_cost_in_cents), num(d.current_balance_in_cents)];
      if (count === undefined || cents === undefined || balanceCents === undefined) throw new ThanksError("Thanks.io didn't give a price", true);
      return { count, cents, balanceCents, covered: d.covered_by_balance === true, test: d.test_mode === true };
    },
    /** A picture of the first letter. Orders nothing. */
    preview: async (m: Mailer): Promise<string[]> =>
      array(obj((await call("POST", "/send/windowlessletter", { ...m, recipients: m.recipients.slice(0, 1), preview: true })).data).previews).map(https).filter(Boolean),
    /** Orders the letters: this is what costs money. */
    send: async (m: Mailer) => {
      const said = await call("POST", "/send/windowlessletter", m);
      const made = order(num(said.id) === undefined ? obj(said.data) : said);
      if (made.id === undefined) throw new ThanksError("Thanks.io didn't confirm the order", false);
      return { ...made, id: made.id };
    },
    /** Where an order stands, and the letters it couldn't mail or that came back. */
    track: async (id: number): Promise<Tracked> => {
      const d = obj((await call("GET", `/orders/${id}/track`)).data);
      const o = order(obj(d.order));
      const who = (p: Record<string, unknown>, why: string): Person => ({ name: text(p.name), address: text(p.address), postal: text(p.postal_code), why });
      return { status: o.status, cents: o.cents, problems: [...list(d.errors).map((e) => who(e, text(e.failure) || "couldn't be mailed")), ...list(d.returned).map((r) => who(r, "came back in the mail"))] };
    },
    /** The order carrying our own number, for a send whose answer never came. */
    find: async (ours: string) => {
      const found = list((await call("GET", "/orders/list?items_per_page=100&type=windowlessletter")).data).find((o) => text(obj(o.metadata).letter_order) === ours);
      const made = found && order(found);
      return made?.id === undefined ? undefined : { ...made, id: made.id };
    },
    /** Allowed only until it goes to print; the money goes back to the account as credit. */
    cancel: async (id: number): Promise<{ cancelled: boolean; status: string }> => {
      try {
        const status = statusOf(obj((await call("PUT", `/orders/${id}/cancel`)).order));
        return { cancelled: isCancelled(status), status };
      } catch (e) {
        if (e instanceof ThanksError && e.status === 409) return { cancelled: false, status: "" };
        throw e;
      }
    },
  };
}

/** The deployment's Thanks.io account, from THANKS_IO_API_KEY. */
export const letterService = (env: Record<string, string | undefined> = process.env, fetchFn: Fetch = fetch) => thanksio(env.THANKS_IO_API_KEY?.trim(), fetchFn);

// ---- One of our letters, as Thanks.io takes it ----

/** "Webb Land Co / 1 Main St / Midland, TX 79701", on lines or with commas, as the parts an envelope needs. */
export function returnAddress(back: string, from: string) {
  const m = back.trim().match(/^([\s\S]*?)[\n,]\s*([^,\n]+?),?\s+([A-Za-z]{2}),?\s+(\d{5}(?:-\d{4})?)$/);
  const parts = (m?.[1] ?? "").split(/[\n,]+/).map((p) => p.trim()).filter(Boolean);
  const at = parts.findIndex((p) => /^\d+[A-Z]?\s+\S|^P\.?\s*O\.?\s*Box\b/i.test(p));
  if (!m || at < 0) return undefined;
  return {
    return_name: parts.slice(0, at).join(" ") || from.trim(),
    return_address: parts[at],
    ...(parts.length > at + 1 ? { return_address2: parts.slice(at + 1).join(" ") } : {}),
    return_city: m[2].trim(),
    return_state: m[3].toUpperCase(),
    return_postal_code: m[4],
  };
}

const plain = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...").replace(/\u00a0/g, " ");
/** A filled-in value, with nothing in it Thanks.io would read as a mark of its own. */
const value = (s: string) => plain(s).replace(/[%~{}]/g, "").replace(/\s+/g, " ").trim();
/** Each blank, with the word before a name ("Hello") taken along so nobody gets "Hello ,". */
const BLANK = /(?:[^\s{}]+[ \t]+)?\{name\}|\{property\}|\{city\}/g;

/** What would stop this letter being mailed for us, or nothing. */
export function mailProblem(l: Letter, kinds: Buying[]): string | undefined {
  if (!returnAddress(l.back, l.from)) return "Write the return address on three lines: company, street, then city, state and ZIP (Midland, TX 79701).";
  const all = [...kinds.map((k) => l[k]), l.small, l.from, l.phone].join("\n");
  if (/%\w+%|~\w+~/.test(all)) return "Take out the words between % or ~ signs.";
  if (kinds.some((k) => l[k].length > 3000) || all.length > 8000) return "The letter is too long for one page.";
  for (const k of kinds) {
    const blanks = new Set(l[k].match(BLANK) ?? []);
    if (blanks.has("{name}")) return "Put a word like “Hello” just before {name}.";
    if (blanks.size > 10) return "The letter has too many fill-ins.";
  }
  return undefined;
}

type To = Parameters<typeof wordsFor>[1] & { mailing: Mailing };
/** The letter to one kind of owner, each person's own words sent alongside. */
export function mailerFor(l: Letter, kind: Buying, owners: To[], city: string, style: number): Mailer {
  const body = l[kind].trim();
  const blanks = [...new Set(body.match(BLANK) ?? [])];
  const page = [`${body.replace(BLANK, (b) => `%CUSTOM${blanks.indexOf(b) + 1}%`)}\n${l.from.trim()}\n${l.phone.trim()}`, l.small.trim()].filter(Boolean).join("\n\n");
  return {
    message: plain(page.replace(/\{me\}/g, () => l.from.trim()).replace(/\{phone\}/g, () => l.phone.trim())),
    recipients: owners.map((o) => ({ ...addressOf(o), ...Object.fromEntries(blanks.map((b, i) => [`custom${i + 1}`, value(wordsFor(b, o, city))])) })),
    handwriting_style_id: style,
    handwriting_color: "blue",
    postage_class: "first_class",
    append_or_current_resident: false,
    ...returnAddress(l.back, l.from)!,
  };
}
const addressOf = (o: { name: string; mailing: Mailing }): Recipient => ({
  name: value(tidyCase(o.name) ?? o.name),
  address: value(tidyCase(o.mailing.address) ?? ""),
  city: value(tidyCase(o.mailing.city) ?? ""),
  province: value(o.mailing.state ?? ""),
  postal_code: value(o.mailing.zip ?? ""),
  country: "US",
});
