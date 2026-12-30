import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ExternalLink, Phone, Plus } from 'lucide-react';
import { prospectsAPI, webbSalesAPI, type SalesDeal, type SalesRow, type SalesStage, type SalesWorkspace } from '../../lib/api';
import { prospectGuide } from '../../lib/prospectGuide';
import { afterCall, WEBB_PIPELINE, currency, stageLabels } from '../../lib/webbSales';
import { centralDay } from '../../../convex/lib/emailOutreach';
import { PROSPECT_OUTCOME_LABEL } from '../../../convex/lib/prospects';
import { Dialog, Field, describeError, input, primary, secondary } from '../ops/ui';
import { CallDialog } from './OutreachCalls';
import { FindOpportunity, SalesDealDialog } from './SalesDealDialog';

type View = 'today' | 'pipeline';
type Outcome = 'voicemail' | 'no_answer' | 'callback';
type Sheet = { kind: 'find' } | { kind: 'deal' | 'progress' | 'history' | Outcome; row: SalesRow };
const button = `${secondary} min-h-[44px]`;
const phone = (s: string) => s.replace(/^(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
const when = (v: string | number) => new Date(v).toLocaleString('en-US', {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const due = ({ deal, prospect }: SalesRow) => deal?.nextAt ?? (prospect.status === 'callback' ? prospect.place : undefined);
function step({ deal, prospect: p }: SalesRow) {
  if (deal) return stageLabels[deal.stage];
  if (p.status === 'interested') return 'Interested';
  if (p.status === 'callback') return 'Callback';
  if (p.lastOutcome && p.status !== 'to_call') return PROSPECT_OUTCOME_LABEL[p.lastOutcome];
  return p.lastCalledAt ? 'Follow-up' : 'First call';
}

function LogOutcome({ org, row, outcome, onClose, onSaved }: {
  org: string; row: SalesRow; outcome: Outcome; onClose: () => void; onSaved: (message: string) => void;
}) {
  const [note, setNote] = useState('');
  const [at, setAt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const label = PROSPECT_OUTCOME_LABEL[outcome];
  return (
    <Dialog title={`${label} · ${row.prospect.company}`} onClose={() => { if (!busy) onClose(); }}>
      <form onSubmit={async e => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        try {
          await prospectsAPI.log(org, {
            id: row.prospect.id, outcome, note: note.trim() || undefined,
            callbackAt: outcome === 'callback' ? new Date(at).toISOString() : undefined,
          });
          onSaved(`${row.prospect.company} · ${label}${at ? ' ' + when(at) : ''}`);
        } catch (err) {
          setError(describeError(err, 'This attempt could not be saved.'));
          setBusy(false);
        }
      }}>
        {outcome === 'callback' && <Field label="Call back at" hint={`Local time · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}>
          <input type="datetime-local" className={`${input} min-h-[44px]`} required value={at} onChange={e => setAt(e.target.value)} />
        </Field>}
        <Field label="Call notes (optional)">
          <textarea rows={3} className={input} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />
        </Field>
        {error && <p role="alert" className="text-red-300 mb-3">{error}</p>}
        <button type="submit" className={`${primary} w-full min-h-[44px]`} disabled={busy}>{busy ? 'Saving…' : 'Log call'}</button>
      </form>
    </Dialog>
  );
}

const tones = {
  plain: 'bg-[#336699]/20 text-[#8dc2f7]',
  due: 'bg-amber-500/15 text-amber-200',
  done: 'bg-emerald-500/15 text-emerald-300',
};
function Tag({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return <span className={`inline-block shrink-0 rounded-md px-2 py-1 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

function Detail({ row, show, view, hours, next }: { row: SalesRow; show: (sheet: Sheet) => void; view: View; hours: SalesWorkspace['hours']; next?: boolean }) {
  const { prospect: p, deal, blocked, done } = row;
  const guide = prospectGuide(p.notes);
  const ask = [p.contactName, p.contactTitle].filter(Boolean).join(' · ') || guide?.ask;
  const at = due(row);
  const closed = ['do_not_call', 'wrong_number', 'not_interested'].includes(p.status) || deal?.stage === 'closed';
  const canCall = hours.open && !blocked && !closed && (!done || (p.status === 'callback' && p.lastOutcome === 'callback'));
  const website = p.website && /^https?:\/\//i.test(p.website) ? p.website : undefined;
  const source = guide?.detail?.match(/https:\/\/\S+/)?.[0];
  const details = guide ? guide.detail?.replace(/https:\/\/\S+/g, '').trim() : p.notes;
  const showDeal = Boolean(deal || view === 'pipeline' || done);
  const advance = deal ? afterCall[deal.stage] : 'discovery';
  const today = view === 'today';
  const callback = !deal && p.status === 'callback';
  const trade = p.trade.replace(/hvac/i, 'HVAC').replace(/^./, s => s.toUpperCase());
  const links = (
    <div className="flex items-center gap-x-4 flex-wrap">
      {(website || source) && <a href={source || website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 min-h-[44px] text-sm text-[#8dc2f7]">
        {source ? 'Research source' : 'Website'} <ExternalLink className="w-3.5 h-3.5" aria-hidden />
      </a>}
      <button type="button" onClick={() => show({ kind: 'history', row })} className="min-h-[44px] text-sm text-[#8dc2f7]">Call details &amp; history</button>
    </div>
  );
  return (
    <article className="min-w-0 p-4 sm:p-6 [overflow-wrap:anywhere]" aria-label="Selected company">
      {today ? <Tag tone={done ? 'done' : at ? 'due' : 'plain'}>{done ? 'Called today' : [next && 'Up next', callback ? `Call back ${when(p.place)}` : step(row)].filter(Boolean).join(' · ')}</Tag>
        : <p className="font-medium text-sm text-[#8dc2f7]">{[step(row), p.city, trade].filter(Boolean).join(' · ')}</p>}
      <h2 className={`${today ? 'mt-2' : 'mt-1'} text-xl sm:text-2xl font-semibold tracking-tight`}>{p.company}</h2>
      {today && <p className="text-sm text-gray-400">{[p.city, trade].filter(Boolean).join(' · ')}</p>}
      {ask && <p className="mt-3 text-base font-medium">{ask}</p>}
      {p.email && <p className="text-sm text-gray-400 select-text">{p.email}</p>}
      {at && !(today && callback && !done) && <p className="mt-3 text-sm text-[#8dc2f7]">
        <span className="font-medium">{deal?.nextAction || 'Call back'}</span> · {when(at)}
      </p>}
      {deal && <p className="mt-3 text-sm text-gray-300">
        Pilot {currency(deal.pilotAmount)} · {deal.pilotPaidAt ? 'Paid' : 'Not recorded as paid'}<br />
        {deal.stage === 'active' ? 'Active' : 'Proposed'} monthly fee · {currency(deal.monthlyAmount)}
      </p>}
      {deal?.note && <p className="mt-2 text-sm text-gray-200 whitespace-pre-wrap">{deal.note}</p>}
      {p.lastOutcome && <p className="mt-2 text-sm text-gray-300 whitespace-pre-wrap">
        Last call · {PROSPECT_OUTCOME_LABEL[p.lastOutcome]}{p.lastNote && ` — ${p.lastNote}`}
      </p>}
      {!closed && details && <p className="mt-3 text-sm text-gray-300">{details}</p>}
      {!closed && !deal && guide && <p className="mt-3 border-l-[3px] border-[#336699] pl-3 text-base leading-relaxed text-gray-100">{guide.question}</p>}
      {!today && links}
      <div className={`flex gap-2 flex-wrap items-center ${today ? 'mt-4' : 'mt-2'}`}>
        {canCall ? <a className={`${primary} min-h-[44px] text-base`} href={`tel:+1${p.phone}`}><Phone className="w-4 h-4" aria-hidden /> Call {phone(p.phone)}</a> :
          <p className="text-sm text-gray-300">{phone(p.phone)}{blocked ? ` · ${blocked}` : ''}</p>}
        {(deal || !closed) && <button type="button" onClick={() => show({ kind: 'deal', row })} className={showDeal && !canCall ? `${primary} min-h-[44px]` : button}>
          {deal ? 'Update opportunity' : 'Add to pipeline'}
        </button>}
      </div>
      {canCall && <div className="mt-4">
        <h3 className="text-xs text-gray-400 font-semibold uppercase tracking-wider">{today ? 'How did it go?' : 'Call outcome'}</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {advance && <button type="button" onClick={() => show({ kind: 'progress', row })} className={button}>
            {advance === 'discovery' ? 'Meeting booked' : advance === 'active' ? 'Retainer started' : stageLabels[advance]}
          </button>}
          {(['callback', 'voicemail', 'no_answer'] as const).map(kind => (
            <button key={kind} type="button" onClick={() => show({ kind, row })} className={button}>{PROSPECT_OUTCOME_LABEL[kind]}</button>
          ))}
          <button type="button" onClick={() => show({ kind: 'history', row })} className={button}>{today ? 'More' : 'Other outcomes'}</button>
        </div>
      </div>}
      {today && <div className="mt-2">{links}</div>}
    </article>
  );
}

function Pipeline({ data, show }: { data: SalesWorkspace; show: (sheet: Sheet) => void }) {
  const [stage, setStage] = useState<SalesStage | 'open' | 'interested'>('open');
  const [selected, setSelected] = useState('');
  const rows = data.pipeline.filter(r => stage === 'open' ? r.deal?.stage !== 'closed' : (r.deal?.stage ?? 'interested') === stage);
  const current = rows.find(r => r.prospect.id === selected) ?? rows[0];
  return (
    <>
      <div className="flex items-center justify-between gap-2 flex-wrap my-3">
        <h1 className="text-lg font-semibold">Sales pipeline</h1>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Filter by stage" value={stage} className={`${input} !w-auto min-h-[44px]`} onChange={e => { setSelected(''); setStage(e.target.value as typeof stage); }}>
            <option value="open">All open</option>
            <option value="interested">Interested</option>
            {Object.entries(stageLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button type="button" className={`${primary} min-h-[44px]`} onClick={() => show({ kind: 'find' })}><Plus className="w-4 h-4" aria-hidden />Add opportunity</button>
        </div>
      </div>
      {!current ? <div className="p-6 bg-[#151515] border border-[#333] rounded text-sm text-gray-300">
        {stage === 'open' ? 'No open opportunities. Add a company or mark a call as interested.' : 'No companies in this stage.'}
      </div> :
        <div className="rounded-lg overflow-hidden border border-[#333] bg-[#111] flex flex-col-reverse md:grid md:grid-cols-[minmax(235px,36%)_1fr]">
          <div className="bg-[#161616] border-t md:border-t-0 md:border-r border-[#333] md:max-h-[72dvh] md:overflow-y-auto" role="group" aria-label="Opportunities">
            {rows.map((r, i) => {
              const active = r.prospect.id === current.prospect.id;
              const at = due(r);
              return (
                <button type="button" key={r.prospect.id} aria-pressed={active} onClick={() => setSelected(r.prospect.id)}
                  className={`w-full text-left flex items-center gap-3 px-3 sm:px-4 py-4 border-l-[3px] border-b border-b-[#333] ${active ? 'bg-[#336699]/20 border-l-[#8dc2f7]' : 'border-l-transparent hover:bg-[#222]'}`}>
                  <span className={`w-7 h-7 shrink-0 flex items-center justify-center text-xs font-medium rounded-full ${active ? 'bg-[#336699] text-white' : 'bg-[#222] text-gray-300'}`}>{i + 1}</span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <span className="block font-medium text-sm">{r.prospect.company}</span>
                    <span className="mt-1 block text-xs text-gray-300">{[step(r), at ? when(at) : r.prospect.city].filter(Boolean).join(' · ')}</span>
                    <span className="mt-1 block text-sm text-gray-400">{r.deal?.nextAction || (r.deal ? 'Closed' : 'Set a next step')}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="min-w-0">
            <Detail row={current} view="pipeline" show={show} hours={data.hours} />
          </div>
        </div>}
    </>
  );
}

const card = 'min-w-0 rounded-xl border border-[#333] bg-[#121212]';
const listRow = 'w-full text-left flex items-center gap-3 px-4 py-3 min-h-[60px] border-t border-[#333] [overflow-wrap:anywhere]';

function DueTag({ at }: { at: string }) {
  const day = new Date(at).toDateString();
  const today = new Date().toDateString();
  const time = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (day === today) return <Tag tone="due">Today {time}</Tag>;
  if (Date.parse(at) < Date.now()) return <Tag tone="due">Past due</Tag>;
  return <Tag tone="plain">{new Date(at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, {time}</Tag>;
}

/** Offers and next steps from Pipeline. A tap opens the same form as Update opportunity. */
function NextSteps({ title, empty, rows, detail, show }: {
  title: string; empty: string; rows: SalesRow[]; detail: (deal: SalesDeal) => string; show: (sheet: Sheet) => void;
}) {
  return (
    <section className={card} aria-label={title}>
      <h2 className="px-4 py-3 font-semibold">{title}</h2>
      {rows.length === 0 && <p className="px-4 py-4 border-t border-[#333] text-sm text-gray-400">{empty}</p>}
      {rows.map(row => (
        <button type="button" key={row.prospect.id} className={`${listRow} hover:bg-[#222]`} onClick={() => show({ kind: 'deal', row })}>
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-medium">{row.prospect.company}</span>
            <span className="block text-sm text-gray-400">{detail(row.deal!)}</span>
          </span>
          {row.deal!.nextAt && <DueTag at={row.deal!.nextAt} />}
        </button>
      ))}
    </section>
  );
}

const offerText = (d: SalesDeal) => d.stage === 'pilot_proposed'
  ? `Pilot offer · ${currency(d.pilotAmount)}` : `Monthly offer · ${currency(d.monthlyAmount)} a month`;

function Today({ data, show }: { data: SalesWorkspace; show: (sheet: Sheet) => void }) {
  const [selected, setSelected] = useState('');
  const top = useRef<HTMLElement>(null);
  const rows = data.today;
  const next = rows.find(r => !r.blocked && r.prospect.lastOutcome === 'callback' && r.prospect.status === 'callback')
    ?? rows.find(r => !r.done && !r.blocked) ?? rows.find(r => !r.done);
  const current = rows.find(r => r.prospect.id === selected) ?? next ?? rows[0];
  const remaining = rows.length - data.callsDone;
  const blocked = rows.filter(r => !r.done && r.blocked).length;
  const open = data.pipeline.filter(r => r.deal && r.deal.stage !== 'closed');
  const offers = open.filter(r => r.deal!.stage === 'pilot_proposed' || r.deal!.stage === 'retainer_proposed');
  const coming = open.filter(r => !offers.includes(r) && r.deal!.nextAt);
  const clients = open.filter(r => r.deal!.stage === 'active').length;
  const sum = (stage: SalesStage, amount: 'pilotAmount' | 'monthlyAmount') =>
    offers.reduce((n, r) => n + (r.deal!.stage === stage ? r.deal![amount] : 0), 0);
  // A one-time pilot and a monthly fee are different money, so they're never added together.
  const pilots = sum('pilot_proposed', 'pilotAmount');
  const monthly = sum('retainer_proposed', 'monthlyAmount');
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const pick = (id: string) => {
    setSelected(id);
    top.current?.scrollIntoView?.({ block: 'nearest' });
  };
  return (
    <>
      <h1 className="mt-5 text-2xl sm:text-[28px] font-semibold tracking-tight">Today</h1>
      <p className="text-gray-400">{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/Chicago' })}</p>
      <dl className="my-4 grid grid-cols-2 sm:grid-cols-3 gap-3 tabular-nums">
        {([
          ['Calls today', `${data.callsDone} of ${rows.length}`, ''],
          ['Waiting on an answer', pilots || !monthly ? currency(pilots) : `${currency(monthly)}/mo`,
            [count(offers.length, 'offer'), pilots > 0 && monthly > 0 && `plus ${currency(monthly)} a month`].filter(Boolean).join(' · ')],
          ['Monthly income', currency(data.activeMrr), count(clients, 'active client')],
        ] as const).map(([label, value, note]) => (
          <div key={label} className={`${card} px-4 py-3 max-sm:first:col-span-2`}>
            <dt className="text-sm text-gray-400">{label}</dt>
            <dd className="mt-0.5 text-2xl font-semibold tracking-tight">{value}</dd>
            {note ? <dd className="text-sm text-gray-400">{note}</dd> :
              <dd className="mt-2.5 h-1.5 rounded-full overflow-hidden bg-[#336699]/20" aria-hidden>
                <span className="block h-full rounded-full bg-[#336699]" style={{ width: `${rows.length ? data.callsDone / rows.length * 100 : 0}%` }} />
              </dd>}
          </div>
        ))}
      </dl>
      {!data.hours.open && <p className="text-sm text-amber-200 mb-3">{data.hours.reason} Review your notes here in the meantime.</p>}
      <div className="grid gap-3 items-start lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="grid gap-3 min-w-0">
          {current && <section ref={top} className={`${card} scroll-mt-20`}>
            <Detail row={current} view="today" show={show} hours={data.hours} next={current === next} />
            {current.done && current !== next && <div className="px-4 sm:px-6 pb-5">
              {next ? <button type="button" className={button} onClick={() => setSelected(next.prospect.id)}>
                {next.blocked || !data.hours.open ? 'Review next' : 'Next call'} <ArrowRight className="w-4 h-4" aria-hidden />
              </button>
                : <Link to={WEBB_PIPELINE} className={button}>Review pipeline</Link>}
            </div>}
          </section>}
          <section className={card} aria-label="Today’s calls">
            <div className="flex items-center justify-between gap-2 flex-wrap px-4 py-3">
              <h2 className="font-semibold">Today’s calls</h2>
              <p className="text-sm text-gray-400">
                {[remaining > 0 && `${remaining} left`, blocked > 0 && `${blocked} unavailable`, remaining === 0 && rows.length > 0 && 'All done'].filter(Boolean).join(' · ')}
              </p>
            </div>
            {rows.length === 0 && <p className="px-4 py-4 border-t border-[#333] text-sm text-gray-300">No calls are due. Open Companies to review your lists.</p>}
            <div role="group" aria-label="Call queue">
              {rows.map((r, i) => {
                const active = r === current;
                const at = due(r);
                return (
                  <button type="button" key={r.prospect.id} aria-pressed={active} onClick={() => pick(r.prospect.id)}
                    className={`${listRow} last:rounded-b-xl ${active ? 'bg-[#336699]/20' : 'hover:bg-[#222]'}`}>
                    <span className={`w-7 h-7 shrink-0 flex items-center justify-center text-xs font-medium rounded-full ${r.done ? tones.done : active ? 'bg-[#336699] text-white' : 'bg-[#222] text-gray-300'}`}>
                      {r.done ? <Check aria-hidden className="w-4 h-4" /> : i + 1}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium">{r.prospect.company}</span>
                      <span className="block text-sm text-gray-400">{[step(r), at ? when(at) : r.prospect.city].filter(Boolean).join(' · ')}</span>
                    </span>
                    {r.done ? <Tag tone="done">Done</Tag> : r.blocked && <Tag tone="due">Unavailable</Tag>}
                  </button>
                );
              })}
            </div>
          </section>
        </div>
        <div className="grid gap-3 min-w-0">
          <NextSteps title="Waiting on an answer" empty="No offers are waiting." rows={offers} detail={offerText} show={show} />
          <NextSteps title="Coming up" empty="Nothing is scheduled yet." rows={coming} detail={d => d.nextAction || stageLabels[d.stage]} show={show} />
        </div>
      </div>
    </>
  );
}

export function SalesWorkspaceView({ org, view }: { org: string; view: View }) {
  return <Workspace key={`${org}:${view}`} org={org} view={view} />;
}

function Workspace({ org, view }: { org: string; view: View }) {
  const [data, setData] = useState<SalesWorkspace>();
  const [sheet, setSheet] = useState<Sheet>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const seq = useRef(0);
  const plan = useRef<{ day: string; ready: Promise<null> }>();
  const cancelReads = useCallback(() => { seq.current++; }, []);
  const load = useCallback(async () => {
    const id = ++seq.current;
    try {
      // Await the same daily selection the morning brief uses, including on a
      // tab left open overnight. Refreshes share an in-flight start.
      if (view === 'today') {
        const day = centralDay(Date.now());
        if (plan.current?.day !== day) {
          setData(undefined);
          setSheet(undefined);
          setMessage('');
          plan.current = { day, ready: webbSalesAPI.startToday(org) };
        }
        try {
          await plan.current.ready;
        } catch (err) {
          if (id === seq.current) plan.current = undefined;
          throw err;
        }
        if (id !== seq.current) return;
      }
      const workspace = await webbSalesAPI.workspace(org);
      if (id !== seq.current) return;
      setData(workspace);
      setError('');
    } catch (err) {
      if (id !== seq.current) return;
      setError(describeError(err, 'Could not load your sales workspace.'));
      setData(undefined);
      setSheet(undefined);
    }
  }, [org, view]);
  useEffect(() => {
    void load();
    const refresh = () => { if (!document.hidden) void load(); };
    const interval = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelReads();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load, cancelReads]);
  const close = () => setSheet(undefined);
  const open = (next: Sheet) => { setMessage(''); setSheet(next); };
  const saved = (summary: string) => {
    close();
    setMessage(summary);
    void load();
  };
  return (
    <div className="max-w-6xl mx-auto px-4 md:px-6 pb-12 text-white">
      {message && <p role="status" className="mt-3 text-sm text-emerald-300 [overflow-wrap:anywhere]">{message}</p>}
      {error ? <div className="my-4 space-y-3">
        <p role="alert" className="text-red-300">{error}</p>
        <button className={button} type="button" onClick={load}>Try again</button>
      </div> : !data ? <p role="status" className="py-8 text-gray-400">Loading your sales workspace…</p> :
        <>
          {view === 'pipeline' && <dl className="grid grid-cols-3 divide-x divide-[#333] py-3 border-b border-[#333] tabular-nums">
            {[['Calls done', `${data.callsDone} / ${data.today.length}`], ['Pilot cash', currency(data.pilotCash)], ['Active MRR', currency(data.activeMrr)]].map(([label, value]) => (
              <div key={label} className="pl-2 first:pl-0 sm:pl-5 min-w-0 [overflow-wrap:anywhere]">
                <dt className="text-xs sm:text-sm text-gray-400">{label}</dt>
                <dd className="text-lg sm:text-2xl font-semibold mt-0.5 tracking-tight">{value}</dd>
              </div>
            ))}
          </dl>}
          {view === 'pipeline' ? <Pipeline data={data} show={open} /> : <Today data={data} show={open} />}
          {sheet?.kind === 'find' && <FindOpportunity org={org} pipeline={data.pipeline} onClose={close} onSelect={row => setSheet({ kind: 'deal', row })} />}
          {sheet?.kind === 'history' && <CallDialog org={org} id={sheet.row.prospect.id} onClose={close} onDone={saved} />}
          {sheet && (sheet.kind === 'deal' || sheet.kind === 'progress') && <SalesDealDialog org={org} row={sheet.row} fromCall={sheet.kind === 'progress'} onClose={close} onSaved={saved} />}
          {sheet && (sheet.kind === 'callback' || sheet.kind === 'no_answer' || sheet.kind === 'voicemail') &&
            <LogOutcome org={org} row={sheet.row} outcome={sheet.kind} onClose={close} onSaved={saved} />}
        </>}
    </div>
  );
}
