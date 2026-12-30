import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { ArrowRight, Check, ExternalLink, Phone, Plus, X } from 'lucide-react';
import { prospectsAPI, webbSalesAPI, type SalesDeal, type SalesRow, type SalesStage, type SalesWorkspace } from '../../lib/api';
import { prospectGuide } from '../../lib/prospectGuide';
import { afterCall, WEBB_PIPELINE, currency, stageLabels } from '../../lib/webbSales';
import { centralDay } from '../../../convex/lib/emailOutreach';
import { PROSPECT_OUTCOME_LABEL } from '../../../convex/lib/prospects';
import { Dialog, Field, describeError, input, primary, secondary, tap, usePanel } from '../ops/ui';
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
        : <Tag tone="plain">{step(row)}</Tag>}
      <h2 className="mt-2 text-xl sm:text-2xl font-semibold tracking-tight">{p.company}</h2>
      <p className="text-sm text-gray-400">{[p.city, trade].filter(Boolean).join(' · ')}</p>
      {ask && <p className="mt-3 text-base font-medium">{ask}</p>}
      {p.email && <p className="text-sm text-gray-400 select-text">{p.email}</p>}
      {!today && deal?.stage !== 'closed' && <Progress row={row} />}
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
      <div className="flex gap-2 flex-wrap items-center mt-4">
        {canCall ? <a className={`${primary} min-h-[44px] text-base`} href={`tel:+1${p.phone}`}><Phone className="w-4 h-4" aria-hidden /> Call {phone(p.phone)}</a> :
          <p className="text-sm text-gray-300">{phone(p.phone)}{blocked ? ` · ${blocked}` : ''}</p>}
        {(deal || !closed) && <button type="button" onClick={() => show({ kind: 'deal', row })} className={(deal || !today || done) && !canCall ? `${primary} min-h-[44px]` : button}>
          {deal ? 'Update opportunity' : 'Add to pipeline'}
        </button>}
      </div>
      {canCall && <div className="mt-4">
        <h3 className="text-xs text-gray-400 font-semibold uppercase tracking-wider">How did it go?</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {advance && <button type="button" onClick={() => show({ kind: 'progress', row })} className={button}>
            {advance === 'discovery' ? 'Meeting booked' : advance === 'active' ? 'Retainer started' : stageLabels[advance]}
          </button>}
          {(['callback', 'voicemail', 'no_answer'] as const).map(kind => (
            <button key={kind} type="button" onClick={() => show({ kind, row })} className={button}>{PROSPECT_OUTCOME_LABEL[kind]}</button>
          ))}
          <button type="button" onClick={() => show({ kind: 'history', row })} className={button}>More</button>
        </div>
      </div>}
      <div className="mt-2">{links}</div>
    </article>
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

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isOffer = (r: SalesRow) => r.deal?.stage === 'pilot_proposed' || r.deal?.stage === 'retainer_proposed';

/** A one-time pilot and a monthly fee are different money, so they're never added together. */
function offerMoney(offers: SalesRow[]) {
  const sum = (stage: SalesStage, amount: 'pilotAmount' | 'monthlyAmount') =>
    offers.reduce((n, r) => n + (r.deal?.stage === stage ? r.deal[amount] : 0), 0);
  const pilots = sum('pilot_proposed', 'pilotAmount');
  const monthly = sum('retainer_proposed', 'monthlyAmount');
  return {
    value: pilots || !monthly ? currency(pilots) : `${currency(monthly)}/mo`,
    note: [count(offers.length, 'offer'), pilots > 0 && monthly > 0 && `plus ${currency(monthly)} a month`].filter(Boolean).join(' · '),
  };
}

/** Three numbers across the top. One without a note shows how far along the day is instead. */
function Tiles({ tiles, progress = 0 }: { tiles: Array<[label: string, value: string, note?: string]>; progress?: number }) {
  return (
    <dl className="my-4 grid grid-cols-2 sm:grid-cols-3 gap-3 tabular-nums">
      {tiles.map(([label, value, note]) => (
        <div key={label} className={`${card} px-4 py-3 max-sm:first:col-span-2`}>
          <dt className="text-sm text-gray-400">{label}</dt>
          <dd className="mt-0.5 text-2xl font-semibold tracking-tight">{value}</dd>
          {note ? <dd className="text-sm text-gray-400">{note}</dd> :
            <dd className="mt-2.5 h-1.5 rounded-full overflow-hidden bg-[#336699]/20" aria-hidden>
              <span className="block h-full rounded-full bg-[#336699]" style={{ width: `${progress * 100}%` }} />
            </dd>}
        </div>
      ))}
    </dl>
  );
}

