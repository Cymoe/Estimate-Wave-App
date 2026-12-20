import { useState, type ClipboardEvent } from 'react';
import { MAX_ACRES, MAX_CENTS, MAX_COMPS, compError, type LandComp, type LandDealInput } from '../../../convex/lib/landDeals';
import { landValuation, landValuationError, pastedSales } from './landValuationMath';

const field = 'mt-1 block w-full min-w-0 min-h-[44px] bg-[#1A1A1A] border border-[#333333] px-3 text-base md:text-sm text-white focus:border-[#336699] focus:outline-none';
const link = 'text-sm text-[#7fb0e0] hover:text-white min-h-[44px]';
const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0,
});
const emptySale = (): LandComp => ({ address: '', acres: 0, priceCents: 0, soldOn: '', source: '' });

/** Keep a typed leading zero on the way to a fractional acreage or dollar amount. */
function Amount({ label, value, change, acres, required, placeholder }: {
  label: string;
  value?: number;
  change: (n?: number) => void;
  acres?: boolean;
  required?: boolean;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState('');
  const read = (text: string) => !text ? undefined : acres ? Number(text) : Math.round(Number(text) * 100);
  const shown = read(draft) === value ? draft : value === undefined || (required && !value) ? '' : value / (acres ? 1 : 100);
  return (
    <label className="min-w-0">{label}
      <input className={field} type="number" inputMode="decimal" value={shown} required={required}
        min={required ? (acres ? 0.000001 : 0.01) : 0} max={acres ? MAX_ACRES : MAX_CENTS / 100}
        step={acres ? 'any' : 0.01} placeholder={placeholder}
        onChange={(e) => { setDraft(e.target.value); change(read(e.target.value)); }} />
    </label>
  );
}

export function LandValuation({ value, onChange, acres, disabled }: {
  value: LandDealInput;
  onChange: (next: LandDealInput) => void;
  acres?: number;
  disabled?: boolean;
}) {
  const { comps, askingCents, offerCents } = value;
  const { medianCentsPerAcre, estimateCents, resaleCents, maxCents } = landValuation(value, acres);
  const [pasteError, setPasteError] = useState('');
  const change = (patch: Partial<LandDealInput>) => {
    setPasteError('');
    onChange({ ...value, ...patch });
  };
  const paste = (event: ClipboardEvent<HTMLInputElement>, index: number) => {
    const text = event.clipboardData.getData('text/plain');
    if (!text.includes('\t')) return;
    event.preventDefault();
    const rows = pastedSales(text);
    if (typeof rows === 'string') return setPasteError(rows);
    const next = [...comps];
    next.splice(index, 1, ...rows);
    const error = landValuationError({ ...value, comps: next });
    if (error) return setPasteError(error);
    change({ comps: next });
  };
  const difference = (label: string, amount?: number) => {
    if (amount === undefined || maxCents === undefined) return null;
    const gap = amount - maxCents;
    return (
      <p className={gap > 0 ? 'text-amber-300' : 'text-gray-300'}>
        {label} {gap === 0 ? 'matches the maximum' : 'is ' + dollars(Math.abs(gap)) + (gap > 0 ? ' over' : ' under')}
      </p>
    );
  };

  return (
    <fieldset aria-label="Land valuation" disabled={disabled} className="min-w-0 space-y-3 text-sm text-gray-300">
      <div>
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-semibold text-white">Comparable sales</h4>
          {comps.length < MAX_COMPS && (
            <button type="button" className={link} onClick={() => change({ comps: [...comps, emptySale()] })}>+ Add sale</button>
          )}
        </div>
        <p className="text-xs text-gray-400">Use confirmed closing prices for nearby land with similar size and access.</p>
      </div>
      {comps.map((sale, index) => {
        const edit = (patch: Partial<LandComp>) => change({ comps: comps.map((c, i) => i === index ? { ...c, ...patch } : c) });
        const blank = !sale.address && !sale.acres && !sale.priceCents && !sale.soldOn && !sale.source;
        const unit = Math.round(sale.priceCents / sale.acres);
        return (
          <fieldset key={index} aria-label={'Sale ' + (index + 1)} className="min-w-0 border-t border-[#333333]">
            <div className="flex items-center justify-between gap-2">
              <span>Sale {index + 1}{!compError(sale) && Number.isSafeInteger(unit) && ' · ' + dollars(unit) + '/acre'}</span>
              <button type="button" className={link} aria-label={'Remove sale ' + (index + 1)}
                onClick={() => change({ comps: comps.filter((_, i) => i !== index) })}>Remove</button>
            </div>
            {blank && <p className="mb-2 text-xs text-gray-400">You can paste spreadsheet rows into the first field. Use location, acres, price, date and source in that order.</p>}
            <div className="grid min-w-0 grid-cols-2 gap-3">
              <label className="col-span-2 min-w-0">Address or parcel ID
                <input className={field} required maxLength={250} value={sale.address} onChange={(e) => edit({ address: e.target.value })}
                  onPaste={blank ? (event) => paste(event, index) : undefined} />
              </label>
              <Amount label="Acres" acres required value={sale.acres} change={(n) => edit({ acres: n ?? 0 })} />
              <Amount label="Sale price ($)" required value={sale.priceCents} change={(n) => edit({ priceCents: n ?? 0 })} />
              <label className="min-w-0">Closing date
                <input className={field} type="date" required max={new Date().toISOString().slice(0, 10)}
                  value={sale.soldOn} onChange={(e) => edit({ soldOn: e.target.value })} />
              </label>
              <label className="min-w-0">Source
                <input className={field} required maxLength={500} placeholder="Record or link" value={sale.source}
                  onChange={(e) => edit({ source: e.target.value })} />
              </label>
            </div>
          </fieldset>
        );
      })}
      {pasteError && <p role="alert" className="text-amber-300">{pasteError}</p>}
      {comps.length > 0 && (
        <p className="text-gray-300">
          {medianCentsPerAcre === undefined ? 'Complete each sale to calculate a median.' :
            <>Median <strong className="text-white">{dollars(medianCentsPerAcre)}/acre</strong>
              {estimateCents === undefined ? '. Enter your own resale estimate below.' :
                <> × {acres?.toLocaleString('en-US', { maximumFractionDigits: 3 })} acres ≈ <strong className="text-white">{dollars(estimateCents)}</strong></>}
            </>}
        </p>
      )}
      <Amount label={estimateCents === undefined ? 'Estimated resale ($)' : 'Resale override ($)'}
        value={value.resaleCents} placeholder={estimateCents === undefined ? undefined : 'Using ' + dollars(estimateCents) + ' from sales'}
        change={(resaleCents) => change({ resaleCents })} />
      <div className="grid min-w-0 grid-cols-2 items-end gap-3">
        <Amount label="Total costs ($)" value={value.costsCents} change={(costsCents) => change({ costsCents })} />
        <Amount label="Target profit ($)" value={value.profitCents} change={(profitCents) => change({ profitCents })} />
      </div>
      <p className="text-xs text-gray-400">Include closing, holding, site work and selling costs. Enter 0 where none apply.</p>
      <div aria-live="polite" className="border-t border-[#333333] pt-3 space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <span>Maximum purchase price</span>
          <strong className="text-lg tabular-nums text-white">{maxCents === undefined ? '—' : dollars(maxCents)}</strong>
        </div>
        {maxCents === undefined ? <p className="text-xs text-gray-400">Resale minus costs and target profit</p> : (
          <>
            <p className="text-xs text-gray-400">{dollars(resaleCents!)} resale − {dollars(value.costsCents!)} costs − {dollars(value.profitCents!)} profit</p>
            {maxCents === 0 && <p className="text-amber-300">No room for a purchase at that profit target.</p>}
            {difference('Asking price', askingCents)}
            {difference('Offer', offerCents)}
          </>
        )}
      </div>
    </fieldset>
  );
}
