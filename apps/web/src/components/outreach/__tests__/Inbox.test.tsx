import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { Inbox, type Thread } from '../Inbox';
import { InboxLink, InboxView } from '../InboxView';
import { inboxAPI } from '../../../lib/api';

jest.mock('../../../lib/api', () => ({ inboxAPI: { available: jest.fn(), overview: jest.fn(), page: jest.fn(), manage: jest.fn() } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const overview = { unmatched: [], more: false, capture: false };
const row: Thread = {
  id: 'a',
  name: 'Northgate Office',
  revision: 1,
  truncated: false,
  plan: { state: 'review', title: 'Check the reply', reason: 'A reply came in.' },
  events: [
    { id: '1', channel: 'email', status: 'Draft', draft: true, direction: 'out', at: '2026-12-04T14:00:00Z', body: 'First draft' },
    { id: '2', channel: 'text', status: 'Received', direction: 'in', at: '2026-12-09T14:00:00Z', body: 'Please email me.' },
  ],
};
const save = jest.fn().mockResolvedValue(undefined);
const props = { overview, business: 'Sample Co', onSave: save, rows: [row] };
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  jest.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = (node: ReactNode) => act(async () => root.render(node));
const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label);
const click = (label: string) => act(async () => button(label)!.click());
const choose = (label: string, value: string) =>
  act(async () => {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')!;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });

test('shows existing drafts and replies separately, filters and saves only a private activity', async () => {
  await render(<Inbox {...props} />);
  expect(host.textContent).toContain('Draft · Unsent');
  expect(host.querySelector('a[href],button[type=submit]')).toBeNull();
  await choose('Filter activity', 'text');
  expect(host.textContent).not.toContain('First draft');
  expect(host.textContent).toContain('Please email me.');
  await click('Log activity');
  await choose('Outcome', 'Voicemail');
  await click('Save activity');
  expect(host.textContent).toContain('Activity saved');
  expect(save).toHaveBeenCalledWith(row, { kind: 'log', channel: 'call', status: 'Voicemail', body: '' });
  expect(save).toHaveBeenCalledTimes(1);
});
test('opt-out removes follow-ups and stale forms cannot affect a different conversation', async () => {
  await render(<Inbox {...props} />);
  await click('Draft');
  await render(
    <Inbox {...props} rows={[{ ...row, revision: 2, plan: { state: 'blocked', title: 'Stop recorded', reason: 'Restricted.' } }]} />,
  );
  expect(button('Save draft')!.disabled).toBeTruthy();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Close form"]')!.click());
  expect(button('Remind')).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
});
test('no link on another account or an unavailable backend', async () => {
  const available = jest.mocked(inboxAPI.available);
  available.mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error());
  const link = (org: string) => (
    <MemoryRouter>
      <InboxLink org={org} listId="store" />
    </MemoryRouter>
  );
  await render(link('other'));
  expect(available).toHaveBeenCalledWith('other');
  expect(host.querySelector('a')).toBeNull();
  await render(link('pinned'));
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/outreach/store?view=communications');
  await render(link('another'));
  expect(host.querySelector('a')).toBeNull();
});
test('live view scopes saves and removes subscriptions on unmount', async () => {
  const stop = jest.fn();
  jest.mocked(inboxAPI.page).mockImplementation((_org, _list, _cursor, _day, update) => {
    update({ rows: [row], cursor: null, business: 'Sample Co' } as unknown as Parameters<typeof update>[0]);
    return stop;
  });
  jest.mocked(inboxAPI.overview).mockImplementation((_org, update) => {
    update(overview as unknown as Parameters<typeof update>[0]);
    return stop;
  });
  await render(
    <MemoryRouter>
      <InboxView org="pinned" listId="store" />
    </MemoryRouter>,
  );
  await click('Pause');
  expect(inboxAPI.manage).toHaveBeenCalledWith('pinned', 'a', 1, { kind: 'pause' });
  await render(null);
  expect(stop).toHaveBeenCalledTimes(2);
});
