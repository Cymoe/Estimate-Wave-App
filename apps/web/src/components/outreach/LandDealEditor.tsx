import { useEffect, useRef, useState, type FormEvent } from 'react';
import { dealError, LAND_STAGE_LABELS, type LandDeal, type LandDealInput } from '../../../convex/lib/landDeals';
import { LandValuation } from './LandValuation';
import { landValuation, landValuationError } from './landValuationMath';

const field = 'block mt-1 w-full min-w-0 min-h-[44px] border border-[#333333] bg-[#1A1A1A] px-3 text-base md:text-sm text-white focus:border-[#336699] focus:outline-none';
const summary = 'cursor-pointer py-3 text-sm font-medium text-[#7fb0e0] hover:text-white';
const money = (cents: number) => (cents / 100).toLocaleString('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0,
});

// Keep metadata and existing activity off the wire. Each save appends one entry on the server.
function editable(deal: LandDeal | null): LandDealInput {
  if (!deal) return { stage: 'new', comps: [] };
  const { stage, askingCents, offerCents, followUp, notes, comps, resaleCents, costsCents, profitCents } = deal;
  return { stage, askingCents, offerCents, followUp, notes, comps, resaleCents, costsCents, profitCents };
}

function Activity({ history }: { history: LandDeal['history'] }) {
  if (!history.length) return null;
  return (
    <details className="border-t border-[#333333]">
      <summary className={summary}>{history.length === 25 ? 'Activity (latest 25)' : `Activity (${history.length})`}</summary>
      <ol className="divide-y divide-[#333333] text-sm">
        {history.map((entry, i) => {
          const terms = [
            entry.askingCents !== undefined && `Asking ${money(entry.askingCents)}`,
            entry.offerCents !== undefined && `Offer ${money(entry.offerCents)}`,
            entry.followUp && `Follow up ${new Date(entry.followUp + 'T12:00:00').toLocaleDateString('en-US')}`,
          ].filter(Boolean).join(' · ');
          return (
            <li key={`${entry.at}-${i}`} className="space-y-1 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <strong className="font-medium text-white">{LAND_STAGE_LABELS[entry.stage]}</strong>
                <time dateTime={entry.at} className="text-xs text-gray-400">
                  {new Date(entry.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                </time>
              </div>
              {entry.note && <p className="whitespace-pre-wrap break-words">{entry.note}</p>}
              {terms && <p className="text-xs text-gray-400">{terms}</p>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

/** The parent keys this form by owner and parcel. Preserve the draft and its version if a save fails. */
export function LandDealEditor({ deal, acres, onSave, onDirty, initialValuationOpen }: {
  deal: LandDeal | null;
  acres?: number;
  onSave: (version: number, input: LandDealInput, note?: string) => Promise<LandDeal>;
  onDirty: (dirty: boolean) => void;
  initialValuationOpen?: boolean;
}) {
  const [saved, setSaved] = useState(deal);
  const [draft, setDraft] = useState(() => editable(deal));
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const valuation = useRef<HTMLDetailsElement>(null);
  const dirty = Boolean(note.trim()) || JSON.stringify(draft) !== JSON.stringify(editable(saved));
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const max = landValuation(draft, acres).maxCents;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || (saved && !dirty)) return;
    const invalid = landValuationError(draft);
    if (invalid) {
      if (valuation.current) valuation.current.open = true;
      setError(invalid);
      return;
    }
    const problem = dealError(draft, note);
    if (problem) return setError(problem);
    setSaving(true);
    setError('');
    try {
      const result = await onSave(saved?.version ?? 0, draft, note.trim() || undefined);
      setSaved(result);
      setDraft(editable(result));
      setNote('');
      setConfirmed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save this deal. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const amount = (key: 'askingCents' | 'offerCents', label: string) => (
    <label className="min-w-0">{label}
      <input type="number" min={0} step="0.01" inputMode="decimal" name={key} className={field}
        defaultValue={draft[key] === undefined ? '' : draft[key] / 100}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value === '' ? undefined : Math.round(e.target.valueAsNumber * 100) })} />
    </label>
  );

  return (
    <form aria-label="Land deal" onSubmit={submit} className="space-y-3 text-sm text-gray-300"
      onChange={() => { setConfirmed(false); setError(''); }}>
      <fieldset disabled={saving} className="grid min-w-0 grid-cols-2 items-end gap-3">
        <legend className="mb-2 font-semibold text-white">Deal tracking</legend>
        <label className="min-w-0">Stage
          <select className={field} name="stage" value={draft.stage}
            onChange={(e) => setDraft({ ...draft, stage: e.target.value as LandDealInput['stage'] })}>
            {Object.entries(LAND_STAGE_LABELS).map(([stage, label]) => <option value={stage} key={stage}>{label}</option>)}
          </select>
        </label>
        <label className="min-w-0">Follow-up date
          <input className={field} type="date" name="followUp" value={draft.followUp ?? ''}
            onChange={(e) => setDraft({ ...draft, followUp: e.target.value || undefined })} />
        </label>
        {amount('askingCents', 'Asking price ($)')}
        {amount('offerCents', 'Our offer ($)')}
        <label className="col-span-2">Log activity
          <textarea className={field + ' py-2'} name="note" value={note} maxLength={1000} rows={2}
            placeholder="Call, letter or reply from the owner" onChange={(e) => setNote(e.target.value)} />
        </label>
      </fieldset>
      <details ref={valuation} open={initialValuationOpen} className="border-t border-[#333333]"
        onInvalidCapture={(e) => { e.currentTarget.open = true; }}>
        <summary className={summary}>Comparable sales and price
          {max !== undefined && <span className="ml-2 text-white">Max {money(max)}</span>}
        </summary>
        <LandValuation value={draft} acres={acres} disabled={saving} onChange={(next) => {
          setDraft(next);
          setConfirmed(false);
          setError('');
        }} />
      </details>
      <details className="border-t border-[#333333]" open={Boolean(saved?.notes)}>
        <summary className={summary}>Deal notes</summary>
        <textarea aria-label="Deal notes" className={field + ' py-2'} name="notes" value={draft.notes ?? ''}
          maxLength={4000} rows={3} disabled={saving} placeholder="Access, title questions, deadlines or other details"
          onChange={(e) => setDraft({ ...draft, notes: e.target.value || undefined })} />
      </details>
      <Activity history={saved?.history ?? []} />
      <div className="sticky bottom-0 space-y-2 border-t border-[#333333] bg-[#121212] py-3">
        {error && <p role="alert" className="text-red-400">{error}</p>}
        <p role="status" className="text-xs text-gray-400">
          {confirmed && !dirty ? 'Deal saved.' : 'Saving updates Outreach only. No message is sent.'}
        </p>
        <button type="submit" className="min-h-[44px] w-full bg-[#336699] font-medium text-white hover:bg-[#2a5580] disabled:opacity-50"
          disabled={saving || (Boolean(saved) && !dirty)}>
          {saving ? 'Saving…' : 'Save deal'}
        </button>
      </div>
    </form>
  );
}
