import { useEffect, useState } from 'react';
import { outreachAPI, type OutreachCosts } from '../../lib/api';
import { sourceName } from './format';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const money = (micros: number) => micros > 0 && micros < 1 ? '<$0.000001' : usd.format(micros / 1_000_000);

// Mounted with the list's viewKey so switching lists can't leave a previous run's figures on screen.
export function LookupCosts({ organizationId, listId }: { organizationId: string; listId?: string }) {
  const [report, setReport] = useState<OutreachCosts | 'error'>(null);
  useEffect(() => outreachAPI.watchCosts(organizationId, listId, setReport, () => setReport('error')), [organizationId, listId]);
  if (!report) return null;
  if (report === 'error') return <p className="text-xs text-amber-200">Lookup costs are unavailable.</p>;
  const { usedMicros, capCents, walletCents, blocked, verifiedEmails, callablePhones, providers } = report;
  const each = (count: number) => count ? money(usedMicros / count) : '—';
  return (
    <details className="text-xs text-gray-400" data-testid="lookup-costs">
      <summary className="cursor-pointer leading-6 hover:text-white">
        <span className="text-gray-200">{report.active ? 'Current lookup' : 'Latest lookup'}</span>
        {' · Provider estimate '}{money(usedMicros)} of {usd.format(capCents / 100)}
        {' · Outreach wallet '}{usd.format(walletCents / 100)}
        {blocked > 0 && <span className="text-amber-200"> · {blocked} blocked</span>}
      </summary>
      <div className="mt-1 space-y-2 border-l border-[#444] pl-3">
        <p>Started {new Date(report.created).toLocaleString()} · Provider estimates use reserved amounts. Final invoices may differ.</p>
        <p className="text-gray-200">
          {verifiedEmails} new verified emails · {each(verifiedEmails)} per email<br />
          {callablePhones} new callable phones · {each(callablePhones)} per phone
        </p>
        <p>Each average divides the full provider estimate by the new results of that type.</p>
        {blocked > 0 && <p className="text-amber-200">Blocked calls would exceed the cap or had no confirmed price.</p>}
        <ul>
          {providers.map(({ source, units, usedMicros, blocked }) => (
            <li key={source}>
              {sourceName(source)} · {units} {units === 1 ? 'unit' : 'units'} · {money(usedMicros)}
              {blocked > 0 && <span className="text-amber-200"> · {blocked} blocked</span>}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
