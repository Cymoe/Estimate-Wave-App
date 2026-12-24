import { useState } from 'react';
import type { OutreachMailing } from '../../lib/api';
import { tidyCase } from '../../../convex/lib/addressCase';
import { acresText } from '../../../convex/lib/outreach';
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

async function download(text: string, cadId: string) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
  pdf.setFont('helvetica', 'normal').setFontSize(12);
  // One-inch margins on US letter. Render every field as text, including the owner's name.
  const lines: string[] = pdf.splitTextToSize(text, 468);
  for (let i = 0; i < lines.length; i += 36) {
    if (i) pdf.addPage();
    pdf.text(lines.slice(i, i + 36), 72, 84, { lineHeightFactor: 1.5 });
  }
  pdf.save(`Midland-${cadId.replace(/[^a-zA-Z0-9_-]/g, '')}-letter.pdf`);
}

function Draft({ owner, mailing, address, cadId, acres, tractAcres, sender, phone }: Props) {
  const city = [tidyCase(mailing.city), mailing.state].filter(Boolean).join(', ');
  const recipient = [owner, tidyCase(mailing.address), [city, mailing.zip].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  const shared = sharedTract({ acres, tractAcres });
  const area = tractAcres ?? acres;
  const size = area ? `, ${acresText(area)} ${shared ? 'in total' : 'on record'}` : '';
  const tract = [address && address !== cadId && address, `Midland CAD ${cadId}${size}`].filter(Boolean).join(' · ');
  const [to, setTo] = useState(recipient);
  const [body, setBody] = useState(`Hi,\n\nI’m looking to buy land in Midland County and wanted to ask if you’d consider selling ${shared ? 'your interest in ' : ''}this property.\n\n${tract}\n\nIf you’re open to it, give me a call. I’d like to hear what you have in mind.\n\nThanks,`);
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
    const text = `${date}\n\n${to.trim()}\n\n${body.trim()}\n${from.trim()}\n${number.trim()}`;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (format === 'copy') await navigator.clipboard.writeText(text);
      else await download(text, cadId);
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
        <textarea className={field} rows={9} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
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

export function LandLetter(props: Props) {
  return (
    <details className="text-sm text-gray-300" key={props.cadId + props.owner}>
      <summary className="cursor-pointer py-3 font-medium text-[#7fb0e0] hover:text-white">Draft letter</summary>
      <Draft {...props} />
    </details>
  );
}
