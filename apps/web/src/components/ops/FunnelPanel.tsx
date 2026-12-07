import React, { useState } from 'react';
import { funnelAPI } from '../../lib/api';
import { useFunnelCounts, useFunnelNudges, usePlatformKeys } from '../../lib/live';
import { ErrorLine, describeError, input, primary, secondary } from './ui';

/**
 * Ops → Companies, above the list: how many lead buyers reach each step (applied → approved → signed in → funded →
 * first lead), who is stuck where with a Call link, and (owner) the Stripe and Twilio keys that payments and lead
 * texts need.
 */

export interface FunnelWindow {
  days: number;
  applied: number;
  waiting: number;
  approved: number;
  signedIn: number;
  funded: number;
  firstLead: number;
}
export interface Nudge {
  applicationId: string;
  organizationId: string;
  companyName: string;
  contactName: string;
  phone: string;
  email: string;
  county: string;
  stage: 'sign_in' | 'fund' | 'bid';
  days: number;
  reminders: number;
}
export interface PlatformKeys {
  canStore: boolean;
  stripe: { on: boolean; fromEnv: boolean; hint: string | null; live: boolean | null; webhook: boolean };
  twilio: { on: boolean; fromEnv: boolean; hint: string | null; from: string | null };
}

const STAGE: Record<Nudge['stage'], string> = { sign_in: 'Hasn’t signed in', fund: 'Hasn’t loaded a balance', bid: 'No bids yet' };
const prettyPhone = (p: string) => {
  const d = p.replace(/\D/g, '').slice(-10);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p;
};

