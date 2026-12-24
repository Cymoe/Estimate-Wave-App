import { useEffect, useRef, useState } from 'react';
import { Crosshair, Ruler, Waves } from 'lucide-react';
import type { loadLandMap } from '../../../convex/lib/landMap';
import { HAZARDS, HAZARD_LABELS, type Hazards } from '../../../convex/lib/landHazards';
import { MIDLAND_DEEDS } from '../../../convex/lib/parcels';
import type { mountLandMap, MapNotice } from './landMapView';

export type LandMapData = Awaited<ReturnType<typeof loadLandMap>>;
type Props = {
  map: LandMapData | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  cadId: string;
  hazards?: Hazards;
};
const link = 'inline-flex items-center gap-1 min-h-[44px] text-sm text-[#7fb0e0] hover:text-white disabled:opacity-50';
const retry = link + ' underline underline-offset-2';

function Aerial({ map, cadId }: { map: LandMapData; cadId: string }) {
  const container = useRef<HTMLDivElement>(null);
  const view = useRef<ReturnType<typeof mountLandMap>>();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [imagery, setImagery] = useState<MapNotice>('loading');
  const [flood, setFlood] = useState<MapNotice | null>(null);
  const [measure, setMeasure] = useState<'start' | 'end' | number | null>(null);
  useEffect(() => {
    let stale = false;
    setReady(false);
    setFailed(false);
    setMeasure(null);
    setImagery('loading');
    setFlood(null);
    void import('./landMapView').then(({ mountLandMap }) => {
      if (stale || !container.current) return;
      view.current = mountLandMap(container.current, map, { imagery: setImagery, flood: setFlood, measure: setMeasure });
      setReady(true);
    }).catch(() => { if (!stale) setFailed(true); });
    return () => {
      stale = true;
      view.current?.remove();
      view.current = undefined;
    };
  }, [map, attempt]);

  return (
    <div>
      <div className="relative isolate">
        <div key={attempt} ref={container} aria-label={`Parcel map for ${cadId}`} role="region"
          className={failed ? 'hidden' : 'h-64 md:h-72 w-full border border-[#333333]'} style={{ background: '#202733' }} />
        {!failed && imagery === 'loading' && (
          <span role="status" className="pointer-events-none absolute top-2 right-2 z-[1001] bg-black/75 px-2 py-1 text-xs text-white">Loading imagery…</span>
        )}
      </div>
      {(failed || imagery === 'failed') && (
        <p role="status" className="text-sm text-amber-300">
          {failed ? 'Map unavailable.' : 'Some aerial imagery is unavailable.'}{' '}
          <button type="button" className={retry} onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </p>
      )}
      {!failed && <>
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <button type="button" disabled={!ready} className={link} onClick={() => view.current?.fit()}>
            <Crosshair size={16} aria-hidden /> Fit parcel
          </button>
          <button type="button" disabled={!ready} className={link} onClick={() => view.current?.measure(measure === null)}>
            <Ruler size={16} aria-hidden /> {measure === null ? 'Measure' : typeof measure === 'number' ? 'Clear' : 'Cancel'}
          </button>
          <button type="button" disabled={!ready} className={link} aria-pressed={flood !== null} onClick={() => view.current?.toggleFlood()}>
            <Waves size={16} aria-hidden /> {flood ? 'Hide FEMA' : 'Show FEMA'}
          </button>
        </div>
        <div className="text-sm text-gray-300" aria-live="polite">
          {measure !== null && <p className="pb-2">
            {typeof measure === 'number' ? `Measured ≈ ${measure.toLocaleString('en-US')} ft in a straight line.`
              : measure === 'start' ? 'Tap the first point along the road.' : 'Tap the second point to measure the distance.'}
          </p>}
          {flood && <p className="pb-2 text-xs">
            {flood === 'loading' ? 'Loading flood zones…' : flood === 'failed'
              ? 'Flood overlay unavailable. Check the FEMA map below.' : 'FEMA flood zones shown where mapped. Check the FEMA map for details.'}
          </p>}
        </div>
      </>}
    </div>
  );
}

const mapped = (features: unknown[] | null) =>
  features === null ? 'Unknown' : features.length ? `${features.length} mapped` : 'None mapped';

