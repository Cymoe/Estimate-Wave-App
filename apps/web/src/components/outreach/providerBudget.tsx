import { DEFAULT_CAP_CENTS } from '../../../convex/lib/fieldPlan';
import { useState } from 'react';
import { ConfirmDialog, type ConfirmOptions } from '../common/ConfirmDialog';
import type { ProviderBudget } from '../../lib/api';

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

export function useProviderBudget() {
  const [choice, setChoice] = useState<Choice>('standard');
  const capCents = cents(choice);
  const preset = typeof choice === 'string' ? choice : 'custom';
  const controls = (
    <fieldset className="basis-full min-w-0 mt-3 text-sm">
      <legend className="font-medium text-white">Provider spending cap for this run</legend>
      <div className="flex gap-1.5 mt-2">
        {(['standard', 'zero', 'custom'] as const).map((id) => (
          <button key={id} type="button" aria-pressed={preset === id}
            onClick={() => setChoice(id === 'custom' ? (typeof choice === 'object' ? choice : { custom: '' }) : id)}
            className={`min-h-10 px-3 border rounded ${preset === id ? 'border-[#7fb0e0] bg-[#336699]/40 text-white' : 'border-[#444] text-gray-300 hover:text-white'}`}>
            {id === 'standard' ? '$' + (DEFAULT_CAP_CENTS / 100).toFixed(2) : id === 'zero' ? '$0' : 'Custom'}
          </button>
        ))}
      </div>
      {typeof choice === 'object' && (
        <label className="block mt-2 text-gray-300">
          Custom cap in USD
          <input type="text" inputMode="decimal" value={choice.custom} placeholder="0.00"
            aria-invalid={capCents === null}
            onChange={(e) => setChoice({ custom: e.target.value })}
            className="mt-1 block w-full max-w-xs bg-black text-white border border-[#444] px-3 py-2 rounded" />
          {capCents === null && <span className="text-xs text-amber-200">Enter $0 to $10,000 with up to two decimal places.</span>}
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

export function useLookupConfirmation() {
  const budget = useProviderBudget();
  const [pending, setPending] = useState<{ options: ConfirmOptions; resolve: (result: ProviderBudget | null) => void } | null>(null);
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
