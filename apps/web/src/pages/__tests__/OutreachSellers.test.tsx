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
    lists: async () => [],
    contacts: () => contacts(),
    preview: (...args: unknown[]) => preview(...(args as [])),
    create: (...args: unknown[]) => create(...(args as [])),
  },
  sellersAPI: {
    sellers: () => sellers(),
    status: async () => ({ source: null }),
  },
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
