import { act, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { DashboardLayout, OrganizationContext } from '../DashboardLayout';
import { StaffHome } from '../WebbSalesLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const companies = [
  { _id: 'land', name: 'Sample Land Co', accountType: 'real_estate' },
  { _id: 'roofs', name: 'Sample Roofing' },
  { _id: 'webb', id: 'webb', name: 'Webb Leads', webbSales: true },
];
let user: { id: string; role?: string } = { id: 'owner', role: 'super_admin' };
jest.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user, signOut: jest.fn(), session: {} }) }));
jest.mock('../../../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'dark', toggleTheme: jest.fn() }) }));
jest.mock('../../../lib/api', () => ({
  conversationsAPI: { watchList: () => () => {}, watchThread: () => () => {} },
  organizationsAPI: { list: async () => companies }, industriesAPI: { list: async () => [] }, leadsAPI: {},
}));
jest.mock('../../../lib/live', () => ({ useWallet: () => ({ balanceCents: 0 }) }));
jest.mock('../../market/WalletBar', () => ({ openFundingPage: jest.fn(), fundErrorText: String }));
jest.mock('../../settings/TradesEditor', () => ({ TRADES_CHANGED: 'refresh-trades' }));
jest.mock('../../projects/useProjectShortcuts', () => ({ useProjectShortcuts: () => ({ projects: [], refresh: jest.fn() }) }));
jest.mock('../../projects/projectStatus', () => ({}));
jest.mock('../../common/QuickCreateButton', () => ({ QuickCreateButton: () => null }));
jest.mock('../../common/QuickCreateMenu', () => ({}));
jest.mock('../../modals/LineItemModal', () => ({}));
jest.mock('../../activity/ActivityPanel', () => ({ ActivityPanel: () => null }));
jest.mock('../MobileHeader', () => ({ MobileHeader: () => null }));
jest.mock('../MobileMenu', () => ({ MobileMenu: () => null }));
jest.mock('../MobileCreateMenu', () => ({ MobileCreateMenu: () => null }));
jest.mock('../Sidebar', () => ({ Sidebar: () => <p>Standard sidebar</p> }));

function Page() {
  const { selectedOrg, setSelectedOrg, realEstate } = useContext(OrganizationContext);
  const { pathname, search } = useLocation();
  return <>
    <span>{selectedOrg.id} {pathname}{search}</span>
    <button id="open" onClick={() => setSelectedOrg(realEstate!)}>Open</button>
  </>;
}
let root: Root;
const render = async (path: string) => {
  await act(async () => root.render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/home" element={<StaffHome />} />
        <Route path="*" element={<DashboardLayout><Page /></DashboardLayout>} />
      </Routes>
    </MemoryRouter>,
  ));
};
const text = () => document.body.textContent;
const menu = () => document.querySelector('nav[aria-label="Real estate"]');
const pick = async (id: string) => {
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Switch company"]')!;
  select.value = id;
  await act(async () => { select.dispatchEvent(new Event('change', { bubbles: true })); });
};

beforeEach(() => {
  user = { id: 'owner', role: 'super_admin' };
  window.matchMedia = jest.fn().mockImplementation(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  localStorage.setItem('selectedOrgId', 'land');
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('a real estate account', () => {
  it.each(['/home', '/work', '/projects/1', '/price-book', '/bids', '/estimates'])('opens %s on Find sellers, with none of the estimating pages', async (path) => {
    await render(path);
    expect(text()).toContain('land /outreach?sellers=1&view=wholesale');
    expect(text()).toContain('Sample Land Co');
    expect(text()).not.toContain('Standard sidebar');
  });

  it.each([
    ['/outreach?sellers=1&view=wholesale', 'Find sellers'], ['/outreach?sellers=1', 'Find sellers'], ['/outreach?sellers=1&view=cash', 'Buyers'],
    ['/outreach', 'My lists'], ['/outreach/list1?owner=c1', 'My lists'], ['/outreach?view=bring', 'My lists'], ['/outreach?view=deals', 'Deals'], ['/outreach?view=conversations', 'Conversations'],
    ['/outreach/sources', undefined], ['/settings/organization', undefined], ['/leads?lead=l1', undefined],
  ])('keeps %s and marks where you are', async (path, here) => {
    await render(path);
    expect(text()).toContain('land ' + path);
    expect(Array.from(menu()!.querySelectorAll('a'), (a) => a.textContent)).toEqual(['Find sellers', 'My lists', 'Deals', 'Conversations', 'Buyers']);
    expect(menu()!.querySelector('[aria-current="page"]')?.textContent).toBe(here);
  });

  it('keeps settings, the wallet and leads in the account menu', async () => {
    await render('/outreach');
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Account menu"]')!.click());
    expect(text()).toContain('Wallet: $0.00');
    for (const to of ['/leads', '/settings/organization', '/ops']) expect(document.querySelector(`a[href="${to}"]`)).toBeTruthy();
  });

  it('leaves seller records out for somebody who isn’t staff', async () => {
    user = { id: 'helper' };
    await render('/work');
    expect(text()).toContain('land /outreach');
    expect(Array.from(menu()!.querySelectorAll('a'), (a) => a.textContent)).toEqual(['My lists', 'Deals', 'Conversations']);
  });

  it('opens an alert about its own lead on that lead, from another company', async () => {
    localStorage.setItem('selectedOrgId', 'roofs');
    await render('/leads?lead=l1');
    await act(async () => document.querySelector<HTMLButtonElement>('#open')!.click());
    expect(text()).toContain('land /leads?lead=l1');
  });

  it('switches both ways, and never into the other company’s page', async () => {
    localStorage.setItem('selectedOrgId', 'roofs');
    await render('/outreach/list9?owner=c9');
    expect(text()).toContain('Standard sidebar');
    await act(async () => document.querySelector<HTMLButtonElement>('#open')!.click());
    expect(text()).toContain('land /outreach?sellers=1&view=wholesale');
    await pick('webb');
    expect(text()).toContain('webb /outreach?view=today');
    expect(document.querySelector('nav[aria-label="Outreach views"]')).toBeTruthy();
    await pick('land');
    expect(text()).toContain('land /outreach?sellers=1&view=wholesale');
    await pick('roofs');
    expect(text()).toContain('Standard sidebar');
    expect(menu()).toBeNull();
  });
});
