import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { saleLabel } from '../../../convex/lib/foreclosures';
import type { RecordKind } from '../../../convex/lib/signals';
import { recordsAPI, sellersAPI, type RecordsDue } from '../../lib/api';
import { COUNTY_NAMES, RECORD_KINDS, countyName, day, errorText, field, kindName, n } from './records';
import { primary, secondary } from './ui';

/** An old Excel file (.xls) as text: its sheet with the most in it. The app's own reader takes the newer kind. The reader is heavy, so it loads only when one is picked. */
async function oldSheet(file: File): Promise<string> {
  const XLSX = await import('xlsx');
  const book = XLSX.read(await file.arrayBuffer(), { cellDates: false });
  const sheets = book.SheetNames.map((name) => XLSX.utils.sheet_to_csv(book.Sheets[name], { blankrows: false }));
  return sheets.sort((a, b) => b.length - a.length)[0] ?? '';
}

/** A list staff got some other way, picked or pasted: it's checked like one a county office sends (RecordsInbox). */
export function RecordsUpload({ version, onAdded }: { version: number; onAdded: () => void }) {
  const [county, setCounty] = useState('Midland');
  const [kind, setKind] = useState<RecordKind>('tax_delinquent');
  const [cad, setCad] = useState(false);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Array<{ county: string; kind: string; count: number }>>([]);
  const [due, setDue] = useState<RecordsDue | null>(null);
  const load = useCallback(() => {
    sellersAPI.recordCounts().then(setCounts).catch(() => undefined);
    sellersAPI.recordsDue().then(setDue).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
  }, [load, version]);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const old = picked && /\.xls$/i.test(picked.name);
      const file = old ? new Blob([await oldSheet(picked)], { type: 'text/csv' }) : (picked ?? new Blob([text], { type: 'text/csv' }));
      await recordsAPI.add({ file, name: picked?.name ?? 'Pasted list', county, kind, ...(kind === 'tax_delinquent' && county === 'Midland' && cad ? { source: 'cad' as const } : {}) });
      setPicked(null);
      setText('');
      onAdded();
    } catch (err) {
      setError(`The list didn't go up: ${errorText(err)}. Try it again.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {due && <Due due={due} />}
      <section className="border border-[#2A2A2A] rounded p-4 space-y-3" aria-label="Upload records">
        <span className="block text-sm font-medium text-white">Have a list already?</span>
        <span className="block text-xs text-gray-400">Pick the file or paste it. The app checks it first. Nothing is saved until you say so.</span>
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
          {kind === 'tax_delinquent' && county === 'Midland' && (
            <select aria-label="Which taxes" value={cad ? 'cad' : 'county'} disabled={busy} onChange={(e) => setCad(e.target.value === 'cad')} className={field}>
              <option value="county">From the county or anyone else</option>
              <option value="cad">From the appraisal district (city and school)</option>
            </select>
          )}
          <label className={`${secondary} min-h-[44px] cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-[#336699]`}>
            Pick a file
            <input
              type="file"
              accept=".csv,.txt,.xlsx,.xls,text/csv,text/plain"
              className="sr-only"
              aria-label="Records file"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setError(null);
                setPicked(file);
              }}
            />
          </label>
        </div>
        {picked ? (
          <p className="text-sm text-gray-200 break-words" data-testid="records-picked">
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
            rows={3}
            placeholder={'Case Number,Decedent,Date Filed\n2026-123,John A Smith,5/8/2026'}
            className="w-full bg-[#181818] border border-[#333] rounded px-2 py-1.5 text-white font-mono text-base md:text-xs"
          />
        )}
        <button type="button" className={`${primary} min-h-[44px]`} disabled={busy || !(picked || text.trim())} onClick={send}>
          {busy ? 'Sending…' : 'Check this list'}
        </button>
        {error && (
          <p className="text-sm text-red-300" role="alert">
            {error}
          </p>
        )}
        {counts.length > 0 && (
          <p className="text-xs text-gray-500" data-testid="records-counts">
            Saved so far: {counts.map((c) => `${countyName(c.county)} ${kindName(c.kind)} ${c.count > 5000 ? '5,000+' : n(c.count)}`).join(' · ')}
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
