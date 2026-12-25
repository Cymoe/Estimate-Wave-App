import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LookupCosts } from '../LookupCosts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mockReview = jest.fn();
const mockRecheck = jest.fn();
const base = {
  runKey: 'run', created: 1234, verifiedEmails: 3, callablePhones: 0, walletCents: 200,
  usedMicros: 3_800_000, capCents: 1946, blocked: 0, providers: [],
};
const receipts = { responses: 38, billedHits: 4, saved: 1, review: 3, credits: 20 };
const row = {
  id: 'sample', created: 1234, requestId: 'req_demo', source: 'tracerfy', label: 'Sample LLC',
  billed: 'hit', credits: 5, saved: false, reason: 'No contact saved.', candidatePhones: 0, candidateEmails: 0, replayable: true,
};
let mockReport: Omit<typeof base, 'capCents'> & { capCents?: number; receipts?: typeof receipts; hasReceiptReview?: boolean; atCost?: boolean; costMicros?: number };
jest.mock('../../../lib/api', () => ({ outreachAPI: {
  watchCosts: (_org: string, _list: string, report: (r: unknown) => void) => {
    report(mockReport);
    return () => {};
  },
  reviewReceipts: (...args: unknown[]) => mockReview(...args),
  reprocessReceipt: (...args: unknown[]) => mockRecheck(...args),
} }));

let root: Root;
let el: HTMLDivElement;
const show = async (list = 'selected') => act(async () => root.render(<LookupCosts key={list} organizationId="org" listId={list} />));
const button = (text: string) => [...el.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
const click = (text: string) => act(async () => button(text).click());

beforeEach(() => {
  jest.resetAllMocks();
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  mockReport = { ...base, receipts, hasReceiptReview: true };
});
afterEach(() => { act(() => root.unmount()); el.remove(); });

it('separates confirmed hits and credits from contacts saved and spending limits', async () => {
  await show();
  expect(el.textContent).toContain('Provider estimate $3.80 of $19.46');
  expect(el.textContent).toContain('4 confirmed billed hits');
  expect(el.textContent).toContain('20 confirmed Tracerfy credits');
  expect(el.textContent).toContain('saved contact details from 1 reply');
  expect(el.querySelector('summary')?.textContent).toContain('3 flagged for review');
  expect(mockReview).not.toHaveBeenCalled();
  expect(mockRecheck).not.toHaveBeenCalled();
});

it('leaves old reports unchanged and never offers review without permission', async () => {
  mockReport = base;
  await show();
  expect(el.textContent).not.toContain('billed');
  expect(el.querySelector('button')).toBeNull();
  mockReport = { ...base, receipts, hasReceiptReview: false };
  await show('next-list');
  expect(el.querySelector('button')).toBeNull();
  expect(mockReview).not.toHaveBeenCalled();
});

it('shows a cap only on an older lookup that was approved with one', async () => {
  mockReport = base;
  await show();
  expect(el.querySelector('summary')?.textContent).toContain('Latest lookup · Provider estimate $3.80 of $19.46 · Outreach wallet $2.00');
  mockReport = { ...base, capCents: undefined };
  await show('new');
  expect(el.querySelector('summary')?.textContent).toContain('Latest lookup · Provider estimate $3.80 · Outreach wallet $2.00');
});

it('pages earlier replies, keeps expired rows read-only, and rechecks only the selected item', async () => {
  mockReport = { ...base, hasReceiptReview: true };
  mockReview.mockResolvedValueOnce({ rows: [{ ...row, id: 'old', label: 'Expired', replayable: false }], cursor: 'next' })
    .mockResolvedValueOnce({ rows: [row] });
  await show();
  await click('Review flagged');
  expect(button('Recheck')).toBeUndefined();
  await click('Show more');
  expect(mockReview.mock.calls).toEqual([['org', 'selected', undefined], ['org', 'selected', 'next']]);
  expect(el.textContent).toContain('Expired');
  expect(el.textContent).toContain('Sample LLC');
  expect(el.textContent).toContain('Billed hit · 5 credits · No contact details saved');
  expect(el.textContent).toContain('14 days');
  expect(el.textContent).toContain('Provider reference · req_demo');
  expect(mockRecheck).not.toHaveBeenCalled();
  let complete!: (value: unknown) => void;
  mockRecheck.mockReturnValue(new Promise(resolve => { complete = resolve; }));
  await click('Recheck saved');
  expect(button('Rechecking').disabled).toBe(true);
  await act(async () => complete({ reason: 'Check identity.', candidatePhones: 1, candidateEmails: 2, private: 'hidden@example.com' }));
  expect(mockRecheck.mock.calls).toEqual([['org', 'selected', 'sample']]);
  expect(el.textContent).toContain('Check identity.');
  expect(el.textContent).toContain('Held for review · 1 phone number · 2 emails');
  expect(el.textContent).not.toContain('hidden@example.com');
  await click('Hide flagged');
  expect(el.textContent).not.toContain(row.label);
  expect(button('Review flagged').getAttribute('aria-expanded')).toBe('false');
});

it('shows safe errors, retries the same page and gives no false success', async () => {
  mockReview.mockRejectedValueOnce(new Error('sensitive')).mockResolvedValueOnce({ rows: [row] });
  mockRecheck.mockRejectedValueOnce(new Error('sensitive'));
  await show();
  await click('Review flagged');
  expect(el.textContent).toContain('Couldn’t load replies');
  await click('Try again');
  await click('Recheck saved');
  expect(el.textContent).toContain('Couldn’t recheck');
  expect(el.textContent).not.toContain('sensitive');
  expect(el.textContent).not.toContain('Rechecked without spending credits');
});

it('does not leak a delayed result between list views and handles an empty review', async () => {
  let complete!: (value: unknown) => void;
  mockReview.mockReturnValueOnce(new Promise(resolve => { complete = resolve; })).mockResolvedValueOnce({ rows: [] });
  await show();
  await click('Review flagged');
  await show('other');
  await act(async () => complete({ rows: [row] }));
  expect(el.textContent).not.toContain(row.label);
  await click('Review flagged');
  expect(el.textContent).toContain('No flagged replies remain.');
});

it('shows the platform owner only what the search companies charge', async () => {
  mockReport = { ...base, receipts, blocked: 94, atCost: true, costMicros: 2_800_000 };
  await show();
  expect(el.querySelector('summary')?.textContent).toBe('Last search · Cost about $2.80 · 0 new phones · 3 new emails');
  expect(el.textContent).not.toMatch(/wallet|\$19\.46|94/);
  expect(el.textContent).toContain('to finish it');
});
