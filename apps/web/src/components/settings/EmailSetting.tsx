import React, { useEffect, useState } from 'react';
import { RampCard } from '../outreach/HandOver';
import { Mail } from 'lucide-react';
import { emailAPI, sendingToolAPI, type MailboxInfo, type ToolStatus } from '../../lib/api';
import { connectGmail, GMAIL_RESULT } from '../../lib/gmailConnect';

const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : "That didn't work");

/**
 * Settings → Email: the company's own Gmail, connected once with Google's
 * send-only permission, which Outreach emails go out from; its daily limit,
 * and what's still missing (the street address the footer needs).
 */
export const EmailSetting: React.FC<{ organizationId: string; companyName?: string; result?: string | null }> = ({ organizationId, companyName, result }) => {
  const [m, setM] = useState<MailboxInfo | null>(null);
  const [recipient, setRecipient] = useState('');
  const [cap, setCap] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; good: boolean } | null>(result ? (GMAIL_RESULT[result] ?? null) : null);
  const [tool, setTool] = useState<ToolStatus | null>(null);
  useEffect(() => {
    let live = true;
    sendingToolAPI.status(organizationId).then(
      (t) => live && setTool(t),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [organizationId]);

  useEffect(
    () =>
      emailAPI.watchMailbox(
        organizationId,
        (next) => {
          setM(next);
          setCap((c) => c || String(next.connected?.dailyCap ?? ''));
        },
        (err) => setNote({ text: errorText(err), good: false }),
      ),
    [organizationId],
  );

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setNote(null);
    try {
      await fn();
      if (done) setNote({ text: done, good: true });
    } catch (err) {
      setNote({ text: errorText(err), good: false });
    } finally {
      setBusy(false);
    }
  };

  const box = 'bg-[#1A1A1A] rounded-lg p-6 space-y-4';
  if (!m) return <div className={box}><p className="text-sm text-gray-500">Loading…</p></div>;
  const ready = m.setupMissing.length === 0;
  const warmup = m.connected?.warmup;
  const ceiling = m.connected?.dailyCap ?? 30;
  const limit = warmup?.limit ?? Math.min(5, ceiling);
  const daysLeft = 5 - (warmup?.cleanDays ?? 0);
  return (
    <div className={box} data-testid="email-setting">
      <div>
        <h2 className="text-lg font-semibold text-white">Email{companyName && ` for ${companyName}`}</h2>
        <p className="text-sm text-gray-400">
          {!m.connected && 'Choose the Gmail address customers should see. It can differ from your Webb Leads login. '}
          Webb Leads can send email but cannot read your inbox.
        </p>
      </div>
      {note && (
        <p className={`text-sm ${note.good ? 'text-emerald-300' : 'text-red-300'}`} role={note.good ? 'status' : 'alert'}>
          {note.text}
        </p>
      )}
      {tool?.connected && (
        <p className="text-sm text-emerald-300" data-testid="tool-setting">
          {tool.tool} is connected too. When you email owners you can pick it instead of your Gmail.
        </p>
      )}
      {tool?.connected && <RampCard organizationId={organizationId} />}
      {m.connected ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Mail className="w-5 h-5 text-[#7fb0e0]" aria-hidden />
            <div className="flex-1 min-w-0">
              <p className="text-white break-all">Connected as {m.connected.email}</p>
              <p className="text-xs text-gray-500">
                {m.today} sent or booked today · replies {m.replies ? 'come back to Outreach and go to Leads' : 'go straight to your Gmail'}
              </p>
            </div>
            <button type="button" disabled={busy} onClick={() => void act(() => emailAPI.disconnect(organizationId), 'Gmail disconnected. Emails waiting to go are held until you connect again.')} className="px-3 min-h-[40px] text-sm text-gray-300 hover:text-white border border-[#333333] hover:bg-[#2A2A2A] disabled:opacity-50">
              Disconnect
            </button>
          </div>
          <div className="border-y border-[#333333] py-4 space-y-2">
            <label htmlFor="test-recipient" className="block text-sm text-gray-300">Send a test to your inbox</label>
            <div className="flex flex-wrap gap-3">
              <input
                id="test-recipient" type="email" autoCapitalize="none" autoCorrect="off"
                placeholder="you@example.com" value={recipient} disabled={busy}
                onChange={(e) => { setRecipient(e.target.value); setNote(null); }}
                className="flex-1 min-w-0 basis-56 h-11 bg-black border border-[#444444] px-3 text-white text-base"
              />
              <button
                type="button"
                disabled={busy || !ready || !m.supportsTestEmail || !m.postal || !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(recipient.trim())}
                onClick={() => {
                  const to = recipient.trim();
                  if (m.connected) void act(() => emailAPI.sendTest(organizationId, to, m.connected!.email), `Gmail accepted the test for ${to}. Check the inbox and spam folder.`);
                }}
                className="px-4 min-h-[44px] text-sm font-medium text-white bg-[#336699] hover:bg-[#2A5580] disabled:opacity-40"
              >
                Send Test Email
              </button>
            </div>
            <p className="text-xs text-gray-400">
              {m.supportsTestEmail ? 'Sends immediately without creating a lead or follow-ups. One per minute, up to five in 24 hours.' : 'Test sending is unavailable until the server update is live.'}
            </p>
          </div>
          {!m.replies && <p className="text-sm text-amber-300">Follow-ups can’t stop by themselves when someone answers. Add the reply under Outreach → Conversations and the rest won’t go.</p>}
          <div className="flex flex-wrap items-center gap-3">
            <p className={`min-w-0 flex-1 text-sm ${m.paused ? 'text-amber-300' : 'text-gray-300'}`}>{m.paused ? 'Paused. Nothing goes out until you resume.' : 'Emails you approve go out by themselves.'}</p>
            <button type="button" disabled={busy} onClick={() => void act(() => emailAPI.setPaused(organizationId, !m.paused), m.paused ? 'Sending again.' : 'Paused. One already on its way may still go.')} className="min-h-[44px] border border-[#444444] px-4 text-sm text-white hover:bg-[#222222] disabled:opacity-50">{m.paused ? 'Resume sending' : 'Pause sending'}</button>
          </div>
          <section aria-label="Automatic warm-up" className="space-y-2">
            <h3 className="text-sm font-semibold text-white">Automatic warm-up</h3>
            <p className="text-sm text-gray-300">
              {warmup ? `Today's limit is ${limit} of ${ceiling} emails, including follow-ups.` : `Preview · Warm-up will start at ${limit} emails a day after the server update.`}
            </p>
            {warmup && (
              <div className="h-2 overflow-hidden rounded-full bg-[#333333]" role="meter" aria-label="Current daily limit" aria-valuemin={0} aria-valuemax={ceiling} aria-valuenow={limit}>
                <div className="h-full bg-[#7fb0e0]" style={{ width: `${100 * limit / ceiling}%` }} />
              </div>
            )}
            {warmup?.issue && (
              <p className="text-sm text-amber-300" role="status">
                {warmup.issue === 'error' ? 'Gmail reported a send error.' : 'A recipient unsubscribed.'} Progress reset. Today won’t count.
              </p>
            )}
            <p className="text-sm text-gray-300">
              {limit >= ceiling ? 'At your daily maximum.' :
                `Next limit is ${Math.min(limit + 5, ceiling)} after ${daysLeft} more completed sending ${daysLeft === 1 ? 'day' : 'days'} without a send error or unsubscribe.`}
            </p>
            <p className="text-xs text-gray-400">
              Idle days and tests don’t count. A send error or unsubscribe lowers the limit by five once a day, down to five or your lower maximum. Gmail’s send-only connection can’t see later bounces or spam reports.
            </p>
          </section>
          <label className="flex flex-wrap items-center gap-3 text-sm text-gray-300">
            Daily maximum
            <input
              type="number"
              min={1}
              max={200}
              inputMode="numeric"
              value={cap}
              onChange={(e) => setCap(e.target.value)}
              className="w-20 h-9 bg-black border border-[#333333] px-2 text-white text-base md:text-sm"
              aria-label="Emails a day"
            />
            on weekdays 8 to 5 Central
            <button
              type="button"
              disabled={busy || Number(cap) === m.connected.dailyCap || !(Number(cap) >= 1)}
              onClick={() => void act(() => emailAPI.setDailyCap(organizationId, Number(cap)), 'Saved')}
              className="px-3 min-h-[36px] text-sm text-white bg-[#336699] hover:bg-[#2A5580] disabled:opacity-40"
            >
              Save
            </button>
          </label>
          <p className="text-xs text-gray-500">Set the maximum you want Outreach to reach. Raising it won’t skip warm-up.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {m.lost && <p className="text-sm text-amber-300">{m.lost.email} isn&apos;t connected any more: {m.lost.why}</p>}
          <button
            type="button"
            disabled={busy || !ready}
            onClick={() => void act(() => connectGmail(organizationId, '/settings/organization?tab=email'))}
            className="inline-flex items-center gap-2 px-4 min-h-[44px] text-sm font-medium text-white bg-[#336699] hover:bg-[#2A5580] disabled:opacity-40"
            data-testid="connect-gmail"
          >
            <Mail className="w-4 h-4" /> {m.lost ? 'Connect Gmail again' : 'Connect Gmail'}
          </button>
          {!ready && <p className="text-xs text-gray-500">Email isn&apos;t switched on for Webb Leads yet (missing {m.setupMissing.join(' and ')}).</p>}
        </div>
      )}
      <div className="border-t border-[#333333] pt-4 text-sm">
        {m.postal ? (
          <p className="text-gray-400">Every email ends with your company&apos;s address, as the law asks: {m.postal}</p>
        ) : (
          <p className="text-amber-300">
            Add your company&apos;s street address under General before sending: the law asks every email to carry it.
          </p>
        )}
      </div>
    </div>
  );
};
