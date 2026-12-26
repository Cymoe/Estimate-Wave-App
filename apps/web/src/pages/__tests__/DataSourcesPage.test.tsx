import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import DataSourcesPage from '../DataSourcesPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockApi = {
  sourceFlow: jest.fn(), sources: jest.fn(), sourceBalance: jest.fn(), tracerfyBalance: jest.fn(),
  retryFailed: jest.fn(), retryNewSources: jest.fn(), contacts: jest.fn(), watchCompanyReport: jest.fn(() => () => {}), enrich: jest.fn(),
};
jest.mock('../../lib/api', () => ({ get outreachAPI() { return mockApi; } }));
jest.mock('../../components/layouts/DashboardLayout', () => ({
  OrganizationContext: jest.requireActual('react').createContext({ selectedOrg: { id: 'o1', name: 'Webb' } }),
}));

const source = (name: string, over: Record<string, unknown> = {}) => ({ name, fields: ['phone', 'email'], connected: true, stats: [], ...over });
const none = { records: { asked: 0, found: 0 }, free: { asked: 0, found: 0 }, paid: { asked: 0, found: 0 }, checks: { asked: 0, found: 0 } };
const blank = { owners: 0, looked: 0, found: 0, none: 0, failed: 0, running: 0, sources: [], stages: none };
const flow = (over: Record<string, unknown> = {}) => ({
  list: { id: 'l1', title: 'Roofing owners', companyOwned: false }, partial: false,
  phone: {
    owners: 10, looked: 8, found: 5, none: 2, failed: 1, running: 0,
    sources: [
      { source: 'permits', asked: 8, found: 1, missed: 7, failed: 0 },
      { source: 'tracerfy', asked: 4, found: 1, missed: 2, failed: 1 },
      { source: 'leadmagic', asked: 7, found: 3, missed: 4, failed: 0 },
      { source: 'tracerfy-dnc', asked: 5, found: 5, missed: 0, failed: 0 },
      { source: 'batchdata', asked: 1, found: 1, missed: 0, failed: 0 },
    ],
    stages: { ...none, records: { asked: 8, found: 1 }, paid: { asked: 7, found: 4 }, checks: { asked: 5, found: 0 } },
  },
  email: { ...blank, owners: 10, looked: 6, found: 2, none: 4, sources: [{ source: 'leadmagic', asked: 6, found: 2, missed: 4, failed: 0 }], stages: { ...none, paid: { asked: 6, found: 2 } } },
  person: blank,
  spent: [{ source: 'leadmagic', micros: 1_250_000 }],
  ...over,
});

const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
let root: Root;
async function render(at = '/outreach/sources?list=l1') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<MemoryRouter initialEntries={[at]}><DataSourcesPage /></MemoryRouter>));
  await flush();
}
const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text))!;
const click = async (text: string) => {
  await act(async () => button(text).click());
  await flush();
};
const cards = (stage: string) => Array.from(document.querySelectorAll(`[data-testid="stage-${stage}"] [data-testid="source-card"]`)).map((c) => c.textContent);
const details = () => document.querySelector('[data-testid="source-details"]')!.textContent;

beforeEach(() => {
  mockApi.sourceFlow.mockResolvedValue(flow());
  mockApi.sourceBalance.mockResolvedValue({ status: 'ok', amount: 15432.5, unit: 'credits', checkedAt: '2026-12-21T18:00:00.000Z' });
  mockApi.tracerfyBalance.mockResolvedValue({ status: 'ok', credits: 940, checkedAt: '2026-12-21T18:00:00.000Z' });
  mockApi.sources.mockResolvedValue([
    source('permits'), source('leadmagic'), source('usaskips', { connected: false }),
    source('tracerfy', { outOfCredit: '2026-11-05T14:00:00.000Z', stats: [{ field: 'phone', attempts: 1, hits: 1, chargedCents: 0, problem: 'Tracerfy: HTTP 402' }] }),
    source('enformion'), source('tracerfy-dnc', { fields: ['phone'] }), source('batchdata', { connected: false }),
  ]);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  jest.clearAllMocks();
});

it('draws the steps in the order they run, with what each source found out of what it was asked', async () => {
  await render();
  expect(mockApi.sourceFlow.mock.calls).toEqual([['o1', 'l1']]);
  expect(Array.from(document.querySelectorAll('[data-testid="flow"] section')).map((s) => s.getAttribute('aria-label'))).toEqual(['Start', 'Public records', 'Paid sources', 'Checks', 'Result']);
  expect(cards('paid')).toEqual([
    '1. LeadMagicWorking3 of 7 foundUp to $1.25 spent15,432.5 credits left',
    '2. TracerfyOn hold for credit1 of 4 found940 credits left',
    '3. EnformionGOWorkingNot asked yet',
  ]);
  // One that isn't connected and never answered is folded away; checks are never a hit rate.
  expect(document.querySelector('[data-testid="stage-paid"] details')?.textContent).toBe('1 not connectedUSASkips');
  expect(cards('checks')).toEqual(['Do Not Call scrub (Tracerfy)Working5 checked']);
  expect(document.querySelector('[aria-label="Result"]')?.textContent).toContain('5Phone found2Nothing found1Didn’t finish');
  expect(document.querySelector('[data-testid="outside"]')?.textContent).toBe('Also found another way: BatchData (1).');
  // Each connected account that can be read is read once; no lookup starts.
  expect(mockApi.sourceBalance.mock.calls).toEqual([['leadmagic']]);
  expect(mockApi.tracerfyBalance).toHaveBeenCalledTimes(1);
  for (const f of [mockApi.retryFailed, mockApi.retryNewSources, mockApi.enrich]) expect(f).not.toHaveBeenCalled();
});

