import React, { useCallback, useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { walletAPI } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { OrganizationContext } from '../layouts/DashboardLayout';
import { money, planLabel, shortDate, type PlanSummary } from './wallet';
import { WALLET_CHANGED, fundErrorText, notifyWalletChanged, openFundingPage, type WalletSummary } from './WalletBar';
import { InlineNotice, Toast, useToast } from '../common/Notice';
import { useConfirm } from '../common/ConfirmDialog';
import { useWallet } from '../../lib/live';

export { planLabel, type PlanSummary };

/**
 * The company's plan. With `ensure`, a company that has none gets its trial
 * started (used by the pages the plan covers). It follows the company, not
 * the viewer: an admin looking at a company off the plan sees it locked too.
 */
export function usePlan(organizationId?: string, { ensure = false }: { ensure?: boolean } = {}) {
  const { user } = useAuth();
  const [plan, setPlan] = useState<PlanSummary | null | undefined>(undefined);
  const load = useCallback(async () => {
    if (!organizationId) return;
    try {
      setPlan(ensure ? await walletAPI.ensurePlan(organizationId) : ((await walletAPI.get(organizationId)).plan ?? null));
    } catch {
      setPlan(null);
    }
  }, [organizationId, ensure]);
  useEffect(() => {
    setPlan(undefined);
    load();
  }, [load]);
  useEffect(() => {
    window.addEventListener(WALLET_CHANGED, load);
    return () => window.removeEventListener(WALLET_CHANGED, load);
  }, [load]);
  // The live wallet carries the plan too: once it has answered, the plan follows it as it
  // changes (a charge, a pause, a resume in another tab). Until then, the one-shot read above.
  const live = useWallet<{ plan?: PlanSummary | null }>(organizationId);
  const current = live !== undefined && !(ensure && plan === undefined) ? (live.plan ?? null) : plan;
  const superAdmin = user?.role === 'super_admin';
  return { plan: current ?? null, loading: current === undefined && Boolean(organizationId), active: Boolean(current?.active), superAdmin };
}

const primary = 'inline-flex items-center justify-center px-4 py-2.5 rounded bg-[#336699] text-white text-sm font-medium disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center px-4 py-2.5 rounded border border-[#333] text-gray-200 text-sm disabled:opacity-50';

/**
 * Starting the plan and adding funds, shared by the plan panel and the lock
 * screen: the toast says what was charged, and a refusal shows as a notice
 * (with Add funds when the balance was too low).
 */
function usePlanActions(organizationId: string | undefined, onChanged?: () => void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; short?: boolean } | null>(null);
  const { toast, show } = useToast();
  const run = async <T,>(work: () => Promise<T>, done: string | ((result: T) => string)) => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await work();
      show(typeof done === 'function' ? done(result) : done);
      notifyWalletChanged();
      onChanged?.();
    } catch (err) {
      const text = err instanceof Error ? err.message : 'That didn’t work';
      setMessage({ text, short: /balance too low/i.test(text) });
    } finally {
      setBusy(false);
    }
  };
  // Nothing is charged while a paid month or the trial is still running: the toast says when the fee comes.
  const start = () =>
    organizationId &&
    run(
      () => walletAPI.startPlan(organizationId),
      (started) =>
        started.chargedCents > 0
          ? `You're on the Pro plan. ${money(started.chargedCents)} came off your lead balance.`
          : `You're on the Pro plan. The next ${money(started.monthlyCents)} comes off your lead balance on ${shortDate(started.nextChargeAt)}.`,
    );
  const addFunds = () => organizationId && openFundingPage(organizationId).catch((err) => setMessage({ text: fundErrorText(err) }));
  return { busy, message, setMessage, toast, run, start, addFunds };
}

/**
 * What the plan is, what it costs and where this company stands, with the
 * buttons to start or stop it. The fee comes out of the lead balance, so
 * starting fails (with an Add funds button) when the balance can't cover it.
 */
