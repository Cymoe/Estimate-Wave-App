import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { EmailCampaign, MailboxInfo } from '../../../lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mailbox: MailboxInfo;
let campaign: EmailCampaign | null = null;
let pushCampaign: ((c: EmailCampaign) => void) | null = null;
const api = {
  check: jest.fn(async () => ({ count: 2, sample: 0, skipped: ['1 has no email yet: find phones & emails first'] })),
  start: jest.fn(async () => ({ campaignId: 'c1', count: 2, skipped: [], more: 0 })),
  edit: jest.fn(async () => null),
  removeOwner: jest.fn(async () => null),
  discard: jest.fn(async () => null),
  approve: jest.fn(async () => ({ count: 2, first: Date.parse('2026-11-10T20:10:00Z'), last: Date.parse('2026-11-10T20:14:00Z') })),
  connect: jest.fn(async () => 'https://accounts.google.com/o/oauth2/v2/auth?x=1'),
  disconnect: jest.fn(async () => null),
  sendTest: jest.fn(async () => null),
  setDailyCap: jest.fn(async () => null),
  setPaused: jest.fn(async () => null),
  template: jest.fn(async () => ({ subject: 'About {{property_address}}', body: 'Hi {{first_name}},\n\n{{opening_line}}\n\nJo', followUps: ['Nudge one', 'Nudge two'], saved: false, fillIns: ['first_name', 'property_address', 'opening_line'] })),
  saveTemplate: jest.fn(async () => null),
};
let toolStatus = { connected: false, tool: 'Smartlead', fillIns: ['first_name', 'property_address', 'opening_line'] };
const toolApi = {
  campaigns: jest.fn(async () => [{ id: 6, name: 'Shopping centers', status: 'ACTIVE' }, { id: 7, name: 'Offices', status: 'DRAFTED' }]),
  newCampaign: jest.fn(async () => ({ id: 77, name: 'Midland storage', mailboxes: 2 })),
  check: jest.fn(async () => ({ count: 2, sample: 0, skipped: [], left: [{ why: "1 hasn't had their address checked yet", count: 1, owners: [{ id: 'r3', name: 'Oak Plaza LLC', note: 'u@oak.com' }] }], unsure: 1 })),
  push: jest.fn(async () => ({ sent: 2, added: { uploaded: 1, already: 1, invalid: 0, blocked: 0, unsubscribed: 0, bounced: 0, limit: false }, skipped: [], more: 0 })),
};
const handApi = {
  check: jest.fn(async () => ({ count: 1, left: ['1 has an address not confirmed as working'], unchecked: 1, unconfirmed: null as { campaignId: number; count: number } | null })),
  campaigns: jest.fn(async () => [] as Array<{ id: number; name: string }>),
  create: jest.fn(async () => ({ id: 88, name: 'Apartments' })),
  handOver: jest.fn(async () => ({ sent: 1, refused: 0 })),
};
jest.mock('../../../lib/api', () => ({
  toolCampaignsAPI: {
    mailboxes: async () => [{ id: 1, email: 'jo@send.example', mine: true }, { id: 2, email: 'new@send.example', mine: false }],
    watchRamp: (_o: string, cb: (r: unknown) => void) => { cb({ mailboxes: [{ email: 'jo@send.example', perDay: 10, pending: false }], perDay: 10, held: false, next: { at: '2027-01-11T18:00:00Z', perDay: 15 }, top: 30 }); return () => {}; },
    check: (...a: unknown[]) => handApi.check(...(a as [])),
    campaigns: (...a: unknown[]) => handApi.campaigns(...(a as [])),
    create: (...a: unknown[]) => handApi.create(...(a as [])),
    handOver: (...a: unknown[]) => handApi.handOver(...(a as [])),
  },
  sendingToolAPI: {
    status: async () => toolStatus,
    campaigns: (...a: unknown[]) => toolApi.campaigns(...(a as [])),
    newCampaign: (...a: unknown[]) => toolApi.newCampaign(...(a as [])),
    check: (...a: unknown[]) => toolApi.check(...(a as [])),
    push: (...a: unknown[]) => toolApi.push(...(a as [])),
  },
  emailAPI: {
    savedImports: async () => [],
    previewImport: async () => ({ ready: [{name:'Shop',to:'shop@office.biz',subject:'Repair bid',body:'Hello'}], skipped:['duplicate'] }),
    saveImport: async () => ({campaignId:'c1',skipped:[]}),
    check: (...a: unknown[]) => api.check(...(a as [])),
    start: (...a: unknown[]) => api.start(...(a as [])),
    edit: (...a: unknown[]) => api.edit(...(a as [])),
    removeOwner: (...a: unknown[]) => api.removeOwner(...(a as [])),
    discard: (...a: unknown[]) => api.discard(...(a as [])),
    approve: (...a: unknown[]) => api.approve(...(a as [])),
    connect: (...a: unknown[]) => api.connect(...(a as [])),
    disconnect: (...a: unknown[]) => api.disconnect(...(a as [])),
    sendTest: (...a: unknown[]) => api.sendTest(...(a as [])),
    setPaused: (...a: unknown[]) => api.setPaused(...(a as [])),
    setDailyCap: (...a: unknown[]) => api.setDailyCap(...(a as [])),
    template: (...a: unknown[]) => api.template(...(a as [])),
    saveTemplate: (...a: unknown[]) => api.saveTemplate(...(a as [])),
    watchMailbox: (_o: string, cb: (m: MailboxInfo) => void) => {
      cb(mailbox);
      return () => {};
    },
    watchCampaign: (_o: string, _c: string, cb: (c: EmailCampaign) => void) => {
      pushCampaign = cb;
      if (campaign) cb(campaign);
      return () => {};
    },
  },
}));

