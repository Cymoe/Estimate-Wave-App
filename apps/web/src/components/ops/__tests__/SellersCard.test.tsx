import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sellerHomes = [
  {
    parcelId: 'p1',
    address: '807 W Weatherford Av',
    owner: 'Away Owner',
    mailing: { address: '1 Ocean Way', city: 'Malibu', state: 'CA', zip: '90265' },
    lists: ['serious_violation', 'out_of_state', 'absentee'],
    score: 6,
    codeCases: 3,
    seriousCases: 1,
    lastSignalAt: '2026-10-01T15:00:00.000Z',
    marketValueCents: 18_000_000,
    deedDate: '1999-03-01',
  },
];
const result = {
  homes: sellerHomes,
  more: false,
  counts: { serious_violation: 912, out_of_state: 801, absentee: 11000 },
  stacked: 1234,
  total: 25000,
  lists: [
    { key: 'serious_violation', label: 'Serious violation', weight: 3 },
    { key: 'out_of_state', label: 'Out-of-state owner', weight: 2 },
    { key: 'absentee', label: 'Absentee owner', weight: 1 },
  ],
};
const sellersQuery = jest.fn<Promise<unknown>, [{ lists?: string[]; minLists?: number }]>(async () => result);

const exportPage = jest.fn<Promise<unknown>, [{ lists?: string[]; minLists?: number; cursor: string | null }]>(async ({ cursor }) =>
  cursor === null
    ? { page: sellerHomes, isDone: false, continueCursor: 'c1' }
    : { page: [{ ...sellerHomes[0], parcelId: 'p2', address: '410 Elm St' }], isDone: true, continueCursor: 'c2' }
);

jest.mock('../../../lib/api', () => ({
  sellersAPI: {
    sellers: (args: { lists?: string[]; minLists?: number }) => sellersQuery(args),
    exportPage: (args: { lists?: string[]; minLists?: number; cursor: string | null }) => exportPage(args),
    home: async () => ({
      address: '807 W Weatherford Av',
      owner: 'Away Owner',
      lists: ['serious_violation', 'out_of_state'],
      score: 5,
      signals: [{ kind: 'code_violation', detail: 'Deteriorated Structure', status: 'In Violation', caseNumber: 'DS-1', date: '2026-09-01T15:00:00.000Z' }],
      foreclosures: [],
    }),
    status: async () => ({ source: { syncedAt: '2026-10-26T06:40:00.000Z', fetched: 47868, added: 0, updated: 12 }, stacked: 1234, total: 25000 }),
  },
}));

import { SellersCard, sellersCsv } from '../SellersCard';

const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
let root: Root;
async function render() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SellersCard />
      </MemoryRouter>
    )
  );
  await flush();
  return container;
}

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  jest.clearAllMocks();
});

