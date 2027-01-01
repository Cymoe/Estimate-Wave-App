import { tidyCase } from '../../../convex/lib/addressCase';
import type { Buying } from '../../../convex/lib/fillIns';
import { kindOf, recipientOf, wordsFor, type Letter } from '../../../convex/lib/sellerLetter';

export { heldBack, kindOf, letterProblem, propertyWords, recipientOf, wordsFor, type Letter } from '../../../convex/lib/sellerLetter';
type Owner = Parameters<typeof wordsFor>[1];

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

/** The whole page: return address, date, who it's to, the words, the signature and the small print. */
export function letterPage(p: { back: string; to: string; body: string; from: string; phone: string; small: string }): string {
  const date = new Date().toLocaleDateString('en-US', { dateStyle: 'long' });
  const said = p.body.trim().replace(/\{me\}/g, () => p.from.trim()).replace(/\{phone\}/g, () => p.phone.trim());
  return [p.back.trim(), date, p.to.trim(), `${said}\n${p.from.trim()}\n${p.phone.trim()}`, p.small.trim()].filter(Boolean).join('\n\n');
}

export const pageFor = (l: Letter, o: Owner, list: Buying, city: string) =>
  letterPage({ ...l, to: recipientOf(tidyCase(o.name) ?? o.name, o.mailing), body: wordsFor(l[kindOf(o, list)], o, city) });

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
