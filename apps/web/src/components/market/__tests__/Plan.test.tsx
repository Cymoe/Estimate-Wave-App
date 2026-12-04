import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const active = { status: 'active', active: true, monthlyCents: 9900, claimsIncluded: 10, extraClaimCents: 1500, claimsLeft: 10, nextClaimCents: 0, periodStart: '2026-10-01T00:00:00Z', nextChargeAt: '2026-11-01T00:00:00Z' };
let plan: unknown = active;
let role = 'user';
let balance = 1200;
const ensurePlan = jest.fn(async () => plan);
const startPlan = jest.fn(async () => {
  throw new Error('Balance too low: $99.00 needed, $12.00 available');
});
const createLink = jest.fn(async () => 'tok');

jest.mock('../../../lib/api', () => ({
  walletAPI: {
    get: async () => ({ balanceCents: balance, typicalLeadCents: 5000, spentCents: 0, leadsBought: 0, wonCents: 0, wonCount: 0, transactions: [], plan }),
    ensurePlan: () => ensurePlan(),
    startPlan: () => startPlan(),
    cancelPlan: async () => undefined,
  },
  fundingAPI: { createLink: () => createLink(), url: (t: string) => `/fund/${t}` },
}));
jest.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', role } }) }));
jest.mock('../../layouts/DashboardLayout', () => ({
  OrganizationContext: require('react').createContext({ selectedOrg: { id: 'o2', name: 'Mio Homes', industry: 'Landscaping' } }),
}));

import { PlanGate, PlanLockPreview, PlanPanel, planLabel } from '../plan';

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
// Roots are unmounted after each test, so a screen left from one test can't react to the next.
const roots: ReturnType<typeof createRoot>[] = [];
async function render(node: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>));
  await flush();
  return container;
}
const clear = () => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = '';
};
afterEach(() => {
  clear();
  jest.clearAllMocks();
  plan = active;
  role = 'user';
  balance = 1200;
});

