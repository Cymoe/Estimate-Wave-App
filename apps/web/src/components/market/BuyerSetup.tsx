import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import { usersAPI } from '../../lib/api';
import { useLeadChannels } from '../../lib/live';
import { FUNDING_TIERS } from '../../../convex/lib/funding';
import { fundErrorText, openFundingPage, type WalletSummary } from './WalletBar';
import { TOOLS_LINE } from './tools';

/**
 * A lead buyer's first run, at the top of Leads: set your bids (they wait), load your balance (they switch on),
 * add your mobile (lead texts). Each step ticks itself off from the wallet; once all are done the card says the
 * company is live, once, and goes away.
 */

export interface SetupStep {
  key: 'bids' | 'fund' | 'mobile';
  done: boolean;
}

/** The steps a lead buyer still has, in order. Null for a company that isn't a lead buyer. */
export function setupSteps(wallet: WalletSummary | null | undefined, texts: boolean): SetupStep[] | null {
  if (!wallet?.buyerOnly) return null;
  const steps: SetupStep[] = [
    { key: 'bids', done: (wallet.standingBids ?? 0) > 0 },
    { key: 'fund', done: Boolean(wallet.everFunded) },
  ];
  // Lead texts only go out once texting is on; until then there's nothing for a mobile to do.
  if (texts) steps.push({ key: 'mobile', done: Boolean(wallet.alerts?.viewerHasMobile) });
  return steps;
}

const seenKey = (organizationId: string) => `buyer-setup-live:${organizationId}`;
const readSeen = (organizationId: string) => {
  try {
    return window.localStorage.getItem(seenKey(organizationId)) === '1';
  } catch {
    return false;
  }
};

/** Whether the card is on screen: steps left, or all done and "you're live" not yet seen. */
export function setupShowing(wallet: WalletSummary | null | undefined, texts: boolean, organizationId?: string): boolean {
  const steps = setupSteps(wallet, texts);
  if (!steps || !organizationId) return false;
  return steps.some((s) => !s.done) || !readSeen(organizationId);
}

const tiers = FUNDING_TIERS.map((t) => `$${(t.amountCents / 100).toLocaleString('en-US')}${t.bonusPercent ? ` (+${t.bonusPercent}%)` : ''}`).join(', ');

export const BuyerSetup: React.FC<{ organizationId?: string; wallet: WalletSummary | null | undefined }> = ({ organizationId, wallet }) => {
  const channels = useLeadChannels<{ texts: boolean; payments: boolean }>();
  const texts = Boolean(channels?.texts);
  const [mobile, setMobile] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const steps = setupSteps(wallet, texts);
  if (!steps || !organizationId || !setupShowing(wallet, texts, organizationId)) return null;
  const county = wallet?.leadCounty ? `${wallet.leadCounty} County` : 'your county';

  if (steps.every((s) => s.done)) {
    const close = () => {
      try {
        window.localStorage.setItem(seenKey(organizationId), '1');
      } catch {
        /* the card just shows again next time */
      }
      setTick((n) => n + 1);
    };
    return (
      <section aria-label="You're live" className="mb-4 border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-emerald-200">
          You’re live in {county}. The next confirmed lead your bids win lands here{texts ? ', and by text and email' : ' and by email'}.
          {wallet?.tools?.unlocked ? ` Your account now includes ${TOOLS_LINE}.` : ''}
        </p>
        <button type="button" onClick={close} className="text-sm text-emerald-200 underline">
          Got it
        </button>
      </section>
    );
  }

  const next = steps.find((s) => !s.done)!.key;
  const fund = () => {
    setError(null);
    openFundingPage(organizationId).catch((err) => setError(fundErrorText(err)));
  };
  const saveMobile = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await usersAPI.setMobile(mobile);
      setMobile('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That didn’t save');
    } finally {
      setBusy(false);
    }
  };
  const body: Record<SetupStep['key'], { title: string; text: string; action: React.ReactNode }> = {
    bids: {
      title: `Set your bids in ${county}`,
      text: 'What a lead is worth to you. They’re saved now and switch on when your balance lands.',
      action: (
        <Link to="/bids?setup=1" className="px-3 py-1.5 text-sm bg-[#336699] hover:bg-[#2a5580] text-white">
          Set your bids
        </Link>
      ),
    },
    fund: {
      title: 'Load your balance',
      text: `${tiers}. Pay by card or bank. It never expires, and your bids switch on the moment it lands.${wallet?.tools?.unlocked ? '' : ` Loading $5,000 also unlocks ${TOOLS_LINE}.`}`,
      action: (
        <button type="button" onClick={fund} className={`px-3 py-1.5 text-sm ${next === 'fund' ? 'bg-[#336699] hover:bg-[#2a5580] text-white' : 'border border-[#336699] text-[#cfe2f5]'}`}>
          Load your balance
        </button>
      ),
    },
    mobile: {
      title: 'Add your mobile for lead texts',
      text: 'A lead you win is texted to you the moment it’s yours.',
      action: (
        <form onSubmit={saveMobile} className="flex gap-2">
          <input
            aria-label="Your mobile"
            inputMode="tel"
            value={mobile}
            onChange={(e) => setMobile(e.target.value)}
            placeholder="(432) 555-0100"
            className="w-40 bg-[#111] border border-[#333] px-2 py-1.5 text-sm text-white"
          />
          <button type="submit" disabled={busy || !mobile.trim()} className="px-3 py-1.5 text-sm border border-[#336699] text-[#cfe2f5] disabled:opacity-50">
            {busy ? 'Saving…' : 'Save'}
          </button>
        </form>
      ),
    },
  };
  return (
    <section aria-label="Get set up" className="mb-4 border border-[#336699]/50 bg-[#336699]/10" data-testid="buyer-setup">
      <h2 className="px-4 pt-3 text-sm font-semibold text-white">Get set up to win leads in {county}</h2>
      <ol className="divide-y divide-[#2A2A2A]">
        {steps.map((s, i) => (
          <li key={s.key} className="px-4 py-3 flex flex-wrap items-center gap-3" data-step={s.key} data-done={s.done ? 'true' : 'false'}>
            <span
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs ${s.done ? 'bg-emerald-500 text-black' : 'border border-gray-500 text-gray-300'}`}
              aria-hidden
            >
              {s.done ? <Check className="w-3.5 h-3.5" /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`text-sm ${s.done ? 'text-gray-400 line-through' : 'text-white'}`}>{body[s.key].title}</p>
              {!s.done && <p className="text-xs text-gray-400">{body[s.key].text}</p>}
            </div>
            {!s.done && body[s.key].action}
          </li>
        ))}
      </ol>
      {error && (
        <p role="alert" className="px-4 pb-3 text-sm text-red-300">
          {error}
        </p>
      )}
    </section>
  );
};

export default BuyerSetup;
