import { SUPPORT_EMAIL } from '../../../convex/lib/support';
import React, { Suspense, lazy, useState } from 'react';
import { X, ChevronRight, HelpCircle, LogOut, Plus } from 'lucide-react';
import { NavShapeMark } from './NavShapes';
import { usePresence } from '../common/usePresence';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { isStaff, isSuperAdmin } from '../../lib/roles';
// Loaded when opened: it pulls in the application form and its backend calls.
const AddCompanyDialog = lazy(() => import('../settings/AddCompanyDialog').then((m) => ({ default: m.AddCompanyDialog })));
import { WalletTile } from '../market/WalletTile';
import { useTools } from '../market/tools';
import { NO_TRADES_LABEL } from '../settings/tradesLabels';

interface MobileMenuProps {
  isOpen: boolean;
  onClose: () => void;
  selectedOrg: { id: string; name: string; industry: string };
  organizations: { id: string; name: string; industry: string }[];
  onOrgChange: (org: { id: string; name: string; industry: string }) => void;
}

export const MobileMenu: React.FC<MobileMenuProps> = ({
  isOpen,
  onClose,
  selectedOrg,
  organizations,
  onOrgChange
}) => {
  const navigate = useNavigate();
  const { user, signOut } = useAuth();
  const [orgDropdownOpen, setOrgDropdownOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [addingCompany, setAddingCompany] = useState(false);
  // The tools that come with the leads: locked until the company has loaded the lead minimum.
  const { unlocked: toolsOn, loading: toolsLoading } = useTools(selectedOrg.id || undefined);
  const planActive = toolsOn || toolsLoading;
  const dim = planActive ? '' : ' opacity-40 grayscale';

  // Slides in from the left and back out, over a dim that fades.
  const { mounted, shown } = usePresence(isOpen);
  if (!mounted) return null;

  return (
    <div className="md:hidden fixed inset-0 z-[10001]">
      {/* Backdrop */}
      <div
        className={`absolute inset-0 transition-opacity ${shown ? 'opacity-100' : 'opacity-0'}`}
        style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
        onClick={onClose}
      />

      {/* Menu Drawer */}
      <div
        className={`absolute left-0 top-0 bottom-0 w-80 bg-[#1A1A1A] shadow-xl overflow-y-auto transform transition-transform ${
          shown ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-[#333333]">
          <h2 className="text-white font-medium text-lg">Menu</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] -mr-2 hover:bg-[#333333] rounded-[4px] transition-colors"
          >
            <X className="h-5 w-5 text-white" />
          </button>
        </div>

        {/* Organization Selector */}
        <div className="p-4 border-b border-[#333333]">
          <button
            onClick={() => setOrgDropdownOpen(!orgDropdownOpen)}
            className="w-full flex items-center justify-between p-3 bg-[#333333] hover:bg-[#404040] rounded-[4px] transition-colors"
          >
            <div className="text-left">
              <div className="text-white font-medium">{selectedOrg.name}</div>
              <div className={`text-sm ${selectedOrg.industry === NO_TRADES_LABEL ? 'text-amber-300' : 'text-gray-400'}`}>{selectedOrg.industry}</div>
            </div>
            <ChevronRight className={`h-4 w-4 text-gray-400 transition-transform ${orgDropdownOpen ? 'rotate-90' : ''}`} />
          </button>
          
          {orgDropdownOpen && (
            <div className="mt-2 space-y-1">
              {organizations.map(org => (
                <button
                  key={org.id}
                  onClick={() => {
                    onOrgChange(org);
                    setOrgDropdownOpen(false);
                  }}
                  className={`w-full text-left p-3 rounded-[4px] transition-colors ${
                    selectedOrg.id === org.id
                      ? 'bg-[#336699] text-white'
                      : 'hover:bg-[#333333] text-gray-300'
                  }`}
                >
                  <div className="font-medium">{org.name}</div>
                  <div className={`text-sm ${org.industry === NO_TRADES_LABEL ? 'text-amber-300' : 'opacity-70'}`}>{org.industry}</div>
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setOrgDropdownOpen(false);
                  if (isSuperAdmin(user)) {
                    navigate('/ops?new=company');
                    onClose();
                  } else setAddingCompany(true);
                }}
                className="w-full text-left p-3 min-h-[44px] flex items-center gap-2 rounded-[4px] text-[#7fb0e0] hover:bg-[#333333]"
              >
                <Plus className="w-4 h-4" />
                Add another company
              </button>
            </div>
          )}
        </div>

        {/* Navigation Links */}
        <nav className="p-4 space-y-2">


          <NavLink
            to="/leads"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }`
            }
          >
            <NavShapeMark shape="leads" className="w-5 h-5 shrink-0" />
            <span>Leads</span>
          </NavLink>

          <NavLink
            to="/bids"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }`
            }
          >
            <NavShapeMark shape="bids" className="w-5 h-5 shrink-0" />
            <span>Bids</span>
          </NavLink>

          <NavLink
            to="/marketplace"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }`
            }
          >
            <NavShapeMark shape="marketplace" className="w-5 h-5 shrink-0" />
            <span>Marketplace</span>
          </NavLink>

          <NavLink
            to="/vault"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }${dim}`
            }
          >
            <NavShapeMark shape="vault" className="w-5 h-5 shrink-0" />
            <span>The Vault</span>
          </NavLink>

          <NavLink
            to="/report"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }`
            }
          >
            <NavShapeMark shape="report" className="w-5 h-5 shrink-0" />
            <span>Webb Report</span>
          </NavLink>

          <NavLink
            to="/outreach"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }`
            }
          >
            <NavShapeMark shape="outreach" className="w-5 h-5 shrink-0" />
            <span>Outreach</span>
          </NavLink>

          <NavLink
            to="/scout"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }${dim}`
            }
          >
            <NavShapeMark shape="scout" className="w-5 h-5 shrink-0" />
            <span>Scout</span>
          </NavLink>

          {isStaff(user) && (
          <NavLink
            to="/prospects"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }`
            }
          >
            <NavShapeMark shape="prospects" className="w-5 h-5 shrink-0" />
            <span>Prospects</span>
          </NavLink>
          )}

          <NavLink
            to="/work"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }${dim}`
            }
          >
            <NavShapeMark shape="estimates" className="w-5 h-5 shrink-0" />
            <span>Estimates</span>
          </NavLink>

          <NavLink
            to="/projects"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }${dim}`
            }
          >
            <NavShapeMark shape="projects" className="w-5 h-5 shrink-0" />
            <span>Projects</span>
          </NavLink>

          <NavLink
            to="/price-book"
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 p-3 rounded-[4px] transition-colors ${
                isActive
                  ? 'bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 border border-[#336699]/50 text-white'
                  : 'hover:bg-[#333333] text-gray-300'
              }${dim}`
            }
          >
            <NavShapeMark shape="pricebook" className="w-5 h-5 shrink-0" />
            <span>Price Book</span>
          </NavLink>
        </nav>

        {/* User Section: the balance always in view; the account's own items behind a tap on the name, as on the desktop sidebar. */}
        <div className="mt-auto border-t border-[#333333] p-4">
          <WalletTile organizationId={selectedOrg.id || undefined} variant="menu" onOpen={onClose} />
          <button
            type="button"
            onClick={() => setAccountOpen((o) => !o)}
            aria-expanded={accountOpen}
            aria-label="Account"
            className="w-full flex items-center gap-3 p-3 rounded-[4px] hover:bg-[#333333] transition-colors"
          >
            <div className="w-10 h-10 bg-[#336699] rounded-full flex items-center justify-center text-white font-medium shrink-0">
              {(user?.name || user?.email || 'You').charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1 text-left">
              <div className="text-white font-medium truncate">
                {user?.name || user?.email || 'You'}
              </div>
              <div className="text-gray-400 text-sm">{planActive ? '' : 'Tools locked'}</div>
            </div>
            <ChevronRight className={`h-4 w-4 text-gray-400 transition-transform ${accountOpen ? 'rotate-90' : ''}`} />
          </button>

          {/* User Actions */}
          {accountOpen && (
          <div className="space-y-1">
            {isStaff(user) && (
              <button
                onClick={() => {
                  navigate('/ops');
                  onClose();
                }}
                className="w-full text-left p-3 hover:bg-[#333333] rounded-[4px] transition-colors text-gray-300"
              >
                <span>Ops</span>
                <span className="block text-xs text-gray-500">Leads, companies, permits</span>
              </button>
            )}
            <button
              onClick={() => {
                navigate('/settings/organization');
                onClose();
              }}
              className="w-full text-left p-3 hover:bg-[#333333] rounded-[4px] transition-colors text-gray-300"
            >
              <span>Company settings</span>
            </button>

            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              onClick={onClose}
              className="w-full flex items-center gap-3 p-3 hover:bg-[#333333] rounded-[4px] transition-colors text-[#336699]"
            >
              <HelpCircle className="h-4 w-4" />
              <span>Contact support</span>
            </a>

            <div className="border-t border-[#333333] mt-2 pt-2">
              <button
                onClick={async () => {
                  try {
                    await signOut();
                    onClose();
                  } catch (error) {
                    console.error('Error signing out:', error);
                  }
                }}
                className="w-full flex items-center gap-3 p-3 hover:bg-[#333333] rounded-[4px] transition-colors text-gray-300"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
          )}
        </div>
      </div>
      {addingCompany && (
        <Suspense fallback={null}>
          <AddCompanyDialog onClose={() => setAddingCompany(false)} />
        </Suspense>
      )}
    </div>
  );
}; 