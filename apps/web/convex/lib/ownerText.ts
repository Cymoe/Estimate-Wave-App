// Texting owners one at a time from a person's own phone (ownerTexts.ts): which number may be texted, and what the text
// says. Pure functions, free of server imports: the page and the server use the same rules.
import { tidyCase } from "./addressCase";
import { individual } from "./ownerSearch";
import { isEstateOwner } from "./parcels";

type TextPhone = { number: string; type: string; dnc?: boolean; litigator?: boolean; unchecked?: boolean; marked?: string; matchedOfficer?: string };
type Owner = { name: string; company?: string; kinds: string[]; person?: { name: string } };

/** A number worth calling: checked, not on the Do Not Call list and not a known litigator. */
export const callOk = (p: { dnc?: boolean; litigator?: boolean; unchecked?: boolean; marked?: string }) => !p.dnc && !p.litigator && !p.unchecked && !p.marked;

/** The lookup's Do Not Call scrub checks only an owner's best few numbers (skipTrace.ts CHECK_AT_MOST). */
const SCRUBBED_AT_MOST = 3;
export const ON_DNC = "On the Do Not Call list";

/**
 * The mobile to text an owner at, the cleanest first, with what the person texting should know about it. Nobody is left
 * out for a note: the owner of the business reads it and decides. Only an owner with no mobile, or a made-up practice
 * number, has none.
 */
export function textNumber(r: {
  phones: TextPhone[];
  enrichment: { phone?: { simulated?: boolean; source?: string; tries?: Array<{ source: string; outcome: string }> } };
}): { phone: string; notes: string[] } | undefined {
  const cell = r.enrichment.phone;
  if (cell?.simulated) return undefined;
  // The scrub ran and looked at this number; one copied from a related owner was scrubbed there.
  const scrubbed = cell?.source === "shared" || (cell?.tries ?? []).some((t) => t.source === "tracerfy-dnc" && (t.outcome === "hit" || t.outcome === "miss"));
  const mobiles = r.phones.flatMap((p, i) => {
    if (p.type !== "mobile") return [];
    const unchecked = !p.dnc && (!scrubbed || p.unchecked || i >= SCRUBBED_AT_MOST);
    const notes = [p.litigator && "Known to sue over calls and texts", p.dnc && ON_DNC, p.marked && p.marked[0].toUpperCase() + p.marked.slice(1), unchecked && "Not checked against the Do Not Call list"];
    return [{ phone: p.number, notes: notes.filter((n): n is string => Boolean(n)), worst: (p.litigator ? 8 : 0) + (p.dnc ? 4 : 0) + (p.marked ? 2 : 0) + (unchecked ? 1 : 0) }];
  });
  const best = mobiles.sort((a, b) => a.worst - b.worst)[0];
  return best && { phone: best.phone, notes: best.notes };
}

/** "COLE JANE M" or "Cole, Jane" → first and last, for a person; a company has neither. */
export function firstLast(r: Pick<Owner, "name" | "company" | "person">): { first: string; last: string } {
  const person = r.person?.name ?? (r.company ? "" : r.name);
  const parts = (tidyCase(person) ?? "").replace(/,/g, " ").split(/\s+/).filter((w) => w && !/^(&|and)$/i.test(w));
  if (parts.length < 2) return { first: parts[0] ?? "", last: "" };
  // A person the roll named is "LAST FIRST MIDDLE"; one a lookup named is "First Last".
  return r.person?.name ? { first: parts[0], last: parts[parts.length - 1] } : { first: parts[1], last: parts[0] };
}

/**
 * The first name to greet, or nothing when it could be the wrong one: a company, a trust, an estate, an initial, or a
 * number found under someone else's name.
 */
export function greetingName(r: Owner, phone?: { matchedOfficer?: string; marked?: string }): string {
  if (phone?.matchedOfficer || phone?.marked?.includes("another name") || !individual(r) || (!r.person && isEstateOwner(r.name)) || /\b(?:TRUST|LIFE ESTATE|TR|ETUX|ETAL)\b/i.test(r.name)) return "";
  const { first, last } = firstLast(r);
  return last && /^[A-Za-z][A-Za-z'’-]+$/.test(first) ? first : "";
}

export type TextTemplate = { sender: string; body: string };
export const TEXT_MAX = 320;
export const TEXT_BODY = "Hi {name}, this is {me}. I'm a local buyer. Would you consider selling {address}? If not, no problem. Reply STOP and I won't text again.";

/** The message for one owner. With no name it says "Hi,"; with no street address, "your property". */
export const fillText = (t: TextTemplate, to: { first?: string; address?: string }) =>
  t.body
    .replace(/[ \t]*\{name\}/g, to.first ? ` ${to.first}` : "")
    .replace(/\{me\}/g, t.sender.trim())
    .replace(/\{address\}/g, to.address || "your property")
    .trim();

// Why someone was picked is never written to them.
const PRIVATE = /foreclos|auction|delinquen|(?:back|unpaid|owed?|behind on) (?:your )?tax|probate|passed away|deceased|divorce|evict|inherit|\bheirs?\b|heirship|\bliens?\b|lawsuit|\bsued\b|\bfires?\b|\bburn(?:ed|t)\b|code violation|condemned|unsafe/i;

/** What's wrong with a message, or nothing. */
export function textProblem(t: TextTemplate): string | undefined {
  if (!t.sender.trim()) return "Add your name, so they know who is texting.";
  if (!t.body.includes("{me}")) return "Keep {me} in the message. It puts in your name.";
  if (!/\bSTOP\b/.test(t.body)) return "Keep the line that says to reply STOP.";
  if (PRIVATE.test(t.body)) return "Leave out the foreclosure, taxes, probate, liens, a fire or anything else private about why you picked them.";
  const rest = t.body.replace(/\{(?:name|me|address)\}/g, "");
  if (/[{}]/.test(rest)) return "Only {name}, {me} and {address} can be filled in.";
  if (fillText(t, { first: "Christopher", address: "12345 W County Road 1234" }).length > TEXT_MAX) return `Shorten it to ${TEXT_MAX} characters.`;
  return undefined;
}

/** Opens Messages with the text written. */
export const smsLink = (phone: string, body: string) => `sms:${phone.replace(/[^\d+]/g, "")}?&body=${encodeURIComponent(body)}`;