export const PlanPanel: React.FC<{ organizationId?: string; plan: PlanSummary | null; onChanged?: () => void }> = ({ organizationId, plan, onChanged }) => {
  const { busy, message, setMessage, toast, run, start, addFunds } = usePlanActions(organizationId, onChanged);
  const [confirm, confirmDialog] = useConfirm();
  const monthly = plan?.monthlyCents ?? 9900;
  const included = plan?.claimsIncluded ?? 10;
  const extra = plan?.extraClaimCents ?? 1500;

  const cancel = async () => {
    if (!organizationId) return;
    const yes = await confirm({
      title: 'Cancel the Pro plan?',
      message: plan?.nextChargeAt
        ? `Estimates, the Price Book, Projects and the Vault stay open until ${shortDate(plan.nextChargeAt)}, and nothing more is charged. You can start it again any time.`
        : 'Nothing more is charged. You can start it again any time.',
      confirmLabel: 'Cancel plan',
      cancelLabel: 'Keep it',
    });
    if (yes) await run(() => walletAPI.cancelPlan(organizationId), 'Plan cancelled. Everything stays open to the end of the month you paid for.');
  };
  const heading = !plan
    ? 'The Pro plan'
    : plan.status === 'trial'
      ? plan.active
        ? `You're on the free trial · ${planLabel(plan).replace('Trial · ', '')}`
        : 'Your trial has ended'
      : plan.status === 'active'
        ? "You're on the Pro plan"
        : plan.status === 'past_due'
          ? 'Your plan is paused'
          : plan.active
            ? planLabel(plan)
            : 'Your plan has ended';
  const standing =
    plan?.status === 'active'
      ? `Next ${money(monthly)} comes off your lead balance on ${shortDate(plan.nextChargeAt)}. ${plan.claimsLeft} of ${included} Vault claims left this month.`
      : plan?.status === 'past_due'
        ? `Your lead balance couldn't cover ${money(monthly)}. Add funds and the plan picks back up on its own.`
        : plan?.status === 'cancelled' && plan.active
          ? `Paid through ${shortDate(plan.nextChargeAt)}. Start it again any time.`
          : null;

  return (
    <section className="rounded border border-[#2A2A2A] bg-[#161616] p-5 text-sm" data-testid="plan-panel">
      <h2 className="text-lg font-semibold text-white">{heading}</h2>
      {standing && <p className="mt-1 text-gray-400">{standing}</p>}
      <ul className="mt-4 grid gap-2 sm:grid-cols-2 text-gray-200">
        <li className="rounded border border-[#2A2A2A] px-3 py-2">📝 Estimates</li>
        <li className="rounded border border-[#2A2A2A] px-3 py-2">📒 Price Book</li>
        <li className="rounded border border-[#2A2A2A] px-3 py-2">🏗 Projects</li>
        <li className="rounded border border-[#2A2A2A] px-3 py-2">📣 Outreach · owner lists, with phones and emails</li>
        <li className="rounded border border-[#2A2A2A] px-3 py-2">
          🔐 The Vault · {included} claims a month, then {money(extra)} each
        </li>
      </ul>
      <p className="mt-4 text-white">
        <span className="text-2xl font-semibold">{money(monthly)}</span> a month, from your lead balance. No card, no contract.
      </p>
      {message && (
        <InlineNotice tone="bad" onDismiss={() => setMessage(null)} className="mt-3">
          {message.text}
        </InlineNotice>
      )}
      <Toast text={toast} />
      {confirmDialog}
      <div className="mt-4 flex flex-wrap gap-2">
        {plan?.status === 'active' ? (
          <button type="button" onClick={cancel} disabled={busy} className={secondary}>
            Cancel plan
          </button>
        ) : (
          <button type="button" onClick={start} disabled={busy || !organizationId} className={primary}>
            {plan?.status === 'past_due'
              ? `Pay and resume · ${money(monthly)} now`
              : plan?.status === 'cancelled' && plan.active
                ? `Resume the Pro plan · paid through ${shortDate(plan.nextChargeAt)}`
                : plan?.status === 'trial' && plan.active
                  ? `Continue after the trial · first ${money(monthly)} on ${shortDate(plan.nextChargeAt)}`
                  : `Start the Pro plan · ${money(monthly)} now`}
          </button>
        )}
        {(message?.short || plan?.status === 'past_due') && (
          <button type="button" onClick={addFunds} className={secondary}>
            Add funds
          </button>
        )}
        <Link to="/vault" className="inline-flex items-center px-2 py-2.5 text-[#9cc3ea] underline underline-offset-2">
          See the Vault
        </Link>
      </div>
    </section>
  );
};

