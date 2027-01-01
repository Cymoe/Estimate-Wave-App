// The letter to owners: who gets one, and the words each one reads. The screen (the PDF) and the server (letters mailed
// for us, convex/letterMail.ts) go by these same rules. No browser and no database here.
import { tidyCase } from "./addressCase";
import type { Buying } from "./fillIns";
import type { Mailing } from "./outreach";
import { greetingName } from "./ownerText";
import { isEstateOwner, isLandUse } from "./parcels";

/** The company's letter, kept on this device: a version for house owners and one for land owners, the small print, and who it's from. */
export type Letter = { house: string; land: string; small: string; from: string; phone: string; back: string };
type Owner = Parameters<typeof greetingName>[0] & {
  mailing: Mailing;
  property?: { address: string; useCode: string };
  status: string;
  why: string;
  email?: { state: string };
};

/** What the owner is asked to sell: the property's own use, or the list's when it has none. */
export const kindOf = (o: Pick<Owner, "property">, list: Buying): Buying => (isLandUse(o.property?.useCode) ? "land" : list);

/** "your property at 100 Main St"; "on Elm St" for a lot with no number; just the city when the roll has only a legal description. */
export function propertyWords(address: string | undefined, city: string): string {
  const street = (tidyCase(address) ?? "").replace(/^0+\s+/, "").trim();
  if (/^[1-9]\d*[A-Z]?\s+\S/i.test(street)) return `your property at ${street}`;
  if (/^[^,:]*\b(?:St|Street|Ave?|Avenue|Dr|Drive|Rd|Road|Ln|Lane|Ct|Court|Pl|Place|Blvd|Hwy|Trl|Cir|Way|Pkwy|Loop|County Rd \d+)$/i.test(street)) return `your property on ${street}`;
  return `your property in ${city}`;
}

/** The letter's words for one owner, still holding {me} and {phone}. */
export const wordsFor = (body: string, o: Owner, city: string) => {
  const first = greetingName(o);
  return body
    .replace(/[ \t]*\{name\}/g, () => (first ? ` ${first}` : ""))
    .replace(/\{property\}/g, () => propertyWords(o.property?.address, city))
    .replace(/\{city\}/g, () => city);
};

export const recipientOf = (owner: string, m: Mailing) =>
  [owner, tidyCase(m.address), [[tidyCase(m.city), m.state].filter(Boolean).join(", "), m.zip].filter(Boolean).join(" ")].filter(Boolean).join("\n");

/** Why an owner gets no letter from the batch, or nothing. */
export function heldBack(o: Owner): string | undefined {
  if (o.status === "not_interested" || o.status === "skip") return "marked not interested or skipped";
  if (o.email?.state === "opted_out") return "asked not to be written to";
  if (o.status === "client") return "already a client";
  if (!o.property) return "no property on the roll";
  if (isEstateOwner(o.name)) return "may have passed away: find out who to write to";
  if (/mail returned/i.test(o.why)) return "the county’s mail came back";
  if (!o.mailing.address || !o.mailing.city || !o.mailing.state || !o.mailing.zip) return "incomplete mailing address";
  return undefined;
}

const MARKS = ["name", "me", "phone", "property", "city"];
/** What's wrong with the letter, or nothing. */
export function letterProblem(l: Letter, kinds: Buying[]): string | undefined {
  if (!l.from.trim() || !l.phone.trim() || !l.back.trim()) return "Add your name, phone number and return address.";
  if (kinds.some((k) => !l[k].trim())) return "The letter is empty.";
  const bad = kinds.flatMap((k) => [...l[k].matchAll(/\{([^{}]*)\}/g)]).find((m) => !MARKS.includes(m[1]));
  return bad && `${bad[0]} can’t be filled in. Use ${MARKS.map((m) => `{${m}}`).join(", ")}.`;
}
