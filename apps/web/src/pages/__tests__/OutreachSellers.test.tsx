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
const wholesaleLists = jest.fn(async (county: string) => ({
  county,
  countedAt: '2026-12-24T12:00:00.000Z',
  lists: [
    { key: 'tax', label: 'Tax-delinquent', blurb: 'Behind on property taxes, most owed first', count: 212, newest: '2026-12-20', empty: false },
    { key: 'divorce', label: 'Divorce', blurb: 'A divorce filed by or against the owner', count: 0, empty: true },
    { key: 'vacant', label: 'Vacant or moved out', blurb: 'Mail came back', count: 40, empty: false },
  ],
}));
const posted: Array<Record<string, unknown>> = [
  { id: 'f1', address: '6 FIR ST', kind: 'mortgage', saleDate: '2027-01-05', daysLeft: 12, owner: 'Posted Pam', marketValueCents: 24_000_000 },
  { id: 'f2', address: '80 E COUNTY RD 9', kind: 'mortgage', saleDate: '2027-01-05', daysLeft: 12 },
];
const upcoming = jest.fn(async () => ({ nextSale: '2027-01-05', homes: posted }));
let savedLists: unknown[] = [];
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role } }) }));
jest.mock('../../hooks/useMediaQuery', () => ({ useMediaQuery: () => false }));
jest.mock('../../components/layouts/DashboardLayout', () => ({
  OrganizationContext: jest.requireActual<typeof import('react')>('react').createContext({ selectedOrg: { id: 'o1' } }),
}));
jest.mock('../../components/market/tools', () => ({ useTools: () => ({ unlocked }) }));
jest.mock('../../components/market/WalletBar', () => ({}));
jest.mock('../../lib/api', () => ({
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
  foreclosuresAPI: { upcoming: () => upcoming() },
}));

import OutreachPage from '../OutreachPage';

let root: Root;
async function show(path: string) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/outreach" element={<OutreachPage />} />
          <Route path="/outreach/:listId" element={<OutreachPage />} />
        </Routes>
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
  expect(document.body.textContent).toContain('Research only · Do not contact');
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
  expect(card('tax').textContent).toContain('Newest record Dec 20, 2026');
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

const saved = { id: 'l1', title: 'My owners', who: 'likely_seller', definition: { county: 'Midland', who: 'likely_seller' }, rowCount: 4, done: 0, createdAt: '2026-12-01T12:00:00.000Z' };
const at = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

it('pre-foreclosure homes are a list beside the wholesale ones, for Midland, that works without company tools', async () => {
  unlocked = false;
  await show('/outreach?sellers=1&view=wholesale');
  expect(at('wholesale-pre_foreclosure')!.textContent).toContain('Pre-foreclosure2');
  expect(at('wholesale-pre_foreclosure')!.textContent).toContain('Do not contact');
  await click('Odessa (Ector)');
  expect(at('wholesale-pre_foreclosure')).toBeNull();
  await click('Midland');
  await act(async () => at('wholesale-pre_foreclosure')!.click());
  expect(document.querySelector('h1')!.textContent).toBe('Pre-foreclosure · Midland');
  expect(document.querySelectorAll('[data-testid="posted-home"]')).toHaveLength(2);
});

it('pre-foreclosure homes are to look at: days left, a warning, a search, and nothing to tap', async () => {
  await show('/outreach?sellers=1&view=preforeclosure');
  const box = at('posted-homes')!;
  expect(link('Pre-foreclosure')!.getAttribute('aria-current')).toBe('page');
  expect(box.textContent).toContain('Do not contact these owners');
  expect(box.textContent).toContain('12 days left');
  expect(box.textContent).toContain('Not on the appraisal roll');
  expect(box.querySelectorAll('a, button')).toHaveLength(0);
  expect(document.body.textContent).not.toContain('Export');
  await act(async () => {
    const search = box.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'pam');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(at('posted-count')!.textContent).toBe('1 of 2 homes');
  expect(box.querySelectorAll('[data-testid="posted-home"]')).toHaveLength(1);
});

it('an address with two owners names both, and a search for either finds it', async () => {
  upcoming.mockResolvedValueOnce({
    nextSale: '2027-01-05',
    homes: [...posted, { id: 'f3', address: '9 OAK ST', kind: 'mortgage', saleDate: '2027-01-05', daysLeft: 12, owner: 'Cole Jane', owners: ['Cole Jane', 'Reyes Samuel'], marketValueCents: 24_000_000 }],
  });
  await show('/outreach?sellers=1&view=preforeclosure');
  const box = at('posted-homes')!;
  expect(box.textContent).toContain('2 owners at this address: Cole Jane; Reyes Samuel. Leave them all alone.');
  await act(async () => {
    const search = box.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'reyes');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(at('posted-count')!.textContent).toBe('1 of 3 homes');
});

it('points to the Auction page when no homes are in yet', async () => {
  upcoming.mockResolvedValueOnce({ nextSale: '2027-01-05', homes: [] });
  await show('/outreach?sellers=1&view=wholesale');
  expect(at('wholesale-pre_foreclosure')!.querySelector('a')!.getAttribute('href')).toBe('/ops?tab=sources&source=auction');
});

it('the list menu has the pre-foreclosure homes for staff, with nothing to pin', async () => {
  savedLists = [saved];
  await show('/outreach');
  await act(async () => at('list-picker')!.click());
  expect(at('pre-foreclosure-option')!.textContent).toBe('Pre-foreclosure2 homes · Do not contact');
  expect(document.querySelectorAll('[data-testid="pin-toggle"]')).toHaveLength(1);
  await act(async () => at('pre-foreclosure-option')!.click());
  expect(at('posted-homes')).not.toBeNull();
});

it('Manage lists has them too: open only, no rename or delete', async () => {
  savedLists = [saved];
  await show('/outreach?lists=1');
  const card = at('pre-foreclosure-list-card')!;
  expect(card.textContent).toContain('2 homes · Do not contact');
  expect(Array.from(card.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Open']);
  await act(async () => card.querySelector('button')!.click());
  expect(at('posted-homes')).not.toBeNull();
});

it('a failed read of the auction homes leaves the lists working', async () => {
  savedLists = [saved];
  upcoming.mockRejectedValueOnce(new Error('Try later'));
  await show('/outreach');
  await act(async () => at('list-picker')!.click());
  expect(at('pre-foreclosure-option')!.textContent).toBe('Pre-foreclosureDo not contact');
  expect(document.querySelectorAll('[data-testid="list-option"]')).toHaveLength(1);
});

it('a company admin never sees or reads the auction homes', async () => {
  role = 'admin';
  savedLists = [saved];
  await show('/outreach');
  await act(async () => at('list-picker')!.click());
  expect(at('pre-foreclosure-option')).toBeNull();
  act(() => root.unmount());
  await show('/outreach?lists=1');
  expect(at('lists-overview')).not.toBeNull();
  expect(at('pre-foreclosure-list-card')).toBeNull();
  act(() => root.unmount());
  await show('/outreach?sellers=1&view=preforeclosure');
  expect(at('posted-homes')).toBeNull();
  expect(upcoming).not.toHaveBeenCalled();
});

it('never shows the wholesale lists to a company admin', async () => {
  role = 'admin';
  await show('/outreach?sellers=1&view=wholesale');
  expect(wholesaleLists).not.toHaveBeenCalled();
  expect(upcoming).not.toHaveBeenCalled();
  expect(link('Wholesale lists')).toBeUndefined();
});
