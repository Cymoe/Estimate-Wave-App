import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: { email: string } | null = null;
let channels: { google?: boolean } | undefined = { google: false };
const signInWithCode = jest.fn<Promise<boolean>, [{ email: string; code?: string }]>();
const signInWithGoogle = jest.fn(async () => {});
jest.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user, session: user ? { user } : null, isLoading: false, signInWithCode, signInWithGoogle, signInWithPassword: jest.fn() }),
}));
jest.mock('../../lib/live', () => ({ useLeadChannels: () => channels }));
jest.mock('../../lib/convex', () => ({ convexConfigured: true, convexHost: 'convex.example', convex: { connectionState: () => ({}) } }));

import SignInPage from '../SignInPage';

let at = '';
const Where = () => {
  const l = useLocation();
  at = l.pathname + l.search;
  return <div data-testid="elsewhere" />;
};
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
const input = (selector: string) => document.body.querySelector(selector) as HTMLInputElement;
function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const submit = async (form: string) => {
  await act(async () => (document.body.querySelector(form) as HTMLFormElement).requestSubmit());
  await flush();
};
let root: ReturnType<typeof createRoot>;
async function open(url = '/sign-in') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/sign-in" element={<SignInPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await flush();
}
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  jest.clearAllMocks();
  user = null;
  channels = { google: false };
  at = '';
});

describe('the sign-in page', () => {
  it('shows Google only once it is set up on the server', async () => {
    await open();
    expect(document.body.querySelector('[data-testid="google-signin"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="email-form"]')).not.toBeNull();
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    channels = undefined;
    await open();
    expect(document.body.querySelector('[data-testid="google-signin"]')).toBeNull();
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    channels = { google: true };
    await open();
    await act(async () => (document.body.querySelector('[data-testid="google-signin"]') as HTMLButtonElement).click());
    expect(signInWithGoogle).toHaveBeenCalledTimes(1);
  });

  it('emails a code, takes it back, and signs in with no password', async () => {
    signInWithCode.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await open('/sign-in?next=%2Fleads');
    expect(document.body.querySelector('h1')!.textContent).toBe('Sign in to Webb Leads');
    expect(document.body.querySelector('input[type="password"]')).toBeNull();
    await act(async () => type(input('#sign-in-email'), ' ana@basinpaint.example '));
    await submit('[data-testid="email-form"]');
    expect(signInWithCode).toHaveBeenLastCalledWith({ email: 'ana@basinpaint.example' });
    expect(document.body.textContent).toContain('We emailed a 6-digit code to ana@basinpaint.example');
    // A new code on request.
    await act(async () => button('Send a new code')!.click());
    await flush();
    expect(signInWithCode).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector('[role="status"]')!.textContent).toBe('A new code is on its way.');
    // Only digits count, and Sign in waits for six of them.
    await act(async () => type(input('#sign-in-code'), '48 29'));
    expect(input('#sign-in-code').value).toBe('4829');
    expect(button('Sign in')!.disabled).toBe(true);
    await act(async () => type(input('#sign-in-code'), '482910'));
    await submit('[data-testid="code-form"]');
    expect(signInWithCode).toHaveBeenLastCalledWith({ email: 'ana@basinpaint.example', code: '482910' });
  });

  it('says a wrong code is wrong and lets them start over with another email', async () => {
    signInWithCode.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('Could not verify code'));
    await open();
    await act(async () => type(input('#sign-in-email'), 'ana@basinpaint.example'));
    await submit('[data-testid="email-form"]');
    await act(async () => type(input('#sign-in-code'), '000000'));
    await submit('[data-testid="code-form"]');
    expect(document.body.querySelector('[role="alert"]')!.textContent).toContain("That code isn't right or has expired");
    await act(async () => button('Use a different email')!.click());
    expect(document.body.querySelector('[data-testid="email-form"]')).not.toBeNull();
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });

  it('says so when the code could not be sent, and stays on the email step', async () => {
    signInWithCode.mockRejectedValueOnce(new Error('The code could not be sent: bounced'));
    await open();
    await act(async () => type(input('#sign-in-email'), 'ana@basinpaint.example'));
    await submit('[data-testid="email-form"]');
    expect(document.body.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="sign-in"]')!.getAttribute('data-mode')).toBe('email');
  });

  it('keeps the password way behind one link, and can go back', async () => {
    await open();
    await act(async () => button('Use a password instead')!.click());
    expect(document.body.querySelector('[data-testid="email-signin-form"] input[type="password"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="email-form"]')).toBeNull();
    await act(async () => button('Email me a code instead')!.click());
    expect(document.body.querySelector('[data-testid="email-form"]')).not.toBeNull();
  });

  it('titles itself by where they were headed and shows an error sign-in came back with', async () => {
    await open(`/sign-in?next=${encodeURIComponent('/leads?lead=abc&ack=1')}`);
    expect(document.body.querySelector('h1')!.textContent).toBe('Sign in to see your lead');
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    await open(`/sign-in?next=${encodeURIComponent('/bids')}&error=OAuthAccountNotLinked`);
    expect(document.body.querySelector('h1')!.textContent).toBe('Sign in to get back where you were');
    expect(document.body.querySelector('[role="alert"]')!.textContent).toBe("Sign-in didn't work: OAuthAccountNotLinked. Try again.");
    expect(document.body.querySelector('[data-testid="buyer-link-hint"]')!.textContent).toContain('approval email');
  });

  it('sends someone already signed in straight on to where they were headed', async () => {
    user = { email: 'ana@basinpaint.example' };
    await open('/sign-in?next=%2Fbids');
    expect(at).toBe('/home?next=%2Fbids');
  });
});
