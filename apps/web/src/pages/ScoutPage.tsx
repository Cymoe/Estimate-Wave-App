import { useContext, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Building2, Copy, Compass, Globe2, Home, MapPin, Search, Store, X } from 'lucide-react';
import { OrganizationContext } from '../components/layouts/DashboardLayout';
import { COUNTIES } from '../components/outreach/presets';
import { AlreadyHaveList } from '../components/outreach/AlreadyHaveList';
import { findSameList, type Listed } from '../components/outreach/sameList';
import { Dictate } from '../components/scout/Dictate';
import { ScoutLibrary } from '../components/scout/ScoutLibrary';
import { WeeklyResearch } from '../components/scout/WeeklyResearch';
import { outreachAPI, type OutreachInterpreted, type OutreachListSummary } from '../lib/api';
import './ScoutPage.css';

const examples = [
  { Icon: Home, text: 'Rental investors', county: 'Find 25 investors who own at least three rental homes.', web: 'Find local property managers with rental listings and a public vendor application. Offer backup help between tenants.' },
  { Icon: Building2, text: 'Apartment owners', county: 'Find 25 apartment building owners.', web: 'Find apartment communities advertising several vacant units. Look for dated listings and a business contact.' },
  { Icon: Store, text: 'Retail properties', county: 'Find shopping center owners with multiple parcels.', web: 'Find retail centers with new tenants moving in. Look for recent announcements and a leasing contact.' },
];

// Older iPads support getRandomValues but may lack randomUUID.
function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function Contours() {
  return <svg className="sc-map" viewBox="0 0 460 180" fill="none" aria-hidden="true">
    {Array.from({length: 22}, (_, i) =>
      <path key={i} stroke="currentColor" strokeWidth="1" transform={`translate(${i * 9} ${-i * 3})`}
        d="M0 218C10 100 119 160 134 98S237 123 236 58S146 25 200 -50"/>)}
    <path stroke="currentColor" strokeWidth="2" strokeDasharray="4 5" d="M145 169Q116 68 230 94T358 31"/>
    <circle cx="230" cy="94" r="5" fill="currentColor"/>
    <circle cx="358" cy="31" r="6" fill="currentColor"/>
  </svg>;
}

export default function ScoutPage() {
  const { selectedOrg } = useContext(OrganizationContext);
  return selectedOrg?.id ? <Workspace key={selectedOrg.id} org={selectedOrg.id}/> : <p className="p-6">Pick a company first.</p>;
}

