import { useState } from 'react';
import { ConfirmDialog, type ConfirmOptions } from '../common/ConfirmDialog';
import type { ProviderBudget } from '../../lib/api';

/** One key per confirmation, shared by every page and field, so a repeated request is never a second approval. */
export const approveLookup = (): ProviderBudget => ({
  runKey: Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''),
});

export function useLookupConfirmation() {
  const [pending, setPending] = useState<{ options: ConfirmOptions; resolve: (result: ProviderBudget | null) => void } | null>(null);
  const confirm = (options: ConfirmOptions) => new Promise<ProviderBudget | null>((resolve) => setPending({ options, resolve }));
  const dialog = pending && (
    <ConfirmDialog {...pending.options} onAnswer={(yes) => {
      pending.resolve(yes ? approveLookup() : null);
      setPending(null);
    }} />
  );
  return [confirm, dialog] as const;
}
