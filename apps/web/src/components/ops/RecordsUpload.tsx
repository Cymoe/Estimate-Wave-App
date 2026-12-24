import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { saleLabel } from '../../../convex/lib/foreclosures';
import { readRecordFile, toCsv, type RecordFile, type RecordKind } from '../../../convex/lib/signals';
import { sellersAPI, type RecordsDue, type UnplacedRecord } from '../../lib/api';
import { shortMoney } from '../../../convex/lib/outreach';
import { download } from '../outreach/outreachCsv';
import { primary, secondary } from './ui';

const RECORD_KINDS: Array<[RecordKind, string]> = [
  ['tax_delinquent', 'Tax-delinquent'],
  ['probate', 'Probate'],
  ['lis_pendens', 'Lis pendens'],
  ['divorce', 'Divorce'],
  ['eviction', 'Eviction'],
];
const COUNTY_NAMES: Array<[string, string]> = [
  ['Midland', 'Midland'],
  ['Ector', 'Odessa (Ector)'],
];
const kindName = (kind: string) => RECORD_KINDS.find(([v]) => v === kind)?.[1] ?? kind;
const countyName = (county: string) => COUNTY_NAMES.find(([v]) => v === county)?.[1] ?? county;
const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'server error');
const n = (x: number) => x.toLocaleString('en-US');
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Rows sent in one step (convex/signals.ts UPLOAD_CHUNK). */
const STEP = 150;
/** Unplaced rows shown at once: the rest are in the download. */
const SHOWN = 25;

/** A spreadsheet as text: its sheet with the most in it, dates and amounts as the sheet shows them. The reader is heavy, so it loads only when one is picked. */
async function sheetText(file: File): Promise<string> {
  const XLSX = await import('xlsx');
  const book = XLSX.read(await file.arrayBuffer(), { cellDates: false });
  const sheets = book.SheetNames.map((name) => XLSX.utils.sheet_to_csv(book.Sheets[name], { blankrows: false }));
  return sheets.sort((a, b) => b.length - a.length)[0] ?? '';
}

type Done = {
  uploadId: string;
  county: string;
  kind: RecordKind;
  file: RecordFile;
  added: number;
  already: number;
  unmatched: UnplacedRecord[];
  /** On the last tax roll and not on this one. */
  missing: number;
  partial: boolean;
  dropped?: number;
};

/**
 * A court or tax file from a records request, pasted or picked: read here, sent whole in steps, and each row matched
 * to the property it's about. Rows that could be more than one property are put to the person; a new tax roll can take
 * the last one's place, once they say it's the whole roll.
 */
