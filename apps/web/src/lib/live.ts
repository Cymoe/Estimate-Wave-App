import { useEffect, useState, useSyncExternalStore } from 'react';
import { useConvex, type ConvexReactClient } from 'convex/react';
import { getFunctionName, makeFunctionReference, type FunctionReference } from 'convex/server';
import { withId } from './withId';

/**
 * Queries that stay current: Convex pushes a new result whenever the
 * tables they read change, so a bid raised in another tab shows here on
 * its own. Each hook gives `undefined` while the first result is on its
 * way, or while there is nothing to ask for (no company yet). Screens
 * import these, never the generated api, so tests can mock this one
 * module; and with no Convex client around (tests that render the
 * navigation) they stay at `undefined` instead of throwing.
 */
type Args = Record<string, unknown> | 'skip';

// The last error each live query hit, by function name, so a screen can say
// "Couldn't load …" instead of waiting on "Loading…" forever.
let liveErrors: Record<string, string> = {};
const listeners = new Set<() => void>();
function setLiveError(name: string, message: string | null) {
  if ((liveErrors[name] ?? null) === message) return;
  const next = { ...liveErrors };
  if (message === null) delete next[name];
  else next[name] = message;
  liveErrors = next;
  listeners.forEach((l) => l());
}
/** Live queries that are failing right now, as { "intake:queue": "message" }. */
export function useLiveErrors(): Record<string, string> {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => liveErrors,
    () => liveErrors,
  );
}

function useLive<T>(ref: FunctionReference<'query'>, args: Args): T | undefined {
  const client = useConvex() as ConvexReactClient | undefined;
  const [value, setValue] = useState<T | undefined>(undefined);
  const name = getFunctionName(ref);
  const key = args === 'skip' ? 'skip' : JSON.stringify(args);
  useEffect(() => {
    if (!client || args === 'skip') {
      setValue(undefined);
      return;
    }
    const watch = client.watchQuery(ref, args);
    const read = () => {
      try {
        const next = watch.localQueryResult();
        setValue(next === undefined ? undefined : withId(next as T));
        if (next !== undefined) setLiveError(name, null);
      } catch (err) {
        // The query threw (signed out, no access): keep what we had, and say what broke.
        const raw = err instanceof Error ? err.message : String(err);
        setLiveError(
          name,
          raw
            .replace(/^\[CONVEX[^\]]*\]\s*(\[Request ID:[^\]]*\]\s*)?/, '')
            .replace(/^(Server Error\s*)?(Uncaught (Convex)?Error:\s*)?/, '')
            .split('\n')[0] || 'server error',
        );
      }
    };
    read();
    return watch.onUpdate(read);
    // The reference and args are keyed by name and value, not identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, name, key]);
  return value;
}

const q = (name: string) => makeFunctionReference<'query'>(name);
const forOrg = (organizationId?: string): Args => (organizationId ? { organizationId } : 'skip');

// Ops
/** Only the platform owner mounts this view. The server resolves the single eligible company. */
export function useAutomations() {
  // The date and office hours can change with no writes. Keep an open
  // schedule editor intact while Convex refreshes that same owner's view.
  const minute = () => Math.floor(Date.now() / 60_000);
  const [tick, setTick] = useState(minute);
  const current = useLive<import('../../convex/lib/automationRules').Dashboard>(q('opsAutomations:dashboard'), { tick });
  const [previous, setPrevious] = useState(current);
  useEffect(() => { if (current) setPrevious(current); }, [current]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) setTick(minute()); };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return current ?? previous;
}
/** The demand board: every county and trade with a bid or a lead. */
export const useDemandBoard = <T>() => useLive<T>(q('demand:board'), {});
/** One slot opened: who bids there and the leads it has seen. */
export const useDemandSlot = <T>(county: string, jobType: string) => useLive<T>(q('demand:slot'), { county, jobType });

