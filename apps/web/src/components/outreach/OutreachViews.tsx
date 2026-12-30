import { LayoutList, Phone } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { WEBB_PIPELINE, WEBB_TODAY } from '../../lib/webbSales';
import { OUTREACH_CALLS } from '../../lib/roles';

/** Webb Leads' tabs on every Outreach view; on the calls view, any account's way back to its lists. */
export function OutreachViews({ calls, trade, listId, org, sales }: {
  sales?: boolean;
  calls?: boolean; trade?: string; listId?: string; org?: string;
}) {
  const { state } = useLocation();
  const origin = calls && org && state?.outreachOrg === org ? state?.outreachList : listId;
  const listsUrl = typeof origin === 'string' && /^[a-zA-Z0-9_-]+$/.test(origin) ? `/outreach/${origin}` : '/outreach';
  const callsUrl = trade ? `${OUTREACH_CALLS}&trade=${encodeURIComponent(trade)}` : OUTREACH_CALLS;
  if (sales) return <SalesNav active={calls ? 'calls' : 'companies'} listsUrl={listsUrl} callsUrl={callsUrl} state={{ outreachOrg: org, outreachList: listId }} />;
  // Another account only gets here by an old link: the way back to its lists.
  const item = 'inline-flex items-center justify-center gap-2 px-3 min-h-[44px] text-sm font-medium';
  return (
    <nav className="inline-flex shrink-0 rounded border border-[#333] bg-[#161616] overflow-hidden" aria-label="Outreach views">
      <Link to={listsUrl} className={`${item} text-gray-300 hover:text-white hover:bg-[#2A2A2A]`}><LayoutList className="w-4 h-4" aria-hidden />Lists</Link>
      <span className={`${item} bg-[#336699] text-white`} aria-current="page"><Phone className="w-4 h-4" aria-hidden />Calls</span>
    </nav>
  );
}

export function SalesNav({ active, listsUrl = '/outreach', callsUrl = OUTREACH_CALLS, state }: {
  active: 'today' | 'pipeline' | 'companies' | 'calls'; listsUrl?: string; callsUrl?: string; state?: unknown;
}) {
  return (
    <nav aria-label="Outreach views" className="flex flex-wrap items-center gap-x-4 sm:gap-x-7 border-b border-[#333]">
      {([['today', 'Today', WEBB_TODAY], ['pipeline', 'Pipeline', WEBB_PIPELINE], ['companies', 'Companies', listsUrl], ['calls', 'Calls', callsUrl]] as const).map(([key, label, to]) => (
        <Link key={key} to={to} state={key === 'calls' ? state : undefined} aria-current={key === active ? 'page' : undefined}
          className={`min-h-[44px] inline-flex items-center border-b-2 font-medium text-sm ${key === active ? 'text-[#8dc2f7] border-[#8dc2f7]' : 'border-transparent text-gray-300 hover:text-white'}`}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
