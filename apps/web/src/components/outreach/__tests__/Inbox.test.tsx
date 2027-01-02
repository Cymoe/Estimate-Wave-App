import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { Inbox, type Thread } from '../Inbox';
import { CampaignRoute, InboxLink, InboxView } from '../InboxView';
import { inboxAPI, outreachAPI } from '../../../lib/api';

jest.mock('../../../lib/api', () => ({
  inboxAPI: { available: jest.fn(), overview: jest.fn(), page: jest.fn(), manage: jest.fn(), plans: jest.fn(), mailboxSnapshot: jest.fn() },
  outreachAPI: { lists: jest.fn() },
}));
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
  expect(host.querySelectorAll('a')[1]?.getAttribute('href')).toBe('/outreach/store?view=campaigns');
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

test('a direct campaign link checks the company before even loading list names and rejects foreign lists', async () => {
  jest.mocked(inboxAPI.available).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const route = (org: string) => (
    <MemoryRouter>
      <CampaignRoute key={org} org={org} listId="foreign" sender="Alex" />
    </MemoryRouter>
  );
  await render(route('other'));
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  expect(outreachAPI.lists).not.toHaveBeenCalled();
  jest.mocked(outreachAPI.lists).mockResolvedValueOnce([]);
  await render(route('pinned'));
  expect(outreachAPI.lists).toHaveBeenCalledWith('pinned');
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  expect(inboxAPI.plans).not.toHaveBeenCalled();
  expect(inboxAPI.mailboxSnapshot).not.toHaveBeenCalled();
  expect(inboxAPI.page).not.toHaveBeenCalled();
});

test('campaigns subscribe to the selected active list and release subscriptions on exit', async () => {
  const stop = jest.fn();
  jest.mocked(inboxAPI.available).mockResolvedValueOnce(true);
  jest.mocked(outreachAPI.lists).mockResolvedValueOnce([
    { id: 'store', title: 'My list' },
    { id: 'archived', title: 'Inactive list', archived: true },
  ] as unknown as Awaited<ReturnType<typeof outreachAPI.lists>>);
  jest.mocked(inboxAPI.mailboxSnapshot).mockImplementationOnce((_org, update) => {
    update({ revision: 0, connected: false, mailboxes: [] });
    return stop;
  });
  jest.mocked(inboxAPI.plans).mockImplementationOnce((_org, _list, update) => {
    update([]);
    return stop;
  });
  jest.mocked(inboxAPI.page).mockImplementationOnce((_org, _list, _cursor, _day, update) => {
    update({ rows: [row], cursor: null, business: 'Sample Co' } as unknown as Parameters<typeof update>[0]);
    return stop;
  });
  jest.mocked(inboxAPI.overview).mockImplementationOnce((_org, update) => {
    update(overview as unknown as Parameters<typeof update>[0]);
    return stop;
  });
  await render(
    <MemoryRouter>
      <CampaignRoute org="pinned" listId="store" sender="Alex" />
    </MemoryRouter>,
  );
  expect(inboxAPI.plans).toHaveBeenCalledWith('pinned', 'store', expect.any(Function), expect.any(Function));
  expect(host.textContent).toContain('My list');
  expect(host.textContent).not.toContain('Inactive list');
  expect(host.textContent).toContain('Please email me.');
  expect(host.textContent).toContain('Sending off');
  expect(inboxAPI.manage).not.toHaveBeenCalled();
  await render(null);
  expect(inboxAPI.mailboxSnapshot).toHaveBeenCalledWith('pinned', expect.any(Function), expect.any(Function));
  expect(stop).toHaveBeenCalledTimes(4);
});
