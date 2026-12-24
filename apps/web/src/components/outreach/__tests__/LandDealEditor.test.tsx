import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { LandDeal, LandDealInput } from '../../../../convex/lib/landDeals';
import { LandDealEditor } from '../LandDealEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const at = '2025-05-25T14:20:00.000Z';
const existing: LandDeal = {
  stage: 'offered', version: 3, updatedAt: at, followUp: '2025-06-01', offerCents: 2_000_000,
  history: [{ stage: 'offered', at, note: 'Letter sent', offerCents: 2_000_000 }], notes: 'Verify access',
  comps: [{ address: 'Lot 12', soldOn: '2025-01-01', source: 'Closing statement', priceCents: 3_000_000, acres: 3 }],
  profitCents: 500_000, costsCents: 150_000,
};
let root: Root;

function open(deal: LandDeal | null = null) {
  const dirty = jest.fn();
  const save = jest.fn(async (version: number, input: LandDealInput, note?: string): Promise<LandDeal> => ({
    ...input, version: version + 1, updatedAt: at,
    history: [{ at, stage: input.stage, note, offerCents: input.offerCents, followUp: input.followUp }],
  }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root.render(<LandDealEditor deal={deal} onSave={save} onDirty={dirty} acres={4} />));
  return { dirty, save };
}

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

const field = (name: string) => document.querySelector<HTMLInputElement>('[name="' + name + '"]')!;
function change(name: string, value: string) {
  const el = field(name);
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}
const button = () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const submit = () => act(async () => button().click());

test('tracks a dated owner conversation and advances the same deal without posting its old history', async () => {
  const { dirty, save } = open();
  expect(dirty).toHaveBeenLastCalledWith(false);
  change('stage', 'negotiating');
  change('followUp', '2025-05-28');
  change('askingCents', '25200.5');
  change('offerCents', '24999.99');
  change('note', '  Owner called back  ');
  expect(dirty).toHaveBeenLastCalledWith(true);
  await submit();
  expect(save).toHaveBeenCalledWith(0, {
    stage: 'negotiating', followUp: '2025-05-28', askingCents: 2520050, offerCents: 2499999, comps: [],
  }, 'Owner called back');
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(field('note').value).toBe('');
  expect(document.querySelector('ol')?.textContent).toContain('Owner called back');
  expect(document.querySelector('ol')?.textContent).toContain('Offer $24,999.99');
  expect(document.querySelector('ol')?.textContent).toContain('5/28/2025');
  change('stage', 'contract');
  change('followUp', '');
  await submit();
  expect(dirty).toHaveBeenLastCalledWith(false);
  const [version, input, note] = save.mock.calls[1];
  expect(version).toBe(1);
  expect(input.stage).toBe('contract');
  expect(input.followUp).toBeUndefined();
  expect(input).not.toHaveProperty('history');
  expect(note).toBeUndefined();
});

test('shows the maximum for this parcel and preserves inputs and activity on a version conflict', async () => {
  const { dirty, save } = open(existing);
  expect(document.querySelector('summary')?.textContent).toContain('Max $33,500');
  expect(button().disabled).toBe(true);
  save.mockRejectedValueOnce(new Error('Changed in another session.'));
  change('note', 'Confirm closing date');
  change('offerCents', '22000');
  await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Changed in another session.');
  expect(field('note').value).toBe('Confirm closing date');
  expect(document.querySelector('ol')?.textContent).toContain('Letter sent');
  expect(dirty).toHaveBeenLastCalledWith(true);
  expect(save).toHaveBeenCalledWith(3, expect.objectContaining({
    stage: 'offered', notes: 'Verify access', comps: existing.comps, offerCents: 2_200_000,
  }), 'Confirm closing date');
});

test('reopens the valuation to fix invalid comparable sales before saving changes', async () => {
  const { save } = open({ ...existing, comps: [...existing.comps, ...existing.comps] });
  change('stage', 'interested');
  await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('already included');
  expect(document.querySelector('details')?.open).toBe(true);
  expect(save).not.toHaveBeenCalled();
});
