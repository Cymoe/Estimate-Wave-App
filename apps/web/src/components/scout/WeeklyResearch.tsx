import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CalendarClock, ChevronDown, Pause } from 'lucide-react';
import { outreachAPI, type OutreachListSummary, type ScoutWeeklyStatus } from '../../lib/api';

type Props = {
  org: string;
  lists?: OutreachListSummary[];
  listsError: string;
  retryLists: () => void;
};

// These are already Central calendar dates. Keep the day unchanged on traveling devices.
const date = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-US',
  { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const goal = (n: number) => 'Up to ' + n + (n === 1 ? ' new prospect' : ' new prospects');

export function WeeklyResearch(props: Props) {
  const [status, setStatus] = useState<ScoutWeeklyStatus | null>();
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = () => { setStatus(undefined); setFailed(false); setAttempt(n => n + 1); };

  useEffect(() => {
    let live = true;
    const stop = outreachAPI.watchScoutWeekly(props.org, result => {
      if (live) { setStatus(result); setFailed(false); }
    }, error => {
      if (!live) return;
      // The web preview can be ahead of the shared backend.
      const unavailable = error.status === 403 || error.status === 404 || /could not find public function/i.test(error.message);
      setStatus(unavailable ? null : undefined);
      setFailed(!unavailable);
    });
    return () => { live = false; stop(); };
  }, [props.org, attempt]);

  const sources = props.lists?.filter(l => l.scout && !l.archived);
  const selected = !props.listsError && sources?.find(l => l.id === status?.sourceId);
  const summary = status?.issue || (status?.active
    ? [selected && selected.title, status.nextDate && 'Next run ' + date(status.nextDate) + ' morning (Central)', goal(status.target), 'Drafts only'].filter(Boolean).join(' · ')
    : 'Find new prospects on Monday mornings and save drafts for review.');
  const label = failed ? 'Check status' : status === undefined ? 'Checking…' : !status ? 'How it works'
    : status.issue ? 'Needs attention' : status.active ? 'Active' : status.sourceId ? 'Paused' : 'Set up';
  return <section className="sc-weekly" aria-label="Weekly research">
    <button className="sc-week-toggle" aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>
      <span className={'sc-icon' + (status?.active && !status.issue ? ' web' : '')}><CalendarClock size={21}/></span>
      <span>
        <strong>Weekly research</strong>
        <small>{summary}</small>
      </span>
      <span className="sc-week-label">{label}<ChevronDown className="sc-chevron" size={17}/></span>
    </button>
    <div hidden={!expanded} className="sc-week-content">
      {failed ? <p role="alert">Could not load weekly research. <button className="sc-link" onClick={retry}>Retry</button></p>
        : status === undefined ? <p role="status">Checking your connection…</p>
        : !status ? <p>Ask the company owner to connect Scout for weekly research in their private agent chat. The connected owner can choose a saved agent search. Scout only prepares drafts.</p>
        : <Settings key={status.revision} org={props.org} sources={sources} listsError={props.listsError}
            retryLists={props.retryLists} status={status} retry={retry}/>}
    </div>
    {status && status.runs.length > 0 && <ul className="sc-week-runs" aria-label="Recent weekly results">
      {status.runs.slice(0, expanded ? status.runs.length : 1).map(run =>
        <li key={run.date}>
          <span>{date(run.date)} · {run.title.replace(/ — \d{4}-\d{2}-\d{2}$/, '')}</span>
          {run.listId && run.count > 0
            ? <Link className="sc-link" to={'/outreach/' + run.listId}>Review {run.count} {run.count === 1 ? 'draft' : 'drafts'} <ArrowRight size={16}/></Link>
            : <span>{run.count ? 'List unavailable' : 'No new prospects'}</span>}
        </li>)}
    </ul>}
  </section>;
}

function Settings({ org, sources, listsError, retryLists, status, retry }: Omit<Props, 'lists'> & {
  sources?: OutreachListSummary[];
  status: ScoutWeeklyStatus;
  retry: () => void;
}) {
  const [sourceId, setSourceId] = useState(status.sourceId || '');
  const [target, setTarget] = useState(status.target);
  const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const submitted = useRef(false);
  const source = sources?.find(l => l.id === sourceId);
  async function save() {
    if (submitted.current || (!status.active && (!review || !source))) return;
    submitted.current = true;
    setSaving(true);
    try {
      // Leave controls locked until the subscription confirms a new revision.
      await outreachAPI.configureScoutWeekly(org, { active: !status.active, sourceId: sourceId || undefined, target, revision: status.revision });
    } catch {
      setUnconfirmed(true);
    }
  }

  if (unconfirmed) return <p role="alert">Change unconfirmed. Check the latest settings before trying again.
    <button className="sc-link" onClick={retry}>Reload settings</button></p>;
  if (status.active) return <div className="sc-week-actions">
    <p>Pause to change the search or limit. Your saved drafts stay in Outreach.</p>
    <button className="sc-link" disabled={saving} onClick={save}><Pause size={16}/>{saving ? 'Pausing…' : 'Pause research'}</button>
  </div>;
  if (status.issue) return <button className="sc-link" onClick={retry}>Recheck connection</button>;
  if (listsError) return <p role="alert">Could not load saved searches. <button className="sc-link" onClick={retryLists}>Retry searches</button></p>;
  if (!sources) return <p role="status">Loading saved searches…</p>;
  if (!sources.length) return <p>Choose Agent research above and send a request to your agent. Once it saves a search, you can repeat it here.</p>;
  if (!review || !source?.scout) return <>
    <p>Choose one saved agent search for this company. Scout will skip existing contacts.</p>
    <div className="sc-week-form">
      <label>Saved agent search
        <select value={source?.id ?? ''} onChange={e => setSourceId(e.target.value)}>
          <option value="">Choose a search</option>
          {sources.map(l => <option value={l.id} key={l.id}>{l.title} · {l.definition.county} County</option>)}
        </select>
      </label>
      <label>Weekly limit
        <select value={target} onChange={e => setTarget(Number(e.target.value))}>
          {Array.from({length: 25}, (_, i) => <option key={i} value={i+1}>{i+1}</option>)}
        </select>
      </label>
      <button className="sc-primary" disabled={!source} onClick={() => setReview(true)}>Review setup <ArrowRight size={16}/></button>
    </div>
  </>;

  return <div className="sc-week-review">
    <strong>{source.title} · {source.definition.county} County</strong>
    <p>{source.scout.prompt}</p>
    <p><b>Criteria</b> · {source.scout.criteria}</p>
    <p><b>Offer</b> · {source.scout.offer}</p>
    <p><strong>{goal(target)} every Monday morning, Central time.</strong> Your agent will use this search and prior prospect details to avoid repeats and save drafts in Outreach. No emails will be scheduled or sent.</p>
    <div className="sc-week-actions">
      <button className="sc-link" disabled={saving} onClick={() => setReview(false)}>Back</button>
      <button className="sc-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : status.sourceId ? 'Resume weekly research' : 'Start weekly research'}</button>
    </div>
  </div>;
}