/** What the lock screen's headline says, by why the plan is off. */
export function lockHeadline(plan: PlanSummary | null): [string, string] {
  if (plan?.status === 'past_due') return ['Plan paused.', 'Back to work.'];
  if (plan?.status === 'cancelled' || plan?.status === 'active') return ["Plan's ended.", 'Back to work.'];
  return ["Trial's over.", 'Back to work.'];
}

const PRO_TOOLS = (included: number, extra: number) => [
  ['Estimates', 'Line-item estimates, built on site'],
  ['Price Book', 'Your saved items and rates'],
  ['Projects', 'Track every job after the bid is won'],
  ['Outreach', 'Owner lists, with phones and emails'],
  ['The Vault', `${included} claims a month, then ${money(extra)} each`],
];

/**
 * What a Pro page shows in its place once the trial or plan is off: the
 * headline, a receipt of the fee coming off the lead balance, and what Pro
 * opens. Its own black and yellow, in both themes (colours in index.css,
 * `.plan-lock`), so the screen reads as a stop. A balance short of the fee
 * gets Add funds instead of a start the backend would refuse.
 */
export const PlanLockScreen: React.FC<{ organizationId?: string; plan: PlanSummary | null; preview?: boolean }> = ({ organizationId, plan, preview = false }) => {
  const { busy, message, setMessage, toast, start, addFunds } = usePlanActions(organizationId);
  const live = useWallet<WalletSummary>(organizationId);
  const [once, setOnce] = useState<WalletSummary | null>(null);
  useEffect(() => {
    if (!organizationId) return;
    let stale = false;
    const load = () => walletAPI.get(organizationId).then((w: WalletSummary) => !stale && setOnce(w)).catch(() => undefined);
    load();
    window.addEventListener(WALLET_CHANGED, load);
    return () => {
      stale = true;
      window.removeEventListener(WALLET_CHANGED, load);
    };
  }, [organizationId]);
  const balance = (live ?? once)?.balanceCents;
  const fee = plan?.monthlyCents ?? 9900;
  const short = balance !== undefined && balance < fee;
  const [top, bottom] = lockHeadline(plan);
  const paused = plan?.status === 'past_due';

  return (
    <div className="plan-lock p-4 md:p-10 max-w-6xl" data-testid="plan-lock">
      {preview && (
        <p className="mb-6 border-l-4 pl-3 py-1 text-sm plan-lock-dim" style={{ borderColor: 'var(--pl-yellow)' }} data-testid="plan-lock-preview">
          Preview: this is what a contractor sees when their trial has ended. The buttons are off here.{' '}
          <Link to="/plan" className="underline underline-offset-2 plan-lock-ink">Back to Billing &amp; Plan</Link>
        </p>
      )}
      <h1 className="font-condensed font-black uppercase leading-[0.9] tracking-tight text-[3.25rem] sm:text-7xl lg:text-8xl">
        <span className="block plan-lock-ink">{top}</span>
        <span className="block plan-lock-yellow">{bottom}</span>
      </h1>
      <p className="mt-5 max-w-2xl text-base md:text-lg plan-lock-dim">
        {paused
          ? `Your lead balance couldn't cover ${money(fee)} this month. Leads, Bids, Marketplace and the Webb Report stay open; Pro picks back up when it's paid.`
          : 'Leads, Bids, Marketplace and the Webb Report stay open. Pro unlocks the tools that price and run the job.'}
      </p>

      <div className="mt-8 grid gap-8 lg:grid-cols-2 lg:gap-12 items-start">
        <section className="plan-lock-card border-2">
          <div className="plan-lock-stripes h-5" aria-hidden="true" />
          <div className="p-5 sm:p-7">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-condensed font-black uppercase text-2xl tracking-wide plan-lock-ink">Pro plan</h2>
              <span className="font-mono text-xs uppercase tracking-[0.2em] plan-lock-dim">No card · No contract</span>
            </div>
            <p className="mt-4 plan-lock-ink">
              <span className="font-condensed font-black text-7xl sm:text-8xl leading-none">{money(fee).replace(/\.00$/, '')}</span>
              <span className="ml-2 font-mono text-lg plan-lock-dim">/MO</span>
            </p>
            <dl className="mt-5 font-mono text-sm uppercase tracking-wider">
              <div className="flex justify-between gap-4 border-t-2 border-dashed plan-lock-line py-3">
                <dt className="plan-lock-dim">Lead balance</dt>
                <dd className="plan-lock-ink">{balance === undefined ? '—' : money(balance)}</dd>
              </div>
              <div className="flex justify-between gap-4 border-t plan-lock-line py-3">
                <dt className="plan-lock-dim">{paused ? 'Pro · this month' : 'Pro · month 1'}</dt>
                <dd className="plan-lock-ink">-{money(fee)}</dd>
              </div>
              <div className="flex justify-between gap-4 border-t-2 plan-lock-rule py-3">
                <dt className="plan-lock-ink">{short ? 'Short by' : 'Balance after'}</dt>
                <dd className={short ? 'plan-lock-red' : 'plan-lock-ink'} data-testid="plan-lock-after">
                  {balance === undefined ? '—' : money(Math.abs(balance - fee))}
                </dd>
              </div>
            </dl>
            {message && (
              <InlineNotice tone="bad" onDismiss={() => setMessage(null)} className="mt-3 normal-case">
                {message.text}
              </InlineNotice>
            )}
            {short || message?.short ? (
              <>
                <button type="button" onClick={addFunds} disabled={preview || busy || !organizationId} className="plan-lock-button mt-5 w-full py-4 font-condensed font-black uppercase text-xl tracking-wide disabled:opacity-50">
                  Add funds
                </button>
                <p className="mt-2 text-sm plan-lock-dim">Add at least {money(fee - (balance ?? 0))}, then start Pro here.</p>
              </>
            ) : (
              <button type="button" onClick={start} disabled={preview || busy || !organizationId} className="plan-lock-button mt-5 w-full py-4 font-condensed font-black uppercase text-xl tracking-wide disabled:opacity-50">
                {paused ? `Pay and resume — ${money(fee)}` : `Start Pro — ${money(fee)}`}
              </button>
            )}
            <Link to="/vault" className="mt-5 inline-block font-condensed font-bold uppercase tracking-wide plan-lock-ink">
              See the Vault →
            </Link>
          </div>
        </section>

        <section>
          <h2 className="font-mono text-xs uppercase tracking-[0.25em] plan-lock-dim pb-3 border-b-2 plan-lock-rule">What Pro unlocks</h2>
          <ol>
            {PRO_TOOLS(plan?.claimsIncluded ?? 10, plan?.extraClaimCents ?? 1500).map(([name, what], i) => (
              <li key={name} className="flex gap-6 py-4 border-b plan-lock-line">
                <span className="font-mono text-sm plan-lock-yellow pt-1">{String(i + 1).padStart(2, '0')}</span>
                <span>
                  <span className="block font-condensed font-black uppercase text-xl tracking-wide plan-lock-ink">{name}</span>
                  <span className="block plan-lock-dim">{what}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <Toast text={toast} />
    </div>
  );
};

/**
 * Wraps a page the plan covers: shows it while the company's trial or plan
 * is on, else the lock screen in its place. Opening a covered page for the
 * first time starts the 30-day trial.
 */
export const PlanGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { selectedOrg } = useContext(OrganizationContext);
  const organizationId = selectedOrg?.id || undefined;
  const { plan, active, loading } = usePlan(organizationId, { ensure: true });
  if (active) return <>{children}</>;
  if (loading || !organizationId) return null;
  return <PlanLockScreen organizationId={organizationId} plan={plan} />;
};

/**
 * The lock screen as a company sees it once its trial has ended, for the
 * owner to look at while their own plan is on. Their real balance, the
 * buttons off, so nothing can be started or charged from here.
 */
export const PlanLockPreview: React.FC = () => {
  const { selectedOrg } = useContext(OrganizationContext);
  const organizationId = selectedOrg?.id || undefined;
  const { plan, loading } = usePlan(organizationId);
  if (loading || !organizationId) return null;
  const ended: PlanSummary | null = plan ? { ...plan, status: 'trial', active: false } : null;
  return <PlanLockScreen organizationId={organizationId} plan={ended} preview />;
};
