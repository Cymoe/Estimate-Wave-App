import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Search } from 'lucide-react';
import { tidyCase } from '../../../convex/lib/addressCase';
import { saleLabel } from '../../../convex/lib/foreclosures';
import { shortMoney } from '../../../convex/lib/outreach';
import { foreclosuresAPI, type PostedHome } from '../../lib/api';

export const PRE_FORECLOSURE_PATH = '/outreach?sellers=1&view=preforeclosure';
const AUCTION_PATH = '/ops?tab=sources&source=auction';
const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'server error');
const homesText = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'home' : 'homes'}`;

type Posted = { homes: PostedHome[]; nextSale: string };

/** Midland homes posted for the coming foreclosure sales. Read only when asked to (`on`): the server refuses anyone but staff. */
export function usePostedHomes(on = true): { posted: Posted | null; error: string | null } {
  const [posted, setPosted] = useState<Posted | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let current = true;
    const read = async () => {
      try {
        const r = await foreclosuresAPI.upcoming();
        if (current) setPosted(r);
      } catch (err) {
        if (current) setError(errorText(err));
      }
    };
    void read();
    return () => {
      current = false;
    };
  }, [on]);
  return { posted: on ? posted : null, error: on ? error : null };
}

/** The list's row or card among a company's own lists. Not a saved list, so nothing to pin, rename or delete. */
export type PreForeclosureEntry = { count?: number; onOpen: () => void };
export const entryLine = (count?: number) => `${count === undefined ? '' : `${homesText(count)} · `}Do not contact`;

/** Its card beside the wholesale lists. */
export function PreForeclosureCard() {
  const { posted, error } = usePostedHomes();
  if (posted?.homes.length === 0)
    return (
      <div className="w-full border border-dashed border-[#333] rounded p-4 space-y-1" data-testid="wholesale-pre_foreclosure">
        <p className="text-sm font-medium text-gray-300">Pre-foreclosure</p>
        <p className="text-xs text-gray-500">Homes posted for the {saleLabel(posted.nextSale)} auction</p>
        <p className="text-xs text-gray-400">
          No homes yet.{' '}
          <Link to={AUCTION_PATH} className="inline-block py-1 text-[#7fb0e0] underline underline-offset-2">
            Add them in Auction
          </Link>
        </p>
      </div>
    );
  return (
    <Link
      to={PRE_FORECLOSURE_PATH}
      data-testid="wholesale-pre_foreclosure"
      className="w-full text-left border border-[#333] rounded p-4 space-y-1 bg-[#161616] active:bg-[#222] [@media(hover:hover)]:hover:border-[#336699]"
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-white">Pre-foreclosure</span>
        {posted && <span className="text-lg font-semibold text-white tabular-nums">{posted.homes.length.toLocaleString('en-US')}</span>}
      </span>
      <span className="block text-xs text-gray-400">Homes posted for the foreclosure auction</span>
      <span className="block text-xs text-amber-300">{error ? "The count couldn't be read" : 'To look at only. Do not contact.'}</span>
    </Link>
  );
}

/** The list itself. There is nothing here to call, mail, export or save: these owners are not contacted. */
export function PreForeclosureList() {
  const { posted, error } = usePostedHomes();
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const shown = posted?.homes.filter((h) => !needle || `${h.address} ${(h.owners ?? [h.owner]).join(' ')}`.toLowerCase().includes(needle)) ?? [];
  return (
    <section className="space-y-3" aria-label="Pre-foreclosure" data-testid="posted-homes">
      <p className="text-sm text-amber-300">Do not contact these owners. To look at only, until an attorney clears it.</p>
      {error && (
        <p className="text-sm text-red-300" role="alert">
          The homes couldn't be read: {error}
        </p>
      )}
      {!posted && !error && <p className="text-sm text-gray-500">Loading…</p>}
      {posted?.homes.length === 0 && (
        <p className="text-sm text-gray-400">
          No homes added for the {saleLabel(posted.nextSale)} sale yet.{' '}
          <Link to={AUCTION_PATH} className="inline-block py-1 text-[#7fb0e0] underline underline-offset-2">
            Add them in Auction
          </Link>
        </p>
      )}
      {posted && posted.homes.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="relative w-full sm:max-w-sm">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" aria-hidden />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Find an address or owner"
                aria-label="Find an address or owner"
                className="w-full h-11 rounded border border-[#333] bg-[#1A1A1A] pl-9 pr-3 text-base md:text-sm text-white placeholder-gray-500 focus:outline-none focus:border-[#336699]"
              />
            </div>
            <p className="text-sm text-gray-400" data-testid="posted-count">
              {needle ? `${shown.length} of ${homesText(posted.homes.length)}` : homesText(posted.homes.length)}
            </p>
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-gray-400">No home matches “{q.trim()}”.</p>
          ) : (
            <ul className="border border-[#2A2A2A] rounded divide-y divide-[#2A2A2A]">
              {shown.map((h) => (
                <li key={h.id} className="px-4 py-3 flex items-start justify-between gap-4" data-testid="posted-home">
                  <span className="min-w-0">
                    <span className="block text-sm text-white">{tidyCase(h.address)}</span>
                    <span className="block text-xs text-gray-500">
                      {[(h.owners?.length ?? 0) > 1 ? '' : (h.owner ?? 'Not on the appraisal roll'), h.kind === 'tax' ? 'Tax sale' : 'Mortgage', h.marketValueCents && !((h.owners?.length ?? 0) > 1) ? shortMoney(h.marketValueCents) : ''].filter(Boolean).join(' · ')}
                    </span>
                    {(h.owners?.length ?? 0) > 1 && (
                      <span className="block text-xs text-amber-300">
                        {ownersText(h.owners!)} Leave them all alone.
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-sm text-gray-200">{h.daysLeft === 0 ? 'Sale today' : `${h.daysLeft} day${h.daysLeft === 1 ? '' : 's'} left`}</span>
                    <span className="block text-xs text-gray-500">{saleLabel(h.saleDate)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** An address the roll has several owners at: the notice is about one of them. */
export const ownersText = (owners: string[]) =>
  `${owners.length} owners at this address: ${owners.slice(0, 4).join('; ')}${owners.length > 4 ? ` and ${owners.length - 4} more` : ''}.`;

/** Its row in the list picker. */
export function PreForeclosureRow({ entry, onOpen }: { entry: PreForeclosureEntry; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="w-full flex items-center gap-2 text-left px-4 py-2.5 hover:bg-[#2A2A2A]" data-testid="pre-foreclosure-option">
      <span className="flex-1 min-w-0">
        <span className="block text-sm text-white">Pre-foreclosure</span>
        <span className="block text-xs text-amber-300">{entryLine(entry.count)}</span>
      </span>
      <ChevronRight className="w-4 h-4 shrink-0 text-gray-600" aria-hidden />
    </button>
  );
}
