import { useEffect, useState } from 'react';
import { LeadOceanDiagnostics } from './LeadOceanDiagnostics';
import { outreachAPI, type OutreachContact } from '../../lib/api';

const number = (n: number) => n.toLocaleString('en-US');
const button = 'border border-[#446283] text-[#99caff] px-3 min-h-[42px] hover:bg-[#336699]/20 disabled:opacity-50';

type Props = { organizationId: string; listId: string; rows: OutreachContact[] };

/** Historical evidence only. Never bind an organization-wide report to an unrelated list. */
export function SavedMatches(props: Props) {
  const { organizationId, listId } = props;
  const [report, setReport] = useState<{ stats: Record<string, number>; evidence: boolean }>();
  useEffect(() => {
    setReport(undefined);
    if (!listId) return;
    return outreachAPI.watchCompanyReport(organizationId, listId, value => setReport(value ?? undefined), () => setReport(undefined));
  }, [organizationId, listId]);
  return report && <CompanyReport key={listId} {...props} {...report} />;
}

const reportLabels: Record<string,string>={
  oceanNames:'LeadOcean · Distinct names',oceanTotal:'LeadOcean · Investor records to check',oceanRows:'LeadOcean · Investor records reviewed',
  oceanVerified:'LeadOcean · Verified emails added',oceanHeld:'LeadOcean · New private phone holds',oceanPending:'LeadOcean · Emails awaiting verification',
  officerPlanned:'Records needing public searches',officerWithPages:'Records with public results',
  officerTotal:'Investor records to check',officerNames:'Distinct decision-maker names',officerRows:'Investor records reviewed',
  officerHeld:'New private phone holds',officerVerified:'New verified emails',officerPending:'New emails queued for verification',
  officerBlocked:'Duplicate or suppressed candidates',officerSkipped:'Records skipped',officerUnclear:'Unclear identity or intermediary',
  officerLimited:'Free person search limit',officerNoMatch:'No corroborated personal contact',officerStarter:'Person searches with Exa Starter',
  officerKeyless:'Keyless person searches',officerPages:'Person search results',officerReuse:'Duplicate searches avoided',
  officerAlreadyHeld:'Awaiting an existing verification',officerError:'Interrupted person lookups',officerSearchError:'Unavailable person searches',
  officerTimeout:'Person search timeouts',officerRejectedEmail:'Invalid or inconclusive emails',officerAmbiguousEmail:'Conflicting email matches',
  officerAmbiguousPhone:'Conflicting phone matches',linkedOwners:'Related owner records',linkedCompanies:'Related companies',
  linkedHomestead:'Matching homesteads',linkedFamily:'Companies linked by filing',linkedSponsor:'Matching license sponsors',
  linkedPermits:'Related owner permits',linkedLicense:'Matching licenses',linkedParcels:'Related property addresses',
  linkedPhones:'Phone matches in saved records',linkedEmails:'Email matches in saved records',
  parcels:'Parcel records read', addresses:'Property addresses checked', permits:'Permits read', ownerMatches:'Owner contacts on permits',
  pages:'Search results reviewed', domainHint:'Possible company websites',affiliationConfirmed:'Officer affiliations confirmed',
  phoneCandidate:'Phone candidates', emailCandidate:'Email candidates', pendingEmail:'Waiting for email verification',
  invalidEmail:'Invalid email',inconclusiveEmail:'Inconclusive email',locationMissing:'Missing or ambiguous location',
  workerError:'Interrupted lookups',workerTimeout:'Timed out',noCorroboration:'Searches without a corroborated contact',
  noConfirmedDomain:'No confirmed website', ambiguousPhone:'Multiple phone lines',mailboxMismatch:'Mailbox did not match',
  phoneDuplicateOrBlocked:'Duplicate or suppressed phone',emailDuplicateOrBlocked:'Duplicate or suppressed email',
  phoneMalformed:'Unrecognized number',phoneFlagged:'Flagged number',exhausted:'Free sources exhausted',recovered:'Recheck verified',
};
const labels:Record<string,string>={candidate:'Candidate',attempt:'Searches',limited:'Limited or on cooldown',held:'Held phone',verified:'Verified email',verifier:'Email checks',recheck:'Rechecks',timeout:'Timed out',error:'Unavailable'};
const sourceLabels:Record<string,string>={'officer-affiliation':'Name and affiliation','officer-records':'Related records','officer-license':'License','officer-permit':'Related permit',starter:'Exa Starter',exa:'Exa',tdlr:'Texas TDLR',chamber:'Midland Chamber', 'portfolio-permits':'Portfolio permits','officer-address':'Name and address','treg-companies-enrich':'Treg company data','treg-people-email-verify':'Treg email verification',akta:'Akta',companyenrich:'CompanyEnrich',dropleads:'Dropleads',forager:'Forager',jobspipe:'JobsPipe'};
function Counts({stats}:{stats:Record<string,number>}){
  return <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xs">
    {Object.entries(stats).filter(([k,n])=>n>0&&k!=='awaitingVerification'&&(!k.startsWith('ocean')||reportLabels[k])).sort(([a],[b])=>a.localeCompare(b)).map(([k,n])=>{
      const [kind,...rest]=k.split('-'), source=rest.join('-');
      return <div key={k} className="contents"><dt className="break-words">{reportLabels[k]??[labels[kind]??kind,sourceLabels[source]??source.replace(/-/g,' ')].join(' · ')}</dt>
      <dd className="text-white tabular-nums">{number(n)}</dd></div>;
    })}
  </dl>;
}
function CompanyReport({stats,evidence,rows,organizationId,listId}:{stats:Record<string,number>;evidence:boolean;rows:OutreachContact[];organizationId:string;listId:string}){
  const [id,select]=useState('');
  const [result,set]=useState<Awaited<ReturnType<typeof outreachAPI.fieldReview>>>();
  const [failed,fail]=useState(false);
  const [refresh,update]=useState(0);
  type Review = Awaited<ReturnType<typeof outreachAPI.reviewSavedOcean>>['rows'][number];
  const [saved, setSaved] = useState<Map<string, Review>>();
  const [progress, setProgress] = useState('');
  const [message, setMessage] = useState('');
  const selected = saved?.get(id);
  const recheck = async () => {
    setSaved(undefined);
    setMessage('');
    setProgress('Rechecking saved profiles…');
    const results = new Map<string, Review>();
    let after: string | undefined;
    let unavailable = 0;
    try {
      do {
        const page = await outreachAPI.reviewSavedOcean(organizationId, listId, after);
        for (const item of page.rows) results.set(item.contactId, item);
        unavailable += page.unavailable;
        setProgress(number(results.size) + ' investor records rechecked…');
        after = page.next ?? undefined;
      } while (after);
      setSaved(results);
      const confirmed = [...results.values()].filter(r => r.stats.oceanConfirmed > 0).length;
      setMessage((results.size
        ? number(results.size) + ' investor records rechecked · ' + number(confirmed) + ' with a confirmed identity. Select an investor below to see the evidence.'
        : 'No eligible saved profiles remain.') +
        (unavailable ? ' ' + number(unavailable) + ' unavailable or changed.' : ''));
    } catch {
      setMessage('Saved review unavailable. Check your admin access and try again.');
    } finally {
      setProgress('');
    }
  };
  useEffect(()=>{
    let current=true;
    set(undefined);fail(false);
    if(id)void outreachAPI.fieldReview(organizationId,listId,id).then(r=>{if(current)set(r);},()=>{if(current)fail(true);});
    return ()=>{current=false;};
  },[id,organizationId,listId,refresh]);
  return <details className="basis-full min-w-0 border border-[#334556] px-3 py-2 text-gray-300">
    <summary className="cursor-pointer text-[#99caff] py-1">Saved decision-maker matches</summary>
    <p className="my-2 text-xs text-gray-400">Historical counts include retries. A single investor may have several candidates.</p>
    <LeadOceanDiagnostics stats={stats}/>
    <Counts stats={stats}/>
    {evidence ? <div className="my-3 space-y-2 text-xs">
      <button className={button} disabled={!!progress} type="button" onClick={recheck}>Recheck saved matches</button>
      <p>Compare this list’s saved profiles with current records. Evidence expires after 14 days. No credits, contact reveals or changes to your list.</p>
      <p role="status">{progress || message}</p>
    </div> : !!stats.oceanProbable && <p className="my-2 text-xs text-gray-400">This run has no saved profiles to recheck.</p>}
    <label className="block mt-4 text-white">Review one investor
      <select value={id} onChange={e=>select(e.target.value)} className="block mt-1 w-full text-sm bg-black border border-[#334556] p-2">
        <option value="">Choose an investor</option>
        {rows.map(r=><option key={r.id} value={r.id}>{r.company??r.name}</option>)}
      </select>
    </label>
    {id&&<div className="mt-2 space-y-2">
      <p>{failed?'Report unavailable':result===undefined?'Loading…':result===null?'No saved report for this investor.':result.result+' · '+new Date(result.at).toLocaleString()}</p>
      {selected && <div className="border-l-2 border-[#75aee5] pl-3">
        <p className="text-white">Local recheck · profile data from {new Date(selected.at).toLocaleDateString()}</p>
        <LeadOceanDiagnostics stats={selected.stats} investor defaultOpen/>
        <p className="text-xs text-gray-400">Any previous report is unchanged.</p>
      </div>}
      {result&&<><LeadOceanDiagnostics stats={result.stats} investor/><Counts stats={result.stats}/></>}
      <button type="button" className={button} onClick={()=>update(n=>n+1)}>Refresh report</button>
    </div>}
  </details>;
}
