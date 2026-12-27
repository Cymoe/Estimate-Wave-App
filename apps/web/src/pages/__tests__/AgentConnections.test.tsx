import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createHash, webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { SmartImport } from '../../components/outreach/SmartImport';
import type { ImportAgent } from '../../lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: TextEncoder });
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
const clipboard = jest.fn<Promise<void>, [string]>(async () => undefined);
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });

const url = 'https://demo.convex.site/agent-import';
const agent: ImportAgent = {
  id: 'agent-id-f62cb8', label: 'Muse', trade: 'commercial hvac', expiresAt: 1_900_000_000_000, usedToday: 8,
  last: { at: 1_880_000_000_000, added: 4, filled: 3, skipped: 1 },
};
const api = {
  connections: jest.fn(async () => ({ url, agents: [] as ImportAgent[], trades: ['roofing', 'commercial hvac'] as string[] | undefined })),
  create: jest.fn<Promise<string>, [string, string, string, string]>(async () => 'agent-id-f62cb8'),
  revoke: jest.fn(async () => null),
};
let role = 'super_admin';
jest.mock('../../lib/api', () => ({ get agentImportsAPI() { return api; } }));
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', role } }) }));

const button = (name: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === name)!;
const click = async (name: string) => act(async () => { button(name).click(); });
const field = (name: string) => document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${name}"]`);
const change = async (input: HTMLInputElement | HTMLTextAreaElement, text: string) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, text);
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })); });
};
const connect = () => click('Connect a research agent');
const create = async () => {
  await change(document.querySelector('input')!, 'Muse');
  await click('Create import key');
  // Web Crypto schedules the digest off the JS thread.
  for (let i = 0; i < 20 && api.create.mock.calls.length === 0; i++) await act(async () => { await new Promise(r => setTimeout(r, 2)); });
};
let root: ReturnType<typeof createRoot>;
const close = jest.fn();
const render = async (trade = 'commercial hvac') => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<SmartImport org="org1" company="Example Agency" defaultTrade={trade} onClose={close} onChanged={jest.fn()} />));
};

