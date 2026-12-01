import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { LeadAssistantPanel, type EmailSetupStatus, type LeadAssistantSettings, type LeadVisit } from '../LeadAssistantPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOURS = [
  ...[1, 2, 3, 4, 5].map((day) => ({ day, from: '17:00', to: '19:00' })),
  { day: 6, from: '09:00', to: '15:00' },
];
const base: LeadAssistantSettings = { enabled: false, smsEnabled: false, emailEnabled: true, hours: HOURS, visitMinutes: 60, timezone: 'America/Chicago', notes: [], canEdit: true };
let settings: LeadAssistantSettings | undefined;
let visits: LeadVisit[] | undefined;
const saveSettings = jest.fn<Promise<null>, unknown[]>(async () => null);
const cancelVisit = jest.fn<Promise<null>, unknown[]>(async () => null);

const NO_EMAIL: EmailSetupStatus = {
  keySet: false,
  keyLast4: null,
  keyFrom: null,
  from: null,
  fromFrom: null,
  replyDomain: null,
  replyDomainFrom: null,
  replySecretSet: false,
  replySecretLast4: null,
  replySecretFrom: null,
  canSend: false,
  canReceive: false,
};
const EMAIL_SET: EmailSetupStatus = {
  keySet: true,
  keyLast4: '1234',
  keyFrom: 'app',
  from: 'GoodFit Painting <hello@goodfitpainting.example>',
  fromFrom: 'app',
  replyDomain: 'reply.goodfitpainting.example',
  replyDomainFrom: 'app',
  replySecretSet: true,
  replySecretLast4: 'wxyz',
  replySecretFrom: 'app',
  canSend: true,
  canReceive: true,
};
const saveEmailKey = jest.fn<Promise<{ last4: string }>, unknown[]>(async () => ({ last4: '1234' }));
const removeEmailKey = jest.fn<Promise<null>, unknown[]>(async () => null);
const saveEmailSender = jest.fn<Promise<null>, unknown[]>(async () => null);
const saveReplyDomain = jest.fn<Promise<null>, unknown[]>(async () => null);
const saveReplySecret = jest.fn<Promise<{ last4: string }>, unknown[]>(async () => ({ last4: 'wxyz' }));
const removeReplySecret = jest.fn<Promise<null>, unknown[]>(async () => null);
const sendTestEmail = jest.fn<Promise<unknown>, unknown[]>(async () => ({ status: 'sent', to: 'owner@goodfit.example' }));

