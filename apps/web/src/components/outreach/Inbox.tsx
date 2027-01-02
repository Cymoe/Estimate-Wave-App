import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronRight,
  AlertCircle,
  Inbox as Tray,
  LockKeyhole,
  Mail,
  MessageSquare,
  NotebookPen,
  Pause,
  PencilLine,
  Phone,
  Play,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { FollowUpPlan } from '../../../convex/lib/inboxPlan';
import type { HistoryEvent } from '../../../convex/lib/inboxHistory';
import { centralDay } from '../../../convex/lib/emailOutreach';

type Channel = HistoryEvent['channel'];
type Status = 'Connected' | 'No answer' | 'Voicemail' | 'Incoming call' | 'Received' | 'Sent' | 'Note' | 'Do not contact';
export type Edit =
  | { kind: 'log'; channel: Channel; status: Status; body: string }
  | { kind: 'draft'; channel: Exclude<Channel, 'note'>; body: string }
  | { kind: 'remind'; due: string; task: string }
  | { kind: 'pause' | 'resume' | 'complete' | 'reopen' }
  | { kind: 'link'; eventId: string };
export type Thread = {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  person?: string;
  context?: string;
  revision: number;
  plan: FollowUpPlan;
  events: HistoryEvent[];
  truncated: boolean;
};
export type Overview = {
  unmatched: { id: string; at: string; phone?: string; body: string; channel: Channel; status: string; stop?: boolean }[];
  more: boolean;
  number?: string;
  mailbox?: string;
  capture: boolean;
};
type Save = (row: Thread, edit: Edit) => Promise<void>;
type Props = {
  rows: Thread[];
  overview: Overview;
  business: string;
  onSave: Save;
  navigation?: ReactNode;
  more?: ReactNode;
};
const labels = { call: 'Call', text: 'Text', email: 'Email', note: 'Note' };
const icons = { call: Phone, text: MessageSquare, email: Mail, note: NotebookPen };
const states = {
  new: 'New',
  blocked: 'Do not contact',
  review: 'Review',
  planned: 'Planned',
  due: 'Due',
  paused: 'Paused',
  done: 'Complete',
};
const tabs = ['All', 'Needs review', 'Drafts', 'Follow-ups', 'On hold'] as const;
type Tab = (typeof tabs)[number];
const testTab = (row: Thread, tab: Tab) => {
  const state = row.plan.state;
  switch (tab) {
    case 'Needs review':
      return state === 'review' || state === 'due';
    case 'Drafts':
      return row.events.some((e) => e.draft);
    case 'Follow-ups':
      return state === 'planned' || state === 'due';
    case 'On hold':
      return state === 'paused' || state === 'blocked';
    default:
      return true;
  }
};
const stamp = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(iso.slice(0, 4) !== centralDay(Date.now()).slice(0, 4) && { year: 'numeric' }),
  });
const dueDate = (day: string) =>
  new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const phone = (v: string) => v.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
const channels = Object.keys(labels) as Channel[];

