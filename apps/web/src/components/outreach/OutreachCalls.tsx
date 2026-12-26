import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Globe, Mail, Phone, PhoneOff, Search, Upload } from 'lucide-react';
import { OrganizationContext } from '../layouts/DashboardLayout';
import { ProspectNotes } from '../common/ProspectNotes';
import { prospectGuide } from '../../lib/prospectGuide';
import { useAuth } from '../../contexts/AuthContext';
import { Dialog, ErrorLine, Field, ago, describeError, input, primary, secondary } from '../ops/ui';
import { prospectsAPI, type Prospect, type ProspectDetail, type ProspectOverview } from '../../lib/api';
import { IMPORT_CHUNK, PROSPECT_OUTCOME_LABEL, fillScript, readProspects, type ProspectOutcome, type ProspectStatus } from '../../../convex/lib/prospects';

type Tab = 'call' | 'callback' | 'interested' | 'done';

const TABS: Array<[Tab, string, ProspectStatus[]]> = [
  ['call', 'To call', ['to_call']],
  ['callback', 'Callbacks', ['callback']],
  ['interested', 'Interested', ['interested']],
  ['done', 'Done', ['not_interested', 'wrong_number', 'do_not_call']],
];
const EMPTY: Record<Tab, string> = {
  call: "Nobody left to call right now. Companies that didn't pick up come back the next day.",
  callback: 'No callbacks waiting.',
  interested: 'Nobody yet. Companies you mark Interested show up here.',
  done: 'Nothing finished yet.',
};
const OUTCOMES: ProspectOutcome[] = ['no_answer', 'voicemail', 'not_interested', 'wrong_number'];
const STATUS_LABEL: Record<ProspectStatus, string> = {
  to_call: 'To call',
  callback: 'Call back',
  interested: 'Interested',
  not_interested: 'Not interested',
  wrong_number: 'Wrong number',
  do_not_call: "Don't call again",
};

