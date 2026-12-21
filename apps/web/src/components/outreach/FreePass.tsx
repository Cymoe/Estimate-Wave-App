import { useEffect, useState } from 'react';
import { IndividualPass } from './IndividualPass';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { outreachAPI, type FreeMode, type FreePassStatus, type OutreachContact, type OutreachListSummary } from '../../lib/api';
import { useConfirm } from '../common/ConfirmDialog';

const number = (n: number) => n.toLocaleString('en-US');
const money = (n: number) => '$' + (n / 100).toLocaleString('en-US');
const button = 'border border-[#446283] text-[#99caff] px-3 min-h-[42px] hover:bg-[#336699]/20 disabled:opacity-50';
const primary = 'bg-[#336699] text-white px-4 min-h-[42px] hover:bg-[#2a5580] disabled:opacity-50';
const eligible = (r: OutreachContact) => !r.known && !r.leadId && !['lead', 'client', 'skip', 'not_interested', 'done'].includes(r.status)
  && r.email?.state !== 'opted_out' && !r.note?.startsWith('Sample') &&
  !Object.values(r.enrichment).some(c => c?.simulated || c?.status === 'running');

type Props = {
  organizationId: string;
  rows: OutreachContact[];
  list?: OutreachListSummary;
  lists: OutreachListSummary[];
  filtered: boolean;
  disabled: boolean;
  onRunning: (active: boolean) => void;
  onRefresh: () => Promise<unknown>;
};

