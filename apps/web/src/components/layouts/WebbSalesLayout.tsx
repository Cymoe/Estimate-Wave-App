import { startTransition, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, LogOut, Moon, Settings, Shield, Sun } from 'lucide-react';
import { HOME_PATH } from '../../config/features';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { leadsAPI, organizationsAPI } from '../../lib/api';
import { isRealEstate, RE_SELLERS } from '../../lib/realEstate';
import { isWebbSales, WEBB_TODAY } from '../../lib/webbSales';
import { SalesMenu } from '../outreach/OutreachViews';
import type { DashboardOrganization } from './DashboardLayout';

/** A normal staff sign-in still opens Ops unless the selected company is the sales workspace or a real estate account. */
export function StaffHome() {
  const [destination, setDestination] = useState('');
  useEffect(() => {
    let stale = false;
    const resolve = async () => {
      try {
        const companies = await organizationsAPI.list();
        const saved = localStorage.getItem('selectedOrgId');
        const selected = companies.find((o: { _id: string }) => o._id === saved) ?? companies[0];
        if (!stale) setDestination(isWebbSales(selected) ? WEBB_TODAY : isRealEstate(selected) ? RE_SELLERS : '/ops');
      } catch {
        if (!stale) setDestination('/ops');
      }
    };
    void resolve();
    return () => { stale = true; };
  }, []);
  return destination ? <Navigate to={destination} replace /> : null;
}

type Props = {
  selectedOrg: DashboardOrganization;
  organizations: DashboardOrganization[];
  chooseOrg: (org: DashboardOrganization) => void;
  children: ReactNode;
};

/** Preserve a lead alert for another company, without opening Leads for the internal account. */
function LeadAlert({ id, organizations, chooseOrg }: Pick<Props, 'organizations' | 'chooseOrg'> & { id: string }) {
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let stale = false;
    leadsAPI.companyOf(id).then(owner => {
      if (stale) return;
      const company = organizations.find(org => org.id === owner?.organizationId);
      if (company && !isWebbSales(company)) chooseOrg(company);
      else setUnavailable(true);
    }).catch(() => { if (!stale) setUnavailable(true); });
    return () => { stale = true; };
  }, [id, organizations, chooseOrg]);
  return unavailable ? <Navigate to={WEBB_TODAY} replace /> : null;
}

export const menuRow = 'w-full flex items-center gap-2 px-4 min-h-[44px] text-sm text-gray-200 hover:bg-[#222]';

function ProfileMenu({ rows }: { rows?: (close: () => void) => ReactNode }) {
  const { user, signOut } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const name = user?.name || user?.email || 'Account';
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div ref={menu} className="relative" onKeyDown={e => {
      if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    }} onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button type="button" ref={trigger} aria-label="Account menu" aria-expanded={open}
        onClick={() => setOpen(!open)} className="flex items-center justify-center min-w-[44px] min-h-[44px] gap-2 text-sm">
        <span className="flex items-center justify-center h-7 w-7 rounded-full bg-[#336699] text-white uppercase">{name[0]}</span>
        <span className="hidden sm:inline max-w-[12rem] truncate">{name}</span>
        <ChevronDown className="h-4 w-4 text-gray-400" aria-hidden />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-0.5 py-1 w-56 rounded border border-[#333] bg-[#161616] shadow-xl">
          {rows?.(() => setOpen(false))}
          <Link to="/settings/organization" className={menuRow} onClick={() => setOpen(false)}><Settings size={16} aria-hidden />Company settings</Link>
          <Link to="/ops" className={menuRow}><Shield size={16} aria-hidden />Platform Ops</Link>
          <button type="button" className={menuRow} onClick={() => { toggleTheme(); setOpen(false); }}>
            {theme === 'dark' ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
            {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          <button type="button" className={menuRow} onClick={() => signOut()}><LogOut size={16} aria-hidden />Sign out</button>
        </div>
      )}
    </div>
  );
}

/** Company-side frame only. Public links and the platform's own Ops routes stay independent. */
export function WebbSalesLayout({ selectedOrg, organizations, chooseOrg, children }: Props) {
  const { pathname, search } = useLocation();
  if (!/^\/outreach(?:\/|$)/.test(pathname) && !/^\/settings\/organization\/?$/.test(pathname)) {
    const lead = /^\/leads\/?$/.test(pathname) && new URLSearchParams(search).get('lead');
    if (lead) return <LeadAlert key={lead} id={lead} organizations={organizations} chooseOrg={chooseOrg} />;
    return <Navigate to={WEBB_TODAY} replace />;
  }
  return (
    <AccountFrame selectedOrg={selectedOrg} organizations={organizations} chooseOrg={chooseOrg} crumb={<>
      <span className="text-gray-500" aria-hidden>/</span>
      <Link to={WEBB_TODAY} className="flex items-center min-h-[44px] font-medium text-gray-200 hover:text-white">Outreach</Link>
    </>}>
      <SalesMenu>{children}</SalesMenu>
    </AccountFrame>
  );
}

/** The bar across the top of an account with a menu of its own: which company, a way to the others, and the person's menu. */
export function AccountFrame({ selectedOrg, organizations, chooseOrg, crumb, under, rows, children }: Props & {
  crumb?: ReactNode; under?: string; rows?: (close: () => void) => ReactNode;
}) {
  const navigate = useNavigate();
  const switchTo = (id: string) => {
    const target = organizations.find(org => org.id === id);
    if (!target || id === selectedOrg.id) return;
    localStorage.setItem('selectedOrgId', target.id);
    startTransition(() => {
      chooseOrg(target);
      // The sales workspace and real estate accounts have a home of their own, which choosing them opens.
      if (!isWebbSales(target) && !isRealEstate(target)) navigate(HOME_PATH, { replace: true });
    });
  };
  return (
    <div className="min-h-[100dvh] md:h-[100dvh] flex flex-col bg-black text-white">
      <header className="sticky top-0 z-40 flex shrink-0 items-center justify-between h-[69px] md:h-12 px-3 md:px-6 gap-2 border-b border-[#333] bg-[#111]">
        <div className="flex items-center gap-2 min-w-0 text-sm">
          <label className="relative flex items-center gap-2 min-h-[44px] min-w-0 font-semibold tracking-tight rounded focus-within:ring-2 focus-within:ring-[#7fb0e0]">
            <span className="flex items-center justify-center w-7 h-7 shrink-0 rounded-lg bg-[#336699] text-white" aria-hidden>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path d="M2 6l5 13 5-11 5 11 5-13" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="min-w-0">
              <span className="block truncate">{selectedOrg.name}</span>
              {under && <span className="block text-xs leading-tight font-normal text-gray-400">{under}</span>}
            </span>
            {organizations.length > 1 && <>
              <ChevronDown className="h-4 w-4 shrink-0 text-gray-400" aria-hidden />
              <select aria-label="Switch company" value={selectedOrg.id} onChange={e => switchTo(e.target.value)}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0 text-base">
                {organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
              </select>
            </>}
          </label>
          {crumb}
        </div>
        <ProfileMenu rows={rows} />
      </header>
      {children}
    </div>
  );
}
