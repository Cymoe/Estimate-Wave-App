import { act, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { DashboardLayout, OrganizationContext } from '../DashboardLayout';
import { StaffHome } from '../WebbSalesLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const companies = [
  { _id: 'org1', id: 'org1', name: 'Webb Leads', webbSales: true },
  { _id: 'org2', id: 'org2', name: 'Other Company' },
];
let user = { id: 'owner', role: 'super_admin' };
const list = jest.fn(async () => companies);
const companyOf = jest.fn(async () => ({ organizationId: 'org2' }));
const signOut = jest.fn();
jest.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user, signOut, session: {} }) }));
jest.mock('../../../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'dark', toggleTheme: jest.fn() }) }));
jest.mock('../../../lib/api', () => ({
  conversationsAPI: { watchList: () => () => {}, watchThread: () => () => {} },
  organizationsAPI: { list: () => list() }, industriesAPI: { list: async () => [] },
  leadsAPI: { companyOf: () => companyOf() },
}));
jest.mock('../../settings/TradesEditor', () => ({ TRADES_CHANGED: 'refresh-trades' }));
jest.mock('../../projects/useProjectShortcuts', () => ({ useProjectShortcuts: () => ({ projects: [], refresh: jest.fn() }) }));
jest.mock('../../projects/projectStatus', () => ({}));
jest.mock('../../common/QuickCreateButton', () => ({ QuickCreateButton: () => <p>Quick create</p> }));
jest.mock('../../common/QuickCreateMenu', () => ({}));
jest.mock('../../modals/LineItemModal', () => ({}));
jest.mock('../../activity/ActivityPanel', () => ({ ActivityPanel: () => null }));
jest.mock('../MobileHeader', () => ({ MobileHeader: () => <p>Standard mobile header</p> }));
jest.mock('../MobileMenu', () => ({ MobileMenu: () => null }));
jest.mock('../MobileCreateMenu', () => ({ MobileCreateMenu: () => null }));
jest.mock('../Sidebar', () => ({ Sidebar: () => <p>Standard sidebar</p> }));

function Page() {
  const { selectedOrg, setSelectedOrg } = useContext(OrganizationContext);
  const { pathname, search } = useLocation();
  return <>
    <span>{selectedOrg.id} {pathname}{search}</span>
    <button id="switch" onClick={() => setSelectedOrg({ id: 'org1', name: 'Webb Leads', industry: '' })}>Choose</button>
  </>;
}
let root: Root;
let desktop = true;
const render = async (path: string) => {
  await act(async () => root.render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/home" element={<StaffHome />} />
        <Route path="/ops" element={<p>Platform operations</p>} />
        <Route path="*" element={<DashboardLayout><Page /></DashboardLayout>} />
      </Routes>
    </MemoryRouter>,
  ));
};
const text = () => document.body.textContent;
const click = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());

beforeEach(() => {
  desktop = true;
  user = { id: 'owner', role: 'super_admin' };
  window.matchMedia = jest.fn().mockImplementation(() => ({
    matches: desktop, addEventListener: () => {}, removeEventListener: () => {},
  }));
  localStorage.clear();
  localStorage.setItem('selectedOrgId', 'org1');
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  jest.clearAllMocks();
});