it('switches between phones and emails, and between this list and every owner', async () => {
  await render();
  await click('Emails');
  expect(cards('paid')[0]).toContain('2 of 6 found');
  await click('All owners');
  expect(mockApi.sourceFlow).toHaveBeenLastCalledWith('o1', undefined);
  expect(button('Retry failed lookups')).toBeFalsy();
  expect(document.querySelector('a')?.getAttribute('href')).toBe('/outreach/l1');
  await click('Roofing owners');
  expect(mockApi.sourceFlow).toHaveBeenLastCalledWith('o1', 'l1');
});

it('a source opens to its numbers, and its credits can be asked for again', async () => {
  await render();
  await click('1. LeadMagic');
  expect(details()).toContain('Owners asked about7Found a phone3Found nothing4');
  expect(details()).toContain('15,432.5 credits left');
  mockApi.sourceBalance.mockResolvedValueOnce({ status: 'ok', amount: 15000, unit: 'credits', checkedAt: '2026-12-21T18:05:00.000Z' });
  await click('Check again');
  expect(details()).toContain('15,000 credits left');
});

it("says a source is on hold for credit, and never shows a failed read as zero or the provider's own words", async () => {
  let resolve!: (b: unknown) => void;
  mockApi.tracerfyBalance.mockReset();
  mockApi.tracerfyBalance.mockImplementationOnce(() => new Promise((done) => { resolve = done; })).mockRejectedValueOnce(new Error('Private provider response'));
  await render();
  expect(cards('paid')[1]).toContain('Checking credits…');
  await click('2. Tracerfy');
  expect(details()).toContain('On hold for credit since Nov 5');
  expect(button('Checking…').disabled).toBe(true);
  await act(async () => resolve({ status: 'unauthorized', checkedAt: '2026-12-21T18:00:00.000Z' }));
  expect(details()).toContain('The key was refused.');
  await click('Check again');
  expect(details()).toContain("Couldn't check.");
  expect(cards('paid')[1]).toContain("Couldn't check credits");
  expect(document.body.textContent).not.toMatch(/Private provider response|\b0 credits/);
});

it('makes no guess at a balance it cannot read', async () => {
  await render();
  await click('3. EnformionGO');
  expect(details()).toContain('We can’t read this one from here.');
  expect(button('Check again')).toBeFalsy();
});

it('shows Treg provider outcomes on its card', async () => {
  mockApi.sources.mockResolvedValue([source('treg', { tregActivity: [{ provider: 'hunter', route: 'treg.people.email.find', hit: 1, miss: 2, unknown: 0, error: 0 }] })]);
  await render();
  await click('Treg');
  expect(details()).toContain('Treg providers · 3 calls');
  expect(details()).toContain('Hunter · Email finder · treg.people.email.find1 hit · 2 misses');
});

it('retries failed lookups on this list only after the count is shown and confirmed', async () => {
  await render();
  mockApi.retryFailed.mockResolvedValue({ asked: 2, dryRun: true, more: false });
  await click('Retry failed lookups');
  expect(document.querySelector('[data-testid="retry-failed"]')?.textContent).toContain('for 2 owners on this list?');
  await click('Cancel');
  await click('Retry failed lookups');
  await click('Yes, retry them');
  expect(mockApi.retryFailed.mock.calls).toEqual([['o1', true, 'l1'], ['o1', true, 'l1'], ['o1', false, 'l1', { runKey: expect.stringMatching(/^[a-f0-9]{32}$/) }]]);
});

it('tries a new source on this list only after the count is shown and confirmed', async () => {
  await render();
  mockApi.retryNewSources.mockResolvedValue({ asked: 3, dryRun: true, more: false, sources: ['enformion'] });
  await click('Try new sources');
  expect(document.querySelector('[data-testid="try-new-sources"]')?.textContent).toContain('Try EnformionGO for 3 owners on this list?');
  await click('Cancel');
  expect(mockApi.retryNewSources.mock.calls).toEqual([['o1', true, 'l1']]);
  await click('Try new sources');
  await click('Start retry');
  expect(mockApi.retryNewSources).toHaveBeenLastCalledWith('o1', false, 'l1', { runKey: expect.stringMatching(/^[a-f0-9]{32}$/) });
});

it('reads saved company evidence only for a company list', async () => {
  mockApi.contacts.mockResolvedValue({ rows: [] });
  await render();
  expect(mockApi.watchCompanyReport).not.toHaveBeenCalled();
  mockApi.sourceFlow.mockResolvedValue(flow({ list: { id: 'l1', title: 'Company owned', companyOwned: true } }));
  await click('Refresh');
  expect(mockApi.watchCompanyReport).toHaveBeenCalledWith('o1', 'l1', expect.any(Function), expect.any(Function));
});

it('says so when the numbers cannot be read, and reads them again on Refresh', async () => {
  mockApi.sourceFlow.mockRejectedValueOnce(new Error('no'));
  await render();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("couldn't be read");
  await click('Refresh');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(cards('paid')).toHaveLength(3);
});
