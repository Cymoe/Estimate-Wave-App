import { useEffect, useState } from 'react';
import { individual } from '../../../convex/lib/ownerSearch';
import { IndividualPass } from './IndividualPass';
import { LeadOceanDiagnostics } from './LeadOceanDiagnostics';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { outreachAPI, type AgeCheckStatus, type FreeMode, type FreePassStatus, type OutreachContact, type OutreachListSummary } from '../../lib/api';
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
  const [standard, setPass] = useState<FreePassStatus | null>(null);
  const [automatic, setAutomatic] = useState<FreePassStatus | null>(null);
  const [includeAge, setIncludeAge] = useState(true);
  const [ages,setAges]=useState<AgeCheckStatus>();
  const [useTrial,setUseTrial]=useState(false);
  const report=ages?.report;
  const checking=report?.state==='running';
  const trial=useTrial && ages?.usa==='ready';
  const [personalOnly, setPersonalOnly] = useState(false);
  const [extra, setExtra] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [balances, setBalances] = useState<{name:string; status:string}[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, dialog] = useConfirm();
  const companyListId = list?.definition?.companyOwned ? list.id : undefined;
  const pass = personalOnly ? automatic : standard;
  const ocean = !personalOnly && companyListId ? pass?.leadOcean : undefined;
  const oceanAction = ocean?.improvedRetry ? 'Run improved search' : ocean?.reason ? 'Continue LeadOcean' : 'Run LeadOcean';
  const [checked, setChecked] = useState<{
    passId: string;
    generation: number;
    account: Awaited<ReturnType<typeof outreachAPI.checkLeadOcean>>;
  }>();
  const oceanAccount = pass && checked && checked.passId === pass.passId && checked.generation === pass.generation && ocean?.configured
    ? checked.account : undefined;
  const autoBusy = automatic?.state === 'running' || automatic?.state === 'waiting';
  const active = pass?.state === 'running' || pass?.state === 'waiting';
  const [stalled, setStalled] = useState(false);
  useEffect(()=>outreachAPI.watchAgeChecks(organizationId,setAges,e=>setError(e.message)),[organizationId]);
  useEffect(() => {
    setPass(null);
    return outreachAPI.watchFreePass(organizationId, setPass, e => setError(e.message), false, companyListId);
  }, [organizationId, companyListId]);
  useEffect(() => outreachAPI.watchFreePass(organizationId, setAutomatic, e => setError(e.message), true), [organizationId]);
  useEffect(() => {
    onRunning(!!(checking || autoBusy || standard?.state === 'running' || standard?.state === 'waiting' || busy || standard?.batchOpen));
    return () => onRunning(false);
  }, [checking, autoBusy, busy, onRunning, standard?.state, standard?.batchOpen]);
  useEffect(() => {
    setStalled(false);
    if (pass?.state !== 'running') return;
    const timer = window.setTimeout(() => setStalled(true), Math.max(0, pass.updated + 12 * 60_000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pass?.updated, pass?.state]);
  const others = filtered || !list || (companyListId && !personalOnly) ? [] : lists.filter(l => !l.archived && l.id !== list.id && (personalOnly || l.who === list.who) && l.rowCount > 0);
  const selected = others.filter(l => extra.includes(l.id));
  const action = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to update the free pass.'); }
    finally { setBusy(false); }
  };
  const start = (ageOnly=false) => action(async () => {
    const included = (r: OutreachContact) => eligible(r) && (!personalOnly || (!!r.kinds && individual(r)));
    const ids = new Set(rows.filter(included).map(r => r.id));
    for (const other of selected) {
      const contacts = await outreachAPI.contacts(organizationId, other.id);
      if (contacts.partial) throw new Error('Wait for all owners to load.');
      contacts.rows.filter(included).forEach(r => ids.add(r.id));
    }
    if (!ids.size) throw new Error('No eligible contacts in this view.');
    if (ids.size > 5000) throw new Error('Narrow the selection to 5,000 owners or fewer.');
    const title = [list?.title ?? 'All contacts', ...selected.map(l => l.title)].join(' + ') + (filtered ? ' (filtered)' : '') + (personalOnly ? ' · Individuals only' : '');
    const ageNote=' Check matching Midland CAD homesteads for senior exemptions.'+(ages?.lead?' Match available LeadPost results.':'')+(trial?' Send names and mailing addresses for up to 25 owners to USASkips only if the free trial is verified.':'');
    if(ageOnly){
      if(await confirm({title:'Check ages for '+number(ids.size)+' unique owners?',message:title+'.'+ageNote+' No Exa searches, phone screening, messages or paid lookups.',tone:'default',confirmLabel:'Confirm age check · $0'}))
        await outreachAPI.checkAges(organizationId,[...ids],!!trial);
      return;
    }
    if (!await confirm({
      title: (personalOnly ? 'Run the free waterfall for ' : 'Start a free pass for ') + number(ids.size) + ' unique owners?',
      message: title + (personalOnly ? '. We’ll reuse saved contacts, search Exa by name, city and state, and check matching emails with free verification providers. Missing or ambiguous identities are skipped. Phone candidates stay private. The queue resumes when free capacity returns.' + (includeAge ? ' We’ll also check for missing birth years, including owners with complete contact details.' + ageNote : '') : companyListId ? '. We’ll check each distinct saved address using free verification providers. For missing contact details, we’ll check related records first, then search by decision maker' + (ocean?.configured ? ' using LeadOcean’s free allowance and public sources' : '') + '. We’ll use company listings and permits for remaining gaps, then recheck inconclusive addresses. Free limits may delay results.' : '. We’ll check companies using free sources. Individuals stay local until you choose a provider. Daily limits can delay results.') + ' No wallet charges, DNC orders or messages.' +
        (pass ? ' This replaces the previous report. Saved contacts and pending phones are kept.' : ''),
      tone: 'default', confirmLabel: personalOnly ? 'Confirm waterfall · $0' : 'Start free pass · $0',
    })) return;
    if (personalOnly) await outreachAPI.startFreePass(organizationId, [...ids], title, true, includeAge, !!trial);
    else if (companyListId) await outreachAPI.startFreePass(organizationId, [...ids], title, false, false, false, companyListId);
    else await outreachAPI.startFreePass(organizationId, [...ids], title);
    setExtra([]);
  });
  const checkOcean = () => action(async () => {
    if (!companyListId || !pass || !ocean?.configured || ocean.running) return;
    setChecked(undefined);
    const account = await outreachAPI.checkLeadOcean(organizationId, companyListId);
    setChecked({ passId: pass.passId, generation: pass.generation, account });
  });
  const runOcean = () => action(async () => {
    if (!companyListId || !pass || !ocean?.available || !oceanAccount?.ok) return;
    if (!await confirm({
      title: oceanAction + ' for decision makers?',
      message: pass.title + '. ' + (ocean.improvedRetry ? 'This one-time retry will use additional free LeadOcean records. ' : '') +
        'We’ll search LeadOcean by name, city and state and check street addresses locally. We’ll request details only for strong matches, verify work emails and hold phones privately. Free records only. No other lists, screening orders or messages.',
      tone: 'default', confirmLabel: 'Confirm LeadOcean · $0',
    })) return;
    setChecked(undefined);
    const target = [organizationId, companyListId, pass.passId, pass.generation] as const;
    if (ocean.improvedRetry) await outreachAPI.runLeadOcean(...target, true);
    else await outreachAPI.runLeadOcean(...target);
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
    (pass.state === 'waiting' ? 'Waiting for free capacity' : pass.state === 'stopped' || stalled ? 'Paused' : 'Checking') +
    ' · ' + number(pass.completed) + ' of ' + number(pass.total);
  return (
    <section className="border border-[#334556] bg-[#111a23] text-sm text-gray-300" data-testid="free-pass">
      <button type="button" className="flex w-full flex-wrap gap-x-3 gap-y-1 items-center px-3 py-2.5 text-left hover:bg-[#336699]/10"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="inline-flex items-center gap-2 text-white font-medium"><ShieldCheck className="w-4 h-4 text-[#90c4f6]" />Free first pass</span>
        <span className="text-[#99caff]">{!personalOnly && autoBusy && automatic ? 'Individual waterfall · ' + number(automatic.completed) + ' of ' + number(automatic.total) : status}</span>
        <ChevronDown className={'ml-auto w-4 h-4 ' + (open ? 'rotate-180' : '')} />
      </button>
      {open && <div className="border-t border-[#334556] p-3 space-y-3">
        <div className="border-b border-[#334556] pb-2">
          <label className="flex gap-2 items-center min-h-[42px] text-white font-medium">
            <input type="checkbox" disabled={busy} checked={personalOnly} onChange={e=>{setPersonalOnly(e.target.checked); setExtra([]); setUseTrial(false);}} />
            Individuals only · Age checks and free waterfall
          </label>
          {personalOnly ? <p>Reuse saved contacts, search Exa and verify emails with free providers. No CSVs. Phones stay private for separate screening. No paid fallback or messages.</p>
            : <p>{automatic ? 'View the individual waterfall · ' + number(automatic.completed) + ' of ' + number(automatic.total) : 'Check ages or search for contact details across lists.'}</p>}
        </div>
        {personalOnly && <div className="space-y-2 border-b border-[#334556] pb-3">
          <p className="text-white font-medium">Age checks · Free only</p>
          <p>Midland CAD · {ages?.lead?'LeadPost results connected':'LeadPost results not connected'} · USASkips {ages?.usa==='ready'?'trial configured':ages?.usa==='reserved'?'trial reserved':'trial off'}</p>
          <p className="text-xs text-gray-400">Check ages only uses saved data and connected sources. Shared contacts count once across lists. No Exa searches. Senior exemptions and likely matches have separate filters.</p>
          {ages?.usa==='ready' && !checking && <label className="flex gap-2 items-center min-h-[42px]"><input type="checkbox" checked={useTrial} onChange={e=>setUseTrial(e.target.checked)} disabled={busy}/>Include the one-time USASkips free trial · up to 25 owners</label>}
          {report && <div role="status">
            <p>Latest age check across Outreach · {report.state} · {number(report.cursor)} of {number(report.total)} reviewed · {number(report.cursor-report.checked)} skipped · {number(report.seniors)} senior exemptions</p>
            <p>LeadPost {report.lead} · {report.leadMatches} matches · USASkips {report.usa} · {report.usaMatches} matches</p>
            {checking ? <button className={button} disabled={busy} onClick={()=>action(()=>outreachAPI.stopAgeCheck(organizationId,report.id))}>Stop age check</button> :
              <button className={button} disabled={busy} onClick={()=>action(async()=>{await onRefresh()})}>Refresh age results</button>}
          </div>}
        </div>}
        {pass && <>
          <p className="text-white break-words">{pass.title} · {number(pass.total)} owners</p>
          {!done && <progress className="w-full h-2 accent-[#75aee5]" max={pass.total} value={pass.completed} aria-label="Owners checked" />}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {([['Verified emails added', pass.emails], [personalOnly ? 'Search attempts' : 'Decision makers added', personalOnly ? (pass.searches ?? 0) : pass.people], ['Awaiting screening', pass.screen], ['Missing phones', pass.missing]] as const)
              .map(([label, n]) => <div key={label}><strong className="block text-lg text-white tabular-nums">{number(n)}</strong>{label}</div>)}
          </div>
          {pass.savedChecks && <div role="status">
            <p>Saved emails · Free verification · {number(pass.savedChecks.total)} distinct addresses</p>
            <p>{number(pass.savedChecks.valid)} verified · {number(pass.savedChecks.invalid)} invalid · {number(pass.savedChecks.unsure)} inconclusive · {number(pass.savedChecks.remaining)} pending · {number(pass.savedChecks.skipped)} skipped</p>
            {!!pass.stats?.officerTotal && <div className="border-l-2 border-[#75aee5] my-2 pl-3">
              <p className="text-white">Decision makers · {number(pass.stats.officerNames ?? 0)} distinct names</p>
              <p>{number(pass.stats.officerRows ?? 0)} of {number(pass.stats.officerTotal)} investor records reviewed · {number(pass.stats.officerHeld ?? 0)} new phone holds · {number(pass.stats.officerVerified ?? 0)} verified emails added · {number(pass.stats.officerPending ?? 0)} queued for verification</p>
            </div>}
            {pass.managerSearches != null && <p>Company searches using a decision maker · {number(pass.managerSearches)} attempts</p>}
            <p>We look for verified emails and phones separately. New numbers stay private until screened.</p>
            {!!pass.rechecks?.total && <p>Rechecking inconclusive addresses · {number(pass.rechecks.valid)} recovered · {number(pass.rechecks.invalid)} invalid · {number(pass.rechecks.unsure)} still inconclusive · {number(pass.rechecks.remaining)} pending · {number(pass.rechecks.skipped)} skipped</p>}
            {pass.savedChecks.reason && <p>{pass.savedChecks.reason}</p>}
          </div>}
          {ocean && <div className="border-l-2 border-[#75aee5] pl-3 space-y-2">
            <p className="font-medium text-white">LeadOcean · {ocean.running ? 'Checking decision makers' : 'Free records only'}</p>
            {!!pass.stats?.oceanTotal && <div role="status">
              <p>{number(pass.stats.oceanNames ?? 0)} distinct names · {number(pass.stats.oceanRows ?? 0)} of {number(pass.stats.oceanTotal)} investor records reviewed</p>
              <p>{number(pass.stats.oceanVerified ?? 0)} verified emails added · {number(pass.stats.oceanPending ?? 0)} queued for verification · {number(pass.stats.oceanHeld ?? 0)} new phone holds</p>
            </div>}
            {pass.stats && <LeadOceanDiagnostics stats={pass.stats}/>}
            {ocean.reason && <p role="status">{ocean.reason}</p>}
            {!ocean.configured && <p className="break-words">Set LEADOCEAN_FREE_API_KEY in Convex to connect this list.</p>}
            {ocean.configured && !ocean.running && <>
              {ocean.available && <p>{ocean.improvedRetry && 'The earlier search found no confirmed matches. You can retry once with improved matching. Scheduled retries won’t use LeadOcean. '}Check the free allowance before searching for missing work emails and direct phones. The check sends no names.</p>}
              {oceanAccount && <p role="status" className={oceanAccount.ok ? 'text-[#99caff]' : 'text-amber-300'}>
                {oceanAccount.message}{oceanAccount.remaining != null && ' · ' + number(oceanAccount.remaining) + ' free records left'}
              </p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={busy} onClick={checkOcean}>Check LeadOcean</button>
                {ocean.available && oceanAccount?.ok && <button type="button" className={primary} disabled={busy || disabled || filtered} onClick={runOcean}>{oceanAction} · $0</button>}
              </div>
              {filtered && ocean.available && <p>Clear the filters to run LeadOcean for the whole list.</p>}
            </>}
          </div>}
          {companyListId && !ocean && pass.stats && <LeadOceanDiagnostics stats={pass.stats}/>}
          {companyListId && pass.stats && <CompanyReport key={[organizationId,companyListId,pass.cycle].join("/")} stats={pass.stats} rows={rows} organizationId={organizationId} listId={companyListId}/>}
          {personalOnly && <p>{pass.starter ? 'Exa Starter · free credits only' : 'Exa · keyless free searches'} · {number(pass.noEmail)} checked owners still need email.</p>}
          {personalOnly && pass.includeAge && <p>{number(pass.agesAdded ?? 0)} birth years added · Check the Confirmed Boomers tab for owners born in 1946–1964.</p>}
          {(personalOnly || companyListId) && pass.waitReason && <p role="status">{pass.waitReason}</p>}
          {!!pass.skipped && <p>{number(pass.skipped)} skipped because their status changed or they were ineligible.</p>}
          {(personalOnly || pass.savedChecks) && done && <button className={button} disabled={busy} onClick={() => action(async () => { await onRefresh(); })}>Refresh owner records</button>}
          {!!pass.errors && <p className="text-amber-300">A source was unavailable for {number(pass.errors)} owners.</p>}
          {pass.verifiers?.length === 0 && <p className="text-amber-300">No free email verifier is enabled.</p>}
          {pass.state === 'waiting' && <p>Free searches resume {new Date(pass.wake!).toLocaleString()}. Only unfinished owners will be checked.</p>}
          {pass.state === 'running' && !!pass.deferred && <p>{number(pass.deferred)} waiting for free capacity.</p>}
          {!done && <div className="flex gap-2 flex-wrap">
            {active && !stalled && <button className={button} disabled={busy} onClick={() => control('stop')}>Pause pass</button>}
            {(pass.state === 'stopped' || (pass.state === 'waiting' && !!(pass.savedChecks?.remaining || pass.rechecks?.remaining)) || stalled) && <button className={primary} disabled={busy} onClick={() => control('resume')}>Resume free pass</button>}
            {(pass.state !== 'running' || stalled) && <button className={button} disabled={busy} onClick={() => control('finish')}>Finish with saved results</button>}
          </div>}
          {!personalOnly && !pass.savedChecks && !autoBusy && <IndividualPass key={pass.passId} organizationId={organizationId} pass={pass} />}
          {pass.batchOpen && <p>Finish or close the individual batch before starting a new pass or approving paid work.</p>}
          {done && !personalOnly && !pass.savedChecks && !pass.batchOpen && <>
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
        {(!active || personalOnly) && !pass?.batchOpen && <>
          <div className={pass ? 'border-t border-[#334556] pt-3' : ''}>
            <p className="font-medium text-white">{active ? 'Ages only' : pass ? 'New free pass' : 'Free sources only'} · {filtered ? 'Filtered view' : list?.title ?? 'All contacts'} · {number(rows.length)} showing</p>
            {!personalOnly && companyListId && <p className="mt-1">Search by decision maker first, even without a company website. Check related properties, licenses and permits, then try company contacts for any gaps. Free sources only. New phone numbers stay private. No messages go out.</p>}
            {!personalOnly && !companyListId && <p className="mt-1">Check company records and websites for decision makers, verified emails and office phones. For individuals, choose a free batch from LeadPost, Spur, PropWire, USASkips or Leads by Alex after the initial check. Phone numbers stay private until screening is approved. No messages go out.</p>}
          </div>
          {personalOnly && !active && <label className="flex items-center min-h-[42px] gap-2">
            <input type="checkbox" disabled={busy} checked={includeAge} onChange={e=>setIncludeAge(e.target.checked)} />
            Include age checks and highlight Baby Boomers (1946–1964)
          </label>}
          {others.length > 0 && <details><summary className="cursor-pointer text-[#99caff]">Include other lists ({selected.length} selected)</summary>
            <div className="max-h-52 overflow-y-auto">{others.map(l => <label key={l.id} className="flex items-center min-h-[42px] gap-2">
              <input type="checkbox" checked={extra.includes(l.id)} disabled={busy || !!l.filling}
                onChange={e => setExtra(e.target.checked ? [...extra, l.id] : extra.filter(id => id !== l.id))} />
              {l.title} · {number(l.rowCount)} saved
            </label>)}</div>
          </details>}
          <div className="flex flex-wrap gap-2">
            {!active && <button type="button" className={primary} disabled={busy || disabled || !rows.length || selected.some(l => l.filling) || (personalOnly && includeAge && checking)} onClick={()=>start()}>{personalOnly ? 'Run free waterfall · $0' : 'Review free pass · $0'}</button>}
            {personalOnly && <button type="button" className={button} disabled={checking || busy || disabled || !rows.length || selected.some(l => l.filling)} onClick={()=>start(true)}>Check ages only · $0</button>}
          </div>
        </>}
        <div className="border-t border-[#334556] pt-3 space-y-1">
          <p className="font-medium text-white">Free email verification</p>
          {!!pass?.verifiers?.length && <p>Enabled in order · {pass.verifiers.join(' → ')}</p>}
          {!!pass?.savedChecks?.byVerifier && <p>Results this pass · {Object.entries(pass.savedChecks.byVerifier).map(([id,n]) => id + ' ' + n).join(' · ')}</p>}
          <button type="button" className={button} disabled={busy} onClick={()=>action(async()=>{
            setBalances(undefined);
            setBalances(await outreachAPI.checkFreeBalances(organizationId));
          })}>Check free balances</button>
          <p className="text-xs text-gray-400">Checks the four direct providers without sending addresses or starting a pass. Treg uses its separate free allowance.</p>
          {balances && <ul role="status">{balances.map(b=><li key={b.name}>{b.name} · {b.status}</li>)}</ul>}
        </div>
        {error && <p role="alert" className="text-amber-300">{error}</p>}
      </div>}
      {dialog}
    </section>
  );
}

const reportLabels: Record<string,string>={
  oceanNames:'LeadOcean · Distinct names',oceanTotal:'LeadOcean · Investor records to check',oceanRows:'LeadOcean · Investor records reviewed',
  oceanVerified:'LeadOcean · Verified emails added',oceanHeld:'LeadOcean · New private phone holds',oceanPending:'LeadOcean · Emails awaiting verification',
  officerPlanned:'Records needing public searches',officerWithPages:'Records with public results',
  officerTotal:'Investor records to check',officerNames:'Distinct decision-maker names',officerRows:'Investor records reviewed',
  officerHeld:'New private phone holds',officerVerified:'New verified emails',officerPending:'New emails queued for verification',
  officerBlocked:'Duplicate or suppressed candidates',officerSkipped:'Records skipped',officerUnclear:'Unclear identity or intermediary',
  officerLimited:'Free person search limit',officerNoMatch:'No corroborated personal contact',officerStarter:'Person searches with Exa Starter',
  officerKeyless:'Keyless person searches',officerPages:'Person search results',officerReuse:'Duplicate searches avoided',
  officerAlreadyHeld:'Awaiting an existing verification',officerError:'Interrupted person lookups',officerSearchError:'Unavailable person searches',
  officerTimeout:'Person search timeouts',officerRejectedEmail:'Invalid or inconclusive emails',officerAmbiguousEmail:'Conflicting email matches',
  officerAmbiguousPhone:'Conflicting phone matches',linkedOwners:'Related owner records',linkedCompanies:'Related companies',
  linkedHomestead:'Matching homesteads',linkedFamily:'Companies linked by filing',linkedSponsor:'Matching license sponsors',
  linkedPermits:'Related owner permits',linkedLicense:'Matching licenses',linkedParcels:'Related property addresses',
  linkedPhones:'Phone matches in saved records',linkedEmails:'Email matches in saved records',
  parcels:'Parcel records read', addresses:'Property addresses checked', permits:'Permits read', ownerMatches:'Owner contacts on permits',
  pages:'Search results reviewed', domainHint:'Possible company websites',affiliationConfirmed:'Officer affiliations confirmed',
  phoneCandidate:'Phone candidates', emailCandidate:'Email candidates', pendingEmail:'Waiting for email verification',
  invalidEmail:'Invalid email',inconclusiveEmail:'Inconclusive email',locationMissing:'Missing or ambiguous location',
  workerError:'Interrupted lookups',workerTimeout:'Timed out',noCorroboration:'Searches without a corroborated contact',
  noConfirmedDomain:'No confirmed website', ambiguousPhone:'Multiple phone lines',mailboxMismatch:'Mailbox did not match',
  phoneDuplicateOrBlocked:'Duplicate or suppressed phone',emailDuplicateOrBlocked:'Duplicate or suppressed email',
  phoneMalformed:'Unrecognized number',phoneFlagged:'Flagged number',exhausted:'Free sources exhausted',recovered:'Recheck verified',
};
const labels:Record<string,string>={candidate:'Candidate',attempt:'Searches',limited:'Limited or on cooldown',held:'Held phone',verified:'Verified email',verifier:'Email checks',recheck:'Rechecks',timeout:'Timed out',error:'Unavailable'};
const sourceLabels:Record<string,string>={'officer-affiliation':'Name and affiliation','officer-records':'Related records','officer-license':'License','officer-permit':'Related permit',starter:'Exa Starter',exa:'Exa',tdlr:'Texas TDLR',chamber:'Midland Chamber', 'portfolio-permits':'Portfolio permits','officer-address':'Name and address','treg-companies-enrich':'Treg company data','treg-people-email-verify':'Treg email verification',akta:'Akta',companyenrich:'CompanyEnrich',dropleads:'Dropleads',forager:'Forager',jobspipe:'JobsPipe'};
function Counts({stats}:{stats:Record<string,number>}){
  return <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xs">
    {Object.entries(stats).filter(([k,n])=>n>0&&k!=='awaitingVerification'&&(!k.startsWith('ocean')||reportLabels[k])).sort(([a],[b])=>a.localeCompare(b)).map(([k,n])=>{
      const [kind,...rest]=k.split('-'), source=rest.join('-');
      return <div key={k} className="contents"><dt className="break-words">{reportLabels[k]??[labels[kind]??kind,sourceLabels[source]??source.replace(/-/g,' ')].join(' · ')}</dt>
      <dd className="text-white tabular-nums">{number(n)}</dd></div>;
    })}
  </dl>;
}
function CompanyReport({stats,rows,organizationId,listId}:{stats:Record<string,number>;rows:OutreachContact[];organizationId:string;listId:string}){
  const [id,select]=useState('');
  const [result,set]=useState<Awaited<ReturnType<typeof outreachAPI.fieldReview>>>();
  const [failed,fail]=useState(false);
  const [refresh,update]=useState(0);
  type Review = Awaited<ReturnType<typeof outreachAPI.reviewSavedOcean>>['rows'][number];
  const [saved, setSaved] = useState<Map<string, Review>>();
  const [progress, setProgress] = useState('');
  const [message, setMessage] = useState('');
  const selected = saved?.get(id);
  const recheck = async () => {
    setSaved(undefined);
    setMessage('');
    setProgress('Rechecking saved profiles…');
    const results = new Map<string, Review>();
    let after: string | undefined;
    let unavailable = 0;
    try {
      do {
        const page = await outreachAPI.reviewSavedOcean(organizationId, listId, after);
        for (const item of page.rows) results.set(item.contactId, item);
        unavailable += page.unavailable;
        setProgress(number(results.size) + ' investor records rechecked…');
        after = page.next ?? undefined;
      } while (after);
      setSaved(results);
      const confirmed = [...results.values()].filter(r => r.stats.oceanConfirmed > 0).length;
      setMessage((results.size
        ? number(results.size) + ' investor records rechecked · ' + number(confirmed) + ' with a confirmed identity. Select an investor below to see the evidence.'
        : 'No eligible saved profiles remain.') +
        (unavailable ? ' ' + number(unavailable) + ' unavailable or changed.' : ''));
    } catch {
      setMessage('Saved review unavailable. Check your admin access and try again.');
    } finally {
      setProgress('');
    }
  };
  useEffect(()=>{
    let current=true;
    set(undefined);fail(false);
    if(id)void outreachAPI.fieldReview(organizationId,listId,id).then(r=>{if(current)set(r);},()=>{if(current)fail(true);});
    return ()=>{current=false;};
  },[id,organizationId,listId,refresh]);
  return <details className="border border-[#334556] px-3 py-2">
    <summary className="cursor-pointer text-[#99caff] py-1">Waterfall report</summary>
    <p className="my-2 text-xs text-gray-400">Counts include retries. A single investor may have several candidates.</p>
    <Counts stats={stats}/>
    {(stats.oceanSaved || stats.oceanCached) ? <div className="my-3 space-y-2 text-xs">
      <button className={button} disabled={!!progress} type="button" onClick={recheck}>Recheck saved matches</button>
      <p>Compare this list’s saved profiles with current records. Evidence expires after 14 days. No credits, contact reveals or changes to your list.</p>
      <p role="status">{progress || message}</p>
    </div> : !!stats.oceanProbable && <p className="my-2 text-xs text-gray-400">This run has no saved profiles to recheck.</p>}
    <label className="block mt-4 text-white">Review one investor
      <select value={id} onChange={e=>select(e.target.value)} className="block mt-1 w-full text-sm bg-black border border-[#334556] p-2">
        <option value="">Choose an investor</option>
        {rows.map(r=><option key={r.id} value={r.id}>{r.company??r.name}</option>)}
      </select>
    </label>
    {id&&<div className="mt-2 space-y-2">
      <p>{failed?'Report unavailable':result===undefined?'Loading…':result===null?'No discovery recorded this pass. This row may be complete, excluded or still queued.':result.result+' · '+new Date(result.at).toLocaleString()}</p>
      {selected && <div className="border-l-2 border-[#75aee5] pl-3">
        <p className="text-white">Local recheck · profile data from {new Date(selected.at).toLocaleDateString()}</p>
        <LeadOceanDiagnostics stats={selected.stats} investor defaultOpen/>
        <p className="text-xs text-gray-400">The original report below is unchanged.</p>
      </div>}
      {result&&<><LeadOceanDiagnostics stats={result.stats} investor/><Counts stats={result.stats}/></>}
      <button type="button" className={button} onClick={()=>update(n=>n+1)}>Refresh report</button>
    </div>}
  </details>;
}
