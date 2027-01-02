import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { Conversations } from '../Conversations';
import type { ConversationList, OwnerThread } from '../../../lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let mockWaiting: ConversationList, mockAll: ConversationList, mockThread: OwnerThread | null, mockFail = false;
const mockAPI = { add: jest.fn(), done: jest.fn(), remove: jest.fn(), sent: jest.fn(), undoSent: jest.fn() };
jest.mock('../../../lib/api', () => ({
  ownerTextsAPI: { sent: (...a: unknown[]) => mockAPI.sent(...a), undoSent: (...a: unknown[]) => mockAPI.undoSent(...a) },
  conversationsAPI: {
    watchList: (_o: string, ask: { waiting: boolean }, on: (l: unknown) => void, bad: (e: Error) => void) => {
      if (mockFail) bad(new Error('You’re offline')); else on(ask.waiting ? mockWaiting : mockAll);
      return () => {};
    },
    watchThread: (_o: string, _id: string, on: (t: unknown) => void) => { on(mockThread); return () => {}; },
    add: (...a: unknown[]) => mockAPI.add(...a),
    done: (...a: unknown[]) => mockAPI.done(...a),
    remove: (...a: unknown[]) => mockAPI.remove(...a),
  },
}));
const person = { owner: 'c1', name: 'Smith Pat', lastAt: '2026-12-30T18:00:00Z', kind: 'reply' as const, line: 'They replied by email: Call me', dueAt: '2026-12-30T18:00:00Z', dueWhy: 'reply' as const };
let root: Root;
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  mockFail = false;
  mockWaiting = { people: [person], more: false };
  mockAll = { people: [person, { ...person, owner: 'c2', name: 'Lopez Ana', kind: 'letter', line: 'Letter', dueAt: undefined, dueWhy: undefined } as never], more: false };
  mockThread = {
    name: 'Smith Pat', address: '100 Main St', phones: [{ number: '4325550101', mobile: true }], email: 'pat@owner.example', stopped: false, optedOut: false, dueAt: person.dueAt, dueWhy: 'reply', coming: [],
    moments: [
      { id: 'n', at: '2026-12-31T18:00:00Z', kind: 'note', what: 'Note', words: 'Has four rentals', log: 'n' },
      { id: 'r', at: '2026-12-30T18:00:00Z', kind: 'reply', what: 'They replied by email', words: 'Call me' },
      { id: 'e', at: '2026-12-29T18:00:00Z', kind: 'email', what: 'Email', words: 'Your rentals\n\nHello Pat' },
    ],
  };
  mockAPI.add.mockResolvedValue({ stillInCampaign: false });
  mockAPI.done.mockResolvedValue(null);
  mockAPI.remove.mockResolvedValue(null);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  jest.resetAllMocks();
});
const open = (at = '/outreach?view=conversations') => act(async () => root.render(<MemoryRouter initialEntries={[at]}><Conversations organizationId="o1" /></MemoryRouter>));
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label)!;
const click = (label: string) => act(async () => button(label).click());
const text = () => document.body.textContent!;

test('opens on who is waiting; everyone is a tap away; a person opens to one history, and Done settles it', async () => {
  await open();
  expect(text()).toContain('Waiting for an answer');
  expect(text()).not.toContain('Lopez Ana');
  await click('Everyone');
  expect(text()).toContain('Lopez Ana');
  await act(async () => (document.querySelector('li button') as HTMLButtonElement).click());
  expect(Array.from(document.querySelectorAll('[data-testid="owner-history"] li'), (l) => l.textContent)).toEqual([
    expect.stringContaining('Has four rentals'), expect.stringContaining('Call me'), expect.stringContaining('Your rentals'),
  ]);
  expect(Array.from(document.querySelectorAll('a'), (a) => a.getAttribute('href'))).toEqual(['tel:+14325550101', 'sms:+14325550101', 'mailto:pat@owner.example']);
  // A reply can't be taken out; what was typed in can.
  expect(document.querySelectorAll('[aria-label^="Remove"]')).toHaveLength(1);
  await click('Done');
  expect(mockAPI.done).toHaveBeenCalledWith('o1', 'c1');
});

test('adds a call with a day to call back, and a stop says what it turned off', async () => {
  await open('/outreach?view=conversations&owner=c1');
  await click('I called');
  await click('Voicemail');
  const date = document.querySelector('input[type="date"]') as HTMLInputElement;
  const far = `${new Date().getFullYear() + 1}-06-15`;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(date, far);
    date.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Save');
  expect(mockAPI.add).toHaveBeenCalledWith('o1', 'c1', { kind: 'call', words: '', outcome: 'voicemail', callBackAt: new Date(`${far}T09:00`).toISOString() });
  mockAPI.add.mockResolvedValue({ stillInCampaign: true });
  await click('They texted');
  await act(async () => (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  await click('Save');
  expect(mockAPI.add).toHaveBeenLastCalledWith('o1', 'c1', { kind: 'text_in', words: '', stop: true });
  expect(text()).toContain('being taken out of Smartlead too');
});

test('a text of mine is kept with the texts marked sent, and can be taken back', async () => {
  mockThread!.moments.unshift({ id: 't', at: '2027-01-01T18:00:00Z', kind: 'text', what: 'Text', text: 't' });
  await open('/outreach?view=conversations&owner=c1');
  await click('I texted');
  expect(document.querySelector('input')).toBeNull();
  await click('Save');
  expect(mockAPI.sent).toHaveBeenCalledWith('o1', 'c1', '4325550101', '');
  expect(mockAPI.add).not.toHaveBeenCalled();
  await act(async () => (document.querySelector('[aria-label="Remove: Text"]') as HTMLButtonElement).click());
  expect(mockAPI.undoSent).toHaveBeenCalledWith('o1', 't');
});

test('what was typed stays when saving fails; someone who said stop has no buttons to reach them', async () => {
  mockThread = { ...mockThread!, stopped: true, optedOut: true, phones: [], email: undefined };
  mockAPI.add.mockRejectedValue(new Error('Write the note first'));
  await open('/outreach?view=conversations&owner=c1');
  expect(text()).toContain('They asked you to stop');
  expect(document.querySelectorAll('a')).toHaveLength(0);
  await click('Note');
  await click('Save');
  expect(document.querySelector('[role="alert"]')!.textContent).toBe('Write the note first');
  expect(document.querySelector('form textarea')).not.toBeNull();
});

test('says so when nobody is waiting, when there is nobody yet, and when it can’t be read', async () => {
  mockWaiting = mockAll = { people: [], more: false };
  await open();
  expect(text()).toContain('Nobody is waiting on you.');
  await click('Everyone');
  expect(text()).toContain('Nobody yet.');
  act(() => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement('div')));
  mockFail = true;
  await open();
  expect(document.querySelector('[role="alert"]')!.textContent).toBe('You’re offline');
});
