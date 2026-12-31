import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import { listMovesAPI, type ListMove, type MoveSource } from '../../lib/api';
import { useListMove } from '../../lib/live';
import { RE_LISTS } from '../../lib/realEstate';
import { useConfirm } from '../common/ConfirmDialog';
import { describeError } from '../ops/ui';

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const solid = 'inline-flex items-center justify-center min-h-[44px] px-5 rounded text-sm font-medium bg-[#336699] text-white disabled:opacity-50 [@media(hover:hover)]:hover:bg-[#2a5580]';
const quiet = 'inline-flex items-center justify-center min-h-[44px] px-4 rounded text-sm font-medium border border-[#333] text-gray-200 [@media(hover:hover)]:hover:bg-[#222]';
/** A move that hasn't said anything for this long was cut short. */
const STUCK_MS = 3 * 60_000;

/** How a move is going, or how it ended. */
function MoveStatus({ move, toId }: { move: ListMove; toId: string }) {
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState<string | null>(null);
  const going = move.status === 'checking' || move.status === 'moving' || move.status === 'confirming';
  useEffect(() => {
    if (!going) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [going]);
  const lists = count(move.lists, 'list');
  const holds = (c: ListMove['after']) => `${count(c.owners, 'owner')}, ${c.phones.toLocaleString('en-US')} with phones, ${c.emails.toLocaleString('en-US')} with emails, ${c.notes.toLocaleString('en-US')} with notes`;
  const box = 'border rounded p-4 space-y-2 text-sm';
  if (going)
    return (
      <section className={`${box} border-[#336699] bg-[#161616] text-gray-300`} role="status">
        <p className="font-medium text-white">
          {move.status === 'checking' ? 'Checking everybody can move…' : move.status === 'moving' ? `Moving ${lists} from ${move.from}…` : 'Making sure everything arrived…'}
        </p>
        <p>{move.busy.lookups > 0 && move.status === 'moving' ? `Waiting for ${count(move.busy.lookups, 'phone search', 'phone searches')} to finish first.` : 'You can leave this page. It keeps going.'}</p>
        {now - Date.parse(move.updatedAt) > STUCK_MS && (
          <button type="button" className={quiet} onClick={() => void listMovesAPI.resume(toId).catch((err) => setError(describeError(err, 'Try again in a minute.')))}>
            Keep going
          </button>
        )}
        {error && <p role="alert" className="text-red-300">{error}</p>}
      </section>
    );
  if (move.status === 'stopped')
    return (
      <section className={`${box} border-amber-500/50 text-gray-300`} role="status">
        <p className="font-medium text-white">Nothing moved</p>
        {move.busy.lookups > 0 && <p>{count(move.busy.lookups, 'owner is', 'owners are')} still being looked up. Let that finish, then try again.</p>}
        {move.busy.emails > 0 && <p>{count(move.busy.emails, 'owner has', 'owners have')} an email that hasn’t gone out. Send or cancel it, then try again.</p>}
      </section>
    );
  return (
    <section className={`${box} ${move.status === 'done' ? 'border-emerald-500/50' : 'border-amber-500/50'} text-gray-300`} role="status">
      <p className="font-medium text-white">{move.status === 'done' ? `Moved ${lists} from ${move.from}` : 'Moved, but the numbers don’t match'}</p>
      <p>{holds(move.after)}.</p>
      {move.status === 'short' && <p>Before the move: {holds(move.before)}. Nothing was deleted. Tell Claude so it can be checked.</p>}
      <Link to={RE_LISTS} className={quiet}>See my lists</Link>
    </section>
  );
}

/** Moves lists here from another of the owner's companies. Only the platform's owner sees it. */
export function BringLists({ organizationId }: { organizationId: string }) {
  const move = useListMove<ListMove | null>(organizationId);
  const [companies, setCompanies] = useState<MoveSource[] | null>(null);
  const [from, setFrom] = useState('');
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [found, setFound] = useState<Record<string, { phones: number; emails: number }>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, confirmDialog] = useConfirm();
  const company = companies?.find((c) => c.id === from);
  const going = move?.status === 'checking' || move?.status === 'moving' || move?.status === 'confirming';

  const choose = useCallback((c?: MoveSource) => {
    setFrom(c?.id ?? '');
    setTicked(new Set(c?.lists.filter((l) => l.realEstate).map((l) => l.id)));
  }, []);
  // Read again when a move ends: what moved isn't there to tick any more.
  useEffect(() => {
    if (going) return;
    let current = true;
    listMovesAPI.sources(organizationId).then(
      (all) => {
        if (!current) return;
        setCompanies(all);
        choose([...all].sort((a, b) => b.lists.filter((l) => l.realEstate).length - a.lists.filter((l) => l.realEstate).length)[0]);
      },
      (err) => current && setError(describeError(err, "Your lists couldn't be read.")),
    );
    return () => { current = false; };
  }, [organizationId, going, move?.id, choose]);
  // How many phones and emails each list has, one list after another.
  useEffect(() => {
    let current = true;
    void (async () => {
      for (const l of company?.lists ?? []) {
        const sum = { phones: 0, emails: 0 };
        let cursor: string | null = null;
        do {
          const page: Awaited<ReturnType<typeof listMovesAPI.holds>> = await listMovesAPI.holds(l.id, cursor);
          if (!current) return;
          sum.phones += page.phones;
          sum.emails += page.emails;
          cursor = page.cursor;
        } while (cursor);
        setFound((f) => ({ ...f, [l.id]: sum }));
      }
    })().catch(() => undefined); // The owner counts are enough to choose by.
    return () => { current = false; };
  }, [company]);

  const start = async () => {
    if (!company) return;
    const yes = await confirm({
      title: `Move ${count(ticked.size, 'list')} here?`,
      message: `They leave ${company.name}, with their phones, emails and notes. Nobody is deleted.`,
      confirmLabel: 'Move them',
      cancelLabel: 'Not yet',
    });
    if (!yes) return;
    setBusy(true);
    setError(null);
    try {
      await listMovesAPI.start(organizationId, company.id, [...ticked]);
    } catch (err) {
      setError(describeError(err, "The lists couldn't be moved."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 md:p-6 space-y-5 max-w-5xl" data-testid="bring-lists">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold text-white">Bring your lists over</h1>
        <p className="text-sm text-gray-400">Tick the real estate lists to move{company ? ` from ${company.name}` : ''}. Phones, emails and notes come with them.</p>
      </header>
      {move && <MoveStatus move={move} toId={organizationId} />}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {!going && !companies && !error && <p role="status" className="text-sm text-gray-400">Loading your lists…</p>}
      {!going && companies && !companies.length && <p className="text-sm text-gray-400">None of your other companies has a list to move.</p>}
      {!going && companies && companies.length > 1 && (
        <label className="block text-sm text-gray-300 max-w-sm">
          From
          <select value={from} onChange={(e) => choose(companies.find((c) => c.id === e.target.value))}
            className="mt-1 block w-full min-h-[44px] px-3 rounded border border-[#333] bg-[#1A1A1A] text-base md:text-sm text-white">
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      {!going && company && (
        <>
          <ul className="border border-[#333] rounded divide-y divide-[#333] bg-[#161616]">
            {company.lists.map((l) => {
              const on = ticked.has(l.id);
              const has = found[l.id];
              return (
                <li key={l.id}>
                  <label className="flex items-center gap-4 px-4 py-3 min-h-[60px] cursor-pointer">
                    <input type="checkbox" className="peer sr-only" checked={on}
                      onChange={() => setTicked((t) => { const next = new Set(t); if (!next.delete(l.id)) next.add(l.id); return next; })} />
                    <span aria-hidden className={`flex items-center justify-center w-6 h-6 shrink-0 rounded border peer-focus-visible:ring-2 peer-focus-visible:ring-[#7fb0e0] ${on ? 'border-[#336699] bg-[#336699] text-white' : 'border-gray-500'}`}>
                      {on && <Check className="w-4 h-4" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-white break-words">{l.title}</span>
                      <span className="block text-xs text-gray-400">
                        {count(l.owners, 'owner')}{has && ` · ${count(has.phones, 'phone')} · ${count(has.emails, 'email')}`}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={solid} disabled={busy || !ticked.size} onClick={() => void start()}>
              {busy ? 'Starting…' : ticked.size ? `Move ${count(ticked.size, 'list')}` : 'Tick a list to move'}
            </button>
            <Link to={RE_LISTS} className={quiet}>Not now</Link>
          </div>
          <p className="text-sm text-gray-400">Nothing is looked up or charged. Unticked lists stay where they are.</p>
        </>
      )}
      {confirmDialog}
    </div>
  );
}
