import { useState } from 'react';
import { ASK_FOR_SHEET, OFFICES } from '../../../convex/lib/recordOffices';
import { shortMoney } from '../../../convex/lib/outreach';
import { toCsv } from '../../../convex/lib/signals';
import { recordsAPI, sellersAPI, type McadReview, type RecordFileRow, type UnplacedRecord } from '../../lib/api';
import { formatCurrency } from '../../utils/format';
import { download } from '../outreach/outreachCsv';
import { countyName, day, errorText, kindName, n } from './records';
import { primary, secondary } from './ui';
import { WriteBack } from './WriteBack';

/** Unplaced rows shown at once: the rest are in the download. */
const SHOWN = 25;
type Saved = RecordFileRow & { uploadId: string; saved: NonNullable<RecordFileRow['saved']> };

const titleOf = (f: RecordFileRow) => `${countyName(f.county)}: ${f.source === 'cad' ? 'behind on city and school taxes' : (OFFICES.find((o) => o.county === f.county && o.kind === f.kind && !o.source)?.label.toLowerCase() ?? kindName(f.kind))}`;

/** The lists that have come in: what the check found, and Save. */
export function RecordsInbox({ files, onChange }: { files: RecordFileRow[]; onChange: () => void }) {
  if (!files.length) return null;
  return (
    <section className="border border-[#2A2A2A] rounded" aria-label="Lists that came in" data-testid="records-inbox">
      <h3 className="p-4 pb-3 text-sm font-medium text-white">Lists that came in</h3>
      <ul className="border-t border-[#2A2A2A] divide-y divide-[#2A2A2A]">
        {files.map((f) => (
          <FileRow key={f.id} file={f} onChange={onChange} />
        ))}
      </ul>
    </section>
  );
}

