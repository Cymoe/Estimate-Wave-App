import { homeFor, isCaller, isOutreachCalls, isSellerResearch, OUTREACH_CALLS, isStaff, isSuperAdmin, landingFor } from '../roles';

describe('who lands where', () => {
  it('sends staff and the owner to Ops, and everyone else to their company', () => {
    expect(homeFor({ role: 'super_admin' })).toBe('/ops');
    expect(homeFor({ role: 'staff' })).toBe('/ops');
    expect(homeFor({ role: 'user', isStaff: true })).toBe('/ops');
    expect(homeFor({ role: 'user' })).toBe('/leads');
    expect(homeFor({ role: 'admin' })).toBe('/leads');
    expect(homeFor(null)).toBe('/leads');
  });

  it('sends callers to Calls; staff and the owner can make calls too, companies cannot', () => {
    expect(homeFor({ role: 'caller' })).toBe('/calls');
    expect(isCaller({ role: 'caller' })).toBe(true);
    expect(isStaff({ role: 'caller' })).toBe(false);
    expect(isCaller({ role: 'staff' })).toBe(true);
    expect(isCaller({ role: 'super_admin' })).toBe(true);
    expect(isCaller({ role: 'user' })).toBe(false);
  });

  it('allows the seller research exception only on the staff view, never on a company list', () => {
    const research = { pathname: '/outreach', search: '?sellers=1' };
    expect(isSellerResearch({ role: 'staff' }, research)).toBe(true);
    expect(isSellerResearch({ role: 'super_admin' }, research)).toBe(true);
    expect(isSellerResearch({ role: 'caller' }, research)).toBe(false);
    expect(isSellerResearch({ role: 'admin' }, research)).toBe(false);
    expect(isSellerResearch(null, research)).toBe(false);
    expect(isSellerResearch({ role: 'staff' }, { ...research, search: '' })).toBe(false);
    expect(isSellerResearch({ role: 'staff' }, { ...research, pathname: '/outreach/list1' })).toBe(false);
  });

  it('keeps the old staff call link in Outreach without opening contacts or seller research', () => {
    const staff = { role: 'staff' };
    const calls = new URL(OUTREACH_CALLS, 'https://company.example');
    expect(OUTREACH_CALLS).toBe('/outreach?view=calls');
    expect(isOutreachCalls(staff, calls)).toBe(true);
    expect(isOutreachCalls({ role: 'super_admin' }, { pathname: '/outreach/', search: '?view=calls&trade=mechanical' })).toBe(true);
    expect(isOutreachCalls({ role: 'user', isStaff: true }, calls)).toBe(true);
    for (const role of ['admin', 'user', 'caller']) expect(isOutreachCalls({ role }, calls)).toBe(false);
    expect(isOutreachCalls(null, calls)).toBe(false);
    for (const pathname of ['/prospects', '/outreach/list1', '/outreach/sources', '/outreach//']) {
      expect(isOutreachCalls(staff, { pathname, search: calls.search })).toBe(false);
    }
    for (const search of ['', '?view=contacts', '?sellers=1&view=calls', '?view=calls&sellers=0&sellers=1']) {
      expect(isOutreachCalls(staff, { pathname: '/outreach', search })).toBe(false);
    }
  });

  it('goes back to where they were headed, but never off the site', () => {
    expect(landingFor({ role: 'user' }, '/ops?tab=companies&company=o2')).toBe('/ops?tab=companies&company=o2');
    expect(landingFor({ role: 'user' }, '/leads?lead=l1&ack=1')).toBe('/leads?lead=l1&ack=1');
    expect(landingFor({ role: 'super_admin' }, null)).toBe('/ops');
    expect(landingFor({ role: 'user' }, '')).toBe('/leads');
    expect(landingFor({ role: 'user' }, 'https://evil.example/')).toBe('/leads');
    expect(landingFor({ role: 'user' }, '//evil.example/')).toBe('/leads');
    expect(landingFor({ role: 'user' }, '/\\evil.example')).toBe('/leads');
  });

  it('counts the owner as staff, but not the other way round', () => {
    expect(isStaff({ role: 'super_admin' })).toBe(true);
    expect(isSuperAdmin({ role: 'staff' })).toBe(false);
  });
});
