import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronDown, Files, RotateCcw, Search, Globe2, MapPinned } from 'lucide-react';
import type { OutreachListSummary } from '../../lib/api';

export function ScoutLibrary({ lists, error, retry, reuse, busy }: {
  lists?: OutreachListSummary[];
  error: string;
  retry: () => void;
  reuse: (list: OutreachListSummary) => void;
  busy: boolean;
}) {
  const [tab, setTab] = useState('Saved searches');
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState('');
  const visible = lists?.filter(l => !l.archived && (
    tab === 'Saved searches' ? l.scout || l.scoutSearch :
    tab === 'Research history' ? l.researchCampaignId : true
  )).filter(l => [l.title, l.definition.county, l.scout?.prompt, l.scoutSearch?.prompt]
    .some(t => t?.toLowerCase().includes(filter.trim().toLowerCase())));
  return (
    <section aria-label="Scout library">
      <div className="sc-library">
        <div className="sc-tabs">
          {['Saved searches', 'Research history', 'Prospect lists'].map(t =>
            <button type="button" key={t} aria-pressed={t === tab} onClick={() => {
              setTab(t); setExpanded(''); setFilter('');
            }}>{t}</button>)}
        </div>
        <label><Search size={16} /><input type="search" aria-label="Filter lists" value={filter}
          onChange={e => setFilter(e.target.value)} placeholder="Filter by name or county" /></label>
      </div>
      {error ? <p role="alert">{error} <button className="sc-link" onClick={retry}>Try again</button></p>
      : !visible ? <p role="status">Loading lists…</p>
      : !visible.length ? <div className="sc-empty"><Files size={22} />
        {filter.trim() ? 'No matches. Try another name or county.' :
          tab === 'Saved searches' ? 'Save a Scout search to reuse it here.' :
          tab === 'Research history' ? 'Research lists saved by your agent will appear here.' : 'No active Outreach lists yet.'}</div>
      : <div className="sc-list">{visible.map(l => {
        const brief = l.scout ?? l.scoutSearch;
        const isOpen = expanded === l.id;
        const Icon = l.researchCampaignId ? Globe2 : MapPinned;
        return <article key={l.id}>
          <div className="sc-row">
            <button className="sc-details" aria-expanded={isOpen} onClick={() => setExpanded(isOpen ? '' : l.id)}>
              <span className={l.researchCampaignId ? 'sc-icon web' : 'sc-icon'}><Icon size={20}/></span>
              <span><strong>{l.title}</strong><small>{l.researchCampaignId ? 'Agent research' : 'County records'} · {l.definition.county} County · {new Date(l.createdAt).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}</small></span>
              <ChevronDown size={17} className="sc-chevron"/>
            </button>
            <span className="sc-count">{l.rowCount.toLocaleString()} {l.rowCount === 1 ? 'prospect' : 'prospects'}{l.filling ? ' · Loading' : ''}</span>
            <Link to={'/outreach/' + l.id} className="sc-link">Open in Outreach <ArrowRight size={16}/></Link>
          </div>
          {isOpen && <div className="sc-more">
            {brief ? <>
              <p>{brief.prompt}</p>
              <p><b>Criteria</b> · {brief.criteria}</p>
              {l.scout && <p><b>Offer</b> · {l.scout.offer}</p>}
              <button className="sc-link" disabled={busy} onClick={() => reuse(l)}><RotateCcw size={15}/> Reuse search</button>
            </> : <p>This list has no saved search prompt. Open it in Outreach to review the prospects.</p>}
          </div>}
        </article>;
      })}</div>}
    </section>
  );
}