export function RecordsUpload() {
  const [county, setCounty] = useState('Midland');
  const [kind, setKind] = useState<RecordKind>('tax_delinquent');
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<{ name: string; text: string } | null>(null);
  const [sent, setSent] = useState<{ done: number; of: number } | null>(null);
  const [result, setResult] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Array<{ county: string; kind: string; count: number }>>([]);
  const [due, setDue] = useState<RecordsDue | null>(null);
  const load = useCallback(() => {
    sellersAPI.recordCounts().then(setCounts).catch(() => undefined);
    sellersAPI.recordsDue().then(setDue).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const busy = sent !== null;
  const send = async () => {
    setError(null);
    setResult(null);
    const file = readRecordFile(picked?.text ?? text, kind);
    if (!file.rows.length) {
      setError("No rows were found. Check that the file has a heading row with an address, an owner or a case number column.");
      return;
    }
    setSent({ done: 0, of: file.rows.length });
    try {
      const uploadId = await sellersAPI.startUpload({ county, kind, rows: file.rows.length });
      let added = 0;
      let already = 0;
      const unmatched: UnplacedRecord[] = [];
      for (let offset = 0; offset < file.rows.length; offset += STEP) {
        const r = await sellersAPI.uploadRows({ uploadId, offset, rows: file.rows.slice(offset, offset + STEP) });
        added += r.added;
        already += r.already;
        unmatched.push(...r.unmatched);
        setSent({ done: Math.min(offset + STEP, file.rows.length), of: file.rows.length });
      }
      const end = await sellersAPI.finishUpload(uploadId);
      setResult({ uploadId, county, kind, file, added, already, unmatched, ...end });
      setPicked(null);
      setText('');
      load();
    } catch (err) {
      setError(`The upload stopped: ${errorText(err)}. Send the same file again; nothing is added twice.`);
    } finally {
      setSent(null);
    }
  };

  const field = 'bg-[#181818] border border-[#333] rounded px-2 min-h-[44px] text-base md:text-sm text-white';
  return (
    <>
      {due && <Due due={due} />}
      <section className="border border-[#2A2A2A] rounded p-4 space-y-3" aria-label="Upload records">
        <span className="block text-sm font-medium text-white">Court and tax records</span>
        <span className="block text-xs text-gray-500">
          Pick the file the county office sent, or paste a list. The columns are found by their headings: address, owner or decedent, executor, date filed,
          case or account number, amount owed. A row with no address is matched by the owner's name.
        </span>
        <div className="flex flex-wrap gap-2">
          <select aria-label="County" value={county} disabled={busy} onChange={(e) => setCounty(e.target.value)} className={field}>
            {COUNTY_NAMES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <select aria-label="Kind of record" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as RecordKind)} className={field}>
            {RECORD_KINDS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <label className={`${secondary} min-h-[44px] cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-[#336699]`}>
            Pick a file
            <input
              type="file"
              accept=".csv,.txt,.xlsx,.xls,text/csv,text/plain"
              className="sr-only"
              aria-label="Records file"
              disabled={busy}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setError(null);
                setResult(null);
                try {
                  setPicked({ name: file.name, text: /\.xlsx?$/i.test(file.name) ? await sheetText(file) : await file.text() });
                } catch {
                  setError(`${file.name} couldn't be opened. Save it as a CSV and pick that.`);
                }
              }}
            />
          </label>
        </div>
        {picked ? (
          <p className="text-sm text-gray-200" data-testid="records-picked">
            {picked.name}
            {!busy && (
              <button type="button" className="ml-3 min-h-[44px] text-[#7fb2e5] underline underline-offset-2" onClick={() => setPicked(null)}>
                Remove
              </button>
            )}
          </p>
        ) : (
          <textarea
            aria-label="Records"
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            rows={6}
            placeholder={'Cause Number,Decedent,Executor,Date Filed\n2026-123,John A Smith,Ann Smith,5/8/2026'}
            className="w-full bg-[#181818] border border-[#333] rounded px-2 py-1.5 text-white font-mono text-base md:text-xs"
          />
        )}
        <button type="button" className={`${primary} min-h-[44px]`} disabled={busy || !(picked?.text ?? text).trim()} onClick={send}>
          {sent ? `Matching ${n(sent.done)} of ${n(sent.of)}…` : 'Add to the lists'}
        </button>
        {error && (
          <p className="text-sm text-red-300" role="alert">
            {error}
          </p>
        )}
        {result && <Result key={result.uploadId} result={result} onReplaced={load} />}
        {counts.length > 0 && (
          <p className="text-xs text-gray-500" data-testid="records-counts">
            On file: {counts.map((c) => `${countyName(c.county)} ${kindName(c.kind)} ${c.count > 5000 ? '5,000+' : n(c.count)}`).join(' · ')}
          </p>
        )}
      </section>
    </>
  );
}