jest.mock('../../../lib/live', () => ({
  useLeadAssistantSettings: () => settings,
  useLeadVisits: () => visits,
}));
jest.mock('../../../lib/api', () => ({
  leadAssistantAPI: {
    saveSettings: (...args: unknown[]) => saveSettings(...args),
    cancelVisit: (...args: unknown[]) => cancelVisit(...args),
    saveEmailKey: (...args: unknown[]) => saveEmailKey(...args),
    removeEmailKey: (...args: unknown[]) => removeEmailKey(...args),
    saveEmailSender: (...args: unknown[]) => saveEmailSender(...args),
    saveReplyDomain: (...args: unknown[]) => saveReplyDomain(...args),
    saveReplySecret: (...args: unknown[]) => saveReplySecret(...args),
    removeReplySecret: (...args: unknown[]) => removeReplySecret(...args),
    sendTestEmail: (...args: unknown[]) => sendTestEmail(...args),
  },
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<LeadAssistantPanel />));
};
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
};
const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
const labelled = (label: string) => document.body.querySelector(`[aria-label="${label}"]`) as HTMLElement | null;
/** Types into a box the way a person does, so React sees it. */
const type = async (el: Element | null, value: string) => {
  if (!el) throw new Error('nothing to type into');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const toggle = (label: string) => document.body.querySelector(`[role="switch"][aria-label="${label}"]`);

beforeEach(() => {
  settings = { ...base };
  visits = [];
  saveSettings.mockClear();
  cancelVisit.mockClear();
  for (const fn of [saveEmailKey, removeEmailKey, saveEmailSender, saveReplyDomain, saveReplySecret, removeReplySecret, sendTestEmail]) fn.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('LeadAssistantPanel', () => {
  it('shows nothing until the settings have loaded', async () => {
    settings = undefined;
    await render();
    expect(container.innerHTML).toBe('');
  });

  it('is off by default and says nothing is sent; turning it on asks first, and Keep it off changes nothing', async () => {
    await render();
    expect(toggle('Lead assistant')!.getAttribute('aria-checked')).toBe('false');
    expect(container.textContent).toContain('Nothing is sent while it is off.');
    await click(toggle('Lead assistant'));
    const dialog = document.body.querySelector('[role="alertdialog"], [role="dialog"]')!;
    expect(dialog.textContent).toContain('Turn the lead assistant on?');
    expect(dialog.textContent).toContain('It will start messaging new leads by email');
    expect(saveSettings).not.toHaveBeenCalled();
    await click(button('Keep it off'));
    expect(saveSettings).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('Turn the lead assistant on?');

    await click(toggle('Lead assistant'));
    await click(button('Turn it on'));
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenCalledWith({ enabled: true });
  });

  it('turning it off needs no question', async () => {
    settings = { ...base, enabled: true };
    await render();
    expect(toggle('Lead assistant')!.getAttribute('aria-checked')).toBe('true');
    await click(toggle('Lead assistant'));
    expect(saveSettings).toHaveBeenCalledWith({ enabled: false });
    expect(document.body.textContent).not.toContain('Turn the lead assistant on?');
  });

  it('has texting and email switches, with the note about registering the number, and saves the open hours', async () => {
    await render();
    await click(button('Texting, email and open hours'));
    expect(container.textContent).toContain('Turn on once your Twilio number is registered for business texting.');
    expect(toggle('Text messages')!.getAttribute('aria-checked')).toBe('false');
    expect(toggle('Email')!.getAttribute('aria-checked')).toBe('true');
    await click(toggle('Text messages'));
    expect(saveSettings).toHaveBeenLastCalledWith({ smsEnabled: true });
    await click(toggle('Email'));
    expect(saveSettings).toHaveBeenLastCalledWith({ emailEnabled: false });

    // Monday to Saturday are open with the starting hours; Sunday is closed.
    expect((container.querySelector('[aria-label="Monday from"]') as HTMLInputElement).value).toBe('17:00');
    expect((container.querySelector('[aria-label="Saturday to"]') as HTMLInputElement).value).toBe('15:00');
    expect(container.querySelector('[aria-label="Sunday from"]')).toBeNull();
    // Close Friday, then save.
    await click(container.querySelector('[aria-label="Open on Friday"]'));
    await click(button('Save hours'));
    expect(saveSettings).toHaveBeenLastCalledWith({ hours: HOURS.filter((h) => h.day !== 5), visitMinutes: 60 });
    expect(container.textContent).toContain('Saved');
  });

  it('what is not set up yet is said in plain words, and a failed save shows why', async () => {
    settings = { ...base, notes: ["Emails will go out, but replies by email aren't set up yet, so the assistant won't see a homeowner's answer to an email."] };
    saveSettings.mockRejectedValueOnce(new Error('Only Webb Leads admins can do this'));
    await render();
    expect(container.textContent).toContain("replies by email aren't set up yet");
    await click(toggle('Lead assistant'));
    await click(button('Turn it on'));
    expect(document.body.querySelector('[role="alert"]')!.textContent).toContain('Only Webb Leads admins can do this');
  });

  it('the owner chooses our own company, where kept leads and booked visits land; staff only see which it is', async () => {
    settings = { ...base, ownCompany: null, companies: [{ id: 'o1', name: 'GoodFit Painting' }, { id: 'o2', name: 'Myles Webb General Construction' }] };
    await render();
    const pick = document.body.querySelector('select[aria-label="Our own company"]') as HTMLSelectElement;
    expect(Array.from(pick.options).map((o) => o.textContent)).toEqual(['Not chosen', 'GoodFit Painting', 'Myles Webb General Construction']);
    expect(pick.value).toBe('');
    await act(async () => {
      pick.value = 'o1';
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(saveSettings).toHaveBeenCalledWith({ ownOrganizationId: 'o1' });
    // Choosing none again clears it.
    await act(async () => {
      pick.value = '';
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(saveSettings).toHaveBeenLastCalledWith({ ownOrganizationId: null });
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    settings = { ...base, canEdit: false, ownCompany: { id: 'o1', name: 'GoodFit Painting' }, companies: [] };
    await render();
    expect(document.body.querySelector('select[aria-label="Our own company"]')).toBeNull();
    expect(container.textContent).toContain('GoodFit Painting');
  });

  it('staff who are not the owner can look but not change', async () => {
    settings = { ...base, canEdit: false };
    await render();
    expect((toggle('Lead assistant') as HTMLButtonElement).disabled).toBe(true);
    await click(button('Texting, email and open hours'));
    expect(container.textContent).toContain('Only the owner can change these.');
    expect(button('Save hours')).toBeUndefined();
  });

  it('email setup: with nothing saved it says no emails will go out, and the owner pastes the key into a hidden box', async () => {
    settings = { ...base, email: NO_EMAIL };
    await render();
    await click(button('Texting, email and open hours'));
    const setup = labelled('Email setup')!;
    expect(setup.textContent).toContain('No emails will go out yet: there is no email key.');
    expect(setup.textContent).toContain('Replies aren’t set up yet');
    // Resend is named once, as the email service.
    expect(setup.textContent!.match(/Resend/g)).toHaveLength(1);

    const key = labelled('Email key') as HTMLInputElement;
    expect(key.type).toBe('password');
    expect((labelled('Reply secret') as HTMLInputElement).type).toBe('password');
    expect((labelled('Save the email key') as HTMLButtonElement).disabled).toBe(true);
    await type(key, 're_test_1234');
    await click(labelled('Save the email key'));
    expect(saveEmailKey).toHaveBeenCalledWith('re_test_1234');
    // What was typed is gone from the page once it is saved.
    expect((labelled('Email key') as HTMLInputElement).value).toBe('');

    // An empty box is empty: the example sits under it, and the row says it isn't saved.
    expect((labelled('Sender address') as HTMLInputElement).value).toBe('');
    expect(labelled('Sender address')!.getAttribute('placeholder')).toBeNull();
    expect(setup.textContent).toContain('Sender addressNot saved yet');
    expect(setup.textContent).toContain('For example: GoodFit Painting <hello@goodfitpainting.com>');
    expect(setup.textContent).toContain('For example: reply.goodfitpainting.com');
    await type(labelled('Sender address'), 'GoodFit Painting <hello@goodfitpainting.example>');
    expect(setup.textContent).toContain('Sender addressNot saved yet: press Save');
    await click(labelled('Save the sender address'));
    expect(saveEmailSender).toHaveBeenCalledWith('GoodFit Painting <hello@goodfitpainting.example>');
    await type(labelled('Reply domain'), 'reply.goodfitpainting.example');
    await click(labelled('Save the reply domain'));
    expect(saveReplyDomain).toHaveBeenCalledWith('reply.goodfitpainting.example');
    await type(labelled('Reply secret'), 'whsec_test_1234');
    await click(labelled('Save the reply secret'));
    expect(saveReplySecret).toHaveBeenCalledWith('whsec_test_1234');
  });

  it('email setup: a saved key shows only its last four, with Replace and Remove; Remove asks first', async () => {
    settings = { ...base, email: EMAIL_SET };
    await render();
    await click(button('Texting, email and open hours'));
    const setup = labelled('Email setup')!;
    expect(setup.textContent).toContain('Emails can go out.');
    expect(setup.textContent).toContain('Replies come back to the assistant.');
    expect(setup.textContent).toContain('Saved, ends in 1234');
    expect(setup.textContent).toContain('Saved, ends in wxyz');
    expect(labelled('Email key')).toBeNull();
    expect((labelled('Sender address') as HTMLInputElement).value).toBe('GoodFit Painting <hello@goodfitpainting.example>');
    expect((labelled('Reply domain') as HTMLInputElement).value).toBe('reply.goodfitpainting.example');
    expect(setup.textContent).toContain('Sender addressSaved');
    expect(setup.textContent).toContain('Reply domainSaved');
    expect(setup.textContent).not.toContain('For example');

    await click(labelled('Replace the email key'));
    expect((labelled('Email key') as HTMLInputElement).value).toBe('');
    await click(button('Keep the saved one'));
    expect(setup.textContent).toContain('Saved, ends in 1234');

    await click(labelled('Remove the email key'));
    expect(document.body.textContent).toContain('No emails will go out until a new key is saved');
    expect(removeEmailKey).not.toHaveBeenCalled();
    await click(button('Keep it'));
    expect(removeEmailKey).not.toHaveBeenCalled();
    await click(labelled('Remove the email key'));
    await click(button('Remove it'));
    expect(removeEmailKey).toHaveBeenCalledTimes(1);
    await click(labelled('Remove the reply secret'));
    await click(button('Remove it'));
    expect(removeReplySecret).toHaveBeenCalledTimes(1);
  });

  it('email setup: the address replies are sent to is shown to copy, with the steps until replies work', async () => {
    const writeText = jest.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    settings = { ...base, email: { ...NO_EMAIL, inboundUrl: 'https://x.convex.site/email/inbound' } };
    await render();
    await click(button('Texting, email and open hours'));
    const where = labelled('Where replies are sent')!;
    expect(where.textContent).toContain('https://x.convex.site/email/inbound');
    expect(where.textContent).toContain('email.received');
    await click(button('Copy'));
    expect(writeText).toHaveBeenCalledWith('https://x.convex.site/email/inbound');
    expect(labelled('Where replies are sent')!.textContent).toContain('Copied');
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    // Once replies work the steps go; the address stays.
    settings = { ...base, email: { ...EMAIL_SET, inboundUrl: 'https://x.convex.site/email/inbound' } };
    await render();
    await click(button('Texting, email and open hours'));
    expect(labelled('Where replies are sent')!.textContent).not.toContain('email.received');
    // Staff who can't edit don't see it.
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    settings = { ...base, canEdit: false, email: { ...NO_EMAIL, inboundUrl: 'https://x.convex.site/email/inbound' } };
    await render();
    await click(button('Texting, email and open hours'));
    expect(labelled('Where replies are sent')).toBeNull();
  });

  it('email setup: "Send me a test" says what happened in words, and a save that fails shows why', async () => {
    settings = { ...base, email: EMAIL_SET };
    await render();
    await click(button('Texting, email and open hours'));
    await click(button('Send me a test'));
    expect(labelled('Email setup')!.textContent).toContain('Sent to owner@goodfit.example. Check your inbox');
    sendTestEmail.mockResolvedValueOnce({ status: 'failed', to: 'owner@goodfit.example', error: 'The domain is not verified.' });
    await click(button('Send me a test'));
    expect(labelled('Email setup')!.textContent).toContain('It didn’t send. The email service said: The domain is not verified.');
    sendTestEmail.mockResolvedValueOnce({ status: 'no_key' });
    await click(button('Send me a test'));
    expect(labelled('Email setup')!.textContent).toContain('There is no email key yet. Save one first.');

    saveEmailSender.mockRejectedValueOnce(new Error('A sender address looks like "GoodFit Painting <hello@goodfitpainting.com>"'));
    await type(labelled('Sender address'), 'GoodFit Painting');
    await click(labelled('Save the sender address'));
    expect(labelled('Email setup')!.querySelector('[role="alert"]')!.textContent).toContain('A sender address looks like');
  });

  it('email setup: what is set up outside the app is said so, with no box; staff see the status lines and nothing to type in', async () => {
    settings = { ...base, email: { ...EMAIL_SET, keyFrom: 'deployment', keyLast4: null, fromFrom: 'deployment', from: 'Webb Leads <ops@webbleads.example>' } };
    await render();
    await click(button('Texting, email and open hours'));
    expect(labelled('Email setup')!.textContent).toContain('Already set up outside the app.');
    expect(labelled('Email setup')!.textContent).toContain('Webb Leads <ops@webbleads.example> (already set up outside the app)');
    expect(labelled('Email key')).toBeNull();
    expect(labelled('Replace the email key')).toBeNull();
    expect(labelled('Sender address')).toBeNull();
    await act(async () => root.unmount());
    document.body.innerHTML = '';

    settings = { ...base, canEdit: false, email: { ...NO_EMAIL, keySet: true, keyLast4: '1234', keyFrom: 'app', canSend: true } };
    await render();
    await click(button('Texting, email and open hours'));
    const setup = labelled('Email setup')!;
    expect(setup.textContent).toContain('Emails can go out.');
    expect(setup.textContent).toContain('Replies aren’t set up yet');
    expect(setup.querySelectorAll('input, button')).toHaveLength(0);
    expect(setup.textContent).not.toContain('1234');
  });

  it('lists the visits coming up with who, where, when and what, and cancels one after asking', async () => {
    visits = [
      { id: 'v1', intakeLeadId: 'l1', start: '2026-11-14T16:00:00.000Z', end: '2026-11-14T17:00:00.000Z', address: '12 Oak St, Midland', name: 'Dana Reyes', phone: '432-555-0101', what: 'kitchen cabinets, about 20 doors', timezone: 'America/Chicago' },
    ];
    await render();
    const row = container.querySelector('[aria-label="Visits coming up"] li')!;
    expect(row.textContent).toContain('Sat, Nov 14');
    expect(row.textContent).toContain('10:00 AM');
    expect(row.textContent).toContain('Dana Reyes');
    expect(row.textContent).toContain('432-555-0101');
    expect(row.textContent).toContain('12 Oak St, Midland');
    expect(row.textContent).toContain('kitchen cabinets, about 20 doors');
    await click(button('Cancel'));
    expect(cancelVisit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Cancel this visit?');
    await click(button('Cancel the visit'));
    expect(cancelVisit).toHaveBeenCalledWith('v1');
  });
});
