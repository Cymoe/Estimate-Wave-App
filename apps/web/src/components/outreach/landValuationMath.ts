import { compError, salesError, MAX_COMPS, type LandComp, type LandDealInput } from '../../../convex/lib/landDeals';

export function landValuationError(value: LandDealInput): string | undefined {
  const error = salesError(value.comps);
  if (error) return error;
  if ([value.resaleCents, value.costsCents, value.profitCents].some(
    (n) => n !== undefined && (!Number.isSafeInteger(n) || n < 0),
  )) return 'Enter valid nonnegative dollar amounts.';
}

const roundCents = (n: number) => Number.isSafeInteger(Math.round(n)) ? Math.round(n) : undefined;

/** Every closed sale has one vote. Apply the median to this tract, rounding only at the end. */
export function landValuation(value: LandDealInput, acres?: number) {
  const { comps, costsCents, profitCents } = value;
  const error = landValuationError(value);
  const prices = error ? [] : comps.map((c) => c.priceCents / c.acres).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const median = !prices.length ? undefined : prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  const medianCentsPerAcre = median === undefined ? undefined : roundCents(median);
  const estimateCents = median !== undefined && acres !== undefined && acres > 0 ? roundCents(median * acres) : undefined;
  const resaleCents = value.resaleCents ?? estimateCents;
  // A blank cost or profit is unknown. Only use zero when entered explicitly.
  const maxCents = error || resaleCents === undefined || costsCents === undefined || profitCents === undefined
    ? undefined : Math.max(0, resaleCents - costsCents - profitCents);
  return { medianCentsPerAcre, estimateCents, resaleCents, maxCents };
}

/** Spreadsheet rows pasted into a blank sale. Reject the entire paste rather than skipping bad rows. */
export function pastedSales(text: string): LandComp[] | string {
  const rows = text.trimEnd().split(/\r?\n/);
  if (rows.length > MAX_COMPS) return 'Paste up to ' + MAX_COMPS + ' sales.';
  const comps: LandComp[] = [];
  for (const [i, row] of rows.entries()) {
    const cells = row.split('\t').map((s) => s.trim());
    if (cells.length !== 5) return 'Paste five columns in order — location, acres, sale price, closing date and source.';
    const [address, size, price, date, source] = cells;
    const amount = price.replace(/^\$\s*/, '');
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) return 'Check the price in row ' + (i + 1) + '.';
    const american = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
    const soldOn = american ? [american[3], american[1].padStart(2, '0'), american[2].padStart(2, '0')].join('-') : date;
    const acres = /^(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/.test(size) ? Number(size.replace(/,/g, '')) : 0;
    const sale = { address, acres, priceCents: Math.round(Number(amount.replace(/,/g, '')) * 100), soldOn, source };
    const error = compError(sale);
    if (error) return 'Row ' + (i + 1) + ' — ' + error;
    comps.push(sale);
  }
  return comps;
}
