import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { LeadAssistantPanel, type LeadAssistantSettings, type LeadVisit } from '../LeadAssistantPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOURS = [
  ...[1, 2, 3, 4, 5].map((day) => ({ day, from: '17:00', to: '19:00' })),
  { day: 6, from: '09:00', to: '15:00' },
];
const base: LeadAssistantSettings = { enabled: false, smsEnabled: false, emailEnabled: true, hours: HOURS, visitMinutes: 60, timezone: 'America/Chicago', notes: [], canEdit: true };
let settings: LeadAssistantSettings | undefined;
let visits: LeadVisit[] | undefined;
const saveSettings = jest.fn<Promise<null>, unknown[]>(async () => null);
const cancelVisit = jest.fn<Promise<null>, unknown[]>(async () => null);

jest.mock('../../../lib/live', () => ({
  useLeadAssistantSettings: () => settings,
  useLeadVisits: () => visits,
}));
jest.mock('../../../lib/api', () => ({
  leadAssistantAPI: {
    saveSettings: (...args: unknown[]) => saveSettings(...args),
    cancelVisit: (...args: unknown[]) => cancelVisit(...args),
  },
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<LeadAssistantPanel />));
};
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
};
const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
const toggle = (label: string) => document.body.querySelector(`[role="switch"][aria-label="${label}"]`);

beforeEach(() => {
  settings = { ...base };
  visits = [];
  saveSettings.mockClear();
  cancelVisit.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('LeadAssistantPanel', () => {
  it('shows nothing until the settings have loaded', async () => {
    settings = undefined;
    await render();
    expect(container.innerHTML).toBe('');
  });

  it('is off by default and says nothing is sent; turning it on asks first, and Keep it off changes nothing', async () => {
    await render();
    expect(toggle('Lead assistant')!.getAttribute('aria-checked')).toBe('false');
    expect(container.textContent).toContain('Nothing is sent while it is off.');
    await click(toggle('Lead assistant'));
    const dialog = document.body.querySelector('[role="alertdialog"], [role="dialog"]')!;
    expect(dialog.textContent).toContain('Turn the lead assistant on?');
    expect(dialog.textContent).toContain('It will start messaging new leads by email');
    expect(saveSettings).not.toHaveBeenCalled();
    await click(button('Keep it off'));
    expect(saveSettings).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('Turn the lead assistant on?');

    await click(toggle('Lead assistant'));
    await click(button('Turn it on'));
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenCalledWith({ enabled: true });
  });

  it('turning it off needs no question', async () => {
    settings = { ...base, enabled: true };
    await render();
    expect(toggle('Lead assistant')!.getAttribute('aria-checked')).toBe('true');
    await click(toggle('Lead assistant'));
    expect(saveSettings).toHaveBeenCalledWith({ enabled: false });
    expect(document.body.textContent).not.toContain('Turn the lead assistant on?');
  });

  it('has texting and email switches, with the note about registering the number, and saves the open hours', async () => {
    await render();
    await click(button('Texting, email and open hours'));
    expect(container.textContent).toContain('Turn on once your Twilio number is registered for business texting.');
    expect(toggle('Text messages')!.getAttribute('aria-checked')).toBe('false');
    expect(toggle('Email')!.getAttribute('aria-checked')).toBe('true');
    await click(toggle('Text messages'));
    expect(saveSettings).toHaveBeenLastCalledWith({ smsEnabled: true });
    await click(toggle('Email'));
    expect(saveSettings).toHaveBeenLastCalledWith({ emailEnabled: false });

    // Monday to Saturday are open with the starting hours; Sunday is closed.
    expect((container.querySelector('[aria-label="Monday from"]') as HTMLInputElement).value).toBe('17:00');
    expect((container.querySelector('[aria-label="Saturday to"]') as HTMLInputElement).value).toBe('15:00');
    expect(container.querySelector('[aria-label="Sunday from"]')).toBeNull();
    // Close Friday, then save.
    await click(container.querySelector('[aria-label="Open on Friday"]'));
    await click(button('Save hours'));
    expect(saveSettings).toHaveBeenLastCalledWith({ hours: HOURS.filter((h) => h.day !== 5), visitMinutes: 60 });
    expect(container.textContent).toContain('Saved');
  });

  it('what is not set up yet is said in plain words, and a failed save shows why', async () => {
    settings = { ...base, notes: ["Emails will go out, but replies by email aren't set up yet, so the assistant won't see a homeowner's answer to an email."] };
    saveSettings.mockRejectedValueOnce(new Error('Only Webb Leads admins can do this'));
    await render();
    expect(container.textContent).toContain("replies by email aren't set up yet");
    await click(toggle('Lead assistant'));
    await click(button('Turn it on'));
    expect(document.body.querySelector('[role="alert"]')!.textContent).toContain('Only Webb Leads admins can do this');
  });

  it('the owner chooses our own company, where kept leads and booked visits land; staff only see which it is', async () => {
    settings = { ...base, ownCompany: null, companies: [{ id: 'o1', name: 'GoodFit Painting' }, { id: 'o2', name: 'Myles Webb General Construction' }] };
    await render();
    const pick = document.body.querySelector('select[aria-label="Our own company"]') as HTMLSelectElement;
    expect(Array.from(pick.options).map((o) => o.textContent)).toEqual(['Not chosen', 'GoodFit Painting', 'Myles Webb General Construction']);
    expect(pick.value).toBe('');
    await act(async () => {
      pick.value = 'o1';
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(saveSettings).toHaveBeenCalledWith({ ownOrganizationId: 'o1' });
    // Choosing none again clears it.
    await act(async () => {
      pick.value = '';
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(saveSettings).toHaveBeenLastCalledWith({ ownOrganizationId: null });
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    settings = { ...base, canEdit: false, ownCompany: { id: 'o1', name: 'GoodFit Painting' }, companies: [] };
    await render();
    expect(document.body.querySelector('select[aria-label="Our own company"]')).toBeNull();
    expect(container.textContent).toContain('GoodFit Painting');
  });

  it('staff who are not the owner can look but not change', async () => {
    settings = { ...base, canEdit: false };
    await render();
    expect((toggle('Lead assistant') as HTMLButtonElement).disabled).toBe(true);
    await click(button('Texting, email and open hours'));
    expect(container.textContent).toContain('Only the owner can change these.');
    expect(button('Save hours')).toBeUndefined();
  });

  it('lists the visits coming up with who, where, when and what, and cancels one after asking', async () => {
    visits = [
      { id: 'v1', intakeLeadId: 'l1', start: '2026-11-14T16:00:00.000Z', end: '2026-11-14T17:00:00.000Z', address: '12 Oak St, Midland', name: 'Dana Reyes', phone: '432-555-0101', what: 'kitchen cabinets, about 20 doors', timezone: 'America/Chicago' },
    ];
    await render();
    const row = container.querySelector('[aria-label="Visits coming up"] li')!;
    expect(row.textContent).toContain('Sat, Nov 14');
    expect(row.textContent).toContain('10:00 AM');
    expect(row.textContent).toContain('Dana Reyes');
    expect(row.textContent).toContain('432-555-0101');
    expect(row.textContent).toContain('12 Oak St, Midland');
    expect(row.textContent).toContain('kitchen cabinets, about 20 doors');
    await click(button('Cancel'));
    expect(cancelVisit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Cancel this visit?');
    await click(button('Cancel the visit'));
    expect(cancelVisit).toHaveBeenCalledWith('v1');
  });
});
