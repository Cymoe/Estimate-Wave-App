import { useEffect, useState } from 'react';
import { individualAPI, type IndividualStatus, type FreePassStatus } from '../../lib/api';
import {
  availableRows,
  providers,
  validEmail,
  validPhone,
  type IndividualRow,
  type ReturnedContact,
} from '../../../convex/lib/individualProviders';
import { download } from './outreachCsv';
import { exportPeople, importPeople, returnTemplate } from './individualCsv';
import { useConfirm } from '../common/ConfirmDialog';

const button = 'border border-[#446283] text-[#99caff] px-3 min-h-[42px] hover:bg-[#336699]/20 disabled:opacity-50';
const primary = 'bg-[#336699] text-white px-4 min-h-[42px] hover:bg-[#2a5580] disabled:opacity-50';
const input = 'mt-1 w-full border border-[#334556] bg-black text-white px-2 min-h-[42px]';
const label = 'Individual landowners';
type Props = { organizationId: string; pass: FreePassStatus };
export function IndividualPass(props: Props) {
  const [open, setOpen] = useState(!!props.pass.batchOpen);
  return (
    <div className="border-y border-[#334556] py-3">
      <button
        type="button"
        aria-expanded={open}
        className="flex gap-3 w-full items-center text-left min-h-[42px] text-[#99caff]"
        onClick={() => setOpen(!open)}
      >
        <strong>{label}</strong>
        <span className="text-gray-300">{props.pass.batchOpen ? 'Batch in progress' : '5 free sources'}</span>
        <span className="ml-auto">
          {open ? 'Hide' : 'Review'} {open ? '−' : '+'}
        </span>
      </button>
      {open && <Stages {...props} />}
    </div>
  );
}