/** What it's time to ask the county for. Says nothing when nothing is due. */
function Due({ due }: { due: RecordsDue }) {
  const late = due.records.filter((r) => r.due);
  if (!late.length && !due.auction.due) return null;
  return (
    <section className="border border-amber-400/40 rounded p-4 space-y-2" aria-label="Records due" data-testid="records-due">
      <span className="block text-sm font-medium text-amber-300">Time to get new records</span>
      <ul className="text-sm text-gray-300 space-y-1">
        {due.auction.due && (
          <li>
            Homes posted for the {saleLabel(due.auction.saleDate)} foreclosure sale: none added yet.{' '}
            <Link to="/ops?tab=sources&source=auction" className="inline-block py-1 text-[#7fb2e5] underline underline-offset-2">
              Add them in Auction
            </Link>
          </li>
        )}
        {late.map((r) => (
          <li key={`${r.county}-${r.kind}`}>
            {countyName(r.county)} {kindName(r.kind).toLowerCase()}: {r.last ? `last uploaded ${day(r.last)}` : 'never uploaded'}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Result({ result, onReplaced }: { result: Done; onReplaced: () => void }) {
  const { file, added, already, unmatched } = result;
  const parts = [
    `${n(added)} added`,
    already ? `${n(already)} already in` : '',
    file.paid ? `${n(file.paid)} owe nothing` : '',
    unmatched.length ? `${n(unmatched.length)} not matched to a property` : '',
    file.empty ? `${n(file.empty)} with no address, owner or number` : '',
  ].filter(Boolean);
  return (
    <div className="text-sm text-gray-300 space-y-3">
      <p role="status" data-testid="records-result">
        Read {n(file.read)} row{file.read === 1 ? '' : 's'}: {parts.join(', ')}. The wholesale lists pick these up in a few minutes.
      </p>
      {result.missing > 0 && <Replace result={result} onReplaced={onReplaced} />}
      {unmatched.length > 0 && <Unplaced result={result} />}
    </div>
  );
}

/** The accounts the last roll had and this one doesn't: paid, or a file that isn't the whole roll. */
function Replace({ result, onReplaced }: { result: Done; onReplaced: () => void }) {
  const [state, setState] = useState<'ask' | 'busy' | 'removed' | 'kept'>('ask');
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { missing, partial } = result;
  const accounts = `${missing >= 8000 ? 'At least ' : ''}${n(missing)} ${missing === 1 ? 'record' : 'records'}`;
  if (state === 'removed') return <p role="status">{accounts} from the last roll are coming off the list.</p>;
  if (state === 'kept') return <p role="status">The {n(missing)} from the last roll stay on the list.</p>;
  const replace = async () => {
    setState('busy');
    setError(null);
    try {
      await sellersAPI.replaceRoll(result.uploadId, partial ? true : undefined);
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
        {accounts} from before {missing === 1 ? "isn't" : "aren't"} on this roll. If this is the whole roll, they have paid and should come off the list.
      </p>
      {partial && (
        <label className="flex items-start gap-2 text-amber-300">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-1 w-5 h-5" />
          That is more than half of the list, so this file may be only part of the roll. I checked: it is the whole roll.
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
function Unplaced({ result }: { result: Done }) {
  const [picks, setPicks] = useState<Record<number, string[]>>({});
  const [placed, setPlaced] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const left = result.unmatched.filter((u) => !placed.includes(u.line));
  const asking = left.filter((u) => u.candidates.length).slice(0, SHOWN);
  const none = left.filter((u) => !u.candidates.length);
  const chosen = asking.filter((u) => picks[u.line]?.length);
  const toggle = (line: number, id: string) =>
    setPicks((p) => ({ ...p, [line]: p[line]?.includes(id) ? p[line].filter((x) => x !== id) : [...(p[line] ?? []), id] }));
  const place = async () => {
    setBusy(true);
    setError(null);
    try {
      await sellersAPI.placeRecords({ county: result.county, kind: result.kind, uploadId: result.uploadId, picks: chosen.map((u) => ({ row: u.row, parcelIds: picks[u.line] })) });
      setPlaced((p) => [...p, ...chosen.map((u) => u.line)]);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  if (!left.length) return <p role="status">Every row is matched.</p>;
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
          <p className="p-3 text-white">Which property is it? Tap every one that fits. Leave a row alone if none do.</p>
          <ul className="border-t border-[#2A2A2A] divide-y divide-[#2A2A2A]">
            {asking.map((u) => (
              <li key={u.line} className="p-3 space-y-2">
                <span className="block">
                  Line {u.line}: {u.text}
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
          <p>Not found on the appraisal roll:</p>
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
        Download the {n(left.length)} not matched
      </button>
    </div>
  );
}
