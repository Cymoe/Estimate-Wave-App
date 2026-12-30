import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { prospectsAPI, webbSalesAPI, type SalesRow, type SalesWorkspace } from '../../../lib/api';
import { SalesWorkspaceView } from '../SalesWorkspaceView';
import { isWebbSales } from '../../../lib/webbSales';

jest.mock('../../../lib/api', () => ({
  prospectsAPI: { log: jest.fn(), list: jest.fn() },
  webbSalesAPI: { startToday: jest.fn(), workspace: jest.fn(), save: jest.fn() },
}));
jest.mock('../OutreachCalls', () => ({ CallDialog: () => <div>Full call history</div> }));

const office: SalesRow = {
  prospect: { id: 'p', company: 'Basin Mechanical', phone: '4325550101', city: 'Odessa', status: 'to_call', place: 0,
    trade: 'commercial hvac', contactName: 'Avery Lee', contactTitle: 'Owner', email: 'office@example.com',
    notes: 'Ask for Avery Lee, Owner. “Who follows your quotes?” Handles chillers. https://example.com/' },
};
const second = { prospect: { ...office.prospect, id: 'q', company: 'Mesa Air' } };
const deal = { stage: 'pilot_paid' as const, nextAt: '2027-01-04T15:30:00Z', nextAction: 'Schedule kickoff', pilotAmount: 2500, monthlyAmount: 5000,
  pilotPaidAt: '2027-01-01T15:30:00Z', updatedAt: 'version-1' };
const base: SalesWorkspace = { today: [office, second], pipeline: [], callsDone: 0, pilotCash: 0, activeMrr: 0, hours: { open: true } };
const workspace = jest.mocked(webbSalesAPI.workspace);
const startToday = jest.mocked(webbSalesAPI.startToday);
const save = jest.mocked(webbSalesAPI.save);
const log = jest.mocked(prospectsAPI.log);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement('div'))); });
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  jest.useRealTimers();
});

const click = async (label: string) => {
  const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim().startsWith(label));
  if (!button) throw new Error('Missing button ' + label);
  await act(async () => { button.click(); });
};
const due = '2027-01-06T10:00';
const change = (name: RegExp, value: string) => {
  const label = Array.from(document.querySelectorAll('label')).find(l => name.test(l.textContent || ''));
  const el = label?.querySelector('input,select,textarea') || document.querySelector('input[aria-label="Search companies"]');
  if (!el) throw new Error('Missing field ' + name);
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
};
const text = () => document.body.textContent;
const tile = (label: string) => Array.from(document.querySelectorAll('dt')).find(d => d.textContent === label)?.nextElementSibling?.textContent;
const section = (label: string) => document.querySelector(`section[aria-label="${label}"]`)!;
async function show(view: 'today' | 'pipeline' = 'today') {
  await act(async () => root.render(<MemoryRouter><SalesWorkspaceView org="internal" view={view} /></MemoryRouter>));
}

beforeEach(() => {
  jest.resetAllMocks();
  startToday.mockResolvedValue(null);
  workspace.mockResolvedValue(base);
  save.mockResolvedValue(null);
});

test('only an explicit server flag selects the workspace', () => {
  const account = { id: 'other', name: 'Webb Leads' };
  expect(isWebbSales(account)).toBe(false);
  expect(isWebbSales({ id: '', webbSales: true })).toBe(false);
  expect(isWebbSales({ id: 'internal', webbSales: true })).toBe(true);
});

test('Today waits for the shared plan, reuses it on refresh, and keeps the server order', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2027-01-04T15:00:00Z'));
  let finish!: (result: null) => void;
  startToday.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  workspace.mockResolvedValue({ ...base, today: [second, office] });
  await show();
  expect(startToday).toHaveBeenCalledWith('internal');
  expect(workspace).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(workspace).not.toHaveBeenCalled();
  await act(async () => { finish(null); });
  expect(workspace).toHaveBeenCalledTimes(1);
  const queue = document.querySelectorAll('[aria-label="Call queue"] button');
  expect(queue[0].textContent).toContain('Mesa Air');
  expect(queue[1].textContent).toContain('Basin Mechanical');
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(startToday).toHaveBeenCalledTimes(1);
  expect(workspace).toHaveBeenCalledTimes(2);
});

