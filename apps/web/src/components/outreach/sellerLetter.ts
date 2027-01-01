import type { OutreachContact, OutreachMailing } from '../../lib/api';
import { tidyCase } from '../../../convex/lib/addressCase';
import type { Buying } from '../../../convex/lib/fillIns';
import { greetingName } from '../../../convex/lib/ownerText';
import { isEstateOwner, isLandUse } from '../../../convex/lib/parcels';

/** The company's letter, kept on this device: a version for house owners and one for land owners, the small print, and who it's from. */
export type Letter = { house: string; land: string; small: string; from: string; phone: string; back: string };
type Owner = Pick<OutreachContact, 'id' | 'name' | 'company' | 'person' | 'kinds' | 'mailing' | 'property' | 'status' | 'why' | 'email'>;

const words = (buying: Buying) =>
  `Hello {name},\n\nMy name is {me}, and I buy ${buying === 'land' ? 'land' : 'houses'} here in {city}. I’m writing to ask if you’d consider selling {property}.\n\n${
    buying === 'land' ? 'You can sell it as is.' : 'You can sell it as is, with no cleaning out and no repairs.'
  } You won’t pay me any fees or commission. You choose the timing, and a local title company handles the closing.\n\nThere’s no cost to talk and no obligation. Call or text me at {phone} and mention {property}.\n\nIf you’re not interested, no problem. Let me know and I won’t write again.\n\nThank you,`;
const START: Letter = {
  house: words('house'),
  land: words('land'),
  small: 'I am a private buyer. I may sell or assign my contract to another buyer. If you already have an agent, please disregard this letter.',
  from: '',
  phone: '',
  back: '',
};

const key = (organizationId: string) => `sellerLetter:${organizationId}`;
export function readLetter(organizationId: string | undefined, sender = ''): Letter {
  try {
    return { ...START, from: sender, ...(organizationId ? JSON.parse(localStorage.getItem(key(organizationId)) ?? '{}') : {}) };
  } catch {
    return { ...START, from: sender };
  }
}
/** Whether it was kept: a private window may refuse. */
export function keepLetter(organizationId: string, letter: Letter): boolean {
  try {
    localStorage.setItem(key(organizationId), JSON.stringify(letter));
    return true;
  } catch {
    return false;
  }
}

/** What the owner is asked to sell: the property's own use, or the list's when it has none. */
export const kindOf = (o: Pick<Owner, 'property'>, list: Buying): Buying => (isLandUse(o.property?.useCode) ? 'land' : list);

/** "your property at 100 Main St"; "on Elm St" for a lot with no number; just the city when the roll has only a legal description. */
export function propertyWords(address: string | undefined, city: string): string {
  const street = (tidyCase(address) ?? '').replace(/^0+\s+/, '').trim();
  if (/^[1-9]\d*[A-Z]?\s+\S/i.test(street)) return `your property at ${street}`;
  if (/^[^,:]*\b(?:St|Street|Ave?|Avenue|Dr|Drive|Rd|Road|Ln|Lane|Ct|Court|Pl|Place|Blvd|Hwy|Trl|Cir|Way|Pkwy|Loop|County Rd \d+)$/i.test(street)) return `your property on ${street}`;
  return `your property in ${city}`;
}

/** The letter's words for one owner, still holding {me} and {phone}. */
export const wordsFor = (body: string, o: Owner, city: string) => {
  const first = greetingName(o);
  return body
    .replace(/[ \t]*\{name\}/g, () => (first ? ` ${first}` : ''))
    .replace(/\{property\}/g, () => propertyWords(o.property?.address, city))
    .replace(/\{city\}/g, () => city);
};

export const recipientOf = (owner: string, m: OutreachMailing) =>
  [owner, tidyCase(m.address), [[tidyCase(m.city), m.state].filter(Boolean).join(', '), m.zip].filter(Boolean).join(' ')].filter(Boolean).join('\n');

/** The whole page: return address, date, who it's to, the words, the signature and the small print. */
export function letterPage(p: { back: string; to: string; body: string; from: string; phone: string; small: string }): string {
  const date = new Date().toLocaleDateString('en-US', { dateStyle: 'long' });
  const said = p.body.trim().replace(/\{me\}/g, () => p.from.trim()).replace(/\{phone\}/g, () => p.phone.trim());
  return [p.back.trim(), date, p.to.trim(), `${said}\n${p.from.trim()}\n${p.phone.trim()}`, p.small.trim()].filter(Boolean).join('\n\n');
}

export const pageFor = (l: Letter, o: Owner, list: Buying, city: string) =>
  letterPage({ ...l, to: recipientOf(tidyCase(o.name) ?? o.name, o.mailing), body: wordsFor(l[kindOf(o, list)], o, city) });

/** Why an owner gets no letter from the batch, or nothing. */
export function heldBack(o: Owner): string | undefined {
  if (o.status === 'not_interested' || o.status === 'skip') return 'marked not interested or skipped';
  if (o.email?.state === 'opted_out') return 'asked not to be written to';
  if (o.status === 'client') return 'already a client';
  if (!o.property) return 'no property on the roll';
  if (isEstateOwner(o.name)) return 'may have passed away: find out who to write to';
  if (/mail returned/i.test(o.why)) return 'the county’s mail came back';
  if (!o.mailing.address || !o.mailing.city || !o.mailing.state || !o.mailing.zip) return 'incomplete mailing address';
  return undefined;
}

const MARKS = ['name', 'me', 'phone', 'property', 'city'];
/** What's wrong with the letter, or nothing. */
export function letterProblem(l: Letter, kinds: Buying[]): string | undefined {
  if (!l.from.trim() || !l.phone.trim() || !l.back.trim()) return 'Add your name, phone number and return address.';
  if (kinds.some((k) => !l[k].trim())) return 'The letter is empty.';
  const bad = kinds.flatMap((k) => [...l[k].matchAll(/\{([^{}]*)\}/g)]).find((m) => !MARKS.includes(m[1]));
  return bad && `${bad[0]} can’t be filled in. Use ${MARKS.map((m) => `{${m}}`).join(', ')}.`;
}

const TALL = 36;
/** One PDF, each letter starting on a page of its own, one-inch margins on US letter. Every field is plain text. */
export async function savePdf(pages: string[], name: string) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
  pdf.setFont('helvetica', 'normal').setFontSize(12);
  pages.forEach((text, n) => {
    const lines: string[] = pdf.splitTextToSize(text, 468);
    // A letter a little too long for a page is set tighter rather than run onto a second sheet.
    const tight = lines.length > TALL && lines.length <= 46;
    const most = tight ? 46 : TALL;
    for (let i = 0; i < lines.length; i += most) {
      if (n || i) pdf.addPage();
      pdf.text(lines.slice(i, i + most), 72, 84, { lineHeightFactor: tight ? 1.15 : 1.5 });
    }
  });
  pdf.save(`${name.replace(/[^a-zA-Z0-9_-]/g, '')}.pdf`);
}