// Every stage sits in one of four columns. The card still names its exact stage.
const columns: Array<{ title: string; short: string; stages: Array<SalesStage | undefined> }> = [
  { title: 'Talking', short: 'Talking', stages: [undefined, 'discovery', 'qualified'] },
  { title: 'Offer sent', short: 'Offer sent', stages: ['pilot_proposed', 'retainer_proposed'] },
  { title: 'In a pilot', short: 'In a pilot', stages: ['pilot_paid', 'pilot_active'] },
  { title: 'Monthly client', short: 'Monthly', stages: ['active'] },
];
const columnOf = (r: SalesRow) => columns.findIndex(c => c.stages.includes(r.deal?.stage));

function Progress({ row }: { row: SalesRow }) {
  const here = columnOf(row);
  return (
    <ol className="mt-4 grid grid-cols-4 gap-1.5" aria-label="How far along">
      {columns.map((c, i) => (
        <li key={c.title} aria-current={i === here ? 'step' : undefined}
          className={`border-t-4 pt-1.5 text-xs ${i === here ? 'border-[#336699] font-semibold' : 'border-[#333] text-gray-400'}`}>{c.short}</li>
      ))}
    </ol>
  );
}

const cardText = (r: SalesRow) => {
  const d = r.deal;
  if (!d) return 'Interested';
  if (isOffer(r)) return offerText(d);
  if (d.stage === 'active') return `${currency(d.monthlyAmount)} a month`;
  return d.stage === 'pilot_paid' || d.stage === 'pilot_active' ? `${stageLabels[d.stage]} · ${currency(d.pilotAmount)}` : stageLabels[d.stage];
};

function CompanyCard({ row, open }: { row: SalesRow; open: (id: string) => void }) {
  const closed = row.deal?.stage === 'closed';
  return (
    <button type="button" onClick={() => open(row.prospect.id)}
      className={`${card} w-full p-3.5 text-left hover:bg-[#222] [overflow-wrap:anywhere]`}>
      <span className="block font-medium">{row.prospect.company}</span>
      <span className="block text-sm text-gray-400">{closed ? row.prospect.city : cardText(row)}</span>
      {!closed && <>
        <span className="block my-2 text-sm">{row.deal?.nextAction || 'Set a next step'}</span>
        {row.deal?.nextAt ? <DueTag at={row.deal.nextAt} /> : <Tag tone="plain">No date yet</Tag>}
      </>}
    </button>
  );
}

function CompanyPanel({ row, hours, show, onClose }: {
  row: SalesRow; hours: SalesWorkspace['hours']; show: (sheet: Sheet) => void; onClose: () => void;
}) {
  const panel = usePanel<HTMLDivElement>(onClose);
  return createPortal(
    <div className="fixed inset-0 z-[10040] flex justify-end bg-black/40" onClick={onClose}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={row.prospect.company} onClick={e => e.stopPropagation()}
        className="relative w-full sm:w-[440px] h-full overflow-y-auto outline-none bg-[#121212] text-white sm:border-l border-[#333] shadow-2xl pt-2 pb-[env(safe-area-inset-bottom)]">
        <button type="button" onClick={onClose} aria-label="Close" className={`${tap} absolute right-2 top-2 text-gray-400 hover:text-white`}>
          <X className="w-5 h-5" />
        </button>
        <Detail row={row} view="pipeline" show={show} hours={hours} />
      </div>
    </div>,
    document.body,
  );
}

