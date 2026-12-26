import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ContactCards, ContactSheet, ContactsTable } from '../ContactsTable';
import { coverageOfRows } from '../liveMerge';
import type { OutreachContact } from '../../../lib/api';

jest.mock('../../../lib/api', () => ({ outreachAPI: {}, emailAPI: {} }));
jest.mock('../../../hooks/useMediaQuery', () => ({ useMediaQuery: () => false }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement('div'))); });
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});
const actions = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="prospect-call"]'));

const phone = { number: '4325550100', type: 'mobile' as const, source: 'csv' };
const row: OutreachContact = {
  id: 'row', key: 'business:' + phone.number, name: 'Example Air', company: 'Example Air',
  mailing: {}, properties: 0, totalValueCents: 0, why: '', kinds: ['custom'], listIds: [], status: 'new',
  phones: [phone], emails: [], signals: [], createdAt: '2026-01-01T00:00:00Z',
  enrichment: { person: { status: 'locked' }, email: { status: 'locked' }, phone: { status: 'found' }, research: { status: 'locked' } },
  prospectId: 'p1', prospectStatus: 'to_call', prospectLastOutcome: 'voicemail', prospectContactName: 'Saved Contact',
  prospectNotes: '01 · 2026-12-28. Ask for the manager. “Who handles renewals?”',
};
const count = { found: 0, total: 1, sources: 0 };
const coverage = { phone: count, person: count, email: count, research: count };

function show(contact: OutreachContact, onCall?: (r: OutreachContact) => void) {
  const other = jest.fn();
  const common = { rows: [contact], onOpen: other, onRetry: other, onCall };
  act(() => root.render(<MemoryRouter>
    <ContactsTable {...common} coverage={coverage} />
    <ContactCards {...common} onLead={other} onStatus={other} />
    <ContactSheet row={contact} onCall={onCall} onClose={other} onLead={other} onStatus={other}
      onEnrich={other} onAddFunds={other} unlockCents={100} researchCents={25} researchQuestion="" balanceCents={0} />
  </MemoryRouter>));
  return other;
}

test('the original table displays names and notes only in Decision maker and Research', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...row, id: String(i), name: `Company ${i}`, prospectId: `p${i}`, prospectContactName: undefined,
    prospectNotes: `01 · Start here. Ask for Avery ${i}, Owner. “Who handles renewals at site ${i}?” Check coverage.`,
  }));
  const counts = coverageOfRows(rows);
  const render = (items: OutreachContact[]) => act(() => root.render(
    <MemoryRouter><ContactsTable rows={items} coverage={counts} onOpen={jest.fn()} onRetry={jest.fn()} /></MemoryRouter>
  ));
  render(rows);
  const heads = () => Array.from(document.querySelectorAll('thead th'), th => th.textContent);
  expect(heads()).toEqual(['Name', 'Decision maker20 / 20 companies', 'Phone20 / 20', 'Email0 / 20', 'Research20 / 20',
    'Mailing address', 'Property', 'Value', 'Type', 'Signals']);
  const body = document.querySelectorAll<HTMLTableRowElement>('[data-testid="contact-row"]');
  expect(body).toHaveLength(20);
  body.forEach(({ cells }, i) => {
    expect(cells).toHaveLength(10);
    expect(cells[0].textContent).toBe(`Company ${i}`);
    expect(cells[1].firstChild?.textContent).toBe(`Avery ${i}`);
    expect(cells[1].lastChild?.textContent).toBe('Owner');
    expect(cells[4].textContent).toBe(`“Who handles renewals at site ${i}?” Check coverage.`);
    expect(cells[4].firstElementChild?.classList.contains('line-clamp-2')).toBe(true);
  });
  const full = heads();
  render(rows.slice(0, 1));
  expect(heads()).toEqual(full);
  expect(rows.every(r => r.enrichment.person.status === 'locked' && r.enrichment.research?.status === 'locked')).toBe(true);
});

test('only card and drawer open the correct call record without dialing, opening another sheet or starting a lookup', async () => {
  const onCall = jest.fn();
  const other = show(row, onCall);
  expect(actions().every(b => b.getAttribute('aria-label') === 'Call / log call · Example Air')).toBe(true);
  expect(actions()).toHaveLength(2);
  const table = document.querySelector('[data-testid="contacts-table"]')!;
  expect(table.querySelector('[data-testid="prospect-call"]')).toBeNull();
  expect(table.textContent).not.toMatch(/Left voicemail|2026-12-28|Call opener/);
  expect(document.querySelector('thead')!.textContent).toContain('Decision maker');
  expect(document.querySelector('thead')!.textContent).toContain('Research');
  expect(document.querySelector('thead')!.textContent).not.toContain('from lookups');
  expect(document.body.textContent?.match(/Saved Contact/g)).toHaveLength(3);
  expect(document.body.textContent?.match(/Left voicemail/g)).toHaveLength(2);
  expect(document.querySelector('a[href^="tel:"],a[href^="sms:"]')).toBeNull();
  for (const action of actions()) await act(async () => action.click());
  expect(onCall.mock.calls).toEqual([[row], [row]]);
  expect(other).not.toHaveBeenCalled();
});

test.each(['wrong_number', 'do_not_call', 'not_interested'] as const)('only history is available for %s', prospectStatus => {
  show({ ...row, prospectStatus }, jest.fn());
  expect(actions().filter(b => b.textContent?.includes('Call history'))).toHaveLength(2);
  expect(document.querySelector('a[href^="tel:"],a[href^="sms:"]')).toBeNull();
  expect(document.body.textContent).not.toContain('Who handles renewals');
});

test('a flagged linked number stays protected even if another phone ranks first', () => {
  show({ ...row, phones: [{ ...phone, number: '4325550101' }, { ...phone, dnc: true }] }, jest.fn());
  expect(actions().filter(b => b.textContent?.includes('Call history'))).toHaveLength(2);
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
});

test('a missing call handler never creates an unprotected shortcut to a linked number', () => {
  show(row);
  expect(actions()).toHaveLength(0);
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
});
