import React, { useState, useEffect, useRef, createContext, useCallback, useMemo, startTransition } from 'react';
import { Outlet, useNavigate, useLocation, NavLink } from 'react-router-dom';
import { titleForPath, useRouteTitle } from '../../lib/pageTitle';
import { QuickCreateButton } from '../common/QuickCreateButton';
import { QuickCreateMenu } from '../common/QuickCreateMenu';
import { useAuth } from '../../contexts/AuthContext';
import { isStaff } from '../../lib/roles';
import { isWebbSales, WEBB_TODAY } from '../../lib/webbSales';
import { isRealEstate, realEstateHome } from '../../lib/realEstate';
import { RealEstateLayout } from './RealEstateLayout';
import { WebbSalesLayout } from './WebbSalesLayout';
import { industriesAPI, organizationsAPI } from '../../lib/api';
import { TRADES_CHANGED } from '../settings/TradesEditor';
import { orgTradeLabel } from './orgTradeLabel';
import { LineItemModal } from '../modals/LineItemModal';
import { Sidebar } from './Sidebar';
import { MobileHeader } from './MobileHeader';
import { MobileMenu } from './MobileMenu';
import { MobileCreateMenu } from './MobileCreateMenu';
import { PageHeaderBar } from '../common/PageHeaderBar';
// Supabase removed - using MongoDB
// import { supabase } from '../../lib/supabase';
import { ActivityPanel } from '../activity/ActivityPanel';
import { useProjectShortcuts } from '../projects/useProjectShortcuts';
import { ProgressRing } from '../projects/ProgressRing';
import { FEATURES } from '../../config/features';
import { projectStatusInfo } from '../projects/projectStatus';

export { orgTradeLabel } from './orgTradeLabel';

interface DashboardLayoutProps {
  children: React.ReactNode;
  fullWidth?: boolean;
}

// Add types for organizations
export interface DashboardOrganization {
  id: string;
  name: string;
  industry: string;
  industry_id?: string;
  sales_mode?: boolean;
  webbSales?: boolean;
  /** 'real_estate', or nothing for a construction company. */
  accountType?: string;
}


// Context for selected organization
export const OrganizationContext = createContext<{ 
  selectedOrg: DashboardOrganization;
  setSelectedOrg: (org: DashboardOrganization) => void;
  /** Their real estate account, once there is one: the pages about sellers live there and nowhere else. */
  realEstate?: DashboardOrganization;
}>({ 
  selectedOrg: { id: '', name: 'Loading...', industry: 'General Construction' }, 
  setSelectedOrg: () => {} 
});

// Context for mobile menu state
export const MobileMenuContext = createContext<{ isMobileMenuOpen: boolean; setIsMobileMenuOpen: (v: boolean) => void }>({ isMobileMenuOpen: false, setIsMobileMenuOpen: () => {} });

// Context for mobile create menu state
export const MobileCreateMenuContext = createContext<{ isCreateMenuOpen: boolean; setIsCreateMenuOpen: (v: boolean) => void }>({ isCreateMenuOpen: false, setIsCreateMenuOpen: () => {} });

// Context for layout constraints
export const LayoutContext = createContext<{ 
  isConstrained: boolean; 
  isMinimal: boolean;
  isCompact: boolean;
  isProjectsOpen: boolean;
  availableWidth: 'full' | 'constrained' | 'minimal' | 'compact';
}>({ 
  isConstrained: false, 
  isMinimal: false,
  isCompact: false,
  isProjectsOpen: false,
  availableWidth: 'full'
});

