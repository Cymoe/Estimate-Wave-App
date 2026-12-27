import React from 'react';
import { AppDialogs } from './components/common/AppDialogsHost';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { ThemeProvider } from './contexts/ThemeContext';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { landingFor, isCaller, isOutreachCalls, isSellerResearch, isStaff, OUTREACH_CALLS } from './lib/roles';
import { ScrollRestoration } from './components/ScrollRestoration';
import { PriceBook as PriceBookPage } from './pages/PriceBook';
// Invoices removed - contractors use QuickBooks for invoicing
import { EditEstimatePage } from './pages/EditEstimatePage';
import { ShareableEstimate } from './components/estimates/ShareableEstimate';
import { SignoffPage } from './pages/SignoffPage';
import { PortalPage } from './pages/PortalPage';
import { AdRequestPage } from './pages/AdRequestPage';
import { ReferralPage } from './pages/ReferralPage';
import { PurchaseOrderPage } from './pages/PurchaseOrderPage';
import { EstimateContractView } from './components/contracts/EstimateContractView';
import { SharedServiceOption } from './pages/SharedServiceOption';
// Packages page removed as part of simplification
import LeadsLanding from './pages/LeadsLanding';
import EnterPage from './pages/EnterPage';
import SignInPage from './pages/SignInPage';
import GrowthPage from './pages/GrowthPage';
import { SiteByHost, SitePreview, isSiteHost } from './site/SiteRoot';
import ConnectAssistant from './pages/ConnectAssistant';
import OpenInAssistant from './pages/OpenInAssistant';
import { Callback } from './components/auth/Callback';
import { Toaster } from 'react-hot-toast';
import { DashboardLayout } from './components/layouts/DashboardLayout';
import { StaffHome } from './components/layouts/WebbSalesLayout';
import { OpsLayout } from './components/layouts/OpsLayout';
import { FEATURES } from './config/features';
import LeadsPage from './pages/LeadsPage';
import LeadMarketPage from './pages/LeadMarketPage';
import CallsPage from './pages/CallsPage';
import { LegacyRealEstateRedirect } from './components/ops/DataSourcesCard';
import RecruitingOpsPage from './pages/RecruitingOpsPage';
import AutomationsPage from './pages/AutomationsPage';
import BidsPage from './pages/BidsPage';
import MarketplacePage from './pages/MarketplacePage';
import VaultPage from './pages/VaultPage';
import ReportPage from './pages/ReportPage';
import OutreachPage from './pages/OutreachPage';
import ScoutPage from './pages/ScoutPage';
import ConnectionsPage from './pages/ConnectionsPage';
import DataSourcesPage from './pages/DataSourcesPage';
import { ToolsGate } from './components/market/tools';
import FundAccountPage from './pages/FundAccountPage';
import JobApplyPage from './pages/JobApplyPage';
import HiresPage from './pages/HiresPage';
import RecruitLandingPage from './pages/RecruitLandingPage';
import OrganizationSettings from './pages/OrganizationSettings';
import { Expenses } from './pages/Expenses';
import { ClientDetailPage } from './pages/ClientDetailPage';
import { Work } from './pages/Work';
import { Projects as ProjectsPage } from './pages/Projects';
// import { ServicesPackages } from './pages/ServicesPackages'; // Removed - using line items only
import { PrivacyPage, TermsPage } from './pages/Legal';
import { NotFound } from './pages/NotFound';

// Lazy load the Experience page

