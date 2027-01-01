import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LandLetter, SellerLetter } from '../LandLetter';
import { LetterSheet } from '../LetterSheet';
import { propertyWords } from '../sellerLetter';
import type { OutreachContact } from '../../../lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Somebody outside Webb Leads: only the PDF.
jest.mock('../../../lib/api', () => ({ letterMailAPI: { status: () => Promise.resolve({ allowed: false, connected: false, orders: [] }) } }));
const mockText = jest.fn();
const mockSave = jest.fn();
const mockPage = jest.fn();
jest.mock('jspdf', () => ({
  jsPDF: class {
    setFont() { return this; }
    setFontSize() { return this; }
    splitTextToSize(text: string) { return text.split('\n'); }
    text = mockText;
    save = mockSave;
    addPage = mockPage;
  },
}));

const parcel = {
  owner: 'Lone Oak LLC', mailing: { address: 'PO BOX 4', city: 'DALLAS', state: 'TX', zip: '75201-1243' },
  cadId: 'R000001', address: 'Lot 3', acres: 5.125, sender: 'Taylor', phone: '432-555-0100',
};
const copy = jest.fn();
const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
let root: Root;
beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  if (original) Object.defineProperty(navigator, 'clipboard', original);
  else Reflect.deleteProperty(navigator, 'clipboard');
  localStorage.clear();
  jest.clearAllMocks();
});
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label)!;
const click = (label: string) => act(async () => button(label).click());

test('a folded draft uses the tax address, exact tract and supplied sender, and copies edited text only on request', async () => {
  act(() => root.render(<LandLetter {...parcel} />));
  expect(document.querySelector('details')!.open).toBe(false);
  act(() => document.querySelector('summary')!.click());
  expect(document.querySelector('details')!.open).toBe(true);
  const body = document.querySelectorAll('textarea')[1];
  expect(body.value).toContain('Midland County');
  expect(body.value).toContain('Lot 3 · Midland CAD R000001, 5.125 acres on record');
  expect(copy).not.toHaveBeenCalled();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(body, 'Would you consider selling Lot 3?');
    body.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Copy letter');
  expect(copy).toHaveBeenCalledWith(expect.stringContaining(
    'Lone Oak LLC\nPO Box 4\nDallas, TX 75201-1243\n\nWould you consider selling Lot 3?\nTaylor\n432-555-0100',
  ));
  expect(mockSave).not.toHaveBeenCalled();
  act(() => root.render(<LandLetter {...parcel} cadId="R000002" address="Lot 8" owner="New Owner" />));
  expect(document.querySelector('details')!.open).toBe(false);
  expect(document.querySelectorAll('textarea')[1].value).toContain('Lot 8');
  expect(document.querySelectorAll('textarea')[1].value).not.toContain('Lot 3');
});

test('identifies the whole tract while asking only about the recipient’s interest', () => {
  act(() => root.render(<LandLetter {...parcel} acres={4} tractAcres={8} />));
  const body = document.querySelectorAll('textarea')[1].value;
  expect(body).toContain('selling your interest in this property');
  expect(body).toContain('Midland CAD R000001, 8 acres in total');
  expect(body).not.toContain('4 acres on record');
});

test('warns about missing tax address and requires callback details without inventing a sender', async () => {
  act(() => root.render(<LandLetter {...parcel} mailing={{}} sender={undefined} phone={undefined} />));
  expect(document.body.textContent).toContain('incomplete mailing address');
  await click('Copy letter');
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('callback number');
  expect(copy).not.toHaveBeenCalled();
});

test('offers PDF output on clipboard failure and renders untrusted fields as plain text', async () => {
  copy.mockRejectedValueOnce(new Error('Clipboard denied'));
  const name = '<img src=x onerror=alert(1)>';
  act(() => root.render(<LandLetter {...parcel} owner={name} cadId="R/001" />));
  await click('Copy letter');
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('clipboard');
  await click('Download PDF');
  expect(document.querySelector('img')).toBeNull();
  expect(mockText.mock.calls[0][0]).toContain(name);
  expect(mockSave).toHaveBeenCalledWith('Midland-R001-letter.pdf');
});

const mailing = { address: '9 ELM ST', city: 'MIDLAND', state: 'TX', zip: '79701' };
const seller = (id: string, name: string, over: Record<string, unknown> = {}) =>
  ({ id, name, kinds: ['wholesale'], mailing, property: { parcelId: id, address: '100 MAIN ST', useCode: 'A1' }, status: 'new', why: '100 Main St: Tax-delinquent, owes $900', ...over }) as unknown as OutreachContact;
