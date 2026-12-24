import type { OutreachTregActivity } from '../../lib/api';

const routeLabels = new Map([
  ['companies.search', 'Company search'],
  ['companies.enrich', 'Company details'],
  ['companies.autocomplete', 'Company suggestions'],
  ['companies.suggest', 'Company suggestions'],
  ['companies.identify', 'Company identification'],
  ['domain-finder', 'Domain finder'],
  ['people.search', 'People search'],
  ['people.email.find', 'Email finder'],
  ['people.email.verify', 'Email verification'],
  ['people.phone.find', 'Phone finder'],
  ['people.phone.validate', 'Phone validation'],
]);

const providerLabels = new Map([
  ['unknown', 'Unknown provider'], ['hunter', 'Hunter'], ['leadmagic', 'LeadMagic'],
  ['akta', 'Akta'], ['companyenrich', 'CompanyEnrich'], ['forager', 'Forager'],
  ['jobspipe', 'JobsPipe'], ['crustdata', 'Crustdata'], ['quickenrich', 'QuickEnrich'], ['hlrlookup', 'HLR Lookup'], ['dropleads', 'DropLeads'],
]);

const count = (n: number, singular: string, plural = singular + 's') =>
  n.toLocaleString('en-US') + ' ' + (n === 1 ? singular : plural);

function outcomes(row: OutreachTregActivity) {
  return [
    row.hit && count(row.hit, 'hit'),
    row.miss && count(row.miss, 'miss', 'misses'),
    row.unknown && count(row.unknown, 'unknown', 'unknown'),
    row.error && count(row.error, 'error'),
  ].filter(Boolean).join(' · ');
}

/** A Treg route may return a candidate that fails Outreach's own matching or safety checks. */
export function TregProviders({ rows = [], compact = false }: { rows?: OutreachTregActivity[]; compact?: boolean }) {
  const total = rows.reduce((sum, r) => sum + r.hit + r.miss + r.unknown + r.error, 0);
  return (
    <details className={compact ? 'ml-6 text-xs' : 'basis-full min-w-0 text-sm'}>
      <summary className="cursor-pointer py-2.5 text-[#7fb0e0] hover:text-white">
        Treg providers · {total ? count(total, 'call') : 'No calls tracked yet'}
      </summary>
      <p className="text-gray-400">
        {compact
          ? 'This lookup includes steps shared across fields.'
          : 'Across all lists in this organization since tracking began. Earlier lookups have no provider history.'}
      </p>
      {total > 0 && (
        <>
          <p className="text-gray-400">A hit means the provider returned a result. Outreach checks it before saving. Unknown results lack a confirmed outcome.</p>
          <dl className="mt-1 divide-y divide-[#333333]">
            {rows.map((r) => {
              const route = r.route.slice(r.route.indexOf('.') + 1);
              const label = routeLabels.get(route) ?? r.route;
              return (
                <div key={r.provider + '/' + r.route} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 py-1.5">
                  <dt className="text-gray-300 break-words">
                    <span className="font-medium text-white">{providerLabels.get(r.provider) ?? r.provider}</span>
                    {' · '}{label}
                    {label !== r.route && <span className="text-xs text-gray-400 break-all"> · {r.route}</span>}
                  </dt>
                  <dd className="tabular-nums text-gray-300">{outcomes(r)}</dd>
                </div>
              );
            })}
          </dl>
        </>
      )}
    </details>
  );
}
