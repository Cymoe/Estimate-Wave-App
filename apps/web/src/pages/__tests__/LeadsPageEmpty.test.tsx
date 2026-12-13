import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let wallet: unknown = undefined;
let rows: Array<Record<string, unknown>> = [];
const companyOf = jest.fn<Promise<null | { organizationId: string; name: string }>, [string]>(async () => null);
const setSelectedOrg = jest.fn();
let channels = { texts: true, payments: true };
const setMobile = jest.fn(async (m: string) => m);
jest.mock('../../lib/live', () => ({ useWallet: () => wallet, useLeadChannels: () => channels }));
jest.mock('../../lib/api', () => ({
  leadsAPI: { list: jest.fn(async () => rows), watch: () => () => {}, fillMissingCities: async () => ({}), companyOf: (id: string) => companyOf(id) },
  industriesAPI: { list: jest.fn(async () => []) },
  walletAPI: { get: jest.fn(async () => null) },
  fundingAPI: { createLink: jest.fn(async () => 'tok'), url: (t: string) => `/fund/${t}` },
  usersAPI: { setMobile: (m: string) => setMobile(m) },
}));
jest.mock('../../services/EstimateService', () => ({ EstimateService: {} }));
jest.mock('../../services/LeadExportService', () => ({ LeadExportService: {} }));
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
jest.mock('../../components/estimates/CreateEstimateDrawer', () => ({ CreateEstimateDrawer: () => null }));
jest.mock('../../components/layouts/DashboardLayout', () => {
  const ReactActual = jest.requireActual('react');
  return { OrganizationContext: ReactActual.createContext({ selectedOrg: { id: 'org1' }, setSelectedOrg: (o: unknown) => setSelectedOrg(o) }) };
});

import LeadsPage from '../LeadsPage';

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
async function render(path = '/leads') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => createRoot(container).render(<MemoryRouter initialEntries={[path]}><LeadsPage /></MemoryRouter>));
  await flush();
  return container;
}
const base = { balanceCents: 0, typicalLeadCents: 25000, spentCents: 0, leadsBought: 0, wonCents: 0, wonCount: 0, transactions: [], standingBids: 0 };

afterEach(() => {
  document.body.innerHTML = '';
  wallet = undefined;
  rows = [];
  channels = { texts: true, payments: true };
  window.localStorage.clear();
  jest.clearAllMocks();
});

describe('an alert link for a lead', () => {
  it('switches to the company the lead is in when another of yours is selected', async () => {
    rows = [{ id: 'x1', name: 'Someone else', status: 'new', createdAt: '2026-10-01T00:00:00Z' }];
    companyOf.mockResolvedValueOnce({ organizationId: 'org2', name: 'Peak Roofing' });
    await render('/leads?lead=l9&ack=1');
    expect(companyOf).toHaveBeenCalledWith('l9');
    expect(setSelectedOrg).toHaveBeenCalledWith({ id: 'org2', name: 'Peak Roofing', industry: '' });
  });

  it("says so when the lead isn't in any company of yours", async () => {
    rows = [{ id: 'x1', name: 'Someone else', status: 'new', createdAt: '2026-10-01T00:00:00Z' }];
    const container = await render('/leads?lead=l9');
    expect(setSelectedOrg).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("That lead isn't in any company you belong to");
  });
});