function Screening({ map, onRetry }: Pick<Props, 'onRetry'> & { map: LandMapData }) {
  const { frontageFeet, floodZones, wells, pipelines } = map;
  const facts = [
    ['Road frontage', frontageFeet === null ? 'Unknown' : frontageFeet > 0 ? `≈ ${Math.round(frontageFeet).toLocaleString('en-US')} ft` : 'None detected', '#fff'],
    ['Flood zones', floodZones === null ? 'Unknown' : floodZones.join(', ') || 'Unmapped', '#78adff'],
    ['Pipelines', mapped(pipelines), '#ff9e32'],
    ['Oil & gas wells', mapped(wells), '#e52182'],
  ];
  return (
    <>
      <dl className="grid grid-cols-2 gap-y-3 gap-x-2 border-y border-[#333333] py-3">
        {facts.map(([label, value, color]) => (
          <div key={label}>
            <dt className="text-xs text-gray-400 flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-2 rounded-full border border-black/20" style={{ backgroundColor: color }} />
              {label}
            </dt>
            <dd className={`mt-0.5 break-words text-sm ${value === 'Unknown' || value === 'Unmapped' ? 'text-amber-300' : 'text-white'}`}>{value}</dd>
          </div>
        ))}
      </dl>
      {[floodZones, pipelines, wells, map.roads].includes(null) && (
        <button type="button" className={retry} onClick={onRetry}>Retry missing data</button>
      )}
      <p className="pt-2 text-xs text-gray-400">
        Cyan outlines the parcel. Frontage adds up edges roughly parallel to and within 100 ft of TxDOT or Midland road centerlines. Verify legal access and easements before making an offer.
      </p>
    </>
  );
}

/** What the weekly check saved for this parcel: shown even while, or without, the live maps. */
function Coverage({ hazards }: Pick<Props, 'hazards'>) {
  const percent = (n: number | undefined) => n === undefined ? 'None mapped' : n < 1 ? 'Under 1% of it' : `≈ ${Math.round(n)}% of it`;
  return (
    <div className="border-b border-[#333333] py-3">
      <h4 className="text-xs text-gray-400">How much of the parcel is covered</h4>
      {hazards ? (
        <dl className="mt-2 space-y-1.5">
          {HAZARDS.map((k) => (
            <div key={k} className="flex justify-between gap-3">
              <dt>{HAZARD_LABELS[k]}</dt>
              <dd className={hazards[k] === undefined ? 'text-gray-400' : 'text-amber-300'}>{percent(hazards[k])}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="mt-1 text-amber-300">Not checked for flood zones or wetlands.</p>}
      <p className="pt-2 text-xs text-gray-400">From City of Midland flood maps and the national wetlands map. A guide, not a survey.</p>
    </div>
  );
}

/** Always leave the source records accessible, including when a GIS layer has no coverage. */
export function LandMap({ map, loading, error, onRetry, cadId, hazards }: Props) {
  const available = map && map.rings.length > 0;
  const point = available ? map.rings[0][0] : null;
  const fema = 'https://msc.fema.gov/portal/search' + (point ? `?AddressQuery=${encodeURIComponent(point[1] + ', ' + point[0])}` : '');
  return (
    <section aria-label="Land screening" className="text-sm text-gray-300">
      {loading ? <p role="status" className="py-3">Checking the parcel and public maps…</p>
        : error || !available ? (
          <div role="status">
            {error || (map ? `No parcel outline found for ${cadId}. Access, flood and energy records are unverified.` : '')}{' '}
            <button type="button" className={retry} onClick={onRetry}>{error || map ? 'Try again' : 'Load parcel map'}</button>
          </div>
        ) : <>
          <Aerial key={cadId} map={map} cadId={cadId} />
          <Screening map={map} onRetry={onRetry} />
        </>}
      <Coverage hazards={hazards} />
      <div className="flex items-center gap-x-4 flex-wrap">
        <a className={link} href={MIDLAND_DEEDS.page(cadId)} target="_blank" rel="noreferrer">Midland CAD</a>
        <a className={link} href={fema} target="_blank" rel="noreferrer">FEMA map</a>
        <a className={link} href="https://gis.rrc.texas.gov/GISViewer/" target="_blank" rel="noreferrer">Texas RRC</a>
      </div>
    </section>
  );
}