function FileRow({ file: f, onChange }: { file: RecordFileRow; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
      onChange();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  // The link is made when it's tapped, and Safari only opens a tab that was opened by the tap itself.
  const openOriginal = () => {
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    act(async () => {
      const url = await recordsAPI.original(f.id).catch((err) => {
        tab?.close();
        throw err;
      });
      if (url && tab) tab.location.href = url;
      else tab?.close();
    });
  };
  const notUse = (
    <button type="button" className={`${secondary} min-h-[44px]`} disabled={busy} onClick={() => act(() => recordsAPI.setAside(f.id))}>
      Don't use it
    </button>
  );
  const c = f.check;
  return (
    <li className="p-4 space-y-3 text-sm text-gray-300" data-testid="record-file">
      <div>
        <span className="block text-white">{titleOf(f)}</span>
        <span className="block text-xs text-gray-500 break-words">
          {f.from ? `From ${f.from}` : 'Added by hand'} · {day(f.receivedAt)} ·{' '}
          <button type="button" className="py-1 text-[#7fb2e5] underline underline-offset-2 break-all text-left" disabled={busy} onClick={openOriginal}>
            {f.name}
          </button>
        </span>
      </div>
      {f.status === 'checking' && <p role="status">Checking it…</p>}
      {f.status === 'held' && (
        <>
          <p className="text-amber-300">This didn't come from the office you asked, so the app hasn't opened it. Use it only if you know who sent it.</p>
          <div className="flex flex-wrap gap-2">
            {notUse}
            <button type="button" className={`${secondary} min-h-[44px]`} disabled={busy} onClick={() => act(() => recordsAPI.check(f.id))}>
              I know them, check it
            </button>
          </div>
        </>
      )}
      {(f.status === 'ready' || f.status === 'saving') && c && (
        <>
          <p data-testid="record-check">
            <span className="text-white">{n(c.rows)} on the list.</span> {n(c.matched)} matched to a property.
            {c.unclear > 0 && ` ${n(c.unclear)} ${c.unclear === 1 ? 'needs' : 'need'} your help after you save.`}
            {c.rows - c.matched - c.unclear > 0 && ` ${n(c.rows - c.matched - c.unclear)} not found.`}
            {c.paid > 0 && (f.directMcad ? ` ${n(c.paid)} had no positive tax balance in this file.` : ` ${n(c.paid)} owe nothing and were left off.`)}
          </p>
          {c.warnings.length > 0 ? (
            <ul className="border border-amber-400/40 rounded p-3 space-y-1 text-amber-300" data-testid="record-warnings">
              {c.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : (
            <p className="text-green-400">Looks right.</p>
          )}
          {f.error && f.status === 'ready' && <p className="text-red-300">{f.error}</p>}
          {f.directMcad && f.status === 'ready' && <ReviewHomes id={f.id} disabled={busy} />}
          {f.status === 'saving' ? (
            <p role="status">
              Saving {n(f.progress ?? 0)} of {n(c.rows)}…
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`${primary} min-h-[44px]`} disabled={busy} onClick={() => act(() => recordsAPI.save(f.id))}>
                Save to my lists
              </button>
              {notUse}
            </div>
          )}
        </>
      )}
      {f.status === 'saved' && f.saved && f.uploadId && (
        <>
          <p role="status" data-testid="record-saved">
            Saved. {n(f.saved.matched)} are on your lists in a few minutes.
          </p>
          {f.saved.missing > 0 && (f.directMcad
            ? <p>This update covers residential matches only. Other MCAD records were kept.</p>
            : <Replace file={f as Saved} onReplaced={onChange} />)}
          {f.saved.unclear + f.saved.notFound - f.placed.length > 0 && <Unplaced file={f as Saved} />}
        </>
      )}
      {(f.status === 'unreadable' || f.status === 'failed') && (
        <>
          <p className="text-amber-300">{f.error}</p>
          {f.status === 'unreadable' && f.requestId && <WriteBack requestId={f.requestId} open="Ask for a spreadsheet" start={ASK_FOR_SHEET(f.name)} onSent={onChange} />}
          <div className="flex flex-wrap gap-2">
            {f.status === 'failed' && (
              <button type="button" className={`${secondary} min-h-[44px]`} disabled={busy} onClick={() => act(() => recordsAPI.check(f.id))}>
                Try again
              </button>
            )}
            {notUse}
          </div>
        </>
      )}
      {error && (
        <p className="text-red-300" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** Staff can review the matched homes without opening the district's ZIP or saving the file. */
function ReviewHomes({ id, disabled }: { id: string; disabled: boolean }) {
  const [page, setPage] = useState<McadReview & { offset: number }>();
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState<number>();
  const open = !!page || loading || retry !== undefined;
  const load = async (offset: number) => {
    setLoading(true);
    setRetry(undefined);
    try {
      setPage({ ...await recordsAPI.reviewMcad(id, offset), offset });
    } catch {
      setRetry(offset);
    } finally {
      setLoading(false);
    }
  };
  const button = `${secondary} min-h-[44px]`;
  const end = page ? page.offset + page.rows.length : 0;
  return (
    <div className="space-y-2">
      <button type="button" className={button} disabled={disabled || loading} aria-expanded={open}
        onClick={() => { if (open) { setPage(undefined); setRetry(undefined); } else load(0); }}>
        {open ? 'Hide homes' : 'Review homes'}
      </button>
      {loading && <p role="status">Loading homes…</p>}
      {retry !== undefined && (
        <p role="alert" className="text-amber-300">
          Couldn’t load these homes. <button type="button" className={button} disabled={disabled} onClick={() => load(retry)}>Retry</button>
        </p>
      )}
      {page && (page.rows.length === 0 ? <p role="status">No homes available for review.</p> : (
        <section className="rounded border border-[#333] p-3 space-y-2" aria-label="MCAD homes">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span role="status">Homes {n(page.offset + 1)}–{n(end)} of {n(page.total)}</span>
            <div className="flex gap-2">
              <button type="button" className={button} disabled={disabled || loading || page.offset === 0} onClick={() => load(Math.max(0, page.offset - 20))}>Previous</button>
              <button type="button" className={button} disabled={disabled || loading || end >= page.total} onClick={() => load(end)}>Next</button>
            </div>
          </div>
          <p className="text-xs text-amber-300">Unpaid base tax is an estimate only. Verify the current balance with MCAD before outreach.</p>
          <ul key={page.offset} tabIndex={0} aria-label="Homes on this page" className="max-h-[45vh] overflow-y-auto divide-y divide-[#333]">
            {page.rows.map((row) => (
              <li key={row.account} className="py-3 pr-2 grid sm:grid-cols-2 gap-x-3 gap-y-1 break-words">
                <div className="min-w-0">
                  <span className="block text-white font-medium">{row.address}</span>
                  <span className="block">{row.owner}</span>
                  <span className="block text-xs text-gray-400">Account {row.account}</span>
                </div>
                <div className="min-w-0 sm:text-right">
                  <span className="block">Tax years {row.years || 'unknown'}</span>
                  <span className="block">Unpaid base tax {row.baseCents === undefined ? 'unknown' : formatCurrency(row.baseCents / 100)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The accounts the last roll had and this one doesn't: paid, or a file that isn't the whole roll. */
function Replace({ file, onReplaced }: { file: Saved; onReplaced: () => void }) {
  const [state, setState] = useState<'ask' | 'busy' | 'removed' | 'kept'>('ask');
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { missing, partial } = file.saved;
  const accounts = `${missing >= 8000 ? 'At least ' : ''}${n(missing)} ${missing === 1 ? 'record' : 'records'}`;
  if (state === 'removed') return <p role="status">{accounts} from the last list are coming off.</p>;
  if (state === 'kept') return <p role="status">The {n(missing)} from the last list stay on.</p>;
  const replace = async () => {
    setState('busy');
    setError(null);
    try {
      await sellersAPI.replaceRoll(file.uploadId, partial ? true : undefined);
      setState('removed');
      onReplaced();
    } catch (err) {
      setError(errorText(err));
      setState('ask');
    }
  };
  return (
    <div className={`border rounded p-3 space-y-3 ${partial ? 'border-amber-400/40' : 'border-[#333]'}`} data-testid="records-replace">
      <p>
        {accounts} from before {missing === 1 ? "isn't" : "aren't"} on this list. If this is the full list, they paid and should come off.
      </p>
      {partial && (
        <label className="flex items-start gap-2 text-amber-300">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-1 w-5 h-5" />
          That is more than half of them, so this may be only part of the list. I checked: it's the full list.
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`${primary} min-h-[44px]`} disabled={state === 'busy' || (partial && !sure)} onClick={replace}>
          {state === 'busy' ? 'Removing…' : `Remove the ${n(missing)} who paid`}
        </button>
        <button type="button" className={`${secondary} min-h-[44px]`} disabled={state === 'busy'} onClick={() => setState('kept')}>
          Keep them
        </button>
      </div>
      {error && (
        <p className="text-red-300" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Rows not placed: the ones that might be a property here, to pick; and all of them, to download and fix. */
function Unplaced({ file }: { file: Saved }) {
  const [rows, setRows] = useState<UnplacedRecord[] | null>(null);
  const [picks, setPicks] = useState<Record<number, string[]>>({});
  const [placed, setPlaced] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      setRows(await recordsAPI.unclear(file.id));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const left = (rows ?? []).filter((u) => !placed.includes(u.line));
  const asking = left.filter((u) => u.candidates.length).slice(0, SHOWN);
  const none = left.filter((u) => !u.candidates.length);
  const chosen = asking.filter((u) => picks[u.line]?.length);
  const toggle = (line: number, id: string) =>
    setPicks((p) => ({ ...p, [line]: p[line]?.includes(id) ? p[line].filter((x) => x !== id) : [...(p[line] ?? []), id] }));
  const place = async () => {
    setBusy(true);
    setError(null);
    try {
      await sellersAPI.placeRecords({ county: file.county, kind: file.kind, uploadId: file.uploadId, picks: chosen.map((u) => ({ row: u.row, parcelIds: picks[u.line] })) });
      setPlaced((p) => [...p, ...chosen.map((u) => u.line)]);
      await recordsAPI.placed(file.id, chosen.map((u) => u.line));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const { unclear, notFound } = file.saved;
  const waiting = Math.max(0, unclear - file.placed.length);
  if (!rows)
    return (
      <div className="space-y-2">
        <button type="button" className={`${secondary} min-h-[44px]`} disabled={busy} onClick={open}>
          {busy ? 'Opening…' : waiting ? `Help with ${n(waiting)}` : `See the ${n(notFound)} not found`}
        </button>
        {error && (
          <p className="text-red-300" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  if (!left.length) return <p role="status">Every one is matched.</p>;
  const csv = () =>
    toCsv(
      ['Line', 'Address', 'Owner', 'Executor', 'Date', 'Case or account', 'Amount owed', 'Could be'],
      left.map((u) => [
        u.line, u.row.address ?? '', u.row.owner ?? '', u.row.contactName ?? '', u.row.date ?? '', u.row.caseNumber ?? '',
        u.row.owedCents !== undefined ? u.row.owedCents / 100 : '', u.candidates.map((c) => `${c.address} (${c.owner})`).join('; '),
      ]),
    );
  return (
    <div className="space-y-3">
      {asking.length > 0 && (
        <div className="border border-[#333] rounded" data-testid="records-review">
          <p className="p-3 text-white">Which property is theirs? Tap every one that fits. Skip it if none do.</p>
          <ul className="border-t border-[#2A2A2A] divide-y divide-[#2A2A2A]">
            {asking.map((u) => (
              <li key={u.line} className="p-3 space-y-2">
                <span className="block">
                  {u.text}
                </span>
                <span className="flex flex-wrap gap-2">
                  {u.candidates.map((c) => {
                    const on = Boolean(picks[u.line]?.includes(c.parcelId));
                    return (
                      <button
                        key={c.parcelId}
                        type="button"
                        aria-pressed={on}
                        disabled={busy}
                        onClick={() => toggle(u.line, c.parcelId)}
                        className={`text-left px-3 py-2 min-h-[44px] rounded border text-xs ${on ? 'border-[#336699] bg-[#336699]/25 text-white' : 'border-[#333] text-gray-300'}`}
                      >
                        <span className="block text-sm">{c.address || 'No address'}</span>
                        {[c.owner, c.valueCents ? shortMoney(c.valueCents) : ''].filter(Boolean).join(' · ')}
                      </button>
                    );
                  })}
                </span>
              </li>
            ))}
          </ul>
          <div className="p-3 border-t border-[#2A2A2A]">
            <button type="button" className={`${primary} min-h-[44px]`} disabled={busy || !chosen.length} onClick={place}>
              {busy ? 'Adding…' : `Add ${chosen.length ? n(chosen.length) : 'the ones picked'}`}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="text-red-300" role="alert">
          {error}
        </p>
      )}
      {none.length > 0 && (
        <div className="text-xs text-gray-500 space-y-1" data-testid="records-unmatched">
          <p>Not found on the county's property list:</p>
          <ul className="list-disc pl-5">
            {none.slice(0, SHOWN).map((u) => (
              <li key={u.line}>
                Line {u.line}: {u.text || '(empty)'}
              </li>
            ))}
          </ul>
          {none.length > SHOWN && <p>And {n(none.length - SHOWN)} more, in the download.</p>}
        </div>
      )}
      <button type="button" className={`${secondary} min-h-[44px]`} onClick={() => download('records not matched.csv', csv())}>
        {left.length === 1 ? "Download it" : `Download these ${n(left.length)}`}
      </button>
    </div>
  );
}
