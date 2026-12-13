import React, { useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useLeadChannels } from '../lib/live';
import { EmailSignInForm, describeAuthError } from '../components/auth/EmailSignInForm';

/**
 * The one place to sign in: /sign-in. Google when its keys are saved on the server, else (and below it) an email and
 * the 6-digit code we send to it, with no password. "Use a password instead" keeps the old way for anyone who has
 * one. A protected page sends a signed-out visitor here with ?next=, and sign-in sends them back to it.
 */

export function signInTitle(next: string | null): string {
  if (!next) return 'Sign in to Webb Leads';
  if (/^\/leads\?(.*&)?lead=/.test(next)) return 'Sign in to see your lead';
  if (next === '/leads') return 'Sign in to Webb Leads';
  return 'Sign in to get back where you were';
}

const field =
  'w-full rounded-lg border border-white/15 bg-white/5 px-3 py-3 text-base text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-emerald-400/60 focus:border-emerald-400';
const primary = 'w-full rounded-lg bg-emerald-400 px-4 py-3 text-base font-semibold text-black hover:bg-emerald-300 disabled:opacity-50';
const quiet = 'text-sm text-white/60 hover:text-white underline underline-offset-2';

const GoogleMark = () => (
  <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

const SignInPage: React.FC = () => {
  const [params] = useSearchParams();
  const next = params.get('next');
  const { user, session, isLoading, signInWithGoogle, signInWithCode } = useAuth();
  // Google only shows once its keys are saved on the server; before that the button would dead-end at Google.
  const google = useLeadChannels<{ google?: boolean }>()?.google === true;
  const [mode, setMode] = useState<'email' | 'code' | 'password'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState(false);
  // Sign-in sent back an error (Google refused, a link expired): say it here.
  const returned = params.get('error') ?? params.get('error_description');
  const [error, setError] = useState<string | null>(returned ? `Sign-in didn't work: ${returned.replace(/[_+]/g, ' ')}. Try again.` : null);
  useEffect(() => {
    document.title = 'Sign in · Webb Leads';
  }, []);

  if (user && session && !isLoading) return <Navigate to={{ pathname: '/home', search: next ? `?next=${encodeURIComponent(next)}` : '' }} replace />;

  const run = async (work: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setError(describeAuthError(err));
    } finally {
      setBusy(false);
    }
  };
  const sendCode = (again = false) =>
    run(async () => {
      await signInWithCode({ email: email.trim() });
      setCode('');
      setResent(again);
      setMode('code');
    });
  // A right code opens the session and the redirect above sends them on; a wrong one comes back as not signed in.
  const confirm = () =>
    run(async () => {
      if (!(await signInWithCode({ email: email.trim(), code: code.trim() }))) throw new Error('Invalid code');
    });

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white flex flex-col">
      <header className="border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between">
          <Link to="/lead-buyers" className="font-semibold tracking-tight text-lg">
            Webb Leads<span className="text-emerald-400">.</span>
          </Link>
          <Link to="/apply" className="text-sm font-medium bg-emerald-400 text-black rounded-full px-4 py-1.5 hover:bg-emerald-300">
            Apply
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-start sm:items-center justify-center px-4 py-10">
        <div className="w-full max-w-sm" data-testid="sign-in" data-mode={mode}>
          <h1 className="font-condensed font-bold uppercase text-3xl sm:text-4xl tracking-tight">{signInTitle(next)}</h1>
          <p className="mt-2 text-white/60">
            {mode === 'code' ? (
              <>
                We emailed a 6-digit code to <span className="text-white">{email.trim()}</span>. It works for 15 minutes.
              </>
            ) : (
              'Use the email your account is under.'
            )}
          </p>

          <div className="mt-6 rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-4">
            {error && (
              <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                {error}
              </p>
            )}

            {mode === 'email' && (
              <>
                {google && (
                  <>
                    <button
                      type="button"
                      onClick={() => run(signInWithGoogle)}
                      disabled={busy}
                      data-testid="google-signin"
                      className="w-full flex items-center justify-center gap-3 rounded-lg bg-white px-4 py-3 text-base font-medium text-gray-900 hover:bg-gray-100 disabled:opacity-50"
                    >
                      <GoogleMark />
                      Continue with Google
                    </button>
                    <div className="flex items-center gap-3 text-xs uppercase tracking-wide text-white/40" aria-hidden="true">
                      <span className="h-px flex-1 bg-white/10" />
                      or
                      <span className="h-px flex-1 bg-white/10" />
                    </div>
                  </>
                )}
                <form
                  className="space-y-3"
                  data-testid="email-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendCode();
                  }}
                >
                  <label className="block text-sm text-white/70" htmlFor="sign-in-email">
                    Email
                  </label>
                  <input id="sign-in-email" className={field} type="email" autoComplete="email" inputMode="email" required placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                  <button type="submit" disabled={busy || !email.trim()} className={primary}>
                    {busy ? 'Sending…' : 'Email me a code'}
                  </button>
                  <p className="text-xs text-white/50">No password needed. We email you a 6-digit code to type in.</p>
                </form>
              </>
            )}

            {mode === 'code' && (
              <form
                className="space-y-3"
                data-testid="code-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void confirm();
                }}
              >
                <label className="block text-sm text-white/70" htmlFor="sign-in-code">
                  6-digit code
                </label>
                <input
                  id="sign-in-code"
                  className={`${field} text-center text-2xl tracking-[0.4em]`}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                />
                <button type="submit" disabled={busy || code.length !== 6} className={primary}>
                  {busy ? 'Checking…' : 'Sign in'}
                </button>
                {resent && (
                  <p role="status" className="text-xs text-emerald-300">
                    A new code is on its way.
                  </p>
                )}
                <div className="flex justify-between">
                  <button type="button" onClick={() => void sendCode(true)} disabled={busy} className={quiet}>
                    Send a new code
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('email');
                      setError(null);
                    }}
                    className={quiet}
                  >
                    Use a different email
                  </button>
                </div>
              </form>
            )}

            {mode === 'password' && <EmailSignInForm />}
          </div>

          <div className="mt-4 flex flex-col gap-2 text-sm">
            {mode !== 'code' && (
              <button
                type="button"
                onClick={() => {
                  setMode(mode === 'password' ? 'email' : 'password');
                  setError(null);
                }}
                className={`${quiet} self-start`}
              >
                {mode === 'password' ? 'Email me a code instead' : 'Use a password instead'}
              </button>
            )}
            <p className="text-white/50" data-testid="buyer-link-hint">Approved to buy leads? The Sign in button in your approval email signs you straight in.</p>
            <p className="text-white/50">
              New here?{' '}
              <Link to="/apply" className="text-emerald-300 underline underline-offset-2">
                Apply to buy leads
              </Link>
            </p>
          </div>
        </div>
      </main>

      <footer className="border-t border-white/10">
        <div className="max-w-6xl mx-auto px-4 py-5 flex flex-wrap gap-x-5 gap-y-2 text-sm text-white/50">
          <span>Webb Leads · Midland, Texas</span>
          <Link to="/terms" className="hover:text-white">
            Terms
          </Link>
          <Link to="/privacy" className="hover:text-white">
            Privacy
          </Link>
        </div>
      </footer>
    </div>
  );
};

export default SignInPage;