function Pipeline({ data, show, selected, select, busy }: {
  data: SalesWorkspace; show: (sheet: Sheet) => void; selected: string; select: (id: string) => void; busy: boolean;
}) {
  const [tab, setTab] = useState<number>();
  const [closedOpen, setClosedOpen] = useState(false);
  const closed = data.pipeline.filter(r => r.deal?.stage === 'closed');
  const groups = columns.map((c, i) => ({ ...c, rows: data.pipeline.filter(r => columnOf(r) === i) }));
  const active = tab ?? Math.max(0, groups.findIndex(g => g.rows.length));
  const current = data.pipeline.find(r => r.prospect.id === selected);
  const offers = offerMoney(data.pipeline.filter(isOffer));
  return (
    <>
      <div className="mt-5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight">Pipeline</h1>
          <p className="text-gray-400 max-sm:text-sm">Everyone who might become a client</p>
        </div>
        <button type="button" className={`${primary} min-h-[44px] shrink-0`} onClick={() => show({ kind: 'find' })}>
          <Plus className="w-4 h-4" aria-hidden /><span>Add<span className="max-sm:sr-only"> a company</span></span>
        </button>
      </div>
      <Tiles tiles={[
        ['Offers sent', offers.value, offers.note],
        ['Pilot money received', currency(data.pilotCash), 'So far'],
        ['Monthly income', currency(data.activeMrr), count(groups[3].rows.length, 'active client')],
      ]} />
      <div role="group" aria-label="Columns" className={`${card} lg:hidden grid grid-cols-4 gap-1 p-1 mb-3`}>
        {groups.map((g, i) => (
          <button key={g.title} type="button" aria-pressed={i === active} onClick={() => setTab(i)}
            className={`rounded-lg min-h-[48px] text-xs sm:text-sm ${i === active ? 'bg-[#336699] text-white' : 'text-gray-400'}`}>
            <span className="block text-base font-semibold">{g.rows.length}</span>{g.short}
          </button>
        ))}
      </div>
      <div className="lg:grid lg:grid-cols-4 lg:gap-3 lg:items-start">
        {groups.map((g, i) => (
          <section key={g.title} aria-label={g.title} className={`min-w-0 ${i === active ? '' : 'max-lg:hidden'}`}>
            <h2 className="max-lg:sr-only flex justify-between px-0.5 pb-2 font-semibold">{g.title} <span className="font-normal text-gray-400">{g.rows.length}</span></h2>
            <div className="grid gap-2.5 sm:max-lg:grid-cols-2">
              {g.rows.map(row => <CompanyCard key={row.prospect.id} row={row} open={select} />)}
              {g.rows.length === 0 && <p className="rounded-xl border border-dashed border-[#333] p-3.5 text-sm text-gray-400">No one here yet.</p>}
            </div>
          </section>
        ))}
      </div>
      {closed.length > 0 && <section className="mt-4" aria-label="Closed">
        <button type="button" aria-expanded={closedOpen} onClick={() => setClosedOpen(!closedOpen)} className="min-h-[44px] text-sm font-medium text-[#8dc2f7]">
          {closedOpen ? 'Hide' : 'Show'} closed ({closed.length})
        </button>
        {closedOpen && <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {closed.map(row => <CompanyCard key={row.prospect.id} row={row} open={select} />)}
        </div>}
      </section>}
      {/* A form opened from here sits on top, so Escape closes that first and leaves the company open. */}
      {current && <CompanyPanel key={selected} row={current} hours={data.hours} show={show} onClose={() => { if (!busy) select(''); }} />}
    </>
  );
}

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
  const offers = open.filter(isOffer);
  const money = offerMoney(offers);
  const coming = open.filter(r => !offers.includes(r) && r.deal!.nextAt);
  const clients = open.filter(r => r.deal!.stage === 'active').length;
  const pick = (id: string) => {
    setSelected(id);
    top.current?.scrollIntoView?.({ block: 'nearest' });
  };
  return (
    <>
      <h1 className="mt-5 text-2xl sm:text-[28px] font-semibold tracking-tight">Today</h1>
      <p className="text-gray-400">{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/Chicago' })}</p>
      <Tiles progress={rows.length ? data.callsDone / rows.length : 0} tiles={[
        ['Calls today', `${data.callsDone} of ${rows.length}`],
        ['Waiting on an answer', money.value, money.note],
        ['Monthly income', currency(data.activeMrr), count(clients, 'active client')],
      ]} />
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
  const [company, setCompany] = useState('');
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
    setCompany('');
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
          {view === 'pipeline' ? <Pipeline data={data} show={open} selected={company} select={setCompany} busy={Boolean(sheet)} /> : <Today data={data} show={open} />}
          {sheet?.kind === 'find' && <FindOpportunity org={org} pipeline={data.pipeline} onClose={close} onSelect={row => setSheet({ kind: 'deal', row })} />}
          {sheet?.kind === 'history' && <CallDialog org={org} id={sheet.row.prospect.id} onClose={close} onDone={saved} />}
          {sheet && (sheet.kind === 'deal' || sheet.kind === 'progress') && <SalesDealDialog org={org} row={sheet.row} fromCall={sheet.kind === 'progress'} onClose={close} onSaved={saved} />}
          {sheet && (sheet.kind === 'callback' || sheet.kind === 'no_answer' || sheet.kind === 'voicemail') &&
            <LogOutcome org={org} row={sheet.row} outcome={sheet.kind} onClose={close} onSaved={saved} />}
        </>}
    </div>
  );
}