describe('an empty Leads page', () => {
  it('tells a company in the Lead Market where its leads come from, with Add funds and Set your bids', async () => {
    wallet = { ...base, leadTrades: ['roofing'] };
    const container = await render();
    expect(container.textContent).toContain('Leads you buy from Webb Leads land here. Add funds, then set your bids.');
    const labels = Array.from(container.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).toEqual(expect.arrayContaining(['Add funds', 'Set your bids', 'Add your first lead']));
  });

  it('points a company that signed in without applying to the application, with no bid or funding line', async () => {
    wallet = { ...base, leadTrades: [] };
    const c = await render();
    const line = c.querySelector('[data-testid="walk-in-apply"]')!;
    expect(line.textContent).toBe('Want leads sent to you? Apply to buy leads →');
    expect(line.querySelector('a')!.getAttribute('href')).toBe('/apply');
    expect(c.textContent).not.toContain('Two steps to start winning leads');
    expect(c.textContent).not.toContain('pick your trades');
    // Not for a company the owner set up to buy leads, or one with the tools.
    for (const w of [{ ...base, leadTrades: ['roofing'] }, { ...base, leadTrades: [], tools: { unlocked: true } }, { ...base, leadTrades: [], buyerOnly: true, leadCounty: 'Midland' }]) {
      document.body.innerHTML = '';
      wallet = w;
      expect((await render()).querySelector('[data-testid="walk-in-apply"]')).toBeNull();
    }
  });

  it('keeps the plain empty state once bids are set', async () => {
    wallet = { ...base, leadTrades: ['roofing'], standingBids: 2 };
    const container = await render();
    expect(container.textContent).not.toContain('Leads you buy from Webb Leads land here');
    expect(container.textContent).toContain('Log every call or message asking for a quote');
  });
});

