import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { sellersAPI } from '../../lib/api';
import { LISTS, toCsv, type ListKey } from '../../../convex/lib/signals';
import { Dialog, secondary } from './ui';

interface SellerHome {
  parcelId: string;
  address: string;
  owner: string;
  owner2?: string;
  mailing: { address?: string; city?: string; state?: string; zip?: string };
  lists: ListKey[];
  score: number;
  codeCases: number;
  seriousCases: number;
  lastSignalAt?: string;
  marketValueCents?: number;
  deedDate?: string;
}

interface Sellers {
  homes: SellerHome[];
  more: boolean;
  counts: Record<string, number>;
  stacked: number;
  total: number;
  lists: Array<{ key: ListKey; label: string; weight: number }>;
  county?: string;
  counties?: string[];
}

/** The counties whose homes are scored, as the switch names them. */
export const SELLER_COUNTY_LABELS: Record<string, string> = { Midland: 'Midland', Ector: 'Odessa (Ector)' };

type CitySource = { syncedAt: string; fetched: number; error?: string };

interface HomeDetail {
  address: string;
  owner: string;
  lists: ListKey[];
  score: number;
  signals: Array<{ kind: string; detail: string; status?: string; caseNumber?: string; date: string }>;
  foreclosures: Array<{ saleDate: string; status: string; kind: string }>;
  roll?: { homestead?: boolean; over65?: boolean; homesteadDroppedAt?: string; returnedMail?: boolean; deedDate?: string };
}

const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'server error');
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const dollars = (cents?: number) => (cents ? `$${Math.round(cents / 100).toLocaleString()}` : '');
const year = (date?: string) => (date ? date.slice(0, 4) : '');
const outOfState = (h: SellerHome) => Boolean(h.mailing.state && !['TX', 'TEXAS'].includes(h.mailing.state.toUpperCase()));
const label = (key: string) => LISTS[key as ListKey]?.label ?? key;

