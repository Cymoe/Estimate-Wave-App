import { useState, type ReactNode } from 'react';
import { Navigate, Link, useLocation } from 'react-router-dom';
import { Home, Kanban, LayoutList, MessagesSquare, UserPlus, Users, Wallet } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useWallet } from '../../lib/live';
import { RE_BUYERS, RE_DEALS, RE_LISTS, RE_SELLERS, realEstateHome } from '../../lib/realEstate';
import { isStaff } from '../../lib/roles';
import { CONVERSATIONS, useWaiting } from '../../lib/conversations';
import { money } from '../market/wallet';
import { fundErrorText, openFundingPage } from '../market/WalletBar';
import { SideMenu } from '../outreach/OutreachViews';
import type { DashboardOrganization } from './DashboardLayout';
import { AccountFrame, menuRow } from './WebbSalesLayout';

/** What this account's own menu has besides settings: its money, and the replies that came in. */
function AccountRows({ organizationId, close }: { organizationId: string; close: () => void }) {
  const wallet = useWallet<{ balanceCents: number }>(organizationId);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button type="button" className={menuRow} onClick={() => openFundingPage(organizationId).catch((err) => setError(fundErrorText(err)))}>
        <Wallet size={16} aria-hidden />Wallet{wallet && `: ${money(wallet.balanceCents)}`}
      </button>
      {error && <p role="alert" className="px-4 pb-2 text-xs text-red-300">{error}</p>}
      <Link to="/leads" className={menuRow} onClick={close}><UserPlus size={16} aria-hidden />Leads and replies</Link>
    </>
  );
}

/** Real estate accounts: the same frame as Webb Leads, with find sellers, lists, deals and buyers. */
export function RealEstateLayout({ selectedOrg, organizations, chooseOrg, children }: {
  selectedOrg: DashboardOrganization;
  organizations: DashboardOrganization[];
  chooseOrg: (org: DashboardOrganization) => void;
  children: ReactNode;
}) {
  const { user } = useAuth();
  const staff = isStaff(user);
  const waiting = useWaiting(selectedOrg.id);
  const { pathname, search, state } = useLocation();
  // Estimates, projects, bids and the rest have no place here. Leads stays: a reply to an email arrives there.
  if ((state?.home && pathname === '/leads') || !/^\/(outreach|leads)(\/|$)/.test(pathname) && !/^\/settings\/organization\/?$/.test(pathname)) return <Navigate to={realEstateHome(staff)} replace />;
  const params = new URLSearchParams(search);
  const view = params.get('view');
  const active = !/^\/outreach(\/|$)/.test(pathname) || /^\/outreach\/sources\/?$/.test(pathname)
    ? undefined
    : params.get('sellers') === '1' ? (view === 'cash' ? 'buyers' : 'sellers') : view === 'deals' ? 'deals' : view === 'conversations' ? 'conversations' : 'lists';
  const items = [
    ...(staff ? [['sellers', 'Find sellers', RE_SELLERS, Home] as const] : []),
    ['lists', 'My lists', RE_LISTS, LayoutList] as const,
    ['deals', 'Deals', RE_DEALS, Kanban] as const,
    ['conversations', 'Conversations', CONVERSATIONS, MessagesSquare] as const,
    ...(staff ? [['buyers', 'Buyers', RE_BUYERS, Users] as const] : []),
  ].map(([key, label, to, Icon]) => ({ key, label, to, Icon, badge: key === 'conversations' ? waiting : undefined }));
  return (
    <AccountFrame selectedOrg={selectedOrg} organizations={organizations} chooseOrg={chooseOrg} under="Real estate"
      rows={(close) => <AccountRows organizationId={selectedOrg.id} close={close} />}>
      <SideMenu label="Real estate" items={items} active={active}>{children}</SideMenu>
    </AccountFrame>
  );
}
