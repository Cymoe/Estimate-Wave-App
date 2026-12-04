import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { FunnelPanel, type FunnelWindow, type Nudge, type PlatformKeys } from '../FunnelPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let counts: FunnelWindow[] | undefined;
let nudges: Nudge[] | undefined;
let keys: PlatformKeys | undefined;
const saveStripeKey = jest.fn(async (..._a: unknown[]) => ({ live: false }));
const saveTwilio = jest.fn(async (..._a: unknown[]) => null);
jest.mock('../../../lib/live', () => ({ useFunnelCounts: () => counts, useFunnelNudges: () => nudges, usePlatformKeys: () => keys }));
jest.mock('../../../lib/api', () => ({
  funnelAPI: {
    saveStripeKey: (...a: unknown[]) => saveStripeKey(...a),
    saveTwilio: (...a: unknown[]) => saveTwilio(...a),
    removeStripeKey: jest.fn(),
    removeTwilio: jest.fn(),
  },
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async (owner: boolean) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<FunnelPanel owner={owner} />));
};
const type = async (label: string, value: string) => {
  const el = container.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const button = (text: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === text) as HTMLButtonElement;

beforeEach(() => {
  counts = [
    { days: 30, applied: 10, waiting: 2, approved: 6, signedIn: 4, funded: 2, firstLead: 1 },
    { days: 90, applied: 20, waiting: 2, approved: 12, signedIn: 8, funded: 5, firstLead: 3 },
  ];
  nudges = [{ applicationId: 'a1', organizationId: 'o1', companyName: 'Basin Paint Co.', contactName: 'Ana', phone: '4325550199', email: 'a@x', county: 'Midland', stage: 'fund', days: 4, reminders: 1 }];
  keys = { canStore: true, stripe: { on: false, fromEnv: false, hint: null, live: null, webhook: false }, twilio: { on: false, fromEnv: false, hint: null, from: null } };
  saveStripeKey.mockClear();
  saveTwilio.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('FunnelPanel', () => {
  it('shows each step with its share of the step before, and who needs a nudge with a Call link', async () => {
    await render(false);
    const d30 = container.querySelector('[aria-label="Funnel, last 30 days"]')!;
    expect(Array.from(d30.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['10Applied', '6Approved60%', '4Signed in67%', '2Funded50%', '1First lead50%']);
    expect(container.textContent).toContain('2 waiting on you');
    const nudge = container.querySelector('[aria-label="Needs a nudge"]')!;
    expect(nudge.textContent).toContain('Hasn’t loaded a balance for 4 days · reminded once');
    expect(nudge.querySelector('a[href="tel:+14325550199"]')!.textContent).toBe('Call (432) 555-0199');
    // Staff don't see the keys.
    expect(container.querySelector('[aria-label="Payments and texts"]')).toBeNull();
  });

  it('the owner sees payments and texts are off, and saves the Stripe key and Twilio', async () => {
    await render(true);
    const panel = container.querySelector('[aria-label="Payments and texts"]')!;
    expect(panel.textContent).toContain('off: companies can’t pay online');
    expect(panel.textContent).toContain('off: lead alerts go by email only');
    await type('Stripe secret key', 'sk_test_123');
    await act(async () => button('Save Stripe key').click());
    expect(saveStripeKey).toHaveBeenCalledWith('sk_test_123');
    expect(container.textContent).toContain('Stripe connected.');
    await type('Twilio Account SID', 'AC1');
    await type('Twilio auth token', 'tok');
    await type('Twilio number', '4325550000');
    await act(async () => button('Save Twilio').click());
    expect(saveTwilio).toHaveBeenCalledWith('AC1', 'tok', '4325550000');
  });

  it('says when a key is on', async () => {
    keys = { canStore: true, stripe: { on: true, fromEnv: false, hint: 'cdef', live: false, webhook: true }, twilio: { on: true, fromEnv: false, hint: 'abcd', from: '+14325550000' } };
    nudges = [];
    await render(true);
    expect(container.textContent).toContain('on · key …cdef · test mode');
    expect(container.textContent).toContain('on · from (432) 555-0000');
    expect(container.querySelector('[aria-label="Needs a nudge"]')).toBeNull();
  });
});
