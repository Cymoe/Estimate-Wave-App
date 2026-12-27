import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Dashboard, Run } from '../../../convex/lib/automationRules';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = Date.parse('2026-11-20T14:00:00Z');
const run: Run = {
  kind: 'development', trigger: 'scheduled', status: 'success', at, count: 1, summary: 'One assigned in Today.',
};
const board: Dashboard = {
  client: 'Webb Leads', organizationId: 'owner-company', date: '2026-11-20',
  workflows: [
    { kind: 'recovery', enabled: true, hour: 8, nextAt: at, last: null },
    { kind: 'reactivation', enabled: false, hour: 9, nextAt: null, last: null },
    { kind: 'development', enabled: true, hour: 8, nextAt: at + 86400000, last: run },
  ],
  days: [3, 7, 14, 30], dormantDays: 90,
  queue: [{
    kind: 'development', key: 'sample', title: 'Example HVAC', contact: 'Sample Owner', phone: '4325550100',
    email: 'office@example.com', reason: 'First call', draft: 'Could I speak with Sample Owner?',
    href: '/outreach?view=today', source: 'https://example.com/about', hold: 'Office closed.',
  }],
  history: [run, { ...run, kind: 'recovery', trigger: 'manual', status: 'error', summary: 'No current records available.' }],
};

let role = 'super_admin';
let liveError = '';
const dashboard = jest.fn(() => board);
const api = {
  configure: jest.fn(async () => null),
  runNow: jest.fn(async () => run),
  review: jest.fn(async () => null),
};
jest.mock('../../lib/api', () => ({ get opsAutomationsAPI() { return api; } }));
jest.mock('../../lib/live', () => ({
  useAutomations: () => dashboard(),
  useLiveErrors: () => ({ 'opsAutomations:dashboard': liveError }),
}));
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role, id: 'owner' } }) }));

import AutomationsPage from '../AutomationsPage';

let root: ReturnType<typeof createRoot>;
async function render() {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(
    <MemoryRouter initialEntries={['/ops/automations']}>
      <Routes>
        <Route path="/ops/automations" element={<AutomationsPage />} />
        <Route path="/ops" element={<p>Platform</p>} />
        <Route path="/outreach" element={<p>Webb Leads workspace</p>} />
      </Routes>
    </MemoryRouter>,
  ));
}
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  localStorage.clear();
  jest.clearAllMocks();
  liveError = '';
  role = 'super_admin';
});

const card = (name: string) => document.querySelector<HTMLElement>(`article[aria-label="${name}"]`)!;
const button = (name: string, area: HTMLElement = document.body) => Array.from(area.querySelectorAll('button')).find(b =>
  b.textContent?.trim() === name || b.getAttribute('aria-label') === name)!;
const click = (name: string, area?: HTMLElement) => act(async () => button(name, area).click());
const editDays = async (value: string) => {
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  await act(async () => void field.dispatchEvent(new Event('input', { bubbles: true })));
};

describe('Platform Ops automations', () => {
  it('keeps company data and controls out of staff sessions', async () => {
    role = 'staff';
    await render();
    expect(document.body.textContent).toBe('Platform');
    expect(dashboard).not.toHaveBeenCalled();
  });

  it('withholds all cached data when the backend is unavailable', async () => {
    liveError = "Could not find public function for 'opsAutomations:dashboard'";
    await render();
    expect(document.body.textContent).toContain('not live yet');
    expect(document.body.textContent).not.toContain('Example HVAC');
    expect(button('Run now')).toBeUndefined();
  });

  it('sends one workflow per change and shows scheduled results in Central time', async () => {
    await render();
    const dormant = card('Account reactivation');
    expect(button('Run now', dormant).disabled).toBe(true);
    await click('Resume', dormant);
    expect(api.configure).toHaveBeenCalledWith({ kind: 'reactivation', enabled: true });
    await click('Pause', card('Revenue recovery'));
    expect(api.configure).toHaveBeenCalledWith({ kind: 'recovery', enabled: false });
    await click('Run now', card('New business development'));
    expect(api.runNow).toHaveBeenCalledWith('development');
    await click('Run history');
    const log = document.querySelector('section[aria-label="Run history"]')!.textContent;
    expect(log).toContain('8:00 AM');
    expect(log).toContain('Completed · 1 draft');
    expect(log).toContain('Scheduled');
    expect(log).toContain('Manual');
    expect(log).toContain('No current records available.');
    expect(log).toContain('Failed');
  });

  it('validates cadence and saves schedule settings without changing pause state', async () => {
    await render();
    await click('Edit Revenue recovery schedule');
    await editDays('5, 2, 8');
    await click('Save schedule');
    expect(api.configure).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('increasing');
    await editDays('2, 6, 15');
    const select = document.querySelector('select')!;
    select.value = '18';
    await act(async () => void select.dispatchEvent(new Event('change', { bubbles: true })));
    await click('Save schedule');
    expect(api.configure).toHaveBeenCalledWith({ kind: 'recovery', hour: 18, days: [2, 6, 15] });
    await click('Edit Account reactivation schedule');
    await editDays('20');
    await click('Save schedule');
    expect(api.configure).toHaveBeenCalledTimes(1);
    await editDays('120');
    await click('Save schedule');
    expect(api.configure).toHaveBeenLastCalledWith({ kind: 'reactivation', hour: 9, dormantDays: 120 });
  });

  it('keeps a hold visible, logs only review and opens Today in the verified company', async () => {
    localStorage.setItem('selectedOrgId', 'another-company');
    await render();
    expect(document.body.textContent).toContain('Office closed.');
    expect(document.body.textContent).toContain('(432) 555-0100');
    expect(document.querySelector('a[href="https://example.com/about"]')).not.toBeNull();
    expect(document.querySelector('a[href^="tel:"], a[href^="mailto:"]')).toBeNull();
    await click('Mark reviewed');
    expect(api.review).toHaveBeenCalledWith('development', 'sample');
    expect(localStorage.getItem('selectedOrgId')).toBe('another-company');
    await click('Open Today');
    expect(document.body.textContent).toContain('Webb Leads workspace');
    expect(localStorage.getItem('selectedOrgId')).toBe('owner-company');
  });

  it('never turns untrusted sources or unrelated pages into actions', async () => {
    dashboard.mockReturnValueOnce({
      ...board,
      queue: [{ ...board.queue[0], source: 'javascript:bad()', href: '/other' }],
    });
    await render();
    expect(document.querySelector('a')).toBeNull();
    expect(button('Open Today')).toBeUndefined();
    expect(button('Open Pipeline')).toBeUndefined();
  });
});
