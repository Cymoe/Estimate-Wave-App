import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const one = { id: 'p1', company: 'Peak Roofing', phone: '4325550101', trade: 'roofing', city: 'Midland', reviews: 1200, rating: 4.9, email: 'info@peak.example', status: 'to_call', place: -2 };
const two = { ...one, id: 'p2', company: 'Mesa Roofing', phone: '4325550102', email: undefined, place: -1 };
let blocked: string | undefined;
let counts = [{ trade: 'roofing', status: 'to_call', count: 2 }];
const api = {
  overview: jest.fn(async () => ({ company: 'Webb Leads', counts, today: { calls: 1, answered: 0, interested: 0 }, hours: { open: true }, script: 'Hi, this is {caller} with {us}. Is this {company}?' })),
  list: jest.fn(async () => [one, two]),
  open: jest.fn(async (_org: string, id: string) => ({ prospect: id === 'p1' ? one : two, calls: [], blocked })),
  log: jest.fn(async () => null),
  update: jest.fn(async () => null),
  reopen: jest.fn(),
  importRows: jest.fn(async () => ({ added: 1, already: 0, blocked: 0, unreadable: 0 })),
  undoImport: jest.fn(async () => ({ removed: 1, more: false })),
  saveScript: jest.fn(async () => null),
};
jest.mock('../../lib/api', () => ({ get prospectsAPI() { return api; } }));
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { name: 'Dana Ruiz' } }) }));
jest.mock('../../components/layouts/DashboardLayout', () => {
  const { createContext } = jest.requireActual('react');
  return { OrganizationContext: createContext({ selectedOrg: { id: 'o1', name: 'Webb Leads' } }) };
});

import { OutreachCalls } from '../../components/outreach/OutreachCalls';

const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
const button = (text: string) => Array.from((dialog() ?? document.body).querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text))!;
const click = async (text: string) => {
  await act(async () => button(text).click());
  await flush();
};
const type = async (name: string, value: string) => {
  const el = Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.startsWith(name))!.querySelector('input, textarea')!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  await act(async () => void el.dispatchEvent(new Event('input', { bubbles: true })));
};
const dialog = () => document.body.querySelector('[role="dialog"]');

