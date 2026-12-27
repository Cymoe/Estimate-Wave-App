import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  ArrowUpRight, Building2, Check, ChevronDown, Clock, Copy,
  ExternalLink, FileClock, History, Inbox, Pause, Play, Settings, Users,
} from 'lucide-react';
import type { Dashboard, Run, Workflow } from '../../convex/lib/automationRules';
import { Dialog, Field, input, primary, secondary, tap } from '../components/ops/ui';
import { useAuth } from '../contexts/AuthContext';
import { opsAutomationsAPI } from '../lib/api';
import { useAutomations, useLiveErrors } from '../lib/live';
import { isSuperAdmin } from '../lib/roles';
import { WEBB_PIPELINE, WEBB_TODAY } from '../lib/webbSales';

type Schedule = Dashboard['workflows'][number];
type Suggestion = Dashboard['queue'][number];
const workflows = {
  recovery: { name: 'Revenue recovery', icon: FileClock },
  reactivation: { name: 'Account reactivation', icon: Users },
  development: { name: 'New business development', icon: Building2 },
};
const time = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const panel = 'rounded-lg border border-[#2A2A2A] bg-[#121212]';
const button = `${secondary} min-h-[44px]`;

function explanation(kind: Workflow, data: Dashboard) {
  switch (kind) {
    case 'recovery': return `Follow up on open estimates on ${data.days.length === 1 ? 'day' : 'days'} ${data.days.join(', ')}.`;
    case 'reactivation': return `Check in with past customers after ${data.dormantDays} days without activity.`;
    case 'development': return 'Prepare up to five calls from Outreach → Today, with callbacks first.';
  }
}

