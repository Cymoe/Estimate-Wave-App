import { useCallback, useEffect, useState } from 'react';
import { outreachAPI } from '../../lib/api';

type Read = { status: 'ok'; text: string; checkedAt: string } | { status: string; checkedAt: string };
const READS: Record<string, () => Promise<Read>> = {
  tracerfy: async () => {
    const b = await outreachAPI.tracerfyBalance();
    return b.status === 'ok' ? { ...b, text: `${b.credits.toLocaleString('en-US')} ${b.credits === 1 ? 'credit' : 'credits'} left` } : b;
  },
  leadmagic: () => amount('leadmagic'),
  skipmatch: () => amount('skipmatch'),
};
async function amount(source: 'leadmagic' | 'skipmatch'): Promise<Read> {
  const b = await outreachAPI.sourceBalance(source);
  if (b.status !== 'ok') return b;
  const text = b.unit === 'cents'
    ? `${(b.amount / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })} left`
    : `${b.amount.toLocaleString('en-US', { maximumFractionDigits: 1 })} credits left`;
  return { ...b, text };
}

/** The sources whose own account can be asked what's left, for free. The rest never show a guess. */
export const readsCredits = (source: string) => source in READS;

const WHY: Record<string, string> = { missing: 'No key saved for this source.', unauthorized: 'The key was refused.' };

export type Credits = { busy: boolean; read?: Read };

/** What each of these sources has left: read when the page opens and again on `check`. Free, and buys nothing. */
export function useSourceCredits(sources: string[]) {
  const [credits, setCredits] = useState<Record<string, Credits>>({});
  const check = useCallback(async (source: string) => {
    setCredits((all) => ({ ...all, [source]: { ...all[source], busy: true } }));
    const read = await READS[source]().catch((): Read => ({ status: 'unavailable', checkedAt: new Date().toISOString() }));
    setCredits((all) => ({ ...all, [source]: { busy: false, read } }));
  }, []);
  const key = sources.filter(readsCredits).join();
  useEffect(() => {
    if (key) key.split(',').forEach((source) => void check(source));
  }, [key, check]);
  return { credits, check };
}

/** One short line for a source's card. */
export const creditsLine = (c: Credits | undefined) => (c?.read ? ('text' in c.read ? c.read.text : "Couldn't check credits") : c?.busy ? 'Checking credits…' : undefined);

/** The same in full: why a read failed, when it was made, and a way to ask again. */
export function SourceCredits({ credits, onCheck }: { credits?: Credits; onCheck: () => void }) {
  const read = credits?.read;
  return (
    <div className="space-y-2">
      <p role="status" className="tabular-nums">
        {read && ('text' in read ? <span className="text-xl text-white">{read.text}</span> : <span className="text-amber-300">{WHY[read.status] ?? "Couldn't check. Try again later."}</span>)}
        {read && <span className="block text-xs text-gray-400">Checked <time dateTime={read.checkedAt}>{new Date(read.checkedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</time></span>}
      </p>
      <button type="button" disabled={!credits || credits.busy} onClick={onCheck} className="min-h-[44px] rounded border border-[#446283] px-4 text-[#99caff] hover:bg-[#336699]/20 disabled:opacity-50">
        {credits && !credits.busy ? 'Check again' : 'Checking…'}
      </button>
    </div>
  );
}
