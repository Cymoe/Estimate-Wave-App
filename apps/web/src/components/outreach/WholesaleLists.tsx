import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { saleLabel } from '../../../convex/lib/foreclosures';
import type { WholesaleKey } from '../../../convex/lib/wholesale';
import { foreclosuresAPI, sellersAPI, type PostedHome, type WholesaleCounts } from '../../lib/api';
import { tidyCase } from '../../../convex/lib/addressCase';
import { shortMoney } from '../../../convex/lib/outreach';

const COUNTIES: Array<[string, string]> = [
  ['Midland', 'Midland'],
  ['Ector', 'Odessa (Ector)'],
];
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'server error');

/** The lists to buy houses and lots from, one tap each: how many owners are on it and how new its records are. */
export function WholesaleLists({ onPick }: { onPick?: (county: string, list: { key: WholesaleKey; label: string; blurb: string }) => void }) {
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

  return (
    <div className="space-y-6">
      <section className="space-y-3" aria-label="Wholesale lists">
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
        {error && (
          <p className="text-sm text-red-300" role="alert">
            The lists couldn't be read: {error}
          </p>
        )}
        {!onPick && <p className="text-sm text-amber-300">Switch to a company with Outreach turned on to open these lists.</p>}
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-busy={!counts && !error}>
          {!counts && !error && Array.from({ length: 7 }, (_, i) => <li key={i} className="h-[116px] border border-[#2A2A2A] rounded bg-[#161616] animate-pulse" />)}
          {counts?.lists.map((l) => (
            <li key={l.key} className="flex">
              {l.empty ? (
                <div className="w-full border border-dashed border-[#333] rounded p-4 space-y-1" data-testid={`wholesale-${l.key}`}>
                  <p className="text-sm font-medium text-gray-300">{l.label}</p>
                  <p className="text-xs text-gray-500">{l.blurb}</p>
                  <p className="text-xs text-gray-400">
                    No records yet.{' '}
                    <Link to="/ops?tab=sources" className="inline-block py-1 text-[#7fb0e0] underline underline-offset-2">
                      Upload the county's file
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
                    <span className="text-lg font-semibold text-white tabular-nums">{l.count.toLocaleString('en-US')}</span>
                  </span>
                  <span className="block text-xs text-gray-400">{l.blurb}</span>
                  <span className="block text-xs text-gray-500">{l.newest ? `Newest record ${day(l.newest)}` : l.key === 'best' ? 'From all the lists here' : 'From the appraisal roll, read weekly'}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
        <p className="text-xs text-gray-500">
          Houses, vacant lots and company-owned rentals. New records show here once the owners are counted again, a few minutes after an upload
          {counts?.countedAt ? ` (last counted ${day(counts.countedAt)})` : ''}. In Texas, tell the owner and your buyer in writing that you are selling a contract, not
          the property.
        </p>
      </section>
      <PostedHomes />
    </div>
  );
}

/** Midland homes posted for the coming sales. There is nothing here to call, mail or save: these owners are not contacted. */
function PostedHomes() {
  const [homes, setHomes] = useState<PostedHome[] | null>(null);
  const [nextSale, setNextSale] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    foreclosuresAPI
      .upcoming()
      .then((r) => {
        setHomes(r.homes);
        setNextSale(r.nextSale);
      })
      .catch((err) => setError(errorText(err)));
  }, []);
  return (
    <section className="border border-[#2A2A2A] rounded" aria-label="Pre-foreclosure" data-testid="posted-homes">
      <div className="p-4 space-y-1">
        <h2 className="text-base font-semibold text-white">Pre-foreclosure · Midland</h2>
        <p className="text-sm text-amber-300">Do not contact these owners. To look at only, until an attorney clears it.</p>
      </div>
      {error && (
        <p className="px-4 pb-4 text-sm text-red-300" role="alert">
          The homes couldn't be read: {error}
        </p>
      )}
      {homes?.length === 0 && (
        <p className="px-4 pb-4 text-sm text-gray-400">
          No homes added for the {saleLabel(nextSale)} sale yet.{' '}
          <Link to="/ops?tab=sources&source=auction" className="inline-block py-1 text-[#7fb0e0] underline underline-offset-2">
            Add them in Auction
          </Link>
        </p>
      )}
      {homes && homes.length > 0 && (
        <ul className="border-t border-[#2A2A2A] divide-y divide-[#2A2A2A]">
          {homes.map((h) => (
            <li key={h.id} className="px-4 py-3 flex items-start justify-between gap-4">
              <span className="min-w-0">
                <span className="block text-sm text-white">{tidyCase(h.address)}</span>
                <span className="block text-xs text-gray-500">
                  {[h.owner ?? 'Not on the appraisal roll', h.kind === 'tax' ? 'Tax sale' : 'Mortgage', h.marketValueCents ? shortMoney(h.marketValueCents) : ''].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-sm text-gray-200">{h.daysLeft === 0 ? 'Sale today' : `${h.daysLeft} day${h.daysLeft === 1 ? '' : 's'} left`}</span>
                <span className="block text-xs text-gray-500">{saleLabel(h.saleDate)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
