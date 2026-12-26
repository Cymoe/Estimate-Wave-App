import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { TextSheet } from '../TextSheet';
import { ownerTextsAPI } from '../../../lib/api';
import { TEXT_BODY } from '../../../../convex/lib/ownerText';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../lib/api', () => ({
  ownerTextsAPI: { status: jest.fn(), saveTemplate: jest.fn(), next: jest.fn(), check: jest.fn(), sent: jest.fn(), undoSent: jest.fn(), stop: jest.fn() },
}));
const api = ownerTextsAPI as jest.Mocked<typeof ownerTextsAPI>;
const status = (over = {}) => ({ template: { sender: 'Sam', body: TEXT_BODY }, saved: true, sentToday: 3, perDay: 50, recent: [], ...over });
const jane = { contactId: 'c1', name: 'Cole Jane', first: 'Jane', address: '3 Oak St', phone: '4325550100', notes: [] };
const estate = { contactId: 'c2', name: 'Roe Estate', first: '', phone: '4325550101', notes: ['On the Do Not Call list', 'Already in Leads'] };

let root: Root;
const show = async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<TextSheet open organizationId="o1" contactIds={['c1', 'c2', 'c3']} onClose={() => {}} />));
};
const id = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label);
const tap = (el: HTMLElement | null | undefined) => act(async () => el!.click());
const type = (el: HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
// jsdom can't open Messages.
document.addEventListener('click', (e) => (e.target as HTMLElement).closest('a') && e.preventDefault());
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

beforeEach(() => {
  jest.resetAllMocks();
  localStorage.clear();
  api.status.mockResolvedValue(status());
  api.next.mockResolvedValue({ owners: [jane, estate], leftOut: { stopped: 0, skipped: 0 } });
  api.check.mockResolvedValue({});
  api.sent.mockResolvedValue('t1');
  api.stop.mockResolvedValue({ name: 'Cole Jane' });
});

it('goes one owner at a time: open the text, say it was sent, the next comes up', async () => {
  await show();
  const link = id('open-text')!;
  expect(decodeURIComponent(link.getAttribute('href')!)).toBe(`sms:4325550100?&body=${id('text-body')!.textContent}`);
  expect(id('text-body')!.textContent).toContain("Hi Jane, this is Sam. I'm a local buyer. Would you consider selling 3 Oak St?");
  // No answer to give before the text was opened.
  expect(button('Sent')).toBeUndefined();
  await tap(link);
  await tap(button('Sent'));
  expect(api.sent).toHaveBeenCalledWith('o1', 'c1', '4325550100');
  expect(localStorage.length).toBe(0);
  expect(id('text-body')!.textContent).toMatch(/^Hi, this is Sam\..*selling your property\?/);
  // What to know about them is shown, and it's still theirs to send or skip.
  expect(id('text-notes')!.textContent).toBe('On the Do Not Call list · Already in Leads');
  expect(id('open-text')).not.toBeNull();
  // Undo goes back to the owner it was about, whoever was skipped since.
  await tap(button('Next'));
  expect(id('text-done')!.textContent).toBe("That's everyone on this list.");
  await tap(button('Undo'));
  expect(id('text-body')!.textContent).toContain('Hi Jane');
  expect(api.undoSent).toHaveBeenCalledWith('o1', 't1');
});

it('asks about the open text again when the phone dropped the page', async () => {
  api.next.mockResolvedValue({ owners: [estate, jane], leftOut: { stopped: 0, skipped: 0 } });
  localStorage.setItem('owner-text-opened:o1', jane.contactId);
  await show();
  expect(document.body.textContent).toContain('Did you send it?');
  expect(id('text-body')!.textContent).toContain('Hi Jane');
});

it('offers no text when one may not go now', async () => {
  api.check.mockResolvedValue({ blocked: 'You can text 9am to 9pm, Central time.' });
  await show();
  expect(id('text-blocked')!.textContent).toContain('9am to 9pm');
  expect(id('open-text')).toBeNull();
});

it('has the message checked first, and only a fair one can start', async () => {
  api.status.mockResolvedValue(status({ saved: false }));
  await show();
  const box = document.querySelector('textarea')!;
  await type(box, 'Hi {name}, {me} here');
  expect(button('Save and start')!.disabled).toBe(true);
  await type(box, TEXT_BODY);
  await tap(button('Save and start'));
  expect(id('open-text')).not.toBeNull();
  expect(api.saveTemplate).toHaveBeenCalledWith('o1', { sender: 'Sam', body: TEXT_BODY });
});

it('stops someone, right away or when they write back later', async () => {
  api.status.mockResolvedValue(status({ recent: [{ phone: '4325550100', name: 'Cole Jane', at: '2026-12-08T18:00:00Z' }] }));
  await show();
  await tap(id('open-text'));
  await tap(button('Sent, and they asked me to stop'));
  expect(api.sent).toHaveBeenCalledTimes(1);
  expect(api.stop).toHaveBeenLastCalledWith('o1', '4325550100');
  await tap(button('Someone said stop'));
  await tap(button('Cole Jane said stop'));
  expect(document.body.textContent).toContain("Cole Jane won't be texted or called again.");
  expect(api.stop).toHaveBeenCalledTimes(2);
});

it('counts everyone: no mobile, a shared number and the ones already texted, who come last', async () => {
  api.next.mockResolvedValue({
    owners: [
      { ...jane, texted: '2026-12-08T18:00:00Z' },
      { contactId: 'c3', name: 'No Phone', first: '', phone: '', notes: ['No mobile number found'] },
      estate,
      { ...estate, contactId: 'c4', name: 'Roe Heir', notes: [] },
    ],
    leftOut: { stopped: 0, skipped: 0 },
  });
  await show();
  expect(id('text-place')!.textContent).toContain('1 of 4');
  expect(id('text-notes')!.textContent).toBe('No mobile number found');
  expect(id('text-body')).toBeNull();
  expect(button('Open text')).toBeUndefined();
  await tap(button('Next'));
  await tap(button('Next'));
  expect(id('text-notes')!.textContent).toBe('Same number as Roe Estate');
  await tap(button('Next'));
  expect(id('text-place')!.textContent).toContain('4 of 4');
  expect(id('text-notes')!.textContent).toBe('Texted Dec 8');
  expect(id('open-text')).not.toBeNull();
  expect(document.body.textContent).not.toMatch(/left out|skip/i);
});

it('flips through everyone, back and forth, without marking anyone', async () => {
  await show();
  expect(button('Back')!.disabled).toBe(true);
  await tap(button('Next'));
  expect(id('text-place')!.textContent).toContain('2 of 2');
  await tap(button('Next'));
  expect(id('text-done')).not.toBeNull();
  await tap(button('Back'));
  expect(id('text-place')!.textContent).toContain('2 of 2');
  await tap(button('Back'));
  expect(id('text-body')!.textContent).toContain('Hi Jane');
  expect(id('open-text')).not.toBeNull();
  expect(api.sent).not.toHaveBeenCalled();
});