beforeEach(() => {
  jest.clearAllMocks();
  role = 'super_admin';
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('Smart Import research connections', () => {
  it('never queries connections during a manual import, and keeps the pasted list when returning', async () => {
    await render();
    const text = 'Company,Phone\nExample Co,4325550123';
    await change(document.querySelector('textarea')!, text);
    expect(api.connections).not.toHaveBeenCalled();
    await connect();
    expect(api.connections).toHaveBeenCalledWith('org1');
    expect(document.body.textContent).toContain('Example Agency');
    expect(document.body.textContent).toContain('without a review step');
    await click('Back to Smart Import');
    expect(document.querySelector('textarea')?.value).toBe(text);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('does not offer agent connections outside staff', async () => {
    role = 'user';
    await render();
    expect(button('Connect a research agent')).toBeUndefined();
    expect(api.connections).not.toHaveBeenCalled();
  });

  it('withholds owner controls when the account rejects management', async () => {
    role = 'staff';
    api.connections.mockRejectedValueOnce({ status: 403 });
    await render();
    await connect();
    expect(document.body.textContent).toContain('Only a company owner');
    expect(button('Create import key')).toBeUndefined();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('previews instructions but keeps creation disabled without a backend or a valid list', async () => {
    api.connections.mockRejectedValueOnce(new Error('Could not find public function'));
    await render('');
    await connect();
    expect(button('Create import key').disabled).toBe(true);
    expect(document.body.textContent).toContain('Connections are unavailable');
    expect(field('agent prompt')?.value).toContain('import_companies');
    expect(field('MCP URL')).toBeNull();
    await click('Try again');
    expect(button('Create import key').disabled).toBe(true);
    const inputs = document.querySelectorAll('input');
    expect(inputs[0].value).toBe('');
    expect(document.querySelector('datalist option')?.getAttribute('value')).toBe('roofing');
    await change(inputs[0], 'Hermes');
    await change(inputs[1], 'bad!!');
    expect(button('Create import key').disabled).toBe(true);
    await change(inputs[1], 'electrical');
    expect(document.body.textContent).toContain('New list on first import · electrical companies');
    await change(inputs[1], 'Commercial HVAC Companies');
    expect(document.body.textContent).toContain('Existing list · commercial hvac companies');
    expect(document.body.textContent).not.toContain('companies companies');
    expect(button('Create import key').disabled).toBe(false);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('sends only a digest, copies separate setup details, and never reopens the raw key', async () => {
    await render('Commercial_HVAC companies');
    await connect();
    await create();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('ID f62cb8');
    expect(field('import key')).toBeNull();
    await click('Copy MCP URL');
    expect(clipboard).toHaveBeenLastCalledWith(url + '/mcp');
    await click('Copy import key');
    const secret = clipboard.mock.calls[1][0];
    expect(secret).toMatch(/^wli_[\w-]{43}$/);
    expect(api.create).toHaveBeenCalledWith('org1', 'Muse', 'commercial hvac', createHash('sha256').update(secret).digest('base64url'));
    await click('Copy agent prompt');
    expect(clipboard.mock.calls[2][0]).toContain('import_companies');
    expect(clipboard.mock.calls[2][0]).toContain('commercial hvac');
    await click('REST API');
    await click('Copy REST URL');
    expect(clipboard).toHaveBeenLastCalledWith(url);
    await click('Copy agent prompt');
    expect(clipboard.mock.calls[4][0]).toContain('POST with JSON');
    expect(clipboard.mock.calls[4][0]).toContain('up to 25 companies');
    expect(clipboard.mock.calls[4][0]).toContain('skipped row numbers');
    expect(document.body.textContent).toContain('X-Webb-Leads-Key');
    await click('Copy OpenAPI URL');
    expect(clipboard).toHaveBeenLastCalledWith(url + '/openapi.json');
    expect(clipboard.mock.calls.filter(([text]) => text.includes(secret))).toHaveLength(1);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    await click('Show key');
    expect(field('import key')?.value).toBe(secret);
    api.connections.mockResolvedValueOnce({ url, trades: undefined, agents: [agent] });
    await click('Done and hide key');
    expect(field('import key')).toBeNull();
    expect(document.body.textContent).toContain('8/100 rows today');
    expect(document.body.textContent).toContain('ID f62cb8');
    expect(document.body.textContent).toContain('4 new · 3 filled · 1 skipped');
    await click('Setup instructions');
    expect(button('Copy import key')).toBeUndefined();
    expect(document.body.innerHTML).not.toContain(secret);
    await click('Back to connections');
    await click('Revoke');
    expect(api.revoke).not.toHaveBeenCalled();
    await click('Revoke now');
    expect(api.revoke).toHaveBeenCalledWith('org1', 'agent-id-f62cb8');
    expect(document.body.textContent).toContain('Revoked access');
    expect(button('Revoke')).toBeUndefined();
  });

  it('offers a manual copy when clipboard access is blocked', async () => {
    clipboard.mockRejectedValueOnce(new Error('Blocked'));
    await render();
    await connect();
    await create();
    await click('Copy import key');
    expect(field('import key')).toBeNull();
    expect(document.body.textContent).toContain('Tap Show key');
    await click('Show key');
    expect(field('import key')?.value).toMatch(/^wli_/);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      document.querySelector<HTMLElement>('[role="dialog"]')!.parentElement!.click();
    });
    expect(close).not.toHaveBeenCalled();
    await click('Hide key');
    expect(field('import key')).toBeNull();
  });

  it('does not reveal a key if creation was not confirmed', async () => {
    api.create.mockRejectedValueOnce(new Error('Network error'));
    await render();
    await connect();
    await create();
    expect(document.body.textContent).toContain('Could not confirm the key');
    expect(button('Copy import key')).toBeUndefined();
    expect(api.connections).toHaveBeenCalledTimes(2);
  });

  it('respects the key cap and leaves the connection visible after an uncertain revoke', async () => {
    api.connections.mockResolvedValueOnce({ url, trades: undefined, agents: Array.from({ length: 10 }, (_, i) => ({ ...agent, id: 'a' + i })) });
    api.revoke.mockRejectedValueOnce(new Error('Network error'));
    await render();
    await connect();
    await change(document.querySelector('input')!, 'Dot');
    expect(button('Create import key').disabled).toBe(true);
    await click('Revoke');
    await click('Revoke now');
    expect(document.body.textContent).toContain('Could not confirm revocation');
    expect(document.body.textContent).toContain('Active connections (10)');
    await click('Revoke now');
    expect(document.body.textContent).toContain('Active connections (9)');
    expect(button('Create import key').disabled).toBe(false);
  });
});
