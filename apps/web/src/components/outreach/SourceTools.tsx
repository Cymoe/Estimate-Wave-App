import { useState } from 'react';
import { outreachAPI } from '../../lib/api';
import { approveLookup } from './providerBudget';
import { sourceName } from './format';

/** Staff preview the selected list and confirm before retrying missing fields. */
export const TryNewSources: React.FC<{ organizationId: string; listId: string }> = ({ organizationId, listId }) => {
  const [count, setCount] = useState<{ asked: number; more: boolean; sources: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const names = (sources: string[]) => sources.map(sourceName).join(' and ') || 'the new sources';
  const go = async (dryRun: boolean) => {
    const approved = dryRun ? null : approveLookup();
    setBusy(true);
    setNote(null);
    try {
      const out = approved
        ? await outreachAPI.retryNewSources(organizationId, false, listId, approved)
        : await outreachAPI.retryNewSources(organizationId, true, listId);
      if (dryRun) setCount(out.asked ? out : null);
      else setCount(null);
      setNote(
        dryRun
          ? out.asked
            ? null
            : 'No previous misses on this list qualify for a newly connected source.'
          : `Retrying lookups for ${out.asked.toLocaleString('en-US')} ${out.asked === 1 ? 'owner' : 'owners'}.${out.more ? ' Review the remaining owners when these finish.' : ''}`,
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="basis-full mt-2 flex flex-wrap items-center gap-2" data-testid="try-new-sources">
      {count ? (
        <>
          <span className="text-amber-200">
            Try {names(count.sources)} for {count.asked.toLocaleString('en-US')}
            {count.more ? '+' : ''} {count.asked === 1 ? 'owner' : 'owners'} on this list? Retrying may use provider credits. No Outreach wallet charge.
          </span>
          <button type="button" disabled={busy} onClick={() => void go(false)} className="px-3 py-1.5 rounded bg-[#336699] text-white text-sm font-medium disabled:opacity-50">
            {busy ? 'Starting…' : 'Start retry'}
          </button>
          <button type="button" disabled={busy} onClick={() => setCount(null)} className="px-2 py-1.5 text-sm text-gray-300">
            Cancel
          </button>
        </>
      ) : (
        <>
          <button type="button" disabled={busy} onClick={() => void go(true)} className="px-3 py-1.5 rounded border border-[#333333] text-sm text-gray-200 disabled:opacity-50">
            {busy ? 'Counting…' : 'Try new sources on owners that came back empty'}
          </button>
          <span className="text-sm text-gray-400">Connecting a source won’t restart past lookups. You see the count first.</span>
        </>
      )}
      {note && <span role="status">{note}</span>}
    </div>
  );
};

/** Staff review the owner count before retrying failed phone or email fields. */
export const RetryFailed: React.FC<{ organizationId: string; listId: string }> = ({ organizationId, listId }) => {
  const [count, setCount] = useState<{ asked: number; more: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const go = async (dryRun: boolean) => {
    const approved = dryRun ? null : approveLookup();
    setBusy(true);
    setNote(null);
    try {
      const out = approved
        ? await outreachAPI.retryFailed(organizationId, false, listId, approved)
        : await outreachAPI.retryFailed(organizationId, true, listId);
      setCount(dryRun && out.asked ? out : null);
      setNote(
        !out.asked
          ? 'No failed phone or email lookups to retry on this list.'
          : dryRun
            ? null
            : `Retrying failed lookups for ${out.asked.toLocaleString('en-US')} ${out.asked === 1 ? 'owner' : 'owners'}.${out.more ? ' Retry the remaining owners when these finish.' : ''}`,
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="basis-full mt-2 flex flex-wrap items-center gap-2" data-testid="retry-failed">
      {count ? (
        <>
          <span className="text-amber-200">
            Retry just the failed fields (phone, email or both) for {count.asked.toLocaleString('en-US')}
            {count.more ? '+' : ''} {count.asked === 1 ? 'owner' : 'owners'} on this list? Retrying may use provider credits. No Outreach wallet charge.
          </span>
          <button type="button" disabled={busy} onClick={() => void go(false)} className="px-3 py-1.5 rounded bg-[#e2b350] text-black text-sm font-medium disabled:opacity-50">
            {busy ? 'Starting…' : 'Yes, retry them'}
          </button>
          <button type="button" disabled={busy} onClick={() => setCount(null)} className="px-2 py-1.5 text-sm text-gray-300">
            Cancel
          </button>
        </>
      ) : (
        <button type="button" disabled={busy} onClick={() => void go(true)} className="px-3 py-1.5 rounded border border-[#333333] text-sm text-gray-200 disabled:opacity-50">
          {busy ? 'Counting…' : 'Retry failed lookups'}
        </button>
      )}
      {note && <span role="status">{note}</span>}
    </div>
  );
};
