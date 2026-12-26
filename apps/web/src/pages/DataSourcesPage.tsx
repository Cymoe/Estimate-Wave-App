import { Fragment, useCallback, useContext, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { contactSource } from '../../convex/lib/fieldPlan';
import { stageOf, turnOf, type FlowField, type FlowStage } from '../../convex/lib/sourceStages';
import { OrganizationContext } from '../components/layouts/DashboardLayout';
import { SlideOutDrawer } from '../components/common/SlideOutDrawer';
import { outreachAPI, type OutreachContact, type OutreachSource, type SourceFlow } from '../lib/api';
import { sourceName } from '../components/outreach/format';
import { RetryFailed, TryNewSources } from '../components/outreach/SourceTools';
import { SavedMatches } from '../components/outreach/SavedMatches';
import { SourceCredits, creditsLine, readsCredits, useSourceCredits, type Credits } from '../components/outreach/SourceCredits';
import { TregProviders } from '../components/outreach/TregProviders';

type Counts = { asked: number; found: number; missed: number; failed: number };
type Light = 'on' | 'hold' | 'off' | 'past';
type Card = Counts & { name: string; light: Light; connection?: OutreachSource; micros: number; credits?: Credits };

const FIELDS: Array<[FlowField, string, string]> = [['phone', 'Phones', 'phone'], ['email', 'Emails', 'email'], ['person', 'Who runs the company', 'name']];
const STAGES: Array<[FlowStage, string, string]> = [
  ['records', 'Public records', 'Free'],
  ['free', 'Free searches', 'Free'],
  ['paid', 'Paid sources', 'One at a time, in order'],
  ['checks', 'Checks', 'Before you reach out'],
];
const LIGHTS: Record<Light, [string, string]> = {
  on: ['bg-emerald-400', 'Working'],
  hold: ['bg-amber-400', 'Needs attention'],
  off: ['bg-gray-500', 'Not connected'],
  past: ['bg-gray-500', 'Saved results'],
};
const n = (x: number) => x.toLocaleString('en-US');
const people = (x: number) => `${n(x)} ${x === 1 ? 'owner' : 'owners'}`;
const money = (micros: number) => (micros < 10_000 ? 'under 1¢' : (micros / 1_000_000).toLocaleString('en-US', { style: 'currency', currency: 'USD' }));
const title = (source: string) => {
  const name = sourceName(source).replace(/^the /, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
};
const EMPTY: Counts = { asked: 0, found: 0, missed: 0, failed: 0 };
const box = 'rounded border border-[#333333] bg-[#121212]';

function lightOf(s: OutreachSource | undefined): Light {
  if (!s) return 'past';
  if (!s.connected) return 'off';
  return s.outOfCredit || s.stats.some((x) => x.problem) ? 'hold' : 'on';
}

/** The road between two steps: as thick as the share of owners who went down it, with how many. */
function Road({ count, of, label }: { count: number; of: number; label: string }) {
  const width = count && of ? 2 + Math.round((count / of) * 14) : 1;
  return (
    <div className="flex shrink-0 items-center justify-center gap-3 py-1 lg:w-14 lg:flex-col lg:gap-1 lg:py-0 lg:pt-28" data-testid="road">
      <div className="h-8 w-4 lg:h-4 lg:w-full" aria-hidden>
        <svg className="hidden h-full w-full lg:block" preserveAspectRatio="none" viewBox="0 0 56 16">
          <line x1="0" x2="56" y1="8" y2="8" stroke="#336699" strokeWidth={width} />
          {count > 0 && <line className="source-road" x1="0" x2="56" y1="8" y2="8" stroke="#99caff" strokeWidth="2" strokeDasharray="4 10" />}
        </svg>
        <svg className="h-full w-full lg:hidden" preserveAspectRatio="none" viewBox="0 0 16 32">
          <line x1="8" x2="8" y1="0" y2="32" stroke="#336699" strokeWidth={width} />
          {count > 0 && <line className="source-road" x1="8" x2="8" y1="0" y2="32" stroke="#99caff" strokeWidth="2" strokeDasharray="4 10" />}
        </svg>
      </div>
      <p className="text-xs leading-tight text-gray-400 lg:text-center"><span className="text-sm tabular-nums text-white">{n(count)}</span> {label}</p>
    </div>
  );
}

const said = (card: Counts, stage: FlowStage | undefined, field: FlowField) =>
  !card.asked ? 'Not asked yet' : stage === 'checks' ? (field === 'email' ? `${n(card.found)} of ${n(card.asked)} passed` : `${n(card.asked)} checked`) : `${n(card.found)} of ${n(card.asked)} found`;

const wordOf = (card: Card) => (card.light === 'hold' && card.connection?.outOfCredit ? 'On hold for credit' : LIGHTS[card.light][1]);

function SourceCard({ card, stage, field, turn, onOpen }: { card: Card; stage: FlowStage; field: FlowField; turn?: number; onOpen: () => void }) {
  const left = creditsLine(card.credits);
  const meter = card.asked > 0 && !(stage === 'checks' && field === 'phone');
  return (
    <li>
      <button type="button" onClick={onOpen} className={`${box} w-full space-y-1.5 p-3 text-left hover:border-[#5b8fc4] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#7fb0e0]`} data-testid="source-card">
        <span className="block text-sm font-medium leading-tight text-white">{turn ? `${turn}. ` : ''}{title(card.name)}</span>
        <span className="flex items-center gap-1.5 text-xs text-gray-400"><span className={`h-2 w-2 shrink-0 rounded-full ${LIGHTS[card.light][0]}`} aria-hidden />{wordOf(card)}</span>
        <span className="block text-sm tabular-nums text-gray-200">{said(card, stage, field)}</span>
        {meter && (
          <span className="block h-1.5 overflow-hidden rounded-full bg-[#2A2A2A]" aria-hidden>
            <span className="block h-full rounded-full bg-[#5b9bd5]" style={{ width: `${(card.found / card.asked) * 100}%` }} />
          </span>
        )}
        {card.micros > 0 && <span className="block text-xs tabular-nums text-gray-400">Up to {money(card.micros)} spent</span>}
        {left && <span className="block text-xs tabular-nums text-gray-200">{left}</span>}
      </button>
    </li>
  );
}

function Details({ card, field, onCheck }: { card: Card; field: FlowField; onCheck: (source: string) => void }) {
  const stage = stageOf(card.name, field);
  const what = FIELDS.find(([f]) => f === field)![2];
  const s = card.connection;
  const problem = s?.stats.find((x) => x.problem)?.problem;
  const paid = stage === 'paid' || card.name === 'tracerfy-dnc';
  const rows: Array<[string, number]> = stage === 'checks'
    ? [['Owners checked', card.asked], ...(field === 'email' ? [['Passed', card.found], ['Didn’t pass', card.missed]] as Array<[string, number]> : [])]
    : [['Owners asked about', card.asked], [`Found a ${what}`, card.found], ['Found nothing', card.missed]];
  if (card.failed) rows.push(['Didn’t answer', card.failed]);
  return (
    <div className="space-y-5 p-4 text-sm text-gray-300" data-testid="source-details">
      <p className="flex items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${LIGHTS[card.light][0]}`} aria-hidden />{wordOf(card)}</p>
      {s?.outOfCredit && <p className="text-amber-300">On hold for credit since {new Date(s.outOfCredit).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. After adding credit, start the lookup again yourself.</p>}
      {!s?.outOfCredit && problem && <p className="break-words text-amber-300">Its last answer: {problem}</p>}
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
        {rows.map(([label, count]) => (
          <Fragment key={label}><dt>{label}</dt><dd className="text-right tabular-nums text-white">{n(count)}</dd></Fragment>
        ))}
      </dl>
      {contactSource(card.name) && <p>Needs: {contactSource(card.name)!.needs}</p>}
      {card.micros > 0 && <p>Up to <span className="text-white">{money(card.micros)}</span> spent, for phones, emails and names together. That's what was set aside for these lookups, not the bill.</p>}
      {paid && s?.connected && (
        <section className="space-y-2 border-t border-[#333333] pt-4">
          <h3 className="font-medium text-white">Credits left</h3>
          {readsCredits(card.name) ? <SourceCredits credits={card.credits} onCheck={() => onCheck(card.name)} /> : <p>{card.name === 'tracerfy-dnc' ? 'Uses the same credits as Tracerfy.' : 'We can’t read this one from here. Check it on their site.'}</p>}
        </section>
      )}
      {card.name === 'treg' && <TregProviders rows={s?.tregActivity} />}
    </div>
  );
}

/** Saved company evidence, for the one kind of list that has it. */
function CompanyEvidence({ organizationId, listId }: { organizationId: string; listId: string }) {
  const [rows, setRows] = useState<OutreachContact[]>([]);
  useEffect(() => {
    let live = true;
    outreachAPI.contacts(organizationId, listId).then((c) => live && setRows(c.rows), () => {});
    return () => { live = false; };
  }, [organizationId, listId]);
  return <SavedMatches organizationId={organizationId} listId={listId} rows={rows} />;
}

/**
 * Staff: every source as a card, in the order a lookup asks them, with what each really did for this company's owners.
 * /outreach/sources?list=<the list it was opened from>. Opening it starts no lookup and spends nothing.
 */
const DataSourcesPage: React.FC = () => {
  const { selectedOrg } = useContext(OrganizationContext);
  const organizationId = selectedOrg?.id || undefined;
  const [params, setParams] = useSearchParams();
  const listId = params.get('list') ?? undefined;
  const everyone = params.get('all') === '1' || !listId;
  const [field, setField] = useState<FlowField>('phone');
  const [read, setRead] = useState<{ flow: SourceFlow; sources: OutreachSource[] } | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  const [tick, setTick] = useState(0);
  const [openName, setOpenName] = useState<string | null>(null);
  const [listTitle, setListTitle] = useState<string>();

  useEffect(() => {
    if (!organizationId) return;
    let live = true;
    setBusy(true);
    setError(false);
    Promise.all([outreachAPI.sourceFlow(organizationId, everyone ? undefined : listId), outreachAPI.sources(organizationId)]).then(
      ([flow, sources]) => {
        if (!live) return;
        setRead({ flow, sources });
        if (flow.list) setListTitle(flow.list.title);
        setBusy(false);
      },
      () => live && (setError(true), setBusy(false)),
    );
    return () => { live = false; };
  }, [organizationId, listId, everyone, tick]);

  const { credits, check } = useSourceCredits(read?.sources.filter((s) => s.connected).map((s) => s.name) ?? []);

  const cardOf = useCallback((name: string): Card => {
    const connection = read?.sources.find((s) => s.name === name);
    return {
      ...(read?.flow[field].sources.find((s) => s.source === name) ?? EMPTY),
      name, connection, light: lightOf(connection),
      micros: read?.flow.spent.find((s) => s.source === name)?.micros ?? 0,
      credits: credits[name],
    };
  }, [read, field, credits]);

  const flow = read?.flow[field];
  const names = read ? [...new Set([...read.sources.filter((s) => s.fields.includes(field)).map((s) => s.name), ...flow!.sources.map((s) => s.source)])] : [];
  const stages = STAGES.map(([id, label, hint]) => {
    const cards = names.filter((x) => stageOf(x, field) === id).sort((a, b) => turnOf(a) - turnOf(b)).map(cardOf);
    return { id, label, hint, shown: cards.filter((c) => c.light !== 'off' || c.asked > 0), off: cards.filter((c) => c.light === 'off' && !c.asked), ...flow?.stages[id] };
  }).filter((s) => s.shown.length + s.off.length > 0);
  // Answers from before today's path, or copied from a related owner: counted in the result, asked by no step here.
  const outside = names.filter((x) => !stageOf(x, field)).map(cardOf).filter((c) => c.found > 0);
  const chip = (on: boolean) => `min-h-[44px] px-4 text-sm ${on ? 'bg-[#336699] text-white' : 'text-gray-300 hover:text-white'}`;
  const thing = field === 'phone' ? 'Phone found' : field === 'email' ? 'Email found' : 'Name found';

  return (
    <div className="space-y-5 p-4 pb-24 md:p-6 md:pb-24" data-testid="data-sources-page">
      <style>{'@keyframes source-road{to{stroke-dashoffset:-28}}.source-road{animation:source-road 2s linear infinite}@media (prefers-reduced-motion:reduce){.source-road{animation:none}}'}</style>
      <header className="space-y-3">
        <Link to={listId ? `/outreach/${encodeURIComponent(listId)}` : '/outreach'} className="inline-flex min-h-[44px] items-center gap-1.5 text-sm text-[#7fb0e0] hover:text-white"><ArrowLeft className="h-4 w-4" /> Back to Outreach</Link>
        <div>
          <h1 className="text-2xl font-semibold text-white">Data sources</h1>
          <p className="mt-1 text-sm text-gray-400">How your owners get looked up, step by step. A lookup stops at the first good answer. Tap a source for more.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className={`${box} inline-flex overflow-hidden`} role="group" aria-label="What was looked up">
            {FIELDS.map(([f, label]) => <button key={f} type="button" aria-pressed={field === f} className={chip(field === f)} onClick={() => setField(f)}>{label}</button>)}
          </div>
          {listId && (
            <div className={`${box} inline-flex overflow-hidden`} role="group" aria-label="Which owners">
              <button type="button" aria-pressed={!everyone} className={chip(!everyone)} onClick={() => setParams({ list: listId }, { replace: true })}>{listTitle ?? 'This list'}</button>
              <button type="button" aria-pressed={everyone} className={chip(everyone)} onClick={() => setParams({ list: listId, all: '1' }, { replace: true })}>All owners</button>
            </div>
          )}
          <button type="button" disabled={busy} onClick={() => setTick((t) => t + 1)} className="inline-flex min-h-[44px] items-center gap-2 px-2 text-sm text-gray-300 hover:text-white disabled:opacity-50"><RefreshCw className="h-4 w-4" /> {busy ? 'Reading…' : 'Refresh'}</button>
        </div>
      </header>

      {error && <p role="alert" className="text-red-400">The sources couldn't be read. Tap Refresh to try again.</p>}
      {!read && !error && <p role="status" className="text-gray-400">Reading your sources…</p>}
      {read && flow && (
        <div className={busy ? 'opacity-60' : ''}>
          <div className="flex flex-col lg:flex-row lg:items-start" data-testid="flow">
            <section className="lg:w-28 lg:shrink-0" aria-label="Start">
              <h2 className="text-sm font-medium text-white">Start</h2>
              <p className="mb-3 text-xs text-gray-400 lg:min-h-8">{field === 'person' ? 'Companies only' : 'Your owners'}</p>
              <div className={`${box} p-3`}>
                <p className="text-2xl tabular-nums text-white">{n(flow.looked)}</p>
                <p className="text-xs text-gray-400">looked up</p>
                <p className="mt-2 text-xs text-gray-400">of {people(flow.owners)}{read.flow.partial ? ' or more' : ''}</p>
              </div>
            </section>
            {stages.map((s) => (
              <Fragment key={s.id}>
                <Road count={s.asked ?? 0} of={flow.looked} label={s.id === 'checks' ? 'checked' : 'asked'} />
                <section className="min-w-0 lg:flex-1" aria-label={s.label} data-testid={`stage-${s.id}`}>
                  <h2 className="text-sm font-medium text-white">{s.label}</h2>
                  <p className="mb-3 text-xs text-gray-400 lg:min-h-8">{s.hint}{s.id !== 'checks' && <><br />{n(s.found ?? 0)} answered here</>}</p>
                  <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-1">
                    {s.shown.map((c, i) => <SourceCard key={c.name} card={c} stage={s.id} field={field} turn={s.id === 'paid' ? i + 1 : undefined} onOpen={() => setOpenName(c.name)} />)}
                  </ol>
                  {s.off.length > 0 && (
                    <details className="mt-2 text-xs text-gray-400">
                      <summary className="cursor-pointer py-3 hover:text-white">{s.off.length} not connected</summary>
                      <ul className="space-y-1 pb-2">{s.off.map((c) => <li key={c.name}>{title(c.name)}</li>)}</ul>
                    </details>
                  )}
                </section>
              </Fragment>
            ))}
            <Road count={flow.found} of={flow.looked} label="found" />
            <section className="lg:w-32 lg:shrink-0" aria-label="Result">
              <h2 className="text-sm font-medium text-white">Result</h2>
              <p className="mb-3 text-xs text-gray-400 lg:min-h-8">Where they ended up</p>
              <dl className={`${box} space-y-3 p-3`}>
                {([[thing, flow.found], ['Nothing found', flow.none], ['Didn’t finish', flow.failed], ['Looking now', flow.running]] as Array<[string, number]>).filter(([, x], i) => i < 2 || x > 0).map(([label, x], i) => (
                  <div key={label}>
                    <dd className={`${i === 0 ? 'text-2xl' : 'text-base'} tabular-nums text-white`}>{n(x)}</dd>
                    <dt className="text-xs text-gray-400">{label}</dt>
                  </div>
                ))}
              </dl>
            </section>
          </div>
          {outside.length > 0 && <p className="mt-4 text-sm text-gray-400" data-testid="outside">Also found another way: {outside.map((c) => `${title(c.name)} (${n(c.found)})`).join(', ')}.</p>}
        </div>
      )}

      {read && organizationId && listId && !everyone && (
        <section className={`${box} space-y-2 p-4 text-sm text-gray-300`} aria-label="Try this list again">
          <h2 className="font-medium text-white">Try this list again</h2>
          <RetryFailed organizationId={organizationId} listId={listId} />
          <TryNewSources organizationId={organizationId} listId={listId} />
          {read.flow.list?.companyOwned && <CompanyEvidence organizationId={organizationId} listId={listId} />}
        </section>
      )}
      <SlideOutDrawer isOpen={openName !== null} onClose={() => setOpenName(null)} title={openName ? title(openName) : ''}>
        {openName && <Details key={`${openName}:${field}`} card={cardOf(openName)} field={field} onCheck={(source) => void check(source)} />}
      </SlideOutDrawer>
    </div>
  );
};

export default DataSourcesPage;
