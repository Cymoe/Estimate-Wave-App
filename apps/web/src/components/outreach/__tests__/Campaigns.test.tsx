import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Campaigns } from '../Campaigns';
import { hold, newPlan, personalize, type Plan, type PlanInput } from '../campaignPlan';
import type { Thread } from '../Inbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const book = { id: 'offices', title: 'Office managers' };
const at = '2027-01-04T15:30:00Z';
const first: Thread = {
  id: 'first',
  name: 'Sample Towers',
  person: 'Lee',
  email: 'lee@example.test',
  revision: 0,
  truncated: false,
  plan: { state: 'review', title: 'Review the saved draft', reason: 'Nothing sent.' },
  events: [
    {
      id: 'existing',
      at,
      channel: 'email',
      status: 'Draft',
      direction: 'out',
      draft: true,
      subject: 'Existing subject',
      body: 'Preserve this email.',
    },
  ],
};
const second: Thread = {
  ...first,
  id: 'second',
  name: 'Sample Offices',
  person: 'Sam',
  email: 'sam@example.test',
  events: [],
  plan: { state: 'new', title: 'New contact', reason: 'Check first.' },
};
const replied: Thread = {
  ...first,
  plan: { state: 'review', title: 'Review the reply', reason: 'Make a personal reply.' },
  events: [{ id: 'inbound', channel: 'text', direction: 'in', at, body: 'Can we meet Thursday?', status: 'Received' }, ...first.events],
};

let host: HTMLDivElement;
let root: Root;
const onSave = jest.fn(async (p: PlanInput): Promise<Plan> => ({ ...p, id: p.id || 'plan', revision: p.revision + 1, updatedAt: at }));
const onOpen = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = (rows: Thread[] = [first, second], plans: Plan[] = [], hasMore = false) =>
  act(async () => {
    root.render(
      <Campaigns
        book={book}
        books={[book]}
        business="Example Services"
        sender="Morgan"
        rows={rows}
        overview={{ unmatched: [], more: false, capture: false, setup: { phone: 'connected', gmail: 'connected', canConnect: true } }}
        plans={plans}
        more={hasMore ? <span>Loading more…</span> : null}
        onList={jest.fn()}
        onSave={onSave}
        onOpen={onOpen}
      />,
    );
  });
const buttons = () => Array.from(host.querySelectorAll('button'));
const click = (name: string) =>
  act(async () => {
    const target = buttons().find(
      (b) => b.getAttribute('aria-label') === name || b.textContent?.trim().replace(/\s+/g, ' ').startsWith(name),
    );
    expect(target).toBeTruthy();
    target!.click();
  });
