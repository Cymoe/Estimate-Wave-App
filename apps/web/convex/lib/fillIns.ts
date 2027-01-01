// The fill-ins an outreach email can use ({{first_name}}, {{property_address}}…),
// what each owner's are, and the starter emails a template begins as. Shared
// by the company's own template (emailOutreach.ts) and the sending tool's
// campaigns (lib/smartlead.ts). No database or network here.

import { isEstateOwner } from "./parcels";

/** The fill-ins an email can use, as {{name}}. */
export const FILL_INS = ["first_name", "company_name", "property_address", "city", "opening_line", "why"] as const;
export type FillIn = (typeof FILL_INS)[number];

export type OwnerFacts = {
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
export function greetingName(o: Pick<OwnerFacts, "name" | "company" | "person">): string {
  const words = (s: string) => s.trim().split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'’-]+$/.test(w));
  if (o.person) return words(o.person)[0] ? cap(words(o.person)[0]) : "there";
  // An estate's name is the person who died.
  if (o.company || isEstateOwner(o.name)) return "there";
  const w = words(o.name);
  return w.length >= 2 ? cap(w[1]) : "there";
}

/** The plain sentence an email opens with when nothing was written for the owner. */
export const plainOpening = (o: Pick<OwnerFacts, "property" | "city">) =>
  o.property ? `I'm reaching out about your property at ${o.property}.` : `I'm reaching out to property owners in ${o.city}.`;

/** An owner's fill-ins. Every one has a value, so an email never goes out with a hole in it. */
export function valuesFor(o: OwnerFacts): Record<FillIn, string> {
  const written = o.openingLine?.trim().replace(/\s+/g, " ").slice(0, 400);
  return {
    first_name: greetingName(o),
    company_name: o.company ?? o.name,
    property_address: o.property ?? `your property in ${o.city}`,
    city: o.city,
    why: o.why ?? "",
    opening_line: written || plainOpening(o),
  };
}

const MARK = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
/** The text with each {{fill_in}} replaced by the owner's value. */
export const fill = (text: string, values: Record<FillIn, string>) => text.replace(MARK, (whole, name: string) => (name.toLowerCase() in values ? values[name.toLowerCase() as FillIn] : whole));
/** Fill-ins in the text that don't exist ("{{frist_name}}"), and any brace left unpaired: what a template can't be saved with. */
export function badFillIns(text: string): string[] {
  const bad = new Set<string>();
  for (const m of text.matchAll(MARK)) if (!(FILL_INS as readonly string[]).includes(m[1].toLowerCase())) bad.add(`{{${m[1]}}}`);
  if (/\{\{|\}\}/.test(text.replace(MARK, ""))) bad.add("{{ or }} on its own");
  return [...bad];
}
/** Whether the text uses a fill-in. */
export const uses = (text: string, name: FillIn) => [...text.matchAll(MARK)].some((m) => m[1].toLowerCase() === name);

export type Sender = { name: string; company: string; trades: string[]; phone?: string; city: string; postal?: string };
export type Template = { subject: string; body: string; followUps: [string, string] };

/**
 * The emails a template starts as, for the contractor to make their own: a
 * short first email and two nudges. Plain and true: no prices, promises or
 * past work. No postal address or unsubscribe line: those are added on sending.
 */
export function starterTemplate(s: Sender): Template {
  const me = s.name.trim().split(/\s+/)[0] || s.company;
  const work = s.trades.length ? `${s.trades.slice(0, 2).join(" and ").toLowerCase()} work` : "work";
  const sign = [s.name, s.company, s.phone].filter(Boolean).join("\n");
  return {
    subject: "About {{property_address}}",
    body: `Hi {{first_name}},\n\n{{opening_line}}\n\nI'm ${me} with ${s.company}. We do ${work} around ${s.city}, and I'd be glad to take a look and put together a free quote if anything's on your list this year.\n\nWould a quick call this week work?\n\n${sign}`,
    followUps: [
      `Hi {{first_name}},\n\nJust following up on my note about {{property_address}}. Happy to take a quick look whenever it suits you.\n\n${me}`,
      `Hi {{first_name}},\n\nI'll leave it here so I'm not filling your inbox. If anything comes up at {{property_address}}, ${s.phone ? `you can reach me at ${s.phone}` : "just reply to this email"}.\n\n${me}`,
    ],
  };
}

/** A land inquiry specific to the matching parcel, independent of the company's usual service template. */
export function landInquiry(s: Pick<Sender, "name" | "company" | "phone">): Template {
  const me = s.name.trim().split(/\s+/)[0];
  const sign = [s.name, s.company !== s.name ? s.company : "", s.phone].filter(Boolean).join("\n");
  return {
    subject: "Question about {{property_address}}",
    body: `Hi {{first_name}},\n\nI'm reaching out about the land at {{property_address}}. Are you the right person to talk to about it?\n\nThanks,\n${sign}`,
    followUps: [
      `Hi {{first_name}},\n\nJust following up about {{property_address}}. If someone else handles questions about the land, could you point me their way?\n\n${me}`,
      `Hi {{first_name}},\n\nI'll leave it here. If you'd like to talk about {{property_address}}, you can reply to this email.\n\n${me}`,
    ],
  };
}

/** What a wholesale list's owners are asked to sell. */
export type Buying = "house" | "land";

/** Asks an owner on a wholesale list to sell. Why they were picked (taxes, a divorce) is never said. */
export function buyInquiry(s: Pick<Sender, "name" | "company" | "phone">, buying: Buying): Template {
  const me = s.name.trim().split(/\s+/)[0];
  const sign = [s.name, s.company !== s.name ? s.company : "", s.phone].filter(Boolean).join("\n");
  const reach = s.phone ? `reply here or call me at ${s.phone}` : "just reply here";
  return {
    subject: "{{property_address}}",
    body: `Hi {{first_name}},\n\nI buy ${buying === "land" ? "land" : "houses"} here in {{city}}. Would you consider selling {{property_address}}? You can sell it as is${buying === "land" ? "" : ", with no repairs"}.\n\nIf you're open to it, ${reach}. If not, let me know and I won't write again.\n\n${sign}`,
    followUps: [
      `Hi {{first_name}},\n\nJust following up on my note about {{property_address}}. Would you consider selling it? If not, let me know and I won't write again.\n\n${me}`,
      `Hi {{first_name}},\n\nI'll leave it here. If you ever want to talk about selling {{property_address}}, you can reply to this email.\n\n${me}`,
    ],
  };
}