// Import debugging tools in development
// COMMENTED OUT: These test utilities were running automatically and causing issues
// if (import.meta.env.DEV) {
//   Promise.all([
//     import('./utils/checkRealtimeTables'),
//     import('./utils/debugRealtime'),
//     import('./utils/simpleRealtimeTest'),
//     import('./utils/testSupabaseConnection'),
//     import('./utils/testWebSocket'),
//     import('./utils/quickWebSocketTest'),
//     import('./utils/checkActivityDatabase'),
//     import('./utils/diagnoseOrganizationIssue'),
//     import('./utils/testActivityWithSelectedOrg'),
//     import('./utils/manuallyFixBadActivities'),
//     import('./utils/debugWhyNotFixing'),
//     import('./utils/directActivityFix'),
//     import('./utils/deleteAndRecreateActivities'),
//     import('./utils/investigateActivityIssue'),
//     import('./utils/createHistoricalActivities'),
//     import('./utils/checkSupabaseData'),
//     import('./utils/checkActivityStatus'),
//     import('./utils/checkActivityProgress'),
//     import('./utils/fixActivityDescriptions'),
//     import('./utils/fixBadActivityDescriptions'),
//     import('./utils/testRawActivityCreation'),
//     import('./utils/checkWorkPackTemplateActivities'),
//     import('./utils/testWorkPackAndTemplateLogging')
//   ]).then(() => {
//     console.log('🔧 Real-time debugging tools loaded:');
//     console.log('  - debugRealtime() - Comprehensive connection test');
//     console.log('  - checkRealtimeTables() - List real-time tables');
//     console.log('  - simpleRealtimeTest() - Simple isolated real-time test');
//     console.log('  - testSupabaseConnection() - Test basic Supabase connection');
//     console.log('  - testWebSocket() - Test WebSocket connectivity');
//     console.log('  - quickWebSocketTest() - Quick WebSocket diagnostic');
//     console.log('  - checkActivityDatabase() - Check activity logging state');
//     console.log('  - diagnoseOrganizationIssue() - Diagnose user organization issues');
//     console.log('  - testActivityWithSelectedOrg() - Test with your selected organization');
//     console.log('  - manuallyFixBadActivities() - Manually fix specific problematic activities');
//     console.log('  - debugWhyNotFixing() - Debug why activities are not getting fixed');
//     console.log('  - investigateActivityIssue() - Deep investigation of why updates fail');
//     console.log('  - deleteAndRecreateActivities() - Delete bad activities and recreate them properly');
//     console.log('  - createHistoricalActivities() - Create activities for existing entities');
//     console.log('  - checkWorkPackTemplateActivities() - Check work pack & template activities');
//     console.log('  - testWorkPackAndTemplateLogging() - Test work pack & template logging');
//   });
// }

// Protected route component
function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, session, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-indigo-500"></div>
      </div>
    );
  }

  if (!session || !user) {
    // Remember where they were going, so sign-in brings them back to it.
    const here = `${location.pathname}${location.search}`;
    return <Navigate to={here === '/' ? '/' : `/sign-in?next=${encodeURIComponent(here)}`} replace />;
  }

  // Staff without a company can still work in Ops, make calls and research sellers.
  if (user.role === 'staff' && !user.organizationId && !location.pathname.startsWith('/ops') && location.pathname !== '/calls' && !isSellerResearch(user, location)) {
    return <Navigate to="/ops" replace />;
  }
  // Callers: the Calls page is all there is.
  if (user.role === 'caller' && !user.organizationId && location.pathname !== '/calls') {
    return <Navigate to="/calls" replace />;
  }

  return <>{children}</>;
}

/** Pages for Webb Leads staff only. Everyone else lands back on their dashboard. */
function StaffRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  return (
    <ProtectedRoute>
      {isStaff(user) ? <>{children}</> : <Navigate to="/profit-tracker" replace />}
    </ProtectedRoute>
  );
}

/** The Calls page: Webb Leads callers, and staff and the owner. */
function CallerRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  return (
    <ProtectedRoute>
      {isCaller(user) ? <>{children}</> : <Navigate to="/profit-tracker" replace />}
    </ProtectedRoute>
  );
}

/** Explicit destinations win. Staff with a company may have the sales workspace selected. */
function HomeRedirect() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  if (user?.organizationId && isStaff(user) && !params.get('next')) return <StaffHome key={user.id} />;
  return <Navigate to={landingFor(user, params.get('next'))} replace />;
}