const checkbox = (name: string) => host.querySelector<HTMLInputElement>('input[aria-label="Include ' + name + '"]')!;
const typeValue = (input: HTMLTextAreaElement | HTMLInputElement, value: string) =>
  act(async () => {
    // React tracks the element instance's value, so use the native setter like a keyboard edit.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

test('blocked and paused contacts stay excluded even when selecting the whole audience', async () => {
  const held = (['paused', 'blocked'] as const).map((state) => ({ ...second, id: state, name: state, plan: { ...second.plan, state } }));
  await render([first, second, ...held]);
  await click('Clear');
  await click('Select eligible');
  for (const row of held) {
    expect(checkbox(row.name).disabled).toBe(true);
    expect(checkbox(row.name).checked).toBe(false);
  }
  await act(async () => checkbox(second.name).click());
  await click('Save draft');
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave.mock.calls[0][0].contactIds).toEqual([first.id]);
});

test('a reply holds an existing selection even with a later draft, without writing or contacting anyone', async () => {
  await render();
  await render([replied, second]);
  expect(host.textContent).toContain('Can we meet Thursday?');
  expect(host.textContent).toContain('Review the reply');
  await click('Save draft');
  expect(onSave).not.toHaveBeenCalled();
  await click('Remove from draft');
  expect(checkbox(first.name).disabled).toBe(true);
  await click('Save draft');
  expect(onSave.mock.calls[0][0].contactIds).toEqual([second.id]);
});

test('edits personalize the preview but only save the original template and references, leaving existing email intact', async () => {
  const snapshot = JSON.stringify(first);
  await render();
  await click('Saved email');
  expect(host.textContent).toContain('Existing subject');
  expect(host.textContent).toContain('Preserve this email.');
  await click('Day 3');
  await click('Edit step');
  const raw = 'Hello {{contact}}, is {{company}} accepting vendors? — {{sender}} at {{business}}';
  await typeValue(host.querySelector('textarea')!, raw);
  await click('Preview');
  expect(host.textContent).toContain('Hello Lee, is Sample Towers accepting vendors? — Morgan at Example Services');
  await act(async () =>
    buttons()
      .find((b) => b.textContent?.includes(second.name))!
      .click(),
  );
  expect(host.textContent).toContain('Hello Sam, is Sample Offices accepting vendors? — Morgan at Example Services');
  expect(onSave).not.toHaveBeenCalled();
  await click('Save draft');
  expect(onSave).toHaveBeenCalledTimes(1);
  const expected = newPlan([first, second], []);
  expected.steps[1].body = raw;
  expect(onSave.mock.calls[0][0]).toEqual(expected);
  expect(JSON.stringify(first)).toEqual(snapshot);
  expect(host.textContent).toContain('Nothing scheduled.');
  await click('Conversation');
  expect(onOpen).toHaveBeenCalledWith(second);
});

test('text steps have no send, scheduling or device links and cannot silently save invalid timing', async () => {
  await render();
  await click('Add step');
  await click('Add text');
  expect(host.textContent).toMatch(/opt-in/i);
  expect(host.textContent).toContain('Sending off');
  expect(host.querySelector('a[href], form')).toBeNull();
  expect(buttons().some((b) => /^(send|schedule|launch|approve|start campaign)/i.test(b.textContent?.trim() || ''))).toBe(false);
  const day = host.querySelector<HTMLInputElement>('input[aria-label="Day"]')!;
  await typeValue(day, '2');
  await click('Save draft');
  expect(onSave).not.toHaveBeenCalled();
  await typeValue(day, '5');
  await click('Save draft');
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave.mock.calls[0][0].steps[2]).toMatchObject({ channel: 'text', day: 5 });
});

test('missing contacts and newer revisions cannot be silently overwritten', async () => {
  const existing = { ...newPlan([first, second], []), id: 'old', revision: 2, updatedAt: at };
  await render([first], [existing]);
  await click('Save draft');
  expect(onSave).not.toHaveBeenCalled();
  await render([first, second], [{ ...existing, revision: 3 }]);
  await click('Save draft');
  expect(onSave).not.toHaveBeenCalled();
  await click('Open latest');
  await click('Save draft');
  expect(onSave.mock.calls[0][0]).toMatchObject({ id: 'old', revision: 3 });
});

test('a failed draft save preserves the work for a retry without treating the draft as scheduled', async () => {
  onSave.mockRejectedValueOnce(new Error('Simulated network failure'));
  await render();
  await click('Edit step');
  await typeValue(host.querySelector('textarea')!, 'Who coordinates vendor visits?');
  await click('Save draft');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not save');
  expect(host.querySelector('textarea')?.value).toBe('Who coordinates vendor visits?');
  await click('Save draft');
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(onSave.mock.calls[0][0]).toEqual(onSave.mock.calls[1][0]);
  expect(host.textContent).toContain('Nothing scheduled.');
});

test('new plans cap selection at 100, skip incomplete histories and render placeholders in saved names literally', () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...first, id: String(i) }));
  const incomplete = { ...first, truncated: true };
  expect(hold(incomplete)).toBeTruthy();
  expect(newPlan([replied, incomplete, ...rows], []).contactIds).toEqual(rows.slice(0, 100).map((r) => r.id));
  expect(personalize('{{contact}}', { ...first, person: undefined, name: '{{sender}}' }, 'Demo', 'Morgan')).toBe('{{sender}}');
});

test('removing a reply from a draft keeps selected contacts whose pages are still loading', async () => {
  const saved: Plan = { ...newPlan([first, second], []), id: 'previous', revision: 3, updatedAt: at };
  await render([replied], [saved], true);
  expect(host.textContent).toContain('still to load');
  expect(host.textContent).not.toContain('Remove missing contacts');
  await click('Remove from draft');
  await click('Save draft');
  expect(onSave).not.toHaveBeenCalled();
  await render([replied, second], [saved]);
  expect(checkbox(second.name).checked).toBe(true);
  await click('Save draft');
  expect(onSave.mock.calls[0][0].contactIds).toEqual([second.id]);
});
