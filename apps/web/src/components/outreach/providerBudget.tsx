import { DEFAULT_CAP_CENTS } from '../../../convex/lib/fieldPlan';
import { useEffect, useState } from 'react';
import { ConfirmDialog, type ConfirmOptions } from '../common/ConfirmDialog';
import { outreachAPI, type ProviderBudget } from '../../lib/api';
import { CampaignBalance, type ProviderCampaign } from './LookupCosts';

const runKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

type Choice = 'standard' | 'zero' | { custom: string };

// Parse decimal dollars as whole cents. Never round up, accept exponents, or fall back to a funded cap on bad input.
function cents(choice: Choice): number | null {
  if (choice === 'standard') return DEFAULT_CAP_CENTS;
  if (choice === 'zero') return 0;
  if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(choice.custom)) return null;
  const [whole, fraction = ''] = choice.custom.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return amount <= 1_000_000 ? amount : null;
}

// A new run may have no latest receipt. Watch the cumulative allowance only while confirming.
function useCampaign(organizationId: string | undefined, listId: string | undefined, enabled: boolean) {
  type Balance = ProviderCampaign | null | 'error';
  const [result, setResult] = useState<{ scope: string; value: Balance }>();
  const scope = enabled && organizationId && listId ? `${organizationId}:${listId}` : null;
  useEffect(() => {
    if (!scope || !organizationId || !listId) {
      setResult(undefined);
      return;
    }
    const save = (value: Balance) => setResult({ scope, value });
    return outreachAPI.watchCampaignCosts(organizationId, listId, save, () => save('error'));
  }, [scope, organizationId, listId]);
  return !scope ? null : result?.scope === scope ? result.value : undefined;
}

export function useProviderBudget(organizationId: string | undefined, listId: string | undefined, enabled: boolean) {
  const [choice, setChoice] = useState<Choice>('standard');
  const state = useCampaign(organizationId, listId, enabled);
  const ready = state !== undefined && state !== 'error';
  const campaign = state && state !== 'error' ? state : null;
  const empty = campaign?.remainingMicros === 0;
  // The server enforces both caps in micros. Preserve the last fraction of a cent
  // for the standard option, but never round a custom approval up to cover it.
  const maxCustom = campaign ? Math.floor(campaign.remainingMicros / 10_000) : 1_000_000;
  const requested = cents(choice);
  const preset = empty ? 'zero' : typeof choice === 'object' ? 'custom' : choice;
  const valid = ready && requested !== null && (preset !== 'custom' || requested <= maxCustom);
  const capCents = preset === 'zero' ? 0 : valid ? requested : null;
  const standard = state === null ? '$' + (DEFAULT_CAP_CENTS / 100).toFixed(2) : 'Remaining';
  const controls = (
    <fieldset className="basis-full min-w-0 mt-3 text-sm">
      <legend className="font-medium text-white">Provider spending cap for this run</legend>
      <div role="status" className="text-xs mt-1 text-gray-400">
        {campaign && <CampaignBalance campaign={campaign} />}
        {state === undefined && 'Checking the remaining provider budget…'}
        {state === 'error' && 'Couldn’t check the remaining budget. Choose $0 or reopen to try again.'}
      </div>
      <div className="flex gap-1.5 mt-2">
        {(['standard', 'zero', 'custom'] as const).map((id) => empty && id !== 'zero' ? null : (
          <button key={id} type="button" aria-pressed={preset === id}
            disabled={!ready && id !== 'zero'}
            onClick={() => setChoice(id === 'custom' ? (typeof choice === 'object' ? choice : { custom: '' }) : id)}
            className={`min-h-10 px-3 border rounded disabled:opacity-50 ${preset === id ? 'border-[#7fb0e0] bg-[#336699]/40 text-white' : 'border-[#444] text-gray-300 hover:text-white'}`}>
            {id === 'standard' ? standard : id === 'zero' ? '$0' : 'Custom'}
          </button>
        ))}
      </div>
      {!empty && typeof choice === 'object' && (
        <label className="block mt-2 text-gray-300">
          Custom cap in USD
          <input type="text" inputMode="decimal" value={choice.custom} placeholder="0.00"
            aria-invalid={capCents === null}
            onChange={(e) => setChoice({ custom: e.target.value })}
            className="mt-1 block w-full max-w-xs bg-black text-white border border-[#444] px-3 py-2 rounded" />
          {ready && capCents === null && <span className="text-xs text-amber-200">Enter $0 to ${(maxCustom / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} with up to two decimal places.</span>}
        </label>
      )}
      <p className="mt-2 text-xs text-gray-400">
        {capCents === 0 ? 'Only free provider calls.' : 'Each paid lookup needs a confirmed rate and room in this cap. Screening counts too.'} Outreach wallet charges are separate.
      </p>
    </fieldset>
  );
  return {
    controls,
    valid: capCents !== null,
    reset: () => setChoice('standard'),
    // One approval, one cap across fields, pages and workers.
    approve: (): ProviderBudget | null => capCents === null ? null : { runKey: runKey(), capCents },
  };
}

export function useLookupConfirmation(organizationId: string | undefined, listId: string | undefined) {
  const [pending, setPending] = useState<{ options: ConfirmOptions; resolve: (result: ProviderBudget | null) => void } | null>(null);
  const budget = useProviderBudget(organizationId, listId, !!pending);
  const confirm = (options: ConfirmOptions) => new Promise<ProviderBudget | null>((resolve) => {
    budget.reset();
    setPending({ options, resolve });
  });
  const dialog = pending && (
    <ConfirmDialog {...pending.options} confirmDisabled={!budget.valid} onAnswer={(yes) => {
      pending.resolve(yes ? budget.approve() : null);
      setPending(null);
    }}>
      {budget.controls}
    </ConfirmDialog>
  );
  return [confirm, dialog] as const;
}
