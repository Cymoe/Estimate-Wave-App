import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { prospectsAPI, webbSalesAPI, type SalesRow, type SalesWorkspace } from '../../../lib/api';
import { SalesWorkspaceView } from '../SalesWorkspaceView';
import { isWebbSales } from '../../../lib/webbSales';

jest.mock('../../../lib/api', () => ({
  prospectsAPI: { log: jest.fn(), list: jest.fn() },
  webbSalesAPI: { workspace: jest.fn(), save: jest.fn() },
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
async function show(view: 'today' | 'pipeline' = 'today') {
  await act(async () => root.render(<MemoryRouter><SalesWorkspaceView org="internal" view={view} /></MemoryRouter>));
}

beforeEach(() => {
  jest.resetAllMocks();
  workspace.mockResolvedValue(base);
  save.mockResolvedValue(null);
});

test('only an explicit server flag selects the workspace', () => {
  const account = { id: 'other', name: 'Webb Leads' };
  expect(isWebbSales(account)).toBe(false);
  expect(isWebbSales({ id: '', webbSales: true })).toBe(false);
  expect(isWebbSales({ id: 'internal', webbSales: true })).toBe(true);
});

test('uses saved company contacts and opening question, with no call merely from opening a record', async () => {
  await show();
  expect(text()).toContain('Avery Lee · Owner');
  expect(text()).toContain('“Who follows your quotes?”');
  expect(document.querySelector('a[href^="tel:"]')!.getAttribute('href')).toBe('tel:+14325550101');
  expect(document.querySelector('a[href="/outreach"]')!.getAttribute('href')).toBe('/outreach');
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
  expect(document.querySelectorAll('dd')[1].textContent).toBe('$0');
});

test('callback saves a time and a note to the existing call record and reloads the queue', async () => {
  await show();

  await click('Call back');
  change(/Call back at/, due);
  change(/Call notes/, 'Try after ten');
  workspace.mockResolvedValue({ ...base, callsDone: 1, today: [{ ...office, done: true }, second] });
  await click('Log call');
  expect(text()).toContain('1 / 5');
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

test('edit a paid pilot without logging a call, keeping concurrency protection and notes on failed save', async () => {
  workspace.mockResolvedValue({ ...base, pilotCash: 2500, pipeline: [{ ...office, deal }] });
  save.mockRejectedValueOnce(new Error('Opportunity changed'));
  await show('pipeline');
  expect(text()).toContain('$2,500');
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
  await click('Add opportunity');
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
