import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sale = { id: 's1', address: '100 SAMPLE ST', city: 'MIDLAND', zip: '79701', soldOn: '2026-03-10', buyer: 'Mesa Homes LLC', buyerHomes: 2 };
const full = {
  canSearch: true,
  search: { status: 'done', returned: 25, added: 2, found: 90, at: '2026-12-26T12:00:00Z' },
  sales: [sale, { ...sale, id: 's2', address: '200 SAMPLE ST', agent: { name: 'Ana Diaz', licenseNumber: '1-SA', brokerage: 'Sample Realty' } }],
  agents: [{ key: '1-SA', name: 'Ana Diaz', licenseNumber: '1-SA', brokerage: 'Sample Realty', deals: 1, latest: '2026-03-10' }],
  buyers: [{ key: 'm', buyer: 'Mesa Homes LLC', homes: 2, latest: '2026-03-10' }],
  buyerCount: 1,
};
let data: unknown = full;
const api = {
  overview: jest.fn(async () => data),
  search: jest.fn(async () => null),
  setAgent: jest.fn(async (): Promise<unknown> => ({ options: [] })),
  makeList: jest.fn(async () => ({ listId: 'l1', added: 1, count: 1 })),
};
jest.mock('../../../lib/api', () => ({ get cashSalesAPI() { return api; } }));

import { CashSales } from '../CashSales';

const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text));
const click = async (text: string) => {
  await act(async () => button(text)!.click());
  await flush();
};
const type = async (value: string) => {
  const el = document.body.querySelector('input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  await act(async () => void el.dispatchEvent(new Event('input', { bubbles: true })));
};
let root: ReturnType<typeof createRoot>;
async function render(organizationId: string | undefined = 'o1') {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<MemoryRouter><CashSales organizationId={organizationId} /></MemoryRouter>));
  await flush();
}
beforeEach(() => {
  data = full;
  jest.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

test('a search is paid for only after the cost is shown and agreed to', async () => {
  data = { ...full, search: null, sales: [], agents: [], buyers: [], buyerCount: 0 };
  await render();
  await click('Find up to 25');
  expect(api.search).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('BatchData bills your account for every home');
  await click('Cancel');
  await click('Find up to 25');
  await click('Pay for up to 25 homes');
  expect(api.search).toHaveBeenCalledWith('Midland', 25);
});

test('staff who may not spend see no search', async () => {
  data = { ...full, canSearch: false };
  await render();
  expect(button('Find the next')).toBeUndefined();
});

test('opens the home on Zillow, saves the agent, and asks which when more than one fits', async () => {
  await render();
  expect(document.body.querySelector('[data-testid="cash-progress"]')!.textContent).toBe('1 of 2 homes checked, 1 named the buyer’s agent');
  expect(document.body.querySelectorAll('[data-testid="cash-sale"]')).toHaveLength(1);
  expect(document.body.querySelector('a')!.href).toBe('https://www.zillow.com/homes/100-SAMPLE-ST,-MIDLAND,-TX-79701_rb/');
  api.setAgent.mockResolvedValueOnce({ options: [{ licenseNumber: '2-SA', name: 'Michael Reyes', brokerage: 'Sample Realty' }] });
  await type('Mike Reyes');
  await click('Save');
  await click('Michael Reyes');
  expect(api.setAgent).toHaveBeenLastCalledWith({ id: 's1', name: 'Mike Reyes', licenseNumber: '2-SA' });
  await click('Show checked homes too');
  expect(document.body.textContent).toContain('Active license');
});

test('a page that names nobody is marked, and a failed save keeps what was typed', async () => {
  await render();
  await click('Not shown');
  expect(api.setAgent).toHaveBeenLastCalledWith({ id: 's1', name: '' });
  api.setAgent.mockRejectedValueOnce(new Error('No connection'));
  await type('Ana Diaz');
  await click('Save');
  expect(document.body.querySelector('[role="alert"]')!.textContent).toBe('No connection');
  expect(document.body.querySelector('input')!.value).toBe('Ana Diaz');
});

test('agents and buyers go to Outreach only from a company that has it', async () => {
  await render();
  await click('Put 1 agent');
  expect(api.makeList).toHaveBeenCalledWith('o1', 'Midland', 'agents');
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<MemoryRouter><CashSales /></MemoryRouter>));
  await flush();
  expect(button('Put 1 buyer')!.disabled).toBe(true);
});
