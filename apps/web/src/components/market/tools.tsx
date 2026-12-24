import React, { useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { OrganizationContext } from '../layouts/DashboardLayout';
import { money } from './wallet';
import { fundErrorText, openFundingPage, type WalletSummary } from './WalletBar';
import { InlineNotice } from '../common/Notice';
import { useWallet } from '../../lib/live';

/**
 * The tools that come with a Webb Leads account: Estimates, the Price Book, Projects, Outreach and the Vault.
 * A company has them, for good, once it has loaded the lead minimum (or the owner unlocked it by hand). There is
 * no monthly fee and no trial.
 */

/** The tools as the backend reports them (convex/lib/tools.ts). */
export interface ToolsSummary {
  unlocked: boolean;
  by: 'funded' | 'owner' | null;
  at: string | null;
  /** What one Vault claim costs. */
  claimCents: number;
  /** What has to be loaded, in total, to unlock. */
  minimumCents: number;
}

export const TOOLS: Array<[string, string]> = [
  ['Estimates', 'Quote the lead you just won, on site'],
  ['Price Book', 'Your saved items and rates'],
  ['Projects', 'Track every job after the bid is won'],
  ['Outreach', 'Owner lists, with phones and emails'],
  ['The Vault', 'Older leads nobody bought, $15 each'],
];

/** The tools in a sentence. */
export const TOOLS_LINE = 'Estimates, the Price Book, Projects, Outreach and the Vault';

/** Whether the company has the tools, following the live wallet. It follows the company, not the viewer. */
export function useTools(organizationId?: string) {
  const wallet = useWallet<WalletSummary>(organizationId);
  return {
    wallet,
    tools: wallet?.tools ?? null,
    unlocked: Boolean(wallet?.tools?.unlocked),
    loading: wallet === undefined && Boolean(organizationId),
  };
}

const primary = 'inline-flex items-center justify-center px-4 py-2.5 rounded bg-[#336699] text-white text-sm font-medium disabled:opacity-50';

/**
 * What a tool's page shows in its place while the tools are locked. An approved lead buyer sees how far they are
 * from the minimum, with Load your balance; anyone else is pointed to apply.
 */
export const ToolsLockScreen: React.FC<{ organizationId?: string; wallet: WalletSummary | null | undefined }> = ({ organizationId, wallet }) => {
  const [error, setError] = useState<string | null>(null);
  const minimum = wallet?.tools?.minimumCents ?? 500_000;
  const loaded = Math.min(wallet?.loadedCents ?? 0, minimum);
  const buyer = Boolean(wallet?.buyerOnly) || loaded > 0;
  const load = () => {
    setError(null);
    if (organizationId) openFundingPage(organizationId).catch((err) => setError(fundErrorText(err)));
  };
  return (
    <div className="p-4 md:p-6 max-w-3xl text-sm" data-testid="tools-lock" data-buyer={buyer ? 'true' : 'false'}>
      <h1 className="text-xl font-semibold text-white flex items-center gap-2">
        <Lock className="w-5 h-5 text-[#9cc3ea]" aria-hidden />
        {buyer ? 'These come with your leads.' : 'These tools come with a Webb Leads account.'}
      </h1>
      <p className="mt-1 text-gray-400">
        {buyer
          ? `Load ${money(minimum)} onto your lead balance and they're yours for good. No monthly fee: the money is yours to spend on leads.`
          : 'Companies that buy leads from Webb Leads get them at no extra cost. Apply, and once you’re approved and have loaded your lead balance they open up.'}
      </p>
      <div className="mt-4 grid gap-4 md:grid-cols-2 items-start">
        <section className="rounded border border-[#2A2A2A] bg-[#161616] p-4">
          {buyer ? (
            <>
              <p className="text-white" data-testid="tools-progress">
                <span className="text-2xl font-semibold">{money(loaded)}</span>
                <span className="ml-1 text-gray-400">of {money(minimum)} loaded</span>
              </p>
              <div className="mt-2 h-2 rounded bg-[#2A2A2A]" role="progressbar" aria-valuemin={0} aria-valuemax={minimum} aria-valuenow={loaded} aria-label="Loaded toward the minimum">
                <div className="h-2 rounded bg-[#336699]" style={{ width: `${Math.round((loaded / minimum) * 100)}%` }} />
              </div>
              {error && (
                <InlineNotice tone="bad" onDismiss={() => setError(null)} className="mt-3">
                  {error}
                </InlineNotice>
              )}
              <button type="button" onClick={load} disabled={!organizationId} className={`${primary} mt-4 w-full`}>
                Load your balance
              </button>
              <p className="mt-2 text-xs text-gray-400">By card or bank. Your balance never expires.</p>
            </>
          ) : (
            <>
              <p className="text-white">Buy leads in your county, and the tools to quote and run the job come with them.</p>
              <Link to="/apply" className={`${primary} mt-4 w-full`}>
                Apply to buy leads
              </Link>
            </>
          )}
        </section>
        <section>
          <h2 className="text-xs font-medium uppercase tracking-wide text-gray-500">What’s included</h2>
          <ul className="mt-2 divide-y divide-[#2A2A2A] border-y border-[#2A2A2A]">
            {TOOLS.map(([name, what]) => (
              <li key={name} className="py-2">
                <span className="block font-medium text-white">{name}</span>
                <span className="block text-xs text-gray-400">{what}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
};

/** Wraps a tool's page: shows it when the company has the tools, else the lock screen in its place. */
export const ToolsGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { selectedOrg } = useContext(OrganizationContext);
  const organizationId = selectedOrg?.id || undefined;
  const { wallet, unlocked, loading } = useTools(organizationId);
  if (unlocked) return <>{children}</>;
  if (loading || !organizationId) return null;
  return <ToolsLockScreen organizationId={organizationId} wallet={wallet} />;
};
