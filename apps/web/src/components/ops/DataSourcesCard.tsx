import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { isStaff } from '../../lib/roles';
import { permitsAPI, sellersAPI } from '../../lib/api';
import { AuctionCard } from './AuctionCard';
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

/** The letters asking the county offices for foreclosure, lis pendens, probate, divorce and tax-delinquent records. */
const RECORDS_REQUESTS = 'https://claude.ai/artifact/5474qEqQ25TmXB2y2WPrar';

const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'server error');
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

type Owners = { syncedAt: string; fetched: number; lastAppliedAt?: string; error?: string } | null | undefined;

type Signals = { source: { syncedAt: string; fetched: number; added: number; updated: number; error?: string } | null; stacked: number; total: number };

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

      <RecordsUpload />

      <section className="border border-dashed border-[#333] rounded p-4" aria-label="By hand">
        <span className="block text-sm font-medium text-white">By hand</span>
        <span className="block text-xs text-gray-500 mt-0.5">
          Use Auction above to record courthouse sales. Tax-delinquent, probate, lis pendens, divorce and eviction lists go in the upload above.
        </span>
        <a
          href={RECORDS_REQUESTS}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block mt-2 text-sm text-[#7fb2e5] underline underline-offset-2"
        >
          Records request letters to the county
        </a>
        <span className="block text-xs text-gray-500 mt-0.5">Fill them in and send them; the files the offices send back are what the upload takes.</span>
      </section>

      {note && (
        <p className="text-xs text-gray-300" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
