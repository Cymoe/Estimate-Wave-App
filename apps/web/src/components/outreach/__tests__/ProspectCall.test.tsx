import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ContactCards, ContactSheet, ContactsTable } from '../ContactsTable';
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

test('table, card and drawer open the correct call record without dialing, opening another sheet or starting a lookup', async () => {
  const onCall = jest.fn();
  const other = show(row, onCall);
  expect(actions().every(b => b.getAttribute('aria-label') === 'Call / log call · Example Air')).toBe(true);
  expect(actions()).toHaveLength(3);
  expect(document.querySelector('thead')!.textContent).toContain('Who to ask for');
  expect(document.querySelector('thead')!.textContent).toContain('Call notes');
  expect(document.querySelector('thead')!.textContent).not.toContain('from lookups');
  expect(document.body.textContent?.match(/Saved Contact/g)).toHaveLength(3);
  expect(document.body.textContent?.match(/Left voicemail/g)).toHaveLength(3);
  expect(document.querySelector('a[href^="tel:"],a[href^="sms:"]')).toBeNull();
  for (const action of actions()) await act(async () => action.click());
  expect(onCall.mock.calls).toEqual([[row], [row], [row]]);
  expect(other).not.toHaveBeenCalled();
});

test.each(['wrong_number', 'do_not_call', 'not_interested'] as const)('only history is available for %s', prospectStatus => {
  show({ ...row, prospectStatus }, jest.fn());
  expect(actions().filter(b => b.textContent?.includes('Call history'))).toHaveLength(3);
  expect(document.querySelector('a[href^="tel:"],a[href^="sms:"]')).toBeNull();
  expect(document.body.textContent).not.toContain('Who handles renewals');
});

test('a flagged linked number stays protected even if another phone ranks first', () => {
  show({ ...row, phones: [{ ...phone, number: '4325550101' }, { ...phone, dnc: true }] }, jest.fn());
  expect(actions().filter(b => b.textContent?.includes('Call history'))).toHaveLength(3);
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
});

test('a missing call handler never creates an unprotected shortcut to a linked number', () => {
  show(row);
  expect(actions()).toHaveLength(0);
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
});