test('Pipeline only reads and a late Today response cannot replace it', async () => {
  await show('pipeline');
  expect(startToday).not.toHaveBeenCalled();
  let finish!: (result: null) => void;
  startToday.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await show();
  expect(text()).toContain('Loading your sales workspace');
  await show('pipeline');
  await act(async () => { finish(null); });
  expect(startToday).toHaveBeenCalledTimes(1);
  expect(workspace).toHaveBeenCalledTimes(2);
  expect(text()).toContain('Everyone who might become a client');
  await show();
  expect(startToday).toHaveBeenCalledTimes(2);
});

test.each(['2027-01-04T05:58:30Z', '2027-06-04T04:58:30Z'])('a tab left open at %s starts the next Central day and retries without exposing yesterday’s calls', async before => {
  jest.useFakeTimers().setSystemTime(new Date(before));
  await show();
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(startToday).toHaveBeenCalledTimes(1);
  startToday.mockRejectedValueOnce(new Error('Could not prepare Today'));
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(text()).toContain('Could not prepare Today');
  expect(text()).not.toContain('Basin Mechanical');
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
  expect(workspace).toHaveBeenCalledTimes(2);
  workspace.mockResolvedValue({ ...base, today: [second] });
  await click('Try again');
  expect(startToday).toHaveBeenCalledTimes(3);
  expect(text()).toContain('Mesa Air');
  expect(text()).toContain('0 of 1');
});

