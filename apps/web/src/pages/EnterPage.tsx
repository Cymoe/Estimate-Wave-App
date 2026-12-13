import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { LightPage } from '../components/common/LightPage';
import { useAuth } from '../contexts/AuthContext';
import { signInLinksAPI } from '../lib/api';

/**
 * Where the Sign in button in a lead buyer's approval email lands: /enter?t=<token>. The link signs that address in
 * with no password and no code, then sends them on to their leads. It works once; a used or expired link offers a
 * new one by email. Someone already signed in is asked which account they mean, so a link never switches accounts
 * behind their back.
 */
const EnterPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('t') ?? '';
  const next = params.get('next') || '/leads';
  const { user, isLoading, signInWithLink } = useAuth();
  const navigate = useNavigate();
  const [state, setState] = useState<'checking' | 'signing' | 'dead' | 'choose'>('checking');
  const [resent, setResent] = useState<'no' | 'sending' | 'sent'>('no');
  const started = useRef(false);

  const onward = () => navigate({ pathname: '/home', search: `?next=${encodeURIComponent(next)}` }, { replace: true });
  const enter = async () => {
    setState('signing');
    try {
      if (await signInWithLink(token)) onward();
      else setState('dead');
    } catch {
      setState('dead');
    }
  };

  useEffect(() => {
    if (isLoading || started.current) return;
    started.current = true;
    if (!token) setState('dead');
    else if (user) setState('choose');
    else void enter();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading]);

  const sendNew = async () => {
    setResent('sending');
    try {
      await signInLinksAPI.resend(token);
    } finally {
      setResent('sent');
    }
  };

  const primary = 'w-full px-4 py-2.5 rounded-md text-white text-sm font-medium bg-[#336699] disabled:opacity-50';
  const secondary = 'w-full px-4 py-2.5 rounded-md text-sm font-medium border border-gray-300 text-gray-800';
  return (
    <LightPage className="bg-gray-50 flex items-center justify-center px-4 text-gray-900">
      <div className="w-full max-w-sm text-center" data-testid="enter-page" data-state={state}>
        <p className="text-lg font-semibold tracking-tight mb-6">Webb Leads</p>
        {(state === 'checking' || state === 'signing') && <p className="text-gray-600">Signing you in…</p>}
        {state === 'choose' && user && (
          <div className="space-y-3">
            <h1 className="text-xl font-semibold">You're already signed in</h1>
            <p className="text-gray-600">
              This browser is signed in as <span className="font-medium text-gray-900">{user.email}</span>.
            </p>
            <button type="button" onClick={onward} className={primary}>
              Continue as {user.email}
            </button>
            <button type="button" onClick={() => void enter()} className={secondary}>
              Sign in with this link instead
            </button>
          </div>
        )}
        {state === 'dead' && (
          <div className="space-y-3">
            <h1 className="text-xl font-semibold">This sign-in link has already been used or has expired</h1>
            {resent === 'sent' ? (
              <p className="text-gray-700" role="status">
                If that link was yours, a new one is on its way to your email. It can take a minute.
              </p>
            ) : (
              <>
                <p className="text-gray-600">Each link works once. We can email you a new one.</p>
                {token && (
                  <button type="button" onClick={sendNew} disabled={resent === 'sending'} className={primary}>
                    {resent === 'sending' ? 'Sending…' : 'Email me a new link'}
                  </button>
                )}
              </>
            )}
            <p className="text-sm">
              <Link to={`/lead-buyers?next=${encodeURIComponent(next)}`} className="text-[#336699] underline">
                Sign in another way
              </Link>
            </p>
          </div>
        )}
      </div>
    </LightPage>
  );
};

export default EnterPage;
