import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { OrganizationContext } from '../../components/layouts/DashboardLayout';
import { outreachAPI, type OutreachInterpreted, type OutreachListSummary } from '../../lib/api';
import ScoutPage from '../ScoutPage';

jest.mock('../ScoutPage.css', () => ({}));
jest.mock('../../components/layouts/DashboardLayout', () => ({
  OrganizationContext: jest.requireActual<typeof import('react')>('react').createContext(null),
}));
jest.mock('../../lib/api', () => ({
  outreachAPI: { watchLists: jest.fn(), scoutCounties: jest.fn(), interpret: jest.fn(), create: jest.fn() },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = jest.mocked(outreachAPI);
const query = 'Find investors with three rental homes';
const result = {
  ok: true, title: 'Rental investors', explanation: 'Owners with three or more rentals',
  definition: { county: 'Midland', who: 'investor', minRentals: 3 },
  count: 2, total: 2, limited: false, truncated: false, preview: [],
} satisfies OutreachInterpreted;
const research = {
  id: 'rental-turns', title: 'Rental turns', researchCampaignId: 'research-1',
  who: 'custom', definition: { county: 'Ector', who: 'custom' },
  createdAt: '2026-12-22T12:00:00Z', rowCount: 25, done: 0, truncated: false,
  scout: { prompt: 'Find property managers', criteria: 'Active listings', offer: 'Help between tenants' },
} satisfies OutreachListSummary;

let root: Root;
beforeEach(() => {
  jest.resetAllMocks();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  api.watchLists.mockImplementation((_org, update) => { update([]); return jest.fn(); });
  api.scoutCounties.mockResolvedValue({ county: 'Midland', readyCounties: ['Ector'] });
  api.interpret.mockResolvedValue(result);
  api.create.mockResolvedValue({ listId: 'new-list', rowCount: 2, added: 2, truncated: false });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

async function show(id = 'first') {
  await act(async () => root.render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <OrganizationContext.Provider value={{ selectedOrg: { id, name: id, industry: 'Services' }, setSelectedOrg: jest.fn() }}>
        <ScoutPage />
      </OrganizationContext.Provider>
    </MemoryRouter>
  ));
}

const button = (name: string) => Array.from(document.querySelectorAll('button'))
  .find(b => b.textContent?.trim() === name);
const click = (name: string) => act(async () => button(name)!.click());
const request = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Describe your prospects"]')!;
function type(input: HTMLTextAreaElement | HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function preview() {
  await show();
  type(request(), query);
  await click('Preview matches');
}

it('previews county matches and only creates an Outreach list after explicit save', async () => {
  await preview();
  expect(api.interpret).toHaveBeenCalledWith('first', query, 'Midland');
  expect(document.body.textContent).toContain('2 matches in Midland County');
  expect(api.create).not.toHaveBeenCalled();
  type(document.querySelector<HTMLInputElement>('.sc-save input')!, ' Local investors ');
  await click('Save to Outreach');
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledWith('first', result.definition, 'Local investors', {
    prompt: query, criteria: result.explanation, requestId: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/),
  });
  expect(document.querySelector('a[href="/outreach/new-list"]')?.textContent).toContain('Open in Outreach');
  expect(button('Save to Outreach')).toBeUndefined();
});

it('reuses the same request ID when retrying an unconfirmed save', async () => {
  api.create.mockRejectedValueOnce(new Error('Timed out'));
  await preview();
  await click('Save to Outreach');
  expect(document.body.textContent).toContain('Save unconfirmed');
  await click('Save to Outreach');
  expect(api.create).toHaveBeenCalledTimes(2);
  expect(api.create.mock.calls[0][3]?.requestId).toBeTruthy();
  expect(api.create.mock.calls[1]).toEqual(api.create.mock.calls[0]);
  expect(document.querySelector('a[href="/outreach/new-list"]')).not.toBeNull();
});

it('offers no save for zero matches or after changing the original search', async () => {
  api.interpret.mockResolvedValueOnce({ ...result, count: 0, total: 0 });
  await preview();
  expect(document.body.textContent).toContain('Try fewer filters');
  expect(button('Save to Outreach')).toBeUndefined();
  await click('Preview matches');
  expect(button('Save to Outreach')).toBeDefined();
  type(request(), 'Find apartment owners');
  expect(button('Save to Outreach')).toBeUndefined();
  expect(api.create).not.toHaveBeenCalled();
});

it('opens an agent brief and reuses the prompt, criteria, offer and county for a review-only request', async () => {
  api.watchLists.mockImplementationOnce((_org, update) => { update([research]); return jest.fn(); });
  await show();
  const details = document.querySelector<HTMLButtonElement>('article button[aria-expanded]')!;
  act(() => details.click());
  expect(document.body.textContent).toContain(research.scout.prompt);
  expect(document.querySelector('article a')?.getAttribute('href')).toBe('/outreach/rental-turns');
  request().scrollIntoView = jest.fn();
  await click('Reuse search');
  expect(request().value).toBe('Find property managers\nActive listings\nHelp between tenants');
  expect(button('Agent research')?.getAttribute('aria-pressed')).toBe('true');
  await click('Copy request');
  const copy = document.querySelector<HTMLTextAreaElement>('[aria-label="Request to copy"]')!;
  expect(copy.value).toContain('Ector County');
  expect(copy.value).toContain('Do not schedule or send.');
  expect(api.interpret).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});

it('clears previews and ignores late list updates when switching companies', async () => {
  const stop = jest.fn();
  api.watchLists.mockImplementationOnce((_org, update) => { update([research]); return stop; });
  await preview();
  expect(document.body.textContent).toContain(research.title);
  const updateFirst = api.watchLists.mock.calls[0][1];
  await show('second');
  expect(stop).toHaveBeenCalledTimes(1);
  expect(api.watchLists.mock.calls[1][0]).toBe('second');
  act(() => updateFirst([research]));
  expect(document.body.textContent).not.toContain(research.title);
  expect(request().value).toBe('');
  expect(button('Save to Outreach')).toBeUndefined();
  expect(api.create).not.toHaveBeenCalled();
});