describe('the monthly plan', () => {
  it('labels every state', () => {
    const now = Date.parse('2026-10-20T00:00:00Z');
    expect(planLabel(null)).toBe('No plan');
    expect(planLabel({ ...active, status: 'trial', nextChargeAt: '2026-10-31T00:00:00Z' }, now)).toBe('Trial · 11 days left');
    expect(planLabel({ ...active, status: 'trial', active: false }, now)).toBe('Trial ended');
    expect(planLabel(active, now)).toBe('Pro plan');
    expect(planLabel({ ...active, monthlyCents: 0 }, now)).toBe('Pro plan · comped');
    expect(planLabel({ ...active, status: 'past_due', active: false }, now)).toBe('Plan paused');
    expect(planLabel({ ...active, status: 'cancelled', active: false }, now)).toBe('Plan ended');
  });

  it('shows the page while the plan is on, and starts the trial on first visit', async () => {
    const container = await render(<PlanGate><p>Estimates list</p></PlanGate>);
    expect(ensurePlan).toHaveBeenCalled();
    expect(container.textContent).toContain('Estimates list');
    expect(container.querySelector('[data-testid="plan-panel"]')).toBeNull();
  });

  it('replaces the page with the lock screen once the trial is over, with the fee off the balance', async () => {
    plan = { ...active, status: 'trial', active: false, nextChargeAt: '2026-09-01T00:00:00Z' };
    balance = 1147700;
    startPlan.mockImplementationOnce(async () => ({ ...active, chargedCents: 9900 }));
    const container = await render(<PlanGate><p>Estimates list</p></PlanGate>);
    expect(container.textContent).not.toContain('Estimates list');
    expect(container.querySelector('[data-testid="plan-lock"]')).not.toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe("Trial's over. Back to work.");
    expect(container.textContent).toContain('$11,477.00');
    expect(container.querySelector('[data-testid="plan-lock-after"]')?.textContent).toBe('$11,378.00');
    expect(container.textContent).toContain('10 claims a month, then $15.00 each');
    const start = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Start Pro — $99.00')!;
    await act(async () => start.click());
    await flush();
    expect(startPlan).toHaveBeenCalled();
    expect(document.body.textContent).toContain("You're on the Pro plan. $99.00 came off your lead balance.");
  });

  it('offers Add funds instead of a start when the balance is short of the fee', async () => {
    plan = { ...active, status: 'trial', active: false, nextChargeAt: '2026-09-01T00:00:00Z' };
    const container = await render(<PlanGate><p>Estimates list</p></PlanGate>);
    expect(container.textContent).toContain('Short by');
    expect(container.querySelector('[data-testid="plan-lock-after"]')?.textContent).toBe('$87.00');
    const buttons = Array.from(container.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(buttons).toContain('Add funds');
    expect(buttons.some((b) => b?.startsWith('Start Pro'))).toBe(false);
  });

  it('says the plan is paused, and still shows the start failing as a notice', async () => {
    plan = { ...active, status: 'past_due', active: false };
    balance = 20000;
    const container = await render(<PlanGate><p>Estimates list</p></PlanGate>);
    expect(container.querySelector('h1')?.textContent).toBe('Plan paused. Back to work.');
    const resume = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Pay and resume — $99.00')!;
    await act(async () => resume.click());
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Balance too low');
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Add funds')).toBe(true);
  });

  it('offers to resume a paid month or continue after the trial without charging again', async () => {
    plan = { ...active, status: 'cancelled', nextChargeAt: '2026-11-01T00:00:00Z' };
    let container = await render(<PlanGate><p>Estimates list</p></PlanGate>);
    // Cancelled but paid up: the page stays open, and the plan panel on /plan would offer to resume.
    expect(container.textContent).toContain('Estimates list');
    clear();
    container = await render(<PlanPanel organizationId="o2" plan={plan} />);
    const resume = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Resume the Pro plan · paid through'))!;
    expect(resume).toBeDefined();
    startPlan.mockImplementationOnce(async () => ({ ...active, chargedCents: 0 }));
    await act(async () => resume.click());
    await flush();
    // The toast renders at the bottom of the page, outside the panel.
    expect(document.body.textContent).toContain("You're on the Pro plan. The next $99.00 comes off your lead balance on");
    expect(document.body.textContent).not.toContain('came off your lead balance');
    clear();
    const trial = { ...active, status: 'trial', nextChargeAt: '2026-10-31T00:00:00Z' };
    container = await render(<PlanPanel organizationId="o2" plan={trial} />);
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.startsWith('Continue after the trial · first $99.00 on'))).toBe(true);
  });

  it('asks before cancelling the plan, and keeps it when the answer is no', async () => {
    const container = await render(<PlanPanel organizationId="o2" plan={active} />);
    await act(async () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Cancel plan')!.click());
    const dialog = document.body.querySelector('[role="dialog"], [role="alertdialog"]')!;
    expect(dialog.textContent).toContain('Cancel the Pro plan?');
    expect(dialog.textContent).toContain('stay open until');
    await act(async () => Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Keep it')!.click());
    await flush();
    expect(document.body.textContent).not.toContain('Plan cancelled');
  });

  it('previews the lock screen for a company on the plan, with its buttons off', async () => {
    balance = 1147700;
    const container = await render(<PlanLockPreview />);
    expect(container.querySelector('[data-testid="plan-lock-preview"]')).not.toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe("Trial's over. Back to work.");
    const start = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Start Pro — $99.00')!;
    expect(start.disabled).toBe(true);
    await act(async () => start.click());
    expect(startPlan).not.toHaveBeenCalled();
  });

  it('gates a super admin too when the company they are looking at is off the plan', async () => {
    role = 'super_admin';
    plan = { ...active, status: 'cancelled', active: false };
    const container = await render(<PlanGate><p>Estimates list</p></PlanGate>);
    expect(container.textContent).not.toContain('Estimates list');
    expect(container.querySelector('h1')?.textContent).toBe("Plan's ended. Back to work.");
  });
});