test('uses saved company contacts and opening question, with no call merely from opening a record', async () => {
  await show();
  expect(text()).toContain('Avery Lee · Owner');
  expect(text()).toContain('“Who follows your quotes?”');
  expect(document.querySelector('a[href^="tel:"]')!.getAttribute('href')).toBe('tel:+14325550101');
  await click('Call details & history');
  expect(text()).toContain('Full call history');
  expect(log).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

test('a meeting and its optional call share one save and no money is counted automatically', async () => {
  await show();

  await click('Meeting booked');
  change(/Due date/, due);
  change(/Deal notes/, 'Call owner');
  await click('Save opportunity');
  expect(save).toHaveBeenCalledWith('internal', expect.objectContaining({
    id: 'p', stage: 'discovery', logCall: true, nextAt: new Date(due).toISOString(), note: 'Call owner', pilotAmount: 2500, monthlyAmount: 5000,
  }));
  expect(log).not.toHaveBeenCalled();
  expect(tile('Monthly income')).toBe('$0');
});

test('callback saves a time and a note to the existing call record and reloads the queue', async () => {
  await show();

  await click('Call back');
  change(/Call back at/, due);
  change(/Call notes/, 'Try after ten');
  workspace.mockResolvedValue({ ...base, callsDone: 1, today: [{ ...office, done: true }, second] });
  await click('Log call');
  expect(text()).toContain('1 of 2');
  expect(startToday).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith('internal', { id: 'p', outcome: 'callback', note: 'Try after ten', callbackAt: new Date(due).toISOString() });
  expect(document.querySelector('article h2')?.textContent).toBe('Mesa Air');
});

test('blocked calls have no dial link or quick log, even with a phone on file', async () => {
  workspace.mockResolvedValue({ ...base, today: [{ ...office, blocked: 'Wait until Monday' }] });
  await show();
  expect(text()).toContain('Wait until Monday');
  expect(text()).not.toContain('Meeting booked');
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
});

test('a restricted company keeps its position without a dial or a false completion', async () => {
  workspace.mockResolvedValue({ ...base, callsDone: 1, today: [
    { ...office, blocked: 'This number has reached the unanswered call limit.' },
    { ...second, done: true },
  ] });
  await show();
  expect(text()).toContain('1 of 2');
  expect(text()).toContain('1 unavailable');
  expect(text()).toContain('unanswered call limit');
  expect(text()).not.toContain('All done');
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
  expect(text()).not.toContain('Meeting booked');
});

test('do-not-call and after-hours restrictions never offer a quick dial or outcome', async () => {
  workspace.mockResolvedValue({ ...base, today: [{ prospect: { ...office.prospect, status: 'do_not_call' } }] });
  await show();
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
  expect(text()).not.toContain('Meeting booked');
  await show('pipeline');
  workspace.mockResolvedValue({ ...base, hours: { open: false, reason: 'Outside calling hours.' } });
  await show();
  expect(text()).toContain('Outside calling hours.');
  expect(text()).toContain('Who follows your quotes?');
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
  expect(text()).not.toContain('Meeting booked');
});

test('edit a paid pilot without logging a call, keeping concurrency protection and notes on failed save', async () => {
  workspace.mockResolvedValue({ ...base, pilotCash: 2500, pipeline: [{ ...office, deal }] });
  save.mockRejectedValueOnce(new Error('Opportunity changed'));
  await show('pipeline');
  expect(text()).toContain('$2,500');
  await click('Basin Mechanical');
  await click('Update opportunity');
  change(/Pipeline stage/, 'active');
  change(/Monthly fee/, '4300');
  change(/Due date/, due);
  change(/Deal notes/, 'Review renewals');
  await click('Save opportunity');
  expect(text()).toContain('Opportunity changed');
  expect(document.querySelector('textarea')?.value).toBe('Review renewals');
  expect(save).toHaveBeenCalledWith('internal', expect.objectContaining({ stage: 'active', monthlyAmount: 4300, expectedUpdatedAt: 'version-1', logCall: undefined }));
  expect(log).not.toHaveBeenCalled();
  await click('Save opportunity');
  expect(document.querySelector('[role=dialog]')).toBeNull();
});

test('a record can enter Pipeline without any dial, including outside the morning queue', async () => {
  jest.mocked(prospectsAPI.list).mockResolvedValue([second.prospect]);
  await show('pipeline');
  jest.useFakeTimers();
  await click('Add a company');
  change(/Search companies/, 'Mesa');
  await act(async () => { jest.advanceTimersByTime(300); });
  await click('Mesa Air');
  change(/Pipeline stage/, 'qualified');
  change(/Due date/, due);
  await click('Save opportunity');
  expect(save).toHaveBeenCalledWith('internal', expect.objectContaining({ id: 'q', stage: 'qualified', logCall: undefined }));
  expect(log).not.toHaveBeenCalled();
});

test('workspace failures offer retry and empty queues are explicit', async () => {
  workspace.mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue({ ...base, today: [] });
  await show();
  expect(text()).toContain('Connection lost');
  await click('Try again');
  expect(text()).toContain('No calls are due');
});

test('the pilot shortcut suggests a two-week review and awaits confirmation', async () => {
  workspace.mockResolvedValue({ ...base, today: [{ ...office, deal }] });
  await show();
  await click('Pilot underway');
  const date = document.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
  expect(new Date(date.value).toISOString()).toBe('2027-01-15T15:30:00.000Z');
  expect(save).not.toHaveBeenCalled();
  await click('Save opportunity');
  expect(save).toHaveBeenCalledWith('internal', expect.objectContaining({
    stage: 'pilot_active', nextAction: 'Review the pilot results with the owner', logCall: true, expectedUpdatedAt: 'version-1',
  }));
});

describe('the rest of Today', () => {
  const at = (id: string, company: string, over: Partial<NonNullable<SalesRow['deal']>>): SalesRow => ({
    prospect: { ...office.prospect, id, company }, deal: { ...deal, ...over },
  });
  beforeEach(() => {
    workspace.mockResolvedValue({ ...base, activeMrr: 5000, pipeline: [
      at('a', 'Oak Mill', { stage: 'pilot_proposed', nextAction: 'Ask for a decision' }),
      at('b', 'Juniper', { stage: 'retainer_proposed', monthlyAmount: 4000 }),
      at('c', 'Verde', { stage: 'pilot_active', nextAction: 'Check in' }),
      at('d', 'Prairie', { stage: 'active', nextAction: 'Monthly review' }),
      at('e', 'Shut', { stage: 'closed' }),
      { prospect: { ...office.prospect, id: 'f', company: 'Only interested', status: 'interested' } },
    ] });
  });

  test('splits offers from other next steps, and never adds one-time and monthly money together', async () => {
    await show();
    expect(tile('Waiting on an answer')).toBe('$2,500');
    expect(text()).toContain('2 offers · plus $4,000 a month');
    expect(tile('Monthly income')).toBe('$5,000');
    expect(text()).toContain('1 active client');
    expect(section('Waiting on an answer').textContent).toMatch(/Oak Mill.*Pilot offer · \$2,500.*Juniper.*Monthly offer · \$4,000 a month/);
    expect(section('Coming up').textContent).toMatch(/Verde.*Check in.*Prairie.*Monthly review/);
    expect(section('Coming up').textContent).not.toMatch(/Oak Mill|Juniper|Shut/);
  });

  test('a tap on an offer opens it to update, and saves and logs nothing by itself', async () => {
    await show();
    await act(async () => { section('Waiting on an answer').querySelector('button')!.click(); });
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('Oak Mill');
    expect(save).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});

describe('Pipeline columns', () => {
  const stages = ['discovery', 'qualified', 'pilot_proposed', 'pilot_paid', 'pilot_active', 'retainer_proposed', 'active', 'closed'] as const;
  const at = (stage: typeof stages[number]): SalesRow => ({ prospect: { ...office.prospect, id: stage, company: `Co ${stage}` }, deal: { ...deal, stage } });
  const names = (label: string) => Array.from(section(label).querySelectorAll('button'), b => b.textContent!.match(/Co [a-z_]+/)?.[0]).filter(Boolean);
  const escape = () => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  const dialogs = () => Array.from(document.querySelectorAll('[role=dialog]'), d => d.getAttribute('aria-label'));
  beforeEach(() => {
    workspace.mockResolvedValue({ ...base, pilotCash: 2500, pipeline: [
      ...stages.map(at), { prospect: { ...office.prospect, id: 'new', company: 'Co interested', status: 'interested' } },
    ] });
  });

  test('every company is in exactly one column, and closed ones are one tap away', async () => {
    await show('pipeline');
    expect(names('Talking')).toEqual(['Co discovery', 'Co qualified', 'Co interested']);
    expect(names('Offer sent')).toEqual(['Co pilot_proposed', 'Co retainer_proposed']);
    expect(names('In a pilot')).toEqual(['Co pilot_paid', 'Co pilot_active']);
    expect(names('Monthly client')).toEqual(['Co active']);
    expect(names('Closed')).toEqual([]);
    await click('Show closed (1)');
    expect(names('Closed')).toEqual(['Co closed']);
    expect(tile('Pilot money received')).toBe('$2,500');
  });

  test('a tap opens the company and saves nothing; Escape closes a form first, then the company', async () => {
    await show('pipeline');
    await click('Co pilot_proposed');
    expect(dialogs()).toEqual(['Co pilot_proposed']);
    expect(document.querySelector('[role=dialog] a[href^="tel:"]')!.getAttribute('href')).toBe('tel:+14325550101');
    expect(document.querySelector('[role=dialog] [aria-current="step"]')?.textContent).toBe('Offer sent');
    await click('Pilot paid');
    expect(dialogs()).toHaveLength(2);
    await escape();
    expect(dialogs()).toEqual(['Co pilot_proposed']);
    await escape();
    expect(dialogs()).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  test('saving closes the company so its new column shows', async () => {
    await show('pipeline');
    await click('Co qualified');
    await click('Left voicemail');
    await click('Log call');
    expect(log).toHaveBeenCalledWith('internal', expect.objectContaining({ id: 'qualified', outcome: 'voicemail' }));
    expect(dialogs()).toEqual([]);
  });
});