describe("a lead buyer's first run", () => {
  const buyer = { ...base, leadTrades: ['painting'], buyerOnly: true, leadCounty: 'Midland', everFunded: false, alerts: { mobiles: 0, viewerRole: 'owner', viewerHasMobile: false } };
  const steps = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-step]')).map((li) => [li.getAttribute('data-step'), li.getAttribute('data-done')]);

  it('walks them through bids, then the balance, then their mobile, with none of the FieldQuote prompts', async () => {
    wallet = buyer;
    const c = await render();
    const card = c.querySelector('[data-testid="buyer-setup"]')!;
    expect(card.textContent).toContain('Get set up to win leads in Midland County');
    expect(steps(c)).toEqual([['bids', 'false'], ['fund', 'false'], ['mobile', 'false']]);
    expect(c.querySelector('a[href="/bids?setup=1"]')?.textContent).toBe('Set your bids');
    expect(card.textContent).toContain('$5,000, $7,500 (+5%), $10,000 (+10%)');
    // Loading the balance is also what unlocks the tools.
    expect(card.textContent).toContain('Loading $5,000 also unlocks Estimates, the Price Book, Projects, Outreach and the Vault.');
    // The setup card replaces the status line, and a buyer gets no CRM buttons.
    expect(c.textContent).not.toContain('Two steps to start winning leads');
    expect(c.textContent).not.toContain('Add sample leads');
    expect(c.textContent).not.toContain('Add your first lead');
    expect(c.querySelector('[data-testid="buyer-empty"]')?.textContent).toContain('in Midland County');
  });

  it('ticks off each step, saves the mobile, and says they are live once', async () => {
    wallet = { ...buyer, standingBids: 1, everFunded: true, balanceCents: 500000 };
    let c = await render();
    expect(steps(c)).toEqual([['bids', 'true'], ['fund', 'true'], ['mobile', 'false']]);
    const input = c.querySelector('input[aria-label="Your mobile"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '432-555-0100');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => (c.querySelector('[data-step="mobile"] form') as HTMLFormElement).requestSubmit());
    expect(setMobile).toHaveBeenCalledWith('432-555-0100');

    document.body.innerHTML = '';
    wallet = { ...buyer, standingBids: 1, everFunded: true, balanceCents: 500000, alerts: { ...buyer.alerts, viewerHasMobile: true } };
    c = await render();
    expect(c.querySelector('[aria-label="You\'re live"]')?.textContent).toContain('You’re live in Midland County');
    await act(async () => Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Got it')!.click());
    expect(c.querySelector('[aria-label="You\'re live"]')).toBeNull();
    document.body.innerHTML = '';
    c = await render();
    expect(c.querySelector('[aria-label="You\'re live"]')).toBeNull();
  });

  it('once the balance unlocks the tools, walks them on to winning the job: prices, first lead, the visit, estimate, send, win', async () => {
    const funded = { ...buyer, standingBids: 1, everFunded: true, balanceCents: 500000, tools: { unlocked: true }, alerts: { ...buyer.alerts, viewerHasMobile: true } };
    wallet = { ...funded, work: { prices: false, lead: false, visit: false, estimate: false, sent: false, won: false } };
    let c = await render();
    let card = c.querySelector('[data-testid="buyer-setup"]')!;
    expect(card.getAttribute('data-phase')).toBe('win');
    expect(card.querySelector('h2')!.textContent).toBe('You’re live in Midland County. Now win the job.');
    expect(steps(c)).toEqual([['prices', 'false'], ['lead', 'false'], ['visit', 'false'], ['estimate', 'false'], ['send', 'false'], ['won', 'false']]);
    expect(card.querySelector('[data-step="prices"] a')!.getAttribute('href')).toBe('/price-book');
    expect(card.querySelector('[data-step="estimate"] a')!.getAttribute('href')).toBe('/work');
    // The estimate comes after a lead and a visit, not before them.
    expect(card.querySelector('[data-step="lead"]')!.textContent).toContain('Get your first lead');
    expect(card.querySelector('[data-step="lead"] a')!.getAttribute('href')).toBe('/marketplace');
    expect(card.querySelector('[data-step="visit"]')!.textContent).toContain('Call the homeowner and book the visit');
    // The bid status line is back under the card: the first half no longer stands in for it.
    expect(c.querySelector('[aria-label="You\'re live"]')).toBeNull();

    // Loaded the balance before setting bids: what's left of the first half, then the steps the balance unlocked.
    document.body.innerHTML = '';
    wallet = { ...funded, standingBids: 0, work: { prices: false, lead: false, visit: false, estimate: false, sent: false, won: false } };
    c = await render();
    card = c.querySelector('[data-testid="buyer-setup"]')!;
    expect(card.querySelector('h2')!.textContent).toBe('Your balance is loaded. Finish setting up in Midland County, then win the job.');
    expect(steps(c)).toEqual([['bids', 'false'], ['fund', 'true'], ['mobile', 'true'], ['prices', 'false'], ['lead', 'false'], ['visit', 'false'], ['estimate', 'false'], ['send', 'false'], ['won', 'false']]);
    expect(card.querySelector('[data-step="bids"] a')!.textContent).toBe('Set your bids');

    // Each step ticks itself off from what the company has really done.
    document.body.innerHTML = '';
    wallet = { ...funded, work: { prices: true, lead: true, visit: false, estimate: false, sent: false, won: false } };
    c = await render();
    expect(steps(c)).toEqual([['prices', 'true'], ['lead', 'true'], ['visit', 'false'], ['estimate', 'false'], ['send', 'false'], ['won', 'false']]);

    // Hide puts it away on this device, leaving one line that brings it back.
    await act(async () => Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Hide')!.click());
    expect(c.querySelector('[data-testid="buyer-setup"]')).toBeNull();
    document.body.innerHTML = '';
    c = await render();
    expect(c.querySelector('[data-testid="buyer-setup"]')).toBeNull();
    expect(c.querySelector('[data-testid="buyer-setup-hidden"]')!.textContent).toBe('Setup: 2 of 6 steps done. Show steps');
    await act(async () => Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Show steps')!.click());
    expect(c.querySelector('[data-testid="buyer-setup"]')).not.toBeNull();
    expect(c.querySelector('[data-testid="buyer-setup-hidden"]')).toBeNull();

    // All four done: one closing line, once.
    window.localStorage.clear();
    document.body.innerHTML = '';
    wallet = { ...funded, work: { prices: true, lead: true, visit: true, estimate: true, sent: true, won: true } };
    c = await render();
    expect(c.querySelector('[data-testid="buyer-setup"]')).toBeNull();
    expect(c.querySelector('[aria-label="You\'re live"]')!.textContent).toContain('You’re all set: bids live in Midland County, prices in, and your first job won.');
    await act(async () => Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Got it')!.click());
    expect(c.querySelector('[aria-label="You\'re live"]')).toBeNull();
  });

  it('leaves out the mobile step until texting is on', async () => {
    channels = { texts: false, payments: true };
    wallet = buyer;
    const c = await render();
    expect(steps(c)).toEqual([['bids', 'false'], ['fund', 'false']]);
  });
});