/** The old Ops address, with its query string (the blue + button's ?new=lead). */
function LeadMarketRedirect() {
  const location = useLocation();
  return <Navigate to={`/ops${location.search}`} replace />;
}

/** Old edit links open the project page instead. */
function ProjectEditRedirect() {
  const { id } = useParams();
  return <Navigate to={`/projects/${id}`} replace />;
}

function OutreachRoute() {
  const { user } = useAuth();
  const location = useLocation();
  const research = isSellerResearch(user, location);
  if (research && !user?.organizationId) {
    return <OpsLayout><OutreachPage /></OpsLayout>;
  }
  return (
    <DashboardLayout fullWidth={true}>
      {research || isOutreachCalls(user, location) ? <OutreachPage /> : <ToolsGate><OutreachPage /></ToolsGate>}
    </DashboardLayout>
  );
}

function AppRoutes() {
  const { user, session, isLoading } = useAuth();

  // If we have a user and session, redirect to dashboard from root
  const renderLanding = () => {
    if (user && session && !isLoading) {
      return <HomeRedirect />;
    }
    // A sign-in on its way (an older link with ?next=, or sign-in came back with an error): the sign-in page, which
    // says what went wrong. Otherwise the crew page (GrowthPage); the lead marketplace page is at /lead-buyers.
    if (signInBound()) return <Navigate to={{ pathname: '/sign-in', search: window.location.search }} replace />;
    return <GrowthPage />;
  };
  const signInBound = () => {
    const params = new URLSearchParams(window.location.search);
    return params.has('next') || params.has('error') || params.has('error_description');
  };

  return (
    <>
      <ScrollRestoration />
      <AppDialogs />
      <Routes>
      {/* Public routes */}
      <Route path="/" element={renderLanding()} />
      <Route path="/apply" element={user && session && !isLoading ? <HomeRedirect /> : <LeadsLanding scrollTo="apply" />} />
      {/* The growth page painting company owners land on from the owner's videos: open signed in or out. */}
      <Route path="/growth" element={<GrowthPage />} />
      {/* A company website's preview, before its domain points here. */}
      <Route path="/site/:slug/*" element={<SitePreview />} />
      {/* The Webb Leads lead marketplace page, with its sign-in: moved here from / (Dec 2026). /leads is the app's own Leads page. */}
      <Route path="/lead-buyers" element={user && session && !isLoading ? <HomeRedirect /> : signInBound() ? <Navigate to={{ pathname: '/sign-in', search: window.location.search }} replace /> : <LeadsLanding />} />
      {/* The one place to sign in: Google, or an email and a 6-digit code. */}
      <Route path="/sign-in" element={<SignInPage />} />
      {/* The one-tap sign-in link in a lead buyer's approval email. */}
      <Route path="/enter" element={<EnterPage />} />
      <Route path="/auth/callback" element={<Callback />} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      
      
      

      

      {/* Protected routes */}
      {/* Claude or ChatGPT asking to connect: the person approves it here. */}
      <Route
        path="/connect"
        element={
          <ProtectedRoute>
            <ConnectAssistant />
          </ProtectedRoute>
        }
      />
      <Route
        path="/home"
        element={
          <ProtectedRoute>
            <HomeRedirect />
          </ProtectedRoute>
        }
      />
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute>
            <HomeRedirect />
          </ProtectedRoute>
        }
      />
      <Route
        path="/leads"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <LeadsPage />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/bids"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <BidsPage />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/vault"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <VaultPage />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/report"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <ReportPage />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/scout"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <ToolsGate><ScoutPage /></ToolsGate>
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/prospects"
        element={
          <StaffRoute>
            <Navigate to={OUTREACH_CALLS} replace />
          </StaffRoute>
        }
      />
      <Route
        path="/outreach/sources"
        element={
          <StaffRoute>
            <DashboardLayout fullWidth={true}>
              <DataSourcesPage />
            </DashboardLayout>
          </StaffRoute>
        }
      />
      <Route
        path="/outreach/connections/:contactId"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <ToolsGate>
                <ConnectionsPage />
              </ToolsGate>
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      {['/outreach', '/outreach/:listId'].map((path) => (
        <Route
          key={path}
          path={path}
          element={
            <ProtectedRoute>
              <OutreachRoute />
            </ProtectedRoute>
          }
        />
      ))}
      {/* The old monthly plan's pages: there is no plan any more, so old links land on Leads. */}
      <Route path="/plan" element={<Navigate to="/leads" replace />} />
      <Route path="/plan/lock-preview" element={<Navigate to="/leads" replace />} />
      <Route
        path="/marketplace"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <MarketplacePage />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      {/* The platform side: its own frame, nothing of a company's in it. */}
      <Route
        path="/ops"
        element={
          <StaffRoute>
            <OpsLayout>
              <LeadMarketPage />
            </OpsLayout>
          </StaffRoute>
        }
      />
      <Route
        path="/ops/real-estate"
        element={
          <StaffRoute>
            <LegacyRealEstateRedirect />
          </StaffRoute>
        }
      />
      <Route
        path="/ops/automations"
        element={
          <StaffRoute>
            <OpsLayout>
              <AutomationsPage />
            </OpsLayout>
          </StaffRoute>
        }
      />
      <Route
        path="/ops/recruiting"
        element={
          <StaffRoute>
            <OpsLayout>
              <RecruitingOpsPage />
            </OpsLayout>
          </StaffRoute>
        }
      />
      <Route
        path="/calls"
        element={
          <CallerRoute>
            <OpsLayout>
              <CallsPage />
            </OpsLayout>
          </CallerRoute>
        }
      />
      <Route path="/lead-market" element={<LeadMarketRedirect />} />
      
      {/* The estimates list; /estimates/:id opens one estimate in a drawer over it.
          One layout route, so opening and closing an estimate keeps the list in place. */}
      <Route
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <ToolsGate><Work /></ToolsGate>
            </DashboardLayout>
          </ProtectedRoute>
        }
      >
        <Route path="/work" element={null} />
        <Route path="/estimates/:id" element={null} />
        {/* The estimate's project in a second drawer on top, so the estimate stays put behind it. */}
        <Route path="/estimates/:id/project/:projectId" element={null} />
      </Route>
      
      {/* Sales Mode was removed; old links go to estimates. */}
      <Route path="/sales-mode" element={<Navigate to="/work" replace />} />
      <Route
        path="/work/estimates"
        element={
          <ProtectedRoute>
            <Navigate to="/work" replace />
          </ProtectedRoute>
        }
      />
      <Route
        path="/work/projects"
        element={
          <ProtectedRoute>
            <Navigate to="/projects" replace />
          </ProtectedRoute>
        }
      />
      
      {/* Projects: the list, a project in a drawer over it, and an estimate in a drawer over that.
          One route element, so moving between them never remounts the page. */}
      <Route
        element={
          <ProtectedRoute>
            {FEATURES.projects ? (
              <DashboardLayout fullWidth={true}>
                <ToolsGate><ProjectsPage /></ToolsGate>
              </DashboardLayout>
            ) : (
              <HomeRedirect />
            )}
          </ProtectedRoute>
        }
      >
        <Route path="/projects" element={null} />
        <Route path="/projects/:id" element={null} />
        <Route path="/projects/:id/estimates/:estimateId" element={null} />
      </Route>
      
      
      {/* Public shareable service option route - no auth required */}
      <Route
        path="/share/service-option/:encodedConfig"
        element={<SharedServiceOption />}
      />
      
      {/* Estimate routes */}
      <Route
        path="/estimates"
        element={
          <ProtectedRoute>
            <Navigate to="/work/estimates" replace />
          </ProtectedRoute>
        }
      />
      <Route
        path="/estimates/:id/edit"
        element={
          <ProtectedRoute>
            <DashboardLayout>
              <ToolsGate><EditEstimatePage /></ToolsGate>
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/estimates/:id/contract"
        element={
          <ProtectedRoute>
            <EstimateContractView />
          </ProtectedRoute>
        }
      />
      {/* Public shareable estimate route - no auth required */}
      <Route
        path="/share/estimate/:token"
        element={<ShareableEstimate />}
      />
      {/* Public page where a client signs a change order or the affidavit - no auth required */}
      <Route path="/share/signoff/:token" element={<SignoffPage />} />
      {/* The client portal: everything for a client's jobs, from one private link - no auth required */}
      <Route path="/portal/:token" element={<PortalPage />} />
      {/* A "make an ad for…" request, watched as it is made, from its private link - no auth required */}
      <Route path="/ads/:token" element={<AdRequestPage />} />
      <Route path="/r/:code" element={<ReferralPage />} />
      <Route path="/po/:token" element={<PurchaseOrderPage />} />
      {/* Public page a company pays through to load its lead balance - no auth required */}
      <Route path="/fund/:token" element={<FundAccountPage />} />
      {/* Recruiting (National Sales Registry): the apply page an ad links to, and a client's hires link - no auth required */}
      <Route path="/jobs/:slug" element={<JobApplyPage />} />
      <Route path="/hires/:token" element={<HiresPage />} />
      <Route path="/recruit" element={<RecruitLandingPage />} />
      {/* "Open it in Claude / ChatGPT" from a lead alert. */}
      <Route path="/open/:app/:leadId" element={<OpenInAssistant />} />
      {/* Packages route removed as part of simplification */}
      {/* The profile page was removed; old links land in Company settings. */}
      <Route path="/profile" element={<Navigate to="/settings/organization" replace />} />
      

      
      
      <Route path="/projects/:id/edit" element={<ProjectEditRedirect />} />

      {/* Client routes */}
      <Route
        path="/clients/:clientId"
        element={
          <ProtectedRoute>
            <DashboardLayout>
              <ClientDetailPage />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />

      {/* Unified Price Book routes */}
      <Route
        path="/price-book"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <ToolsGate><PriceBookPage /></ToolsGate>
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/price-book/cost-codes"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <ToolsGate><PriceBookPage /></ToolsGate>
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/price-book/items"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <ToolsGate><PriceBookPage /></ToolsGate>
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      
      {/* Services & Packages route */}
      <Route
        path="/services"
        element={
          <ProtectedRoute>
            <DashboardLayout fullWidth={true}>
              <Navigate to="/price-book/items" replace />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      
      {/* Legacy route redirects to unified Price Book */}
      <Route
        path="/items"
        element={<Navigate to="/price-book/items" replace />}
      />
      <Route
        path="/cost-codes"
        element={<Navigate to="/price-book/cost-codes" replace />}
      />
      {/* The old full-page trade settings: trades now live in Company settings. */}
      <Route path="/settings/industries" element={<Navigate to="/settings/organization?tab=trades" replace />} />
      <Route
        path="/settings/organization"
        element={
          <ProtectedRoute>
            <DashboardLayout>
              <OrganizationSettings />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/expenses"
        element={
          <ProtectedRoute>
            <DashboardLayout>
              <Expenses />
            </DashboardLayout>
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<NotFound />} />
    </Routes>
    </>
  );
}

function App() {
  return (
    <BrowserRouter future={{ 
        v7_startTransition: true,
        v7_relativeSplatPath: true
      }}>
      <AuthProvider>
        <ThemeProvider>
          <Toaster position="top-right" />
          {/* On a company's own domain the whole page is its website (site/SiteRoot.tsx); everywhere else, the app. */}
          {isSiteHost(window.location.hostname) ? <SiteByHost /> : <AppRoutes />}
        </ThemeProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
