import { createRoot } from 'react-dom/client';
import { act } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let channels: { google?: boolean } | undefined;
jest.mock('../../../lib/live', () => ({ useLeadChannels: () => channels }));
jest.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null, signInWithGoogle: jest.fn(), signOut: jest.fn() }) }));
jest.mock('../EmailSignInForm', () => ({ EmailSignInForm: () => <div data-testid="email-form" /> }));

import { AuthButtons } from '../AuthButtons';

async function render() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => createRoot(container).render(<AuthButtons />));
  return container;
}
afterEach(() => {
  document.body.innerHTML = '';
  channels = undefined;
});

describe('the sign-in buttons', () => {
  it('offers Google only when its keys are saved on the server; otherwise email is the one way in', async () => {
    channels = { google: true };
    let c = await render();
    expect(c.querySelector('[data-testid="google-signin"]')).not.toBeNull();
    expect(c.querySelector('[data-testid="email-signin"]')!.textContent).toBe('or use email');

    document.body.innerHTML = '';
    channels = { google: false };
    c = await render();
    expect(c.querySelector('[data-testid="google-signin"]')).toBeNull();
    const email = c.querySelector('[data-testid="email-signin"]') as HTMLButtonElement;
    expect(email.textContent).toBe('Sign in with email');
    await act(async () => email.click());
    expect(c.querySelector('[data-testid="email-form"]')).not.toBeNull();

    // Still loading: the Google button shows, as it always has.
    document.body.innerHTML = '';
    channels = undefined;
    c = await render();
    expect(c.querySelector('[data-testid="google-signin"]')).not.toBeNull();
  });
});