/** Whether the screen is at least Tailwind's md width, kept up to date as it changes. */
function useIsDesktop() {
  const query = '(min-width: 768px)';
  const [isDesktop, setIsDesktop] = useState(() => (typeof window === 'undefined' ? true : window.matchMedia(query).matches));
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setIsDesktop(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return isDesktop;
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({ children, fullWidth = false }) => {
  const { user, signOut, session, isLoading } = useAuth();
  const isAuthenticated = !!session;
  const location = useLocation();
  useRouteTitle(titleForPath(location.pathname));
  // The page renders once, in the desktop or the phone layout. Rendering it in
  // both (one hidden) ran every page twice and stacked two of each pop-up.
  const isDesktop = useIsDesktop();
  
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const [isCreateMenuOpen, setIsCreateMenuOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    const saved = localStorage.getItem('sidebarCollapsed');
    return saved ? JSON.parse(saved) : false;
  });
  const [showLineItemDrawer, setShowLineItemDrawer] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
    const [showActivityPanel, setShowActivityPanel] = useState(false);
    const navigate = useNavigate();
    const profileMenuRef = useRef<HTMLDivElement>(null);
  const [orgDropdownOpen, setOrgDropdownOpen] = useState(false);
  const [isProjectsSidebarOpen, setIsProjectsSidebarOpen] = useState(false);
  const [isProjectsSidebarClosing, setIsProjectsSidebarClosing] = useState(false);
  const [isProjectsSidebarLocked, setIsProjectsSidebarLocked] = useState(() => {
    // Projects are switched off for now: never reopen a panel locked open earlier.
    if (!FEATURES.projects) return false;
    try {
      const saved = localStorage.getItem('projectsSidebarLocked');
      return saved ? JSON.parse(saved) : false;
    } catch {
      return false;
    }
  });
  const [selectedTimePeriod, setSelectedTimePeriod] = useState<'D' | 'W' | 'M' | 'Q' | 'Y'>('D');
  const [hoverTimeout, setHoverTimeout] = useState<NodeJS.Timeout | null>(null);
  const [isLiveRevenuePopoverOpen, setIsLiveRevenuePopoverOpen] = useState(false);
  const liveRevenueButtonRef = useRef<HTMLDivElement>(null);
  const liveRevenuePopoverRef = useRef<HTMLDivElement>(null);
  const projectsSidebarRef = useRef<HTMLDivElement>(null);
  const [projectsSearch, setProjectsSearch] = useState('');
  const [isProjectsSearchExpanded, setIsProjectsSearchExpanded] = useState(false);
  const [projectsSortOrder, setProjectsSortOrder] = useState<'latest' | 'earliest'>('latest');
  const [openDropdownId, setOpenDropdownId] = useState<string | null>(null);
  const dropdownRefs = useRef<{ [key: string]: HTMLDivElement | null }>({});
  const [availableContentWidth, setAvailableContentWidth] = useState<'full' | 'constrained' | 'minimal' | 'compact'>('full');
  
  // Real organizations state
  const [organizations, setOrganizations] = useState<DashboardOrganization[]>([]);
  const [selectedOrg, setSelectedOrg] = useState<DashboardOrganization>({
    id: '', 
    name: 'Loading...', 
    industry: 'General Construction' 
  });
  const [loadedFor, setLoadedFor] = useState<string>();
  const currentUserLoaded = loadedFor === user?.id;
  const sales = currentUserLoaded && isStaff(user) && isWebbSales(selectedOrg);
  const realEstate = currentUserLoaded && isRealEstate(selectedOrg);
  const realEstateOrg = organizations.find(isRealEstate);

  // Switching from a list, drawer or notification must never carry that company's
  // record ID into the sales workspace or the real estate account. Only the authenticated list sets the flag.
  const chooseOrg = useCallback((next: DashboardOrganization) => {
    const confirmed = organizations.find(o => o.id === next.id);
    const webbSales = isStaff(user) && confirmed?.webbSales === true;
    const accountType = confirmed?.accountType;
    // An alert about one of the real estate account's own leads opens that lead there.
    const lead = location.pathname === '/leads' && new URLSearchParams(location.search).has('lead');
    const home = webbSales ? WEBB_TODAY : isRealEstate(confirmed) && !lead ? realEstateHome(isStaff(user)) : null;
    if (next.id !== selectedOrg.id && home) {
      localStorage.setItem('selectedOrgId', next.id);
      setIsMobileMenuOpen(false);
      setIsCreateMenuOpen(false);
      setShowActivityPanel(false);
      setIsProjectsSidebarOpen(false);
      startTransition(() => {
        setSelectedOrg({ ...next, webbSales, accountType });
        navigate(home, { replace: true });
      });
    } else setSelectedOrg({ ...next, webbSales, accountType });
  }, [organizations, user, selectedOrg.id, navigate, location.pathname, location.search]);

  // Load user's organizations
  useEffect(() => {
    let stale = false;
    const loadOrganizations = async () => {
      if (!user) {
        return;
      }
      
      try {
        // Organizations the signed-in user belongs to, and the trade names to label them with
        const [orgsData, tradeList] = await Promise.all([organizationsAPI.list(), industriesAPI.list().catch(() => [])]);
        if (stale) return;
        const names = new Map<string, string>((tradeList as Array<{ id: string; name: string }>).map((t) => [t.id, t.name]));
        
        // Transform to match expected format
        const formattedOrgs = orgsData.map((org: any) => ({
          id: org._id,
          name: org.name,
          industry: orgTradeLabel(org, names),
          industry_id: org.industryId || 'general-construction',
          // Sales mode: red line, cap, pricing options and commission on estimates (Settings → General).
          sales_mode: org.salesMode === true,
          webbSales: isStaff(user) && isWebbSales(org),
          accountType: org.accountType,
        }));
        
        
        setOrganizations(formattedOrgs);
        
        // Set selected org to first one, or previously selected
        const savedOrgId = localStorage.getItem('selectedOrgId');
        const selected = formattedOrgs.find((o: any) => o.id === savedOrgId) || formattedOrgs[0];
        
        if (selected) {
          setSelectedOrg(selected);
          localStorage.setItem('selectedOrgId', selected.id);
        } else if (user.role === 'staff') {
          // Staff have no company: the Ops page is their whole app.
          setSelectedOrg({ id: '', name: 'Webb Leads Ops', industry: 'Lead Market', industry_id: '' });
        } else {
          setSelectedOrg({ id: '', name: 'No company', industry: '' });
        }
      } catch (error) {
        if (stale) return;
        console.error('Error loading organizations:', error);
        setOrganizations([]);
        setSelectedOrg({ 
          id: '', 
          name: 'Error Loading', 
          industry: 'General Construction',
          industry_id: ''
        });
      }
      setLoadedFor(user.id);
    };
    
    loadOrganizations();
    return () => { stale = true; };
  }, [user]);

  // When a company's trades change, its label under the name follows without a reload.
  useEffect(() => {
    let stale = false;
    const refresh = async () => {
      try {
        const [orgsData, tradeList] = await Promise.all([organizationsAPI.list(), industriesAPI.list().catch(() => [])]);
        const names = new Map<string, string>((tradeList as Array<{ id: string; name: string }>).map((t) => [t.id, t.name]));
        if (stale) return;
        const labels = new Map<string, Pick<DashboardOrganization, 'industry' | 'webbSales'>>(orgsData.map((org: any) => [
          org._id, { industry: orgTradeLabel(org, names), webbSales: isStaff(user) && isWebbSales(org) },
        ]));
        const updated = (o: DashboardOrganization) => ({ ...o, ...(labels.get(o.id) ?? { webbSales: false }) });
        setOrganizations(all => all.map(updated));
        setSelectedOrg(updated);
      } catch {
        // Keep the labels we have.
      }
    };
    window.addEventListener(TRADES_CHANGED, refresh);
    return () => { stale = true; window.removeEventListener(TRADES_CHANGED, refresh); };
  }, [user]);

  // Save selected org to localStorage when it changes
  useEffect(() => {
    if (selectedOrg.id) {
      localStorage.setItem('selectedOrgId', selectedOrg.id);
    }
  }, [selectedOrg]);

  // Listen for projects sidebar close event
  useEffect(() => {
    const handleCloseProjectsSidebar = () => {
      setIsProjectsSidebarClosing(true);
      setTimeout(() => {
        setIsProjectsSidebarOpen(false);
        setIsProjectsSidebarClosing(false);
      }, 100);
    };

    window.addEventListener('closeProjectsSidebar', handleCloseProjectsSidebar);
    return () => {
      window.removeEventListener('closeProjectsSidebar', handleCloseProjectsSidebar);
    };
  }, []);

  // Handle click outside for live revenue popover
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        liveRevenuePopoverRef.current && 
        !liveRevenuePopoverRef.current.contains(event.target as Node) &&
        liveRevenueButtonRef.current &&
        !liveRevenueButtonRef.current.contains(event.target as Node)
      ) {
        setIsLiveRevenuePopoverOpen(false);
      }
    };

    if (isLiveRevenuePopoverOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isLiveRevenuePopoverOpen]);

  const getPageTitle = () => {
    const path = location.pathname;
    if (path === '/dashboard') return 'Dashboard';
    if (path.startsWith('/clients')) return 'Clients';
    if (path.startsWith('/projects')) return 'Projects';
    if (path.startsWith('/products')) return 'Products';
    if (path.startsWith('/items')) return 'Price Book';
    if (path.startsWith('/price-book')) return 'Price Book';
    if (path.startsWith('/cost-codes')) return 'Price Book';
    if (path.startsWith('/leads')) return 'Leads';
    if (path.startsWith('/ops')) return 'Ops';
    if (path.startsWith('/bids')) return 'Bids';
    if (path.startsWith('/marketplace')) return 'Marketplace';
    if (path.startsWith('/vault')) return 'The Vault';
    if (path.startsWith('/outreach')) return 'Outreach';
    if (path.startsWith('/scout')) return 'Scout';
    if (path.startsWith('/settings')) return 'Company settings';
    if (path.startsWith('/work')) return 'Estimates';
    if (path.startsWith('/estimates')) return 'Estimates';
    return 'Dashboard';
  };

  const moneyPulseData = {
    D: { revenue: 24500, profit: 7623, goal: 33500, percentage: 73 },
    W: { revenue: 127800, profit: 38340, goal: 150000, percentage: 85 },
    M: { revenue: 485200, profit: 145560, goal: 500000, percentage: 97 },
    Q: { revenue: 1425600, profit: 427680, goal: 1500000, percentage: 95 },
    Y: { revenue: 5234800, profit: 1570440, goal: 6000000, percentage: 87 }
  };

  const currentData = moneyPulseData[selectedTimePeriod];
  const timePeriodHeaders = {
    D: "Today's Revenue",
    W: "Week Revenue", 
    M: "Month Revenue",
    Q: "Quarter Revenue",
    Y: "Year Revenue"
  };

  const timePeriodLabels = {
    D: "Today's",
    W: "This Week's", 
    M: "This Month's",
    Q: "This Quarter's",
    Y: "This Year's"
  };

  const goalPeriodLabels = {
    D: "daily",
    W: "weekly", 
    M: "monthly",
    Q: "quarterly",
    Y: "yearly"
  };


  // The org's real projects, for the sidebar shortcuts and the projects pane.
  const { projects: shortcutProjects, refresh: refreshShortcuts } = useProjectShortcuts(
    currentUserLoaded && !sales && !realEstate && FEATURES.projects && selectedOrg?.id && selectedOrg.name !== 'Loading...' ? selectedOrg.id : undefined,
  );
  // Pick up projects and expenses added or changed elsewhere.
  useEffect(() => {
    if (!FEATURES.projects) return;
    if (location.pathname.startsWith('/projects') || isProjectsSidebarOpen || isProjectsSidebarLocked) refreshShortcuts();
  }, [location.pathname, isProjectsSidebarOpen, isProjectsSidebarLocked, refreshShortcuts]);

  const filteredProjects = shortcutProjects.filter((project) => {
    const search = projectsSearch.toLowerCase();
    return project.name.toLowerCase().includes(search) || project.client.toLowerCase().includes(search);
  });
  const sortedProjects = projectsSortOrder === 'latest' ? filteredProjects : [...filteredProjects].reverse();

  const cycleTimePeriod = () => {
    const periods: Array<'D' | 'W' | 'M' | 'Q' | 'Y'> = ['D', 'W', 'M', 'Q', 'Y'];
    const currentIndex = periods.indexOf(selectedTimePeriod);
    const nextIndex = (currentIndex + 1) % periods.length;
    setSelectedTimePeriod(periods[nextIndex]);
  };

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      navigate("/");
    }
  }, [isAuthenticated, isLoading, navigate]);

  // Global keyboard shortcuts
  useEffect(() => {
    if (sales) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      // Only handle shortcuts when no input is focused and no modal is open
      const activeElement = document.activeElement;
      const isInputFocused = activeElement && (
        activeElement.tagName === 'INPUT' || 
        activeElement.tagName === 'TEXTAREA' || 
        activeElement.getAttribute('contenteditable') === 'true'
      );
      
      if (isInputFocused || showLineItemDrawer) {
        return;
      }

      // Check for Cmd/Ctrl + key combinations
      if (e.metaKey || e.ctrlKey) {
        // ⌘K for quick create menu (this one is usually safe)
        if (e.key.toLowerCase() === 'k' && !e.shiftKey) {
          e.preventDefault();
          setIsCreateMenuOpen(!isCreateMenuOpen);
          return;
        }
        
        // All other shortcuts require Shift to avoid browser conflicts
        if (e.shiftKey) {
          switch (e.key.toLowerCase()) {
            case 'e':
              e.preventDefault();
              setIsCreateMenuOpen(false);
              navigate('/work?new=1');
              break;
            case 'c':
              e.preventDefault();
              setIsCreateMenuOpen(false);
              navigate('/clients/new');
              break;
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigate, isCreateMenuOpen, showLineItemDrawer, sales]);

  useEffect(() => {
    const mainContent = document.getElementById('main-content');
    if (!mainContent) return;

    const sidebarWidth = isProjectsSidebarOpen ? (isSidebarCollapsed ? 48 : 256) : 48;
    mainContent.style.marginLeft = `${sidebarWidth}px`;
  }, [isProjectsSidebarOpen, isSidebarCollapsed]);

  // Calculate actual available width for content
  const calculateAvailableWidth = useCallback(() => {
    if (typeof window === 'undefined') return 'full';
    
    const viewportWidth = window.innerWidth;
    const leftSpace = 0;
    const rightSpace = (() => {
      if (isProjectsSidebarLocked || isProjectsSidebarOpen) {
        return isSidebarCollapsed ? 368 : 512; // projects + main sidebar
      }
      return isSidebarCollapsed ? 48 : 192; // just main sidebar
    })();
    
    const availableSpace = viewportWidth - leftSpace - rightSpace;
    
    // Adjusted breakpoints - more aggressive when projects sidebar is open
    const isProjectsOpen = isProjectsSidebarLocked || isProjectsSidebarOpen;
    
    // When projects sidebar is open, be much more conservative with space
    if (isProjectsOpen) {
      if (availableSpace < 700) return 'minimal';      // Switch to minimal sooner when projects open
      if (availableSpace < 900) return 'constrained';  // Cramped when projects open  
      if (availableSpace < 1100) return 'compact';     // Slightly tight when projects open
    } else {
      // Normal breakpoints when projects sidebar is closed
      if (availableSpace < 400) return 'minimal';      // Very cramped
      if (availableSpace < 600) return 'constrained';  // Cramped
      if (availableSpace < 800) return 'compact';      // Slightly tight
    }
    
    return 'full';                                   // Full width - show everything
  }, [isProjectsSidebarLocked, isProjectsSidebarOpen, isSidebarCollapsed]);

  // Update available width when dependencies change
  useEffect(() => {
    const updateWidth = () => {
      setAvailableContentWidth(calculateAvailableWidth());
    };
    
    updateWidth();
    window.addEventListener('resize', updateWidth);
    
    return () => window.removeEventListener('resize', updateWidth);
  }, [calculateAvailableWidth]);

  const isConstrained = availableContentWidth === 'constrained' || availableContentWidth === 'minimal';
  const isMinimal = availableContentWidth === 'minimal';
  const isCompact = availableContentWidth === 'compact';

  if (isLoading || (!currentUserLoaded && (isStaff(user) || loadedFor !== undefined))) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-indigo-500" />
      </div>
    );
  }

  if (sales) {
    return (
      <OrganizationContext.Provider value={{ selectedOrg, setSelectedOrg: chooseOrg, realEstate: realEstateOrg }}>
        <WebbSalesLayout selectedOrg={selectedOrg} organizations={organizations} chooseOrg={chooseOrg}>
          {children}
        </WebbSalesLayout>
      </OrganizationContext.Provider>
    );
  }

  if (realEstate) {
    return (
      <OrganizationContext.Provider value={{ selectedOrg, setSelectedOrg: chooseOrg, realEstate: selectedOrg }}>
        <RealEstateLayout selectedOrg={selectedOrg} organizations={organizations} chooseOrg={chooseOrg}>
          {children}
        </RealEstateLayout>
      </OrganizationContext.Provider>
    );
  }

  const setSidebarCollapsedWithLogging = (value: boolean | ((prev: boolean) => boolean)) => {
    const newValue = typeof value === 'function' ? value(isSidebarCollapsed) : value;
    setIsSidebarCollapsed(value);
    localStorage.setItem('sidebarCollapsed', JSON.stringify(newValue));
  };

  const setProjectsSidebarLockedWithPersistence = (value: boolean) => {
    setIsProjectsSidebarLocked(value);
    localStorage.setItem('projectsSidebarLocked', JSON.stringify(value));
  };

  const calculateContentClass = () => {
    let classes = 'flex-1 pt-14 md:pt-0 pb-16 md:pb-0 transition-all duration-300 ease-out';
    
    if (isSidebarCollapsed) {
      classes += isProjectsSidebarLocked ? ' md:mr-[22rem]' : ' md:mr-14';
    } else {
      classes += isProjectsSidebarLocked ? ' md:mr-[32rem]' : ' md:mr-48';
    }
    
    return classes;
  };
  
  return (
    <>
      <OrganizationContext.Provider value={{ selectedOrg, setSelectedOrg: chooseOrg, realEstate: realEstateOrg }}>
        <MobileMenuContext.Provider value={{ isMobileMenuOpen, setIsMobileMenuOpen }}>
          <MobileCreateMenuContext.Provider value={{ isCreateMenuOpen, setIsCreateMenuOpen }}>
            <LayoutContext.Provider value={{ 
              isConstrained: isConstrained, 
              isMinimal: isMinimal,
              isCompact: isCompact,
              isProjectsOpen: isProjectsSidebarLocked || isProjectsSidebarOpen,
              availableWidth: availableContentWidth
            }}>
              <div className="min-h-[100dvh] bg-[#000000] flex overflow-x-hidden">
                  <MobileHeader
                    onMenuClick={() => setIsMobileMenuOpen(true)}
                    onCreateClick={() => setIsCreateMenuOpen(true)}
                    title={getPageTitle()}
                  />

                  {/* Quick Create Menu */}
                  <QuickCreateButton 
                    isOpen={isCreateMenuOpen} 
                    onClick={() => setIsCreateMenuOpen(!isCreateMenuOpen)}
                    isSidebarCollapsed={isSidebarCollapsed}
                    isProjectsSidebarLocked={isProjectsSidebarLocked}
                    isProjectsSidebarOpen={isProjectsSidebarOpen}
                    hidden={/^\/estimates\/[^/]+/.test(location.pathname)}
                  >
                    <QuickCreateMenu 
                      isOpen={isCreateMenuOpen} 
                      onClose={() => setIsCreateMenuOpen(false)} 
                    />
                  </QuickCreateButton>

                  {/* Desktop Layout Container */}
                  <div className="hidden md:grid w-full h-[100dvh] overflow-hidden" 
                    style={{
                      gridTemplateColumns: `minmax(400px, 1fr) ${(isProjectsSidebarLocked || isProjectsSidebarOpen || isProjectsSidebarClosing) ? '320px' : '0px'} ${isSidebarCollapsed ? '48px' : '192px'}`,
                      transition: 'grid-template-columns 100ms ease-out'
                    }}
                  >
                    {/* Main Content Area */}
                    <div className="min-h-full overflow-y-auto">
                      {/* Bottom room so the last row can scroll clear of the blue + button. */}
                      <div className={`min-h-full pb-28 ${fullWidth ? '' : 'max-w-5xl mx-auto px-4'}`} data-testid="desktop-main">
                        {isDesktop && children}
                      </div>
                    </div>
                    
                    {/* Projects Sidebar */}
                    <div 
                      ref={projectsSidebarRef} 
                      className={`h-[100dvh] bg-[#1A1A1A] transition-all duration-100 overflow-hidden ${
                        (isProjectsSidebarOpen || isProjectsSidebarLocked) ? 'w-[320px] border-l border-gray-700' : 'w-0'
                      }`}
                    >
                      {(isProjectsSidebarOpen || isProjectsSidebarLocked || isProjectsSidebarClosing) && (
                        <div className="h-full flex flex-col">
                        <div className="p-3 border-b border-gray-700 flex-shrink-0">
                          <div className="flex items-center justify-between mb-3">
                            <h2 className="text-white text-base font-medium">All Projects</h2>
                            <div className="flex items-center gap-1.5">
                              <button 
                                onClick={() => setProjectsSortOrder(projectsSortOrder === 'latest' ? 'earliest' : 'latest')}
                                className="w-7 h-7 bg-[#333333] hover:bg-[#404040] text-gray-400 hover:text-white rounded-[2px] flex items-center justify-center transition-colors"
                                title={projectsSortOrder === 'latest' ? "Sort by earliest first" : "Sort by latest first"}
                              >
                                {projectsSortOrder === 'latest' ? (
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 9l4-4 4 4m0 6l-4 4-4-4" />
                                  </svg>
                                ) : (
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 15l4 4 4-4m0-6l-4-4-4 4" />
                                  </svg>
                                )}
                              </button>
                              <button 
                                onClick={() => {
                                  if (isProjectsSidebarLocked) {
                                    setProjectsSidebarLockedWithPersistence(false);
                                    setIsProjectsSidebarClosing(true);
                                    // Delay closing to allow animation
                                    setTimeout(() => {
                                      setIsProjectsSidebarOpen(false);
                                      setIsProjectsSidebarClosing(false);
                                    }, 100);
                                  } else {
                                    setProjectsSidebarLockedWithPersistence(true);
                                  }
                                }}
                                className={`w-7 h-7 ${isProjectsSidebarLocked ? 'bg-[#336699] text-white' : 'bg-[#333333] text-gray-400'} hover:bg-[#336699] hover:text-white rounded-[2px] flex items-center justify-center transition-colors`}
                                title={isProjectsSidebarLocked ? "Unlock and close projects pane" : "Lock projects pane open"}
                              >
                                {isProjectsSidebarLocked ? (
                                  <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
                                    <path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" />
                                  </svg>
                                ) : (
                                  <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
                                    <path d="M10 2a5 5 0 00-5 5v2a2 2 0 00-2 2v5a2 2 0 002 2h10a2 2 0 002-2v-5a2 2 0 00-2-2H7V7a3 3 0 015.905-.75 1 1 0 001.937-.5A5.002 5.002 0 0010 2z" />
                                  </svg>
                                )}
                              </button>
                            </div>
                          </div>
                          
                          <div className="relative">
                            {!isProjectsSearchExpanded ? (
                              <button
                                onClick={() => setIsProjectsSearchExpanded(true)}
                                className="w-7 h-7 bg-[#333333] hover:bg-[#404040] text-gray-400 hover:text-white rounded-[2px] flex items-center justify-center transition-colors"
                                title="Search projects"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path>
                                </svg>
                              </button>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <div className="relative flex-1">
                              <div className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none">
                                <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path>
                                </svg>
                              </div>
                              <input
                                type="text"
                                placeholder="Search for a project..."
                                value={projectsSearch}
                                onChange={(e) => setProjectsSearch(e.target.value)}
                                      onBlur={() => {
                                        if (!projectsSearch) {
                                          setIsProjectsSearchExpanded(false);
                                        }
                                      }}
                                      autoFocus
                                className="w-full pl-8 pr-3 py-1.5 bg-[#2A2A2A] border border-[#404040] rounded-[2px] text-white text-xs placeholder-gray-400 focus:outline-none focus:border-[#336699] transition-colors"
                              />
                                </div>
                                {projectsSearch && (
                                  <button
                                    onClick={() => {
                                      setProjectsSearch('');
                                      setIsProjectsSearchExpanded(false);
                                    }}
                                    className="w-7 h-7 bg-[#333333] hover:bg-[#404040] text-gray-400 hover:text-white rounded-[2px] flex items-center justify-center transition-colors"
                                    title="Clear search"
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                                    </svg>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex-1 overflow-y-auto min-h-0">
                          <div className="space-y-0">
                            {sortedProjects.map((project, index) => (
                              <div key={project.id} className="relative">
                                <button
                                  onClick={() => {
                                    navigate(`/projects/${project.id}`);
                                    if (!isProjectsSidebarLocked) {
                                      setIsProjectsSidebarOpen(false);
                                    }
                                  }}
                                  className={`w-full text-left px-3 py-3 min-h-[52px] project-flash-hover border-b border-gray-700/30 group ${index === sortedProjects.length - 1 ? 'border-b-0' : ''}`}
                                >
                                  <div className="flex items-center justify-between">
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center mb-0.5">
                                        <div className={`w-1.5 h-1.5 rounded-full mr-2 flex-shrink-0 ${
                                          project.status === 'completed' ? 'bg-green-500' :
                                          project.status === 'active' ? 'bg-green-500' :
                                          project.status === 'cancelled' ? 'bg-gray-500' :
                                          'bg-yellow-500'
                                        }`}></div>
                                        <span className="text-white text-sm font-medium truncate leading-tight">{project.name}</span>
                                      </div>
                                      <div className="text-gray-300 text-xs truncate ml-3.5 mt-0.5 leading-tight" data-testid="project-subline">{project.client || projectStatusInfo(project.status).label}</div>
                                    </div>
                                    {project.completion !== undefined ? (
                                    <ProgressRing percent={project.completion} />
                                    ) : null}
                                  </div>
                                </button>
                              </div>
                            ))}
                            
                            {sortedProjects.length === 0 && (
                              <div className="text-center py-6">
                                <div className="text-gray-400 text-xs">No projects found</div>
                                <div className="text-gray-500 text-xs mt-1">{projectsSearch ? 'Try adjusting your search' : 'Tap the blue + and choose Project'}</div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                      )}
                    </div>

                    {/* Main Sidebar */}
                    <Sidebar
                      isSidebarCollapsed={isSidebarCollapsed}
                      setSidebarCollapsedWithLogging={setSidebarCollapsedWithLogging}
                      orgDropdownOpen={orgDropdownOpen}
                      setOrgDropdownOpen={setOrgDropdownOpen}
                      selectedOrg={selectedOrg}
                      setSelectedOrg={chooseOrg}
                      organizations={organizations}
                      isProjectsSidebarOpen={isProjectsSidebarOpen}
                      setIsProjectsSidebarOpen={setIsProjectsSidebarOpen}
                      isProjectsSidebarLocked={isProjectsSidebarLocked}
                      setProjectsSidebarLockedWithPersistence={setProjectsSidebarLockedWithPersistence}
                      recentProjects={shortcutProjects}
                      selectedTimePeriod={selectedTimePeriod}
                      setSelectedTimePeriod={setSelectedTimePeriod}
                      currentData={currentData}
                      timePeriodHeaders={timePeriodHeaders}
                      isLiveRevenuePopoverOpen={isLiveRevenuePopoverOpen}
                      setIsLiveRevenuePopoverOpen={setIsLiveRevenuePopoverOpen}
                      liveRevenueButtonRef={liveRevenueButtonRef}
                      isProfileMenuOpen={isProfileMenuOpen}
                      setIsProfileMenuOpen={setIsProfileMenuOpen}
                      onActivityClick={() => setShowActivityPanel(true)}
                    />
                  </div>

                  {/* Mobile Layout. min-w-0: a flex item is otherwise as wide as its widest content, so a row of nowrap chips meant to scroll would push the whole page past the screen. */}
                  <div className="md:hidden flex-1 min-w-0 pt-14 pb-16">
                    <div className="px-4">
                      {!isDesktop && children}
                    </div>
                  </div>

                  {isLiveRevenuePopoverOpen && (
                    <div 
                      ref={liveRevenuePopoverRef}
                      className={`fixed ${
                        isSidebarCollapsed 
                          ? 'right-16' 
                          : 'right-52'
                      } bottom-32 w-64 bg-gradient-to-br from-[#336699]/20 to-[#336699]/5 backdrop-blur-md rounded-lg border border-[#336699]/50 shadow-[0_0_10px_rgba(51,102,153,0.15)] z-[10000] p-4`}
                      style={{ 
                        boxShadow: '0 10px 25px rgba(0, 0, 0, 0.5)',
                      }}
                    >
                      <div className="mb-3">
                        <h3 className="text-white/90 text-sm font-medium mb-3">{timePeriodHeaders[selectedTimePeriod]}</h3>
                        
                        <div className="text-white text-2xl font-bold mb-2">
                          ${currentData.revenue.toLocaleString()}
                        </div>
                        
                        <div className="flex items-center justify-start space-x-1 mb-3">
                          {(['D', 'W', 'M', 'Q', 'Y'] as const).map((period) => (
                            <button
                              key={period}
                              onClick={() => setSelectedTimePeriod(period)}
                              className={`w-7 h-7 rounded-md flex items-center justify-center text-xs font-bold transition-colors ${
                                selectedTimePeriod === period
                                  ? 'bg-[#336699] text-white border border-[#336699]'
                                  : 'bg-white/10 text-white/70 hover:bg-white/15'
                              }`}
                            >
                              {period}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-sm mb-3">
                        <div className="flex items-center text-green-300">
                          <span className="mr-1">↗</span>
                          <span>up 12% • Profit: ${currentData.profit.toLocaleString()}</span>
                        </div>
                      </div>

                      <div className="mb-3">
                        <div className="w-full bg-white/20 rounded-full h-2">
                          <div 
                            className="bg-[#336699] h-2 rounded-full transition-all duration-300" 
                            style={{width: `${currentData.percentage}%`}}
                          ></div>
                        </div>
                      </div>

                      <div className="text-center">
                        <span className="text-white/90 text-sm">{currentData.percentage}% of {goalPeriodLabels[selectedTimePeriod]} goal (${(currentData.revenue / (currentData.percentage / 100)).toLocaleString()})</span>
                      </div>
                    </div>
                  )}

                  {showLineItemDrawer && (
                    <LineItemModal
                      onClose={() => setShowLineItemDrawer(false)}
                      onSave={async () => setShowLineItemDrawer(false)}
                    />
                  )}

                  <MobileMenu
                    isOpen={isMobileMenuOpen}
                    onClose={() => setIsMobileMenuOpen(false)}
                    selectedOrg={selectedOrg}
                    organizations={organizations}
                    onOrgChange={chooseOrg}
                  />

                  <MobileCreateMenu
                    isOpen={isCreateMenuOpen}
                    onClose={() => setIsCreateMenuOpen(false)}
                  />

                {/* Activity Panel */}
                <ActivityPanel 
                  isOpen={showActivityPanel} 
                  onClose={() => setShowActivityPanel(false)} 
                />
                </div>
            </LayoutContext.Provider>
          </MobileCreateMenuContext.Provider>
        </MobileMenuContext.Provider>
      </OrganizationContext.Provider>
    </>
  );
};