import { CampaignImport } from '../CampaignImport';
import { EmailSheet } from '../EmailSheet';
import { EmailSetting } from '../../settings/EmailSetting';

const draft = (id: string, step: number, over: Record<string, unknown> = {}) => ({ id, step, subject: step ? 'Re: About 12 Midkiff Rd' : 'About 12 Midkiff Rd', body: `Body ${id}`, status: 'draft' as const, writing: false, ...over });
const owners = (writing = false): EmailCampaign['owners'] => [
  { contactId: 'r1', name: 'Robert Vance', company: 'Oak Plaza LLC', property: '12 Midkiff Rd', to: 'a@oakplaza.com', sample: false, replied: false, emails: [draft('e1', 0, { writing }), draft('e2', 1), draft('e3', 2)] },
  { contactId: 'r2', name: 'Dana Reyes', property: '9 Wall St', to: 'dana@x.com', sample: false, replied: false, emails: [draft('e4', 0)] },
];
const connected: MailboxInfo = { connected: { email: 'jo@gmail.com', dailyCap: 30, connectedAt: '2026-11-10T00:00:00Z' }, lost: null, setupMissing: [], postal: '1 Main St, Midland, TX', replies: true, today: 0 };

let root: Root;
let host: HTMLDivElement;
const flush = () => act(async () => {});
async function show(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(node));
  await flush();
}
const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement;

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  campaign = null;
  toolStatus = { ...toolStatus, connected: false };
  jest.clearAllMocks();
});

