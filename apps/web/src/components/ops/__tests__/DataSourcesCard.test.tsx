import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { McadReview } from '../../../lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let auctionHomes: unknown[] = [];
const auctionAdd = jest.fn<Promise<{ added: number; skipped: number; changed?: number; unmatched: string[] }>, [string, string, string]>(async () => {
  auctionHomes = [
    { id: 'f1', address: '2709 Howdy Dr', kind: 'mortgage', status: 'posted', matched: true, ownerOnRoll: 'Cole Jane', marketValueCents: 24_000_000 },
    { id: 'f2', address: '410 Elm St', kind: 'mortgage', status: 'posted', matched: false },
  ];
  return { added: 2, skipped: 0, unmatched: ['410 Elm St'] };
});
const auctionRemove = jest.fn<Promise<null>, [string]>(async (id) => {
  auctionHomes = auctionHomes.filter((h) => (h as { id: string }).id !== id);
  return null;
});
const auctionUpdate = jest.fn<Promise<null>, [Record<string, unknown>]>(async () => null);

const replaceRoll = jest.fn<Promise<{ missing: number }>, unknown[]>(async () => ({ missing: 0 }));
const placeRecords = jest.fn<Promise<{ placed: number }>, [unknown]>(async () => ({ placed: 1 }));
let files: Array<Record<string, unknown>> = [];
let asks: Record<string, unknown> = {};
let unclearRows: unknown[] = [];
const records = {
  watchMcad: jest.fn<() => void, [(value: unknown) => void, (error: Error) => void]>(() => jest.fn()),
  setMcadEnabled: jest.fn<Promise<null>, [boolean]>(async () => null),
  checkMcad: jest.fn<Promise<null>, []>(async () => null),
  takeOffCleared: jest.fn<Promise<null>, [string, boolean?]>(async () => null),
  keepCleared: jest.fn<Promise<null>, [string]>(async () => null),
  reviewMcad: jest.fn<Promise<McadReview>, [string, number]>(),
  original: jest.fn<Promise<null>, [string]>(async () => null),
  add: jest.fn<Promise<string>, [Record<string, unknown>]>(async () => 'f1'),
  send: jest.fn<Promise<{ ok: boolean; error?: string }>, [Record<string, unknown>]>(async () => ({ ok: true })),
  save: jest.fn<Promise<null>, [string]>(async () => null),
  check: jest.fn<Promise<null>, [string]>(async () => null),
  setAside: jest.fn<Promise<null>, [string]>(async () => null),
  writeBack: jest.fn<Promise<{ ok: boolean }>, [string, string]>(async () => ({ ok: true })),
  setRepeat: jest.fn<Promise<null>, [string, boolean]>(async () => null),
  placed: jest.fn<Promise<null>, [string, number[]]>(async () => null),
};
let recordsDue: unknown = { records: [], auction: { saleDate: '2027-01-05', homes: 3, due: false } };
let recordCounts: unknown[] = [];

const ownersStatus: unknown = { syncedAt: '2026-10-25T07:20:00.000Z', fetched: 53024, lastAppliedAt: '2025-12-04' };
const syncOwners = jest.fn(async () => ({ fetched: 52220, added: 0, updated: 3 }));

