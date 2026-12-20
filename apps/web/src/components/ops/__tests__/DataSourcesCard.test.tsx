import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let auctionHomes: unknown[] = [];
const auctionAdd = jest.fn<Promise<{ added: number; skipped: number; unmatched: string[] }>, [string, string, string]>(async () => {
  auctionHomes = [
    { id: 'f1', address: '2709 Howdy Dr', kind: 'mortgage', status: 'posted', matched: true, ownerOnRoll: 'Cole Jane', marketValueCents: 24_000_000 },
    { id: 'f2', address: '410 Elm St', kind: 'mortgage', status: 'posted', matched: false },
  ];
  return { added: 2, skipped: 0, unmatched: ['410 Elm St'] };
});
const auctionUpdate = jest.fn<Promise<null>, [Record<string, unknown>]>(async () => null);

const addRecords = jest.fn<Promise<{
  read: number; added: number; already: number; unmatched: { line: number; text: string }[]; unmatchedCount: number;
}>, [{ county: string; kind: string; text: string }]>(async () => ({
  read: 3,
  added: 2,
  already: 0,
  unmatched: [{ line: 4, text: '9 Nowhere Ln' }],
  unmatchedCount: 1,
}));
let recordCounts: unknown[] = [];

const ownersStatus: unknown = { syncedAt: '2026-10-25T07:20:00.000Z', fetched: 53024, lastAppliedAt: '2025-12-04' };
const syncOwners = jest.fn(async () => ({ fetched: 52220, added: 0, updated: 3 }));

jest.mock('../../../lib/api', () => ({
  sellersAPI: {
    status: async () => ({ source: { syncedAt: '2026-10-26T06:40:00.000Z', fetched: 47868, added: 0, updated: 12 }, stacked: 1234, total: 25000 }),
    syncNow: async () => ({ started: true, full: false }),
    addRecords: (a: { county: string; kind: string; text: string }) => addRecords(a),
    recordCounts: async () => recordCounts,
  },
  foreclosuresAPI: {
    sale: async (saleDate?: string) => ({ saleDate: saleDate ?? '2026-11-03', saleDates: ['2026-11-03', '2026-10-06'], homes: auctionHomes }),
    addMany: (saleDate: string, kind: string, addresses: string) => auctionAdd(saleDate, kind, addresses),
    update: (args: Record<string, unknown>) => auctionUpdate(args),
    remove: async () => null,
  },
  permitsAPI: { status: async () => ({ source: null, owners: ownersStatus, last30Days: 0 }), syncOwners: () => syncOwners() },
}));
let role = 'staff';
jest.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', role } }) }));

import { DataSourcesCard } from '../DataSourcesCard';

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
async function render(path: string) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => createRoot(container).render(<MemoryRouter initialEntries={[path]}><DataSourcesCard /></MemoryRouter>));
  await flush();
  return container;
}

afterEach(() => {
  document.body.innerHTML = '';
  jest.clearAllMocks();
  role = 'staff';
});

