import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tools = { unlocked: true, by: 'funded', at: '2026-10-01T00:00:00Z', claimCents: 1500, minimumCents: 500000 };
const locked = { ...tools, unlocked: false, by: null, at: null };
let pool: unknown = { locked: true, count: 2, tools: locked, leads: [] };
let wallet: unknown = { buyerOnly: true, loadedCents: 200000, tools: locked };
const claim = jest.fn(async () => ({ orgLeadId: 'ol2', priceCents: 1500 }));
const createLink = jest.fn(async (_id: string) => 'tok');
jest.mock('../../lib/live', () => ({ useOlderLeads: () => pool, useWallet: () => wallet }));
jest.mock('../../lib/api', () => ({
  walletAPI: {
    get: async () => ({ balanceCents: 10000, typicalLeadCents: 5000, spentCents: 0, leadsBought: 0, wonCents: 0, wonCount: 0, transactions: [] }),
    claim: (...a: unknown[]) => claim(...(a as [])),
  },
  fundingAPI: { createLink: (id: string) => createLink(id), url: (t: string) => `/fund/${t}` },
}));
jest.mock('../../components/layouts/DashboardLayout', () => ({
  OrganizationContext: require('react').createContext({ selectedOrg: { id: 'o2', name: 'Mio Homes', industry: 'Landscaping' } }),
}));
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', role: 'user' } }) }));

import VaultPage from '../VaultPage';

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const byText = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);

async function render() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => createRoot(container).render(<MemoryRouter><VaultPage /></MemoryRouter>));
  await flush();
  return container;
}
afterEach(() => {
  document.body.innerHTML = '';
  jest.clearAllMocks();
  pool = { locked: true, count: 2, tools: locked, leads: [] };
  wallet = { buyerOnly: true, loadedCents: 200000, tools: locked };
});

describe('The Vault', () => {
  it('stays locked until the minimum is loaded: the count, how far along, and Load your balance', async () => {
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    await render();
    expect(document.body.querySelector('[data-testid="vault-locked"]')!.textContent).toBe('2 leads in your trades are waiting in the Vault.');
    const lock = document.body.querySelector('[data-testid="tools-lock"]')!;
    expect(lock.getAttribute('data-buyer')).toBe('true');
    expect(lock.textContent).toContain('These come with your leads.');
    expect(lock.querySelector('[data-testid="tools-progress"]')!.textContent).toBe('$2,000.00of $5,000.00 loaded');
    expect(document.body.querySelector('[data-testid="vault-table"]')).toBeNull();
    // No plan to start and no trial: the only way in is loading the balance.
    expect(document.body.textContent).not.toContain('$99');
    await act(async () => byText('Load your balance')!.click());
    await flush();
    expect(createLink).toHaveBeenCalledWith('o2');
    open.mockRestore();
  });

  it('points a company that never applied to the application, not to a payment', async () => {
    wallet = { buyerOnly: false, loadedCents: 0, tools: locked };
    await render();
    const lock = document.body.querySelector('[data-testid="tools-lock"]')!;
    expect(lock.getAttribute('data-buyer')).toBe('false');
    expect(lock.textContent).toContain('These tools come with a Webb Leads account.');
    expect(lock.querySelector('a[href="/apply"]')!.textContent).toBe('Apply to buy leads');
    expect(byText('Load your balance')).toBeUndefined();
    expect(lock.querySelector('[data-testid="tools-progress"]')).toBeNull();
  });

  it('lists the leads for a company with the tools and claims one at the flat price', async () => {
    wallet = { buyerOnly: true, loadedCents: 500000, tools };
    pool = {
      locked: false,
      count: 1,
      tools,
      leads: [{ id: 'm9', jobType: 'landscaping', tradeName: 'Landscaping', city: 'Midland', county: 'Midland', summary: 'Sod and drip', receivedAt: '2026-10-01T00:00:00Z', ageDays: 9, matchesTrades: true, verified: { at: '2026-10-18T15:00:00Z', note: 'Still wants it done' } }],
    };
    await render();
    expect(document.body.textContent).toContain('$15.00 to claim one');
    const table = document.body.querySelector('[data-testid="vault-table"]')!;
    expect(table.textContent).toContain('Midland · Midland County');
    expect(table.textContent).toContain('Confirmed Oct 18 · Still wants it done');
    expect(table.textContent).toContain('9 days');
    await act(async () => byText('Claim · $15.00')!.click());
    await flush();
    // The price is confirmed before it comes off the balance.
    const dialog = document.body.querySelector('[role="dialog"], [role="alertdialog"]')!;
    expect(dialog.textContent).toContain('$15.00 comes off your lead balance');
    await act(async () => Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Claim · $15.00')!.click());
    await flush();
    expect(claim).toHaveBeenCalledWith('m9', 'o2');
    expect(document.body.querySelector('[role="status"]')?.textContent).toContain('Lead claimed');
    expect(document.body.querySelector('[role="status"] a')?.getAttribute('href')).toBe('/leads?lead=ol2');
  });

  it('is the Vault\'s leads only: permits live in the Webb Report', async () => {
    wallet = { buyerOnly: true, loadedCents: 500000, tools };
    pool = { locked: false, count: 0, tools, leads: [] };
    await render();
    expect(document.body.querySelector('[role="tablist"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Permits near you');
    expect(document.body.querySelector('[data-testid="permits-near-you"]')).toBeNull();
    expect(document.body.textContent).toContain('Nothing in the Vault right now.');
  });
});