/** Research CSV. Includes all matching properties, including those flagged for pre-foreclosure. */
export function sellersCsv(homes: SellerHome[]): string {
  return toCsv(
    [
      'Property address',
      'Owner',
      'Owner 2',
      'Mailing address',
      'Mailing city',
      'Mailing state',
      'Mailing zip',
      'Lists',
      'Score',
      'Code cases',
      'Last record',
      'Market value',
      'Owned since',
    ],
    homes.map((h) => [
      h.address,
      h.owner,
      h.owner2,
      h.mailing.address,
      h.mailing.city,
      h.mailing.state,
      h.mailing.zip,
      h.lists.map(label).join('; '),
      h.score,
      h.codeCases,
      h.lastSignalAt?.slice(0, 10),
      h.marketValueCents ? Math.round(h.marketValueCents / 100) : '',
      h.deedDate,
    ])
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** One home's lists and the records behind them. */
function HomeDialog({ parcelId, onClose }: { parcelId: string; onClose: () => void }) {
  const [home, setHome] = useState<HomeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    sellersAPI
      .home(parcelId)
      .then((result: HomeDetail | null) => {
        if (result) setHome(result);
        else setError('This property is no longer on the roll.');
      })
      .catch((err) => setError(errorText(err)));
  }, [parcelId]);
  return (
    <Dialog title={home ? home.address : error ? 'Property records' : 'Loading…'} onClose={onClose} wide>
      {error && <p className="text-sm text-red-300">{error}</p>}
      {home && (
        <div className="space-y-3" data-testid="seller-home">
          <p className="text-sm text-gray-300">
            {home.owner} · score {home.score}
          </p>
          <p className="flex flex-wrap gap-1">
            {home.lists.map((l) => (
              <span key={l} className="text-xs px-2 py-0.5 rounded-full border border-[#336699]/60 bg-[#336699]/15 text-[#cfe2f5]">
                {label(l)}
              </span>
            ))}
          </p>
          {home.roll && (
            <p className="text-xs text-gray-400" data-testid="seller-roll">
              {[
                home.roll.homestead === true
                  ? home.roll.over65
                    ? 'Over-65 homestead'
                    : 'Homestead: the owner lives here'
                  : home.roll.homestead === false
                    ? 'No homestead'
                    : '',
                home.roll.homesteadDroppedAt ? `homestead dropped ${day(home.roll.homesteadDroppedAt)}` : '',
                home.roll.returnedMail ? "the district's mail came back" : '',
                home.roll.deedDate ? `owned since ${year(home.roll.deedDate)}` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          {home.lists.includes('pre_foreclosure') && <p className="text-sm text-amber-200">Research only. Do not contact this owner.</p>}
          {home.foreclosures.length > 0 && (
            <p className="text-sm text-amber-200/90">
              {home.foreclosures.map((f) => `Courthouse auction ${f.saleDate}: ${f.status.replace(/_/g, ' ')}`).join(' · ')}
            </p>
          )}
          {home.signals.length === 0 ? (
            <p className="text-sm text-gray-500">No records: it's on the lists for what the appraisal roll says about the owner.</p>
          ) : (
            <ul className="divide-y divide-[#2A2A2A]">
              {home.signals.map((s, i) => (
                <li key={i} className="py-2 text-sm">
                  <span className="text-white">{s.detail}</span>
                  <span className="text-gray-500">
                    {' '}
                    · {day(s.date)}
                    {s.status ? ` · ${s.status}` : ''}
                    {s.caseNumber ? ` · ${s.caseNumber}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  );
}

/**
 * Staff can intersect the seller records in either county without creating
 * contacts. The research export includes all pages of property records.
 */
export function SellersCard({ onPreview }: { onPreview?: (county: string, picked: ListKey[], minLists: number) => void }) {
  const [county, setCounty] = useState('Midland');
  const [picked, setPicked] = useState<ListKey[]>([]);
  const [minLists, setMinLists] = useState(1);
  const [data, setData] = useState<Sellers | null>(null);
  const [source, setSource] = useState<CitySource | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [exported, setExported] = useState<number | null>(null);

  // City records cover Midland only. County totals come from the filtered query's county summary.
  useEffect(() => {
    sellersAPI
      .status()
      .then((s: { source: CitySource | null }) => setSource(s.source))
      .catch(() => setSource(null));
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setNote(null);
    setLoadError(null);
    sellersAPI
      .sellers({ lists: picked, minLists, limit: 200, county })
      .then(
        (d: Sellers) => {
          if (live) setData(d);
        },
        (err: unknown) => {
          if (live) setLoadError(errorText(err));
        }
      )
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [picked, minLists, county, retry]);

  const toggle = (key: ListKey) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));

  /** Every home matching the filters, not just the 200 on screen, a page at a time. */
  const exportAll = async () => {
    setExported(0);
    setNote(null);
    try {
      const homes: SellerHome[] = [];
      let cursor: string | null = null;
      for (;;) {
        const page: { page: SellerHome[]; isDone: boolean; continueCursor: string } = await sellersAPI.exportPage({ lists: picked, minLists, cursor, county });
        homes.push(...page.page);
        setExported(homes.length);
        if (page.isDone) break;
        cursor = page.continueCursor;
      }
      download(`${county.toLowerCase()}-sellers-${new Date().toISOString().slice(0, 10)}.csv`, sellersCsv(homes));
      setNote(`Exported ${homes.length.toLocaleString()} home${homes.length === 1 ? '' : 's'}.`);
    } catch (err) {
      setNote(`The export stopped: ${errorText(err)}`);
    } finally {
      setExported(null);
    }
  };

  const s = county === 'Midland' ? source : null;
  return (
    <section className="space-y-4" aria-label="Motivated sellers">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="County">
          {(data?.counties ?? Object.keys(SELLER_COUNTY_LABELS)).map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={county === c}
              disabled={exported !== null}
              onClick={() => {
                if (county === c) return;
                setCounty(c);
                setData(null);
              }}
              className={`text-sm px-3 rounded border min-h-[44px] ${county === c ? 'border-[#336699] bg-[#336699]/20 text-white' : 'border-[#333] text-gray-300'}`}
            >
              {SELLER_COUNTY_LABELS[c] ?? c}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={secondary}
          disabled={loading || !!loadError || (!data?.homes.length && !data?.more) || exported !== null}
          onClick={exportAll}
        >
          <Download className="w-4 h-4" />
          {exported === null ? 'Export CSV' : `Exporting… ${exported.toLocaleString()}`}
        </button>
      </div>
      {data && (
        <p className="text-xs text-gray-400" data-testid="sellers-status">
          {s && `City records read ${day(s.syncedAt)} · ${s.fetched.toLocaleString()} records${s.error ? ` · failed: ${s.error}` : ''} · `}
          {data.total.toLocaleString()} homes on a list, {data.stacked.toLocaleString()} on 2 or more
        </p>
      )}
      {note && (
        <p className="text-xs text-gray-300" role="status">
          {note}
        </p>
      )}

      <p className="text-sm text-gray-300">Homes must match every selected list. The minimum counts all lists a home appears on.</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Lists">
        {(data?.lists ?? []).map((l) => (
          <button
            key={l.key}
            type="button"
            aria-pressed={picked.includes(l.key)}
            disabled={exported !== null}
            onClick={() => toggle(l.key)}
            className={`text-sm px-3 py-1.5 rounded-full border min-h-[36px] ${
              picked.includes(l.key) ? 'border-[#336699] bg-[#336699] text-white' : 'border-[#333] text-gray-300'
            }`}
          >
            {l.label} <span className="opacity-70">({(data?.counts[l.key] ?? 0).toLocaleString()})</span>
          </button>
        ))}
      </div>
      <div className="flex items-center gap-4 flex-wrap">
        <label className="flex items-center gap-2 text-sm text-gray-300">
          On at least
          <select
            aria-label="Minimum lists"
            disabled={exported !== null}
            value={minLists}
            onChange={(e) => setMinLists(Number(e.target.value))}
            className="bg-[#181818] border border-[#333] rounded px-2 py-1.5 text-sm text-white"
          >
            {Array.from({ length: Object.keys(LISTS).length }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          list{minLists === 1 ? '' : 's'}
        </label>
        {(picked.length > 0 || minLists > 1) && (
          <button
            type="button"
            className="text-sm text-[#7fb0e0] hover:text-white"
            disabled={exported !== null}
            onClick={() => {
              setPicked([]);
              setMinLists(1);
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {onPreview && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="min-h-[44px] bg-[#336699] hover:bg-[#2a5580] text-sm text-white px-4 disabled:opacity-50"
            onClick={() => onPreview(county, picked, minLists)}
            disabled={picked.includes('pre_foreclosure') || loading || !!loadError}
          >
            Preview Likely to sell
          </button>
          <p className="text-sm text-gray-400 max-w-xl">
            {picked.includes('pre_foreclosure')
              ? 'Remove Pre-foreclosure to preview an Outreach list. Those records are for research only.'
              : 'Only eligible owners whose highest-scoring home matches these filters can enter the list. Homes posted for foreclosure are excluded.'}
          </p>
        </div>
      )}

      {loadError ? (
        <p role="alert" className="text-sm text-red-300">
          Couldn’t load the lists. {loadError}{' '}
          <button type="button" className="underline" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </button>
        </p>
      ) : loading || data === null ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : data.homes.length === 0 ? (
        <p className="text-sm text-gray-400">{data.more ? 'No matches in the preview. Export CSV checks every home.' : 'No homes match these filters.'}</p>
      ) : (
        <>
          <p className="text-xs text-gray-400" data-testid="sellers-count">
            {data.homes.length.toLocaleString()} home{data.homes.length === 1 ? '' : 's'}, highest score first.{' '}
            {data.more && 'Export CSV includes every matching home.'}
          </p>
          <ul className="divide-y divide-[#2A2A2A] border border-[#2A2A2A] rounded" data-testid="sellers">
            {data.homes.map((h) => (
              <li key={h.parcelId}>
                <button type="button" onClick={() => setOpen(h.parcelId)} className="w-full text-left px-3 py-3 [@media(hover:hover)]:hover:bg-[#181818]">
                  <span className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm text-white">{h.address}</span>
                    {h.lists.includes('pre_foreclosure') && <span className="text-xs text-amber-200">Research only · Do not contact</span>}
                    <span className="text-xs text-gray-400">score {h.score}</span>
                  </span>
                  <span className="block text-xs text-gray-400 mt-0.5">
                    {h.owner}
                    {h.mailing.address
                      ? ` · mail to ${h.mailing.address}${h.mailing.city ? `, ${h.mailing.city}` : ''}${h.mailing.state ? ` ${h.mailing.state}` : ''}`
                      : ''}
                    {outOfState(h) ? ' · out of state' : ''}
                  </span>
                  <span className="flex flex-wrap gap-1 mt-1.5">
                    {h.lists.map((l) => (
                      <span key={l} className="text-[11px] px-1.5 py-0.5 rounded border border-[#333] text-gray-300">
                        {label(l)}
                      </span>
                    ))}
                  </span>
                  <span className="block text-xs text-gray-500 mt-1">
                    {[
                      h.codeCases ? `${h.codeCases} code case${h.codeCases === 1 ? '' : 's'}` : '',
                      h.lastSignalAt ? `last record ${day(h.lastSignalAt)}` : '',
                      dollars(h.marketValueCents) && `worth ${dollars(h.marketValueCents)}`,
                      h.deedDate ? `owned since ${year(h.deedDate)}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {open && <HomeDialog parcelId={open} onClose={() => setOpen(null)} />}
    </section>
  );
}
