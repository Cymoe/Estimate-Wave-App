import { useCallback, useEffect, useMemo, useState } from 'react';
import { letterMailAPI, type LetterMailStatus, type OutreachContact } from '../../lib/api';
import type { Buying } from '../../../convex/lib/fillIns';
import { SlideOutDrawer } from '../common/SlideOutDrawer';
import { MailLetters } from './MailLetters';
import { heldBack, keepLetter, kindOf, letterProblem, pageFor, readLetter, savePdf, type Letter } from './sellerLetter';

const field = 'mt-1 block w-full min-w-0 min-h-[44px] border border-[#333333] bg-[#1A1A1A] px-3 py-2 text-base md:text-sm text-white focus:border-[#336699] focus:outline-none';
const count = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'letter' : 'letters'}`;

/**
 * "Letters to these owners": the letter is written once and filled in for everyone on the page, in one PDF to print.
 * Webb Leads staff can also have them mailed (MailLetters). The words and who it's from are kept on this device for next time.
 */
export function LetterSheet({ organizationId, listId, owners, buying, cityFor, notLoaded = 0, sender, onClose }: {
  organizationId: string;
  listId: string;
  owners: OutreachContact[];
  buying: Buying;
  cityFor: (o: OutreachContact) => string;
  /** Owners on the list the page hasn't loaded. */
  notLoaded?: number;
  sender?: string;
  onClose: () => void;
}) {
  const [letter, setLetter] = useState(() => readLetter(organizationId, sender));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [mail, setMail] = useState<LetterMailStatus>();
  const [mailed, setMailed] = useState<Map<string, string>>(new Map());
  // Who has had a letter, and what's on order. The PDF works without it.
  const look = useCallback(async () => {
    try {
      const now = await letterMailAPI.status(organizationId);
      setMailed(new Map(now.allowed ? (await letterMailAPI.mailed(organizationId, owners.map((o) => o.id))).map((m) => [m.owner, m.why]) : []));
      setMail(now);
    } catch {
      // What was last known stands.
    }
  }, [organizationId, owners]);
  useEffect(() => void look(), [look]);
  const { going, held } = useMemo(() => {
    const going: OutreachContact[] = [];
    const held = new Map<string, string[]>();
    for (const o of owners) {
      const why = heldBack(o) ?? mailed.get(o.id);
      if (why) held.set(why, [...(held.get(why) ?? []), o.name]);
      else going.push(o);
    }
    return { going, held: [...held] };
  }, [owners, mailed]);
  const kinds = (['house', 'land'] as const).filter((k) => going.some((o) => kindOf(o, buying) === k));
  const set = (change: Partial<Letter>) => {
    setLetter({ ...letter, ...change });
    setStatus('');
    setError('');
  };
  const page = (o: OutreachContact) => pageFor(letter, o, buying, cityFor(o));

  async function make() {
    const problem = letterProblem(letter, kinds);
    if (problem) return setError(problem);
    setBusy(true);
    setError('');
    const kept = keepLetter(organizationId, letter);
    try {
      await savePdf(going.map(page), `Letters-${going.length}`);
      setStatus(`PDF ready: ${count(going.length)}, each starting on its own page.${kept ? ' Your wording is saved on this device.' : ''}`);
    } catch {
      setError('Couldn’t create the PDF. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SlideOutDrawer isOpen onClose={onClose} title="Letters to these owners">
      <div className="p-6 space-y-4 text-sm text-gray-300" data-testid="letter-sheet">
        <div className="space-y-1">
          <p className="text-lg font-semibold text-white">{going.length ? mail?.connected ? count(going.length) : `${count(going.length)}, one PDF` : 'Nobody here can be written to'}</p>
          {notLoaded > 0 && <p className="text-amber-300">{notLoaded.toLocaleString('en-US')} more on this list aren’t loaded. Close this and load them to include them.</p>}
          {held.map(([why, names]) => (
            <details key={why} className="text-gray-400">
              <summary className="cursor-pointer py-1">{names.length.toLocaleString('en-US')} left out: {why}</summary>
              <p className="pb-2 pl-4 text-xs">{names.join(' · ')}</p>
            </details>
          ))}
        </div>
        {going.length > 0 && (
          <fieldset disabled={busy} className="grid min-w-0 grid-cols-2 gap-3">
            {kinds.map((k) => (
              <label key={k} className="col-span-2">{kinds.length > 1 ? `Letter to ${k} owners` : 'Letter'}
                <textarea className={field} rows={14} value={letter[k]} onChange={(e) => set({ [k]: e.target.value })} />
              </label>
            ))}
            <p className="col-span-2 text-xs text-gray-400">{'{name}'}, {'{property}'} and {'{city}'} are filled in for each owner. {'{me}'} and {'{phone}'} are yours, below.</p>
            <label className="col-span-2">Small print
              <textarea className={field} rows={4} value={letter.small} onChange={(e) => set({ small: e.target.value })} />
            </label>
            <label className="min-w-0">Your name
              <input className={field} value={letter.from} onChange={(e) => set({ from: e.target.value })} />
            </label>
            <label className="min-w-0">Callback number
              <input className={field} type="tel" value={letter.phone} onChange={(e) => set({ phone: e.target.value })} />
            </label>
            <label className="col-span-2">Company and return address
              <textarea className={field} rows={3} value={letter.back} onChange={(e) => set({ back: e.target.value })} />
            </label>
            <div className="col-span-2">First letter
              <p className="mt-1 whitespace-pre-wrap bg-white p-4 text-black" data-testid="first-letter">{page(going[0])}</p>
            </div>
            <p className="col-span-2 text-xs text-gray-400">The PDF is for you to print and send. Downloading it mails nothing.</p>
            <button type="button" className="col-span-2 min-h-[48px] bg-[#336699] font-medium text-white hover:bg-[#2a5580] disabled:opacity-50" onClick={() => void make()}>{busy ? 'Making the PDF…' : `Download ${count(going.length)}`}</button>
          </fieldset>
        )}
        {status && <p role="status" className="text-emerald-300">{status}</p>}
        {error && <p role="alert" className="text-red-400">{error}</p>}
        {mail?.allowed && !mail.connected && <p className="border-t border-[#333333] pt-4 text-gray-400">Mailing these for you isn’t connected yet.</p>}
        {mail?.connected && (
          <MailLetters organizationId={organizationId} listId={listId} ids={going.map((o) => o.id)} letter={letter} orders={mail.orders} onChange={() => void look()} problem={() => {
            const wrong = letterProblem(letter, kinds);
            if (!wrong) keepLetter(organizationId, letter);
            return wrong;
          }} />
        )}
      </div>
    </SlideOutDrawer>
  );
}
