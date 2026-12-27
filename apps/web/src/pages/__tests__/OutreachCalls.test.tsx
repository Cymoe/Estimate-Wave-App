import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { SmartCheck, SmartRow } from '../../../convex/lib/smartImport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const one = { id: 'p1', company: 'Peak Roofing', phone: '4325550101', trade: 'roofing', city: 'Midland', reviews: 1200, rating: 4.9, email: 'info@peak.example', status: 'to_call', place: -2 };
const two = { ...one, id: 'p2', company: 'Mesa Roofing', phone: '4325550102', email: undefined, place: -1 };
let blocked: string | undefined;
let counts = [{ trade: 'roofing', status: 'to_call', count: 2 }];
const add: SmartCheck = { action: 'add', message: '', fields: [] };
const api = {
  overview: jest.fn(async () => ({ company: 'Webb Leads', counts, today: { calls: 1, answered: 0, interested: 0 }, hours: { open: true }, script: 'Hi, this is {caller} with {us}. Is this {company}?' })),
  list: jest.fn(async () => [one, two]),
  open: jest.fn(async (_org: string, id: string) => ({ prospect: id === 'p1' ? one : two, calls: [], blocked })),
  log: jest.fn(async () => null),
  update: jest.fn(async () => null),
  reopen: jest.fn(),
  importRows: jest.fn(async () => ({ added: 1, already: 0, blocked: 0, unreadable: 0 })),
  previewSmart: jest.fn(async (_org: string, rows: SmartRow[]) => rows.map(() => add)),
  saveSmart: jest.fn(async (org: string, id: string, rows: SmartRow[], checks: SmartCheck[]) => {
    expect(org).toBe('o1');
    expect(id).toMatch(/^smart-/);
    return { added: checks.filter(c => c.action === 'add').length, filled: checks.filter(c => c.action === 'fill').length, verified: rows.length };
  }),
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
    expect(dialog()!.textContent).toContain('Add a phone, business email or website.');
    expect(api.previewSmart).not.toHaveBeenCalled();
    await click('Check list');
    expect(api.previewSmart).toHaveBeenCalledWith('o1', [{ company: 'Peak', phone: '4325550101', trade: 'other' }]);
    expect(api.saveSmart).not.toHaveBeenCalled();
    await click('Import 1 company into Webb Leads');
    expect(api.importRows).not.toHaveBeenCalled();
    expect(api.saveSmart).toHaveBeenCalledWith('o1', expect.stringMatching(/^smart-/), [{ company: 'Peak', phone: '4325550101', trade: 'other' }], [add]);
    await click('Undo');
    expect(api.undoImport).toHaveBeenCalledWith('o1', api.saveSmart.mock.calls[0][1]);
    expect(dialog()!.textContent).toContain('Took back 1 company');
  });

  const pasteList = async (csv: string) => {
    await click('Add a list');
    await type('Or paste', csv);
    await click('Preview pasted list');
  };

  it('accepts remapped agent data and sends only reviewed rows with their exact checks', async () => {
    await render();
    await pasteList([
      'Company,Cell to review,Website,Job title,Work email,Research,Notes',
      'Peak,Jane Example,peak.example,Director,hello@peak.example,Repairs HVAC,Ask about repairs',
      'Existing,Other Example,existing.example,Owner,other@existing.example,Commercial,Ask why',
      'Blocked,,blocked.example,,,,',
      'Duplicate,,repeat.example,,,,',
      'Duplicate,,repeat.example,,,,',
    ].join('\n'));
    expect(dialog()!.textContent).toContain('Ignored columns');
    expect(dialog()!.textContent).toContain('Duplicate of row');
    await type('Source if blank', 'Muse');
    await type('Trade if blank', 'HVAC');
    const select = dialog()!.querySelector<HTMLSelectElement>('[aria-label="Map Cell to review"]')!;
    await act(async () => {
      select.value = 'person';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const fill: SmartCheck = { action: 'fill', message: 'Existing business', fields: ['Email', 'Decision maker'] };
    api.previewSmart.mockResolvedValueOnce([
      fill, { action: 'conflict', message: 'Different contact', fields: [] },
      { action: 'blocked', message: 'Opted out', fields: [] }, add,
    ]);
    await click('Check list');
    expect(api.previewSmart.mock.calls[0][1]).toHaveLength(4);
    expect(dialog()!.textContent).toContain('1 conflict');
    expect(dialog()!.textContent).toContain('Opted out');
    expect(dialog()!.textContent).toContain('Fill Email, Decision maker');
    expect(api.saveSmart).not.toHaveBeenCalled();
    await act(async () => dialog()!.querySelector<HTMLInputElement>('[aria-label="Include Duplicate"]')!.click());
    await click('Import 1 company');
    expect(api.saveSmart).toHaveBeenCalledWith('o1', expect.any(String), [{
      company: 'Peak', person: 'Jane Example', title: 'Director', origin: 'Muse', trade: 'hvac',
      email: 'hello@peak.example', website: 'https://peak.example', research: 'Repairs HVAC', notes: 'Ask about repairs',
    }], [fill]);
    expect(button('Undo')).toBeUndefined();
    expect(api.update).not.toHaveBeenCalled();
    expect(api.log).not.toHaveBeenCalled();
  });

  it('keeps local review available when a check fails and requires a fresh check after going back', async () => {
    await render();
    await pasteList('Company,Phone\nPeak,4325550101');
    api.previewSmart.mockRejectedValueOnce(new Error('Could not find public function'));
    await click('Check list');
    expect(dialog()!.textContent).toContain('Outreach could not verify');
    expect(dialog()!.textContent).toContain('Peak');
    expect(button('Import 1')).toBeUndefined();
    await click('Check list');
    await click('Back');
    expect(button('Import 1')).toBeUndefined();
    expect(api.saveSmart).not.toHaveBeenCalled();
  });

  it('resumes at the first unverified batch with the original import ID', async () => {
    await render();
    await pasteList('Company,Phone\n' + Array.from({ length: 26 }, (_, i) => `Test ${i},${4325550100 + i}`).join('\n'));
    await click('Check list');
    expect(api.previewSmart.mock.calls.map(c => c[1].length)).toEqual([25, 1]);
    api.saveSmart.mockResolvedValueOnce({ added: 25, filled: 0, verified: 25 }).mockRejectedValueOnce(new Error('Interrupted'));
    await click('Import 26');
    expect(dialog()!.textContent).toContain('25 of 26 verified');
    await click('Retry import');
    expect(api.saveSmart.mock.calls[2]).toEqual(api.saveSmart.mock.calls[1]);
    expect(api.saveSmart.mock.calls[2][1]).toEqual(api.saveSmart.mock.calls[0][1]);
    expect(dialog()!.textContent).toContain('Saved and verified 26');
  });

  it('requests another review after a stale save without losing verified rows or repeating them', async () => {
    await render();
    await pasteList('Company,Phone\n' + Array.from({ length: 26 }, (_, i) => `Company ${i},${4325550100 + i}`).join('\n'));
    await click('Check list');
    const stale = Object.assign(new Error('A record changed'), { reason: 'STALE_IMPORT' });
    api.saveSmart.mockResolvedValueOnce({ added: 25, filled: 0, verified: 25 }).mockRejectedValueOnce(stale);
    await click('Import 26');
    expect(dialog()!.textContent).toContain('A record changed');
    const fill: SmartCheck = { action: 'fill', fields: ['Phone'], message: 'Fill empty fields', version: 'new' };
    api.previewSmart.mockResolvedValueOnce([fill]);
    await click('Check again');
    expect(api.previewSmart.mock.calls[2][1]).toEqual(api.saveSmart.mock.calls[1][2]);
    expect(api.saveSmart).toHaveBeenCalledTimes(2);
    await click('Import 1 company');
    expect(api.saveSmart.mock.calls[2][1]).toEqual(api.saveSmart.mock.calls[0][1]);
    expect(api.saveSmart.mock.calls[2][3]).toEqual([fill]);
    expect(dialog()!.textContent).toContain('25 new · 1 updated');
  });

  it('copies a public business research template and provides selectable text if clipboard access fails', async () => {
    const writeText = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Denied'));
    const prior = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await render();
      await click('Add a list');
      await click('Copy research prompt');
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Phone,Decision Maker,Title,Email,Email Type,Research,Call Notes,Source Links'));
      expect(dialog()!.textContent).toContain('Copied.');
      await click('Copy research prompt');
      expect(dialog()!.querySelector<HTMLTextAreaElement>('textarea[readonly]')!.value).toBe(writeText.mock.calls[0][0]);
      expect(api.previewSmart).not.toHaveBeenCalled();
      expect(api.saveSmart).not.toHaveBeenCalled();
    } finally {
      if (prior) Object.defineProperty(navigator, 'clipboard', prior);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});
