/**
 * @jest-environment-options {"url":"https://www.webbleads.com/outreach"}
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Overview } from '../Inbox';
import { InboxConnections, type ConnectionActions } from '../InboxConnections';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const overview: Overview = {
  unmatched: [],
  more: false,
  capture: false,
  mailbox: 'office@example.test',
  setup: { phone: 'off', gmail: 'off', canConnect: true },
};
const actions = {
  startReplies: jest.fn(),
  disconnectReplies: jest.fn(),
  connectLine: jest.fn(),
  clearResult: jest.fn(),
  replyResult: null,
};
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
const render = (data: Overview, handlers?: ConnectionActions) =>
  act(async () => root.render(<InboxConnections overview={data} actions={handlers} />));
const click = (name: string) =>
  act(async () => {
    const button = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim().startsWith(name) || b.getAttribute('aria-label') === name,
    );
    expect(button).toBeTruthy();
    button!.click();
  });

test('the isolated demo never collects credentials or links to providers', async () => {
  await render(overview);
  await click('432 line');
  expect(host.textContent).toContain('Preview only');
  expect(host.querySelector('dialog[open]')).not.toBeNull();
  expect(host.querySelector('form, input, a[href]')).toBeNull();
  await click('Close setup');
  await click('Gmail replies');
  expect(host.textContent).not.toContain('Continue with Google');
});

test('shows an existing line without setup controls or instructions to replace it', async () => {
  await render({ ...overview, setup: undefined, number: '+14325550110' }, actions);
  await click('432 line');
  expect(host.textContent).toContain('(432) 555-0110');
  expect(host.textContent).toContain('configured phone');
  expect(host.querySelector('form, input')).toBeNull();
});

test('only explicitly submitted, distinct local numbers can connect and sensitive fields clear before awaiting confirmation', async () => {
  await render(overview, actions);
  await click('432 line');
  const field = (key: string) => host.querySelector<HTMLInputElement>('input[name="' + key + '"]')!;
  field('number').value = '(432) 555-0110';
  field('forwardTo').value = '+1 432 555 0110';
  const sid = 'AC' + 'e'.repeat(32);
  const secret = 'a'.repeat(32);
  field('accountSid').value = sid;
  field('token').value = secret;
  expect(field('token').type).toBe('password');
  const submit = () =>
    act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  await submit();
  expect(actions.connectLine).not.toHaveBeenCalled();
  expect(host.textContent).toContain('different 432 numbers');
  field('forwardTo').value = '2145550111';
  await submit();
  expect(actions.connectLine).not.toHaveBeenCalled();
  field('forwardTo').value = '4325550111';
  actions.connectLine.mockImplementationOnce(async () => {
    expect(field('token').value).toBe('');
    expect(field('accountSid').value).toBe('');
    throw new Error(secret);
  });
  await submit();
  expect(actions.connectLine).toHaveBeenCalledWith({ number: '+14325550110', forwardTo: '+14325550111', accountSid: sid, token: secret });
  expect(host.textContent).toContain('Could not confirm');
  expect(host.innerHTML).not.toContain(secret);
  expect(host.innerHTML).not.toContain(sid);
});

test('missing owner or mailbox access keeps connection controls disabled', async () => {
  await render({ ...overview, setup: { phone: 'off', gmail: 'off', canConnect: false } }, actions);
  await click('432 line');
  expect(host.querySelector('input')).toBeNull();
  await click('Close setup');
  await click('Gmail replies');
  expect(host.textContent).not.toContain('Continue with Google');
  expect(actions.startReplies).not.toHaveBeenCalled();
});

test('a Gmail callback is informational only and does not count as authorization', async () => {
  await render(overview, { ...actions, replyResult: 'wrong' });
  expect(host.textContent).toContain('same Gmail account');
  expect(host.textContent).not.toContain('Reply sync is on');
  expect(actions.startReplies).not.toHaveBeenCalled();
  actions.startReplies.mockResolvedValueOnce({ url: 'https://accounts.google.com.evil.example/o/oauth2/v2/auth' });
  await click('Continue with Google');
  expect(actions.startReplies).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Could not confirm');
  await click('Close setup');
  expect(actions.clearResult).toHaveBeenCalledTimes(1);
});

test('disconnection is explicit and scoped to the read-only reply connection', async () => {
  await render({ ...overview, setup: { phone: 'off', gmail: 'connected', canConnect: true } }, actions);
  await click('Gmail replies');
  expect(host.textContent).toContain('Reply sync is on');
  await click('Disconnect reply sync');
  expect(actions.disconnectReplies).not.toHaveBeenCalled();
  await click('Stop checking replies');
  expect(actions.disconnectReplies).toHaveBeenCalledTimes(1);
  expect(actions.startReplies).not.toHaveBeenCalled();
  expect(actions.connectLine).not.toHaveBeenCalled();
});

test('the owner chooses a read-only search before any check and can return to a blank attachment form', async () => {
  const findNumbers = jest.fn();
  await render(overview, { ...actions, findNumbers });
  await click('432 line');
  await click('Find a 432 number');
  expect(host.querySelector('input[name="number"]')).toBeNull();
  expect(host.textContent).not.toContain('Connect and forward calls');
  expect(findNumbers).not.toHaveBeenCalled();
  const field = (key: string) => host.querySelector<HTMLInputElement>('input[name="' + key + '"]')!;
  const accountSid = 'AC' + 'a'.repeat(32);
  const token = 'e'.repeat(32);
  field('accountSid').value = accountSid;
  field('token').value = token;
  findNumbers.mockImplementationOnce(async () => {
    expect(field('token').value).toBe('');
    expect(field('accountSid').value).toBe('');
    return { ok: true, numbers: ['+14325550101'], message: 'Available now.' };
  });
  await click('Check 432 availability');
  expect(findNumbers).toHaveBeenCalledWith({ accountSid, token });
  expect(host.textContent).toContain('(432) 555-0101');
  expect(host.textContent).toContain('Prices are unverified');
  expect(host.innerHTML).not.toContain(token);
  expect(host.innerHTML).not.toContain(accountSid);
  await click('I already own a 432 number');
  expect(field('number').value).toBe('');
  expect(host.textContent).not.toContain('(432) 555-0101');
  expect(actions.connectLine).not.toHaveBeenCalled();
  expect(findNumbers).toHaveBeenCalledTimes(1);
});

test('no inventory control for missing access, setup in progress, or an existing line', async () => {
  const findNumbers = jest.fn();
  for (const changes of [{ canConnect: false }, { phone: 'pending' as const }, { phone: 'connected' as const }]) {
    await render({ ...overview, setup: { ...overview.setup!, ...changes } }, { ...actions, findNumbers });
    await click('432 line');
    expect(host.textContent).not.toContain('Find a 432 number');
    await click('Close setup');
  }
  expect(findNumbers).not.toHaveBeenCalled();
});
