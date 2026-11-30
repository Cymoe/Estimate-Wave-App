import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { LeadConversation, type LeadConversationData } from '../LeadConversation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base: LeadConversationData = {
  status: 'active',
  state: 'Assistant is talking to them',
  paused: false,
  answering: true,
  inOurArea: true,
  canText: true,
  canEmail: true,
  timezone: 'America/Chicago',
  messages: [
    { id: 'm1', direction: 'out', channel: 'sms', body: 'Hi Dana, what would you like painted?', at: '2026-11-09T16:02:00.000Z', by: 'agent' },
    { id: 'm2', direction: 'in', channel: 'sms', body: 'My kitchen cabinets', at: '2026-11-09T16:10:00.000Z', by: 'homeowner' },
    { id: 'm3', direction: 'out', channel: 'email', body: 'Maria here, I can come by Thursday.', at: '2026-11-09T17:00:00.000Z', by: 'person', byName: 'Maria' },
  ],
};
let data: LeadConversationData | null | undefined;
let asked: string | undefined;
const setPaused = jest.fn<Promise<null>, unknown[]>(async () => null);
const send = jest.fn<Promise<{ sent: boolean; scheduledFor?: string }>, unknown[]>(async () => ({ sent: true }));

jest.mock('../../../lib/live', () => ({
  useLeadConversation: (id: string) => {
    asked = id;
    return data;
  },
}));
jest.mock('../../../lib/api', () => ({
  leadAssistantAPI: {
    setPaused: (...args: unknown[]) => setPaused(...args),
    send: (...args: unknown[]) => send(...args),
  },
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<LeadConversation intakeLeadId="lead1" name="Dana Reyes" />));
};
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
};
const button = (text: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
const type = async (el: Element, value: string) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};

beforeEach(() => {
  data = { ...base };
  asked = undefined;
  setPaused.mockClear();
  send.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('LeadConversation', () => {
  it('shows nothing for a lead the assistant never wrote to', async () => {
    data = null;
    await render();
    expect(asked).toBe('lead1');
    expect(container.innerHTML).toBe('');
  });

  it('renders the conversation: who said what, how and when, and where it stands', async () => {
    await render();
    expect(container.querySelector('[data-testid="lead-conversation-state"]')!.textContent).toBe('Assistant is talking to them');
    const lines = Array.from(container.querySelectorAll('[aria-label="Conversation"] li')).map((li) => li.textContent);
    expect(lines).toEqual([
      'Hi Dana, what would you like painted?Assistant · by text · Nov 9, 10:02 AM',
      'My kitchen cabinetsDana Reyes · by text · Nov 9, 10:10 AM',
      'Maria here, I can come by Thursday.Maria · by email · Nov 9, 11:00 AM',
    ]);
    // No inside words on the screen.
    expect(container.textContent).not.toMatch(/thread|A2P|opt-out|token/i);
  });

  it('says each state in plain words', async () => {
    data = { ...base, status: 'handed_off', state: 'Handed to you: asked for a price', answering: false };
    await render();
    expect(container.textContent).toContain('Handed to you: asked for a price');
    expect(button('Resume assistant')).toBeDefined();
    expect(button('Pause assistant')).toBeUndefined();
  });

  it('a message that did not go is marked with why', async () => {
    data = { ...base, messages: [{ id: 'm9', direction: 'out', channel: 'sms', body: 'Hi', at: '2026-11-09T16:02:00.000Z', by: 'agent', error: 'Twilio 400' }] };
    await render();
    expect(container.textContent).toContain('not sent: Twilio 400');
  });

  it('Pause and Resume call the assistant for this lead', async () => {
    await render();
    await click(button('Pause assistant'));
    expect(setPaused).toHaveBeenCalledWith('lead1', true);
    await act(async () => root.unmount());
    data = { ...base, paused: true, answering: false, state: 'Assistant paused: you have this one' };
    await render();
    await click(button('Resume assistant'));
    expect(setPaused).toHaveBeenLastCalledWith('lead1', false);
  });

  it('sends your own message by text, or by email when picked, and clears the box', async () => {
    await render();
    const box = container.querySelector('[aria-label="Your message"]') as HTMLTextAreaElement;
    expect((button('Send text') as HTMLButtonElement).disabled).toBe(true);
    await type(box, 'Hi Dana, Myles here.');
    await click(button('Send text'));
    expect(send).toHaveBeenCalledWith('lead1', 'Hi Dana, Myles here.', 'sms');
    expect(box.value).toBe('');
    expect(container.querySelector('[role="status"]')!.textContent).toBe('Sent.');

    await type(container.querySelector('[aria-label="Send by"]')!, 'email');
    await type(box, 'My direct line is on the card.');
    await click(button('Send email'));
    expect(send).toHaveBeenLastCalledWith('lead1', 'My direct line is on the card.', 'email');
  });

  it('a message written at night says when it will go; a refused one says why and keeps the words', async () => {
    send.mockResolvedValueOnce({ sent: false, scheduledFor: '2026-11-10T14:00:00.000Z' });
    await render();
    const box = container.querySelector('[aria-label="Your message"]') as HTMLTextAreaElement;
    await type(box, 'Call me tomorrow');
    await click(button('Send text'));
    expect(container.querySelector('[role="status"]')!.textContent).toBe("It's outside 8am to 8pm, so this goes out at Nov 10, 8:00 AM.");
    send.mockRejectedValueOnce(new Error('Not sent. They asked us to stop: nothing can be sent to them that way.'));
    await type(box, 'Are you there?');
    await click(button('Send text'));
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('They asked us to stop');
    expect(box.value).toBe('Are you there?');
  });

  it('someone who asked us to stop has no box and no buttons; with only email there is no choice of how', async () => {
    data = { ...base, status: 'opted_out', state: 'They asked us to stop. Nothing more will be sent.', answering: false, canText: false, canEmail: false };
    await render();
    expect(container.textContent).toContain('They asked us to stop.');
    expect(container.querySelector('[aria-label="Your message"]')).toBeNull();
    expect(container.querySelectorAll('button').length).toBe(0);
    await act(async () => root.unmount());
    data = { ...base, canText: false };
    await render();
    expect(container.querySelector('[aria-label="Send by"]')).toBeNull();
    expect(button('Send email')).toBeDefined();
  });
});
