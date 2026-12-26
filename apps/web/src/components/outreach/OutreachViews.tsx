import { LayoutList, Phone } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { OUTREACH_CALLS } from '../../lib/roles';

/** The same calling tools are available from a linked list or across all trades. */
export function OutreachViews({ calls, trade, listId, org }: {
  calls?: boolean; trade?: string; listId?: string; org?: string;
}) {
  const { state } = useLocation();
  const origin = calls && org && state?.outreachOrg === org ? state?.outreachList : listId;
  const listsUrl = typeof origin === 'string' && /^[a-zA-Z0-9_-]+$/.test(origin) ? `/outreach/${origin}` : '/outreach';
  const callsUrl = trade ? `${OUTREACH_CALLS}&trade=${encodeURIComponent(trade)}` : OUTREACH_CALLS;
  const item = (active: boolean) => `inline-flex items-center justify-center gap-2 px-3 min-h-[44px] text-sm font-medium ${active ? 'bg-[#336699] text-white' : 'text-gray-300 hover:text-white hover:bg-[#2A2A2A]'}`;
  return (
    <nav className="inline-flex shrink-0 rounded border border-[#333] bg-[#161616] overflow-hidden" aria-label="Outreach views">
      {calls ? (
        <Link to={listsUrl} className={item(false)}><LayoutList className="w-4 h-4" aria-hidden />Lists</Link>
      ) : (
        <span className={item(true)} aria-current="page"><LayoutList className="w-4 h-4" aria-hidden />Lists</span>
      )}
      {calls ? (
        <span className={item(true)} aria-current="page"><Phone className="w-4 h-4" aria-hidden />Calls</span>
      ) : (
        <Link to={callsUrl} state={{ outreachOrg: org, outreachList: listId }} className={item(false)}>
          <Phone className="w-4 h-4" aria-hidden />Calls
        </Link>
      )}
    </nav>
  );
}