function Workspace({ org }: { org: string }) {
  const [lists, setLists] = useState<OutreachListSummary[]>();
  const [loadError, setLoadError] = useState('');
  const [restart, setRestart] = useState(0);
  const [county, setCounty] = useState('');
  const [available, setAvailable] = useState<string[]>([]);
  const [countyError, setCountyError] = useState(false);
  const [web, setWeb] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState<OutreachInterpreted>();
  const [busy, setBusy] = useState<'preview' | 'save'>();
  const [title, setTitle] = useState('');
  const [saved, setSaved] = useState('');
  /** A list the company already has from this same search. */
  const [twin, setTwin] = useState<Listed>();
  const navigate = useNavigate();
  const [message, setMessage] = useState('');
  const [manual, setManual] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const saving = useRef(false);
  const token = useRef('');
  // A saved agent brief has three fields of up to 2,000 characters plus two newlines.
  const limit = web ? 6002 : 500;

  useEffect(() => {
    let live = true;
    setLoadError('');
    setCountyError(false);
    const stop = outreachAPI.watchLists(org, rows => {
      if (live) { setLists(rows); setLoadError(''); }
    }, () => { if (live) setLoadError('Could not load saved lists.'); });
    outreachAPI.scoutCounties(org).then(({county: home, readyCounties}) => {
      if (!live) return;
      const supported = COUNTIES.filter(c => c.ready || readyCounties.includes(c.name)).map(c => c.name);
      setAvailable(supported);
      setCounty(old => supported.includes(old) ? old : supported.includes(home) ? home : supported[0]);
    }).catch(() => { if (live) setCountyError(true); });
    return () => { live = false; stop(); };
  }, [org, restart]);

  function reset(text: string) {
    setPrompt(text); setAnswer(undefined); setMessage(''); setManual(''); setSaved(''); setTwin(undefined);
  }
  function reuse(l: OutreachListSummary) {
    const brief = l.scout ?? l.scoutSearch;
    if (!brief) return;
    setWeb(Boolean(l.scout));
    reset(l.scout ? [l.scout.prompt, l.scout.criteria, l.scout.offer].join('\n') : brief.prompt);
    if (available.includes(l.definition.county)) setCounty(l.definition.county);
    else if (!l.scout) setMessage('The original county is unavailable. Check the selected county before searching.');
    input.current?.focus();
    input.current?.scrollIntoView({block:'center'});
  }
  async function preview() {
    if (busy || !prompt.trim() || prompt.length > limit) return;
    const query = prompt.trim();
    reset(query);
    setBusy('preview');
    try {
      if (web) {
        const request = [query, 'Research this for ' + county + ' County, Texas. Check public sources, list the reason each prospect fits and exclude previous contacts. Save the Scout search, prospects and drafts in Outreach for review only. Do not schedule or send.'].join('\n\n');
        try {
          await navigator.clipboard.writeText(request);
          setMessage('Copied. Paste into your connected agent chat to start research.');
        } catch {
          setManual(request);
          setMessage('Copy the request below into your connected agent chat.');
        }
      } else {
        const result = await outreachAPI.interpret(org, query, county);
        setAnswer(result);
        if (result.ok) { setTitle(result.title); token.current = ''; }
      }
    } catch {
      setMessage('Could not preview this search. Check your connection and try again.');
    } finally { setBusy(undefined); }
  }
  async function save(anotherCopy = false) {
    if (!answer?.ok || !answer.count || !title.trim() || saved || saving.current) return;
    saving.current = true;
    setBusy('save'); setMessage('');
    try {
      // A retry of a save that may have gone through sends the same request again, which can't make a second list.
      const same = anotherCopy || token.current ? undefined : await findSameList(org, answer.definition);
      if (same) { setTwin(same); return; }
      token.current ||= newRequestId();
      const result = await outreachAPI.create(org, answer.definition, title.trim(), {
        prompt, criteria: (answer.explanation.trim() || answer.title).slice(0, 2000), requestId: token.current,
      });
      setSaved(result.listId);
    } catch {
      setMessage('Save unconfirmed. Check your lists or retry this save.');
    } finally { setBusy(undefined); saving.current = false; }
  }
  return <div className="sc-page">
    <header className="sc-head">
      <h1><Compass size={30} strokeWidth={1.8}/> Scout</h1>
      <label><MapPin size={16}/>
        <select aria-label="Search county" disabled={!!busy || !county} value={county}
          onChange={e => { setCounty(e.target.value); reset(prompt); }}>
          {!county && <option value="">{countyError ? 'Unavailable' : 'Loading…'}</option>}
          {available.map(c => <option key={c} value={c}>{c} County, TX</option>)}
        </select>
      </label>
    </header>
    {countyError && <p role="alert">Could not load counties. <button className="sc-link" onClick={() => setRestart(n => n+1)}>Retry</button></p>}
    <section className="sc-hero" aria-label="New search">
      <Contours />
      <h2>Who are you looking for?</h2>
      <p>{web ? 'Describe a buying signal or an offer. Copy your request into your agent chat for web research.' :
        'Describe the owners or properties you want to find in county records.'}</p>
      <div className="sc-box">
        <textarea aria-label="Describe your prospects" ref={input} rows={3} value={prompt} disabled={!!busy}
          placeholder={web ? 'Find property managers hiring maintenance crews…' : 'Find rental investors who own at least three homes…'}
          onChange={e => reset(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && county && !countyError) void preview();
          }}/>
        <div className="sc-tools">
          <div className="sc-modes">
            <button disabled={!!busy} aria-pressed={!web} onClick={() => {setWeb(false); reset(prompt);}}><Building2 size={16}/> County records</button>
            <button disabled={!!busy} aria-pressed={web} onClick={() => {setWeb(true); reset(prompt);}}><Globe2 size={16}/> Agent research</button>
          </div>
          <div className="sc-actions">
            {prompt && <button className="sc-mic" aria-label="Clear search" disabled={!!busy} onClick={() => reset('')}><X size={18}/></button>}
            <Dictate key={`${web}-${county}-${!!busy}`} disabled={!!busy}
              onText={text => {setPrompt(old => [old.trim(), text].filter(Boolean).join(' ')); setAnswer(undefined); setSaved(''); setMessage(''); setManual('');}}
              onHelp={() => {input.current?.focus(); setMessage('Use the microphone on your keyboard to dictate, or type your search.');}}/>
            <button className="sc-primary" disabled={!county || countyError || !prompt.trim() || !!busy || prompt.length > limit} onClick={preview}>
              {web ? <Copy size={17}/> : <Search size={17}/>}
              {busy === 'preview' ? 'Working…' : web ? 'Copy request' : 'Preview matches'}
            </button>
          </div>
        </div>
      </div>
      {prompt.length > limit && <p role="alert">Shorten your request to {limit} characters. Your text is still here.</p>}
      {message && <p role="status">{message}</p>}
      {manual && <textarea aria-label="Request to copy" rows={6} readOnly value={manual} onFocus={e => e.target.select()}/>}
      {!answer && <div className="sc-examples"><span>Try</span>{examples.map(x =>
        <button key={x.text} disabled={!!busy} onClick={() => { reset(web ? x.web : x.county); input.current?.focus(); }}>
          <x.Icon size={15}/>{x.text}
        </button>)}</div>}
    </section>
    {answer && <section className="sc-results" aria-label="Search preview">
      {!answer.ok ? <><p>{answer.explanation}</p><button className="sc-link" onClick={() => { setWeb(true); reset(prompt); }}>Try agent research <ArrowRight size={16}/></button></> :
        <>
          <h2>{answer.count.toLocaleString()} {answer.count === 1 ? 'match' : 'matches'} in {answer.definition.county} County</h2>
          <p>{answer.explanation} {answer.note}</p>
          {answer.count > 0 ? <>
            <ul>{answer.preview.map(row => <li key={row.key}><strong>{row.name}</strong><span>{row.why}</span></li>)}</ul>
            <p>Saving adds the search and {answer.count.toLocaleString()} prospects to Outreach. No emails are created or sent.</p>
            {!saved && twin ? <AlreadyHaveList list={twin} busy={!!busy} onOpen={() => navigate('/outreach/'+twin.id)} onSaveAnyway={() => void save(true)}/> :
              saved ? <Link to={'/outreach/'+saved} className="sc-link" role="status">Saved · Open in Outreach <ArrowUpRight size={18}/></Link> :
              <div className="sc-save">
                <label>List name<input maxLength={100} disabled={!!busy} value={title} onChange={e => setTitle(e.target.value)}/></label>
                <button disabled={!title.trim() || !!busy} className="sc-primary" onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Save to Outreach'}<ArrowRight size={17}/></button>
              </div>}
          </> : <p>Try fewer filters or a different county.</p>}
        </>}
    </section>}
    <WeeklyResearch org={org} lists={lists} listsError={loadError} retryLists={() => setRestart(n => n+1)}/>
    <ScoutLibrary lists={lists} error={loadError} retry={() => setRestart(n => n+1)} reuse={reuse} busy={!!busy || !county}/>
  </div>;
}
