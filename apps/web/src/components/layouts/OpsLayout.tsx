import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Building2, ChevronDown, LogOut, Moon, Sun } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { isStaff, isSuperAdmin } from '../../lib/roles';
import { usePaymentsMode } from '../../lib/live';
import { OpsErrorBoundary } from '../ops/OpsErrorBoundary';
import { HOME_PATH } from '../../config/features';

/**
 * The frame for the platform side. Nothing of a company's in it: no
 * company switcher, no tiles, no wallet. A thin bar with the name, and a
 * menu to switch to your own company (if you have one) or sign out.
 */
export const OpsLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, signOut } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const location = useLocation();
  const hasCompany = Boolean(user?.organizationId);
  const recruiting = location.pathname.startsWith('/ops/recruiting');
  const onOps = location.pathname.startsWith('/ops');
  const ownerOps = onOps && isSuperAdmin(user);
  const automations = location.pathname.startsWith('/ops/automations');
  const payments = usePaymentsMode<{ playMoney: boolean }>();
  const name = user?.name || user?.email || 'You';

  return (
    <div className="min-h-screen bg-[#0A0A0A] text-white" data-testid="ops-layout">
      <header className="sticky top-0 z-40 border-b border-[#2A2A2A] bg-[#0A0A0A]/95 backdrop-blur">
        <div className={`flex items-center justify-between px-4 md:px-6 ${ownerOps ? 'flex-wrap gap-x-2 py-1.5 md:flex-nowrap md:h-12 md:py-0' : 'h-12'}`}>
          <span className="flex items-center gap-2 text-sm">
            <span className="font-semibold tracking-tight">Webb Leads</span>
            <span className="text-xs px-1.5 py-0.5 rounded border border-[#336699]/60 bg-[#336699]/15 text-[#cfe2f5]">Ops</span>
            <span className={`hidden ${ownerOps ? 'lg:inline' : 'md:inline'} text-gray-500`}>· {isSuperAdmin(user) ? 'platform owner' : user?.role === 'caller' ? 'caller' : 'staff'}</span>
          </span>
          {isStaff(user) && onOps && (
            <nav className={`flex rounded border border-[#333] overflow-hidden text-sm ${ownerOps ? 'order-last mt-1.5 w-full md:order-none md:mt-0 md:w-auto' : ''}`} aria-label="Ops workspace">
              {(
                [
                  ['/ops', 'Leads', !recruiting && !automations],
                  ['/ops/recruiting', 'Recruiting', recruiting],
                  ...(ownerOps ? [['/ops/automations', 'Automations', automations] as const] : []),
                ] as const
              ).map(([to, label, active]) => (
                <Link
                  key={to}
                  to={to}
                  aria-current={active ? 'page' : undefined}
                  className={`${ownerOps ? 'flex-auto text-center py-2 px-1 md:py-1.5 md:px-3' : 'px-3 py-1'} whitespace-nowrap ${active ? 'bg-[#336699] text-white' : 'text-gray-300 [@media(hover:hover)]:hover:bg-[#222]'}`}
                >
                  {label}
                </Link>
              ))}
            </nav>
          )}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-haspopup="menu"
              aria-expanded={open}
              className="flex items-center gap-2 text-sm text-gray-300 hover:text-white px-2 py-1 rounded"
            >
              <span className="w-6 h-6 rounded-full bg-[#336699] text-white text-xs flex items-center justify-center uppercase">{name.slice(0, 1)}</span>
              <span className="hidden sm:inline max-w-[12rem] truncate">{name}</span>
              <ChevronDown className="w-4 h-4" />
            </button>
            {open && (
              <div role="menu" className="absolute right-0 mt-1 w-56 rounded border border-[#333] bg-[#161616] shadow-xl overflow-hidden">
                {hasCompany && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      // The company side's home (Leads). The old dashboard is switched off and sends staff back to Ops.
                      navigate(HOME_PATH, { state: { home: true } });
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-gray-200 hover:bg-[#222] text-left"
                  >
                    <Building2 className="w-4 h-4 text-gray-500" />
                    Switch to my company
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    toggleTheme();
                    setOpen(false);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-gray-200 hover:bg-[#222] text-left"
                >
                  {theme === 'dark' ? <Sun className="w-4 h-4 text-gray-500" /> : <Moon className="w-4 h-4 text-gray-500" />}
                  {theme === 'dark' ? 'Light mode' : 'Dark mode'}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => signOut()}
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-gray-200 hover:bg-[#222] text-left border-t border-[#2A2A2A]"
                >
                  <LogOut className="w-4 h-4 text-gray-500" />
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      {payments?.playMoney && (
        <p role="status" data-testid="test-mode" className="px-4 md:px-6 py-1.5 text-xs text-amber-200 bg-amber-500/10 border-b border-amber-500/30">
          Payments are in test mode: every balance is play money until Stripe is connected. No real money has moved.
        </p>
      )}
      <main>
        <OpsErrorBoundary>{children}</OpsErrorBoundary>
      </main>
    </div>
  );
};
