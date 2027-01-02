/**
 * @jest-environment-options {"url":"https://www.webbleads.com/outreach"}
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SmartleadPanel } from '../SmartleadPanel';
import { senderIssue, weeklyLimits, type MailboxSnapshot } from '../smartleadPlan';
import { newPlan } from '../campaignPlan';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const off: MailboxSnapshot = { revision: 0, connected: false, mailboxes: [] };
const active: MailboxSnapshot = {
  revision: 1,
  connected: true,
  checkedAt: '2026-12-20T20:00:00Z',
  mailboxes: [
    { id: 11, email: 'one@example.test', active: true, cap: 30 },
    { id: 22, email: 'two@example.test', active: true, cap: 15 },
    { id: 33, email: 'offline@example.test', active: false, cap: 0 },
  ],
};
const delivery = { revision: 1, mailboxIds: [11], start: 5, increase: 5, cap: 30 };
const onApply = jest.fn();
const actions = { connect: jest.fn(), refresh: jest.fn(), disconnect: jest.fn() };
let host: HTMLDivElement;
let root: Root;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
beforeEach(() => {
  jest.resetAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = (snapshot: MailboxSnapshot | null, sample = false) =>
  act(async () =>
    root.render(
      <div className="wc-campaign">
        <SmartleadPanel
          business="Example Co"
          onClose={jest.fn()}
          onApply={onApply}
          plan={{ ...newPlan([], []), delivery }}
          context={{ snapshot, actions }}
          sample={sample}
        />
      </div>,
    ),
  );
const btn = (name: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === name)!;
const click = (name: string) => act(async () => btn(name).click());
const field = (name: string) => host.querySelector<HTMLInputElement>('input[aria-label="' + name + '"]')!;
const fill = (name: string, value: string) =>
  act(async () => {
    const el = field(name);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
test('campaign limits are per mailbox, include follow-ups, and stop growing at the chosen ceiling', () => {
  const ramp = { ...delivery, mailboxIds: [11, 22], start: 3, increase: 5, cap: 15 };
  expect(weeklyLimits(ramp).map((d) => d.total)).toEqual([6, 16, 26, 30, 30, 30]);
  expect(weeklyLimits({ ...ramp, increase: 0 }).map((d) => d.total)).toEqual(Array(6).fill(6));
  expect(senderIssue(ramp, active)).toBe('');
  for (const invalid of [
    { start: 0 },
    { increase: -1 },
    { cap: 16 },
    { start: 4.5 },
    { mailboxIds: [11, 11] },
    { revision: 0 },
    { mailboxIds: [33] },
  ]) {
    expect(senderIssue({ ...ramp, ...invalid }, active)).toBeTruthy();
  }
});
test('the demo never collects credentials, even with a live origin and mocked actions', async () => {
  await render(off, true);
  expect(host.querySelector('form')).toBeNull();
  await render(active, true);
  expect(btn('Manage mailboxes')).toBeUndefined();
  expect(btn('Refresh')).toBeUndefined();
  expect(field('offline@example.test').disabled).toBe(true);
  expect(actions.connect).not.toHaveBeenCalled();
});
test('setup requires explicit distinct senders, normalizes addresses, clears secrets and masks thrown errors', async () => {
  await render(off);
  const key = host.querySelector<HTMLInputElement>('input[type=password]')!;
  const senders = host.querySelector<HTMLTextAreaElement>('textarea')!;
  key.value = 'sample-only';
  senders.value = 'one@example.test\nOne@example.test';
  await click('Verify and connect');
  expect(actions.connect).not.toHaveBeenCalled();
  expect(host.textContent).toContain('distinct');
  actions.connect.mockRejectedValueOnce(new Error('sample-only'));
  senders.value = 'one@example.test\nTwo@example.test';
  key.value = 'sample-only';
  await click('Verify and connect');
  expect(key.value).toBe('');
  expect(host.innerHTML).not.toContain('sample-only');
  expect(actions.connect).toHaveBeenCalledWith(0, 'sample-only', ['one@example.test', 'two@example.test']);
  expect(host.textContent).toContain('Unable to confirm');
  expect(onApply).not.toHaveBeenCalled();
});
test('selecting and applying a ramp is local and never writes any provider setting', async () => {
  await render(active);
  expect(field('one@example.test').checked).toBe(true);
  expect(field('two@example.test').checked).toBe(false);
  await act(async () => field('two@example.test').click());
  expect(btn('Apply to draft').disabled).toBe(true);
  await fill('Daily ceiling', '15');
  await fill('Add each week', '3');
  expect(host.textContent).toContain('10 → 30');
  await click('Apply to draft');
  expect(onApply).toHaveBeenCalledWith({ ...delivery, mailboxIds: [11, 22], cap: 15, increase: 3 });
  for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
});
test('a changed snapshot clears selection, even with the same sender ids', async () => {
  await render(active);
  actions.refresh.mockResolvedValue({ ok: true, message: 'Updated' });
  await click('Refresh');
  expect(actions.refresh).toHaveBeenCalledWith(1);
  await render({ ...active, revision: 2 });
  expect(field('one@example.test').checked).toBe(false);
  expect(btn('Apply to draft').disabled).toBe(true);
  await render(null);
  expect(host.textContent).not.toContain('one@example.test');
  await click('Remove from draft');
  expect(onApply).toHaveBeenCalledWith(undefined);
});
test('disconnect requires explicit confirmation and sends only the current revision', async () => {
  await render(active);
  const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    await click('Disconnect');
    expect(actions.disconnect).not.toHaveBeenCalled();
    actions.disconnect.mockResolvedValue({ ok: true, message: 'Disconnected' });
    await click('Disconnect');
    expect(actions.disconnect).toHaveBeenCalledWith(1);
  } finally {
    confirm.mockRestore();
  }
});
