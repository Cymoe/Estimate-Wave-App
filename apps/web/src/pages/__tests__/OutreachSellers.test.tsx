import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let role = 'staff';
let unlocked = true;
const contacts = jest.fn(async () => ({ rows: [], county: 'Midland', balanceCents: 0 }));
const preview = jest.fn(async () => ({ rows: [], count: 1, limited: false, truncated: false }));
const create = jest.fn(async () => ({ listId: 'l2' }));
const sellers = jest.fn(async () => ({
  homes: [{ parcelId: 'p', owner: 'Owner', address: '10 Main', mailing: {}, lists: ['pre_foreclosure'], score: 3 }],
  total: 1,
  stacked: 0,
  counts: { pre_foreclosure: 1 },
  lists: [
    { key: 'pre_foreclosure', label: 'Pre-foreclosure' },
    { key: 'absentee', label: 'Absentee owner' },
    { key: 'out_of_state', label: 'Out-of-state owner' },
  ],
}));
let noneposted = false;
const wholesaleLists = jest.fn(async (county: string) => ({
  county,
  countedAt: '2026-12-24T12:00:00.000Z',
  lists: [
    { key: 'tax', label: 'Tax-delinquent', blurb: 'Behind on property taxes, most owed first', count: 212, newest: '2026-12-20', amountsAsOf: '2026-08-06', empty: false },
    { key: 'pre_foreclosure', label: 'Pre-foreclosure', blurb: 'Posted for the courthouse foreclosure auction', count: noneposted ? 0 : 27, saleDate: '2027-01-05', empty: noneposted },
    { key: 'divorce', label: 'Divorce', blurb: 'A divorce filed by or against the owner', count: 0, empty: true },
    { key: 'fire', label: 'Fire damage', blurb: 'A building fire at the property', count: 0, empty: true },
    { key: 'vacant', label: 'Vacant or moved out', blurb: 'Mail came back', count: 40, empty: false },
  ],
}));
let savedLists: unknown[] = [];
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role } }) }));
jest.mock('../../hooks/useMediaQuery', () => ({ useMediaQuery: () => false }));
jest.mock('../../components/layouts/DashboardLayout', () => ({
  OrganizationContext: jest.requireActual<typeof import('react')>('react').createContext({ selectedOrg: { id: 'o1' } }),
}));
const land = { id: 'land', name: 'Sample Land Co', industry: '', accountType: 'real_estate' };
jest.mock('../../components/market/tools', () => ({ useTools: () => ({ unlocked }) }));
jest.mock('../../components/market/WalletBar', () => ({}));
jest.mock('../../lib/api', () => ({
  conversationsAPI: { watchList: () => () => {}, watchThread: () => () => {} },
  outreachAPI: {
    watchCosts: jest.fn(() => () => {}),
    lists: async () => savedLists,
    contacts: () => contacts(),
    preview: (...args: unknown[]) => preview(...(args as [])),
    create: (...args: unknown[]) => create(...(args as [])),
  },
  sellersAPI: {
    sellers: () => sellers(),
    status: async () => ({ source: null }),
    wholesaleLists: (county: string) => wholesaleLists(county),
  },
}));

import OutreachPage from '../OutreachPage';
import { OrganizationContext } from '../../components/layouts/DashboardLayout';

let root: Root;
type Account = Parameters<typeof OrganizationContext.Provider>[0]['value'];
async function show(path: string, account?: Account) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <OrganizationContext.Provider value={account ?? ({ selectedOrg: { id: 'o1' } } as Account)}>
        <Routes>
          <Route path="/outreach" element={<OutreachPage />} />
          <Route path="/outreach/:listId" element={<OutreachPage />} />
        </Routes>
        </OrganizationContext.Provider>
      </MemoryRouter>
    )
  );
}
const link = (name: string) => Array.from(document.links).find((a) => a.textContent?.trim() === name);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text));
const click = (text: string) => act(async () => button(text)!.click());

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  role = 'staff';
  unlocked = true;
  savedLists = [];
  noneposted = false;
  jest.clearAllMocks();
});

it('keeps seller research out of regular Outreach even when a company admin opens a staff link', async () => {
  role = 'admin';
  await show('/outreach?sellers=1');
  expect(link('Seller filters')).toBeUndefined();
  expect(sellers).not.toHaveBeenCalled();
  expect(contacts).toHaveBeenCalled();
});

