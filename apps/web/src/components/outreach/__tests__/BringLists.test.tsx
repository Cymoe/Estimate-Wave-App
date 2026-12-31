import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { BringLists } from '../BringLists';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let move: unknown = null;
const start = jest.fn(async () => 'm1');
const resume = jest.fn(async () => null);
const sources = jest.fn(async () => [
  { id: 'empty', name: 'Another Co', lists: [{ id: 'x', title: 'Shops', owners: 3, realEstate: false }] },
  { id: 'old', name: 'Sample Builders', lists: [
    { id: 'a', title: 'All land', owners: 640, realEstate: true },
    { id: 'b', title: 'Likely to sell', owners: 1, realEstate: true },
    { id: 'c', title: 'Commercial roofs', owners: 180, realEstate: false },
  ] },
]);
jest.mock('../../../lib/live', () => ({ useListMove: () => move }));
jest.mock('../../../lib/api', () => ({
  listMovesAPI: {
    sources: () => sources(),
    // Two pages for the big list.
    holds: async (id: string, cursor: string | null) => (id === 'a' && !cursor ? { phones: 200, emails: 90, cursor: 'p2' } : id === 'a' ? { phones: 12, emails: 5, cursor: null } : { phones: 1, emails: 0, cursor: null }),
    start: (...args: unknown[]) => start(...(args as [])),
    resume: (...args: unknown[]) => resume(...(args as [])),
  },
}));
let root: Root;
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<MemoryRouter><BringLists organizationId="land" /></MemoryRouter>));
};
const text = () => document.body.textContent ?? '';
const click = (label: string) => act(async () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label)!.click());
const status = (over: object) => ({ id: 'm', status: 'moving', from: 'Sample Builders', lists: 2, busy: { lookups: 0, emails: 0 }, before: { owners: 641, phones: 213, emails: 95, notes: 7 }, after: { owners: 641, phones: 213, emails: 95, notes: 7 }, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over });
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  move = null;
  jest.clearAllMocks();
});

it('ticks the real estate lists, and moves only what is ticked after a yes', async () => {
  await show();
  expect(text()).toContain('to move from Sample Builders');
  expect(text()).toContain('640 owners · 212 phones · 95 emails');
  expect(text()).toContain('1 owner · 1 phone · 0 emails');
  expect(Array.from(document.querySelectorAll<HTMLInputElement>('input[type=checkbox]'), (i) => i.checked)).toEqual([true, true, false]);
  await act(async () => document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[0].click());
  await click('Move 1 list');
  expect(start).not.toHaveBeenCalled();
  await click('Move them');
  expect(start).toHaveBeenCalledWith('land', 'old', ['b']);
});

it('shows a move under way without the lists to tick, and lets a stuck one carry on', async () => {
  move = status({ updatedAt: '2026-01-01T00:00:00.000Z' });
  await show();
  expect(text()).toContain('Moving 2 lists from Sample Builders');
  expect(document.querySelectorAll('input')).toHaveLength(0);
  await click('Keep going');
  expect(resume).toHaveBeenCalledWith('land');
});

it('says what arrived, or why nothing moved', async () => {
  move = status({ status: 'done' });
  await show();
  expect(text()).toContain('Moved 2 lists from Sample Builders');
  expect(text()).toContain('641 owners, 213 with phones, 95 with emails, 7 with notes');
  act(() => root.unmount());
  move = status({ status: 'stopped', busy: { lookups: 1, emails: 2 } });
  await show();
  expect(text()).toContain('Nothing moved');
  expect(text()).toContain('1 owner is still being looked up');
  expect(text()).toContain('2 owners have an email that hasn’t gone out');
});
