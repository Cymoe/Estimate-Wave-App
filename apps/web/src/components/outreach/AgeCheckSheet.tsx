import { useEffect, useState } from 'react';
import { individual } from '../../../convex/lib/ownerSearch';
import { outreachAPI, type AgeCheckStatus, type OutreachContact, type OutreachListSummary } from '../../lib/api';
import { useConfirm } from '../common/ConfirmDialog';
import { SlideOutDrawer } from '../common/SlideOutDrawer';

const eligible = (owner: OutreachContact) =>
  !!owner.kinds && individual(owner) && !owner.known && !owner.leadId &&
  !['lead', 'client', 'skip', 'not_interested', 'done'].includes(owner.status) &&
  owner.email?.state !== 'opted_out' && !owner.note?.startsWith('Sample') &&
  !Object.values(owner.enrichment).some(c => c?.simulated || c?.status === 'running');
const number = (n: number) => n.toLocaleString('en-US');

type Props = {
  organizationId: string;
  rows: OutreachContact[];
  list?: OutreachListSummary;
  lists: OutreachListSummary[];
  filtered: boolean;
  onClose: () => void;
  onRefresh: () => Promise<unknown>;
};

export function AgeCheckSheet({ organizationId, rows, list, lists, filtered, onClose, onRefresh }: Props) {
  const [ages, setAges] = useState<AgeCheckStatus>();
  const [extra, setExtra] = useState<string[]>([]);
  const [useTrial, setUseTrial] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, dialog] = useConfirm();
  useEffect(() => outreachAPI.watchAgeChecks(organizationId, setAges, e => setError(e.message)), [organizationId]);

  const report = ages?.report;
  const running = report?.state === 'running';
  const trial = useTrial && ages?.usa === 'ready';
  const others = !filtered && list ? lists.filter(l => !l.archived && l.id !== list.id && l.rowCount > 0) : [];
  const selected = others.filter(l => extra.includes(l.id));
  const scope = list?.title ?? 'Current view';
  const action = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to update the age check.'); }
    finally { setBusy(false); }
  };
  const start = () => action(async () => {
    const ids = new Set(rows.filter(eligible).map(r => r.id));
    for (const other of selected) {
      const contacts = await outreachAPI.contacts(organizationId, other.id);
      if (contacts.partial) throw new Error('Wait for all owners to load.');
      contacts.rows.filter(eligible).forEach(r => ids.add(r.id));
    }
    if (!ids.size) throw new Error('No eligible individuals in this view.');
    if (ids.size > 5000) throw new Error('Narrow the selection to 5,000 owners or fewer.');
    const names = [scope, ...selected.map(l => l.title)].join(' + ');
    if (await confirm({
      title: 'Check ages for ' + number(ids.size) + ' unique owners?',
      message: names + (filtered ? ' (filtered)' : '') + '. Check matching Midland CAD homesteads for senior exemptions.' +
        (ages?.lead ? ' Match saved LeadPost results.' : '') +
        (trial ? ' Send names and mailing addresses for up to 25 owners to USASkips only if the free trial is verified.' : '') +
        ' No contact searches, messages or paid lookups.',
      tone: 'default',
      confirmLabel: 'Confirm age check · $0',
    })) await outreachAPI.checkAges(organizationId, [...ids], trial);
  });

  return (
    <SlideOutDrawer isOpen onClose={onClose} title="Check ages">
      <div className="p-6 space-y-4 text-sm text-gray-300">
        <p className="text-white">{scope}{filtered && ' (filtered)'}</p>
        <p>Check individuals for senior exemptions using Midland CAD{ages?.lead && ' and compare saved LeadPost results'}. Owners on more than one list count once.</p>
        {!running && others.length > 0 && (
          <details>
            <summary className="cursor-pointer text-[#7fb0e0]">Include other lists ({selected.length} selected)</summary>
            {others.map(l => (
              <label key={l.id} className="flex gap-2 items-center min-h-[42px]">
                <input type="checkbox" disabled={busy || l.filling} checked={extra.includes(l.id)}
                  onChange={e => setExtra(e.target.checked ? [...extra, l.id] : extra.filter(id => id !== l.id))} />
                {l.title}
              </label>
            ))}
          </details>
        )}
        {!running && ages?.usa === 'ready' && (
          <label className="flex gap-2 items-center min-h-[42px]">
            <input type="checkbox" checked={useTrial} onChange={e => setUseTrial(e.target.checked)} disabled={busy} />
            Include the one-time USASkips free trial · up to 25 owners
          </label>
        )}
        {report && (
          <div role="status" className="space-y-2">
            <p>Latest age check across Outreach · {report.state} · {number(report.cursor)} of {number(report.total)} reviewed · {number(report.seniors)} senior exemptions</p>
            <p>LeadPost · {report.leadMatches} matches · USASkips · {report.usaMatches} matches</p>
            <button type="button" className="text-[#7fb0e0]" disabled={busy}
              onClick={() => action(running ? () => outreachAPI.stopAgeCheck(organizationId, report.id) : onRefresh)}>
              {running ? 'Stop age check' : 'Refresh age results'}
            </button>
          </div>
        )}
        {!running && <button type="button" disabled={busy || !ages || selected.some(l => l.filling)} onClick={start}
          className="bg-[#336699] text-white px-4 min-h-[42px] hover:bg-[#2a5580] disabled:opacity-50">Check ages only</button>}
        {error && <p role="alert" className="text-amber-300">{error}</p>}
      </div>
      {dialog}
    </SlideOutDrawer>
  );
}