let root: ReturnType<typeof createRoot>;
async function render() {
  const el = document.body.appendChild(document.createElement('div'));
  root = createRoot(el);
  await act(async () => root.render(<MemoryRouter><OutreachCalls /></MemoryRouter>));
  await flush();
}
beforeEach(() => {
  blocked = undefined;
  counts = [{ trade: 'roofing', status: 'to_call', count: 2 }];
  jest.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('Outreach calls', () => {
  it('shows a call-list suggestion and opener without saving them as a contact or call', async () => {
    const notes = '01 · Start here. Ask for Taylor J. Lee, owner. “Who follows up?” Repairs. https://example.com/team · https://example.com/repairs';
    const row = { ...one, notes };
    const saved = { ...two, notes: notes.replace('01 · Start here.', '02 · 2026-12-28.'), contactName: 'Saved Contact' };
    api.list.mockResolvedValueOnce([row, saved]);
    api.open.mockResolvedValueOnce({ prospect: row, calls: [], blocked: undefined });
    await render();
    expect(button('Peak Roofing').textContent).toContain('Ask for Taylor J. Lee, owner');
    expect(button('Peak Roofing').textContent).toContain('“Who follows up?”');
    expect(button('Mesa Roofing').textContent).toContain('02 · 2026-12-28. Ask for Saved Contact');
    expect(button('Mesa Roofing').textContent).not.toContain('Taylor J. Lee');
    await click('Peak Roofing');
    expect(dialog()!.textContent).toContain('Start here.');
    expect(dialog()!.textContent).toContain('Repairs.');
    expect(dialog()!.querySelectorAll('a[href^="https://example.com/"]')).toHaveLength(2);
    expect(dialog()!.querySelector('input')!.value).toBe('');
    expect(dialog()!.querySelector('input')!.placeholder).toBe('Taylor J. Lee, owner');
    expect(api.update).not.toHaveBeenCalled();
    expect(api.log).not.toHaveBeenCalled();
  });

  it('keeps ordinary notes intact without interpreting them as a call guide', async () => {
    const row = { ...one, notes: 'Ask for a deposit after approval.' };
    api.list.mockResolvedValueOnce([row]);
    api.open.mockResolvedValueOnce({ prospect: row, calls: [], blocked: undefined });
    await render();
    expect(button('Peak Roofing').textContent).not.toContain('Ask for');
    await click('Peak Roofing');
    expect(dialog()!.textContent).toContain(row.notes);
  });

  test('a long list opens with 100 and shows more when asked, from the start again on another tab', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ ...one, id: `m${i}`, company: `Roofer ${i}` }));
    const list = api.list as jest.Mock;
    list.mockImplementation(async (_org: string, { limit = 100 }: { limit?: number }) => many.slice(0, limit));
    await render();
    const shown = () => document.body.querySelectorAll('[data-testid="prospects"] li').length;
    expect(shown()).toBe(100);
    await click('Show more');
    expect(list).toHaveBeenLastCalledWith('o1', expect.objectContaining({ limit: 200 }));
    expect(shown()).toBe(150);
    expect(button('Show more')).toBeUndefined();
    await click('Interested');
    expect(shown()).toBe(100);
    list.mockImplementation(async () => [one, two]);
  });

  it('names the account, and opens a company with its script and a number to dial', async () => {
    await render();
    expect(document.body.textContent).toContain('Webb Leads');
    await click('Peak Roofing');
    expect(dialog()!.textContent).toContain('Hi, this is Dana with Webb Leads. Is this Peak Roofing?');
    expect(dialog()!.querySelector('[data-testid="dial"]')!.getAttribute('href')).toBe('tel:+14325550101');
  });

  it.each(['wrong_number', 'not_interested', 'do_not_call'])('shows only history for a closed %s even if the server omits a reason', async status => {
    api.open.mockResolvedValueOnce({ prospect: { ...one, status }, calls: [], blocked: undefined });
    await render();
    await click('Peak Roofing');
    expect(dialog()!.querySelector('[data-testid="dial"], [data-testid="call-script"], textarea')).toBeNull();
    expect(Boolean(button('Put back'))).toBe(status !== 'do_not_call');
    expect(api.log).not.toHaveBeenCalled();
  });

  it('saves the call with its note and moves on to the next company', async () => {
    await render();
    await click('Peak Roofing');
    await type('Notes from this call', 'Owner is in after 3');
    await click('No answer');
    expect(api.log).toHaveBeenCalledWith('o1', { id: 'p1', outcome: 'no_answer', note: 'Owner is in after 3', callbackAt: undefined });
    expect(api.update).not.toHaveBeenCalled();
    expect(dialog()!.getAttribute('aria-label')).toBe('Mesa Roofing');
    expect((dialog()!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
  });

  it('keeps who to ask for, and will not save a callback without a time', async () => {
    await render();
    await click('Peak Roofing');
    await type('Who to ask for', 'Lee');
    await click('Call back');
    expect(api.log).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain('Pick when to call back.');
    await click('Interested');
    expect(api.update).toHaveBeenCalledWith('o1', { id: 'p1', contactName: 'Lee', email: 'info@peak.example' });
    expect(api.log).toHaveBeenCalledWith('o1', expect.objectContaining({ id: 'p1', outcome: 'interested' }));
  });

  it('gives no number to dial when it is blocked, and stays open when a save fails', async () => {
    blocked = 'Calls are allowed 9am to 9pm, Central time.';
    api.log.mockRejectedValueOnce(new Error('Connection lost'));
    await render();
    await click('Peak Roofing');
    expect(dialog()!.querySelector('[data-testid="dial"]')).toBeNull();
    expect(dialog()!.textContent).toContain('9am to 9pm');
    await click('No answer');
    expect(dialog()!.getAttribute('aria-label')).toBe('Peak Roofing');
    expect(dialog()!.textContent).toContain('Connection lost');
  });

  it('adds a list only after showing the count and the account, and can take it back', async () => {
    counts = [];
    await render();
    expect(document.body.textContent).toContain('No companies yet');
    await click('Add a list');
    const picker = dialog()!.querySelector('input[type="file"]')!;
    const file = { name: 'roofers.csv', size: 60, text: async () => 'Company,Phone\nPeak,4325550101\nNo number,\n' };
    Object.defineProperty(picker, 'files', { value: [file] });
    await act(async () => void picker.dispatchEvent(new Event('change', { bubbles: true })));
    await flush();
    expect(dialog()!.textContent).toContain('1 row has no usable phone number');
    expect(api.importRows).not.toHaveBeenCalled();
    await click('Add 1 company to Webb Leads');
    expect(api.importRows).toHaveBeenCalledWith('o1', expect.any(String), [{ company: 'Peak', phone: '4325550101', trade: 'other' }]);
    await click('Undo');
    expect(api.undoImport).toHaveBeenCalledWith('o1', (api.importRows.mock.calls[0] as unknown as unknown[])[1]);
    expect(dialog()!.textContent).toContain('Took back 1 company');
  });
});
