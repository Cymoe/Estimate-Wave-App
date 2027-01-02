import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Building2, CalendarDays, Kanban, LayoutList, MessagesSquare, Phone, type LucideIcon } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { WEBB_PIPELINE, WEBB_TODAY } from '../../lib/webbSales';
import { OUTREACH_CALLS } from '../../lib/roles';
import { CONVERSATIONS, useWaiting } from '../../lib/conversations';

/** In Webb Leads, tells the menu which list this is; on the calls view, any account's way back to its lists. */
export function OutreachViews({ calls, trade, listId, org, sales }: {
  sales?: boolean;
  calls?: boolean; trade?: string; listId?: string; org?: string;
}) {
  const { state } = useLocation();
  const origin = calls && org && state?.outreachOrg === org ? state?.outreachList : listId;
  const listsUrl = typeof origin === 'string' && /^[a-zA-Z0-9_-]+$/.test(origin) ? `/outreach/${origin}` : '/outreach';
  const callsUrl = trade ? `${OUTREACH_CALLS}&trade=${encodeURIComponent(trade)}` : OUTREACH_CALLS;
  if (sales) return <SalesMenuLinks listsUrl={listsUrl} callsUrl={callsUrl} org={org} listId={listId} />;
  // Another account only gets here by an old link: the way back to its lists.
  const item = 'inline-flex items-center justify-center gap-2 px-3 min-h-[44px] text-sm font-medium';
  return (
    <nav className="inline-flex shrink-0 rounded border border-[#333] bg-[#161616] overflow-hidden" aria-label="Outreach views">
      <Link to={listsUrl} className={`${item} text-gray-300 hover:text-white hover:bg-[#2A2A2A]`}><LayoutList className="w-4 h-4" aria-hidden />Lists</Link>
      <span className={`${item} bg-[#336699] text-white`} aria-current="page"><Phone className="w-4 h-4" aria-hidden />Calls</span>
    </nav>
  );
}

type MenuLinks = { listsUrl: string; callsUrl: string; org?: string; listId?: string };
const SalesMenuContext = createContext<(links?: MenuLinks) => void>(() => {});

function SalesMenuLinks({ listsUrl, callsUrl, org, listId }: MenuLinks) {
  const report = useContext(SalesMenuContext);
  useEffect(() => {
    report({ listsUrl, callsUrl, org, listId });
    return () => report(undefined);
  }, [report, listsUrl, callsUrl, org, listId]);
  return null;
}

/** Webb Leads' menu: down the left side, or along the bottom of a phone. It stays put while the page beside it changes. */
export function SalesMenu({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  const [links, setLinks] = useState<MenuLinks>();
  const view = new URLSearchParams(search).get('view');
  const home = /^\/outreach\/?$/.test(pathname);
  const active = home ? view ?? 'companies' : /^\/outreach\/(?!sources\/?$)/.test(pathname) ? 'companies' : undefined;
  const waiting = useWaiting(links?.org);
  const items = [
    ['today', 'Today', WEBB_TODAY, CalendarDays],
    ['pipeline', 'Pipeline', WEBB_PIPELINE, Kanban],
    ['companies', 'Companies', links?.listsUrl ?? '/outreach', Building2],
    ['calls', 'Calls', links?.callsUrl ?? OUTREACH_CALLS, Phone],
    ['conversations', 'Conversations', CONVERSATIONS, MessagesSquare],
  ] as const;
  return (
    <SalesMenuContext.Provider value={setLinks}>
      <SideMenu label="Outreach views" active={active}
        items={items.map(([key, label, to, Icon]) => ({ key, label, to, Icon, badge: key === 'conversations' ? waiting : undefined, state: key === 'calls' && links ? { outreachOrg: links.org, outreachList: links.listId } : undefined }))}>
        {children}
      </SideMenu>
    </SalesMenuContext.Provider>
  );
}

/** An account's own menu beside its page: a column on a computer or iPad, a bar along the bottom of a phone. */
export function SideMenu({ label, items, active, children }: {
  label: string; active?: string; children: ReactNode;
  items: ReadonlyArray<{ key: string; label: string; to: string; Icon: LucideIcon; state?: unknown; badge?: string }>;
}) {
  return (
    <div className="flex flex-1 min-h-0 min-w-0">
      <nav aria-label={label} data-sales-menu
        className="sales-menu max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-30 max-md:border-t md:border-r border-[#333] flex md:flex-col justify-around md:justify-start gap-1 md:gap-2 shrink-0 md:w-[84px] p-2 max-md:pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:pt-4">
        {items.map(({ key, label: name, to, Icon, state, badge }) => (
          <Link key={key} to={to} state={state} aria-current={key === active ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-1 rounded-lg h-12 md:h-[58px] max-md:flex-1 min-w-0 ${name.length > 12 ? 'text-[10px]' : 'text-xs'} font-medium ${key === active ? 'bg-[#336699] text-white' : ''}`}>
            <span className="relative"><Icon className="w-5 h-5" aria-hidden />{badge && <span className="absolute -right-4 -top-1.5 rounded-full bg-amber-400 px-1 text-[10px] font-semibold leading-4 text-black" aria-label={`${badge} waiting`}>{badge}</span>}</span>{name}
          </Link>
        ))}
      </nav>
      <main className="min-w-0 flex-1 md:overflow-y-auto max-md:pb-[calc(4rem+env(safe-area-inset-bottom))]">{children}</main>
    </div>
  );
}
