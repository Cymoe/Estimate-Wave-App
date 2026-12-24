import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { LandDealInput, LandComp } from '../../../../convex/lib/landDeals';
import { LandValuation } from '../LandValuation';
import { landValuation, landValuationError, pastedSales } from '../landValuationMath';

const sale = (priceCents: number, acres: number, address = 'Parcel A'): LandComp => ({
  priceCents, acres, address, soldOn: '2024-01-12', source: 'Broker confirmation',
});
const draft: LandDealInput = { stage: 'new', comps: [], costsCents: 70_000, profitCents: 200_000 };

describe('land valuation', () => {
  it('uses a median of individual sales and resists an outlier', () => {
    const comps = [sale(400_000, 2), sale(60_000_000, 1, 'Parcel B'), sale(600_000, 4, 'Parcel C')];
    expect(landValuation({ ...draft, comps }, 5.5))
      .toEqual({ medianCentsPerAcre: 200_000, estimateCents: 1_100_000, resaleCents: 1_100_000, maxCents: 830_000 });
  });

  it('averages the two center prices, rounding only after multiplying by acreage', () => {
    const comps = [sale(3_000_001, 3), sale(5_999_999, 3, 'Parcel B')];
    expect(landValuation({ ...draft, comps }, 3).estimateCents).toBe(4_500_000);
    expect(landValuation({ ...draft, comps: comps.slice(0, 1) }, 3).estimateCents).toBe(3_000_001);
  });

  it('distinguishes missing inputs, manual resale, explicit zeros and an infeasible purchase', () => {
    expect(landValuation(draft, 10).maxCents).toBeUndefined();
    const deal = { ...draft, comps: [sale(300_000, 1)] };
    expect(landValuation(deal).maxCents).toBeUndefined();
    expect(landValuation({ ...deal, resaleCents: 500_000 }).maxCents).toBe(230_000);
    expect(landValuation({ ...deal, resaleCents: 500_000 }, 10).maxCents).toBe(230_000);
    expect(landValuation({ ...deal, costsCents: undefined }, 1).maxCents).toBeUndefined();
    expect(landValuation({ ...deal, profitCents: undefined }, 1).maxCents).toBeUndefined();
    expect(landValuation({ ...deal, profitCents: 0, costsCents: 0 }, 1).maxCents).toBe(300_000);
    expect(landValuation(deal, 0.5).maxCents).toBe(0);
  });

  it('suppresses a maximum for incomplete, malformed, duplicate or future sales', () => {
    const c = sale(500_000, 3);
    for (const patch of [{ source: '' }, { soldOn: '2024-02-31' }, { soldOn: '2999-01-01' }, { priceCents: -5 }, { acres: 0 }]) {
      const value = { ...draft, comps: [{ ...c, ...patch }] };
      expect(landValuationError(value)).toBeDefined();
      expect(landValuation(value, 10).maxCents).toBeUndefined();
    }
    expect(landValuationError({ ...draft, comps: [c, { ...c, address: ' PARCEL   A' }] })).toMatch(/already included/);
  });

  it('rejects bad spreadsheet columns or prices as a batch', () => {
    const row = 'Parcel A\t0.5\t$5,001.49\t1/12/2024\tBroker confirmation';
    expect(pastedSales(row)).toEqual([sale(500_149, 0.5)]);
    expect(typeof pastedSales(row + '\nBad\trow')).toBe('string');
    expect(typeof pastedSales(row.replace('5,001.49', '5,00.149'))).toBe('string');
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLElement;
let value: LandDealInput;
function Panel() {
  const [input, setInput] = useState<LandDealInput>({ ...draft, askingCents: 2_000_000, offerCents: 1_600_000 });
  value = input;
  return <LandValuation value={input} onChange={setInput} acres={10} />;
}
const click = (text: string) => act(() => {
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!.click();
});
const input = (label: string) => Array.from(container.querySelectorAll('label')).find((l) => l.textContent?.includes(label))!.querySelector('input')!;
const type = (label: string, text: string) => act(() => {
  const element = input(label);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, text);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('comparable sales editor', () => {
  beforeEach(() => {
    container = document.createElement('div');
    root = createRoot(container);
    act(() => root.render(<Panel />));
  });
  afterEach(() => act(() => root.unmount()));

  it('edits, compares both prices, overrides resale and removes a sale without leaving a stale maximum', () => {
    click('Add sale');
    type('Address', 'Parcel A');
    type('Acres', '0.5');
    type('Sale price', '1000');
    type('Closing date', '2024-01-12');
    type('Source', 'Broker confirmation');
    expect(value.comps).toEqual([sale(100_000, 0.5)]);
    expect(container.textContent).toContain('$17,300');
    expect(container.textContent).toContain('Asking price is $2,700 over');
    expect(container.textContent).toContain('Offer is $1,300 under');
    type('Resale override', '35000');
    expect(container.textContent).toContain('$32,300');
    type('Resale override', '');
    expect(container.textContent).toContain('$17,300');
    click('Remove');
    expect(value.comps).toEqual([]);
    expect(container.textContent).not.toContain('$17,300');
  });

  it('pastes tabular closed sales and keeps the second record intact after removing the first', () => {
    click('Add sale');
    act(() => {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      const rows = 'Parcel A\t1\t$1,000\t1/12/2024\tBroker confirmation\nParcel B\t3\t9000\t2024-01-12\tBroker confirmation';
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => rows } });
      input('Address').dispatchEvent(event);
    });
    expect(value.comps).toHaveLength(2);
    expect(container.textContent).toContain('$17,300');
    click('Remove');
    expect(value.comps).toEqual([sale(900_000, 3, 'Parcel B')]);
    expect(input('Address').value).toBe('Parcel B');
    expect(input('Sale price').value).toBe('9000');
    expect(container.textContent).toContain('$27,300');
  });
});