describe('Sellers', () => {
  it("the Sellers tab: lists with counts, filtering, a home's records, and the CSV export", async () => {
    await render();
    expect(document.body.querySelector('[data-testid="sellers-status"]')!.textContent).toBe(
      'City records read Oct 26, 2026 · 47,868 records · 25,000 homes on a list, 1,234 on 2 or more'
    );
    expect(sellersQuery).toHaveBeenLastCalledWith({ lists: [], minLists: 1, limit: 200, county: 'Midland' });
    const chip = (name: string) =>
      Array.from(document.body.querySelectorAll('[aria-label="Lists"] button')).find((b) => b.textContent?.startsWith(name)) as HTMLButtonElement;
    expect(chip('Out-of-state owner').textContent).toBe('Out-of-state owner (801)');
    await act(async () => chip('Out-of-state owner').click());
    await flush();
    expect(sellersQuery).toHaveBeenLastCalledWith({ lists: ['out_of_state'], minLists: 1, limit: 200, county: 'Midland' });
    expect(chip('Out-of-state owner').getAttribute('aria-pressed')).toBe('true');
    const min = document.body.querySelector('select[aria-label="Minimum lists"]') as HTMLSelectElement;
    await act(async () => {
      min.value = '2';
      min.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(sellersQuery).toHaveBeenLastCalledWith({ lists: ['out_of_state'], minLists: 2, limit: 200, county: 'Midland' });

    const row = document.body.querySelector('[data-testid="sellers"] button')!;
    expect(row.textContent).toContain('Away Owner · mail to 1 Ocean Way, Malibu CA · out of state');
    expect(row.textContent).toContain('3 code cases · last record Oct 1, 2026 · worth $180,000 · owned since 1999');
    await act(async () => (row as HTMLButtonElement).click());
    await flush();
    expect(document.body.querySelector('[data-testid="seller-home"]')!.textContent).toContain('Deteriorated Structure · Sep 1, 2026 · In Violation · DS-1');

    expect(sellersCsv(sellerHomes as never).split('\n')).toEqual([
      'Property address,Owner,Owner 2,Mailing address,Mailing city,Mailing state,Mailing zip,Lists,Score,Code cases,Last record,Market value,Owned since',
      '807 W Weatherford Av,Away Owner,,1 Ocean Way,Malibu,CA,90265,Serious violation; Out-of-state owner; Absentee owner,6,3,2026-10-01,180000,1999-03-01',
    ]);
  });

  it('Export CSV reads every page of the filtered homes, not just the ones on screen', async () => {
    const blobs: Blob[] = [];
    const url = URL as unknown as { createObjectURL: (b: Blob) => string; revokeObjectURL: (u: string) => void };
    url.createObjectURL = (b: Blob) => {
      blobs.push(b);
      return 'blob:sellers';
    };
    url.revokeObjectURL = () => {};
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await render();
    const chip = Array.from(document.body.querySelectorAll('[aria-label="Lists"] button')).find((b) =>
      b.textContent?.startsWith('Absentee owner')
    ) as HTMLButtonElement;
    await act(async () => chip.click());
    await flush();
    exportPage.mockClear();
    await act(async () =>
      Array.from(document.body.querySelectorAll('button'))
        .find((b) => b.textContent === 'Export CSV')!
        .click()
    );
    await flush();
    expect(exportPage.mock.calls.map(([a]) => a)).toEqual([
      { lists: ['absentee'], minLists: 1, cursor: null, county: 'Midland' },
      { lists: ['absentee'], minLists: 1, cursor: 'c1', county: 'Midland' },
    ]);
    expect(click).toHaveBeenCalledTimes(1);
    expect(blobs).toHaveLength(1);
    expect(document.body.textContent).toContain('Exported 2 homes.');
    click.mockRestore();
  });

  it('the Sellers tab switches to Odessa', async () => {
    await render();
    sellersQuery.mockResolvedValueOnce({ ...result, total: 123, stacked: 7 });
    const odessa = Array.from(document.body.querySelectorAll('[aria-label="County"] button')).find(
      (b) => b.textContent === 'Odessa (Ector)'
    ) as HTMLButtonElement;
    await act(async () => odessa.click());
    await flush();
    expect(sellersQuery).toHaveBeenLastCalledWith({ lists: [], minLists: 1, limit: 200, county: 'Ector' });
    expect(odessa.getAttribute('aria-pressed')).toBe('true');
    expect(document.body.querySelector('[data-testid="sellers-status"]')!.textContent).toBe('123 homes on a list, 7 on 2 or more');
    await act(async () => odessa.click());
    expect(document.body.querySelector('[data-testid="sellers"]')).not.toBeNull();
  });

  it('keeps the latest combined selection if a previous result arrives late and can reset it', async () => {
    await render();
    const chips = document.querySelectorAll<HTMLButtonElement>('[aria-label="Lists"] button');
    let finish!: () => void;
    sellersQuery.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ...result, homes: [] });
        })
    );
    await act(async () => chips[0].click());
    await act(async () => chips[1].click());
    expect(sellersQuery).toHaveBeenLastCalledWith({ lists: ['serious_violation', 'out_of_state'], minLists: 1, limit: 200, county: 'Midland' });
    await act(async () => finish());
    expect(document.body.textContent).toContain('807 W Weatherford Av');
    await act(async () =>
      Array.from(document.querySelectorAll('button'))
        .find((b) => b.textContent === 'Clear filters')!
        .click()
    );
    expect(sellersQuery).toHaveBeenLastCalledWith({ lists: [], minLists: 1, limit: 200, county: 'Midland' });
  });
});
