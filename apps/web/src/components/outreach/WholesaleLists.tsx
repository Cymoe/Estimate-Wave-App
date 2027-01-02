import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { saleLabel } from '../../../convex/lib/foreclosures';
import type { WholesaleKey } from '../../../convex/lib/wholesale';
import { sellersAPI, type WholesaleCounts } from '../../lib/api';

const COUNTIES: Array<[string, string]> = [
  ['Midland', 'Midland'],
  ['Ector', 'Odessa (Ector)'],
];
/** Lists a city keeps the records for, not the county. */
const CITY: ReadonlySet<WholesaleKey> = new Set(['fire', 'rundown']);
const day = (iso: string, month: 'short' | 'long' = 'short') => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month, day: 'numeric', year: 'numeric' });
const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'server error');

/** The lists to buy houses and lots from, one tap each: how many owners are on it and how new its records are. */
export function WholesaleLists({ onPick, heading, children }: {
  onPick?: (county: string, list: { key: WholesaleKey; label: string; blurb: string }) => void;
  /** The page's title, beside the county. */
  heading?: ReactNode;
  /** Other ways to find owners, under the lists. */
  children?: ReactNode;
}) {
  const [county, setCounty] = useState('Midland');
  const [counts, setCounts] = useState<WholesaleCounts | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setCounts(null);
    setError(null);
    sellersAPI
      .wholesaleLists(county)
      .then((c) => current && setCounts(c))
      .catch((err) => current && setError(errorText(err)));
    return () => {
      current = false;
    };
  }, [county]);

  // In the real estate account this is the front page: the best list first, and the ones still to ask for at the end.
  const lists = counts && (heading ? [...counts.lists].sort((a, b) => Number(a.empty) - Number(b.empty) || Number(b.key === 'best') - Number(a.key === 'best')) : counts.lists);
  const chip = heading ? 'inline-block mt-1 rounded px-2 py-1 bg-[#336699]/20 text-xs font-medium text-[#7fb0e0]' : 'block text-xs text-gray-500';

  return (
    <section className={heading ? 'space-y-4' : 'space-y-3'} aria-label="Wholesale lists">
      <div className="flex flex-wrap items-center justify-between gap-3">
      {heading}
      <div className="inline-flex rounded border border-[#333] overflow-hidden" role="group" aria-label="County">
        {COUNTIES.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={county === value}
            onClick={() => setCounty(value)}
            className={`px-4 min-h-[44px] text-sm ${county === value ? 'bg-[#336699] text-white' : 'text-gray-300 [@media(hover:hover)]:hover:bg-[#222]'}`}
          >
            {label}
          </button>
        ))}
      </div>
      </div>
      {error && (
        <p className="text-sm text-red-300" role="alert">
          The lists couldn't be read: {error}
        </p>
      )}
      {!onPick && <p className="text-sm text-amber-300">Switch to a company with Outreach turned on to open these lists.</p>}
      <ul className={`grid gap-3 sm:grid-cols-2 ${heading ? 'lg:grid-cols-3' : 'xl:grid-cols-3'}`} aria-busy={!counts && !error}>
        {!counts && !error && Array.from({ length: 12 }, (_, i) => <li key={i} className="h-[116px] border border-[#2A2A2A] rounded bg-[#161616] animate-pulse" />)}
        {lists?.map((l) => (
          <li key={l.key} className="flex">
            {l.empty ? (
              <div className="w-full border border-dashed border-[#333] rounded p-4 space-y-1" data-testid={`wholesale-${l.key}`}>
                <p className="text-sm font-medium text-gray-300">{l.label}</p>
                <p className="text-xs text-gray-500">{l.blurb}</p>
                <p className="text-xs text-gray-400">
                  {(!heading || l.key === 'pre_foreclosure') && <>{l.key === 'pre_foreclosure' ? `No homes for ${l.saleDate ? saleLabel(l.saleDate) : 'the next sale'} yet.` : 'No records yet.'}{' '}</>}
                  <Link to={l.key === 'pre_foreclosure' ? '/ops?tab=sources&source=auction' : '/ops?tab=sources'} className={heading ? chip : 'inline-block py-1 text-[#7fb0e0] underline underline-offset-2'}>
                    {l.key === 'pre_foreclosure' ? 'Add them in Auction' : heading ? `Ask the ${CITY.has(l.key) ? 'city' : 'county'} for the list` : `Upload the ${CITY.has(l.key) ? 'city' : 'county'}'s file`}
                  </Link>
                </p>
              </div>
            ) : (
              <button
                type="button"
                data-testid={`wholesale-${l.key}`}
                disabled={!onPick || l.count === 0}
                onClick={() => onPick?.(county, l)}
                className="w-full text-left border border-[#333] rounded p-4 space-y-1 bg-[#161616] enabled:active:bg-[#222] [@media(hover:hover)]:enabled:hover:border-[#336699] disabled:opacity-60"
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className="text-sm font-medium text-white">{l.label}</span>
                  <span className={`${heading ? 'text-2xl' : 'text-lg'} font-semibold text-white tabular-nums`}>{l.count.toLocaleString('en-US')}</span>
                </span>
                <span className="block text-xs text-gray-400">{l.blurb}</span>
                <span className={chip}>{l.saleDate ? `Next sale ${saleLabel(l.saleDate)}` : l.amountsAsOf ? `Amounts as of ${day(l.amountsAsOf, 'long')}` : l.newest && (l.key === 'tax' || l.key === 'tax_land') ? `Loaded ${day(l.newest)}, balance date unknown` : l.newest ? `Newest record ${day(l.newest)}` : l.key === 'best' ? 'From all the lists here' : heading ? 'Updated weekly' : 'From the appraisal roll, read weekly'}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {children}
      <p className="text-xs text-gray-500">
        Houses, vacant lots and company-owned rentals. New records show here once the owners are counted again, a few minutes after an upload
        {counts?.countedAt ? ` (last counted ${day(counts.countedAt)})` : ''}. In Texas, tell the owner and your buyer in writing that you are selling a contract, not
        the property.
      </p>
    </section>
  );
}
