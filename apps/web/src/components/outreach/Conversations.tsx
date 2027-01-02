import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, Mail, MessageSquare, Phone } from 'lucide-react';
import { conversationsAPI, ownerTextsAPI, type ConversationList, type NewMoment, type OwnerThread } from '../../lib/api';
import { useNow } from '../../lib/conversations';
import { MOMENT_ICON, Moments } from './OwnerHistory';

const PAGE = 50;
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.');
const day = (at: string) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const shown = (n: string) => `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`;
const quiet = 'inline-flex min-h-[44px] items-center justify-center gap-2 border border-[#444444] px-3 text-sm text-white hover:bg-[#222222] disabled:opacity-50';
const choice = (on: boolean) => `min-h-[44px] border px-3 text-sm ${on ? 'border-[#336699] bg-[#336699]/20 text-white' : 'border-[#444444] text-gray-300 hover:bg-[#222222]'}`;
const field = 'mt-1 block w-full min-w-0 min-h-[44px] border border-[#333333] bg-[#1A1A1A] px-3 py-2 text-base md:text-sm text-white focus:border-[#336699] focus:outline-none';

/** Everyone the company has been in touch with, who needs an answer first, and one history a person. */
export function Conversations({ organizationId }: { organizationId: string }) {
  const [params, setParams] = useSearchParams();
  const owner = params.get('owner') ?? '';
  const everyone = params.get('show') === 'all';
  const now = useNow();
  const [limit, setLimit] = useState(PAGE);
  const [list, setList] = useState<ConversationList>();
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    return conversationsAPI.watchList(organizationId, { waiting: !everyone, now, limit }, (l) => { setList(l); setError(''); }, (e) => setError(said(e)));
  }, [organizationId, everyone, now, limit]);
  const go = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(change)) if (v === null) next.delete(k); else next.set(k, v);
    setParams(next);
  };
  const show = (all: boolean) => {
    if (all === everyone) return;
    setList(undefined);
    setLimit(PAGE);
    go({ show: all ? 'all' : null });
  };
  return (
    <div className="flex min-h-full flex-col gap-4 p-4 text-white md:flex-row md:p-6" data-testid="conversations">
      <section className={`min-w-0 space-y-3 md:w-[300px] md:shrink-0 lg:w-[360px] ${owner ? 'max-md:hidden' : ''}`} aria-label="People">
        <h1 className="text-2xl font-semibold">Conversations</h1>
        <div className="flex gap-2">
          <button type="button" aria-pressed={!everyone} className={choice(!everyone)} onClick={() => show(false)}>Needs my attention</button>
          <button type="button" aria-pressed={everyone} className={choice(everyone)} onClick={() => show(true)}>Everyone</button>
        </div>
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        {!list && !error && <p role="status" className="text-sm text-gray-400">Loading…</p>}
        {list && list.people.length === 0 && (
          <p className="text-sm text-gray-400">{everyone ? 'Nobody yet. People show up here once you email, text, call or mail them from Outreach.' : 'Nobody is waiting on you.'}</p>
        )}
        {list && list.people.length > 0 && (
          <ul className="divide-y divide-[#333333] border border-[#333333]">
            {list.people.map((p) => {
              const Icon = MOMENT_ICON[p.kind];
              return (
                <li key={p.owner}>
                  <button type="button" aria-current={p.owner === owner || undefined} className={`flex w-full gap-3 p-3 text-left hover:bg-[#1f1f1f] ${p.owner === owner ? 'bg-[#336699]/20' : ''}`} onClick={() => go({ owner: p.owner })}>
                    <Icon className="mt-1 h-4 w-4 shrink-0 text-gray-500" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2"><span className="truncate font-medium">{p.name}</span><span className="shrink-0 text-xs text-gray-500">{day(p.lastAt)}</span></span>
                      <span className="line-clamp-2 text-sm text-gray-400">{p.line}</span>
                      {p.dueAt && p.dueAt <= now && <span className="text-xs text-amber-300">{p.dueWhy === 'callback' ? 'Call back today' : 'Waiting for an answer'}</span>}
                      {p.dueAt && p.dueAt > now && <span className="text-xs text-gray-500">Call back {day(p.dueAt)}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {list?.more && limit < 500 && <button type="button" className={`${quiet} w-full`} onClick={() => setLimit(limit + PAGE)}>Show more</button>}
      </section>
      <section className={`min-w-0 flex-1 ${owner ? '' : 'max-md:hidden'}`} aria-label="Conversation">
        {owner ? <Person key={owner} organizationId={organizationId} contactId={owner} now={now} onBack={() => go({ owner: null })} /> : <p className="pt-12 text-center text-sm text-gray-500">Pick someone to see everything that’s happened with them.</p>}
      </section>
    </div>
  );
}

function Person({ organizationId, contactId, now, onBack }: { organizationId: string; contactId: string; now: string; onBack: () => void }) {
  const [thread, setThread] = useState<OwnerThread | null>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  useEffect(() => conversationsAPI.watchThread(organizationId, contactId, setThread, (e) => setError(said(e))), [organizationId, contactId]);
  async function work(job: () => Promise<string>): Promise<boolean> {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      setStatus(await job());
      return true;
    } catch (e) {
      setError(said(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const text = thread?.phones.find((p) => p.mobile);
  const number = (text ?? thread?.phones[0])?.number;
  const waiting = thread?.dueAt && thread.dueAt <= now;
  return (
    <div className="max-w-2xl space-y-4">
      <button type="button" className={`${quiet} md:hidden`} onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden />Back</button>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {thread === undefined && !error && <p role="status" className="text-sm text-gray-400">Loading…</p>}
      {thread === null && <p className="text-sm text-gray-400">That owner isn’t here any more.</p>}
      {thread && (
        <>
          <header className="space-y-2">
            <h2 className="break-words text-xl font-semibold">{thread.name}</h2>
            <p className="text-sm text-gray-400">{[thread.person !== thread.name && thread.person, thread.address].filter(Boolean).join(' · ')}</p>
            {thread.note && <p className="whitespace-pre-line text-sm text-gray-300">{thread.note}</p>}
            {(thread.stopped || thread.optedOut) && <p className="text-sm text-amber-300">{thread.stopped ? 'They asked you to stop. Don’t call or text them.' : 'They unsubscribed from your emails.'}</p>}
            {thread.stillInCampaign && <p className="text-sm text-amber-300">Not out of Smartlead yet. If this stays here, pause them there yourself.</p>}
            <div className="flex flex-wrap gap-2">
              {thread.phones[0] && <a className={quiet} href={`tel:+1${thread.phones[0].number}`}><Phone className="h-4 w-4" aria-hidden />Call {shown(thread.phones[0].number)}</a>}
              {text && <a className={quiet} href={`sms:+1${text.number}`}><MessageSquare className="h-4 w-4" aria-hidden />Text</a>}
              {thread.email && <a className={quiet} href={`mailto:${thread.email}`}><Mail className="h-4 w-4" aria-hidden />Email</a>}
              {waiting && <button type="button" disabled={busy} className="min-h-[44px] bg-[#336699] px-4 text-sm font-medium hover:bg-[#2a5580] disabled:opacity-50" onClick={() => void work(async () => (await conversationsAPI.done(organizationId, contactId), 'Done.'))}>Done</button>}
            </div>
            {thread.dueAt && <p className="text-xs text-gray-400">{waiting ? (thread.dueWhy === 'callback' ? 'You said you’d call them back.' : 'They’re waiting for an answer.') : `Call back ${day(thread.dueAt)}.`}</p>}
          </header>
          <AddMoment busy={busy} texts={Boolean(number)} onAdd={(m) => work(async () => {
            if (m.kind === 'text') {
              await ownerTextsAPI.sent(organizationId, contactId, number!, m.words);
              return 'Saved.';
            }
            const r = await conversationsAPI.add(organizationId, contactId, { ...m, kind: m.kind });
            if (m.kind === 'email_in' && !m.stop) return `Saved. No more emails go to them by themselves.${r.stillInCampaign ? ' They’re being taken out of Smartlead too.' : ''}`;
            return !m.stop ? 'Saved.' : r.stillInCampaign ? 'Saved. Texts and emails from here are off. They’re being taken out of Smartlead too.' : 'Saved. Texts, emails and letters to them are off.';
          })} />
          {status && <p role="status" className="text-sm text-emerald-300">{status}</p>}
          <Moments thread={thread} onRemove={busy ? undefined : (m) => void work(async () => (m.text ? await ownerTextsAPI.undoSent(organizationId, m.text) : await conversationsAPI.remove(organizationId, m.log!), 'Removed.'))} />
        </>
      )}
    </div>
  );
}

/** A text of ours is kept with the others marked sent, so nobody is texted twice. */
type Entry = Omit<NewMoment, 'kind'> & { kind: NewMoment['kind'] | 'text' };
const KINDS = [['call', 'I called'], ['text', 'I texted'], ['text_in', 'They texted'], ['email_in', 'They emailed'], ['note', 'Note']] as const;
const OUTCOMES = [['answered', 'They answered'], ['voicemail', 'Voicemail'], ['no_answer', 'No answer']] as const;

/** What happened away from the app. */
function AddMoment({ busy, texts, onAdd }: { busy: boolean; texts: boolean; onAdd: (m: Entry) => Promise<boolean> }) {
  const [kind, setKind] = useState<Entry['kind']>();
  const [outcome, setOutcome] = useState<NonNullable<NewMoment['outcome']>>('answered');
  const [words, setWords] = useState('');
  const [back, setBack] = useState('');
  const [stop, setStop] = useState(false);
  const clear = () => { setKind(undefined); setOutcome('answered'); setWords(''); setBack(''); setStop(false); };
  async function save(e: FormEvent) {
    e.preventDefault();
    // 9 in the morning where they are, on the day picked.
    const m: Entry = { kind: kind!, words, ...(kind === 'call' ? { outcome } : {}), ...(stop ? { stop } : back ? { callBackAt: new Date(`${back}T09:00`).toISOString() } : {}) };
    if (await onAdd(m)) clear();
  }
  const tomorrow = new Date(Date.now() + 86_400_000);
  const first = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  return (
    <form className="space-y-3 border border-[#333333] p-3" onSubmit={(e) => void save(e)}>
      <p className="text-sm font-medium">Add what happened</p>
      <div className="flex flex-wrap gap-2">
        {KINDS.filter(([k]) => k !== 'text' || texts).map(([k, label]) => <button key={k} type="button" aria-pressed={kind === k} className={choice(kind === k)} onClick={() => { clear(); if (kind !== k) setKind(k); }}>{label}</button>)}
      </div>
      {kind && (
        <fieldset disabled={busy} className="space-y-3">
          {kind === 'call' && (
            <div className="flex flex-wrap gap-2">
              {OUTCOMES.map(([o, label]) => <button key={o} type="button" aria-pressed={outcome === o} className={choice(outcome === o)} onClick={() => setOutcome(o)}>{label}</button>)}
            </div>
          )}
          <label className="block text-sm text-gray-300">{kind === 'text_in' ? 'What they said' : kind === 'email_in' ? 'What they said (optional)' : kind === 'text' ? 'What you said (optional)' : kind === 'call' ? 'Notes (optional)' : 'Note'}
            <textarea rows={3} className={field} value={words} onChange={(e) => setWords(e.target.value)} />
          </label>
          {!stop && kind !== 'text' && (
            <label className="block text-sm text-gray-300">Call back on (optional)
              <input type="date" min={first} className={field} value={back} onChange={(e) => setBack(e.target.value)} />
            </label>
          )}
          {kind !== 'note' && kind !== 'text' && (
            <label className="flex min-h-[44px] items-center gap-3 text-sm text-gray-300">
              <input type="checkbox" className="h-5 w-5" checked={stop} onChange={(e) => setStop(e.target.checked)} />They asked me to stop
            </label>
          )}
          <div className="flex gap-2">
            <button type="submit" className="min-h-[44px] bg-[#336699] px-5 text-sm font-medium hover:bg-[#2a5580] disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className={quiet} onClick={clear}>Cancel</button>
          </div>
        </fieldset>
      )}
    </form>
  );
}