it('shows research and full exports to staff without company tools, never the contact actions', async () => {
  unlocked = false;
  await show('/outreach?sellers=1');
  expect(sellers).toHaveBeenCalled();
  expect(contacts).not.toHaveBeenCalled();
  expect(link('Back to Ops')?.getAttribute('href')).toBe('/ops');
  expect(button('Preview Likely to sell')).toBeUndefined();
  expect(document.body.textContent).not.toContain('Do not contact');
  expect(document.body.textContent).toContain('Export CSV');
  expect(document.querySelector('[data-testid="actions"]')).toBeNull();
});

it('keeps pre-foreclosure research only and lets staff return to the original list', async () => {
  await show('/outreach/l1');
  await act(async () => link('Seller filters')!.click());
  expect(link('Back to owners')?.getAttribute('href')).toBe('/outreach/l1');
  await click('Pre-foreclosure');
  expect(button('Preview Likely to sell')!.disabled).toBe(true);
  await click('Preview Likely to sell');
  expect(preview).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it('previews every selected seller filter in Ector, preserves edits, and saves only on request', async () => {
  await show('/outreach?sellers=1');
  await click('Odessa (Ector)');
  await click('Absentee owner');
  await click('Out-of-state owner');
  const min = document.querySelector<HTMLSelectElement>('[aria-label="Minimum lists"]')!;
  await act(async () => {
    min.value = '3';
    min.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const definition = { county: 'Ector', who: 'likely_seller', sellerLists: ['absentee', 'out_of_state'], minSellerLists: 3 };
  await click('Preview Likely to sell');
  expect(preview).toHaveBeenCalledWith('o1', definition);
  expect(document.querySelector('[data-testid="built-county"]')?.textContent).toBe('in Ector County');
  expect(document.querySelector('[data-testid="built"]')?.textContent).toContain('highest-scoring home');
  await click('Edit seller filters');
  expect(button('Absentee owner')!.getAttribute('aria-pressed')).toBe('true');
  expect(min.value).toBe('3');
  await click('Preview Likely to sell');
  const title = document.querySelector<HTMLInputElement>('#outreach-title')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Ector sellers');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(create).not.toHaveBeenCalled();
  await click('Save list');
  expect(create).toHaveBeenCalledWith('o1', definition, 'Ector sellers');
});

it('keeps the county and minimum when retrying a failed preview', async () => {
  await show('/outreach?sellers=1');
  preview.mockRejectedValueOnce(new Error('Try later'));
  await click('Preview Likely to sell');
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Try later');
  await click('Retry preview');
  expect(preview).toHaveBeenLastCalledWith('o1', { county: 'Midland', who: 'likely_seller', minSellerLists: 1 });
  expect(document.querySelector('#outreach-title')).not.toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it('wholesale lists: each with its count and newest records, one tap to a preview, saved only on request', async () => {
  await show('/outreach/l1');
  await act(async () => link('Wholesale lists')!.click());
  const card = (key: string) => document.querySelector<HTMLElement>(`[data-testid="wholesale-${key}"]`)!;
  expect(card('tax').textContent).toContain('212');
  expect(card('tax').textContent).toContain('Amounts as of August 6, 2026');
  expect(card('divorce').tagName).toBe('DIV');
  expect(card('divorce').querySelector('a')!.getAttribute('href')).toBe('/ops?tab=sources');
  await click('Odessa (Ector)');
  expect(wholesaleLists).toHaveBeenLastCalledWith('Ector');
  await act(async () => card('tax').click());
  const definition = { county: 'Ector', who: 'wholesale', wholesale: 'tax' };
  expect(preview).toHaveBeenCalledWith('o1', definition);
  expect(document.querySelector('[data-testid="built"]')!.textContent).toContain('Back to wholesale lists');
  expect(create).not.toHaveBeenCalled();
  await click('Save list');
  expect(create).toHaveBeenCalledWith('o1', definition, expect.stringContaining('Tax-delinquent'));
});

const at = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

it('pre-foreclosure is a list like the others: its next sale, a preview, and saved on request', async () => {
  // The address it had as a page of its own still opens the lists.
  await show('/outreach?sellers=1&view=preforeclosure');
  expect(document.querySelector('h1')!.textContent).toBe('Wholesale lists');
  expect(at('wholesale-pre_foreclosure')!.textContent).toContain('Pre-foreclosure27');
  expect(at('wholesale-pre_foreclosure')!.textContent).toContain('Next sale Jan 5');
  await act(async () => at('wholesale-pre_foreclosure')!.click());
  const definition = { county: 'Midland', who: 'wholesale', wholesale: 'pre_foreclosure' };
  expect(preview).toHaveBeenCalledWith('o1', definition);
  await click('Save list');
  expect(create).toHaveBeenCalledWith('o1', definition, expect.stringContaining('Pre-foreclosure'));
});

it('says when a list is saved already: open that one, or save another copy anyway', async () => {
  const definition = { county: 'Midland', who: 'wholesale', wholesale: 'pre_foreclosure' };
  const mine = { id: 'mine', title: 'July auction', who: 'wholesale', rowCount: 27, done: 0, truncated: false, createdAt: '2026-12-22T12:00:00Z' };
  // The same kind of list in another county, or of other records, is another list.
  savedLists = [{ ...mine, id: 'odessa', definition: { ...definition, county: 'Ector' } }, { ...mine, id: 'tax', definition: { ...definition, wholesale: 'tax' } }];
  const look = async () => {
    await act(async () => at('wholesale-pre_foreclosure')!.click());
    await click('Save list');
  };
  await show('/outreach?sellers=1&view=wholesale');
  await look();
  expect(create).toHaveBeenCalledTimes(1);
  // Renamed or not, the one from the same filter is found.
  savedLists = [{ ...mine, definition: { wholesale: 'pre_foreclosure', who: 'wholesale', county: 'Midland' } }];
  await show('/outreach?sellers=1&view=wholesale');
  await look();
  expect(create).toHaveBeenCalledTimes(1);
  expect(at('same-list')!.textContent).toContain('You already have this listJuly auction · 27 owners');
  await click('Save another copy');
  expect(create).toHaveBeenCalledTimes(2);
  await show('/outreach?sellers=1&view=wholesale');
  await look();
  await click('Open it');
  expect(create).toHaveBeenCalledTimes(2);
  expect(at('same-list')).toBeNull();
  expect(document.body.textContent).toContain('July auction');
});

it('points to the Auction page when no homes are in yet', async () => {
  noneposted = true;
  await show('/outreach?sellers=1&view=wholesale');
  expect(at('wholesale-pre_foreclosure')!.textContent).toContain('No homes for Jan 5 yet.');
  expect(at('wholesale-pre_foreclosure')!.querySelector('a')!.getAttribute('href')).toBe('/ops?tab=sources&source=auction');
});

it('never shows the wholesale lists to a company admin', async () => {
  role = 'admin';
  await show('/outreach?sellers=1&view=wholesale');
  expect(wholesaleLists).not.toHaveBeenCalled();
  expect(link('Wholesale lists')).toBeUndefined();
});

const inLand = { selectedOrg: land, setSelectedOrg: jest.fn(), realEstate: land };
it('is the front page of a real estate account: the lists, best ones first, without the staff tabs', async () => {
  await show('/outreach?sellers=1&view=wholesale', inLand);
  expect(document.querySelector('h1')?.textContent).toBe('Find sellers');
  expect(document.querySelector('nav[aria-label="Seller lists"]')).toBeNull();
  const [last, fire] = Array.from(document.querySelectorAll('[data-testid^="wholesale-"]')).slice(-2);
  expect(fire.textContent).toContain('Fire damage');
  expect(fire.querySelector('a')?.textContent).toBe('Ask the city for the list');
  expect(last.textContent).toContain('Divorce');
  expect(last.querySelector('a')?.textContent).toBe('Ask the county for the list');
  expect(link('Build my own filter')?.getAttribute('href')).toBe('/outreach?sellers=1');
  await click('Land owners');
  expect(preview).toHaveBeenCalledWith('land', expect.objectContaining({ who: 'land' }));
});

it('keeps seller pages out of the other companies once there is a real estate account, with a way to it', async () => {
  const setSelectedOrg = jest.fn();
  const other = { selectedOrg: { id: 'o1', name: 'Sample Roofing', industry: '' }, setSelectedOrg, realEstate: land };
  await show('/outreach?sellers=1&view=cash', other);
  expect(document.body.textContent).toContain('This is in your real estate account');
  await click('Open Sample Land Co');
  expect(setSelectedOrg).toHaveBeenCalledWith(land);
  act(() => root.unmount());
  await show('/outreach', other);
  expect(link('Wholesale lists')).toBeUndefined();
  expect(link('Data sources')).toBeTruthy();
  expect(link('Bring lists over')).toBeUndefined();
});

it('offers to bring lists over to the owner only', async () => {
  role = 'super_admin';
  await show('/outreach', inLand);
  expect(link('Bring lists over')?.getAttribute('href')).toBe('/outreach?view=bring');
  act(() => root.unmount());
  role = 'staff';
  await show('/outreach', inLand);
  expect(link('Bring lists over')).toBeUndefined();
});
