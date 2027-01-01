import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LetterSheet } from '../LetterSheet';
import type { OutreachContact } from '../../../lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mockMail = { status: jest.fn(), mailed: jest.fn(), styles: jest.fn(), quote: jest.fn(), order: jest.fn(), refresh: jest.fn(), cancel: jest.fn() };
jest.mock('../../../lib/api', () => ({ get letterMailAPI() { return mockMail; } }));

const owners = Array.from({ length: 30 }, (_, i) => ({
  id: `r${i}`, name: `SMITH JOHN ${i}`, kinds: ['wholesale'], status: 'new', why: 'Behind on taxes',
  mailing: { address: `${i + 1} ELM ST`, city: 'MIDLAND', state: 'TX', zip: '79701' }, property: { parcelId: `p${i}`, address: '100 MAIN ST', useCode: 'A1' },
})) as unknown as OutreachContact[];
const quote = { contactIds: owners.slice(0, 25).map((o) => o.id), cents: 6400, balanceCents: 10_000, covered: true, test: false, previews: ['https://img.example/one.png'], skipped: [] };
const order = { id: 'x1', at: '2027-01-04T18:00:00Z', count: 25, cents: 6400, state: 'placed', status: 'reviewing', problems: 0 };

let root: Root;
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  localStorage.setItem('sellerLetter:o1', JSON.stringify({ from: 'Jo Webb', phone: '432-555-0100', back: 'Sample Land Co\n1 Main St\nMidland, TX 79701' }));
  mockMail.status.mockResolvedValue({ allowed: true, connected: true, orders: [] });
  mockMail.mailed.mockResolvedValue([]);
  mockMail.styles.mockResolvedValue([{ id: 4, name: 'Foxy Lady', sample: 'https://img.example/4.png' }, { id: 7, name: 'Shopping List', sample: '' }]);
  mockMail.quote.mockResolvedValue(quote);
  mockMail.order.mockResolvedValue({ mailed: 25, test: false });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  jest.resetAllMocks();
});
const open = () => act(async () => root.render(<LetterSheet organizationId="o1" listId="l1" owners={owners} buying="house" cityFor={() => 'Midland'} sender="Jo Webb" onClose={jest.fn()} />));
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label);
const click = (label: string) => act(async () => button(label)!.click());
const type = (el: Element, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

test('shows the price and a picture for the first 25, and orders only on the second button', async () => {
  await open();
  await click('See preview and price');
  expect(mockMail.quote).toHaveBeenCalledWith('o1', expect.objectContaining({ listId: 'l1', limit: 25, style: 4, contactIds: owners.map((o) => o.id) }));
  expect(document.querySelector('[data-testid="letter-quote"] img')!.getAttribute('src')).toBe('https://img.example/one.png');
  expect(mockMail.order).not.toHaveBeenCalled();
  const mail = button('Mail 25 letters for $64.00')!;
  await act(async () => { mail.click(); mail.click(); });
  expect(mockMail.order).toHaveBeenCalledTimes(1);
  expect(mockMail.order).toHaveBeenCalledWith('o1', expect.objectContaining({ contactIds: quote.contactIds, cents: 6400, style: 4 }));
  expect(document.body.textContent).toContain('25 letters ordered');
  expect(button('Mail 25 letters for $64.00')).toBeUndefined();
});

test('changing the letter or the number takes the price away', async () => {
  await open();
  await click('See preview and price');
  await type(document.querySelector('textarea')!, 'Hello {name}, new words.');
  expect(button('Mail 25 letters for $64.00')).toBeUndefined();
  await click('See preview and price');
  await click('All 30');
  expect(button('Mail 25 letters for $64.00')).toBeUndefined();
  expect(mockMail.order).not.toHaveBeenCalled();
});

test('a short balance offers no way to order', async () => {
  mockMail.quote.mockResolvedValue({ ...quote, covered: false, balanceCents: 500 });
  await open();
  await click('See preview and price');
  expect(document.body.textContent).toContain('25 letters cost $64.00, and your Thanks.io account has $5.00');
  expect(button('Mail 25 letters for $64.00')).toBeUndefined();
});

test('owners already mailed are left out of the PDF too, and an order can be cancelled', async () => {
  mockMail.status.mockResolvedValue({ allowed: true, connected: true, orders: [order, { ...order, id: 'x2', status: 'printing', problems: 2 }] });
  mockMail.mailed.mockResolvedValue([{ owner: 'r0', why: 'already mailed on Jan 4' }]);
  mockMail.cancel.mockResolvedValue({ cancelled: true });
  await open();
  expect(button('Download 29 letters')).toBeDefined();
  expect(document.body.textContent).toContain('1 left out: already mailed on Jan 4');
  const rows = document.querySelectorAll('[data-testid="letter-orders"] li');
  expect(rows[1].textContent).toContain('Printing · 2 couldn’t be delivered');
  expect(rows[1].textContent).not.toContain('Cancel');
  await click('Cancel');
  expect(mockMail.cancel).not.toHaveBeenCalled();
  await click('Cancel them');
  expect(mockMail.cancel).toHaveBeenCalledWith('o1', 'x1');
});

test('with no key it says so; for others, or when it can’t be read, only the PDF is there', async () => {
  mockMail.status.mockResolvedValue({ allowed: true, connected: false, orders: [] });
  await open();
  expect(document.body.textContent).toContain('isn’t connected yet');
  expect(document.querySelector('[data-testid="mail-letters"]')).toBeNull();
  act(() => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement('div')));
  mockMail.status.mockRejectedValue(new Error('offline'));
  await open();
  expect(document.body.textContent).not.toContain('isn’t connected yet');
  expect(button('Download 30 letters')).toBeDefined();
});