function Strip({ w }: { w: FunnelWindow }) {
  const steps: Array<[string, number]> = [
    ['Applied', w.applied],
    ['Approved', w.approved],
    ['Signed in', w.signedIn],
    ['Funded', w.funded],
    ['First lead', w.firstLead],
  ];
  return (
    <div>
      <p className="text-xs text-gray-400 mb-1">
        Last {w.days} days{w.waiting > 0 ? ` · ${w.waiting} waiting on you` : ''}
      </p>
      <ol className="grid grid-cols-5 gap-1" aria-label={`Funnel, last ${w.days} days`}>
        {steps.map(([label, n], i) => (
          <li key={label} className="rounded bg-[#1A1A1A] border border-[#2A2A2A] px-2 py-2 text-center">
            <p className="text-lg font-semibold text-white tabular-nums">{n}</p>
            <p className="text-[11px] text-gray-400 leading-tight">{label}</p>
            {i > 0 && steps[i - 1][1] > 0 && <p className="text-[10px] text-gray-500">{Math.round((n / steps[i - 1][1]) * 100)}%</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Keys() {
  const keys = usePlatformKeys<PlatformKeys>();
  const [stripe, setStripe] = useState('');
  const [sid, setSid] = useState('');
  const [token, setToken] = useState('');
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (!keys) return null;
  const attempt = (which: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(which);
    setError(null);
    setDone(null);
    fn()
      .then(() => setDone(ok))
      .catch((e: unknown) => setError(describeError(e, 'That didn’t save')))
      .finally(() => setBusy(null));
  };
  return (
    <section aria-label="Payments and texts" className="border border-[#333] rounded p-4 space-y-4">
      <h2 className="text-sm font-medium text-white">Payments & texts</h2>
      {!keys.canStore && <p className="text-xs text-amber-300">MAILBOX_KEY isn’t set on the deployment, so keys can’t be stored yet.</p>}
      <div className="space-y-2">
        <p className="text-sm text-gray-300">
          Stripe:{' '}
          {keys.stripe.on ? (
            <span className="text-emerald-300">
              on{keys.stripe.fromEnv ? ' (deployment setting)' : ` · key …${keys.stripe.hint}${keys.stripe.live === false ? ' · test mode' : ''}`}
            </span>
          ) : (
            <span className="text-amber-300">off: companies can’t pay online</span>
          )}
        </p>
        {!keys.stripe.fromEnv && (
          <div className="flex flex-wrap gap-2">
            <input aria-label="Stripe secret key" className={`${input} max-w-sm`} value={stripe} onChange={(e) => setStripe(e.target.value)} autoComplete="off" />
            <button type="button" className={primary} disabled={busy !== null || !stripe.trim()} onClick={() => attempt('stripe', async () => { await funnelAPI.saveStripeKey(stripe); setStripe(''); }, 'Stripe connected. Payments now land on balances by themselves.')}>
              {busy === 'stripe' ? 'Checking…' : 'Save Stripe key'}
            </button>
            {keys.stripe.hint && (
              <button type="button" className={secondary} disabled={busy !== null} onClick={() => attempt('stripe-off', () => funnelAPI.removeStripeKey(), 'Stripe key removed.')}>
                Remove
              </button>
            )}
          </div>
        )}
        <p className="text-xs text-gray-500">Stripe → Developers → API keys → Secret key. Start with the test key (sk_test_…). Saving it also connects the payment webhook.</p>
      </div>
      <div className="space-y-2">
        <p className="text-sm text-gray-300">
          Texts:{' '}
          {keys.twilio.on ? (
            <span className="text-emerald-300">on{keys.twilio.from ? ` · from ${prettyPhone(keys.twilio.from)}` : ''}{keys.twilio.fromEnv ? ' (deployment setting)' : ''}</span>
          ) : (
            <span className="text-amber-300">off: lead alerts go by email only</span>
          )}
        </p>
        {!keys.twilio.fromEnv && (
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_10rem_auto]">
            <input aria-label="Twilio Account SID" className={input} value={sid} onChange={(e) => setSid(e.target.value)} autoComplete="off" />
            <input aria-label="Twilio auth token" className={input} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
            <input aria-label="Twilio number" className={input} value={from} onChange={(e) => setFrom(e.target.value)} autoComplete="off" />
            <button type="button" className={primary} disabled={busy !== null || !sid.trim() || !token.trim() || !from.trim()} onClick={() => attempt('twilio', async () => { await funnelAPI.saveTwilio(sid, token, from); setSid(''); setToken(''); setFrom(''); }, 'Texting connected.')}>
              {busy === 'twilio' ? 'Checking…' : 'Save Twilio'}
            </button>
          </div>
        )}
        {keys.twilio.hint && !keys.twilio.fromEnv && (
          <button type="button" className={secondary} disabled={busy !== null} onClick={() => attempt('twilio-off', () => funnelAPI.removeTwilio(), 'Twilio removed.')}>
            Remove Twilio
          </button>
        )}
        <p className="text-xs text-gray-500">Twilio console home page: Account SID and Auth token. The number is the Twilio number texts come from.</p>
      </div>
      {done && <p className="text-sm text-emerald-300" role="status">{done}</p>}
      <ErrorLine error={error} onDismiss={() => setError(null)} />
    </section>
  );
}

export const FunnelPanel: React.FC<{ owner: boolean }> = ({ owner }) => {
  const counts = useFunnelCounts<FunnelWindow[]>();
  const nudges = useFunnelNudges<Nudge[]>();
  return (
    <div className="space-y-3">
      {counts && (
        <section aria-label="Lead buyer funnel" className="border border-[#333] rounded p-4 grid gap-4 md:grid-cols-2">
          {counts.map((w) => (
            <Strip key={w.days} w={w} />
          ))}
        </section>
      )}
      {nudges && nudges.length > 0 && (
        <section aria-label="Needs a nudge" className="border border-amber-500/40 bg-amber-500/5 rounded">
          <h2 className="px-4 pt-3 pb-1 text-sm font-medium text-amber-200">Needs a nudge</h2>
          <p className="px-4 text-xs text-gray-400">Approved companies stuck at a step. Each gets an email (and a text once texting is on) on day 2 and day 5.</p>
          <ul className="divide-y divide-[#2A2A2A]">
            {nudges.map((n) => (
              <li key={n.applicationId} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-white">
                    {n.companyName} <span className="text-gray-400">· {n.contactName} · {n.county} County</span>
                  </p>
                  <p className="text-xs text-gray-400">
                    {STAGE[n.stage]} for {n.days} {n.days === 1 ? 'day' : 'days'}
                    {n.reminders > 0 ? ` · reminded ${n.reminders === 1 ? 'once' : 'twice'}` : ''}
                  </p>
                </div>
                <a href={`tel:+1${n.phone.replace(/\D/g, '').slice(-10)}`} className={secondary}>
                  Call {prettyPhone(n.phone)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {owner && <Keys />}
    </div>
  );
};

export default FunnelPanel;
