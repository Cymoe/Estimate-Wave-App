import { useEffect, useState } from 'react';
import { outreachAPI, type OutreachCosts } from '../../lib/api';
import { sourceName } from './format';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const money = (micros: number) => micros > 0 && micros < 1 ? '<$0.000001' : usd.format(micros / 1_000_000);

const cents = (micros: number) => '$' + (micros / 1_000_000).toFixed(2);

type Scope = { organizationId: string; listId?: string };
type ReviewPage = Awaited<ReturnType<typeof outreachAPI.reviewReceipts>>;
type Receipt = ReviewPage['rows'][number];
const count = (n: number, label: string, plural = label + 's') => n.toLocaleString('en-US') + ' ' + (n === 1 ? label : plural);
const button = 'min-h-[44px] px-3 border border-[#446283] text-[#99caff] hover:bg-[#336699]/20 disabled:opacity-50';

function ReceiptRow({ organizationId, listId, row }: Scope & { row: Receipt }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof outreachAPI.reprocessReceipt>>>();
  const { reason, candidateEmails, candidatePhones } = result ?? row;

  const recheck = async () => {
    setBusy(true);
    setFailed(false);
    try {
      setResult(await outreachAPI.reprocessReceipt(organizationId, listId, row.id));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0 flex-1 basis-60 break-words">
        <p className="text-gray-200">{row.label}</p>
        <p>{sourceName(row.source)} · {new Date(row.created).toLocaleString()}</p>
        <p className="text-gray-200">
          {row.billed === 'hit' ? 'Billed hit' : row.billed === 'miss' ? 'No charge' : 'Billing unconfirmed'}
          {row.credits !== undefined && <> · {count(row.credits, 'credit')}</>}
          {' · '}{row.saved ? 'Contact details saved' : 'No contact details saved'}
        </p>
        {row.requestId && <p className="select-all">Provider reference · {row.requestId}</p>}
        <div role="status">
          <p>{reason}</p>
          {failed ? <p className="text-amber-200">Couldn’t recheck this reply. Refresh or try again.</p>
            : result ? <p className="text-gray-200">Rechecked without spending credits.</p>
            : row.reviewedAt && <p>Last checked {new Date(row.reviewedAt).toLocaleString()}</p>}
          {(candidatePhones > 0 || candidateEmails > 0) && (
            <p className="text-amber-200">Held for review · {count(candidatePhones, 'phone number')} · {count(candidateEmails, 'email')}</p>
          )}
        </div>
      </div>
      {row.replayable && (
        <button type="button" className={button} disabled={busy} onClick={recheck}>
          {busy ? 'Rechecking…' : 'Recheck saved reply'}<span className="sr-only"> for {row.label}</span>
        </button>
      )}
    </li>
  );
}

// Read only the chosen list’s flagged replies and only when requested. A recheck
// uses the saved response directly, never the paid lookup or screening controls.
function ReceiptReview(scope: Scope) {
  const [page, setPage] = useState<ReviewPage>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const next = await outreachAPI.reviewReceipts(scope.organizationId, scope.listId, page?.cursor ?? undefined);
      setPage({ ...next, rows: [...(page?.rows ?? []), ...next.rows] });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  const hide = () => {
    setPage(undefined);
    setFailed(false);
  };
  return (
    <div className="space-y-2">
      <button type="button" className={button} disabled={loading} aria-expanded={!!page} onClick={page ? hide : load}>
        {page ? 'Hide flagged replies' : loading ? 'Loading…' : failed ? 'Try again' : 'Review flagged replies for this list'}
      </button>
      {page && <>
        <p className="text-gray-200">Flagged replies across all lookups for this list</p>
        <p>Private replies are kept for 14 days. Rechecking uses no credits, runs no screening and keeps possible matches off your contact list.</p>
        <ul className="max-h-[40vh] divide-y divide-[#333] overflow-y-auto">
          {page.rows.map(row => <ReceiptRow key={row.id} {...scope} row={row} />)}
        </ul>
        {!page.rows.length && !page.cursor && <p role="status">No flagged replies remain.</p>}
      </>}
      {failed && <p role="alert" className="text-amber-200">Couldn’t load replies. Check your admin access or try again.</p>}
      {page?.cursor && (
        <button type="button" className={button} disabled={loading} onClick={load}>
          {loading ? 'Loading…' : failed ? 'Try again' : 'Show more replies'}
        </button>
      )}
    </div>
  );
}

// Mounted with the list's viewKey so switching lists can't leave a previous run's figures on screen.
export function LookupCosts({ organizationId, listId }: Scope) {
  const [report, setReport] = useState<OutreachCosts | 'error'>(null);
  useEffect(() => outreachAPI.watchCosts(organizationId, listId, setReport, () => setReport('error')), [organizationId, listId]);
  if (!report) return null;
  if (report === 'error') return <p className="text-xs text-amber-200">Lookup costs are unavailable.</p>;
  const { usedMicros, capCents, walletCents, blocked, verifiedEmails, callablePhones, providers, receipts } = report;
  const each = (count: number) => count ? money(usedMicros / count) : '—';
  if (report.atCost) return (
    <details className="text-xs text-gray-400" data-testid="lookup-costs">
      <summary className="cursor-pointer py-2.5 leading-6 hover:text-white">
        <span className="text-gray-200">{report.active ? 'Searching now' : 'Last search'}</span>
        {' · Cost about '}{cents(report.costMicros)} · {count(callablePhones, 'new phone')} · {count(verifiedEmails, 'new email')}
      </summary>
      <div className="mt-1 space-y-2 border-l border-[#444] pl-3">
        <p>Started {new Date(report.created).toLocaleString()}. What the search companies charge you, at their highest price. Searches they confirmed were free are left out.</p>
        <ul>
          {providers.map(({ source, usedMicros, freeMicros = 0 }) => (
            <li key={source}>{sourceName(source)} · {cents(usedMicros - freeMicros)}</li>
          ))}
        </ul>
        {capCents !== undefined && blocked > 0 && <p className="text-amber-200">The old spending limit stopped this search early. Tap Find phones &amp; emails to finish it.</p>}
        {report.hasReceiptReview && <ReceiptReview key={report.runKey} organizationId={organizationId} listId={listId} />}
      </div>
    </details>
  );
  return (
    <details className="text-xs text-gray-400" data-testid="lookup-costs">
      <summary className="cursor-pointer py-2.5 leading-6 hover:text-white">
        <span className="text-gray-200">{report.active ? 'Current lookup' : 'Latest lookup'}</span>
        {' · Provider estimate '}{money(usedMicros)}{capCents !== undefined && <> of {usd.format(capCents / 100)}</>}
        {' · Outreach wallet '}{usd.format(walletCents / 100)}
        {blocked > 0 && <span className="text-amber-200"> · {blocked} blocked</span>}
        {!!receipts?.review && <span className="text-amber-200"> · {receipts.review} flagged for review</span>}
        {!receipts?.review && report.hasReceiptReview && <span className="text-amber-200"> · Earlier replies to review</span>}
      </summary>
      <div className="mt-1 space-y-2 border-l border-[#444] pl-3">
        <p>Started {new Date(report.created).toLocaleString()} · Provider estimates use reserved amounts. Final invoices may differ.</p>
        {!!receipts?.responses && (
          <div>
            <p className="text-gray-200">{count(receipts.responses, 'provider reply', 'provider replies')} · {count(receipts.billedHits, 'confirmed billed hit')}
              {receipts.credits > 0 && <> · {count(receipts.credits, 'confirmed Tracerfy credit')}</>}
            </p>
            <p>Outreach saved contact details from {count(receipts.saved, 'reply', 'replies')}. Counts include retries.</p>
          </div>
        )}
        {report.hasReceiptReview && <ReceiptReview key={report.runKey} organizationId={organizationId} listId={listId} />}
        <p className="text-gray-200">
          {verifiedEmails} new verified emails · {each(verifiedEmails)} per email<br />
          {callablePhones} new callable phones · {each(callablePhones)} per phone
        </p>
        <p>Each average divides the full provider estimate by the new results of that type.</p>
        {blocked > 0 && <p className="text-amber-200">{capCents === undefined ? 'Blocked calls had no confirmed price.' : 'Blocked calls would exceed the cap or had no confirmed price.'}</p>}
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