describe('Webb Leads company navigation', () => {
  it.each(['/home', '/work', '/projects/123', '/leads', '/bids', '/vault'])('starts %s on Today without the regular modules', async path => {
    await render(path);
    expect(text()).toContain('org1 /outreach?view=today');
    expect(text()).not.toMatch(/Standard sidebar|Standard mobile header|Quick create/);
    await click('[aria-label="Account menu"]');
    expect(document.querySelector('a[href="/ops"]')).toBeTruthy();
    expect(document.querySelector('a[href="/settings/organization"]')).toBeTruthy();
    await act(async () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Sign out')!.click());
    expect(signOut).toHaveBeenCalledTimes(1);
  });
  it.each(['/outreach', '/outreach/list1?owner=c1', '/outreach?view=pipeline', '/outreach?view=calls&trade=roofing', '/outreach/sources', '/settings/organization'])('keeps %s intact on a phone', async path => {
    desktop = false;
    await render(path);
    expect(text()).toContain('org1 ' + path);
    expect(text()).not.toContain('Standard mobile header');
  });
  it.each([
    ['/outreach', 'Companies'], ['/outreach/list1', 'Companies'], ['/outreach?view=today', 'Today'],
    ['/outreach?view=pipeline', 'Pipeline'], ['/outreach?view=calls', 'Calls'], ['/outreach?view=conversations', 'Conversations'], ['/outreach/sources', undefined], ['/settings/organization', undefined],
  ])('keeps the whole menu on %s and marks where you are', async (path, here) => {
    await render(path);
    const menu = document.querySelector('nav[aria-label="Outreach views"]')!;
    expect(Array.from(menu.querySelectorAll('a'), a => a.textContent)).toEqual(['Today', 'Pipeline', 'Companies', 'Calls', 'Conversations']);
    expect(menu.querySelector('[aria-current="page"]')?.textContent).toBe(here);
  });
  it('switches in and out without carrying a deep link or layout into the next company', async () => {
    localStorage.setItem('selectedOrgId', 'org2');
    await render('/outreach/list2?owner=other');
    expect(text()).toContain('org2 /outreach/list2?owner=other');
    expect(text()).toContain('Standard sidebar');
    await click('#switch');
    expect(text()).toContain('org1 /outreach?view=today');
    expect(localStorage.getItem('selectedOrgId')).toBe('org1');
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Switch company"]')!;
    select.value = 'org2';
    await act(async () => { select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(text()).toContain('org2 /leads');
    expect(text()).toContain('Standard sidebar');
    expect(localStorage.getItem('selectedOrgId')).toBe('org2');
  });
  it('preserves a lead notification for another company and switches to its regular layout', async () => {
    await render('/leads?lead=abc&ack=1');
    expect(text()).toContain('org2 /leads?lead=abc&ack=1');
    expect(text()).toContain('Standard sidebar');
  });
  it('ignores a matching name and local storage without server confirmation, including after a change of user', async () => {
    await render('/outreach');
    expect(text()).not.toContain('Standard sidebar');
    user = { id: 'other', role: 'staff' };
    localStorage.setItem('webbSales', 'true');
    list.mockResolvedValueOnce([{ ...companies[0], webbSales: undefined }]);
    await render('/outreach');
    expect(text()).toContain('Standard sidebar');
    expect(document.querySelector('select[aria-label="Switch company"]')).toBeNull();
  });
  it('keeps normal staff landing when a different company is selected', async () => {
    localStorage.setItem('selectedOrgId', 'org2');
    await render('/home');
    expect(text()).toContain('Platform operations');
  });
  it('discards a slow organization response from the previous session', async () => {
    let answer!: (rows: typeof companies) => void;
    list.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    await render('/outreach');
    user = { id: 'other', role: 'staff' };
    list.mockResolvedValueOnce([companies[1]]);
    await render('/outreach');
    await act(async () => answer(companies));
    expect(text()).toContain('org2 /outreach');
    expect(text()).toContain('Standard sidebar');
    expect(document.querySelector('select[aria-label="Switch company"]')).toBeNull();
  });
  it('drops the workspace if a permissions refresh returns no sales flag', async () => {
    await render('/outreach');
    list.mockResolvedValueOnce([{ ...companies[0], webbSales: undefined }]);
    await act(async () => { window.dispatchEvent(new Event('refresh-trades')); });
    expect(text()).toContain('Standard sidebar');
    expect(document.querySelector('select[aria-label="Switch company"]')).toBeNull();
  });
  it('suppresses keyboard shortcuts to ordinary company modules only inside the sales workspace', async () => {
    const shortcut = () => new KeyboardEvent('keydown', { key: 'e', metaKey: true, shiftKey: true, cancelable: true });
    await render('/outreach?view=pipeline');
    const event = shortcut();
    await act(async () => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(text()).toContain('org1 /outreach?view=pipeline');
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Switch company"]')!;
    select.value = 'org2';
    await act(async () => { select.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { window.dispatchEvent(shortcut()); });
    expect(text()).toContain('org2 /work?new=1');
  });
});
