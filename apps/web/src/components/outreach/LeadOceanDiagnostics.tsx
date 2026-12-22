const reasons: Record<string, string> = {
  employer: 'Current company matches',
  address: 'Address matches a local record',
  masked: 'Full identity unavailable',
  weakName: 'Name needs more evidence',
  weakLocation: 'Location needs more evidence',
  weakAffiliation: 'No clear link to the investor',
  ambiguous: 'Several profiles could match',
  unsafe: 'Role or identity is ineligible',
  invalidId: 'Missing or inconsistent profile ID',
  suppressed: 'Contact is suppressed',
  nameMismatch: 'Name conflicts with the filing',
  locationMismatch: 'Location conflicts with the filing',
  former: 'No longer at the company',
  noFields: 'Profile lacks the requested phone or email',
};
const searchLabels = {
  oceanPriorSearches: 'Searches in the previous run',
  oceanCounts: 'Free checks of search size',
  oceanRefined: 'Searches broadened or narrowed',
  oceanEmpty: 'Searches with no results',
  oceanCapped: 'Too many results for a complete match check',
  oceanSearches: 'Profile searches',
  oceanReuse: 'Searches reused',
  oceanReusedEmpty: 'Reused searches with no results',
  oceanReusedCapped: 'Reused searches with too many results',
  oceanReturned: 'Profiles returned before reuse',
  oceanMasked: 'Masked profiles without a full check',
  oceanEnriched: 'Profiles enriched',
  oceanRevealRejected: 'Identity failed the full profile check',
  oceanNoContacts: 'No usable contacts after enrichment',
  oceanNoMatch: 'No confirmed contact',
  oceanError: 'Unavailable lookups',
  oceanSkipped: 'Skipped investor records',
  oceanReserved: 'Maximum free records reserved across runs',
};

const missing = {
  oceanMissingName: 'Full name',
  oceanMissingEmployer: 'Current employer',
  oceanMissingCity: 'City',
  oceanMissingState: 'State',
  oceanMissingStreetZip: 'Street or ZIP code',
};
type Stats = Record<string, number>;
const count = (n = 0) => n.toLocaleString('en-US');
const reasonLabels = Object.fromEntries(Object.entries(reasons).map(([code, label]) =>
  ['oceanReason' + code[0].toUpperCase() + code.slice(1), label]));

// Only display the controlled vocabulary. Each profile index belongs to one
// investor review, so totals never mix profiles from unrelated businesses.
function profileReasons(stats: Stats) {
  const rows: Record<string, string> = {};
  for (const key of Object.keys(stats).sort()) {
    const match = /^oceanProfile([1-5])_(confirmed|probable|rejected|masked)_([a-zA-Z]+)$/.exec(key);
    if (!match || !Object.prototype.hasOwnProperty.call(reasons, match[3])) continue;
    rows[key] = 'Profile ' + match[1] + ' · ' + match[2] + ' · ' + reasons[match[3]];
  }
  return rows;
}

function Breakdown({ title, labels, stats }: { title: string; labels: Record<string, string>; stats: Stats }) {
  const rows = Object.entries(labels).filter(([key]) =>
    stats[key] > 0 || (key === 'oceanEnriched' && (stats.oceanSearches || stats.oceanCounts)));
  if (!rows.length) return null;
  return <div>
    <p className="mb-1 font-medium text-white">{title}</p>
    <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
      {rows.map(([key, label]) => <div className="contents" key={key}>
        <dt>{label}</dt><dd className="text-white tabular-nums">{key.startsWith('oceanProfile') && stats[key] === 1 ? '' : count(stats[key])}</dd>
      </div>)}
    </dl>
  </div>;
}

export function LeadOceanDiagnostics({ stats, investor = false }: { stats: Stats; investor?: boolean }) {
  const hasDetails = !!(stats.oceanV2 || stats.oceanCounts || stats.oceanConfirmed || stats.oceanProbable ||
    stats.oceanRejected || stats.oceanMasked);
  if (!Object.keys(searchLabels).some(key => stats[key] > 0) &&
      !(stats.oceanConfirmed || stats.oceanProbable || stats.oceanRejected)) return null;
  const profiles = investor ? profileReasons(stats) : {};
  return <details className="my-1">
    <summary className="cursor-pointer py-1 text-[#99caff]">
      {investor ? 'LeadOcean profile review' : 'LeadOcean match details'}
      {hasDetails && <span className="text-gray-300 tabular-nums"> · {count(stats.oceanConfirmed)} confirmed · {count(stats.oceanProbable)} probable · {count(stats.oceanRejected)} rejected</span>}
    </summary>
    <div className="space-y-2 py-1 text-xs">
      {hasDetails
        ? <p className="text-gray-400">Counts reflect profile checks. The same person can appear for several investors. Only confirmed matches can supply contact details.</p>
        : !!(stats.oceanSearches || stats.oceanReuse || stats.oceanNoMatch) && <p className="text-gray-400">This earlier run did not record match reasons.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Breakdown title="Search and enrichment" labels={searchLabels} stats={stats}/>
        <Breakdown title="Why profiles matched or fell short" labels={Object.keys(profiles).length ? profiles : reasonLabels} stats={stats}/>
        <Breakdown title="Missing fields on search profiles" labels={missing} stats={stats}/>
      </div>
    </div>
  </details>;
}
