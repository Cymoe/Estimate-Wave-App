import { useEffect, useState } from 'react';
import { recordsAPI, type McadStatus } from '../../lib/api';
import { day, n } from './records';
import { primary, secondary } from './ui';

// The archive's date is a calendar day. A check time is a separate event.
const fileDay = (date: string) => day(date.slice(0, 10) + 'T12:00:00');

export function McadSyncCard({ onChange }: { onChange: () => void }) {
  const [state, setState] = useState<McadStatus>();
  const [problem, setProblem] = useState<'preview' | 'load' | 'change'>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<'toggle' | 'check'>();

  useEffect(() => {
    let previous: McadStatus | undefined;
    return recordsAPI.watchMcad((next) => {
      // A new file may arrive before the inbox's next scheduled read.
      if (previous !== undefined && (previous?.outcome !== next?.outcome || previous?.lastChecked !== next?.lastChecked)) onChange();
      previous = next;
      setState(next);
      setProblem(undefined);
    }, (error) => {
      setState(undefined);
      setProblem(/could not find public function|no function|function .*not found/i.test(error.message) ? 'preview' : 'load');
    });
  }, [attempt, onChange]);

  const change = async (what: 'toggle' | 'check') => {
    setBusy(what);
    setProblem(undefined);
    try {
      if (what === 'toggle') await recordsAPI.setMcadEnabled(!state?.enabled);
      else await recordsAPI.checkMcad();
    } catch {
      setProblem('change');
    } finally {
      setBusy(undefined);
    }
  };

  const reload = () => {
    setProblem(undefined);
    setState(undefined);
    setAttempt((a) => a + 1);
  };
  const toggle = state?.enabled ? 'Turn off' : 'Turn on monthly checks';
  const facts = [
    state?.year && `Tax years through ${state.year}`,
    state?.year && (state.fileDate ? `File dated ${fileDay(state.fileDate)}` : 'File date unknown'),
    state?.matched !== undefined && `${n(state.matched)} matched to a house or land`,
    state?.owing !== undefined && `${n(state.owing)} accounts still owe`,
    !!state?.held && `${n(state.held)} held out (payment plans, lawsuits, bankruptcies)`,
    state?.outcome === 'error' && state.lastAttempt ? `Last attempt ${day(state.lastAttempt)}` : state?.lastChecked && `Last checked ${day(state.lastChecked)}`,
    state?.enabled && state.nextAt && `Next check ${day(state.nextAt)}`,
  ].filter(Boolean).join(' · ');
  const result = state?.message || (state?.running ? 'Checking MCAD…' : undefined);
  const warn = state?.outcome === 'review' || state?.outcome === 'error';

  return (
    <section className="border border-[#2A2A2A] rounded p-4 space-y-2 text-sm text-gray-300" aria-label="MCAD tax-delinquent list">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="font-medium text-white">Midland · MCAD tax-delinquent list</h3>
          <p className="mt-1">{state?.enabled ? 'On · Checks MCAD every month.' : 'Check MCAD now and every month.'} Uses the newest file that shows what is owed, for houses and land. No outreach.</p>
        </div>
        {state !== undefined && (
          <div className="flex flex-wrap gap-2">
            {state?.enabled && (
              <button type="button" className={`${secondary} min-h-[44px]`} disabled={!!busy || state.running} onClick={() => change('check')}>
                {busy === 'check' || state.running ? 'Checking…' : state.outcome === 'error' ? 'Try again' : 'Check now'}
              </button>
            )}
            <button type="button" className={`${state?.enabled ? secondary : primary} min-h-[44px]`} disabled={!!busy || (!state?.enabled && state?.running)} onClick={() => change('toggle')}>
              {busy === 'toggle' ? 'Updating…' : toggle}
            </button>
          </div>
        )}
      </div>
      {state === undefined && !problem && <p role="status">Loading MCAD settings…</p>}
      {problem === 'preview' && <p role="status" className="text-amber-300">Monthly checks will be available after the server update.</p>}
      {(problem === 'load' || problem === 'change') && (
        <p role="alert" className="text-red-300">
          {problem === 'load' ? 'Couldn’t load the MCAD settings.' : 'Couldn’t confirm the change.'}{' '}
          <button type="button" className={`${secondary} min-h-[44px]`} onClick={reload}>Reload settings</button>
        </p>
      )}
      {facts && <p className="text-xs text-gray-300">{facts}</p>}
      {state?.note && <p className="text-amber-300">One of the district’s two files had a problem. {state.note}</p>}
      {result && <p role="status" className={warn ? 'text-amber-300' : 'text-white'}>{result}</p>}
      {state?.cleared && <Cleared key={state.cleared.id} cleared={state.cleared} />}
      <p className="text-xs text-gray-400">
        Nothing changes until you save a new file under “Lists that came in.” Owners who no longer owe are counted here after you save, and stay on until you take them off.
      </p>
      <div className="flex flex-wrap items-center gap-x-4 text-xs text-gray-400">
        <span>Posted files can include paid accounts. Verify balances before outreach.</span>
        <a className="inline-flex items-center min-h-[44px] text-[#7fb2e5] underline underline-offset-2" href="https://midcad.org/open-records/" target="_blank" rel="noopener noreferrer">MCAD Open Records</a>
      </div>
    </section>
  );
}

/** The owners the last saved file shows owing nothing: nobody comes off until staff say so. */
function Cleared({ cleared }: { cleared: NonNullable<NonNullable<McadStatus>['cleared']> }) {
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState(false);
  const { id, found, most, state, gone, asOf } = cleared;
  const owners = `${n(found)} ${found === 1 ? 'property' : 'properties'}`;
  if (state === 'off') return <p role="status" data-testid="mcad-cleared">{n(gone ?? found)} taken off your list. They no longer owe.</p>;
  if (state === 'taking') return <p role="status" data-testid="mcad-cleared">Taking {owners} off your list…</p>;
  const act = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError(false);
    try {
      await what();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`border rounded p-3 space-y-3 ${most ? 'border-amber-400/40' : 'border-[#333]'}`} data-testid="mcad-cleared">
      <p className="text-white">
        {owners} on your list no longer {found === 1 ? 'owes' : 'owe'}{asOf ? ` as of ${fileDay(asOf)}` : ''}.{state === 'kept' && ' You kept them on.'}
      </p>
      {most && (
        <label className="flex items-start gap-2 text-amber-300">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-1 w-5 h-5" />
          That is more than half of the list. I want them all off.
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`${primary} min-h-[44px]`} disabled={busy || (most && !sure)} onClick={() => act(() => recordsAPI.takeOffCleared(id, most ? true : undefined))}>
          Take them off
        </button>
        {state !== 'kept' && (
          <button type="button" className={`${secondary} min-h-[44px]`} disabled={busy} onClick={() => act(() => recordsAPI.keepCleared(id))}>
            Keep them
          </button>
        )}
      </div>
      {error && <p role="alert" className="text-red-300">Couldn’t confirm the change. Look again in a minute.</p>}
    </div>
  );
}
