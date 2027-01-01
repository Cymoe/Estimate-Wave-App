import { useState, type ReactNode } from 'react';
import type { OutreachMailing } from '../../lib/api';
import { tidyCase } from '../../../convex/lib/addressCase';
import type { Buying } from '../../../convex/lib/fillIns';
import { acresText } from '../../../convex/lib/outreach';
import { greetingName } from '../../../convex/lib/ownerText';
import { isEstateOwner } from '../../../convex/lib/parcels';
import { sharedTract } from './format';

type Props = {
  owner: string;
  mailing: OutreachMailing;
  address: string;
  cadId: string;
  acres?: number;
  tractAcres?: number;
  sender?: string;
  phone?: string;
};

const field = 'mt-1 block w-full min-w-0 min-h-[44px] border border-[#333333] bg-[#1A1A1A] px-3 py-2 text-base md:text-sm text-white focus:border-[#336699] focus:outline-none';

async function download(text: string, name: string) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
  pdf.setFont('helvetica', 'normal').setFontSize(12);
  // One-inch margins on US letter. Render every field as text, including the owner's name.
  const lines: string[] = pdf.splitTextToSize(text, 468);
  for (let i = 0; i < lines.length; i += 36) {
    if (i) pdf.addPage();
    pdf.text(lines.slice(i, i + 36), 72, 84, { lineHeightFactor: 1.5 });
  }
  pdf.save(`${name.replace(/[^a-zA-Z0-9_-]/g, '')}-letter.pdf`);
}

/** A letter to edit, then copy or save as a PDF. Nothing is mailed. {me} and {phone} in it are the name and number below it. */
function Draft({ owner, mailing, start, small, file, sender, phone }: { owner: string; mailing: OutreachMailing; start: string; small?: string; file: string; sender?: string; phone?: string }) {
  const city = [tidyCase(mailing.city), mailing.state].filter(Boolean).join(', ');
  const recipient = [owner, tidyCase(mailing.address), [city, mailing.zip].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  const [to, setTo] = useState(recipient);
  const [body, setBody] = useState(start);
  const [end, setEnd] = useState(small ?? '');
  const [from, setFrom] = useState(sender ?? '');
  const [number, setNumber] = useState(phone ?? '');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  async function prepare(format: 'copy' | 'pdf') {
    if (!to.trim() || !body.trim() || !from.trim() || !number.trim()) {
      return setError('Include the recipient, letter, your name and a callback number.');
    }
    const date = new Date().toLocaleDateString('en-US', { dateStyle: 'long' });
    const said = body.trim().replace(/\{me\}/g, () => from.trim()).replace(/\{phone\}/g, () => number.trim());
    const text = `${date}\n\n${to.trim()}\n\n${said}\n${from.trim()}\n${number.trim()}${end.trim() ? `\n\n${end.trim()}` : ''}`;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (format === 'copy') await navigator.clipboard.writeText(text);
      else await download(text, file);
      setStatus(format === 'copy' ? 'Letter copied.' : 'PDF ready.');
    } catch {
      setError(format === 'copy' ? 'Couldn’t access the clipboard. Try downloading the PDF.' : 'Couldn’t create the PDF. Try copying the letter.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-2 gap-3 pb-3" onChange={() => { setStatus(''); setError(''); }}>
      <label className="col-span-2">Recipient and mailing address
        <textarea className={field} rows={3} value={to} onChange={(e) => setTo(e.target.value)} />
      </label>
      {(!mailing.address || !mailing.city || !mailing.state || !mailing.zip) &&
        <p className="col-span-2 text-xs text-amber-300">The tax record has an incomplete mailing address. Check it before mailing.</p>}
      <label className="col-span-2">Letter
        <textarea className={field} rows={small ? 14 : 9} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      {small && (
        <label className="col-span-2">Small print
          <textarea className={field} rows={4} value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
      )}
      {small && <p className="col-span-2 text-xs text-gray-400">{'{me}'} and {'{phone}'} become your name and number below.</p>}
      <label className="min-w-0">Your name
        <input className={field} value={from} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label className="min-w-0">Callback number
        <input className={field} type="tel" value={number} onChange={(e) => setNumber(e.target.value)} />
      </label>
      <p className="col-span-2 text-xs text-gray-400">Draft only. Copy or download your letter before closing.</p>
      <button type="button" className="min-h-[44px] border border-[#444444] text-white hover:bg-[#222222]" onClick={() => void prepare('copy')}>Copy letter</button>
      <button type="button" className="min-h-[44px] bg-[#336699] text-white hover:bg-[#2a5580]" onClick={() => void prepare('pdf')}>Download PDF</button>
      {status && <p role="status" className="col-span-2 text-xs text-gray-300">{status}</p>}
      {error && <p role="alert" className="col-span-2 text-sm text-red-400">{error}</p>}
    </fieldset>
  );
}

const Folded = ({ children }: { children: ReactNode }) => (
  <details className="text-sm text-gray-300">
    <summary className="cursor-pointer py-3 font-medium text-[#7fb0e0] hover:text-white">Draft letter</summary>
    {children}
  </details>
);

export function LandLetter({ owner, mailing, address, cadId, acres, tractAcres, sender, phone }: Props) {
  const shared = sharedTract({ acres, tractAcres });
  const area = tractAcres ?? acres;
  const size = area ? `, ${acresText(area)} ${shared ? 'in total' : 'on record'}` : '';
  const tract = [address && address !== cadId && address, `Midland CAD ${cadId}${size}`].filter(Boolean).join(' · ');
  const start = `Hi,\n\nI’m looking to buy land in Midland County and wanted to ask if you’d consider selling ${shared ? 'your interest in ' : ''}this property.\n\n${tract}\n\nIf you’re open to it, give me a call. I’d like to hear what you have in mind.\n\nThanks,`;
  return <Folded key={cadId + owner}><Draft owner={owner} mailing={mailing} start={start} file={`Midland-${cadId}`} sender={sender} phone={phone} /></Folded>;
}

const SMALL_PRINT = 'I am a private buyer. I may sell or assign my contract to another buyer. If you already have an agent, please disregard this letter.';

/** A letter asking an owner on a wholesale list to sell. Why they were picked is never said. */
export function SellerLetter({ owner, mailing, address, city, buying, sender }: { owner: { id: string; name: string; company?: string; kinds: string[] }; mailing: OutreachMailing; address: string; city: string; buying: Buying; sender?: string }) {
  const place = tidyCase(address) ?? address;
  const first = greetingName(owner);
  const asIs = buying === 'land' ? 'You can sell it as is.' : 'You can sell it as is, with no cleaning out and no repairs.';
  const start = `Hello${first ? ` ${first}` : ''},\n\nMy name is {me}, and I buy ${buying === 'land' ? 'land' : 'houses'} here in ${city}. I’m writing to ask if you’d consider selling your property at ${place}.\n\n${asIs} You won’t pay me any fees or commission. You choose the timing, and a local title company handles the closing.\n\nThere’s no cost to talk and no obligation. Call or text me at {phone} and mention ${place}.\n\nIf you’re not interested, no problem. Let me know and I won’t write again.\n\nThank you,`;
  return <Folded key={owner.id + address}>{isEstateOwner(owner.name) && <p className="pb-3 text-xs text-amber-300">This looks like an estate, so the owner may have passed away. Find out who to write to first.</p>}<Draft owner={tidyCase(owner.name) ?? owner.name} mailing={mailing} start={start} small={SMALL_PRINT} file={place.replace(/\s+/g, '-')} sender={sender} /></Folded>;
}
