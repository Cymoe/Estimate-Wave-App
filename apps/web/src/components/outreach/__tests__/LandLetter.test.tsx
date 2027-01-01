import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LandLetter, SellerLetter } from '../LandLetter';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mockText = jest.fn();
const mockSave = jest.fn();
jest.mock('jspdf', () => ({
  jsPDF: class {
    setFont() { return this; }
    setFontSize() { return this; }
    splitTextToSize(text: string) { return text.split('\n'); }
    text = mockText;
    save = mockSave;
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

test('a seller letter greets a person, fills in the name and number, and never says why they were picked', async () => {
  const mailing = { address: '9 ELM ST', city: 'MIDLAND', state: 'TX', zip: '79701' };
  const person = { id: 'r1', name: 'SMITH JOHN', kinds: ['wholesale'] };
  act(() => root.render(<SellerLetter owner={person} mailing={mailing} address="100 MAIN ST" city="Midland" buying="house" sender="Jo Webb" />));
  const number = document.querySelector('input[type="tel"]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(number, '432-555-0100');
    number.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Copy letter');
  const text = copy.mock.calls[0][0] as string;
  expect(text).toContain('9 Elm St\nMidland, TX 79701\n\nHello John,\n\nMy name is Jo Webb, and I buy houses here in Midland.');
  expect(text).toContain('Call or text me at 432-555-0100 and mention 100 Main St.');
  expect(text).toMatch(/Thank you,\nJo Webb\n432-555-0100\n\nI am a private buyer\./);
  expect(text).not.toMatch(/[{}]|tax|owe/i);
  act(() => root.render(<SellerLetter owner={{ id: 'r2', name: 'GREEN SAM EST', kinds: ['wholesale'] }} mailing={mailing} address="0 PINE ST" city="Midland" buying="land" />));
  const body = document.querySelectorAll('textarea')[1].value;
  expect(body).toMatch(/^Hello,\n/);
  expect(document.body.textContent).toContain('looks like an estate');
  expect(body).toContain('I buy land here');
  expect(body).not.toContain('repairs');
});
