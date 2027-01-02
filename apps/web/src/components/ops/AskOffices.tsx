import { useState } from 'react';
import { OFFICES, REPEAT_MONTHS, isEmail, letterFor, type Office } from '../../../convex/lib/recordOffices';
import { recordsAPI, type OfficeAsk, type OfficeAsks } from '../../lib/api';
import { COUNTY_NAMES, day, errorText } from './records';
import { input, primary, secondary } from './ui';
import { WriteBack } from './WriteBack';

/** Asks the county offices for their records: one line per list, each with its email already written. */
export function AskOffices({ asks, onChange }: { asks: OfficeAsks; onChange: () => void }) {
  const [county, setCounty] = useState<'Midland' | 'Ector'>('Midland');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="border border-[#2A2A2A] rounded" aria-label="Ask the county" data-testid="ask-offices">
      <div className="p-4 pb-3 flex flex-wrap items-center justify-between gap-3">
        <span>
          <h3 className="text-sm font-medium text-white">Ask the county or city for a list</h3>
          <p className="text-xs text-gray-400 mt-0.5">The email is already written. You read it and send it.</p>
        </span>
        <div className="inline-flex rounded border border-[#333] overflow-hidden" role="group" aria-label="County to ask">
          {COUNTY_NAMES.map(([v, l]) => (
            <button key={v} type="button" aria-pressed={county === v} onClick={() => setCounty(v)} className={`px-4 min-h-[44px] text-sm ${county === v ? 'bg-[#336699] text-white' : 'text-gray-300'}`}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <ul className="border-t border-[#2A2A2A] divide-y divide-[#2A2A2A]">
        {OFFICES.filter((o) => o.county === county).map((o) => (
          <OfficeRow
            key={o.key}
            office={o}
            asked={asks.offices.find((a) => a.key === o.key)?.asked}
            signature={asks.signature}
            open={open === o.key}
            onOpen={(on) => setOpen(on ? o.key : null)}
            onChange={onChange}
          />
        ))}
      </ul>
    </section>
  );
}

function statusOf(a: OfficeAsk | undefined): { text: string; tone: string } | null {
  if (!a) return null;
  if (a.status === 'sending') return { text: 'Sending…', tone: 'text-gray-400' };
  if (a.status === 'unsure') return { text: "The app can't tell if this was sent. Check with the office before you ask again.", tone: 'text-amber-300' };
  if (a.status === 'failed') return { text: `Not sent: ${a.error}`, tone: 'text-red-300' };
  if (a.answeredAt) return { text: `Sent ${day(a.sentAt!)}. List came in ${day(a.answeredAt)}.`, tone: 'text-green-400' };
  if (a.late) return { text: `Sent ${day(a.sentAt!)}. No list yet, and it's late. Give them a call.`, tone: 'text-amber-300' };
  return { text: `Sent ${day(a.sentAt!)}. Waiting for the list.${a.repliesHere ? '' : ' Their answer goes to your own email.'}`, tone: 'text-gray-400' };
}

function OfficeRow({ office: o, asked, signature, open, onOpen, onChange }: {
  office: Office;
  asked?: OfficeAsk;
  signature: { name: string; phone: string };
  open: boolean;
  onOpen: (on: boolean) => void;
  onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const status = statusOf(asked);
  const act = async (what: () => Promise<unknown>) => {
    setError(null);
    try {
      await what();
      onChange();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <li className="p-4 space-y-3 text-sm" data-testid={`office-${o.key}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0 flex-1 basis-56">
          <span className="block text-white">{o.label}</span>
          <span className="block text-xs text-gray-500">
            {o.office}
            {o.phone && (
              <>
                {' · '}
                <a href={`tel:+1${o.phone.replace(/\D/g, '')}`} className="inline-block py-1 text-[#7fb2e5]">
                  {o.phone}
                </a>
              </>
            )}
          </span>
          {status && <span className={`block text-xs mt-0.5 ${status.tone}`}>{status.text}</span>}
          {o.lookup && (
            <span className="block text-xs text-gray-500">
              <a href={o.lookup.url} target="_blank" rel="noopener noreferrer" className="inline-block py-1 text-[#7fb2e5] underline underline-offset-2">
                Look it up yourself
              </a>
              {' · '}
              {o.lookup.how}
            </span>
          )}
        </span>
        {!open && asked?.status !== 'sending' && (
          <button type="button" className={`${asked && asked.status !== 'failed' ? secondary : primary} min-h-[44px]`} onClick={() => onOpen(true)}>
            {asked ? 'Ask again' : 'Ask'}
          </button>
        )}
      </div>
      {asked && asked.replies.length > 0 && (
        <ul className="space-y-2">
          {asked.replies.map((r) => (
            <li key={r.id} className="border border-[#333] rounded p-3 space-y-1" data-testid="office-reply">
              <span className="block text-xs text-gray-500 break-words">
                {r.auto ? 'Automatic reply' : r.from} · {day(r.receivedAt)}
              </span>
              {!r.trusted && <span className="block text-xs text-amber-300">This isn't from the office you asked. Don't open links or pay anything.</span>}
              {r.text && <p className="text-gray-300 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">{r.text}</p>}
              {r.error && <span className="block text-xs text-red-300">{r.error}</span>}
              {r.stuck && (
                <button type="button" className={`${secondary} min-h-[44px]`} onClick={() => act(() => recordsAPI.retryReply(r.id))}>
                  Bring the files in again
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {asked?.status === 'sent' && !open && asked.replies.some((r) => r.trusted && !r.auto) && <WriteBack key={asked.wroteBackAt ?? ''} requestId={asked.id} open="Write back" onSent={onChange} />}
      {asked?.status === 'sent' && !open && (
        <label className="flex items-center gap-2 min-h-[44px] text-gray-300">
          <input type="checkbox" className="w-5 h-5" checked={asked.repeat} onChange={(e) => act(() => recordsAPI.setRepeat(asked.id, e.target.checked))} />
          Ask again every {REPEAT_MONTHS} months
        </label>
      )}
      {open && <AskForm office={o} asked={asked} signature={signature} onClose={() => onOpen(false)} onChange={onChange} />}
      {error && (
        <p className="text-red-300" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function AskForm({ office: o, asked, signature, onClose, onChange }: { office: Office; asked?: OfficeAsk; signature: { name: string; phone: string }; onClose: () => void; onChange: () => void }) {
  const [email, setEmail] = useState(asked?.email ?? o.email ?? '');
  const [name, setName] = useState(signature.name);
  const [phone, setPhone] = useState(signature.phone);
  const [repeat, setRepeat] = useState(asked?.repeat ?? false);
  // The letter follows the name and phone until it's changed by hand.
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const letter = letterFor(o, { name, phone });
  const body = edited ?? letter.body;
  const missing = !isEmail(email) ? "Add the office's email address" : !name.trim() || !phone.trim() ? 'Add your name and phone' : null;
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await recordsAPI.send({ office: o.key, email: email.trim(), name, phone, subject: letter.subject, body, repeat });
      onChange();
      if (!r.ok) throw new Error(r.error);
      onClose();
    } catch (err) {
      setError(`It wasn't sent: ${errorText(err)}`);
      setBusy(false);
    }
  };
  const label = 'block space-y-1 text-xs text-gray-400';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${letter.subject}\n\n${body}`);
      setCopied(true);
      setError(null);
    } catch {
      setError("The app couldn't copy it. Press and hold the request below to copy it.");
    }
  };
  return (
    <div className="border border-[#333] rounded p-3 space-y-3" data-testid="ask-form">
      {o.portal && (
        <div className="space-y-2 text-gray-300">
          <p>This office takes requests on its own website. Copy the request, open the site and paste it in. When the list comes, add it under "Have a list already?"</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${primary} min-h-[44px]`} disabled={busy} onClick={copy}>
              {copied ? 'Copied' : 'Copy the request'}
            </button>
            <a href={o.portal} target="_blank" rel="noopener noreferrer" className={`${secondary} min-h-[44px] inline-flex items-center`}>
              Open their website
            </a>
          </div>
          <p className="text-xs text-gray-500">Or, if you have an email address for them, send it from here.</p>
        </div>
      )}
      <label className={label}>
        <span>To</span>
        <input type="email" aria-label="Office email" className={input} value={email} disabled={busy} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {!o.email && !o.portal && <p className="text-xs text-amber-300">{o.phone ? `Call ${o.phone} and ask, "What email do I use for a records request?"` : `Call the ${o.office} and ask, "What email do I use for a records request?"`}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          <span>Your name</span>
          <input aria-label="Your name" autoComplete="name" className={input} value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className={label}>
          <span>Your phone</span>
          <input type="tel" aria-label="Your phone" autoComplete="tel" className={input} value={phone} disabled={busy} onChange={(e) => setPhone(e.target.value)} />
        </label>
      </div>
      <label className={label}>
        <span>{letter.subject}</span>
        <textarea aria-label="Email" rows={14} className={input} value={body} disabled={busy} onChange={(e) => setEdited(e.target.value)} />
      </label>
      <label className="flex items-center gap-2 min-h-[44px] text-gray-300">
        <input type="checkbox" className="w-5 h-5" checked={repeat} disabled={busy} onChange={(e) => setRepeat(e.target.checked)} />
        Ask again every {REPEAT_MONTHS} months
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={`${primary} min-h-[44px]`} disabled={busy || Boolean(missing) || !body.trim()} onClick={send}>
          {busy ? 'Sending…' : 'Send the email'}
        </button>
        <button type="button" className={`${secondary} min-h-[44px]`} disabled={busy} onClick={onClose}>
          Cancel
        </button>
        {missing && <span className="text-xs text-gray-400">{missing}</span>}
      </div>
      {error && (
        <p className="text-red-300" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