// Ads on autopilot (Ops → Ads). The ones that take a trade show that trade's rows; painting when none is given.
export const useAdsBatches = <T>(trade?: string, on = true) => useLive<T>(q('ads:batches'), on ? (trade ? { trade } : {}) : 'skip');
export const useAdsClipEdit = <T>(assetId: string, on = true) => useLive<T>(q('footage:clipForEdit'), on && assetId ? { assetId } : 'skip');
export const useAdsServiceClips = <T>(service: string, trade?: string, on = true) => useLive<T>(q('ads:serviceClips'), on && service ? (trade ? { service, trade } : { service }) : 'skip');
export const useAdsIdeas = <T>(trade?: string, on = true) => useLive<T>(q('ads:listIdeas'), on ? (trade ? { trade } : {}) : 'skip');
export const useAdSetInMeta = <T>(on = true) => useLive<T>(q('ads:adSetInMeta'), on ? {} : 'skip');
export const useAdsLive = <T>(on = true) => useLive<T>(q('ads:live'), on ? {} : 'skip');
export const useAdsLibrary = <T>(trade?: string, on = true) => useLive<T>(q('ads:listAssets'), on ? (trade ? { trade } : {}) : 'skip');
export const useAdJobs = <T>(trade?: string, on = true) => useLive<T>(q('ads:listJobs'), on ? (trade ? { trade } : {}) : 'skip');
export const useAdsHooks = <T>(trade?: string, on = true) => useLive<T>(q('ads:listHooks'), on ? (trade ? { trade } : {}) : 'skip');
export const useAdsSettings = <T>(on = true) => useLive<T>(q('ads:settings'), on ? {} : 'skip');
/** The Ads library's Google Drive folder: connected or not, and the latest clips brought in from it. */
export const useAdDrive = <T>(trade?: string, on = true) => useLive<T>(q('adDrive:status'), on ? (trade ? { trade } : {}) : 'skip');
export const useAdsSwipes = <T>(trade?: string, on = true) => useLive<T>(q('ads:listSwipes'), on ? (trade ? { trade } : {}) : 'skip');
export const useAdsPlaybooks = <T>(on = true) => useLive<T>(q('ads:listPlaybooks'), on ? {} : 'skip');
export const useAdsReadiness = <T>(on = true) => useLive<T>(q('ads:readiness'), on ? {} : 'skip');
export const useAdsResearchRuns = <T>(on = true) => useLive<T>(q('ads:listResearchRuns'), on ? {} : 'skip');
/** One "make an ad for…" request, by the key in its private link: no login. */
export const useAdRequest = <T>(token: string) => useLive<T>(q('ads:requestView'), token ? { token } : 'skip');
/** The latest "make an ad for…" requests, for Ops → Ads. */
export const useAdRequests = <T>(on = true) => useLive<T>(q('ads:recentRequests'), on ? {} : 'skip');
/** The intake queue for one filter. */
export const useIntakeQueue = <T>(status: 'open' | 'closed' | 'confirmed') => useLive<T>(q('intake:queue'), { status });
/** The last 50 hits on the intake webhook: accepted, repeat or rejected, and why. */
export const useIntakeLog = <T>() => useLive<T>(q('intake:recentLog'), {});
/** The lead assistant's switches, open hours and what isn't set up yet. */
export const useLeadAssistantSettings = <T>() => useLive<T>(q('leadAgent/settings:get'), {});
/** The public growth page: handles, latest videos, and GoodFit's ad totals when switched on. Works signed out. */
export const useGrowthPage = <T>() => useLive<T>(q('content/growth:page'), {});
/** Ops → Content → Find what's working: kept results for a topic (the newest search's when none), and which keys are set. */
export const useContentTrends = <T>(topic?: string) => useLive<T>(q('content/trends:list'), topic ? { topic } : {});
/** Whether lead alerts are texted as well as emailed, and payments are on (funnel.ts). Works signed out. */
export const useLeadChannels = <T>() => useLive<T>(q('funnel:channels'), {});
/** Ops → Companies: the funnel's counts, who needs a nudge, and the Stripe and Twilio keys. */
export const useFunnelCounts = <T>() => useLive<T>(q('funnel:counts'), {});
export const useFunnelNudges = <T>() => useLive<T>(q('funnel:nudges'), {});
export const usePlatformKeys = <T>(enabled = true) => useLive<T>(q('funnel:keys'), enabled ? {} : 'skip');
/** A company website shown on its own domain (published only). Works signed out. */
export const useSiteByHost = <T>(host: string) => useLive<T>(q('sites/sites:byHost'), host ? { host } : 'skip');
/** A company website by slug, for /site/<slug> (staff see unpublished previews). */
export const useSiteBySlug = <T>(slug?: string) => useLive<T>(q('sites/sites:bySlug'), slug ? { slug } : 'skip');
/** Ops → Website: every company site. */
export const useSites = <T>() => useLive<T>(q('sites/sites:list'), {});
/** Ops: growth applications and the page's settings. */
export const useGrowthAdmin = <T>() => useLive<T>(q('content/growth:admin'), {});
/** The Content tab: saved examples, video ideas with their scripts, and whether the starter ideas can be added. */
export const useContent = <T>() => useLive<T>(q('content/ideas:list'), {});
/** The estimate visits coming up, soonest first. */
export const useLeadVisits = <T>() => useLive<T>(q('leadAgent/staff:upcoming'), {});
/** One lead's conversation with the assistant; null when it never wrote to them. */
export const useLeadConversation = <T>(intakeLeadId?: string) => useLive<T>(q('leadAgent/staff:conversation'), intakeLeadId ? { intakeLeadId } : 'skip');
/** Every awarded lead with what was sent and whether the company has it. */
export const useDelivered = <T>() => useLive<T>(q('delivery:recent'), {});
/** Leads for sale, the Vault and the last ones sold: the Listed tab. */
export const useInbox = <T>(on = true) => useLive<T>(q('marketplace:listInbox'), on ? {} : 'skip');
/** Every company with its balance, this month's leads and spend, and its plan. */
export const useCompanies = <T>(on = true) => useLive<T>(q('marketplace:companiesOverview'), on ? {} : 'skip');
/** Credit requests waiting on the owner. */
export const usePendingCredits = <T>(on = true) => useLive<T>(q('marketplace:pendingCredits'), on ? {} : 'skip');
/** Companies that applied (from the landing page, or an owner adding another) and wait on a decision. */
export const useApplications = <T>(on = true) => useLive<T>(q('applications:list'), on ? {} : 'skip');
/** Whether payments are in test mode (play money). Staff only; undefined while loading or signed out. */
export const usePaymentsMode = <T>() => useLive<T>(q('funding:mode'), {});
/** The funding page behind a link: no login, the token is the key. Flips to paid when Stripe's webhook lands. */
export const useFundingPage = <T>(token?: string) => useLive<T>(q('funding:get'), token ? { token } : 'skip');
/** Where a lead for this county and trade would go the moment it is listed. */
export const useLeadDestination = <T>(county?: string, jobType?: string) =>
  useLive<T>(q('intake:destination'), county && jobType ? { county, jobType } : 'skip');

