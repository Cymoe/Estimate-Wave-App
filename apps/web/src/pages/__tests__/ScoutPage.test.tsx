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
  outreachAPI: { watchLists: jest.fn(), scoutCounties: jest.fn(), interpret: jest.fn(), create: jest.fn(), lists: jest.fn(),
    watchScoutWeekly: jest.fn(), configureScoutWeekly: jest.fn() },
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
  api.watchScoutWeekly.mockImplementation((_org, update) => { update(null); return jest.fn(); });
  api.scoutCounties.mockResolvedValue({ county: 'Midland', readyCounties: ['Ector'] });
  api.interpret.mockResolvedValue(result);
  api.lists.mockResolvedValue([]);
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

it('says when the same search is saved already, and saves another copy only when asked', async () => {
  api.lists.mockResolvedValue([{ ...research, id: 'mine', title: 'My investors', definition: { who: 'investor', minRentals: 3, county: 'Midland' } }]);
  await preview();
  await click('Save to Outreach');
  expect(api.create).not.toHaveBeenCalled();
  expect(document.querySelector('[data-testid="same-list"]')?.textContent).toContain('You already have this listMy investors · 25 owners');
  await click('Save another copy');
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(document.querySelector('a[href="/outreach/new-list"]')).not.toBeNull();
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

const paused = { active: false, target: 25, revision: 1, runs: [] };
const running = { ...paused, active: true, revision: 2, sourceId: research.id, nextDate: '2026-12-28' };
const weekly = () => document.querySelector<HTMLButtonElement>('.sc-week-toggle')!;
const toggle = () => act(async () => weekly().click());
function select(label: string, value: string) {
  const field = Array.from(document.querySelectorAll('.sc-week-form label')).find(l => l.textContent?.startsWith(label))!.querySelector('select')!;
  act(() => {
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
function withSources() {
  api.watchLists.mockImplementationOnce((_org, update) => {
    update([research, { ...research, id: 'old', archived: true },
      { ...research, id: 'county', scout: undefined, scoutSearch: { prompt: 'County homes', criteria: 'County' } }]);
    return jest.fn();
  });
}

it('only repeats an eligible agent search after review, waiting for confirmation before another change', async () => {
  withSources();
  api.watchScoutWeekly.mockImplementationOnce((_org, update) => { update(paused); return jest.fn(); });
  api.configureScoutWeekly.mockResolvedValue(null);
  await show();
  await toggle();
  expect(document.querySelectorAll('.sc-week-form select')).toHaveLength(2);
  expect(document.querySelectorAll('.sc-week-form label:first-child option')).toHaveLength(2);
  expect(button('Review setup')?.disabled).toBe(true);
  select('Saved agent search', research.id);
  select('Weekly limit', '12');
  await click('Review setup');
  expect(document.querySelector('.sc-week-review')?.textContent).toContain('Up to 12 new prospects every Monday morning');
  expect(document.querySelector('.sc-week-review')?.textContent).toContain(research.scout.offer);
  expect(document.querySelector('.sc-week-review')?.textContent).toContain('No emails will be scheduled or sent');
  expect(api.configureScoutWeekly).not.toHaveBeenCalled();
  await click('Start weekly research');
  await toggle();
  await toggle();
  expect(button('Saving…')?.disabled).toBe(true);
  await click('Saving…');
  expect(api.configureScoutWeekly).toHaveBeenCalledTimes(1);
  expect(api.configureScoutWeekly).toHaveBeenCalledWith('first', { active: true, sourceId: research.id, revision: 1, target: 12 });
  const update = api.watchScoutWeekly.mock.calls[0][1];
  act(() => update({ ...running, target: 12, runs: [{date: '2026-12-21', title: 'Weekly list', count: 7, listId: 'week-1'}] }));
  expect(weekly().textContent).toContain('Mon, Dec 28');
  expect(document.querySelector('.sc-week-runs a')?.getAttribute('href')).toBe('/outreach/week-1');
  await click('Pause research');
  expect(api.configureScoutWeekly).toHaveBeenLastCalledWith('first', { active: false, sourceId: research.id, revision: 2, target: 12 });
  act(() => update({ ...paused, sourceId: research.id, target: 12, revision: 3 }));
  select('Weekly limit', '5');
  await click('Review setup');
  await click('Resume weekly research');
  expect(api.configureScoutWeekly).toHaveBeenLastCalledWith('first', { active: true, sourceId: research.id, revision: 3, target: 5 });
  expect(api.create).not.toHaveBeenCalled();
});

it('offers setup guidance without controls for an unconnected company and ignores late updates from the previous company', async () => {
  const stop = jest.fn();
  api.watchScoutWeekly.mockImplementationOnce((_org, update) => { update(running); return stop; });
  await show();
  await toggle();
  expect(weekly().textContent).toContain('Active');
  const update = api.watchScoutWeekly.mock.calls[0][1];
  await show('second');
  expect(stop).toHaveBeenCalledTimes(1);
  act(() => update(running));
  expect(weekly().getAttribute('aria-expanded')).toBe('false');
  await toggle();
  expect(weekly().textContent).not.toContain('Active');
  expect(document.querySelector('.sc-week-content')?.textContent).toContain('Ask the company owner');
  expect(document.querySelector('.sc-week-content button')).toBeNull();
  expect(api.configureScoutWeekly).not.toHaveBeenCalled();
});

it('permits pausing when a source disappears and checks server state after a failed change', async () => {
  api.watchScoutWeekly.mockImplementationOnce((_org, update) => {
    update({ ...running, nextDate: undefined, issue: 'Source unavailable' });
    return jest.fn();
  }).mockImplementationOnce((_org, update) => { update({ ...paused, sourceId: research.id }); return jest.fn(); });
  api.configureScoutWeekly.mockRejectedValueOnce(new Error('Timed out'));
  await show();
  expect(weekly().textContent).toContain('Source unavailable');
  await toggle();
  await click('Pause research');
  expect(document.querySelector('.sc-weekly [role=alert]')?.textContent).toContain('Change unconfirmed');
  await click('Reload settings');
  expect(weekly().textContent).toContain('Paused');
  expect(document.querySelector('.sc-week-content')?.textContent).toContain('Choose Agent research');
  expect(api.configureScoutWeekly).toHaveBeenCalledTimes(1);
});

it('recovers a failed weekly subscription and blocks resume for an unavailable mailbox', async () => {
  withSources();
  api.watchScoutWeekly.mockImplementationOnce((_org, _update, error) => {
    error(Object.assign(new Error('Offline'), { status: 500, name: 'APIError' }));
    return jest.fn();
  }).mockImplementationOnce((_org, update) => {
    update({ ...paused, sourceId: research.id, issue: 'Check the connected account.' });
    return jest.fn();
  });
  await show();
  await toggle();
  await click('Retry');
  expect(weekly().textContent).toContain('Check the connected account.');
  expect(button('Review setup')).toBeUndefined();
  expect(api.configureScoutWeekly).not.toHaveBeenCalled();
});