describe('emailing owners', () => {
  it('opens the saved research campaign directly without starting or approving one', async () => {
    mailbox = connected;
    await show(<CampaignImport researchCampaignId="c1" organizationId="o1" onScheduled={jest.fn()} />);
    await act(async () => button('Review research emails').click());
    expect(document.body.textContent).toContain('Saved drafts');
    expect(api.approve).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
  });
  it('previews a CSV and saves to review without approving', async () => {
    mailbox = connected;
    await show(<CampaignImport organizationId="o1" companyName="Demo" onScheduled={jest.fn()} />);
    await act(async () => button('Import campaign').click());
    const input = document.body.querySelector('input[type=file]')!;
    Object.defineProperty(input, 'files', {value:[{size:90,text:async ()=>'csv'}]});
    await act(async () => {input.dispatchEvent(new Event('change',{bubbles:true}));});
    expect(document.body.textContent).toContain('1 ready for review · 1 skipped');
    expect(document.body.textContent).toContain('Repair bid');
    await act(async () => button('Save drafts for review').click());
    expect(document.body.textContent).toContain('Saved drafts');
    expect(api.approve).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
  });
  it('keeps imported Gmail drafts when closed, even with a sending tool connected', async () => {
    mailbox = connected;
    toolStatus.connected = true;
    const close = jest.fn();
    await show(<EmailSheet open importedId="c1" organizationId="o1" contactIds={[]} returnTo="/outreach" onClose={close} onScheduled={jest.fn()} />);
    await act(async () => pushCampaign!({ id: 'c1', status: 'review', followUps: [], owners: owners(), writing: 0, mailbox: { email: 'jo@gmail.com', dailyCap: 30 }, postal: 'x', footer: 'f', schedule: null }));
    expect(document.body.textContent).toContain('Close to keep these drafts');
    await act(async () => (document.body.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
    expect(close).toHaveBeenCalled();
    expect(api.approve).not.toHaveBeenCalled();
    expect(api.discard).not.toHaveBeenCalled();
  });
  it('says who was left out and why, a tap away under each reason', async () => {
    mailbox = connected;
    api.check.mockResolvedValueOnce({
      count: 1,
      sample: 0,
      skipped: ['1 has no email yet: find phones & emails first', '2 have only an address that failed the check or belongs to someone else'],
      left: [
        { why: '1 has no email yet: find phones & emails first', count: 1, owners: [{ id: 'r2', name: 'City Of Midland' }] },
        {
          why: '2 have only an address that failed the check or belongs to someone else',
          count: 3,
          owners: [
            { id: 'r3', name: 'Garcia Maria', note: 'maria@x.com: belongs to someone else' },
            { id: 'r4', name: 'Oak Plaza LLC', note: 'info@oak.com: failed the check' },
          ],
        },
      ],
    } as never);
    await show(<EmailSheet open organizationId="o1" contactIds={['r1', 'r2', 'r3', 'r4']} returnTo="/outreach/l1?email=1" onClose={jest.fn()} onScheduled={jest.fn()} />);
    const groups = Array.from(document.body.querySelectorAll('[data-testid="left-out-group"]'));
    expect(groups.map((g) => g.firstElementChild!.firstElementChild!.textContent)).toEqual(['1 has no email yet: find phones & emails first', '2 have only an address that failed the check or belongs to someone else']);
    // Folded until asked.
    expect(document.body.querySelector('[data-testid="left-out-owners"]')).toBeNull();
    const show2 = groups[1].querySelector('button')!;
    expect(show2.getAttribute('aria-expanded')).toBe('false');
    await act(async () => show2.click());
    const names = groups[1].querySelector('[data-testid="left-out-owners"]')!;
    expect(Array.from(names.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Garcia Mariamaria@x.com: belongs to someone else', 'Oak Plaza LLCinfo@oak.com: failed the check', 'and 1 more']);
    expect(show2.textContent).toBe('Hide');
  });

  it('counts who can be emailed, writes drafts, shows them as they land, edits, and approves with the schedule said first', async () => {
    mailbox = connected;
    const scheduled = jest.fn();
    const close = jest.fn();
    await show(<EmailSheet open organizationId="o1" companyName="Webb Roofing" contactIds={['r1', 'r2', 'r3']} returnTo="/outreach/l1?email=1" onClose={close} onScheduled={scheduled} />);
    const sheet = document.body.querySelector('[data-testid="email-sheet"]')!;
    expect(sheet.textContent).toContain('Webb Roofing sends from jo@gmail.com');
    expect(sheet.textContent).toContain('2 owners can be emailed');
    expect(sheet.textContent).toContain('1 has no email yet: find phones & emails first');
    expect(api.check).toHaveBeenCalledWith('o1', ['r1', 'r2', 'r3']);
    // Follow-ups on by default; turned off, they're not written.
    const followUps = sheet.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(followUps.checked).toBe(true);
    await act(async () => followUps.click());
    // The AI can write each one instead of the template.
    await act(async () => button('AI writes each one').click());
    expect(sheet.querySelector('[data-testid="email-template"]')).toBeNull();
    await act(async () => button('Write 2 drafts').click());
    expect(api.saveTemplate).not.toHaveBeenCalled();
    expect(api.start).toHaveBeenCalledWith('o1', ['r1', 'r2', 'r3'], false, false);
    // The first draft is still being written: a placeholder, and Approve waits.
    await act(async () => pushCampaign!({ id: 'c1', status: 'drafting', followUps: [3, 7], owners: owners(true), writing: 1, mailbox: { email: 'jo@gmail.com', dailyCap: 30 }, postal: '1 Main St, Midland, TX', footer: 'Webb Roofing · 1 Main St, Midland, TX', schedule: null }));
    expect(sheet.textContent).toContain('Writing 1 of 2');
    expect((sheet.querySelector('[data-testid="approve-emails"]') as HTMLButtonElement).disabled).toBe(true);
    // Landed: each owner's email, editable, the footer as it will read, and the follow-ups folded.
    await act(async () =>
      pushCampaign!({ id: 'c1', status: 'review', followUps: [3, 7], owners: owners(), writing: 0, mailbox: { email: 'jo@gmail.com', dailyCap: 30 }, postal: '1 Main St, Midland, TX', footer: 'Webb Roofing · 1 Main St, Midland, TX', schedule: { first: Date.parse('2026-11-10T20:10:00Z'), last: Date.parse('2026-11-10T20:14:00Z'), days: 1 } }),
    );
    const cards = sheet.querySelectorAll('[data-testid="email-draft"]');
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('Robert Vance · Oak Plaza LLC');
    expect(cards[0].textContent).toContain('a@oakplaza.com · 12 Midkiff Rd');
    expect(cards[0].textContent).toContain('Webb Roofing · 1 Main St, Midland, TX · Unsubscribe');
    expect(cards[0].textContent).toContain('2 follow-ups');
    const subject = cards[0].querySelector('input[aria-label="Subject"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(subject, 'The roof at 12 Midkiff');
      subject.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => subject.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(api.edit).toHaveBeenCalledWith('o1', 'e1', { subject: 'The roof at 12 Midkiff' });
    // Taking an owner out.
    await act(async () => (cards[1].querySelector('button[aria-label="Take Dana Reyes out"]') as HTMLButtonElement).click());
    expect(api.removeOwner).toHaveBeenCalledWith('o1', 'c1', 'r2');
    // The schedule, then Approve.
    expect(sheet.querySelector('[data-testid="email-schedule"]')!.textContent).toBe('30 a day now from jo@gmail.com. Weekdays 8 to 5 Central. First Tue, Nov 10, 2:10 PM, last Tue, Nov 10, 2:14 PM, then the follow-ups.');
    await act(async () => button('Approve and send 2').click());
    expect(api.approve).toHaveBeenCalledWith('o1', 'c1');
    expect(scheduled).toHaveBeenCalledWith('2 emails are scheduled from jo@gmail.com: the first goes Tue, Nov 10, 2:10 PM, the last Tue, Nov 10, 2:14 PM.');
    expect(close).toHaveBeenCalled();
  });

  it('uses a land inquiry only for this batch and passes its saved list to the draft writer', async () => {
    mailbox = connected;
    await show(<EmailSheet open organizationId="o1" senderName="Jo Webb" listId="lots" isLand contactIds={['r1', 'r2']} returnTo="/outreach/lots?email=1" onClose={jest.fn()} onScheduled={jest.fn()} />);
    expect(button('Land inquiry').getAttribute('aria-checked')).toBe('true');
    expect(document.querySelectorAll('[role=radio]')).toHaveLength(3);
    await act(async () => button('Write 2 drafts').click());
    expect(api.saveTemplate).not.toHaveBeenCalled();
    expect(api.start).toHaveBeenCalledWith('o1', ['r1', 'r2'], true, true, expect.objectContaining({
      subject: 'Question about {{property_address}}',
      body: expect.stringContaining('land at {{property_address}}'),
    }), 'lots');
    await act(async () => button('AI writes each one').click());
    await act(async () => button('Write 2 drafts').click());
    expect(api.start).toHaveBeenLastCalledWith('o1', ['r1', 'r2'], true, false, undefined, 'lots');
  });

  it('a wholesale list opens on the email asking to buy, sent once, and leaves the company template alone', async () => {
    mailbox = connected;
    await show(<EmailSheet open organizationId="o1" senderName="Jo Webb" listId="tax" buying="house" contactIds={['r1', 'r2']} returnTo="/outreach/tax?email=1" onClose={jest.fn()} onScheduled={jest.fn()} />);
    expect(button('Ask to buy').getAttribute('aria-checked')).toBe('true');
    await act(async () => button('Write 2 drafts').click());
    expect(api.saveTemplate).not.toHaveBeenCalled();
    expect(api.start).toHaveBeenCalledWith('o1', ['r1', 'r2'], false, true, expect.objectContaining({
      subject: '{{property_address}}',
      body: expect.stringContaining('I buy houses here in {{city}}. Would you consider selling {{property_address}}?'),
    }), 'tax');
  });

  it('without Gmail: Connect comes first, and Approve says what is missing', async () => {
    mailbox = { ...connected, connected: null };
    const assign = jest.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } });
    await show(<EmailSheet open organizationId="o1" companyName="Webb Roofing" contactIds={['r1']} returnTo="/outreach?email=1" onClose={() => {}} onScheduled={() => {}} />);
    expect(document.body.textContent).toContain('Choose the Gmail sender for Webb Roofing');
    expect(document.body.querySelector('[data-testid="email-connect"]')!.textContent).toContain('it never reads your inbox');
    await act(async () => button('Connect Gmail').click());
    expect(api.connect).toHaveBeenCalledWith('o1', '/outreach?email=1');
    expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?x=1');
  });

  it('closing before approving throws the drafts away, after asking', async () => {
    mailbox = connected;
    campaign = null;
    const close = jest.fn();
    await show(<EmailSheet open organizationId="o1" contactIds={['r1', 'r2']} returnTo="/outreach?email=1" onClose={close} onScheduled={() => {}} />);
    await act(async () => button('Write 2 drafts').click());
    await act(async () => pushCampaign!({ id: 'c1', status: 'review', followUps: [3, 7], owners: owners(), writing: 0, mailbox: { email: 'jo@gmail.com', dailyCap: 30 }, postal: 'x', footer: 'f', schedule: null }));
    await act(async () => (document.body.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click());
    await new Promise((r) => setTimeout(r, 200));
    await flush();
    expect(document.body.textContent).toContain('Throw away these drafts?');
    await act(async () => button('Throw away').click());
    await flush();
    expect(api.discard).toHaveBeenCalledWith('o1', 'c1');
    expect(close).toHaveBeenCalled();
  });
});

describe('writing from your own template', () => {
  const setValue = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('shows the template with its fill-ins, saves what was changed, and drafts from it', async () => {
    mailbox = connected;
    await show(<EmailSheet open organizationId="o1" contactIds={['r1', 'r2']} returnTo="/outreach" onClose={jest.fn()} onScheduled={jest.fn()} />);
    const sheet = document.body.querySelector('[data-testid="email-sheet"]')!;
    const box = sheet.querySelector('[data-testid="email-template"]')!;
    // The template is the way in, with the starter emails to make your own.
    expect(button('Your template').getAttribute('aria-checked')).toBe('true');
    expect((box.querySelector('input[aria-label="Subject"]') as HTMLInputElement).value).toBe('About {{property_address}}');
    expect(Array.from(box.querySelectorAll('textarea')).map((t) => t.getAttribute('aria-label'))).toEqual(['Email', 'Follow-up, 3 days later', 'Follow-up, 7 days later']);
    expect(box.querySelector('[data-testid="fill-ins"]')!.textContent).toContain('Fill-ins: {{first_name}}, {{property_address}}, {{opening_line}}.');
    await setValue(box.querySelector('textarea[aria-label="Email"]') as HTMLTextAreaElement, 'Hi {{first_name}}, we paint.');
    await act(async () => button('Write 2 drafts').click());
    expect(api.saveTemplate).toHaveBeenCalledWith('o1', { subject: 'About {{property_address}}', body: 'Hi {{first_name}}, we paint.', followUps: ['Nudge one', 'Nudge two'] });
    expect(api.start).toHaveBeenCalledWith('o1', ['r1', 'r2'], true, true);
  });

  it('a saved template that was left alone is not saved again', async () => {
    mailbox = connected;
    api.template.mockResolvedValueOnce({ subject: 'Hello', body: 'Hi {{first_name}}', followUps: ['One', 'Two'], saved: true, fillIns: ['first_name'] });
    await show(<EmailSheet open organizationId="o1" contactIds={['r1']} returnTo="/outreach" onClose={jest.fn()} onScheduled={jest.fn()} />);
    await act(async () => button('Write 2 drafts').click());
    expect(api.saveTemplate).not.toHaveBeenCalled();
    expect(api.start).toHaveBeenCalledWith('o1', ['r1'], true, true);
  });

  it('a template the server refuses is said, and nothing is drafted', async () => {
    mailbox = connected;
    api.saveTemplate.mockRejectedValueOnce(new Error("{{frist_name}} isn't a fill-in. Use {{first_name}}"));
    await show(<EmailSheet open organizationId="o1" contactIds={['r1']} returnTo="/outreach" onClose={jest.fn()} onScheduled={jest.fn()} />);
    const sheet = document.body.querySelector('[data-testid="email-sheet"]')!;
    await act(async () => button('Write 2 drafts').click());
    await flush();
    expect(sheet.querySelector('[role="alert"]')!.textContent).toBe("{{frist_name}} isn't a fill-in. Use {{first_name}}");
    expect(api.start).not.toHaveBeenCalled();
  });
});

describe('the Email settings', () => {
  it('shows the warm-up allowance separately from the daily maximum and explains setbacks', async () => {
    mailbox = { ...connected, connected: { ...connected.connected!, warmup: { limit: 5, cleanDays: 0, issue: 'error' } } };
    await show(<EmailSetting organizationId="o1" />);
    expect(document.body.textContent).toContain("Today's limit is 5 of 30");
    expect(document.body.textContent).toContain('Next limit is 10');
    expect(document.body.textContent).toContain('Gmail reported a send error');
    expect((document.querySelector('input[type=number]') as HTMLInputElement).value).toBe('30');
  });

  it('sends a single test from the displayed mailbox and reports acceptance', async () => {
    mailbox = { ...connected, supportsTestEmail: true };
    await show(<EmailSetting organizationId="o1" />);
    const input = document.querySelector('#test-recipient') as HTMLInputElement;
    expect(button('Send Test Email').disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'test@example.org');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('Send Test Email').click());
    expect(api.sendTest).toHaveBeenCalledTimes(1);
    expect(api.sendTest).toHaveBeenCalledWith('o1', 'test@example.org', 'jo@gmail.com');
    expect(document.body.textContent).toContain('Gmail accepted the test');
  });

  it('connected: the address, the daily limit saved, Disconnect; the footer address shown', async () => {
    mailbox = connected;
    await show(<EmailSetting organizationId="o1" companyName="Webb Roofing" result="connected" />);
    const box = document.body.querySelector('[data-testid="email-setting"]')!;
    expect(box.textContent).toContain('Gmail connected. Emails from Outreach go out from it.');
    expect(box.textContent).toContain('Email for Webb Roofing');
    expect(box.textContent).toContain('Connected as jo@gmail.com');
    expect(box.textContent).toContain('replies come back to Outreach and go to Leads');
    expect(box.textContent).toContain('1 Main St, Midland, TX');
    const cap = box.querySelector('input[aria-label="Emails a day"]') as HTMLInputElement;
    expect(cap.value).toBe('30');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(cap, '20');
      cap.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('Save').click());
    expect(api.setDailyCap).toHaveBeenCalledWith('o1', 20);
    await act(async () => button('Disconnect').click());
    expect(api.disconnect).toHaveBeenCalledWith('o1');
  });

  it('not connected: Connect Gmail, the street address asked for, and what the server still needs', async () => {
    mailbox = { ...connected, connected: null, postal: null, setupMissing: ['MAILBOX_KEY'] };
    await show(<EmailSetting organizationId="o1" result="no_send" />);
    const box = document.body.querySelector('[data-testid="email-setting"]')!;
    expect(box.textContent).toContain('"Send email on your behalf" was left unchecked');
    expect((box.querySelector('[data-testid="connect-gmail"]') as HTMLButtonElement).disabled).toBe(true);
    expect(box.textContent).toContain("Email isn't switched on for Webb Leads yet (missing MAILBOX_KEY).");
    expect(box.textContent).toContain("Add your company's street address under General before sending");
  });
});

describe('sending owners to a campaign in the sending tool', () => {
  const type = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const pick = async (select: HTMLSelectElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  it('picks a campaign, says who is left out, and sends with the options chosen', async () => {
    mailbox = connected;
    toolStatus = { ...toolStatus, connected: true };
    const scheduled = jest.fn();
    const close = jest.fn();
    await show(<EmailSheet open organizationId="o1" contactIds={['r1', 'r2', 'r3']} returnTo="/outreach/l1?email=1" onClose={close} onScheduled={scheduled} />);
    await flush();
    await act(async () => button('Smartlead').click());
    await act(async () => button('One shared email').click());
    await flush();
    await flush();
    // The Gmail route isn't offered.
    expect(document.body.querySelector('[data-testid="email-sheet"]')).toBeNull();
    const sheet = document.body.querySelector('[data-testid="send-to-campaign"]')!;
    expect(sheet.querySelector('[data-testid="email-intro"]')!.textContent).toContain('2 owners can be sent');
    expect(sheet.querySelector('[data-testid="left-out"]')!.textContent).toContain("1 hasn't had their address checked yet");
    expect(sheet.querySelector('[data-testid="fill-ins"]')!.textContent).toBe('Fill-ins your emails can use: {{first_name}}, {{property_address}}, {{opening_line}}');
    const select = sheet.querySelector('[data-testid="tool-campaign"]') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['Shopping centers', 'Offices (draft)', 'New campaign…']);
    expect(select.value).toBe('6');

    // The unconfirmed addresses are a choice, off until taken.
    const boxes = Array.from(sheet.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
    await act(async () => boxes[1].click());
    await flush();
    expect(toolApi.check).toHaveBeenLastCalledWith('o1', ['r1', 'r2', 'r3'], true);

    await act(async () => button('Send 2 to campaign').click());
    await flush();
    expect(toolApi.push).toHaveBeenCalledWith('o1', ['r1', 'r2', 'r3'], { id: 6, name: 'Shopping centers' }, { includeUnsure: true, openingLines: true });
    expect(scheduled).toHaveBeenCalledWith('2 owners sent to "Shopping centers" in Smartlead. Emails go once the campaign is started there. Smartlead left out 1 it already had or had blocked.');
    expect(close).toHaveBeenCalled();
  });

  it('requires choosing a campaign for land and keeps the list when sending to it', async () => {
    mailbox = connected;
    toolStatus = { ...toolStatus, connected: true };
    await show(<EmailSheet open organizationId="o1" listId="lots" isLand contactIds={['r1', 'r2']} returnTo="/outreach/lots" onClose={jest.fn()} onScheduled={jest.fn()} />);
    await flush();
    await act(async () => button('Smartlead').click());
    await act(async () => button('One shared email').click());
    await flush();
    const select = document.querySelector('[data-testid="tool-campaign"]') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(button('Send 2 to campaign').disabled).toBe(true);
    await pick(select, 'new');
    await type(document.querySelector('[data-testid="new-campaign"] input')!, 'Midland vacant lots');
    await act(async () => button('Create').click());
    expect(toolApi.newCampaign).toHaveBeenCalledWith('o1', 'Midland vacant lots', { mailboxIds: [1], warm: false }, true);
    await act(async () => button('Send 2 to campaign').click());
    expect(toolApi.push).toHaveBeenCalledWith('o1', ['r1', 'r2'], expect.objectContaining({ id: 77 }), { includeUnsure: false, openingLines: false, listId: 'lots' });
  });

  it('a wholesale list makes a campaign that asks to buy, never the newest one by default', async () => {
    mailbox = connected;
    toolStatus = { ...toolStatus, connected: true };
    await show(<EmailSheet open organizationId="o1" listId="tax" buying="land" contactIds={['r1']} returnTo="/outreach/tax" onClose={jest.fn()} onScheduled={jest.fn()} />);
    await flush();
    await act(async () => button('Smartlead').click());
    await act(async () => button('One shared email').click());
    await flush();
    const select = document.querySelector('[data-testid="tool-campaign"]') as HTMLSelectElement;
    expect(select.value).toBe('');
    await pick(select, 'new');
    await type(document.querySelector('[data-testid="new-campaign"] input')!, 'Midland sellers');
    await act(async () => button('Create').click());
    expect(toolApi.newCampaign).toHaveBeenCalledWith('o1', 'Midland sellers', { mailboxIds: [1], warm: false }, false, 'land');
    expect(document.body.textContent).toContain('Created with one email asking to buy');
  });

  it('Settings says owners go out through the tool', async () => {
    mailbox = connected;
    toolStatus = { ...toolStatus, connected: true };
    await show(<EmailSetting organizationId="o1" />);
    await flush();
    expect(document.body.querySelector('[data-testid="tool-setting"]')!.textContent).toBe('Smartlead is connected too. When you email owners you can pick it instead of your Gmail.');
  });

  it('starts a new campaign with starter emails, then sends to it', async () => {
    mailbox = connected;
    toolStatus = { ...toolStatus, connected: true };
    const scheduled = jest.fn();
    await show(<EmailSheet open organizationId="o1" contactIds={['r1']} returnTo="/outreach" onClose={jest.fn()} onScheduled={scheduled} />);
    await flush();
    await act(async () => button('Smartlead').click());
    await act(async () => button('One shared email').click());
    await flush();
    await flush();
    const sheet = document.body.querySelector('[data-testid="send-to-campaign"]')!;
    const select = sheet.querySelector('[data-testid="tool-campaign"]') as HTMLSelectElement;
    await pick(select, 'new');
    expect(button('Send').disabled).toBe(true);
    const row = sheet.querySelector('[data-testid="new-campaign"]')!;
    expect(button('Create').disabled).toBe(true);
    await type(row.querySelector('input')!, 'Midland storage');
    await act(async () => button('Create').click());
    await flush();
    expect(toolApi.newCampaign).toHaveBeenCalledWith('o1', 'Midland storage', { mailboxIds: [1], warm: false });
    expect((sheet.querySelector('[data-testid="tool-campaign"]') as HTMLSelectElement).value).toBe('77');
    expect(sheet.querySelector('[role="status"]')!.textContent).toBe('Created with three starter emails and 2 mailboxes.');
    await act(async () => button('Send 2 to campaign').click());
    await flush();
    expect(toolApi.push).toHaveBeenCalledWith('o1', ['r1'], { id: 77, name: 'Midland storage' }, { includeUnsure: false, openingLines: true });
    expect(scheduled).toHaveBeenCalled();
  });

  const review = async (props: Partial<React.ComponentProps<typeof EmailSheet>> = {}) => {
    mailbox = connected;
    toolStatus = { ...toolStatus, connected: true };
    await show(<EmailSheet open importedId="c1" organizationId="o1" contactIds={[]} returnTo="/outreach" onClose={jest.fn()} onScheduled={jest.fn()} {...props} />);
    await flush();
    await act(async () => pushCampaign!({ id: 'c1', status: 'review', followUps: [], owners: owners(), writing: 0, mailbox: { email: 'jo@gmail.com', dailyCap: 30 }, postal: 'x', footer: 'f', schedule: null }));
    await flush();
  };

  it('emails read over here go to a new campaign, from the mailboxes picked', async () => {
    const scheduled = jest.fn();
    await review({ onScheduled: scheduled });
    await act(async () => button('Smartlead').click());
    await flush();
    expect(document.querySelector('[data-testid="ramp"]')!.textContent).toContain('About 10 emails a day');
    expect(document.querySelector('[data-testid="ramp"]')!.textContent).toContain('Goes to 15 a day on Monday, Jan 11 if few bounce');
    const send = () => document.querySelector('[data-testid="hand-over-send"]') as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    await type(document.querySelector('[aria-label="Campaign name"]')!, 'Apartments');
    expect(send().textContent).toBe('Approve and send 1 person to Smartlead');
    await act(async () => send().click());
    await flush();
    expect(handApi.create).toHaveBeenCalledWith('o1', 'c1', 'Apartments', { mailboxIds: [1], warm: false });
    expect(handApi.handOver).toHaveBeenCalledWith('o1', 'c1', 88, false);
    expect(scheduled).toHaveBeenCalledWith('1 person added to "Apartments" in Smartlead. If it isn’t running yet, start it there.');
    expect(api.approve).not.toHaveBeenCalled();
  });

  it('Gmail comes first, and an unanswered hand-over opens on trying it again', async () => {
    await review();
    expect(button('Your Gmail (free)').getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('[data-testid="approve-emails"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="hand-over"]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement('div')));
    handApi.check.mockResolvedValue({ count: 0, left: [], unchecked: 0, unconfirmed: { campaignId: 88, count: 2 } });
    await review();
    expect(document.body.textContent).toContain('hasn’t confirmed 2 people');
    await act(async () => button('Try again').click());
    expect(handApi.handOver).toHaveBeenLastCalledWith('o1', 'c1', 88, false);
  });

  it('new emails go from Gmail unless Smartlead is picked; follow-ups start off when replies can’t be seen', async () => {
    mailbox = { ...connected, replies: false };
    toolStatus = { ...toolStatus, connected: true };
    await show(<EmailSheet open organizationId="o1" contactIds={['r1']} returnTo="/outreach" onClose={jest.fn()} onScheduled={jest.fn()} />);
    await flush();
    await flush();
    const followUps = () => document.querySelector('[data-testid="email-intro"] input[type="checkbox"]') as HTMLInputElement;
    expect(button('Your Gmail (free)').getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).not.toContain('One shared email');
    expect(followUps().checked).toBe(false);
    expect(document.body.textContent).toContain('can’t see replies in your Gmail');
    // Smartlead tells the app about replies.
    await act(async () => button('Smartlead').click());
    expect(followUps().checked).toBe(true);
  });

  it('the pace, unchecked addresses and a pause are said before approving', async () => {
    toolStatus = { ...toolStatus, connected: false };
    mailbox = { ...connected, paused: true, connected: { ...connected.connected!, warmup: { limit: 5, cleanDays: 2 } } };
    const batch = { id: 'c1', status: 'review' as const, followUps: [], owners: owners().map((o, i) => ({ ...o, unchecked: i === 0 })), writing: 0, mailbox: { email: 'jo@gmail.com', dailyCap: 5 }, postal: 'x', footer: 'f', schedule: null };
    const open = async () => {
      await show(<EmailSheet open importedId="c1" organizationId="o1" contactIds={[]} returnTo="/outreach" onClose={jest.fn()} onScheduled={jest.fn()} />);
      await flush();
    };
    await open();
    await act(async () => pushCampaign!(batch));
    const approve = () => document.querySelector('[data-testid="approve-emails"]') as HTMLButtonElement;
    expect(approve().disabled).toBe(true);
    expect(approve().textContent).toBe('Sending is paused');
    expect(document.body.textContent).toContain('1 address isn’t confirmed as working');
    await act(async () => button('Resume sending').click());
    expect(api.setPaused).toHaveBeenCalledWith('o1', false);
    act(() => root.unmount());
    mailbox = { ...mailbox, paused: false };
    await open();
    await act(async () => pushCampaign!({ ...batch, schedule: { first: Date.parse('2026-11-10T20:10:00Z'), last: Date.parse('2026-11-10T20:14:00Z'), days: 1 } }));
    expect(document.querySelector('[data-testid="email-schedule"]')!.textContent).toBe('5 a day now from jo@gmail.com, 10 after 3 more good sending days. Weekdays 8 to 5 Central. First Tue, Nov 10, 2:10 PM, last Tue, Nov 10, 2:14 PM.');
  });

  it('Settings pauses and resumes', async () => {
    mailbox = connected;
    await show(<EmailSetting organizationId="o1" />);
    await act(async () => button('Pause sending').click());
    expect(api.setPaused).toHaveBeenCalledWith('o1', true);
  });
});