function Conversation({ row, onSave, detail }: { row: Thread; onSave: Save; detail: boolean }) {
  const plan = row.plan;
  const [filter, setFilter] = useState<Channel | 'all'>('all');
  const [panel, setPanel] = useState<'log' | 'remind' | 'draft' | null>(null);
  const [channel, setChannel] = useState<Channel>('call');
  const [status, setStatus] = useState<Status>('Connected');
  const [text, setText] = useState('');
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [version, setVersion] = useState(row.revision);
  const blocked = plan.state === 'blocked';
  const paused = plan.state === 'paused';
  const complete = plan.state === 'done';
  const active = !(blocked || paused || complete);
  const events = row.events.filter((e) => filter === 'all' || filter === e.channel);
  const last = events[events.length - 1]?.id;
  useEffect(() => {
    const feed = document.getElementById('wl-inbox-feed');
    if (feed) feed.scrollTop = feed.scrollHeight;
  }, [last, filter, row.id, detail]);
  function selectChannel(next: Channel) {
    setChannel(next);
    setStatus(next === 'call' ? 'Connected' : next === 'note' ? 'Note' : 'Received');
  }
  function open(which: typeof panel, preset?: string, initial?: Channel) {
    setPanel(which);
    setVersion(row.revision);
    setText(preset ?? '');
    setDate(plan.due && plan.due >= centralDay(Date.now()) ? plan.due : centralDay(Date.now()));
    setError('');
    setSaved('');
    selectChannel(initial ?? (which === 'draft' ? 'email' : 'call'));
  }
  async function save(edit: Edit) {
    if (busy) return;
    if (panel && version !== row.revision) {
      setError('New activity arrived. Check the thread and reopen the form.');
      return;
    }
    setBusy(true);
    setError('');
    setSaved('');
    try {
      await onSave(row, edit);
      setPanel(null);
      setFilter('all');
      setSaved(edit.kind === 'draft' ? 'Draft saved for review' : edit.kind === 'log' ? 'Activity saved' : 'Follow-up updated');
    } catch {
      setError('Could not confirm the change. Check the latest activity before trying again.');
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (panel === 'remind') void save({ kind: 'remind', due: date, task: text.trim() });
    else if (panel === 'draft' && channel !== 'note') void save({ kind: 'draft', channel, body: text.trim() });
    else if (panel === 'log') void save({ kind: 'log', channel, status, body: text.trim() });
  }
  const outcomes: Status[] =
    channel === 'call'
      ? ['Connected', 'No answer', 'Voicemail', 'Incoming call', 'Do not contact']
      : channel === 'note'
        ? ['Note', 'Do not contact']
        : ['Received', 'Sent', 'Do not contact'];
  return (
    <section className="wi-thread" aria-label="Conversation">
      <div className="wi-head">
        <div className="wi-between">
          <h2>{row.name}</h2>
          <span className={'wi-tag wi-' + plan.state}>{states[plan.state]}</span>
        </div>
        <div className="wi-meta">
          {[row.person, row.email, row.phone && phone(row.phone)].filter(Boolean).join('   ·   ') || 'No contact details on file'}
        </div>
        {row.context && (
          <details>
            <summary>Research notes</summary>
            <p>{row.context}</p>
          </details>
        )}
      </div>
      <div className="wi-tools">
        <strong>History</strong>
        <select aria-label="Filter activity" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="all">All activity</option>
          {channels.map((c) => (
            <option key={c} value={c}>
              {labels[c]}s
            </option>
          ))}
        </select>
        <small>Central time</small>
      </div>
      <div id="wl-inbox-feed" className="wi-feed" tabIndex={0} aria-label="Activity timeline">
        {row.truncated && <p className="wi-muted">Showing recent activity. Some history or longer messages may be shortened.</p>}
        {!events.length && (
          <div className="wi-empty">
            <Tray />
            <b>{filter === 'all' ? 'No activity recorded' : 'Nothing in this channel yet'}</b>
            <span>
              {filter === 'all'
                ? 'Save a draft or log an existing conversation.'
                : 'Choose All activity to see the full conversation.'}
            </span>
          </div>
        )}
        {events.map((e) => {
          const Icon = icons[e.channel];
          const action = e.draft ? 'Draft · Unsent' : e.status === 'ringing' ? 'Call received' : e.status.replace(/-/g, ' ');
          return (
            <article className={'wi-event wi-' + e.channel} key={e.id}>
              <i>
                <Icon size={16} />
              </i>
              <div>
                <div className="wi-event-head">
                  <strong>{labels[e.channel]}</strong>
                  {action !== labels[e.channel] && <span>{action}</span>}
                  <time dateTime={e.at}>{stamp(e.at)}</time>
                </div>
                {(e.subject || e.body) && (
                  <div className={'wi-msg ' + (e.draft ? 'wi-draft' : e.direction === 'in' ? 'wi-in' : '')}>
                    {e.subject && <b>{e.subject}</b>}
                    {e.body && <p>{e.body}</p>}
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
      <div className="wi-bottom">
        {panel ? (
          <form onSubmit={submit} className="wi-form">
            <div className="wi-between">
              <b>{panel === 'draft' ? 'New review draft' : panel === 'log' ? 'Log existing activity' : 'Set a reminder'}</b>
              <button type="button" disabled={busy} onClick={() => open(null)} aria-label="Close form">
                <X size={16} />
              </button>
            </div>
            {panel === 'remind' ? (
              <label>
                Review date · Central{' '}
                <input
                  aria-label="Review date"
                  type="date"
                  min={centralDay(Date.now())}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                />
              </label>
            ) : (
              <div className="wi-actions">
                <select aria-label="Channel" value={channel} onChange={(e) => selectChannel(e.target.value as Channel)}>
                  {channels
                    .filter((c) => panel === 'log' || c !== 'note')
                    .map((c) => (
                      <option key={c} value={c}>
                        {labels[c]}
                      </option>
                    ))}
                </select>
                {panel === 'log' && (
                  <select aria-label="Outcome" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
                    {outcomes.map((o) => (
                      <option key={o}>{o}</option>
                    ))}
                  </select>
                )}
              </div>
            )}
            <textarea
              aria-label={panel === 'remind' ? 'Next step' : panel === 'draft' ? 'Draft' : 'Details'}
              rows={panel === 'remind' ? 2 : 3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={panel === 'remind' ? 180 : 4000}
              required={panel !== 'log' || (channel !== 'call' && status !== 'Do not contact')}
              placeholder={
                panel === 'remind'
                  ? 'What needs to happen next?'
                  : panel === 'log'
                    ? 'Record what actually happened…'
                    : 'Write a draft for review…'
              }
            />
            <div className="wi-between">
              <small>
                {panel === 'log' && status === 'Do not contact'
                  ? 'Stops follow-ups in this conversation.'
                  : panel === 'draft'
                    ? 'Internal copy only. The original email stays unchanged.'
                    : 'Internal only. No messages will be sent.'}
              </small>
              <button className="wi-primary" disabled={busy || (panel !== 'log' && !active)}>
                {panel === 'remind' ? 'Save reminder' : panel === 'draft' ? 'Save draft' : 'Save activity'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="wi-agent">
              <div className="wi-between">
                <span>
                  <Sparkles size={15} /> Follow-up agent
                </span>
                {plan.due && <b>{dueDate(plan.due)}</b>}
              </div>
              <h3>{plan.title}</h3>
              <p>{plan.reason}</p>
              {active && plan.suggestion && (
                <details>
                  <summary>Suggested {plan.channel === 'call' ? 'opening' : 'reply'}</summary>
                  <p>{plan.suggestion}</p>
                  <button onClick={() => open('draft', plan.suggestion, plan.channel)}>Edit as draft</button>
                </details>
              )}
            </div>
            <div className="wi-actions">
              <button className="wi-primary" disabled={busy} onClick={() => open('log')}>
                <NotebookPen />
                Log activity
              </button>
              {active && (
                <>
                  <button disabled={busy} onClick={() => open('draft')}>
                    <PencilLine />
                    Draft
                  </button>
                  <button disabled={busy} onClick={() => open('remind', plan.title)}>
                    <CalendarClock />
                    Remind
                  </button>
                </>
              )}
              {!blocked && !complete && (
                <button disabled={busy} onClick={() => void save({ kind: paused ? 'resume' : 'pause' })}>
                  {paused ? <Play /> : <Pause />}
                  {paused ? 'Resume' : 'Pause'}
                </button>
              )}
              {!blocked && (
                <button disabled={busy} onClick={() => void save({ kind: complete ? 'reopen' : 'complete' })}>
                  <Check />
                  {complete ? 'Reopen' : 'Done'}
                </button>
              )}
            </div>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {saved && <small role="status">{saved} · Nothing sent</small>}
      </div>
    </section>
  );
}

function Unmatched({ overview, rows, onSave }: { overview: Overview; rows: Thread[]; onSave: Save }) {
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [eventId, setEventId] = useState('');
  const event = overview.unmatched.find((e) => e.id === eventId) ?? overview.unmatched[0];
  const row = rows.find((r) => r.id === target);
  return (
    <section className="wi-unmatched">
      <h2>Unmatched activity</h2>
      {!event ? (
        <p>All caught up.</p>
      ) : (
        <>
          <p>Confirm the contact before linking. {overview.more ? 'The latest 50 items are shown.' : ''}</p>
          {overview.unmatched.length > 1 && (
            <div>
              <select
                aria-label="Incoming activity"
                value={event.id}
                onChange={(e) => {
                  setEventId(e.target.value);
                  setTarget('');
                }}
              >
                {overview.unmatched.map((e) => (
                  <option key={e.id} value={e.id}>
                    {stamp(e.at)} · {e.phone ? phone(e.phone) : 'Private caller'} · {labels[e.channel]}
                  </option>
                ))}
              </select>
            </div>
          )}
          <b>
            {event.phone ? phone(event.phone) : 'Private caller'} · {stamp(event.at)} CT
          </b>
          <p>{event.body}</p>
          {event.stop && <p>Opt-out received. Linking will block follow-ups.</p>}
          <select aria-label="Verified contact" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Select a verified contact</option>
            {rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · {r.phone || r.email || 'No number'}
              </option>
            ))}
          </select>
          <button
            disabled={busy || !row}
            onClick={async () => {
              if (!row) return;
              setBusy(true);
              setFailed(false);
              try {
                await onSave(row, { kind: 'link', eventId: event.id });
                setTarget('');
              } catch {
                setFailed(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            Link activity
          </button>
          {failed && <p role="alert">Check the contact and try again.</p>}
        </>
      )}
    </section>
  );
}

export function Inbox({ rows, overview, business, onSave, navigation, more }: Props) {
  const [term, setTerm] = useState('');
  const [tab, setTab] = useState<Tab>('All');
  const [id, setId] = useState<string>();
  const [detail, setDetail] = useState(false);
  const [unmatched, setUnmatched] = useState(false);
  const visible = rows.filter(
    (r) => testTab(r, tab) && [r.name, r.person, r.phone, r.email].some((x) => x?.toLowerCase().includes(term.trim().toLowerCase())),
  );
  const selected = visible.find((r) => r.id === id) ?? visible[0];
  return (
    <div className={'wi' + (detail ? ' wi-detail' : '')}>
      <div className="wi-top">
        <div>
          {navigation}
          <h1>Communications</h1>
          <p>{business}</p>
        </div>
        <div className="wi-lock">
          <LockKeyhole size={14} /> Sending off
        </div>
      </div>
      <details className="wi-setup">
        <summary>
          432 line · {overview.number ? phone(overview.number) + ' configured' : 'Setup pending'} &nbsp; / &nbsp; Email ·{' '}
          {overview.capture ? 'Reply capture' : 'Manual replies'}
        </summary>
        <p>
          {overview.number
            ? 'Incoming call details and texts appear here when connected. Calls forward to the configured phone.'
            : 'The dedicated line and forwarding are pending. Log calls and texts manually.'}
        </p>
        <p>
          {overview.mailbox || 'No connected mailbox'} ·{' '}
          {overview.capture
            ? 'Captured replies appear in the timeline.'
            : 'Log replies from your mailbox here. This view cannot read your inbox.'}
        </p>
        <p>Follow-ups are internal review tasks. No automatic calls, texts or emails.</p>
      </details>
      <div className="wi-board">
        <aside className="wi-list" aria-label="Conversations">
          <div className="wi-find">
            <Search size={17} />
            <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search contacts" aria-label="Search contacts" />
          </div>
          <div className="wi-tabs">
            {tabs.map((t) => (
              <button
                key={t}
                onClick={() => {
                  setTab(t);
                  setUnmatched(false);
                }}
                aria-pressed={tab === t && !unmatched}
              >
                {t} <span>{rows.filter((r) => testTab(r, t)).length}</span>
              </button>
            ))}
          </div>
          {overview.unmatched.length > 0 && (
            <button
              className="wi-attn"
              onClick={() => {
                setUnmatched(true);
                setDetail(true);
              }}
            >
              <AlertCircle size={15} />
              Unmatched ({overview.unmatched.length}
              {overview.more ? '+' : ''})<ChevronRight size={16} />
            </button>
          )}
          <div className="wi-roster">
            {visible.map((row) => (
              <button
                key={row.id}
                aria-current={!unmatched && selected?.id === row.id}
                onClick={() => {
                  setUnmatched(false);
                  setId(row.id);
                  setDetail(true);
                }}
              >
                <b>{row.name}</b>
                <small>{row.plan.title}</small>
                <span className={'wi-tag wi-' + row.plan.state}>{states[row.plan.state]}</span>
                {row.plan.due && <time>{dueDate(row.plan.due)}</time>}
              </button>
            ))}
            {!visible.length && <p className="wi-muted">No matching conversations.</p>}
            {more}
          </div>
        </aside>
        <div className="wi-right">
          <button className="wi-back" onClick={() => setDetail(false)}>
            <ArrowLeft size={16} /> Conversations
          </button>
          {unmatched ? (
            <Unmatched key={overview.unmatched[0]?.id} rows={rows} overview={overview} onSave={onSave} />
          ) : selected ? (
            <Conversation detail={detail} row={selected} key={selected.id} onSave={onSave} />
          ) : (
            <div className="wi-empty">
              <Tray />
              <b>Select a conversation</b>
              <span>Try a different filter or search.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