const pretty = (d: string) => (d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d);
const label = (trade: string) => (trade.charAt(0).toUpperCase() + trade.slice(1)).replace(/\bhvac\b/gi, 'HVAC');
const when = (at: string | number) => new Date(at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const companies = (n: number) => plural(n, 'company', 'companies');
const newImportId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

const about = (p: Prospect) =>
  [label(p.trade), p.city, p.reviews !== undefined && `${p.rating ? `${p.rating}★ ` : ''}${plural(p.reviews, 'review', 'reviews')}`].filter(Boolean).join(' · ');

function CallPreview({ prospect }: { prospect: Prospect }) {
  if (prospect.status === 'not_interested' || prospect.status === 'wrong_number' || prospect.status === 'do_not_call') return null;
  const guide = prospectGuide(prospect.notes);
  const ask = prospect.contactName || guide?.ask;
  return (
    <>
      {ask && (
        <span className="block mt-1 text-sm text-[#8dc2f7]">
          {guide?.priority && <span className="text-xs text-gray-400 tabular-nums">{guide.priority} </span>}
          Ask for {ask}
        </span>
      )}
      {guide && <span className="block text-sm text-gray-200">{guide.question}</span>}
    </>
  );
}

/** Choose a spreadsheet, see what's in it and which account it goes to, then add it. */
function ImportDialog({ org, company, onClose, onChanged }: { org: string; company: string; onClose: () => void; onChanged: () => void }) {
  const [file, setFile] = useState<{ name: string; read: ReturnType<typeof readProspects> }>();
  const [progress, setProgress] = useState<number>();
  const [done, setDone] = useState<{ importId: string; added: number; already: number; blocked: number }>();
  const [undone, setUndone] = useState<number>();
  const [error, setError] = useState<string | null>(null);
  const importId = useRef('');
  const busy = progress !== undefined;

  const choose = async (picked?: File) => {
    setError(null);
    setFile(undefined);
    if (!picked) return;
    try {
      if (picked.size > 5_000_000) throw new Error('Choose a file smaller than 5 MB.');
      const read = readProspects(await picked.text());
      if (read.rows.length === 0) throw new Error('No companies with a phone number were found in that file.');
      importId.current = newImportId();
      setFile({ name: picked.name, read });
    } catch (err) {
      setError(describeError(err, "That file couldn't be read."));
    }
  };

  const add = async () => {
    if (!file) return;
    setError(null);
    setProgress(0);
    const total = { added: 0, already: 0, blocked: 0 };
    try {
      for (let i = 0; i < file.read.rows.length; i += IMPORT_CHUNK) {
        const part = await prospectsAPI.importRows(org, importId.current, file.read.rows.slice(i, i + IMPORT_CHUNK));
        total.added += part.added;
        total.already += part.already;
        total.blocked += part.blocked;
        setProgress(Math.min(file.read.rows.length, i + IMPORT_CHUNK));
      }
      setDone({ importId: importId.current, ...total });
    } catch (err) {
      setError(`${describeError(err, 'The connection dropped.')} ${companies(total.added)} went in. Tap Add again to finish; none will be added twice.`);
    } finally {
      setProgress(undefined);
      onChanged();
    }
  };

  const undo = async () => {
    if (!done) return;
    setError(null);
    setProgress(0);
    let removed = 0;
    try {
      for (let more = true; more; ) {
        const part = await prospectsAPI.undoImport(org, done.importId);
        removed += part.removed;
        more = part.more;
      }
      setUndone(removed);
    } catch (err) {
      setError(describeError(err, "The list couldn't be taken back. Try again."));
    } finally {
      setProgress(undefined);
      onChanged();
    }
  };

  return (
    <Dialog title="Add a list" onClose={() => !busy && onClose()}>
      <div className="space-y-4 text-sm text-gray-300">
        {done ? (
          <>
            <p role="status">
              {undone !== undefined
                ? `Took back ${companies(undone)}.`
                : `Added ${companies(done.added)} to ${company}.${done.already ? ` ${companies(done.already)} were already here.` : ''}${done.blocked ? ` ${companies(done.blocked)} left out: on a do-not-call list.` : ''}`}
            </p>
            <ErrorLine error={error} onDismiss={() => setError(null)} />
            <div className="flex gap-2">
              <button type="button" className={`${primary} flex-1 min-h-[44px]`} onClick={onClose} disabled={busy}>
                Done
              </button>
              {undone === undefined && done.added > 0 && (
                <button type="button" className={`${secondary} min-h-[44px]`} onClick={undo} disabled={busy}>
                  {busy ? 'Taking back…' : 'Undo'}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <p>
              Choose a spreadsheet saved as CSV, with a Company and a Phone column. These companies go into <strong className="text-white">{company}</strong>. Nobody is contacted.
            </p>
            <input type="file" accept=".csv,text/csv" aria-label="List file" disabled={busy} onChange={(e) => void choose(e.target.files?.[0])} className="block w-full text-sm text-gray-300 file:mr-3 file:min-h-[44px] file:px-4 file:rounded file:border-0 file:bg-[#333] file:text-white" />
            {file && (
              <p data-testid="import-preview">
                {companies(file.read.rows.length)} to add.
                {file.read.noPhone > 0 && ` ${plural(file.read.noPhone, 'row has', 'rows have')} no usable phone number.`}
                {file.read.repeats > 0 && ` ${plural(file.read.repeats, 'repeat', 'repeats')} left out.`}
              </p>
            )}
            <ErrorLine error={error} onDismiss={() => setError(null)} />
            <button type="button" className={`${primary} w-full min-h-[44px]`} disabled={!file || busy} onClick={add}>
              {busy ? `Adding ${progress?.toLocaleString()} of ${file?.read.rows.length.toLocaleString()}…` : file ? `Add ${companies(file.read.rows.length)} to ${company}` : 'Add'}
            </button>
          </>
        )}
      </div>
    </Dialog>
  );
}

function ScriptDialog({ org, script, onClose, onSaved }: { org: string; script: string; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState(script);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await prospectsAPI.saveScript(org, text);
      onSaved();
      onClose();
    } catch (err) {
      setError(describeError(err, "The script couldn't be saved."));
      setBusy(false);
    }
  };
  return (
    <Dialog title="What to say" onClose={onClose} wide>
      <Field label="Script" hint="{caller}, {us}, {company}, {trade} and {city} fill in for each call. Clear it all to go back to the starting script.">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={14} maxLength={3000} className={input} />
      </Field>
      <ErrorLine error={error} onDismiss={() => setError(null)} className="mb-3" />
      <button type="button" className={`${primary} w-full min-h-[44px]`} disabled={busy} onClick={save}>
        {busy ? 'Saving…' : 'Save script'}
      </button>
    </Dialog>
  );
}

/** One company: what we know, the script, the number, and how the call went. */
export function CallDialog({ org, id, overview, onClose, onDone }: { org: string; id: string; overview?: ProspectOverview; onClose: () => void; onDone: (message: string, id: string) => void }) {
  const { user } = useAuth();
  const caller = (user?.name || user?.email || 'your name').split(/[\s@]/)[0];
  const [detail, setDetail] = useState<ProspectDetail & { us: string; script: string }>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [callbackAt, setCallbackAt] = useState('');
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      // List rows and the call queue use the same permission and dial checks.
      const [d, context] = await Promise.all([prospectsAPI.open(org, id), overview ?? prospectsAPI.overview(org)]);
      setDetail({ ...d, us: context.company, script: context.script });
      setContactName(d.prospect.contactName ?? '');
      setEmail(d.prospect.email ?? '');
    } catch (err) {
      setError(describeError(err, "This company couldn't be loaded."));
    }
  }, [org, id, overview]);
  useEffect(() => void load(), [load]);

  if (!detail)
    return (
      <Dialog title="Company" onClose={onClose} wide>
        {error ? (
          <>
            <ErrorLine error={error} onDismiss={onClose} />
            <button type="button" className={`${secondary} mt-3 min-h-[44px]`} onClick={load}>
              Try again
            </button>
          </>
        ) : (
          <p className="text-sm text-gray-400">Loading…</p>
        )}
      </Dialog>
    );

  const { prospect: p, calls, blocked, us, script } = detail;
  const closed = p.status === 'not_interested' || p.status === 'wrong_number' || p.status === 'do_not_call';
  const act = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      if (contactName.trim() !== (p.contactName ?? '') || email.trim().toLowerCase() !== (p.email ?? '')) await prospectsAPI.update(org, { id, contactName, email });
      await work();
      if (mounted.current) onDone(message, id);
    } catch (err) {
      setError(describeError(err, "That didn't save. Try again."));
      setBusy(false);
    }
  };
  const log = (outcome: ProspectOutcome) => {
    if (outcome === 'callback' && !callbackAt) return setError('Pick when to call back.');
    return act(
      () => prospectsAPI.log(org, { id, outcome, note: note.trim() || undefined, callbackAt: outcome === 'callback' ? new Date(callbackAt).toISOString() : undefined }),
      `${p.company}: ${PROSPECT_OUTCOME_LABEL[outcome]}.`,
    );
  };
  const button = `${secondary} min-h-[44px]`;

  return (
    <Dialog title={p.company} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="text-sm text-gray-300 space-y-1">
          <p>{about(p)}</p>
          {!closed && p.notes && <ProspectNotes notes={p.notes} contact={p.contactName} />}
          {p.website && (
            <a href={p.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 min-h-[44px] text-[#8dc2f7]">
              <Globe className="w-4 h-4" /> Look at their website
            </a>
          )}
        </div>

        {blocked || closed ? (
          <p className="flex items-start gap-2 text-sm text-red-300" role="alert" data-testid="call-blocked">
            <PhoneOff className="w-4 h-4 mt-0.5 shrink-0" />
            {pretty(p.phone)}: {blocked || STATUS_LABEL[p.status]}
          </p>
        ) : (
          <a href={`tel:+1${p.phone}`} className={`${primary} w-full py-3 text-base`} data-testid="dial">
            <Phone className="w-5 h-5" /> Call {pretty(p.phone)}
          </a>
        )}

        {!closed && <div className="rounded border border-[#2A2A2A] bg-[#151515] p-3 text-sm text-gray-200 whitespace-pre-line" data-testid="call-script">
          {fillScript(script, { caller, us, company: p.company, trade: p.trade, city: p.city })}
        </div>}

        {!closed && (
          <>
            <div className="grid sm:grid-cols-2 gap-x-3">
              <Field label="Who to ask for">
                <input value={contactName} placeholder={prospectGuide(p.notes)?.ask} onChange={(e) => setContactName(e.target.value)} className={input} autoComplete="off" />
              </Field>
              <Field label="Email" hint={p.email ? 'Not checked yet. Confirm it on the call.' : undefined}>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={input} autoComplete="off" />
              </Field>
            </div>
            <Field label="Notes from this call">
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} className={input} />
            </Field>
            <div className="space-y-2" role="group" aria-label="How it went">
              <button type="button" className={`${primary} w-full min-h-[44px]`} disabled={busy} onClick={() => log('interested')}>
                Interested
              </button>
              <div className="grid grid-cols-2 gap-2">
                {OUTCOMES.map((o) => (
                  <button key={o} type="button" className={button} disabled={busy} onClick={() => log(o)}>
                    {PROSPECT_OUTCOME_LABEL[o]}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <input type="datetime-local" aria-label="Call back at" value={callbackAt} onChange={(e) => setCallbackAt(e.target.value)} className={`${input} flex-1 min-w-0`} />
                <button type="button" className={button} disabled={busy} onClick={() => log('callback')}>
                  Call back
                </button>
              </div>
              <button type="button" className={`${button} w-full text-red-300`} disabled={busy} onClick={() => log('do_not_call')}>
                Don't call again
              </button>
            </div>
          </>
        )}
        {p.status !== 'to_call' && p.status !== 'do_not_call' && (
          <button type="button" className={`${button} w-full`} disabled={busy} onClick={() => act(() => prospectsAPI.reopen(org, id), `${p.company} is back on the list to call.`)}>
            Put back on the list to call
          </button>
        )}
        <ErrorLine error={error} onDismiss={() => setError(null)} />

        {calls.length > 0 && (
          <section aria-label="Earlier calls">
            <h3 className="text-xs text-gray-400 mb-2">Earlier calls</h3>
            <ul className="space-y-2 text-sm">
              {calls.map((c) => (
                <li key={c.id} className="border-l-2 border-[#333] pl-3">
                  <span className="text-white">{PROSPECT_OUTCOME_LABEL[c.outcome]}</span>
                  <span className="text-xs text-gray-500"> · {when(c.at)} · {c.by}</span>
                  {c.note && <span className="block text-gray-300 whitespace-pre-line">{c.note}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}

function Workspace({ org }: { org: string }) {
  const [overview, setOverview] = useState<ProspectOverview>();
  const [tab, setTab] = useState<Tab>('call');
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const trade = params.get('trade')?.trim().toLowerCase().slice(0, 40) ?? '';
  const setTrade = (next: string) => {
    const search = new URLSearchParams({ view: 'calls' });
    if (next) search.set('trade', next);
    setParams(search, { replace: true, state: location.state });
  };
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<Prospect[]>();
  const [open, setOpen] = useState('');
  // Asking for more lasts only while the same list is on screen.
  const [asked, setAsked] = useState({ view: '', limit: PAGE });
  const [loadingMore, setLoadingMore] = useState(false);
  const [full, setFull] = useState(false);
  const view = JSON.stringify([org, tab, trade, search]);
  const limit = asked.view === view ? asked.limit : PAGE;
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const load = useCallback(async () => {
    const turn = ++latest.current;
    setError(null);
    try {
      const [o, r] = await Promise.all([prospectsAPI.overview(org), prospectsAPI.list(org, { tab, trade: trade || undefined, search: search || undefined, limit: limit > PAGE ? limit : undefined })]);
      if (turn !== latest.current) return;
      setOverview(o);
      setRows(r);
      setFull(r.length >= limit);
    } catch (err) {
      if (turn === latest.current) setError(describeError(err, "The list couldn't be loaded."));
    } finally {
      if (turn === latest.current) setLoadingMore(false);
    }
  }, [org, tab, trade, search, limit]);
  useEffect(() => setRows(undefined), [view]);
  useEffect(() => void load(), [load]);
  // An answer that lands after the page has moved to another company is dropped.
  useEffect(() => () => void latest.current++, []);

  const total = (statuses: ProspectStatus[]) => overview?.counts.filter((c) => statuses.includes(c.status) && (!trade || c.trade === trade)).reduce((n, c) => n + c.count, 0) ?? 0;
  const trades = [...new Set(overview?.counts.map((c) => c.trade))].sort();
  const empty = overview !== undefined && overview.counts.length === 0;

  const done = (message: string, id: string) => {
    setNotice(message);
    // Straight on to the next one while working down the list.
    const i = rows?.findIndex((r) => r.id === id) ?? -1;
    const next = tab === 'call' && !search && i >= 0 ? rows?.[i + 1] : undefined;
    setRows((r) => (search ? r : r?.filter((x) => x.id !== id)));
    setOpen(next?.id ?? '');
    void load();
  };

  if (!overview)
    return error ? (
      <div className="space-y-3">
        <ErrorLine error={error} onDismiss={() => setError(null)} />
        <button type="button" className={`${secondary} min-h-[44px]`} onClick={load}>
          Try again
        </button>
      </div>
    ) : (
      <p className="text-sm text-gray-400">Loading…</p>
    );

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-gray-400">{overview.company} · Outreach</p>
          <h1 className="text-xl font-semibold">{trade ? label(trade) + ' calls' : 'Sales calls'}</h1>
          <p className="text-sm text-gray-400" data-testid="today">
            Company today · {plural(overview.today.calls, 'call', 'calls')} · {overview.today.answered} answered · {overview.today.interested} interested
          </p>
          {!overview.hours.open && <p className="text-sm text-amber-200/80">{overview.hours.reason}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`${secondary} min-h-[44px]`} onClick={() => setEditing(true)}>
            What to say
          </button>
          <button type="button" className={`${empty ? primary : secondary} min-h-[44px]`} onClick={() => setImporting(true)}>
            <Upload className="w-4 h-4" /> Add a list
          </button>
        </div>
      </div>

      {notice && (
        <p className="mt-3 px-3 py-2 rounded border border-[#336699]/50 bg-[#336699]/10 text-sm text-[#cfe2f5]" role="status">
          {notice}
        </p>
      )}
      <ErrorLine error={error} onDismiss={() => setError(null)} className="mt-3" />

      {empty ? (
        <p className="mt-8 text-sm text-gray-400">No companies yet. Add a list of businesses for {overview.company} to call.</p>
      ) : (
        <>
          <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 rounded border border-[#333] overflow-hidden" role="tablist" aria-label="Sales calls">
            {TABS.map(([value, name, statuses]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value && !search}
                onClick={() => {
                  setTab(value);
                  setTyped('');
                  setSearch('');
                }}
                className={`min-h-[44px] px-3 text-sm ${tab === value && !search ? 'bg-[#336699] text-white' : 'text-gray-300'}`}
              >
                {name} <span className="tabular-nums opacity-70">{total(statuses).toLocaleString()}</span>
              </button>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" aria-hidden="true" />
              <input type="search" aria-label="Find a company" placeholder="Find a company" value={typed} onChange={(e) => setTyped(e.target.value)} className={`${input} pl-9 min-h-[44px]`} />
            </div>
            {(trades.length > 1 || trade) && (
              <select aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)} className={`${input} w-auto max-w-[45%] min-h-[44px]`}>
                <option value="">All trades</option>
                {trade && !trades.includes(trade) && <option value={trade}>{label(trade)}</option>}
                {trades.map((t) => (
                  <option key={t} value={t}>
                    {label(t)}
                  </option>
                ))}
              </select>
            )}
          </div>

          {rows === undefined ? (
            <p className="mt-4 text-sm text-gray-400">{error ? '' : 'Loading…'}</p>
          ) : rows.length === 0 ? (
            <p className="mt-4 text-sm text-gray-400">{search ? `No company called "${search}".` : EMPTY[tab]}</p>
          ) : (
            <ul className="mt-4 space-y-2" data-testid="prospects">
              {rows.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => setOpen(p.id)} className="w-full text-left rounded border border-[#2A2A2A] px-3 py-3 [@media(hover:hover)]:hover:border-[#336699]">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="text-sm text-white">{p.company}</span>
                      {(search || tab === 'done') && <span className="text-xs text-gray-400 shrink-0">{STATUS_LABEL[p.status]}</span>}
                    </span>
                    <span className="block text-sm text-gray-400">{about(p)}</span>
                    <CallPreview prospect={p} />
                    <span className="flex flex-wrap items-center gap-x-3 text-xs text-gray-500 mt-0.5">
                      <span>{pretty(p.phone)}</span>
                      {p.email && (
                        <span className="inline-flex items-center gap-1">
                          <Mail className="w-3 h-3" aria-hidden="true" /> Has an email
                        </span>
                      )}
                      {p.status === 'callback' && <span className="text-amber-200/80">Call back {when(p.place)}</span>}
                      {p.lastCalledAt && p.lastOutcome && (
                        <span>
                          {PROSPECT_OUTCOME_LABEL[p.lastOutcome]} {ago(p.lastCalledAt)}
                        </span>
                      )}
                    </span>
                    {p.lastNote && <span className="block text-xs text-gray-400 mt-1">{p.lastNote}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {rows && rows.length > 0 && full && (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {limit < MOST && (
                <button
                  type="button"
                  className={`${secondary} min-h-[44px]`}
                  disabled={loadingMore}
                  onClick={() => {
                    setLoadingMore(true);
                    setAsked({ view, limit: Math.min(MOST, limit + PAGE) });
                  }}
                >
                  {loadingMore ? 'Loading…' : 'Show more'}
                </button>
              )}
              <p className="text-xs text-gray-500">Showing the first {rows.length.toLocaleString()}.</p>
            </div>
          )}
        </>
      )}

      {open && <CallDialog key={open} org={org} id={open} overview={overview} onClose={() => setOpen('')} onDone={done} />}
      {importing && <ImportDialog org={org} company={overview.company} onClose={() => setImporting(false)} onChanged={load} />}
      {editing && <ScriptDialog org={org} script={overview.script} onClose={() => setEditing(false)} onSaved={load} />}
    </>
  );
}

/** Companies shown at a time, and the most the list goes to. Past that, search. */
const PAGE = 100;
const MOST = 1000;

/** Staff call queues, imports, callbacks and script settings live inside Outreach. */
export function OutreachCalls() {
  const { selectedOrg } = useContext(OrganizationContext);
  return selectedOrg?.id
    ? <Workspace key={selectedOrg.id} org={selectedOrg.id} />
    : <p className="text-sm text-gray-400">Pick a company first.</p>;
}
