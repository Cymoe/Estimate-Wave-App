import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useConfirm } from '../common/ConfirmDialog';
import { leadAssistantAPI, type LeadAssistantChanges } from '../../lib/api';
import { useLeadAssistantSettings, useLeadVisits } from '../../lib/live';
import { ErrorLine, describeError, input, secondary } from './ui';

export interface LeadAssistantSettings {
  enabled: boolean;
  smsEnabled: boolean;
  emailEnabled: boolean;
  hours: Array<{ day: number; from: string; to: string }>;
  visitMinutes: number;
  timezone: string;
  /** What isn't set up yet, in plain words. */
  notes: string[];
  /** Only the owner changes the switches and hours. */
  canEdit: boolean;
  /** Our own company: leads we keep, and visits the assistant books, go into its Leads. */
  ownCompany?: { id: string; name: string } | null;
  /** The companies to choose it from (the owner only). */
  companies?: Array<{ id: string; name: string }>;
}

export interface LeadVisit {
  id: string;
  intakeLeadId: string;
  start: string;
  end: string;
  address: string;
  name: string;
  phone?: string;
  what?: string;
  timezone: string;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// Monday first, as a working week reads.
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** "Sat, Nov 14" and "10:00 AM" where the business is. */
function visitWhen(iso: string, timeZone: string): { day: string; time: string } {
  const at = new Date(iso);
  return {
    day: new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(at),
    time: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(at),
  };
}

const Switch: React.FC<{ label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }> = ({ label, on, disabled, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!on)}
    className={`relative flex-shrink-0 w-12 h-7 rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-[#336699]' : 'bg-[#2E2E2E]'}`}
  >
    <span className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-all ${on ? 'left-6' : 'left-1'}`} />
  </button>
);

/**
 * The lead assistant, for the owner: the switch that lets it write to new
 * leads (off until turned on, and turning it on asks first), whether it
 * texts and emails, when visits can be booked, and the visits coming up.
 * Staff see the same panel but can only cancel a visit.
 */
export const LeadAssistantPanel: React.FC = () => {
  const settings = useLeadAssistantSettings<LeadAssistantSettings>();
  const visits = useLeadVisits<LeadVisit[]>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hours, setHours] = useState<Record<number, { open: boolean; from: string; to: string }> | null>(null);
  const [minutes, setMinutes] = useState('60');
  const [saved, setSaved] = useState(false);
  const [confirm, confirmDialog] = useConfirm();

  // The hours editor starts from what is saved, and follows it until someone types.
  const savedKey = settings ? JSON.stringify([settings.hours, settings.visitMinutes]) : '';
  useEffect(() => {
    if (!settings) return;
    setHours(
      Object.fromEntries(
        DAY_ORDER.map((day) => {
          const h = settings.hours.find((x) => x.day === day);
          return [day, { open: Boolean(h), from: h?.from ?? '09:00', to: h?.to ?? '17:00' }];
        }),
      ),
    );
    setMinutes(String(settings.visitMinutes));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  if (!settings) return null;
  const locked = busy || !settings.canEdit;

  const save = async (changes: LeadAssistantChanges) => {
    setBusy(true);
    setError(null);
    try {
      await leadAssistantAPI.saveSettings(changes);
      return true;
    } catch (err) {
      setError(describeError(err, 'That didn’t save'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const setEnabled = async (on: boolean) => {
    // Turning it on is the one step that sends messages to people: ask first.
    if (on) {
      const ways = [settings.smsEnabled ? 'text' : null, settings.emailEnabled ? 'email' : null].filter(Boolean).join(' and ');
      const yes = await confirm({
        title: 'Turn the lead assistant on?',
        message: `It will start messaging new leads${ways ? ` by ${ways}` : ''}, a minute or two after each one comes in. Leads already here are left alone.`,
        confirmLabel: 'Turn it on',
        cancelLabel: 'Keep it off',
        tone: 'default',
      });
      if (!yes) return;
    }
    await save({ enabled: on });
  };
  const saveHours = async () => {
    if (!hours) return;
    const ok = await save({
      hours: DAY_ORDER.filter((day) => hours[day].open).map((day) => ({ day, from: hours[day].from, to: hours[day].to })),
      visitMinutes: Number(minutes),
    });
    if (ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    }
  };
  const cancelVisit = async (visit: LeadVisit) => {
    const when = visitWhen(visit.start, visit.timezone);
    const yes = await confirm({
      title: 'Cancel this visit?',
      message: `${visit.name}, ${when.day} at ${when.time}. The assistant won't tell them: let them know yourself.`,
      confirmLabel: 'Cancel the visit',
      cancelLabel: 'Keep it',
    });
    if (!yes) return;
    setBusy(true);
    setError(null);
    try {
      await leadAssistantAPI.cancelVisit(visit.id);
    } catch (err) {
      setError(describeError(err, 'The visit couldn’t be cancelled'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="border border-[#2A2A2A] rounded p-4 space-y-3" aria-label="Lead assistant" data-testid="lead-assistant">
      {confirmDialog}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-white">
            Lead assistant <span className={`ml-1 text-xs ${settings.enabled ? 'text-emerald-300' : 'text-gray-500'}`}>{settings.enabled ? 'On' : 'Off'}</span>
          </h3>
          <p className="text-xs text-gray-500">
            {settings.enabled
              ? 'It writes to each new lead, asks what they need and books estimate visits in Midland and Odessa.'
              : 'When on, it writes to each new lead, asks what they need and books estimate visits. Nothing is sent while it is off.'}
          </p>
        </div>
        <Switch label="Lead assistant" on={settings.enabled} disabled={locked} onChange={setEnabled} />
      </div>
      {settings.notes.map((note) => (
        <p key={note} className="text-xs text-amber-200/80">
          {note}
        </p>
      ))}
      <ErrorLine error={error} onDismiss={() => setError(null)} />

      {/* Our own company: where a lead we keep, and a visit the assistant books, lands. */}
      <label className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
        Our own company
        {settings.canEdit ? (
          <select
            aria-label="Our own company"
            value={settings.ownCompany?.id ?? ''}
            disabled={locked}
            onChange={(e) => void save({ ownOrganizationId: e.target.value || null })}
            className="bg-[#1A1A1A] border border-[#333] rounded px-2 py-1.5 text-sm text-white"
          >
            <option value="">Not chosen</option>
            {(settings.companies ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-gray-200">{settings.ownCompany?.name ?? 'Not chosen'}</span>
        )}
        <span className="text-gray-500">Leads you keep go into its Leads, not up for sale.</span>
      </label>

      {visits && visits.length > 0 && (
        <div>
          <h4 className="text-xs text-gray-400 mb-1">Visits coming up</h4>
          <ul className="divide-y divide-[#2A2A2A] border border-[#2A2A2A] rounded" aria-label="Visits coming up">
            {visits.map((visit) => {
              const when = visitWhen(visit.start, visit.timezone);
              return (
                <li key={visit.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <span className="text-sm text-white whitespace-nowrap">
                    {when.day} <span className="text-gray-400">{when.time}</span>
                  </span>
                  <span className="flex-1 min-w-[10rem] text-sm text-gray-300">
                    {visit.name}
                    {visit.phone ? <span className="text-gray-500"> · {visit.phone}</span> : null}
                    <span className="block text-xs text-gray-500">
                      {visit.address}
                      {visit.what ? ` · ${visit.what}` : ''}
                    </span>
                  </span>
                  <button type="button" disabled={busy} onClick={() => cancelVisit(visit)} className={secondary} aria-label={`Cancel the visit with ${visit.name}`}>
                    Cancel
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex items-center gap-1 text-xs text-gray-400 [@media(hover:hover)]:hover:text-white">
        {open ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        {open ? 'Hide settings' : 'Texting, email and open hours'}
      </button>

      {open && hours && (
        <div className="space-y-4 border-t border-[#2A2A2A] pt-3">
          {!settings.canEdit && <p className="text-xs text-gray-500">Only the owner can change these.</p>}
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm text-gray-200">Text messages</p>
              <p className="text-xs text-gray-500">Turn on once your Twilio number is registered for business texting. Until then it writes by email.</p>
            </div>
            <Switch label="Text messages" on={settings.smsEnabled} disabled={locked} onChange={(on) => save({ smsEnabled: on })} />
          </div>
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm text-gray-200">Email</p>
              <p className="text-xs text-gray-500">{settings.smsEnabled ? 'Sent when a text gets no answer after a few hours, or when there is no mobile number.' : 'How it writes to leads while texting is off.'}</p>
            </div>
            <Switch label="Email" on={settings.emailEnabled} disabled={locked} onChange={(on) => save({ emailEnabled: on })} />
          </div>

          <div>
            <p className="text-sm text-gray-200 mb-1">When you can visit</p>
            <p className="text-xs text-gray-500 mb-2">The assistant only offers free times inside these hours, at least 18 hours ahead.</p>
            <ul className="space-y-1.5">
              {DAY_ORDER.map((day) => {
                const h = hours[day];
                const set = (change: Partial<typeof h>) => setHours({ ...hours, [day]: { ...h, ...change } });
                return (
                  <li key={day} className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2 w-32 text-sm text-gray-300">
                      <input type="checkbox" checked={h.open} disabled={locked} onChange={(e) => set({ open: e.target.checked })} aria-label={`Open on ${DAYS[day]}`} />
                      {DAYS[day]}
                    </label>
                    {h.open ? (
                      <>
                        <input type="time" value={h.from} disabled={locked} onChange={(e) => set({ from: e.target.value })} aria-label={`${DAYS[day]} from`} className={`${input} !w-auto`} />
                        <span className="text-xs text-gray-500">to</span>
                        <input type="time" value={h.to} disabled={locked} onChange={(e) => set({ to: e.target.value })} aria-label={`${DAYS[day]} to`} className={`${input} !w-auto`} />
                      </>
                    ) : (
                      <span className="text-xs text-gray-500">Closed</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-300">
            Each visit takes
            <select value={minutes} disabled={locked} onChange={(e) => setMinutes(e.target.value)} aria-label="Visit length" className={`${input} !w-auto`}>
              {[30, 45, 60, 90, 120].map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`}
                </option>
              ))}
            </select>
          </label>
          {settings.canEdit && (
            <span className="inline-flex items-center gap-3">
              <button type="button" disabled={busy} onClick={saveHours} className={secondary}>
                Save hours
              </button>
              {saved && (
                <span role="status" className="text-xs text-emerald-300">
                  Saved
                </span>
              )}
            </span>
          )}
        </div>
      )}
    </section>
  );
};
