import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: { email: string } | null = null;
const signInWithLink = jest.fn<Promise<boolean>, [string]>(async () => true);
const resend = jest.fn(async (_token: string) => ({ sent: true as const }));
jest.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user, isLoading: false, signInWithLink: (t: string) => signInWithLink(t) }) }));
jest.mock('../../lib/api', () => ({ signInLinksAPI: { resend: (t: string) => resend(t) } }));

import EnterPage from '../EnterPage';

let at = '';
const Where = () => {
  const l = useLocation();
  at = l.pathname + l.search;
  return <div data-testid="home" />;
};
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
async function open(url: string) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () =>
    createRoot(container).render(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/enter" element={<EnterPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await flush();
}
afterEach(() => {
  document.body.innerHTML = '';
  jest.clearAllMocks();
  user = null;
  at = '';
  signInWithLink.mockImplementation(async () => true);
});

describe('the one-tap sign-in page', () => {
  it('signs the buyer in with the link, once, and sends them on to their leads', async () => {
    await open('/enter?t=tok123&next=%2Fleads');
    expect(signInWithLink).toHaveBeenCalledTimes(1);
    expect(signInWithLink).toHaveBeenCalledWith('tok123');
    expect(at).toBe('/home?next=%2Fleads');
  });

  it('says a used or expired link is dead and emails a new one on request', async () => {
    signInWithLink.mockImplementation(async () => false);
    await open('/enter?t=old&next=%2Fleads');
    expect(document.body.textContent).toContain('This sign-in link has already been used or has expired');
    expect(document.body.querySelector('a[href="/lead-buyers?next=%2Fleads"]')!.textContent).toBe('Sign in another way');
    await act(async () => button('Email me a new link')!.click());
    await flush();
    expect(resend).toHaveBeenCalledWith('old');
    expect(document.body.querySelector('[role="status"]')!.textContent).toContain('a new one is on its way to your email');
    expect(button('Email me a new link')).toBeUndefined();
    expect(at).toBe('');
  });

  it('treats a failed sign-in and a link with no token the same way, without offering a new link for no token', async () => {
    signInWithLink.mockImplementation(async () => { throw new Error('offline'); });
    await open('/enter?t=tok');
    expect(document.body.querySelector('[data-state="dead"]')).not.toBeNull();
    document.body.innerHTML = '';
    await open('/enter');
    expect(document.body.querySelector('[data-state="dead"]')).not.toBeNull();
    expect(button('Email me a new link')).toBeUndefined();
  });

  it('asks someone already signed in which account they mean, and uses the link only if they say so', async () => {
    user = { email: 'myles@webb.example' };
    await open('/enter?t=tok123&next=%2Fleads');
    expect(signInWithLink).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('This browser is signed in as myles@webb.example');
    await act(async () => button('Sign in with this link instead')!.click());
    await flush();
    expect(signInWithLink).toHaveBeenCalledWith('tok123');
    expect(at).toBe('/home?next=%2Fleads');

    document.body.innerHTML = '';
    jest.clearAllMocks();
    await open('/enter?t=tok123&next=%2Fleads');
    await act(async () => button('Continue as myles@webb.example')!.click());
    expect(signInWithLink).not.toHaveBeenCalled();
    expect(at).toBe('/home?next=%2Fleads');
  });
});
