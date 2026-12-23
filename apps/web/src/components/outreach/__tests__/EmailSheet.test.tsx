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
jest.mock('../../../lib/api', () => ({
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
    expect(document.body.textContent).toContain('Saved Gmail drafts');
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
    expect(document.body.textContent).toContain('Saved Gmail drafts');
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
    expect(document.body.textContent).not.toContain('Ranked by Scout');
    expect(button('Approve and send 2').disabled).toBe(false);
    await act(async () => (document.body.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
    expect(close).toHaveBeenCalled();
    expect(api.approve).not.toHaveBeenCalled();
    expect(api.discard).not.toHaveBeenCalled();
  });
  it('shows ranked Scout evidence without changing a draft or enabling a call or send', async () => {
    mailbox = connected;
    const [first, second] = owners();
    campaign = {
      id: 'c1', status: 'review', followUps: [], writing: 0, mailbox: connected.connected, postal: 'x', footer: 'f',
      schedule: { first: Date.now(), last: Date.now(), days: 1 },
      owners: [
        { ...second, scout: { status: 'valid', provider: 'Checker', checkedAt: Date.UTC(2026, 11, 23, 16), score: 93, reason: 'Manages rentals' } },
        { ...first, scout: {
          status: 'blocked', score: 18, reason: 'Role inbox',
          alternate: { email: 'other@example.com', provider: 'Verifier', source: 'https://example.com/team' },
          phone: { number: '+14325550101', kind: 'leasing', source: 'https://example.com/rent' },
        } },
      ],
    };
    await show(<EmailSheet open importedId="c1" organizationId="o1" contactIds={[]} returnTo="/outreach" onClose={jest.fn()} onScheduled={jest.fn()} />);
    const cards = document.querySelectorAll('[data-testid="email-draft"]');
    expect(document.body.textContent).toContain('1 of 2 draft addresses verified');
    expect(cards[0].textContent).toContain('#1 · Dana Reyes');
    expect(cards[0].textContent).toContain('Verified · Checker · Dec 23, 2026');
    expect(cards[0].textContent).toContain('Score 93 · Manages rentals');
    expect(cards[1].textContent).toContain(first.to);
    expect(cards[1].textContent).toContain('Do not email');
    expect(cards[1].textContent).toContain('other@example.com · Verified by Verifier');
    expect(cards[1].textContent).toContain('Leasing · (432) 555-0101');
    expect(cards[1].textContent).toContain('Screen this public business number before calling');
    expect(Array.from(cards[1].querySelectorAll('a'), a => a.href)).toEqual(['https://example.com/team', 'https://example.com/rent']);
    expect(document.querySelector('[data-testid="email-schedule"]')?.textContent).toContain('1 draft needs a verified recipient');
    expect(button('Approval paused').disabled).toBe(true);
    await act(async () => button('Approval paused').click());
    expect(api.approve).not.toHaveBeenCalled();
    expect(api.edit).not.toHaveBeenCalled();
  });
  it('waits for all Scout checks, ignores unsafe evidence links and never auto-approves', async () => {
    mailbox = connected;
    await show(<EmailSheet open importedId="c1" organizationId="o1" contactIds={[]} returnTo="/outreach" onClose={jest.fn()} onScheduled={jest.fn()} />);
    const [first, second] = owners();
    const valid = { status: 'valid', score: 90, reason: 'Good fit' } as const;
    for (const status of [undefined, 'pending', 'invalid', 'unsure', 'unavailable', 'valid'] as const) {
      await act(async () => pushCampaign!({
        id: 'c1', status: 'review', followUps: [], writing: 0, mailbox: connected.connected, postal: 'x', footer: 'f', schedule: null,
        owners: [
          { ...first, scout: valid },
          { ...second, scout: status && { ...valid, status, phone: { kind: 'office', number: '4325550102', source: 'javascript:alert(1)' } } },
        ],
      }));
      expect((document.querySelector('[data-testid="approve-emails"]') as HTMLButtonElement).disabled).toBe(status !== 'valid');
      expect(document.querySelector('[data-testid="email-drafts"] a')).toBeNull();
    }
    expect(api.approve).not.toHaveBeenCalled();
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
    expect(sheet.querySelector('[data-testid="email-schedule"]')!.textContent).toBe('Sends up to 30 a day from jo@gmail.com, weekdays 8 to 5 Central. First Tue 2:10 PM, last Tue 2:14 PM.');
    await act(async () => button('Approve and send 2').click());
    expect(api.approve).toHaveBeenCalledWith('o1', 'c1');
    expect(scheduled).toHaveBeenCalledWith('2 emails are scheduled from jo@gmail.com: the first goes Tue 2:10 PM, the last Tue 2:14 PM.');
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
    // The Gmail route isn't offered.
    expect(document.body.querySelector('[data-testid="email-sheet"]')).toBeNull();
    expect(api.check).not.toHaveBeenCalled();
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
    const select = document.querySelector('[data-testid="tool-campaign"]') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(button('Send 2 to campaign').disabled).toBe(true);
    await pick(select, 'new');
    await type(document.querySelector('[data-testid="new-campaign"] input')!, 'Midland vacant lots');
    await act(async () => button('Create').click());
    expect(toolApi.newCampaign).toHaveBeenCalledWith('o1', 'Midland vacant lots', true);
    await act(async () => button('Send 2 to campaign').click());
    expect(toolApi.push).toHaveBeenCalledWith('o1', ['r1', 'r2'], expect.objectContaining({ id: 77 }), { includeUnsure: false, openingLines: false, listId: 'lots' });
  });

  it('Settings says owners go out through the tool', async () => {
    mailbox = connected;
    toolStatus = { ...toolStatus, connected: true };
    await show(<EmailSetting organizationId="o1" />);
    await flush();
    expect(document.body.querySelector('[data-testid="tool-setting"]')!.textContent).toBe('Smartlead is connected. Emails to owners on your Outreach lists go out through its campaigns: tap Email these and pick one.');
  });

  it('starts a new campaign with starter emails, then sends to it', async () => {
    mailbox = connected;
    toolStatus = { ...toolStatus, connected: true };
    const scheduled = jest.fn();
    await show(<EmailSheet open organizationId="o1" contactIds={['r1']} returnTo="/outreach" onClose={jest.fn()} onScheduled={scheduled} />);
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
    expect(toolApi.newCampaign).toHaveBeenCalledWith('o1', 'Midland storage');
    expect((sheet.querySelector('[data-testid="tool-campaign"]') as HTMLSelectElement).value).toBe('77');
    expect(sheet.querySelector('[role="status"]')!.textContent).toBe('Created with three starter emails and 2 mailboxes.');
    await act(async () => button('Send 2 to campaign').click());
    await flush();
    expect(toolApi.push).toHaveBeenCalledWith('o1', ['r1'], { id: 77, name: 'Midland storage' }, { includeUnsure: false, openingLines: true });
    expect(scheduled).toHaveBeenCalled();
  });
});