jest.mock('../../../lib/api', () => ({
  sellersAPI: {
    status: async () => ({ source: { syncedAt: '2026-10-26T06:40:00.000Z', fetched: 47868, added: 0, updated: 12 }, stacked: 1234, total: 25000 }),
    syncNow: async () => ({ started: true, full: false }),
    replaceRoll: (...a: unknown[]) => replaceRoll(...a),
    placeRecords: (a: unknown) => placeRecords(a),
    recordsDue: async () => recordsDue,
    recordCounts: async () => recordCounts,
  },
  recordsAPI: {
    watchMcad: (update: (state: unknown) => void, error: (problem: Error) => void) => records.watchMcad(update, error),
    setMcadEnabled: (enabled: boolean) => records.setMcadEnabled(enabled),
    checkMcad: () => records.checkMcad(),
    takeOffCleared: (id: string, most?: boolean) => records.takeOffCleared(id, most),
    keepCleared: (id: string) => records.keepCleared(id),
    reviewMcad: (id: string, offset: number) => records.reviewMcad(id, offset),
    offices: async () => ({ offices: Object.entries(asks).map(([key, asked]) => ({ key, asked })), signature: { name: 'Sam Staff', phone: '' } }),
    files: async () => files,
    unclear: async () => unclearRows,
    original: (id: string) => records.original(id),
    retryReply: async () => null,
    add: (a: Record<string, unknown>) => records.add(a),
    send: (a: Record<string, unknown>) => records.send(a),
    save: (id: string) => records.save(id),
    check: (id: string) => records.check(id),
    setAside: (id: string) => records.setAside(id),
    writeBack: (id: string, text: string) => records.writeBack(id, text),
    setRepeat: (id: string, on: boolean) => records.setRepeat(id, on),
    placed: (id: string, lines: number[]) => records.placed(id, lines),
  },
  foreclosuresAPI: {
    sale: async (saleDate?: string) => ({ saleDate: saleDate ?? '2026-11-03', saleDates: ['2026-11-03', '2026-10-06'], homes: auctionHomes }),
    addMany: (saleDate: string, kind: string, addresses: string) => auctionAdd(saleDate, kind, addresses),
    update: (args: Record<string, unknown>) => auctionUpdate(args),
    remove: (id: string) => auctionRemove(id),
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

const setText = (el: HTMLTextAreaElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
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
  files = [];
  asks = {};
  unclearRows = [];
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
    expect(records.watchMcad).not.toHaveBeenCalled();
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

  it('pasting a list again says how many were put right, and an address with two owners names both', async () => {
    auctionHomes = [{ id: 'f1', address: '9 Oak St', kind: 'mortgage', status: 'posted', matched: true, ownerOnRoll: 'Cole Jane', owners: ['Cole Jane', 'Reyes Samuel'] }];
    auctionAdd.mockResolvedValueOnce({ added: 0, skipped: 1, changed: 2, unmatched: [] });
    await render('/ops?tab=sources&source=auction');
    const card = () => document.body.querySelector('[data-testid="auction-card"]')!;
    expect(card().textContent).toContain('2 owners at this address: Cole Jane; Reyes Samuel.');
    expect(card().textContent).not.toContain('on the roll as');
    await act(async () => {
      const box = card().querySelector('textarea[aria-label="Posted addresses"]') as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '1 A St\n2 A St\n9 Oak St');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => (card().querySelector('form button[type="submit"]') as HTMLButtonElement).click());
    await flush();
    expect(card().textContent).toContain('Added 0 for Nov 3 · 2 changed to Mortgage · 1 already on it');
  });

  it('takes a home added by mistake off the auction, only after asking', async () => {
    auctionHomes = [
      { id: 'f1', address: '2709 Howdy Dr', kind: 'mortgage', status: 'posted', matched: false },
      { id: 'f2', address: '410 Elm St', kind: 'mortgage', status: 'posted', matched: false },
    ];
    await render('/ops?tab=sources&source=auction');
    const removeElm = () => act(async () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Remove 410 Elm St"]')!.click());
    const answer = async (text: string) => {
      await act(async () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === text)!.click());
      await flush();
    };
    await removeElm();
    expect(document.body.textContent).toContain('comes off the Pre-foreclosure list');
    await answer('Cancel');
    expect(auctionRemove).not.toHaveBeenCalled();
    await removeElm();
    await answer('Remove');
    expect(auctionRemove.mock.calls).toEqual([['f2']]);
    expect(Array.from(document.body.querySelectorAll('[data-testid="auction-home"]')).map((h) => h.textContent)).toEqual([expect.stringContaining('2709 Howdy Dr')]);
  });

  it('a list picked or pasted goes off to be checked, from the office it came from', async () => {
    recordCounts = [{ county: 'Ector', kind: 'probate', count: 2 }];
    await render('/ops?tab=sources');
    const box = document.body.querySelector('[aria-label="Upload records"]') as HTMLElement;
    expect(box.querySelector('[data-testid="records-counts"]')!.textContent).toBe('Saved so far: Odessa (Ector) Probate 2');
    expect(find(box, 'Check this list').disabled).toBe(true);
    const pick = (label: string, value: string) =>
      act(async () => {
        const el = box.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement;
        el.value = value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
    await pick('Which taxes', 'cad');
    await fill(box, 'Owner\nSMITH JOHN');
    await press(box, 'Check this list');
    expect(records.add).toHaveBeenCalledWith({ file: expect.any(Blob), name: 'Pasted list', county: 'Midland', kind: 'tax_delinquent', source: 'cad' });
    await pick('County', 'Ector');
    await pick('Kind of record', 'probate');
    expect(box.querySelector('select[aria-label="Which taxes"]')).toBeNull();
    await fill(box, 'x');
    records.add.mockRejectedValueOnce(new Error('offline'));
    await press(box, 'Check this list');
    expect(records.add).toHaveBeenLastCalledWith({ file: expect.any(Blob), name: 'Pasted list', county: 'Ector', kind: 'probate' });
    expect(box.querySelector('[role="alert"]')!.textContent).toBe("The list didn't go up: offline. Try it again.");
  });

  it('asks an office: the email is written, nothing goes until Send, and it needs a name, a phone and an address', async () => {
    await render('/ops?tab=sources');
    const row = document.body.querySelector('[data-testid="office-midland_tax"]') as HTMLElement;
    await press(row, 'Ask');
    expect(records.send).not.toHaveBeenCalled();
    expect((row.querySelector('[aria-label="Office email"]') as HTMLInputElement).value).toBe('tax101@co.midland.tx.us');
    expect(find(row, 'Send the email').disabled).toBe(true);
    await act(async () => type(row.querySelector('[aria-label="Your phone"]') as HTMLInputElement, '432-555-0100'));
    const body = (row.querySelector('[aria-label="Email"]') as HTMLTextAreaElement).value;
    expect(body).toContain('vacant land and property owned by companies');
    expect(body).toMatch(/Sam Staff\n432-555-0100$/);
    records.send.mockResolvedValueOnce({ ok: false, error: 'domain not verified' });
    await press(row, 'Send the email');
    expect(row.querySelector('[role="alert"]')!.textContent).toBe("It wasn't sent: domain not verified");
    await press(row, 'Send the email');
    expect(records.send).toHaveBeenLastCalledWith({ office: 'midland_tax', email: 'tax101@co.midland.tx.us', name: 'Sam Staff', phone: '432-555-0100', subject: expect.stringContaining('delinquent property tax list'), body, repeat: false });
    expect(row.querySelector('[data-testid="ask-form"]')).toBeNull();
    // One with no email published says how to get it.
    const divorce = document.body.querySelector('[data-testid="office-midland_divorce"]') as HTMLElement;
    await press(divorce, 'Ask');
    expect(divorce.textContent).toContain('Call 432-688-4500 and ask');
    expect(divorce.textContent).toContain("Add the office's email address");
  });

  it('a city that takes requests on its own website: the request is copied, and its site is one tap away', async () => {
    const writeText = jest.fn<Promise<void>, [string]>(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await render('/ops?tab=sources');
    const row = document.body.querySelector('[data-testid="office-midland_fire"]') as HTMLElement;
    await press(row, 'Ask');
    expect(row.querySelector('a[target="_blank"]')!.getAttribute('href')).toContain('midlandtx.mycusthelp.com');
    await press(row, 'Copy the request');
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^Public information request: building fires, City of Midland\n\nHello,/));
    expect(find(row, 'Copied')).toBeDefined();
    writeText.mockRejectedValueOnce(new Error('denied'));
    await press(row, 'Copied');
    expect(row.querySelector('[role="alert"]')!.textContent).toContain("couldn't copy it");
    expect(records.send).not.toHaveBeenCalled();
  });

  it('shows what an office said, warns of a stranger, and only repeats when told to', async () => {
    const asked = { id: 'q1', email: 'a@b.gov', subject: 's', body: 'b', repeat: false, repliesHere: true, status: 'sent', sentAt: '2026-12-01T15:00:00.000Z', late: true, replies: [
      { id: 'm1', from: 'x@evil.example', subject: '', text: 'Pay here', trusted: false, auto: false, receivedAt: '2026-12-05T15:00:00.000Z', files: 0, stuck: false },
      { id: 'm2', from: 'clerk@b.gov', subject: '', text: 'It costs $45.', trusted: true, auto: false, receivedAt: '2026-12-04T15:00:00.000Z', files: 0, stuck: false },
    ] };
    asks = { midland_tax: asked };
    await render('/ops?tab=sources');
    const row = document.body.querySelector('[data-testid="office-midland_tax"]') as HTMLElement;
    expect(row.textContent).toContain("Sent Dec 1, 2026. No list yet, and it's late. Give them a call.");
    const [stranger, clerk] = Array.from(row.querySelectorAll('[data-testid="office-reply"]'));
    expect(stranger.textContent).toContain("isn't from the office you asked");
    expect(clerk.textContent).toContain('It costs $45.');
    expect(clerk.textContent).not.toContain("isn't from");
    await act(async () => (row.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    expect(records.setRepeat).toHaveBeenCalledWith('q1', true);
    await press(row, 'Write back');
    expect(find(row, 'Send').disabled).toBe(true);
    await act(async () => setText(row.querySelector('[aria-label="Your reply"]') as HTMLTextAreaElement, 'Yes please'));
    await press(row, 'Send');
    expect(records.writeBack).toHaveBeenCalledWith('q1', 'Yes please');
  });

  const file = (over: Record<string, unknown>) => ({ id: 'f1', county: 'Midland', kind: 'tax_delinquent', name: 'roll.csv', from: 'tax101@co.midland.tx.us', requestId: 'q1', receivedAt: '2026-12-24T15:00:00.000Z', placed: [], ...over });
  const check = { read: 4300, rows: 4200, matched: 3900, unclear: 12, paid: 0, empty: 0, foreclosures: 0, warnings: [] };

  it('starts monthly MCAD checks, refreshes the inbox on completion and asks before taking paid owners off', async () => {
    const box = await render('/ops?tab=sources');
    const card = box.querySelector('[aria-label="MCAD tax-delinquent list"]')!;
    expect(card.textContent).toContain('Loading');
    const [update] = records.watchMcad.mock.calls[0];
    await act(async () => update(null));
    expect(card.textContent).toContain('for houses and land');
    expect(card.querySelector('a')!.href).toBe('https://midcad.org/open-records/');
    expect(records.setMcadEnabled).not.toHaveBeenCalled();
    await press(card, 'Turn on monthly checks');
    expect(records.setMcadEnabled).toHaveBeenCalledWith(true);
    await act(async () => update({ enabled: true, running: true, outcome: 'checking' }));
    expect(find(card, 'Checking').disabled).toBe(true);
    expect(find(card, 'Turn off').disabled).toBe(false);

    const ready = { directMcad: true, source: 'cad', name: 'mcad.zip', from: 'MCAD Open Records', requestId: undefined, check };
    files = [file({ ...ready, status: 'ready' })];
    const result = { enabled: true, running: false, year: 2025, matched: 3900, fileDate: '2026-03-04', lastChecked: '2027-01-01T12:00:00Z', nextAt: '2027-02-01T12:00:00Z', owing: 6970, held: 1200, note: 'The attorney file is missing.' };
    await act(async () => update({ ...result, outcome: 'review', message: 'Check the first file.' }));
    expect(card.textContent).toContain('File dated Mar 4, 2026');
    expect(card.textContent).toContain('Next check Feb 1, 2027');
    expect(card.textContent).toContain('3,900 matched');
    expect(card.textContent).toContain('6,970 accounts still owe');
    expect(card.textContent).toContain('1,200 held out');
    expect(card.textContent).toContain('The attorney file is missing.');
    expect(card.querySelector('[data-testid="mcad-cleared"]')).toBeNull();
    expect(box.querySelector('[data-testid="record-file"]')!.textContent).toContain('From MCAD Open Records');
    expect(records.save).not.toHaveBeenCalled();
    await press(box, 'Save to my lists');
    expect(records.save).toHaveBeenCalledWith('f1');
    files = [file({ ...ready, status: 'saved', uploadId: 'up1', saved: { matched: 3900, unclear: 0, notFound: 0, missing: 300, partial: false } })];
    await act(async () => update({ ...result, outcome: 'saved', message: 'Saved.' }));
    expect(box.querySelector('[data-testid="records-replace"]')).toBeNull();
    const cleared = { id: 'f1', found: 1200, of: 4000, most: false, asOf: '2027-01-20' };
    await act(async () => update({ ...result, outcome: 'saved', cleared }));
    expect(card.textContent).toContain('1,200 properties on your list no longer owe as of Jan 20, 2027.');
    expect(records.takeOffCleared).not.toHaveBeenCalled();
    await press(card, 'Keep them');
    expect(records.keepCleared).toHaveBeenCalledWith('f1');
    await act(async () => update({ ...result, outcome: 'saved', cleared: { ...cleared, state: 'kept' } }));
    expect(card.textContent).toContain('You kept them on.');
    await press(card, 'Take them off');
    expect(records.takeOffCleared).toHaveBeenLastCalledWith('f1', undefined);
    await act(async () => update({ ...result, outcome: 'saved', cleared: { ...cleared, id: 'f2', found: 2100, most: true } }));
    expect(find(card, 'Take them off').disabled).toBe(true);
    await act(async () => card.querySelector<HTMLInputElement>('[data-testid="mcad-cleared"] input')!.click());
    await press(card, 'Take them off');
    expect(records.takeOffCleared).toHaveBeenLastCalledWith('f2', true);
    await act(async () => update({ ...result, outcome: 'saved', cleared: { ...cleared, state: 'off', gone: 1200 } }));
    expect(card.textContent).toContain('1,200 taken off your list');
    await press(card, 'Check now');
    expect(records.checkMcad).toHaveBeenCalledTimes(1);
    await act(async () => update({ ...result, outcome: 'unchanged', message: 'Same file.' }));
    expect(card.textContent).toContain('Same file.');
    expect(card.textContent).toContain('Verify balances before outreach');
    await press(card, 'Turn off');
    expect(records.setMcadEnabled).toHaveBeenLastCalledWith(false);
    expect(records.send).not.toHaveBeenCalled();
    expect(records.setRepeat).not.toHaveBeenCalled();
    expect(records.add).not.toHaveBeenCalled();
    expect(records.watchMcad).toHaveBeenCalledTimes(1);
  });

  it('keeps uploads available on an older server, retries MCAD failures and avoids claiming an unconfirmed change', async () => {
    const box = await render('/ops?tab=sources');
    const card = box.querySelector('[aria-label="MCAD tax-delinquent list"]')!;
    const [update, error] = records.watchMcad.mock.calls[0];
    await act(async () => error(new Error("Could not find public function for 'mcadSync:status'")));
    expect(card.textContent).toContain('after the server update');
    expect(card.querySelector('button')).toBeNull();
    expect(box.querySelector('[aria-label="Upload records"]')).not.toBeNull();
    await act(async () => update({ enabled: true, running: false, outcome: 'error', message: 'No file was found.' }));
    expect(card.textContent).toContain('No file was found.');
    records.checkMcad.mockRejectedValueOnce(new Error('offline'));
    await press(card, 'Try again');
    expect(card.querySelector('[role="alert"]')!.textContent).toContain('confirm the change');
    await press(card, 'Reload settings');
    expect(records.watchMcad).toHaveBeenCalledTimes(2);
    await act(async () => records.watchMcad.mock.calls[1][1](new Error('offline')));
    expect(card.querySelector('[role="alert"]')!.textContent).toContain('load the MCAD settings');
    expect(records.setMcadEnabled).not.toHaveBeenCalled();
  });

  it('reviews direct MCAD homes on demand, one page at a time, without saving or downloading', async () => {
    files = [
      file({ directMcad: true, status: 'ready', check: { ...check, paid: 17 } }),
      file({ id: 'manual', source: 'cad', status: 'ready', check }),
      file({ id: 'saving', directMcad: true, status: 'saving', check }),
    ];
    const box = await render('/ops?tab=sources');
    const [ready, manual, saving] = Array.from(box.querySelectorAll('[data-testid="record-file"]'));
    expect(find(manual, 'Review properties')).toBeUndefined();
    expect(find(saving, 'Review properties')).toBeUndefined();
    expect(ready.textContent).toContain('17 had no positive tax balance in this file.');
    expect(records.reviewMcad).not.toHaveBeenCalled();
    const rows = Array.from({ length: 20 }, (_, i) => ({
      account: `R${String(i + 1).padStart(9, '0')}`, owner: 'Sample Owner', address: `${i + 1} Example St`, years: '2024, 2025', baseCents: 123456,
    }));
    let resolve!: (value: McadReview) => void;
    records.reviewMcad.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    await press(ready, 'Review properties');
    expect(ready.textContent).toContain('Loading properties');
    expect(records.reviewMcad).toHaveBeenCalledWith('f1', 0);
    await act(async () => resolve({ total: 21, rows }));
    expect(ready.textContent).toContain('Properties 1–20 of 21');
    expect(ready.textContent).toContain('Sample Owner');
    expect(ready.textContent).toContain('Account R000000001');
    expect(ready.textContent).toContain('Tax years 2024, 2025');
    expect(ready.textContent).toContain('Unpaid base tax $1,234.56');
    expect(ready.textContent).toContain('estimate only');
    expect(find(ready, 'Previous').disabled).toBe(true);
    records.reviewMcad.mockRejectedValueOnce(new Error('unavailable'));
    await press(ready, 'Next');
    expect(ready.querySelector('[role="alert"]')!.textContent).toContain('Couldn’t load');
    expect(ready.textContent).toContain('Properties 1–20 of 21');
    records.reviewMcad.mockResolvedValueOnce({ total: 21, rows: [{ account: 'R000000021', address: '21 Example St', owner: 'Last Example', years: '2025' }] });
    await press(ready, 'Retry');
    expect(records.reviewMcad).toHaveBeenLastCalledWith('f1', 20);
    expect(ready.textContent).toContain('21 Example St');
    expect(ready.textContent).toContain('Unpaid base tax unknown');
    expect(ready.textContent).not.toContain('Sample Owner');
    expect(find(ready, 'Next').disabled).toBe(true);
    records.reviewMcad.mockResolvedValueOnce({ total: 21, rows });
    await press(ready, 'Previous');
    expect(records.reviewMcad).toHaveBeenLastCalledWith('f1', 0);
    await press(ready, 'Hide properties');
    expect(ready.textContent).not.toContain('Sample Owner');
    expect(records.save).not.toHaveBeenCalled();
    expect(records.original).not.toHaveBeenCalled();
    expect(records.send).not.toHaveBeenCalled();
  });

  it('a list that came in: what was found, then Save', async () => {
    files = [file({ status: 'ready', check }), file({ id: 'f2', status: 'ready', check: { ...check, warnings: ['It may be only part of the list.'] } })];
    await render('/ops?tab=sources');
    const [good, odd] = Array.from(document.body.querySelectorAll('[data-testid="record-file"]')) as HTMLElement[];
    expect(good.textContent).toContain('Midland: behind on county taxes');
    expect(good.querySelector('[data-testid="record-check"]')!.textContent).toBe('4,200 on the list. 3,900 matched to a property. 12 need your help after you save. 288 not found.');
    expect(good.textContent).toContain('Looks right.');
    expect(odd.textContent).not.toContain('Looks right.');
    expect(odd.querySelector('[data-testid="record-warnings"]')!.textContent).toBe('It may be only part of the list.');
    expect(records.save).not.toHaveBeenCalled();
    await press(good, 'Save to my lists');
    expect(records.save).toHaveBeenCalledWith('f1');
    await press(odd, "Don't use it");
    expect(records.setAside).toHaveBeenCalledWith('f2');
  });

  it('one from someone else waits; a PDF gets a reply asking for a spreadsheet', async () => {
    files = [file({ status: 'held' }), file({ id: 'f2', name: 'roll.pdf', status: 'unreadable', error: "This is a PDF, which the app can't read." })];
    await render('/ops?tab=sources');
    const [held, pdf] = Array.from(document.body.querySelectorAll('[data-testid="record-file"]')) as HTMLElement[];
    expect(held.textContent).toContain("didn't come from the office you asked");
    expect(find(held, 'Save to my lists')).toBeUndefined();
    await press(held, 'I know them, check it');
    expect(records.check).toHaveBeenCalledWith('f1');
    await press(pdf, 'Ask for a spreadsheet');
    expect(records.writeBack).not.toHaveBeenCalled();
    await press(pdf, 'Send');
    expect(records.writeBack).toHaveBeenCalledWith('q1', expect.stringContaining('Excel or CSV file instead of a PDF'));
  });

  it('after saving: pick the right property, and the ones who paid come off only when told to', async () => {
    const row = { line: 2, owner: 'John Smith' };
    unclearRows = [
      { line: 2, text: 'John Smith', row, candidates: [{ parcelId: 'p1', address: '5 Oak St', owner: 'Smith John', useCode: 'A1', valueCents: 20_000_000 }, { parcelId: 'p2', address: '9 Pine St', owner: 'Smith John', useCode: 'C1' }] },
    ];
    files = [file({ status: 'saved', uploadId: 'up1', check, saved: { matched: 3900, unclear: 1, notFound: 0, missing: 4000, partial: true } })];
    await render('/ops?tab=sources');
    const box = document.body.querySelector('[data-testid="record-file"]') as HTMLElement;
    const ask = box.querySelector('[data-testid="records-replace"]') as HTMLElement;
    expect(ask.textContent).toContain("4,000 records from before aren't on this list");
    expect(find(ask, 'Remove the 4,000').disabled).toBe(true);
    await act(async () => (ask.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    await press(ask, 'Remove the 4,000');
    expect(replaceRoll).toHaveBeenCalledWith('up1', true);
    await press(box, 'Help with 1');
    expect(find(box, 'Add the ones picked').disabled).toBe(true);
    await press(box, '9 Pine St');
    await press(box, 'Add 1');
    expect(placeRecords).toHaveBeenCalledWith({ county: 'Midland', kind: 'tax_delinquent', uploadId: 'up1', picks: [{ row, parcelIds: ['p2'] }] });
    expect(records.placed).toHaveBeenCalledWith('f1', [2]);
    expect(box.textContent).toContain('Every one is matched.');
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
