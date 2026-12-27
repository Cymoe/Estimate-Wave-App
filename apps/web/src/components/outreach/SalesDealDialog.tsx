import { useEffect, useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import { prospectsAPI, webbSalesAPI, type Prospect, type SalesRow, type SalesStage } from '../../lib/api';
import { describeError, Dialog, Field, input, primary, secondary } from '../ops/ui';
import { afterCall, stageLabels, currency } from '../../lib/webbSales';

const actions: Record<SalesStage, string> = {
  discovery: 'Hold a 15-minute discovery call',
  qualified: 'Review open estimates and agree on the pilot scope',
  pilot_proposed: 'Follow up on the pilot proposal',
  pilot_paid: 'Kick off the 14-day pilot',
  pilot_active: 'Review the pilot results with the owner',
  retainer_proposed: 'Discuss the monthly proposal',
  active: 'Review results and agree on the next target accounts',
  closed: '',
};

function localInput(value?: string | number) {
  if (!value) return '';
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** Use the existing company record, including those not among today's five. */
export function FindOpportunity({ org, pipeline, onSelect, onClose }: {
  org: string; pipeline: SalesRow[]; onSelect: (row: SalesRow) => void; onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [matches, setMatches] = useState<Prospect[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setMatches(undefined);
    setError('');
    if (!search.trim()) return;
    const timer = window.setTimeout(() => {
      prospectsAPI.list(org, { tab: 'call', search: search.trim(), limit: 20 })
        .then(rows => { if (current) setMatches(rows.filter(p => !['do_not_call', 'wrong_number', 'not_interested'].includes(p.status))); })
        .catch(err => { if (current) setError(describeError(err, 'Could not search companies.')); });
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [org, search]);
  return (
    <Dialog title="Find an Outreach company" onClose={onClose}>
      <label className="flex items-center gap-2 mb-2">
        <Search className="w-4 h-4 text-gray-400" aria-hidden />
        <input aria-label="Search companies" className={input} placeholder="Company name" value={search} onChange={e => setSearch(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      {search.trim() && !error && !matches && <p role="status">Searching…</p>}
      {matches?.length === 0 && <p className="text-sm text-gray-400">No available companies match. Try another name.</p>}
      {matches?.map(prospect => {
        const existing = pipeline.find(r => r.prospect.id === prospect.id);
        return (
          <button key={prospect.id} type="button" className="w-full py-3 border-b border-[#333] text-left text-white [overflow-wrap:anywhere]" onClick={() => onSelect(existing ?? { prospect })}>
            {prospect.company}
            <span className="block text-sm text-gray-400">{[prospect.city, existing?.deal && stageLabels[existing.deal.stage]].filter(Boolean).join(' · ')}</span>
          </button>
        );
      })}
    </Dialog>
  );
}

function reviewAt(paidAt?: string) {
  if (!paidAt) return '';
  const date = new Date(paidAt);
  date.setDate(date.getDate() + 14);
  return localInput(date.getTime());
}

export function SalesDealDialog({ org, row, fromCall, onClose, onSaved }: {
  org: string; row: SalesRow; fromCall: boolean; onClose: () => void; onSaved: (message: string) => void;
}) {
  const { prospect: p, deal } = row;
  const [stage, setStage] = useState<SalesStage>((fromCall && deal ? afterCall[deal.stage] : deal?.stage) ?? 'discovery');
  const [nextAction, setNextAction] = useState((!fromCall && deal?.nextAction) || actions[stage]);
  const [nextAt, setNextAt] = useState(!fromCall ? localInput(deal?.nextAt) : stage === 'pilot_active' ? reviewAt(deal?.pilotPaidAt) : '');
  const [note, setNote] = useState(deal?.note ?? '');
  const [pilot, setPilot] = useState(String(deal?.pilotAmount ?? 2500));
  const [monthly, setMonthly] = useState(String(deal?.monthlyAmount ?? 5000));
  const [clear, setClear] = useState(false);
  const [logCall, setLogCall] = useState(fromCall);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const paid = stage === 'pilot_paid' || stage === 'pilot_active';
  const changeStage = (next: SalesStage) => {
    if (!nextAction || nextAction === actions[stage] || nextAction === deal?.nextAction) setNextAction(actions[next]);
    if (next !== stage) {
      const same = next === deal?.stage;
      setNextAt(same ? localInput(deal?.nextAt) : next === 'pilot_active' ? reviewAt(deal?.pilotPaidAt) : '');
    }
    setStage(next);
    if (next === 'pilot_paid' || next === 'pilot_active') setClear(false);
    if (next === 'closed') setLogCall(false);
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (stage !== 'closed' && (!nextAction.trim() || !nextAt || !Number.isFinite(Date.parse(nextAt)))) {
      return setError('Add the next step and choose a date and time.');
    }
    if ((paid || (deal?.pilotPaidAt && !clear)) && !Number(pilot)) return setError('Enter the amount received for the pilot.');
    if (stage === 'active' && !Number(monthly)) return setError('Enter the active monthly fee.');
    try {
      setBusy(true);
      setError('');
      await webbSalesAPI.save(org, {
        id: p.id, stage, expectedUpdatedAt: deal?.updatedAt,
        nextAction: stage === 'closed' ? undefined : nextAction.trim(),
        nextAt: stage === 'closed' ? undefined : new Date(nextAt).toISOString(),
        pilotAmount: Number(pilot), monthlyAmount: Number(monthly), note: note.trim() || undefined,
        clearPilotPayment: clear || undefined, logCall: logCall || undefined,
      });
      onSaved(`${p.company} · ${stageLabels[stage]}${logCall ? ' · Call logged' : ''}`);
    } catch (err) {
      setError(describeError(err, 'Could not save this opportunity. Try again.'));
      setBusy(false);
    }
  };
  return (
    <Dialog title={p.company} onClose={() => { if (!busy) onClose(); }}>
      <form onSubmit={save}>
        <Field label="Pipeline stage">
          <select value={stage} onChange={e => changeStage(e.target.value as SalesStage)} className={input}>
            {(Object.keys(stageLabels) as SalesStage[]).map(s => (
              <option key={s} value={s} disabled={s === 'pilot_active' && !deal?.pilotPaidAt}>{stageLabels[s]}</option>
            ))}
          </select>
        </Field>
        {stage !== 'closed' && (
          <>
            <Field label="Next step"><input className={input} required maxLength={240} value={nextAction} onChange={e => setNextAction(e.target.value)} /></Field>
            <Field label="Due date and time" hint={`Local time · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}>
              <input className={`${input} min-h-[44px] min-w-0`} type="datetime-local" required value={nextAt} onChange={e => setNextAt(e.target.value)} />
            </Field>
          </>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Pilot fee ($)"><input className={input} type="number" inputMode="decimal" min="0" step="0.01" max="1000000" required value={pilot} onChange={e => setPilot(e.target.value)} /></Field>
          <Field label="Monthly fee ($)"><input className={input} type="number" inputMode="decimal" min="0" step="0.01" max="1000000" required value={monthly} onChange={e => setMonthly(e.target.value)} /></Field>
        </div>
        <div className="mb-3 text-xs text-gray-300 space-y-1">
          <p>For tracking only. Saving never charges the customer.</p>
          {stage === 'pilot_paid' && !deal?.pilotPaidAt && <p className="text-amber-200">Save only after receiving {currency(Number(pilot))}. This counts toward pilot cash.</p>}
          {deal?.pilotPaidAt && <p>{clear ? 'This removes the payment from pilot cash.' : `Recorded pilot payment · ${currency(Number(pilot))}`}</p>}
          {stage === 'active' && <p className="text-amber-200">This client will count toward active MRR at {currency(Number(monthly))} per month.</p>}
          {deal?.stage === 'active' && stage !== 'active' && <p className="text-amber-200">This removes the client’s monthly fee from active MRR.</p>}
          {deal?.pilotPaidAt && !paid && <label className="flex items-center gap-2 min-h-[44px]">
            <input type="checkbox" checked={clear} onChange={e => setClear(e.target.checked)} /> Correct a payment recorded by mistake
          </label>}
        </div>
        <Field label="Deal notes"><textarea className={input} rows={2} value={note} maxLength={1000} onChange={e => setNote(e.target.value)} /></Field>
        {fromCall && stage !== 'closed' && <label className="flex gap-2 min-h-[44px] text-sm items-center">
          <input type="checkbox" checked={logCall} onChange={e => setLogCall(e.target.checked)} /> Log this call as interested
        </label>}
        {error && <p role="alert" className="text-red-300 mb-3">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={secondary} disabled={busy} onClick={onClose}>Cancel</button>
          <button className={`${primary} min-h-[44px]`} disabled={busy}>{busy ? 'Saving…' : 'Save opportunity'}</button>
        </div>
      </form>
    </Dialog>
  );
}
