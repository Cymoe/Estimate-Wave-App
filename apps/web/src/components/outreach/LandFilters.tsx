import { Fragment, useState, type FormEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import type { OutreachDefinition } from '../../lib/api';
import { HAZARDS, HAZARD_LABELS, type HazardRules } from '../../../convex/lib/landHazards';
import type { Preset } from './presets';

const field = 'block mt-1 w-full min-w-0 min-h-[44px] border border-[#333333] bg-[#1A1A1A] px-3 text-base md:text-sm text-white focus:border-[#336699] focus:outline-none';
const link = 'min-h-[44px] text-sm text-[#7fb0e0] hover:text-white';
const blank: OutreachDefinition = { county: 'Midland', who: 'land' };

const ownerLabels = { individual: 'Individuals', company: 'Companies', trust: 'Trusts' };
const mailLabels = { local: 'Midland', texas: 'Elsewhere in Texas', outside: 'Outside Texas' };
const hazardLabels = { out: 'Leave out', only: 'Only land with it' };
const landLabels = { lot: 'Vacant lots', rural: 'Farm, ranch and rural land' };

function summary(d: OutreachDefinition) {
  const parts = [d.land ? landLabels[d.land] : 'Vacant lots and rural land'];
  if (d.unimproved) parts.push('no recorded improvements');
  if (d.streets?.length) parts.push(`streets ${d.streets.join(', ')}`);
  if (d.useCodes?.length) parts.push(`use codes ${d.useCodes.join(', ')}`);
  if (d.landArea) parts.push(`address or legal description contains “${d.landArea}”`);
  const range = (min: number | undefined, max: number | undefined, unit: string, format: (value: number) => string = String) => {
    if (min === undefined && max === undefined) return;
    const span = min === undefined ? `up to ${format(max!)}` : max === undefined ? `${format(min)}+` : `${format(min)}–${format(max)}`;
    parts.push(`${span} ${unit}`);
  };
  range(d.minParcelAcres, d.maxParcelAcres, 'acres per parcel');
  range(d.minValueCents, d.maxValueCents, 'per parcel', (v) => `$${(v / 100).toLocaleString('en-US')}`);
  if (d.ownedForDays) parts.push(`held ${Number((d.ownedForDays / 365.25).toFixed(2))}+ years`);
  if (d.deedWithinDays) parts.push(`bought in the last ${d.deedWithinDays} days`);
  range(d.minParcels, d.maxParcels, 'matching parcels per owner');
  if (d.minAcres) parts.push(`${d.minAcres}+ acres combined`);
  if (d.landOwner) parts.push(ownerLabels[d.landOwner]);
  if (d.companyOwned !== undefined) parts.push(d.companyOwned ? 'company-owned' : 'non-company owners');
  if (d.outOfState !== undefined) parts.push(d.outOfState ? 'mail outside Texas' : 'mail in Texas');
  if (d.landMail) parts.push(`mail to ${mailLabels[d.landMail]}`);
  if (d.zips) parts.push(`mailing ZIP ${d.zips.join(', ')}`);
  if (d.exclusiveLand) parts.push('only land under the same name and tax mailing address in Midland County');
  for (const [rule, word] of [['out', 'leaving out'], ['only', 'only land with']] as const) {
    const which = HAZARDS.filter((k) => d.landHazards?.[k] === rule).map((k) => HAZARD_LABELS[k].toLowerCase());
    if (which.length) parts.push(`${word} ${which.join(', ')}`);
  }
  if (d.landHazards) {
    if (d.hazardMinPercent) parts.push(`ignoring any under ${d.hazardMinPercent}% of a parcel`);
    parts.push(d.includeUnchecked ? 'including land not checked' : 'land not checked is left out');
  }
  return parts.join(' · ');
}

/** The same preview and save as a ready-made list. Parcel criteria run before grouping by owner. */
export function LandFilters({ initial, fromSavedList, previewError, onBack, onPreview }: {
  initial: OutreachDefinition;
  fromSavedList: boolean;
  previewError: string | null;
  onBack: () => void;
  onPreview: (preset: Preset) => void;
}) {
  const [error, setError] = useState(previewError);
  const [cleared, setCleared] = useState(0);
  const d = cleared ? blank : initial;
  const ownerType = d.landOwner ?? (d.companyOwned === undefined ? '' : d.companyOwned ? 'company' : 'individual');
  const mailType = d.landMail ?? (d.outOfState === undefined ? '' : d.outOfState ? 'outside' : 'inState');
  const years = d.ownedForDays && Number((d.ownedForDays / 365.25).toFixed(2));

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const value = (key: string) => String(fields.get(key) ?? '').trim();
    const def: OutreachDefinition = { ...blank };
    // Plain-language asks may include filters outside this form or older owner/mail flags.
    if (d.streets) def.streets = d.streets;
    if (d.useCodes) def.useCodes = d.useCodes;
    if (d.limit !== undefined) def.limit = d.limit;
    const land = value('land');
    if (land === 'lot' || land === 'rural') def.land = land;
    const owner = value('landOwner');
    if (owner === ownerType && d.companyOwned !== undefined) def.companyOwned = d.companyOwned;
    if ((def.companyOwned === undefined || d.landOwner) && (owner === 'individual' || owner === 'company' || owner === 'trust')) def.landOwner = owner;
    const mail = value('landMail');
    if (mail === mailType && d.outOfState !== undefined) def.outOfState = d.outOfState;
    if ((def.outOfState === undefined || d.landMail) && (mail === 'local' || mail === 'texas' || mail === 'outside')) def.landMail = mail;
    if (value('landArea')) def.landArea = value('landArea');
    if (value('unimproved')) def.unimproved = true;
    if (value('exclusiveLand')) def.exclusiveLand = true;
    const landHazards: HazardRules = {};
    for (const k of HAZARDS) {
      const rule = value(k);
      if (rule === 'out' || rule === 'only') landHazards[k] = rule;
    }
    if (Object.keys(landHazards).length) {
      def.landHazards = landHazards;
      if (value('hazardMinPercent')) {
        const percent = Number(value('hazardMinPercent'));
        if (!(percent >= 0 && percent <= 100)) return setError('Enter a percent from 0 to 100 for flood zones and wetlands.');
        if (percent) def.hazardMinPercent = percent;
      }
      if (value('includeUnchecked')) def.includeUnchecked = true;
    }
    if (value('zips')) {
      const zips = [...new Set(value('zips').split(/[,\s]+/).filter(Boolean))];
      if (!zips.length || zips.some((zip) => !/^\d{5}$/.test(zip))) return setError('Enter five-digit mailing ZIP codes separated by commas or spaces.');
      def.zips = zips;
    }
    for (const k of ['minParcelAcres', 'maxParcelAcres', 'minParcels', 'maxParcels', 'minAcres', 'deedWithinDays'] as const) {
      if (value(k)) def[k] = Number(value(k));
    }
    if (value('minValue')) def.minValueCents = Math.round(Number(value('minValue')) * 100);
    if (value('maxValue')) def.maxValueCents = Math.round(Number(value('maxValue')) * 100);
    if (value('years')) def.ownedForDays = Number(value('years')) === years ? d.ownedForDays : Math.round(Number(value('years')) * 365.25);
    const reversed = (a?: number, b?: number) => a !== undefined && b !== undefined && a > b;
    if (reversed(def.minParcelAcres, def.maxParcelAcres)) return setError('Maximum acres must be at least the minimum acres.');
    if (reversed(def.minValueCents, def.maxValueCents)) return setError('Maximum value must be at least the minimum value.');
    if (reversed(def.minParcels, def.maxParcels)) return setError('Maximum parcel count must be at least the minimum count.');
    if (reversed(def.ownedForDays, def.deedWithinDays)) return setError('The purchase window is shorter than the minimum holding period.');
    onPreview({ label: 'Land owners', definition: def, needsRecords: true, blurb: '', explanation: summary(def) });
  };

  const numeric = (name: string, label: string, given?: number, step: number | 'any' = 1) => (
    <label className="min-w-0">{label}
      <input type="number" name={name} min={step === 1 ? 1 : 0} step={step} inputMode={step === 1 ? 'numeric' : 'decimal'} defaultValue={given} placeholder="Any" className={field} />
    </label>
  );
  const select = (name: string, label: string, options: Record<string, string>, given?: string) => (
    <label className="min-w-0">{label}
      <select name={name} defaultValue={given ?? ''} className={field}>
        <option value="">Any</option>
        {Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </label>
  );

  return (
    <form aria-label="Land filters" key={cleared} onSubmit={submit} onChange={() => setError('')} className="space-y-4 text-sm text-gray-300">
      <div className="flex justify-between">
        <button type="button" className={link} onClick={onBack}>← {fromSavedList ? 'Back to saved list' : 'Back to lists'}</button>
        <button type="button" className={link} onClick={() => { setCleared((n) => n + 1); setError(''); }}>Clear filters</button>
      </div>
      <h3 className="text-lg font-semibold text-white">Land in Midland County</h3>
      <p>{fromSavedList ? 'Start with your saved filters and search current county records. Saving creates a separate list.' : 'Only matching land parcels appear, even if an owner also has a house or business.'}</p>
      {(d.streets?.length || d.useCodes?.length) ? <p className="text-xs text-gray-400">Also filtering by {[d.streets?.join(', '), d.useCodes?.join(', ')].filter(Boolean).join(' · ')}. Clear filters to remove these.</p> : null}
      <fieldset className="grid min-w-0 grid-cols-2 items-end gap-3">
        <legend className="mb-2 uppercase tracking-wider text-xs text-gray-400">Each parcel</legend>
        {numeric('minParcelAcres', 'Min acres per parcel', d.minParcelAcres, 'any')}
        {numeric('maxParcelAcres', 'Max acres per parcel', d.maxParcelAcres, 'any')}
        <p className="col-span-2 text-xs text-gray-400">Both limits are inclusive. We use the full tract size when available, then the owner’s recorded share. Size filters skip parcels with no recorded acreage.</p>
        <div className="col-span-2">{select('land', 'Land type', landLabels, d.land)}</div>
        <label className="col-span-2 flex items-center gap-2 min-h-[36px]">
          <input type="checkbox" name="unimproved" className="w-4 h-4 shrink-0" defaultChecked={d.unimproved} />
          Unimproved only (exclude barns and sheds too)
        </label>
        {numeric('minValue', 'Min value ($)', d.minValueCents === undefined ? undefined : d.minValueCents / 100, 0.01)}
        {numeric('maxValue', 'Max value ($)', d.maxValueCents === undefined ? undefined : d.maxValueCents / 100, 0.01)}
        {numeric('years', 'Min years held', years, 'any')}
        {numeric('deedWithinDays', 'Bought within (days)', d.deedWithinDays)}
        <label className="col-span-2">Address or legal description contains
          <input name="landArea" defaultValue={d.landArea} placeholder="Street, subdivision or survey" className={field} />
        </label>
      </fieldset>
      <details open={Boolean(d.landHazards)} className="border-y border-[#333333]">
        <summary className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 text-white [&::-webkit-details-marker]:hidden">
          Flood and wetlands
          <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-gray-400" />
        </summary>
        <div className="grid min-w-0 grid-cols-2 items-end gap-3 pb-4">
          {HAZARDS.map((k) => <Fragment key={k}>{select(k, HAZARD_LABELS[k], hazardLabels, d.landHazards?.[k])}</Fragment>)}
          <label className="min-w-0">Ignore if under (%)
            <input type="number" name="hazardMinPercent" step="any" inputMode="decimal" defaultValue={d.hazardMinPercent} placeholder="Any amount counts" className={field} />
          </label>
          <p className="col-span-2 text-xs text-gray-400">The percent is how much of the parcel it covers. At 10, a ranch with a wet corner under 10% still counts as clear. Zones can overlap: the city’s 500-year zone often includes the 100-year.</p>
          <label className="col-span-2 flex items-center gap-2 min-h-[36px]">
            <input type="checkbox" name="includeUnchecked" className="w-4 h-4 shrink-0" defaultChecked={d.includeUnchecked} />
            <span>
              Include land we couldn’t check
              <span className="block mt-1 text-xs text-gray-400">Some parcels have no outline on the city’s map. They’re left out when you use a filter above.</span>
            </span>
          </label>
          <p className="col-span-2 text-xs text-gray-400">From City of Midland flood maps and the national wetlands map. A guide, not a survey.</p>
        </div>
      </details>
      <fieldset className="grid min-w-0 grid-cols-2 items-end gap-3">
        <legend className="mb-2 uppercase tracking-wider text-xs text-gray-400">Each owner</legend>
        {numeric('minParcels', 'Min matching parcels', d.minParcels)}
        {numeric('maxParcels', 'Max matching parcels', d.maxParcels)}
        {numeric('minAcres', 'Min combined acres', d.minAcres, 'any')}
        {select('landOwner', 'Owner type', ownerLabels, ownerType)}
        <p className="col-span-2 text-xs text-gray-400">Combined acres count the owner’s recorded share of each matching parcel.</p>
        <div className="col-span-2">{select('landMail', 'Mailing location', mailType === 'inState' ? { ...mailLabels, inState: 'In Texas' } : mailLabels, mailType)}</div>
        <label className="col-span-2">Owner mailing ZIP codes
          <input name="zips" defaultValue={d.zips?.join(', ')} placeholder="79701, 79705" className={field} />
        </label>
        <label className="col-span-2 flex items-center gap-2 min-h-[36px]">
          <input type="checkbox" name="exclusiveLand" className="w-4 h-4 shrink-0" defaultChecked={d.exclusiveLand} />
          <span>
            Exclude owners with homes or commercial buildings in Midland County
            <span className="block mt-1 text-xs text-gray-400">We match county records by owner name and tax mailing address. A different name or address counts separately.</span>
          </span>
        </label>
      </fieldset>
      <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-[#121212] border-t border-[#333333]">
        {error && <p role="alert" className="mb-2 text-red-400">{error}</p>}
        <button type="submit" className="min-h-[44px] w-full bg-[#336699] hover:bg-[#2a5580] text-white font-medium">Preview land owners</button>
      </div>
    </form>
  );
}
