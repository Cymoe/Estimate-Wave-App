import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import { usersAPI } from '../../lib/api';
import { useLeadChannels } from '../../lib/live';
import { FUNDING_TIERS } from '../../../convex/lib/funding';
import { fundErrorText, openFundingPage, type WalletSummary } from './WalletBar';
import { TOOLS_LINE } from './tools';

/**
 * A lead buyer's first run, at the top of Leads, in two halves. First, get the leads: set your bids (they wait),
 * load your balance (they switch on), add your mobile (lead texts). Then, once the balance has unlocked the tools,
 * win the job: set your prices, get your first lead, book the visit, build the estimate, send it, win the job. Each step ticks itself off from
 * the wallet. The second half can be hidden (a small line brings it back); once every step is done the card says so, once, and goes away.
 */

export interface SetupStep {
  key: 'bids' | 'fund' | 'mobile' | 'prices' | 'lead' | 'visit' | 'estimate' | 'send' | 'won';
  done: boolean;
}

/** The second half: what a company does with a lead once it has one. Null until the tools are unlocked. */
export function winSteps(wallet: WalletSummary | null | undefined): SetupStep[] | null {
  if (!wallet?.buyerOnly || !wallet.tools?.unlocked) return null;
  const work = wallet.work;
  return [
    { key: 'prices', done: Boolean(work?.prices) },
    { key: 'lead', done: Boolean(work?.lead) },
    { key: 'visit', done: Boolean(work?.visit) },
    { key: 'estimate', done: Boolean(work?.estimate) },
    { key: 'send', done: Boolean(work?.sent) },
    { key: 'won', done: Boolean(work?.won) },
  ];
}

/**
 * Which part of the setup is on screen: 'start' (bids, balance, mobile), 'win' (the estimating steps), 'done' (the
 * one-time closing line), or null when there is nothing to show.
 */
