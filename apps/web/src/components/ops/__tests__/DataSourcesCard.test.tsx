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

const startUpload = jest.fn<Promise<string>, [{ county: string; kind: string; rows: number }]>(async () => 'up1');
type Sent = { uploadId: string; offset: number; rows: Array<Record<string, unknown> & { line: number }> };
let unmatchedRows: unknown[] = [];
const uploadRows = jest.fn(async (a: Sent) => ({ added: a.rows.length - (a.offset ? 0 : unmatchedRows.length), already: 0, unmatched: a.offset ? [] : unmatchedRows }));
let finished = { missing: 0, partial: false };
const replaceRoll = jest.fn<Promise<{ missing: number }>, unknown[]>(async () => ({ missing: finished.missing }));
const placeRecords = jest.fn<Promise<{ placed: number }>, [unknown]>(async () => ({ placed: 1 }));
let recordsDue: unknown = { records: [], auction: { saleDate: '2027-01-05', homes: 3, due: false } };
let recordCounts: unknown[] = [];

const ownersStatus: unknown = { syncedAt: '2026-10-25T07:20:00.000Z', fetched: 53024, lastAppliedAt: '2025-12-04' };
const syncOwners = jest.fn(async () => ({ fetched: 52220, added: 0, updated: 3 }));

jest.mock('../../../lib/api', () => ({
  sellersAPI: {
    status: async () => ({ source: { syncedAt: '2026-10-26T06:40:00.000Z', fetched: 47868, added: 0, updated: 12 }, stacked: 1234, total: 25000 }),
    syncNow: async () => ({ started: true, full: false }),
    startUpload: (a: { county: string; kind: string; rows: number }) => startUpload(a),
    uploadRows: (a: Sent) => uploadRows(a),
    finishUpload: async () => finished,
    replaceRoll: (...a: unknown[]) => replaceRoll(...a),
    placeRecords: (a: unknown) => placeRecords(a),
    recordsDue: async () => recordsDue,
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

const find = (box: Element, text: string) => Array.from(box.querySelectorAll('button')).find((b) => b.textContent!.startsWith(text))!;
async function press(box: Element, text: string, turns = 5) {
  await act(async () => {
    find(box, text).click();
    for (let i = 0; i < turns; i++) await Promise.resolve();
  });
  await flush();
}
const fill = (box: Element, value: string) =>
  act(async () => {
    const t = box.querySelector('textarea[aria-label="Records"]') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, value);
    t.dispatchEvent(new Event('input', { bubbles: true }));
  });

afterEach(() => {
  document.body.innerHTML = '';
  unmatchedRows = [];
  finished = { missing: 0, partial: false };
  recordCounts = [];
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
    const row = { line: 2, owner: 'John Smith' };
    unmatchedRows = [
      { line: 2, text: 'John Smith', row, candidates: [{ parcelId: 'p1', address: '5 Oak St', owner: 'Smith John', useCode: 'A1', valueCents: 20_000_000 }, { parcelId: 'p2', address: '9 Pine St', owner: 'Smith John', useCode: 'C1' }] },
    ];
    await press(box, 'Add to the lists');
    expect(startUpload).toHaveBeenCalledWith({ county: 'Ector', kind: 'probate', rows: 1 });
    expect(uploadRows.mock.calls[0][0].rows).toMatchObject([{ line: 2, owner: 'John Smith', address: '1 Main St' }]);
    expect(box.querySelector('[data-testid="records-result"]')!.textContent).toContain('Read 1 row: 0 added, 1 not matched to a property.');
    expect(box.querySelector('[data-testid="records-counts"]')!.textContent).toBe('On file: Odessa (Ector) Probate 2');
    // Two people of that name: pick, then add.
    expect(find(box, 'Add the ones picked').disabled).toBe(true);
    await press(box, '9 Pine St');
    await press(box, 'Add 1');
    expect(placeRecords).toHaveBeenCalledWith({ county: 'Ector', kind: 'probate', uploadId: 'up1', picks: [{ row, parcelIds: ['p2'] }] });
    expect(box.textContent).toContain('Every row is matched.');
  });

  it('a whole tax roll goes up in steps, and only takes the last one\'s place when told to', async () => {
    finished = { missing: 4000, partial: true };
    await render('/ops?tab=sources');
    const box = document.body.querySelector('[aria-label="Upload records"]') as HTMLElement;
    const file = `Account,Owner,Property Address,Amount Due\n${Array.from({ length: 5200 }, (_, i) => `A${i},OWNER ${i},${i + 1} MAIN ST,100`).join('\n')}`;
    await fill(box, file);
    await press(box, 'Add to the lists', 200);
    expect(startUpload).toHaveBeenCalledWith({ county: 'Midland', kind: 'tax_delinquent', rows: 5200 });
    expect(uploadRows).toHaveBeenCalledTimes(35);
    expect(uploadRows.mock.calls.map(([a]) => a.rows.length).reduce((a, b) => a + b)).toBe(5200);
    expect(box.querySelector('[data-testid="records-result"]')!.textContent).toContain('Read 5,200 rows: 5,200 added');
    const ask = box.querySelector('[data-testid="records-replace"]') as HTMLElement;
    expect(ask.textContent).toContain("4,000 records from before aren't on this roll");
    expect(find(ask, 'Remove the 4,000').disabled).toBe(true);
    expect(replaceRoll).not.toHaveBeenCalled();
    await act(async () => (ask.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    await press(ask, 'Remove the 4,000');
    expect(replaceRoll).toHaveBeenCalledWith('up1', true);
    expect(box.textContent).toContain('4,000 records from the last roll are coming off the list.');
  });

  it('a file with nothing in it, or a dropped connection, says so', async () => {
    await render('/ops?tab=sources');
    const box = document.body.querySelector('[aria-label="Upload records"]') as HTMLElement;
    await fill(box, 'Account,Owner,Property Address\n');
    await press(box, 'Add to the lists');
    expect(box.querySelector('[role="alert"]')!.textContent).toContain('No rows were found');
    expect(startUpload).not.toHaveBeenCalled();
    uploadRows.mockRejectedValueOnce(new Error('offline'));
    await fill(box, 'Account,Owner,Property Address\nA1,JO,1 MAIN ST');
    await press(box, 'Add to the lists');
    expect(box.querySelector('[role="alert"]')!.textContent).toBe('The upload stopped: offline. Send the same file again; nothing is added twice.');
  });

  it('says what is due, and nothing when nothing is', async () => {
    await render('/ops?tab=sources');
    expect(document.body.querySelector('[data-testid="records-due"]')).toBeNull();
    document.body.innerHTML = '';
    recordsDue = {
      records: [{ county: 'Midland', kind: 'probate', last: '2026-11-01T15:00:00.000Z', due: true }, { county: 'Midland', kind: 'divorce', due: true }, { county: 'Midland', kind: 'eviction', last: '2026-12-20T15:00:00.000Z', due: false }],
      auction: { saleDate: '2027-01-05', homes: 0, due: true },
    };
    await render('/ops?tab=sources');
    const due = document.body.querySelector('[data-testid="records-due"]')!;
    expect(Array.from(due.querySelectorAll('li')).map((li) => li.textContent)).toEqual([
      'Homes posted for the Jan 5 foreclosure sale: none added yet. Add them in Auction',
      'Midland probate: last uploaded Nov 1, 2026',
      'Midland divorce: never uploaded',
    ]);
  });
});