function Stages({ organizationId, pass }: Props) {
  const passId = pass.passId,
    context = { organizationId, passId };
  const [data, setData] = useState<IndividualStatus>();
  const [chosen, select] = useState('');
  const [balance, setBalance] = useState('');
  const [limit, setLimit] = useState('');
  const [confirmed, confirmFree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, dialog] = useConfirm();
  const [rows, setRows] = useState<IndividualRow[]>([]);
  const [values, setValues] = useState<Record<string, ReturnedContact>>({});
  const [loaded, setLoaded] = useState(false);
  const [stale, setStale] = useState(false);
  const batch = data?.batch;
  const batchId = batch?.batchId;
  const phase = batch?.state;
  const active = batch && phase !== 'closed';
  const work = { ...context, batchId: batchId ?? '' };
  useEffect(() => individualAPI.watch({ organizationId, passId }, setData, (e) => setError(e.message)), [organizationId, passId]);
  useEffect(() => {
    setRows([]);
    setValues({});
    setLoaded(false);
    setError('');
    select('');
    setBalance('');
    setLimit('');
    confirmFree(false);
    if (phase !== 'open' || !batchId) return;
    let live = true;
    individualAPI
      .rows({ organizationId, passId, batchId })
      .then((r) => {
        if (live) {
          setRows(r);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [organizationId, passId, batchId, phase]);
  useEffect(() => {
    setStale(false);
    if (!batch || phase !== 'verifying') return;
    const timer = window.setTimeout(() => setStale(true), Math.max(0, batch.updated + 120000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [batch, phase]);
  const act = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the batch.');
    } finally {
      setBusy(false);
    }
  };
  if (!data) return <p role="status">{error || 'Checking free allowances…'}</p>;
  const start = providers.findIndex((p) => p.id === batch?.provider) + 1;
  const next = [...providers.slice(start), ...providers.slice(0, start)].find(
    (p) => p.cap - (data.stages.find((s) => s.id === p.id)?.reserved ?? 0) >= p.perRow,
  );
  const provider = providers.find((p) => p.id === (active ? batch.provider : chosen)) ?? next ?? providers[0];
  const stage = data.stages.find((s) => s.id === provider.id)!;
  const max = availableRows(provider, Number(balance), stage.reserved);
  const count = limit === '' ? max : Number(limit);
  const results = Object.values(values);
  const numbers = results.filter((r) => r.phone && !r.blocked).length;
  const emails = results.filter((r) => r.email).length;
  const edit = (ref: string, patch: Partial<ReturnedContact>) => setValues((prev) => ({ ...prev, [ref]: { ...prev[ref], ref, ...patch } }));
  const link = (
    <a href={provider.url} target="_blank" rel="noreferrer" className="underline text-[#99caff]">
      Open {provider.name} ↗
    </a>
  );
  const submit = () =>
    act(async () => {
      for (const r of results) {
        if (r.phone && !r.blocked && !validPhone(r.phone)) throw Error('Check the phone numbers before importing.');
        if (r.email && !validEmail(r.email)) throw Error('Check the email addresses before importing.');
      }
      if (
        !(await confirm({
          title: 'Finish this ' + provider.name + ' batch?',
          tone: 'default',
          confirmLabel: 'Save free results',
          message:
            numbers +
            ' phone candidates will stay private. ' +
            emails +
            ' email candidates will be checked through Treg’s free verification. Confirm each result belongs to its owner. Blank or omitted rows count as misses and move to the next source. No messages or paid checks.',
        }))
      )
        return;
      await individualAPI.reconcile(
        work,
        results.map((r) => ({
          ref: r.ref,
          ...(r.blocked ? { blocked: true } : r.phone ? { phone: r.phone } : {}),
          ...(r.email ? { email: r.email } : {}),
        })),
      );
    });
  const close = () =>
    act(async () => {
      if (
        !(await confirm({
          title: 'Close this batch?',
          message:
            'Unsaved results and pending email checks will be discarded. Saved contacts stay in Outreach. Reserved credits still count against the free limit.',
          confirmLabel: 'Close batch',
        }))
      )
        return;
      await individualAPI.manage(work, 'close');
    });
  return (
    <div className="space-y-3 pt-2">
      <p>
        Only individual landowners in <strong className="text-white">{pass.title}</strong> with a complete mailing address. Each source gets
        missing contacts first. You handle the provider lookup and return the results here.
      </p>
      <div className="space-y-1">
        {providers.map((p, i) => {
          const stats = data.stages.find((s) => s.id === p.id)!;
          const left = Math.max(0, Math.floor((p.cap - stats.reserved) / p.perRow));
          return (
            <button
              key={p.id}
              type="button"
              disabled={!!active || busy}
              aria-pressed={p.id === provider.id}
              onClick={() => {
                select(p.id);
                setBalance('');
                setLimit('');
                confirmFree(false);
                setError('');
              }}
              className={
                'w-full flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[42px] text-left border px-2 py-1 ' +
                (p.id === provider.id ? 'border-[#446283] text-[#99caff] bg-[#336699]/20' : 'border-[#334556] text-gray-300')
              }
            >
              <span>
                {i + 1}. {p.name}
              </span>
              {!!stats.attempted && (
                <span className="text-xs">
                  {stats.attempted} checked · {stats.phones} held · {stats.emails} verified
                </span>
              )}
              <span className="ml-auto text-xs">
                Up to {left} {p.monthly ? 'this month' : 'one time'}
              </span>
            </button>
          );
        })}
      </div>
      {batch && phase === 'closed' && (
        <p role="status">
          Last batch · {batch.phones} phones held · {batch.emails} verified emails · {batch.rejected} blocked or invalid results ·{' '}
          {batch.skipped} changed owners skipped.
        </p>
      )}
      <p>
        {provider.hint} {link}
      </p>
      {!active && (
        <>
          <p className="text-xs">
            These are Outreach limits. We can’t see your provider balance. Confirm that the provider shows $0 before submitting there. Skip
            any paid upgrade.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label>
              Free {provider.unit} left
              <input
                className={input}
                type="number"
                min={0}
                max={provider.cap}
                value={balance}
                placeholder={'Up to ' + provider.cap}
                onChange={(e) => {
                  setBalance(e.target.value);
                  setLimit('');
                  confirmFree(false);
                }}
              />
            </label>
            <label>
              Owners in batch
              <input
                className={input}
                type="number"
                min={1}
                max={max}
                value={limit}
                placeholder={String(max)}
                onChange={(e) => setLimit(e.target.value)}
              />
            </label>
          </div>
          <label className="flex gap-2 items-start">
            <input className="mt-1" type="checkbox" checked={confirmed} onChange={(e) => confirmFree(e.target.checked)} />I checked the free
            balance and disabled paid overages.
          </label>
          <button
            className={primary}
            disabled={
              busy || !confirmed || !Number.isSafeInteger(count) || count <= 0 || count > max || !['waiting', 'done'].includes(pass.state)
            }
            onClick={() =>
              act(async () => {
                await individualAPI.prepare(context, provider.id, Number(balance), count);
              })
            }
          >
            Prepare up to {max >= count && count > 0 ? count : 0} owners · $0
          </button>
          {!['waiting', 'done'].includes(pass.state) && <p>New batches open after the first round finishes.</p>}
          <p className="text-xs">
            Preparation reserves the allowance here. No records are sent automatically. Reopen the batch for another download.
          </p>
        </>
      )}
      {active && batch && (
        <>
          <p className="text-white">
            {batch.count} owners · {batch.units} {provider.unit} reserved at {provider.name}
          </p>
          {phase === 'open' && loaded && rows.length > 0 && (
            <>
              <div className="flex flex-wrap gap-2">
                <button
                  className={primary}
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      const current = await individualAPI.rows(work);
                      if (!current.length) throw Error('No eligible owners left. Close the batch.');
                      download(provider.id + '-owners.csv', exportPeople(provider, current));
                    })
                  }
                >
                  Download {provider.name} CSV
                </button>
                <button className={button} onClick={() => download(provider.id + '-results.csv', returnTemplate(rows))}>
                  Results template
                </button>
              </div>
              <p>
                Keep Owner Ref (ID for USASkips) with every row. If the provider drops it, use the results template or enter matches below.
                Mark any DNC or litigator flag.
              </p>
              <label className="block">
                Import results CSV
                <input
                  className="block w-full mt-1"
                  type="file"
                  accept=".csv,text/csv"
                  disabled={busy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setValues({});
                    void act(async () => {
                      if (file.size > 2_000_000) throw Error('Choose a file under 2 MB.');
                      const parsed = importPeople(await file.text(), rows);
                      setValues(Object.fromEntries(parsed.map((v) => [v.ref, v])));
                    });
                  }}
                />
              </label>
              <details open={provider.id === 'propwire'}>
                <summary className="cursor-pointer text-[#99caff]">Review or enter results · {rows.length} owners</summary>
                <div className="max-h-80 overflow-auto">
                  {rows.map((r) => (
                    <div key={r.ref} className="space-y-2 py-3 border-b border-[#334556]">
                      <p>
                        {r.first} {r.last} · {r.address}, {r.city} {r.state} {r.zip}
                      </p>
                      {r.parcel && (
                        <p>
                          {r.county} · {r.parcel} · {r.property}
                        </p>
                      )}
                      <div className="grid gap-2 sm:grid-cols-2">
                        {r.phoneNeeded && (
                          <input
                            type="tel"
                            disabled={busy || values[r.ref]?.blocked}
                            className={input}
                            aria-label={'Phone for ' + r.first + ' ' + r.last}
                            placeholder="Phone"
                            value={values[r.ref]?.phone ?? ''}
                            onChange={(e) => edit(r.ref, { phone: e.target.value })}
                          />
                        )}
                        {r.emailNeeded && (
                          <input
                            type="email"
                            disabled={busy}
                            className={input}
                            aria-label={'Email for ' + r.first + ' ' + r.last}
                            placeholder="Email"
                            value={values[r.ref]?.email ?? ''}
                            onChange={(e) => edit(r.ref, { email: e.target.value })}
                          />
                        )}
                      </div>
                      {r.phoneNeeded && (
                        <label>
                          <input
                            type="checkbox"
                            checked={!!values[r.ref]?.blocked}
                            disabled={busy}
                            onChange={(e) => edit(r.ref, { blocked: e.target.checked })}
                          />{' '}
                          DNC or litigator
                        </label>
                      )}
                    </div>
                  ))}
                </div>
              </details>
              <p>
                {numbers} phone candidates · {emails} email candidates
              </p>
              <button className={primary} disabled={busy || (!!error && !results.length)} onClick={submit}>
                {numbers + emails ? 'Review and save results' : 'Finish with no matches'}
              </button>
            </>
          )}
          {phase === 'open' && loaded && !rows.length && <p>These owners are no longer eligible. Close this batch.</p>}
          {phase !== 'open' && (
            <p role="status">
              {phase === 'paused' || stale
                ? 'Free verification paused. Retry when capacity is available.'
                : 'Checking email deliverability with Treg’s free allowance.'}{' '}
              {batch.pending} pending · {batch.emails} verified
            </p>
          )}
          <div className="flex gap-2 flex-wrap">
            {(phase === 'paused' || stale) && (
              <button
                className={primary}
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await individualAPI.manage(work, 'retry');
                  })
                }
              >
                Retry free verification
              </button>
            )}
            <button className={button} disabled={busy} onClick={close}>
              Close batch
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-amber-300">
          {error}
        </p>
      )}
      {dialog}
    </div>
  );
}