const type = (el: Element, value: string) =>
  act(() => {
    const kind = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(kind.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const box = (label: string) => Array.from(document.querySelectorAll('label')).find((l) => l.textContent!.startsWith(label))!.querySelector('input, textarea')!;

test('a seller letter greets a person, fills in the name and number, and never says why they were picked', async () => {
  act(() => root.render(<SellerLetter owner={seller('r1', 'SMITH JOHN')} city="Midland" buying="house" sender="Jo Webb" />));
  type(box('Callback number'), '432-555-0100');
  await click('Copy letter');
  const text = copy.mock.calls[0][0] as string;
  expect(text).toContain('9 Elm St\nMidland, TX 79701\n\nHello John,\n\nMy name is Jo Webb, and I buy houses here in Midland.');
  expect(text).toContain('Call or text me at 432-555-0100 and mention your property at 100 Main St.');
  expect(text).toMatch(/Thank you,\nJo Webb\n432-555-0100\n\nI am a private buyer\./);
  expect(text).not.toMatch(/[{}]|tax|owe/i);
  act(() => root.render(<SellerLetter owner={seller('r2', 'GREEN SAM EST', { property: { parcelId: 'p', address: '0 PINE ST', useCode: 'C1' } })} city="Midland" buying="house" />));
  const body = document.querySelectorAll('textarea')[1].value;
  expect(body).toMatch(/^Hello,\n/);
  expect(document.body.textContent).toContain('looks like an estate');
  expect(body).toContain('I buy land here');
  expect(body).toContain('selling your property on Pine St.');
});

test('how a property is named: a street address, a lot with no number, a legal description', () => {
  expect(['5213 S COUNTY RD 1052', '0 ELM ST', 'COUNTY RD 135', 'BLK: 009 LOT: 004 EL MONTECITO ESTATES', undefined].map((a) => propertyWords(a, 'Midland'))).toEqual([
    'your property at 5213 S County Rd 1052', 'your property on Elm St', 'your property on County Rd 135', 'your property in Midland', 'your property in Midland',
  ]);
});

test('letters to everyone: written once, one page each, the wrong people left out, and the words kept for next time', async () => {
  const owners = [
    seller('a', 'SMITH JOHN'),
    seller('b', 'LOT CO LLC', { company: 'LOT CO LLC', property: { parcelId: 'b', address: '7 OAK ST', useCode: 'C1' } }),
    seller('c', 'GREEN SAM EST'),
    seller('d', 'MOVED MAX', { why: '8 Birch St: Tax-delinquent · Mail returned' }),
    seller('e', 'NO THANKS', { status: 'not_interested' }),
    seller('f', 'NO ZIP', { mailing: { address: '1 A ST' } }),
    seller('g', 'QUIT EMAIL', { email: { state: 'opted_out', at: '2026-12-01' } }),
  ];
  const sheet = () => <LetterSheet organizationId="o1" listId="l1" owners={owners} buying="house" cityFor={() => 'Midland'} notLoaded={188} sender="Jo Webb" onClose={jest.fn()} />;
  await act(async () => root.render(sheet()));
  expect(document.body.textContent).toContain('2 letters, one PDF');
  expect(document.body.textContent).toContain('188 more on this list');
  for (const why of ['may have passed away', 'mail came back', 'not interested', 'incomplete mailing', 'asked not to be written to']) expect(document.body.textContent).toContain(why);
  await click('Download 2 letters');
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('return address');
  expect(mockSave).not.toHaveBeenCalled();
  type(box('Callback number'), '432-555-0100');
  type(box('Company and return address'), 'Webb Land\nPO Box 1\nMidland, TX 79702');
  type(box('Letter to house owners'), 'Hi {name}, {oops}');
  await click('Download 2 letters');
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('{oops}');
  type(box('Letter to house owners'), 'Hi {name}, would you sell {property}? {me}');
  expect(document.querySelector('[data-testid="first-letter"]')!.textContent).toContain('Hi John, would you sell your property at 100 Main St? Jo Webb');
  await click('Download 2 letters');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  const pages = mockText.mock.calls.map((c) => c[0].join('\n'));
  expect(pages).toHaveLength(2);
  expect(mockPage).toHaveBeenCalledTimes(1);
  expect(pages[0]).toMatch(/^Webb Land\nPO Box 1/);
  expect(pages[1]).toContain('Hello,\n\nMy name is Jo Webb, and I buy land here');
  expect(pages.join()).not.toMatch(/[{}]|tax|owes/i);
  expect(mockSave).toHaveBeenCalledWith('Letters-2.pdf');
  await act(async () => root.render(<div />));
  await act(async () => root.render(sheet()));
  expect((box('Letter to house owners') as HTMLTextAreaElement).value).toBe('Hi {name}, would you sell {property}? {me}');
});