describe('Ops Data Sources', () => {
  it('switches between source management and auction records and links to Outreach', async () => {
    await render('/ops?tab=sources');
    const links = () => Array.from(document.body.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Data sources"] a'));
    expect(links().map((link) => link.textContent)).toEqual(['Sources', 'Auction']);
    expect(links()[0].getAttribute('aria-current')).toBe('page');
    expect(document.body.querySelector('a[href="/outreach?sellers=1"]')).not.toBeNull();
    await act(async () => links()[1].click());
    await flush();
    expect(links()[1].getAttribute('aria-current')).toBe('page');
    expect(document.body.querySelector('[data-testid="auction-card"]')).not.toBeNull();
    expect(document.body.querySelector('[aria-label="Upload records"]')).toBeNull();
    await act(async () => links()[0].click());
    await flush();
    expect(document.body.querySelector('[aria-label="Upload records"]')).not.toBeNull();
  });

  it('keeps the record import and auction behind staff access', async () => {
    role = 'caller';
    await render('/ops?tab=sources');
    expect(document.body.textContent).toContain('The Ops page is only for Webb Leads staff.');
    expect(document.body.querySelector('[aria-label="Upload records"]')).toBeNull();
  });

  it('Sources: the appraisal roll and the city records, each with a sync', async () => {
    await render('/ops?tab=sources');
    expect(document.body.querySelector('[data-testid="source-owners"]')!.textContent).toBe('53,024 homes · newest deed Dec 2025 · read Oct 25, 2026');
    expect(document.body.querySelector('[data-testid="source-records"]')!.textContent).toBe('47,868 records read Oct 26, 2026 · 25,000 homes on a list, 1,234 on 2 or more');
    await act(async () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Sync owners')!.click());
    await flush();
    expect(syncOwners).toHaveBeenCalled();
    expect(document.body.textContent).toContain('Read 52,220 homes: 0 new, 3 changed.');
    await act(async () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Sync records')!.click());
    await flush();
    expect(document.body.textContent).toContain("Reading the city's records");
    const letters = Array.from(document.body.querySelectorAll('a')).find((a) => a.textContent === 'Records request letters to the county')!;
    expect(letters.getAttribute('href')).toBe('https://claude.ai/artifact/5474qEqQ25TmXB2y2WPrar');
    expect(letters.getAttribute('target')).toBe('_blank');
  });

  it('the courthouse auction card: paste a sale, then mark one sold with its buyer', async () => {
    auctionHomes = [];
    await render('/ops?tab=sources&source=auction');
    const card = () => document.body.querySelector('[data-testid="auction-card"]')!;
    expect(card().textContent).toContain('Nothing added for Nov 3 yet.');
    await act(async () => {
      const box = card().querySelector('textarea[aria-label="Posted addresses"]') as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '2709 Howdy Dr\n410 Elm St');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => (card().querySelector('form button[type="submit"]') as HTMLButtonElement).click());
    await flush();
    expect(auctionAdd).toHaveBeenCalledWith('2026-11-03', 'mortgage', '2709 Howdy Dr\n410 Elm St');
    expect(card().textContent).toContain('Added 2 for Nov 3 · not on the appraisal roll: 410 Elm St');
    expect(card().querySelector('[data-testid="auction-counts"]')!.textContent).toBe('Nov 3: 2 posted');
    const first = card().querySelector('[data-testid="auction-home"]')!;
    expect(first.textContent).toContain('on the roll as Cole Jane, worth $240,000');

    const status = first.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      status.value = 'sold';
      status.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(auctionUpdate).not.toHaveBeenCalled();
    await act(async () => {
      type(first.querySelector('input[aria-label="Buyer"]') as HTMLInputElement, 'Basin Flips LLC');
      type(first.querySelector('input[aria-label="Buyer phone"]') as HTMLInputElement, '432-555-0142');
      type(first.querySelector('input[aria-label="Sale price"]') as HTMLInputElement, '145,000');
    });
    await act(async () => Array.from(first.querySelectorAll('button')).find((b) => b.textContent === 'Save')!.click());
    await flush();
    expect(auctionUpdate).toHaveBeenCalledWith({ id: 'f1', status: 'sold', buyer: { name: 'Basin Flips LLC', company: true, phone: '432-555-0142' }, salePriceCents: 14_500_000 });

    // Another home: back to the lender saves straight away.
    const second = card().querySelectorAll('[data-testid="auction-home"]')[1];
    const other = second.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      other.value = 'back_to_lender';
      other.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(auctionUpdate).toHaveBeenLastCalledWith({ id: 'f2', status: 'back_to_lender' });
  });

  it('Sources: a probate list is matched to homes, and the misses come back', async () => {
    recordCounts = [];
    await render('/ops?tab=sources');
    const box = document.body.querySelector('section[aria-label="Upload records"]')!;
    const pick = (label: string, value: string) => {
      const el = box.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement;
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    await act(async () => {
      pick('County', 'Ector');
      pick('Kind of record', 'probate');
      const t = box.querySelector('textarea[aria-label="Records"]') as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, 'Decedent,Address\nJohn Smith,1 Main St');
      t.dispatchEvent(new Event('input', { bubbles: true }));
    });
    recordCounts = [{ county: 'Ector', kind: 'probate', count: 2 }];
    await act(async () => Array.from(box.querySelectorAll('button')).find((b) => b.textContent === 'Add to the lists')!.click());
    await flush();
    expect(addRecords).toHaveBeenCalledWith({ county: 'Ector', kind: 'probate', text: 'Decedent,Address\nJohn Smith,1 Main St' });
    expect(box.querySelector('[data-testid="records-result"]')!.textContent).toContain('Read 3 rows: 2 added, 1 not matched to a home.');
    expect(box.textContent).toContain('Line 4: 9 Nowhere Ln');
    expect(box.querySelector('[data-testid="records-counts"]')!.textContent).toBe('On file: Odessa (Ector) Probate 2');
  });
});
