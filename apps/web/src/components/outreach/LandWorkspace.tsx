import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Map as MapIcon, Phone } from 'lucide-react';
import { LAND_STAGE_LABELS, type LandDeal, type LandDealSummary } from '../../../convex/lib/landDeals';
import { landAPI, outreachAPI, type LandTarget, type LandTract, type OwnerProperties } from '../../lib/api';
import { SlideOutDrawer } from '../common/SlideOutDrawer';
import { useConfirm } from '../common/ConfirmDialog';
import { mailingLine, parcelSize, phoneText, sharedTract } from './format';
import { LandDealEditor } from './LandDealEditor';
import { LandLetter } from './LandLetter';
import { LandMap, type LandMapData } from './LandMap';

type Selection = { contactId: string; parcelId: string; listId?: string };
export type LandView = { mode: 'owner'; selection: Selection } | { mode: 'deals'; /** One deal opened from the Deals page: closing it goes back there. */ selection?: Selection };
const link = 'inline-flex min-h-[44px] items-center gap-1 text-sm text-[#7fb0e0] hover:text-white';
const field = 'block min-h-[44px] w-full min-w-0 border border-[#333333] bg-[#1A1A1A] px-3 text-base md:text-sm text-white focus:border-[#336699] focus:outline-none';
const money = (cents: number) => '$' + (cents / 100).toLocaleString('en-US');
const dateLabel = (day: string) => new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function DealList({ organizationId, onPick }: { organizationId: string; onPick: (selection: Selection) => void }) {
  const [rows, setRows] = useState<LandDealSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' }).format(new Date());
  const due = (r: LandDealSummary) => r.stage !== 'passed' && r.followUp && r.followUp <= today;
  const load = useCallback(async (after?: string) => {
    setLoading(true);
    setFailed(false);
    try {
      const page = await landAPI.list(organizationId, after);
      setRows((old) => after ? old.concat(page.rows) : page.rows);
      setCursor(page.cursor);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [organizationId]);
  useEffect(() => { void load(); }, [load]);
  const visible = rows.filter((r) => (!filter || (filter === 'due' ? due(r) : filter === r.stage)) &&
    [r.address, r.owner, r.cadId].some((text) => text.toLowerCase().includes(search.trim().toLowerCase())));
  return (
    <div className="p-4 sm:p-6 text-sm text-gray-300 space-y-3">
      <p>All Midland land lists · Earliest follow-up first</p>
      <div className="grid grid-cols-2 gap-2">
        <input className={field} type="search" aria-label="Find a land deal" placeholder="Owner or parcel" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="Filter land deals" className={field} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All stages</option>
          <option value="due">Follow-ups due</option>
          {Object.entries(LAND_STAGE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <ul className="divide-y divide-[#333333]">
        {visible.map((r) => (
          <li key={r.id}>
            <button type="button" className="w-full text-left py-4 flex gap-2 items-center hover:bg-white/5"
              onClick={() => onPick({ contactId: r.contactId, parcelId: r.parcelId })}>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap justify-between gap-x-3">
                  <strong className="text-white break-words">{r.owner}</strong>
                  <span className="text-[#7fb0e0]">{LAND_STAGE_LABELS[r.stage]}</span>
                </div>
                <p className="break-words">{r.address}{(r.acres ?? r.tractAcres) !== undefined && ' · ' + parcelSize(r)}</p>
                <p className="text-xs text-gray-400">
                  {r.cadId}{r.askingCents !== undefined && ' · Asking ' + money(r.askingCents)}
                  {r.offerCents !== undefined && ' · Offer ' + money(r.offerCents)}
                </p>
                {r.followUp && r.stage !== 'passed' && <p className={due(r) ? 'text-amber-300' : 'text-gray-400'}>
                  {due(r) ? 'Follow-up due' : 'Follow up'} · {dateLabel(r.followUp)}
                </p>}
              </div>
              <ChevronRight className="w-4 h-4 shrink-0" />
            </button>
          </li>
        ))}
      </ul>
      {!loading && !failed && !visible.length && <p className="py-3">
        {rows.length || cursor ? 'No matching deals in the loaded rows.' : 'Open an owner on a land list, choose Map & deal, then save the tract to track it here.'}
      </p>}
      {loading ? <p role="status">Loading deals…</p> : failed ? (
        <p role="alert">Couldn’t load land deals. <button className={link} onClick={() => void load(cursor ?? undefined)}>Try again</button></p>
      ) : cursor && <button type="button" className={link} onClick={() => void load(cursor)}>Load more deals</button>}
    </div>
  );
}

function MapSection({ target, cadId, hazards, startOpen }: { target: LandTarget; cadId: string; hazards: LandTract['hazards']; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [map, setMap] = useState<LandMapData | null>(null);
  const [loading, setLoading] = useState(startOpen);
  const [error, setError] = useState('');
  const { organizationId, contactId, parcelId } = target;
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setMap(await landAPI.map({ organizationId, contactId, parcelId }));
    } catch {
      setError('Public maps couldn’t load. Site conditions are unknown.');
    } finally {
      setLoading(false);
    }
  }, [organizationId, contactId, parcelId]);
  useEffect(() => { if (startOpen) void load(); }, [load, startOpen]);
  return (
    <section className="border-y border-[#333333]">
      <button type="button" className={link + ' w-full font-medium'} aria-expanded={open}
        onClick={() => {
          if (!open && !map && !loading && !error) void load();
          setOpen(!open);
        }}>
        <MapIcon className="w-4 h-4 mr-1" /> Parcel map & screening
        <ChevronRight className={'ml-auto w-4 h-4 ' + (open ? 'rotate-90' : '')} />
      </button>
      {open && <LandMap map={map} loading={loading} error={error} cadId={cadId} hazards={hazards} onRetry={() => void load()} />}
    </section>
  );
}

function Tract({ target, fromOwner, sender, dirty, saving }: {
  target: LandTarget; fromOwner: boolean; sender?: string;
  dirty: React.MutableRefObject<boolean>; saving: React.MutableRefObject<boolean>;
}) {
  const { organizationId, contactId, parcelId } = target;
  const [data, setData] = useState<{ tract: LandTract; deal: LandDeal | null }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const onDirty = useCallback((value: boolean) => { dirty.current = value; }, [dirty]);
  useEffect(() => {
    let current = true;
    const key = { organizationId, contactId, parcelId };
    setError('');
    void Promise.all([landAPI.tract(key), landAPI.get(key)]).then(([tract, deal]) => {
      if (current) setData({ tract, deal });
    }).catch((e) => { if (current) setError(e instanceof Error ? e.message : 'Couldn’t load this parcel.'); });
    return () => { current = false; };
  }, [organizationId, contactId, parcelId, attempt]);
  if (error) return <p role="alert">{error} <button type="button" className={link} onClick={() => setAttempt(attempt + 1)}>Try again</button></p>;
  if (!data) return <p role="status">Checking current ownership…</p>;
  const { tract, deal } = data;
  return (
    <>
      <div className="space-y-1 break-words">
        <h3 className="text-white font-semibold text-base">{tract.address}</h3>
        <p>{tract.cadId} · {parcelSize(tract) || 'Acreage unknown'}
          {tract.deedDate && ' · Deed ' + dateLabel(tract.deedDate)}</p>
        {tract.legal && tract.legal.toUpperCase() !== tract.address.toUpperCase() && <p className="text-xs text-gray-400">{tract.legal}</p>}
      </div>
      <MapSection target={target} startOpen={fromOwner} cadId={tract.cadId} hazards={tract.hazards} />
      <div>
        <div className="flex items-center gap-3 justify-between flex-wrap">
          <strong className="break-words text-white">{tract.owner}</strong>
          {tract.phone && <a className={link} href={'tel:+1' + tract.phone}><Phone className="w-4 h-4" />{phoneText(tract.phone)}</a>}
        </div>
        <p className="text-gray-400 break-words">{mailingLine(tract.mailing) || 'No tax mailing address on file.'}</p>
        {tract.returnedMail && <p className="text-amber-300">Tax mail was returned. Verify this address first.</p>}
        <LandLetter owner={tract.owner} mailing={tract.mailing} address={tract.address} cadId={tract.cadId} acres={tract.acres} tractAcres={tract.tractAcres} sender={sender} />
      </div>
      {sharedTract(tract) && (
        <p className="text-amber-300">
          {tract.acres !== undefined ? 'The price estimate uses this owner’s recorded share.' : 'The recorded share is unknown.'} Confirm ownership before making an offer.
        </p>
      )}
      <LandDealEditor deal={deal} acres={tract.acres} onDirty={onDirty}
        onSave={async (version, input, note) => {
          saving.current = true;
          try {
            const result = await landAPI.save(target, version, input, note);
            dirty.current = false;
            return result;
          } finally { saving.current = false; }
        }} />
    </>
  );
}

/** The Deals page of a real estate account: every tract being worked, each opening in the drawer. */
export function LandDeals({ organizationId, sender }: { organizationId: string; sender?: string }) {
  const [open, setOpen] = useState<Selection | null>(null);
  // Read again once a deal is closed: its stage or follow-up may have changed.
  const [read, setRead] = useState(0);
  return (
    <div className="p-4 md:p-6 space-y-2 max-w-5xl" data-testid="land-deals">
      <h1 className="text-2xl font-semibold text-white">Deals</h1>
      <div className="-mx-4 sm:-mx-6"><DealList key={read} organizationId={organizationId} onPick={setOpen} /></div>
      {open && <LandWorkspace organizationId={organizationId} sender={sender} view={{ mode: 'deals', selection: open }} onClose={() => { setOpen(null); setRead(read + 1); }} />}
    </div>
  );
}

/** One drawer, with each form scoped to one owner and one parcel. */
export function LandWorkspace({ organizationId, sender, view, onClose }: {
  organizationId: string; sender?: string; view: LandView; onClose: () => void;
}) {
  const initial = view.selection ?? null;
  const [selection, setSelection] = useState<Selection | null>(initial);
  const [parcels, setParcels] = useState<OwnerProperties>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirm, confirmDialog] = useConfirm();
  const dirty = useRef(false);
  const saving = useRef(false);
  const top = useRef<HTMLDivElement>(null);
  const listId = initial?.listId;
  const contactId = initial?.contactId;
  useEffect(() => {
    if (!listId || !contactId) return;
    let current = true;
    setFailed(false);
    void outreachAPI.properties(organizationId, contactId, listId).then((result) => {
      if (current) setParcels(result);
    }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [organizationId, contactId, listId, attempt]);
  const leave = async (go: () => void) => {
    if (saving.current) return;
    if (dirty.current && !(await confirm({ title: 'Discard unsaved deal changes?', confirmLabel: 'Discard', cancelLabel: 'Keep editing' }))) return;
    dirty.current = false;
    go();
  };
  const fromOwner = view.mode === 'owner';
  const opened = Boolean(initial);
  const pick = (next: Selection | null) => {
    top.current?.scrollIntoView?.({ block: 'start' });
    setSelection(next);
  };
  const selected = selection && (!listId || parcels?.rows.some((row) => row.id === selection.parcelId));
  return (
    <SlideOutDrawer isOpen onClose={() => void leave(onClose)} title={selection ? 'Land parcel' : 'Land deals'} width="xl">
      <div ref={top} />
      {selection ? (
        <div className="px-4 sm:px-6 space-y-4 text-sm text-gray-300">
          <button type="button" className={link} onClick={() => void leave(() => opened ? onClose() : pick(null))}>
            <ChevronLeft className="w-4 h-4" /> {fromOwner ? 'Back to owner' : 'All land deals'}
          </button>
          {failed ? <p role="alert">Couldn’t load parcels. <button className={link} onClick={() => setAttempt(attempt + 1)}>Retry</button></p> :
            listId && !parcels ? <p role="status">Loading matching parcels…</p> :
              parcels && !parcels.rows.length ? <p>This owner has no current matches for the list’s land filters.</p> :
                parcels && (parcels.rows.length > 1 || !selected) && (
                  <label className="block">Matching parcels
                    <select className={field + ' mt-1'} value={selected ? selection.parcelId : ''}
                      onChange={(e) => {
                        const parcelId = e.target.value;
                        void leave(() => pick({ ...selection, parcelId }));
                      }}>
                      {!selected && <option value="" disabled>Choose a current parcel</option>}
                      {parcels.rows.map((p) => <option key={p.id} value={p.id}>
                        {(p.acres ?? p.tractAcres) !== undefined ? parcelSize(p) + ' · ' : ''}{p.address} · {p.cadId}
                      </option>)}
                    </select>
                    {parcels.more && <span className="text-xs text-gray-400">Showing the first {parcels.rows.length} parcels. Narrow the list to see others.</span>}
                  </label>
                )}
          {selected && <Tract key={selection.parcelId} target={{ organizationId, contactId: selection.contactId, parcelId: selection.parcelId }}
            sender={sender} fromOwner={fromOwner} dirty={dirty} saving={saving} />}
        </div>
      ) : <DealList organizationId={organizationId} onPick={pick} />}
      {confirmDialog}
    </SlideOutDrawer>
  );
}