function EditSchedule({ schedule, data, close }: { schedule: Schedule; data: Dashboard; close: () => void }) {
  const { kind } = schedule;
  const [hour, setHour] = useState(schedule.hour);
  const [days, setDays] = useState(data.days.join(', '));
  const [dormant, setDormant] = useState(String(data.dormantDays));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    if (busy) return;
    const changes: Parameters<typeof opsAutomationsAPI.configure>[0] = { kind, hour };
    if (kind === 'recovery') {
      const values = days.split(',').map(day => Number(day.trim()));
      if (values.length > 6 || values.some((day, i) =>
        !Number.isInteger(day) || day < 1 || day > 90 || (i > 0 && day <= values[i - 1]))) {
        setError('Enter up to six whole days from 1 to 90, in increasing order.');
        return;
      }
      changes.days = values;
    }
    if (kind === 'reactivation') {
      if (!Number.isInteger(Number(dormant)) || Number(dormant) < 30 || Number(dormant) > 730) {
        setError('Enter a whole number of days from 30 to 730.');
        return;
      }
      changes.dormantDays = Number(dormant);
    }
    setBusy(true);
    try {
      await opsAutomationsAPI.configure(changes);
      close();
    } catch {
      setError('Could not save the schedule. Check your connection and try again.');
      setBusy(false);
    }
  }
  return (
    <Dialog title={workflows[kind].name} onClose={() => { if (!busy) close(); }}>
      <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <Field label="Daily start time · Central">
          <select className={`${input} min-h-[44px]`} value={hour} onChange={e => setHour(Number(e.target.value))}>
            {Array.from({ length: 13 }, (_, i) => i + 6).map(h =>
              <option key={h} value={h}>{h % 12 || 12}:00 {h < 12 ? 'AM' : 'PM'}</option>)}
          </select>
        </Field>
        {kind === 'recovery' && <Field label="Days after sending an estimate" hint="Separate up to six days with commas. Use days 1 to 90.">
          <input className={`${input} min-h-[44px]`} value={days} onChange={e => setDays(e.target.value)} />
        </Field>}
        {kind === 'reactivation' && <Field label="Days without activity" hint="Choose 30 to 730 days.">
          <input className={`${input} min-h-[44px]`} inputMode="numeric" value={dormant} onChange={e => setDormant(e.target.value)} />
        </Field>}
        {kind === 'development' && <p className="text-sm text-gray-300 mb-3">
          Uses the same calls as Today. Your morning brief handles HVAC research when fewer than 50 uncontacted companies remain.
        </p>}
        <p className="text-xs text-gray-400">Changes only this schedule in Platform Ops.{!schedule.enabled && ' It stays paused until you resume it.'}</p>
        {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={close} className={button} disabled={busy}>Cancel</button>
          <button type="submit" className={`${primary} min-h-[44px]`} disabled={busy}>{busy ? 'Saving…' : 'Save schedule'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function WorkflowCard({ schedule, data }: { schedule: Schedule; data: Dashboard }) {
  const { kind, enabled, nextAt, last } = schedule;
  const { name, icon: Icon } = workflows[kind];
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<'toggle' | 'run' | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Run | null>(null);
  async function act(action: 'toggle' | 'run') {
    if (busy) return;
    setBusy(action);
    setError('');
    setResult(null);
    try {
      if (action === 'toggle') await opsAutomationsAPI.configure({ kind, enabled: !enabled });
      else setResult(await opsAutomationsAPI.runNow(kind));
    } catch {
      setError('Could not confirm the change. Check run history before retrying.');
    } finally {
      setBusy(null);
    }
  }
  return (
    <article className={`${panel} flex flex-col p-4 md:p-3 lg:p-4`} aria-label={name}>
      <div className="flex items-center gap-2">
        <Icon aria-hidden size={19} className="text-sky-300" />
        <span className={`ml-auto text-xs font-medium flex items-center gap-1.5 ${enabled ? 'text-emerald-300' : 'text-gray-400'}`}>
          <span className="rounded-full bg-current h-1.5 w-1.5" />{enabled ? 'Active' : 'Paused'}
        </span>
        <button className={`${tap} -my-2 -mr-2 text-gray-400 hover:text-white`} aria-label={`Edit ${name} schedule`}
          title="Edit schedule" disabled={!!busy} onClick={() => setEditing(true)}><Settings aria-hidden size={17} /></button>
      </div>
      <h2 className="font-semibold tracking-tight mt-2">{name}</h2>
      <p className="mt-1 mb-4 text-sm text-gray-400">{explanation(kind, data)}</p>
      <div className="mt-auto">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-gray-300 tabular-nums">
          <dt className="text-gray-400">Next run</dt><dd>{nextAt ? time.format(nextAt) : 'Paused'}</dd>
          <dt className="text-gray-400">Last run</dt><dd className={last?.status === 'error' ? 'text-red-300' : ''}>
            {last ? time.format(last.at) : 'No runs yet'}{last?.status === 'error' && ' · Failed'}
          </dd>
        </dl>
        <div className="mt-3 pt-3 flex gap-2 border-t border-[#2A2A2A]">
          <button type="button" className={`${button} flex-1 px-2`} disabled={!!busy} onClick={() => void act('toggle')}>
            {enabled ? <Pause aria-hidden size={14} /> : <Play aria-hidden size={14} />}
            {busy === 'toggle' ? 'Saving…' : enabled ? 'Pause' : 'Resume'}
          </button>
          <button type="button" className={`${button} flex-1 whitespace-nowrap px-2`} disabled={!enabled || !!busy} onClick={() => void act('run')}>
            {busy === 'run' ? 'Running…' : 'Run now'}
          </button>
        </div>
        {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
        {last?.status === 'error' && <p role="alert" className="mt-2 text-xs text-red-300">{last.summary}</p>}
        {result && (!last || last.at < result.at || (last.at === result.at && last.status === 'success')) && <p role="status"
          className={`mt-2 text-xs ${result.status === 'error' ? 'text-red-300' : 'text-gray-300'}`}>{result.summary}</p>}
      </div>
      {editing && <EditSchedule data={data} schedule={schedule} close={() => setEditing(false)} />}
    </article>
  );
}

/** Render only public HTTPS sources as links. Internal evidence stays plain text. */
function Source({ value }: { value: string }) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) {
      return <a href={url.href} className="inline-flex items-center gap-1 break-all text-sky-300 underline underline-offset-2"
        target="_blank" rel="noopener noreferrer">{url.hostname}<ExternalLink size={13} aria-hidden /></a>;
    }
  } catch { /* A descriptive reference, such as an estimate number. */ }
  return <span>{value}</span>;
}

function Draft({ item, org }: { item: Suggestion; org: string }) {
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  async function review() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await opsAutomationsAPI.review(item.kind, item.key);
    } catch {
      setError('Could not mark this reviewed. Check the queue and try again.');
    } finally {
      setBusy(false);
    }
  }
  async function copyDraft() {
    setError('');
    try {
      await navigator.clipboard.writeText(item.draft);
      setCopied(true);
    } catch {
      setError('Select the draft text to copy it on this device.');
    }
  }
  function openOutreach() {
    if (!org || (item.href !== WEBB_TODAY && item.href !== WEBB_PIPELINE)) return;
    try {
      // Ops sits outside the company switcher. Resolve the right company
      // before navigating, even if the owner visited a different one last.
      localStorage.setItem('selectedOrgId', org);
      navigate(item.href);
    } catch {
      setError('Open Outreach with Webb Leads selected to view this record.');
    }
  }
  return (
    <div className="px-4 pb-4">
      {item.hold && <p className="mb-3 text-sm text-amber-300">{item.hold}</p>}
      <div className="flex flex-col sm:flex-row gap-3 sm:gap-5 text-sm">
        <div className="space-y-1 sm:w-1/3 text-gray-300 break-words min-w-0">
          {item.contact && <p className="font-medium text-white">{item.contact}</p>}
          {item.phone && <p>{item.phone.replace(/^(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3')}</p>}
          {item.email && <p>{item.email}</p>}
          {item.source && <p className="text-xs text-gray-400"><Source value={item.source} /></p>}
          {(item.href === WEBB_TODAY || item.href === WEBB_PIPELINE) &&
            <button type="button" className="inline-flex items-center gap-1 text-sky-300 min-h-[44px]" onClick={openOutreach}>
              Open {item.href === WEBB_TODAY ? 'Today' : 'Pipeline'}<ArrowUpRight size={16} aria-hidden />
            </button>}
        </div>
        <div className="flex-1 min-w-0">
          <p className="bg-[#1E1E1E] text-gray-200 p-3 rounded whitespace-pre-wrap break-words select-text leading-relaxed">{item.draft}</p>
          <div className="flex flex-wrap gap-2 justify-end mt-2">
            <button type="button" onClick={() => void copyDraft()} className={button}>
              {copied ? <Check aria-hidden size={15} /> : <Copy aria-hidden size={15} />}{copied ? 'Copied' : 'Copy draft'}
            </button>
            <button type="button" onClick={() => void review()} className={`${primary} min-h-[44px]`} disabled={busy}>
              {busy ? 'Saving…' : 'Mark reviewed'}
            </button>
          </div>
          {error && <p role="alert" className="text-sm mt-2 text-red-300">{error}</p>}
        </div>
      </div>
    </div>
  );
}

const idOf = (item: Suggestion) => `${item.kind}-${item.key}`;

function ReviewQueue({ data }: { data: Dashboard }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!data.queue.length) {
    return <p className={`${panel} p-6 text-sm text-gray-400`}>No drafts to review. A run will add eligible follow-ups here.</p>;
  }
  const expanded = open === '' || data.queue.some(item => idOf(item) === open) ? open : idOf(data.queue[0]);
  return (
    <div className={`${panel} divide-y divide-[#2A2A2A]`}>
      {data.queue.map(item => {
        const id = idOf(item);
        const show = expanded === id;
        return (
          <article key={id} className="break-words">
            <button type="button" className="w-full flex items-center text-left gap-3 p-4" aria-expanded={show}
              onClick={() => setOpen(show ? '' : id)}>
              <span className="flex-1 min-w-0">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-semibold min-w-0">{item.title}</span>
                  <span className="text-xs text-gray-400">{workflows[item.kind].name}</span>
                  {item.hold && <span className="text-xs text-amber-300">Prep only</span>}
                </span>
                <span className="block text-sm text-gray-400 mt-1">{item.reason}</span>
              </span>
              <ChevronDown size={18} className={`text-gray-400 ${show ? 'rotate-180' : ''}`} aria-hidden />
            </button>
            {show && <Draft item={item} org={data.organizationId} />}
          </article>
        );
      })}
    </div>
  );
}

function HistoryList({ runs }: { runs: Run[] }) {
  if (!runs.length) return <p className={`${panel} p-6 text-sm text-gray-400`}>No runs yet. Use Run now or wait for the next scheduled run.</p>;
  return (
    <ul className={`${panel} divide-y divide-[#2A2A2A] text-sm`}>
      {runs.map((run, index) => (
        <li key={`${run.at}-${run.kind}-${index}`} className="flex flex-col md:flex-row md:items-center gap-2 md:gap-5 p-4">
          <div className="md:w-44 shrink-0 text-gray-300">
            <p>{time.format(run.at)}</p><p className="text-xs mt-1 text-gray-400">{run.trigger === 'manual' ? 'Manual' : 'Scheduled'}</p>
          </div>
          <div className="flex-1">
            <p className="font-medium">{workflows[run.kind].name}</p>
            <p className="mt-1 text-gray-400">{run.summary}</p>
          </div>
          <span className={`text-xs font-medium ${run.status === 'success' ? 'text-emerald-300' : 'text-red-300'}`}>
            {run.status === 'success' ? `Completed · ${run.count} ${run.count === 1 ? 'draft' : 'drafts'}` : 'Failed'}
          </span>
        </li>
      ))}
    </ul>
  );
}

function OwnerDashboard() {
  const data = useAutomations();
  const error = useLiveErrors()['opsAutomations:dashboard'];
  const [history, setHistory] = useState(false);
  if (error) {
    const unavailable = /could not find public function|no function|function .*not found/i.test(error);
    return <div className="p-6">
      <h1 className="text-2xl font-semibold">Automations</h1>
      <p role="alert" className="text-sm text-gray-300 mt-2">{unavailable
        ? 'The Automations service is not live yet. Schedules and drafts will appear here after release.'
        : 'Could not verify access to Webb Leads. Check your connection and platform owner access.'}</p>
      <button type="button" className={`${button} mt-4`} onClick={() => window.location.reload()}>Reload</button>
    </div>;
  }
  if (!data) return <p role="status" className="p-6 text-gray-400">Loading automations…</p>;
  return (
    <div className="max-w-6xl mx-auto px-4 md:px-6 py-5 md:py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Automations</h1>
        <span className="flex items-center gap-2 text-xs text-gray-400"><Clock size={14} aria-hidden />Central time</span>
      </div>
      <p className="text-sm text-gray-400 mt-1"><span className="font-medium text-gray-200">{data.client}</span> · These runs prepare drafts for review. Nothing is sent.</p>
      <section aria-label="Daily schedules" className="grid md:grid-cols-3 gap-3 lg:gap-4 mt-5">
        {data.workflows.map(schedule => <WorkflowCard key={schedule.kind} schedule={schedule} data={data} />)}
      </section>
      <p className="mt-2.5 text-xs text-gray-400">Pausing here leaves your daily call brief, afternoon check-in and estimate reminders unchanged.</p>
      <div className="flex border-b border-[#2A2A2A] gap-5 text-sm font-medium mt-5">
        <button type="button" onClick={() => setHistory(false)} aria-pressed={!history}
          className={`inline-flex items-center gap-2 min-h-[44px] border-b-2 ${history ? 'border-transparent text-gray-400' : 'border-[#336699] text-white'}`}>
          <Inbox size={17} aria-hidden />For review <span className="text-xs px-1.5 py-0.5 rounded bg-[#252525]">{data.queue.length}</span>
        </button>
        <button type="button" onClick={() => setHistory(true)} aria-pressed={history}
          className={`inline-flex items-center gap-2 min-h-[44px] border-b-2 ${history ? 'border-[#336699] text-white' : 'border-transparent text-gray-400'}`}>
          <History size={17} aria-hidden />Run history
        </button>
      </div>
      <section aria-label={history ? 'Run history' : 'Review queue'} className="mt-3">
        {history ? <HistoryList runs={data.history} /> : <>
          {!!data.queue.length && <p className="text-xs text-gray-400 mb-3">Marking a draft reviewed clears it from this queue. Log calls in Today.</p>}
          <ReviewQueue data={data} />
        </>}
      </section>
    </div>
  );
}

export default function AutomationsPage() {
  const { user } = useAuth();
  return isSuperAdmin(user) ? <OwnerDashboard key={user?.id} /> : <Navigate to="/ops" replace />;
}