export function FreePass({ organizationId, rows, list, lists, filtered, disabled, onRunning, onRefresh }: Props) {
  const [pass, setPass] = useState<FreePassStatus | null>(null);
  const [personalOnly, setPersonalOnly] = useState(false);
  const [extra, setExtra] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, dialog] = useConfirm();
  const active = pass?.state === 'running' || pass?.state === 'waiting';
  const [stalled, setStalled] = useState(false);
  useEffect(() => outreachAPI.watchFreePass(organizationId, setPass, e => setError(e.message)), [organizationId]);
  useEffect(() => {
    onRunning(active || busy || !!pass?.batchOpen);
    return () => onRunning(false);
  }, [active, busy, onRunning, pass?.batchOpen]);
  useEffect(() => {
    setStalled(false);
    if (pass?.state !== 'running') return;
    const timer = window.setTimeout(() => setStalled(true), Math.max(0, pass.updated + 12 * 60_000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pass?.updated, pass?.state]);
  const others = filtered || !list ? [] : lists.filter(l => !l.archived && l.id !== list.id && l.who === list.who && l.rowCount > 0);
  const selected = others.filter(l => extra.includes(l.id));
  const action = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to update the free pass.'); }
    finally { setBusy(false); }
  };
  const start = () => action(async () => {
    const included = (r: OutreachContact) => eligible(r) && (!personalOnly || (!r.company && r.kinds?.includes('land')));
    const ids = new Set(rows.filter(included).map(r => r.id));
    for (const other of selected) {
      const contacts = await outreachAPI.contacts(organizationId, other.id);
      if (contacts.partial) throw new Error('Wait for all owners to load.');
      contacts.rows.filter(included).forEach(r => ids.add(r.id));
    }
    if (!ids.size) throw new Error('No eligible owners in this view.');
    if (ids.size > 5000) throw new Error('Narrow the selection to 5,000 owners or fewer.');
    const title = [list?.title ?? 'All contacts', ...selected.map(l => l.title)].join(' + ') + (filtered ? ' (filtered)' : '') + (personalOnly ? ' · Individuals only' : '');
    if (!await confirm({
      title: 'Start a free pass for ' + number(ids.size) + ' unique owners?',
      message: title + (personalOnly ? '. We’ll identify missing contacts locally. You choose which free batches to prepare.' : '. We’ll check companies using free sources. Individual landowners stay local until you choose a provider. Daily limits can delay results.') + ' No wallet charges, DNC orders or messages.' +
        (pass ? ' This replaces the previous report. Saved contacts and pending phones are kept.' : ''),
      tone: 'default', confirmLabel: 'Start free pass · $0',
    })) return;
    await outreachAPI.startFreePass(organizationId, [...ids], title);
    setExtra([]);
  });
  const control = (kind: 'resume' | 'stop' | 'finish') => action(async () => {
    if (!pass) return;
    if (kind === 'finish' && !await confirm({ title: 'Finish using saved results?', message: 'Remaining owners will be counted without further searches. Nothing will be charged.', tone: 'default', confirmLabel: 'Finish now' })) return;
    await outreachAPI.controlFreePass(organizationId, pass, kind);
  });
  const approve = (mode: FreeMode, max: number, n: number) => action(async () => {
    if (!pass) return;
    const screen = mode === 'screen';
    const label = screen ? 'Screen saved phones' : mode === 'missing' ? 'Find missing phones and emails' : 'Find missing emails';
    if (!await confirm({
      title: label + ' for ' + number(n) + ' owners?',
      message: pass.title + '. ' + (screen ? 'Submit the saved numbers for Do Not Call screening without another skip trace.' :
        'This starts the standard lookup and may use paid data providers.') +
        ' Maximum Outreach wallet charge ' + money(max) + '. ' +
        (mode === 'emailOnly' ? 'Email lookups have no wallet fee.' : 'Standard phone unlocks apply only when found.'),
      confirmLabel: screen ? 'Approve screening' : 'Approve standard lookup', tone: 'default',
    })) return;
    let remaining = max, generation = pass.generation;
    for (;;) {
      const page = await outreachAPI.approveFreePage(organizationId, pass.passId, generation, mode, remaining);
      remaining -= page.chargedAtMost;
      generation = page.generation;
      if (!page.more) break;
    }
    await onRefresh();
  });
  const done = pass?.state === 'done';
  const status = !pass ? 'Check for contacts before spending' : done ? 'Review results' :
    (pass.state === 'waiting' ? 'Waiting for daily limits' : pass.state === 'stopped' || stalled ? 'Paused' : 'Checking') +
    ' · ' + number(pass.completed) + ' of ' + number(pass.total);
  return (
    <section className="border border-[#334556] bg-[#111a23] text-sm text-gray-300" data-testid="free-pass">
      <button type="button" className="flex w-full flex-wrap gap-x-3 gap-y-1 items-center px-3 py-2.5 text-left hover:bg-[#336699]/10"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="inline-flex items-center gap-2 text-white font-medium"><ShieldCheck className="w-4 h-4 text-[#90c4f6]" />Free first pass</span>
        <span className="text-[#99caff]">{status}</span>
        <ChevronDown className={'ml-auto w-4 h-4 ' + (open ? 'rotate-180' : '')} />
      </button>
      {open && <div className="border-t border-[#334556] p-3 space-y-3">
        {pass && <>
          <p className="text-white break-words">{pass.title} · {number(pass.total)} owners</p>
          {!done && <progress className="w-full h-2 accent-[#75aee5]" max={pass.total} value={pass.completed} aria-label="Owners checked" />}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {([['Verified emails added', pass.emails], ['Decision makers added', pass.people], ['Awaiting screening', pass.screen], ['Missing phones', pass.missing]] as const)
              .map(([label, n]) => <div key={label}><strong className="block text-lg text-white tabular-nums">{number(n)}</strong>{label}</div>)}
          </div>
          {!!pass.skipped && <p>{number(pass.skipped)} skipped because their status changed or they were ineligible.</p>}
          {!!pass.errors && <p className="text-amber-300">A source was unavailable for {number(pass.errors)} owners.</p>}
          {!pass.treg && <p className="text-amber-300">Treg is disconnected. Free email verification is unavailable.</p>}
          {pass.state === 'waiting' && <p>Free searches resume {new Date(pass.wake!).toLocaleString()}. Only unfinished owners will be checked.</p>}
          {pass.state === 'running' && !!pass.deferred && <p>{number(pass.deferred)} waiting for free capacity.</p>}
          {!done && <div className="flex gap-2 flex-wrap">
            {active && !stalled && <button className={button} disabled={busy} onClick={() => control('stop')}>Pause pass</button>}
            {(pass.state === 'stopped' || stalled) && <button className={primary} disabled={busy} onClick={() => control('resume')}>Resume free pass</button>}
            {(pass.state !== 'running' || stalled) && <button className={button} disabled={busy} onClick={() => control('finish')}>Finish with saved results</button>}
          </div>}
          <IndividualPass key={pass.passId} organizationId={organizationId} pass={pass} />
          {pass.batchOpen && <p>Finish or close the individual batch before starting a new pass or approving paid work.</p>}
          {done && !pass.batchOpen && <>
            <p>Currently, {number(pass.noEmail)} lack an email and {number(pass.neither)} lack both an email and a phone candidate. {pass.screened + pass.submitted > 0 && number(pass.screened + pass.submitted) + ' submitted for follow-up.'}</p>
            <p>Free pass cost <strong className="text-white">$0</strong>. Remaining phone unlocks cost up to <strong className="text-white">{money(pass.totalCents)}</strong> from your Outreach wallet, including screening. Each option below shows its maximum if started next.</p>
            {!pass.dncReady && !!(pass.screen + pass.missing) && <p className="text-amber-300">Phone approvals are paused until Tracerfy screening is available.</p>}
            <div className="flex flex-wrap gap-2">
              {!!pass.screen && <button className={button} disabled={busy || !pass.dncReady} onClick={() => approve('screen', pass.screenCents, pass.screen)}>Screen {number(pass.screen)} saved phones · up to {money(pass.screenCents)}</button>}
              {!!pass.missing && <button className={button} disabled={busy || !pass.dncReady} onClick={() => approve('missing', pass.missingCents, pass.missing)}>Look up {number(pass.missing)} missing phones · up to {money(pass.missingCents)}</button>}
              {!!pass.emailOnly && <button className={button} disabled={busy} onClick={() => approve('emailOnly', 0, pass.emailOnly)}>Standard email lookup · {number(pass.emailOnly)} owners with phones</button>}
            </div>
          </>}
        </>}
        {!active && !pass?.batchOpen && <>
          <div className={pass ? 'border-t border-[#334556] pt-3' : ''}>
            <p className="font-medium text-white">{pass ? 'New free pass' : 'Free sources only'} · {filtered ? 'Filtered view' : list?.title ?? 'All contacts'} · {number(rows.length)} showing</p>
            <p className="mt-1">Check company records and websites for decision makers, verified emails and office phones. For individuals, choose a free batch from LeadPost, Spur, PropWire, USASkips or Leads by Alex after the initial check. Phone numbers stay private until screening is approved. No messages go out.</p>
          </div>
          {(!list || list.who==='land') && <label className="flex gap-2 items-center min-h-[42px]">
            <input type="checkbox" disabled={busy} checked={personalOnly} onChange={e=>setPersonalOnly(e.target.checked)} />Individual landowners only
          </label>}
          {others.length > 0 && <details><summary className="cursor-pointer text-[#99caff]">Include other lists ({selected.length} selected)</summary>
            <div className="max-h-52 overflow-y-auto">{others.map(l => <label key={l.id} className="flex items-center min-h-[42px] gap-2">
              <input type="checkbox" checked={extra.includes(l.id)} disabled={busy || !!l.filling}
                onChange={e => setExtra(e.target.checked ? [...extra, l.id] : extra.filter(id => id !== l.id))} />
              {l.title} · {number(l.rowCount)} saved
            </label>)}</div>
          </details>}
          <button type="button" className={primary} disabled={busy || disabled || !rows.length || selected.some(l => l.filling)} onClick={start}>Review free pass · $0</button>
        </>}
        {error && <p role="alert" className="text-amber-300">{error}</p>}
      </div>}
      {dialog}
    </section>
  );
}
