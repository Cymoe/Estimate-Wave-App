/** Who can do what on the platform side. Companies' own roles live on memberships. */
import { HOME_PATH } from '../config/features';
export type AppRole = 'user' | 'admin' | 'staff' | 'caller' | 'super_admin';

interface RoleUser {
  role?: AppRole | string;
  isStaff?: boolean;
}

/** The platform owner: money, prices, companies, staff. */
export const isSuperAdmin = (user: RoleUser | null | undefined) => user?.role === 'super_admin';

/** Runs the Lead Market day to day (intake, confirming, sending). The owner is staff too. */
export const isStaff = (user: RoleUser | null | undefined) =>
  Boolean(user && (user.isStaff || user.role === 'staff' || user.role === 'super_admin'));

// Staff can inspect seller records without a company. Company lists still require the standard tools gate.
export const isSellerResearch = (user: RoleUser | null | undefined, location: { pathname: string; search: string }) =>
  isStaff(user) && /^\/outreach\/?$/.test(location.pathname) && new URLSearchParams(location.search).get('sellers') === '1';

export const OUTREACH_CALLS = '/outreach?view=calls';

// The former staff call queue keeps its access rules. No other Outreach view inherits this exception.
export function isOutreachCalls(user: RoleUser | null | undefined, location: { pathname: string; search: string }) {
  if (!isStaff(user) || !/^\/outreach\/?$/.test(location.pathname)) return false;
  const params = new URLSearchParams(location.search);
  return params.get('view') === 'calls' && !params.getAll('sellers').includes('1');
}

/** Phones homeowners from call lists: the Calls page is their whole app. Staff and the owner can make calls too. */
export const isCaller = (user: RoleUser | null | undefined) => Boolean(user && (user.role === 'caller' || isStaff(user)));

/** Where someone lands after signing in: staff and the owner on Ops, callers on Calls, everyone else on their company. */
export const homeFor = (user: RoleUser | null | undefined) => (isStaff(user) ? '/ops' : user?.role === 'caller' ? '/calls' : HOME_PATH);

/**
 * Where to land after signing in when the address asked for somewhere
 * (`/?next=/ops?tab=companies`): that place if it is a path on this site,
 * otherwise home. Anything that could leave the site is ignored.
 */
export const landingFor = (user: RoleUser | null | undefined, next: string | null | undefined) =>
  next && next.startsWith('/') && !next.startsWith('//') && !/[\s\\]/.test(next) ? next : homeFor(user);
