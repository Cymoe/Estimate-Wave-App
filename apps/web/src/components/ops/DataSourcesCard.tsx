import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { isStaff } from '../../lib/roles';
import { permitsAPI, recordsAPI, sellersAPI, type OfficeAsks, type RecordFileRow } from '../../lib/api';
import { AskOffices } from './AskOffices';
import { AuctionCard } from './AuctionCard';
import { McadSyncCard } from './McadSyncCard';
import { RecordsInbox } from './RecordsInbox';
import { RecordsUpload } from './RecordsUpload';
import { secondary } from './ui';

const SOURCES = '/ops?tab=sources';
const AUCTION = '/ops?tab=sources&source=auction';

/** The former Real estate screen opened on Sellers by default. */
export function LegacyRealEstateRedirect() {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  return <Navigate replace to={tab === 'auction' ? AUCTION : tab === 'sources' ? SOURCES : '/outreach?sellers=1'} />;
}

export function DataSourcesCard() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const auction = params.get('source') === 'auction';
  if (!isStaff(user)) return <p>The Ops page is only for Webb Leads staff.</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <nav className="inline-flex rounded border border-[#333] overflow-hidden" aria-label="Data sources">
          {([['Sources', SOURCES, !auction], ['Auction', AUCTION, auction]] as const).map(([label, to, selected]) => (
            <Link
              key={to}
              to={to}
              aria-current={selected ? 'page' : undefined}
              className={`px-4 py-2 text-sm ${selected ? 'bg-[#336699] text-white' : 'text-gray-300 [@media(hover:hover)]:hover:bg-[#222]'}`}
            >
              {label}
            </Link>
          ))}
        </nav>
        <span className="flex flex-wrap gap-x-4">
          <Link to="/outreach?sellers=1&view=wholesale" className="inline-flex items-center min-h-[44px] text-sm text-[#7fb2e5] underline underline-offset-2">
            Wholesale lists
          </Link>
          <Link to="/outreach?sellers=1" className="inline-flex items-center min-h-[44px] text-sm text-[#7fb2e5] underline underline-offset-2">
            View sellers in Outreach
          </Link>
        </span>
      </div>
      {auction ? <AuctionCard /> : <SourcesCard />}
    </div>
  );
}

const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'server error');
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

type Owners = { syncedAt: string; fetched: number; lastAppliedAt?: string; error?: string } | null | undefined;

type Signals = { source: { syncedAt: string; fetched: number; added: number; updated: number; error?: string } | null; stacked: number; total: number };

/** County records: lists that came in, asking for more, and adding one by hand. Looks again while the app is working on a list. */
function CountyRecords() {
  const [files, setFiles] = useState<RecordFileRow[]>([]);
  const [asks, setAsks] = useState<OfficeAsks | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Goes up when a list is saved or changed, so the counts and what's due are read again.
  const [version, setVersion] = useState(0);
  const load = useCallback(async () => {
    try {
      const [f, a] = await Promise.all([recordsAPI.files(), recordsAPI.offices()]);
      setFiles(f);
      setAsks(a);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const working = files.some((f) => f.status === 'checking' || f.status === 'saving');
  const wasWorking = useRef(false);
  useEffect(() => {
    if (wasWorking.current && !working) setVersion((v) => v + 1);
    wasWorking.current = working;
    const timer = setInterval(load, working ? 2500 : 60_000);
    return () => clearInterval(timer);
  }, [working, load]);
  const changed = useCallback(() => {
    load();
    setVersion((v) => v + 1);
  }, [load]);
  return (
    <>
      {error && (
        <p className="text-sm text-red-300" role="alert">
          The county lists couldn't be read: {error}
        </p>
      )}
      <McadSyncCard onChange={changed} />
      <RecordsInbox files={files} onChange={changed} />
      {asks && <AskOffices asks={asks} onChange={changed} />}
      <RecordsUpload version={version} onAdded={changed} />
    </>
  );
}

/** The appraisal roll and the city's records behind the lists: when each was read, and a button to read it now. */
function SourcesCard() {
  const [owners, setOwners] = useState<Owners>(undefined);
  const [signals, setSignals] = useState<Signals | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, s] = await Promise.all([permitsAPI.status(), sellersAPI.status()]);
      setOwners(p.owners ?? null);
      setSignals(s);
    } catch (err) {
      setNote(`The sources couldn't be read: ${errorText(err)}`);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (which: 'owners' | 'records') => {
    setBusy(which);
    setNote(null);
    try {
      if (which === 'owners') {
        const r: { fetched: number; added: number; updated: number; error?: string } = await permitsAPI.syncOwners();
        setNote(r.error ? `The city's service failed: ${r.error}` : `Read ${r.fetched.toLocaleString()} homes: ${r.added} new, ${r.updated} changed.`);
      } else {
        const r: { full?: boolean } = await sellersAPI.syncNow();
        setNote(`Reading the city's records${r.full ? ' (all of them, the first time: a few minutes)' : ''}. The lists update as it goes.`);
      }
      await load();
    } catch (err) {
      setNote(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const s = signals?.source;
  const row = 'border border-[#2A2A2A] rounded p-4 flex flex-wrap items-center justify-between gap-3';
  return (
    <div className="space-y-4">
      <CountyRecords />
      <section className={row} aria-label="Appraisal roll">
        <span className="min-w-0">
          <span className="block text-sm font-medium text-white">Owners · Midland appraisal roll</span>
          <span className="block text-xs text-gray-500 mt-0.5" data-testid="source-owners">
            {owners === undefined
              ? 'Loading…'
              : owners
                ? `${owners.fetched.toLocaleString()} homes${owners.lastAppliedAt ? ` · newest deed ${new Date(`${owners.lastAppliedAt}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}` : ''} · read ${day(owners.syncedAt)}${owners.error ? ` · failed: ${owners.error}` : ''}`
                : 'Not read yet. The deploy and a weekly job read it.'}
          </span>
          <span className="block text-xs text-gray-500">Owner, mailing address, value and deed date for every home. Updated weekly.</span>
        </span>
        <button type="button" className={secondary} disabled={busy !== null} onClick={() => run('owners')}>
          {busy === 'owners' ? 'Reading…' : 'Sync owners'}
        </button>
      </section>

      <section className={row} aria-label="City records">
        <span className="min-w-0">
          <span className="block text-sm font-medium text-white">City records · code violations, dilapidated, demolition, stalled permits</span>
          <span className="block text-xs text-gray-500 mt-0.5" data-testid="source-records">
            {!signals
              ? 'Loading…'
              : s
                ? `${s.fetched.toLocaleString()} records read ${day(s.syncedAt)}${s.error ? ` · failed: ${s.error}` : ''} · ${signals.total.toLocaleString()} homes on a list, ${signals.stacked.toLocaleString()} on 2 or more`
                : 'Not read yet. The deploy and a daily job read them.'}
          </span>
          <span className="block text-xs text-gray-500">From the City of Midland's public map layers. Daily.</span>
        </span>
        <button type="button" className={secondary} disabled={busy !== null} onClick={() => run('records')}>
          {busy === 'records' ? 'Starting…' : 'Sync records'}
        </button>
      </section>

      {note && (
        <p className="text-xs text-gray-300" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