export function setupPhase(wallet: WalletSummary | null | undefined, texts: boolean, organizationId?: string): 'start' | 'win' | 'done' | null {
  const steps = setupSteps(wallet, texts);
  if (!steps || !organizationId) return null;
  if (steps.some((s) => !s.done)) return 'start';
  const win = winSteps(wallet);
  if (win && win.some((s) => !s.done)) return read(hiddenKey(organizationId)) ? null : 'win';
  return read(seenKey(organizationId)) ? null : 'done';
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
const hiddenKey = (organizationId: string) => `buyer-setup-win-hidden:${organizationId}`;
function read(key: string) {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
const forget = (key: string) => {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* nothing was stored */
  }
};
const remember = (key: string) => {
  try {
    window.localStorage.setItem(key, '1');
  } catch {
    /* the card just shows again next time */
  }
};

/** Whether the card is on screen at all. */
export function setupShowing(wallet: WalletSummary | null | undefined, texts: boolean, organizationId?: string): boolean {
  return setupPhase(wallet, texts, organizationId) !== null;
}

const tiers = FUNDING_TIERS.map((t) => `$${(t.amountCents / 100).toLocaleString('en-US')}${t.bonusPercent ? ` (+${t.bonusPercent}%)` : ''}`).join(', ');

export const BuyerSetup: React.FC<{ organizationId?: string; wallet: WalletSummary | null | undefined }> = ({ organizationId, wallet }) => {
  const channels = useLeadChannels<{ texts: boolean; payments: boolean }>();
  const texts = Boolean(channels?.texts);
  const [mobile, setMobile] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const phase = setupPhase(wallet, texts, organizationId);
  // Hidden with steps still to do: one quiet line that brings the card back, so Hide is never a dead end.
  const left = winSteps(wallet);
  if (!phase && organizationId && left && left.some((s) => !s.done) && read(hiddenKey(organizationId))) {
    const show = () => {
      forget(hiddenKey(organizationId));
      setTick((n) => n + 1);
    };
    return (
      <p className="mb-4 text-xs text-gray-400" data-testid="buyer-setup-hidden">
        Setup: {left.filter((s) => s.done).length} of {left.length} steps done.{' '}
        <button type="button" onClick={show} className="underline text-[#9cc3ea]">
          Show steps
        </button>
      </p>
    );
  }
  if (!phase || !organizationId) return null;
  // A buyer who loaded the balance before finishing the first half (no bids yet, say) sees what is left of it,
  // followed by the win-the-job steps the balance has unlocked.
  const unlocked = winSteps(wallet);
  const steps = phase === 'win' ? unlocked! : [...setupSteps(wallet, texts)!, ...(unlocked ?? [])];
  const county = wallet?.leadCounty ? `${wallet.leadCounty} County` : 'your county';

  if (phase === 'done') {
    const close = () => {
      remember(seenKey(organizationId));
      setTick((n) => n + 1);
    };
    const won = Boolean(winSteps(wallet));
    return (
      <section aria-label="You're live" className="mb-4 border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-emerald-200">
          {won
            ? `You’re all set: bids live in ${county}, prices in, and your first job won.`
            : `You’re live in ${county}. The next confirmed lead your bids win lands here${texts ? ', and by text and email' : ' and by email'}.`}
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
  const primary = 'px-3 py-1.5 text-sm bg-[#336699] hover:bg-[#2a5580] text-white';
  const secondary = 'px-3 py-1.5 text-sm border border-[#336699] text-[#cfe2f5]';
  const hide = () => {
    remember(hiddenKey(organizationId));
    setTick((n) => n + 1);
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
    prices: {
      title: 'Set your prices',
      text: 'Put your own rates in the Price Book, so an estimate takes minutes on site.',
      action: (
        <Link to="/price-book" className={next === 'prices' ? primary : secondary}>
          Open the Price Book
        </Link>
      ),
    },
    lead: {
      title: 'Get your first lead',
      text: `The next confirmed lead your bids win lands on this page${texts ? ', and by text and email' : ' and by email'}. You can also buy one in the Marketplace.`,
      action: (
        <Link to="/marketplace" className={secondary}>
          See the Marketplace
        </Link>
      ),
    },
    visit: {
      title: 'Call the homeowner and book the visit',
      text: 'Open the lead, call them the same day, and set the appointment on it.',
      action: null,
    },
    estimate: {
      title: 'Build the estimate',
      text: 'After the visit, open the lead and tap Create estimate. Your Price Book fills in the numbers.',
      action: (
        <Link to="/work" className={next === 'estimate' ? primary : secondary}>
          Go to Estimates
        </Link>
      ),
    },
    send: {
      title: 'Send it to the homeowner',
      text: 'They get a link to read it and sign. You see when they open it.',
      action: (
        <Link to="/work" className={next === 'send' ? primary : secondary}>
          Go to Estimates
        </Link>
      ),
    },
    won: {
      title: 'Win your first job',
      text: 'It ticks off when the homeowner signs, or when you mark the lead won.',
      action: null,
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
    <section aria-label="Get set up" className="mb-4 border border-[#336699]/50 bg-[#336699]/10" data-testid="buyer-setup" data-phase={phase}>
      <div className="px-4 pt-3 flex items-start justify-between gap-3">
        <h2 className="text-sm font-semibold text-white">
          {phase === 'win'
            ? `You’re live in ${county}. Now win the job.`
            : unlocked
              ? `Your balance is loaded. Finish setting up in ${county}, then win the job.`
              : `Get set up to win leads in ${county}`}
        </h2>
        {phase === 'win' && (
          <button type="button" onClick={hide} className="text-xs text-gray-400 underline shrink-0">
            Hide
          </button>
        )}
      </div>
      {phase === 'win' && (
        <p className="px-4 text-xs text-gray-400">
          From your first lead to your first job. These tools came with your balance.
        </p>
      )}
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