// Companies
/** The company's lead balance, bids and plan. */
export const useWallet = <T>(organizationId?: string) => useLive<T>(q('marketplace:wallet'), forOrg(organizationId));
/** The newest move of lists to a real estate account, as it goes. */
export const useListMove = <T>(toId?: string) => useLive<T>(q('moveLists:latest'), toId ? { toId } : 'skip');
/** A company's leads, for its panel in Ops. */
export const useCompanyLeads = <T>(organizationId?: string) => useLive<T>(q('leads:list'), forOrg(organizationId));
/** Leads for sale right now, with their price schedules. */
export const useMarketFeed = <T>(organizationId?: string) => useLive<T>(q('marketplace:feed'), forOrg(organizationId));
/** The company's buy orders, open and settled. */
export const useMyBuyOrders = <T>(organizationId?: string) => useLive<T>(q('marketplace:bids'), forOrg(organizationId));
/** The Vault: leads nobody bought in a week, for companies on the plan. */
export const useOlderLeads = <T>(organizationId?: string) => useLive<T>(q('marketplace:olderLeads'), forOrg(organizationId));
/** What the company's standing bids won and missed. */
export const useBidResults = <T>(organizationId?: string) => useLive<T>(q('bids:results'), forOrg(organizationId));
/** The company's standing bids, with where each stands. */
export const useStandingBids = <T>(organizationId?: string) => useLive<T>(q('bids:listStanding'), forOrg(organizationId));
