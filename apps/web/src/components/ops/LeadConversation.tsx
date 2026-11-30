import React, { useState } from 'react';
import { leadAssistantAPI } from '../../lib/api';
import { useLeadConversation } from '../../lib/live';
import { describeError, input, primary, secondary } from './ui';

export interface LeadConversationData {
  status: 'active' | 'booked' | 'handed_off' | 'opted_out' | 'closed';
  /** Where it stands, in plain words: "Assistant is talking to them", "Visit booked Sat, Nov 14 at 10:00 AM"… */
  state: string;
  paused: boolean;
  /** Whether the assistant would answer their next message. */
  answering: boolean;
  inOurArea: boolean;
  summary?: string;
  canText: boolean;
  canEmail: boolean;
  timezone: string;
  messages: Array<{
    id: string;
    direction: 'in' | 'out';
    channel: 'sms' | 'email';
    body: string;
    at: string;
    by: 'agent' | 'person' | 'homeowner';
    byName?: string;
    error?: string;
  }>;
}

const when = (iso: string, timeZone: string) => new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

/**
 * A lead's conversation with the assistant, inside the lead's panel: who said
 * what and how, where it stands, a button to take it over or give it back,
 * and a box to write to the homeowner yourself. Nothing shows for a lead the
 * assistant never wrote to.
 */
export const LeadConversation: React.FC<{ intakeLeadId: string; name?: string }> = ({ intakeLeadId, name }) => {
  const data = useLeadConversation<LeadConversationData | null>(intakeLeadId);
  const [draft, setDraft] = useState('');
  const [way, setWay] = useState<'sms' | 'email' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (!data) return null;

  const stopped = data.status === 'opted_out';
  const channel = way && (way === 'sms' ? data.canText : data.canEmail) ? way : data.canText ? 'sms' : data.canEmail ? 'email' : null;
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(describeError(err, 'That didn’t work'));
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    channel &&
    act(async () => {
      const result = await leadAssistantAPI.send(intakeLeadId, draft, channel);
      setDraft('');
      setNotice(result.scheduledFor ? `It's outside 8am to 8pm, so this goes out at ${when(result.scheduledFor, data.timezone)}.` : 'Sent.');
    });
  // "Resume" covers a conversation that was paused or handed to a person.
  const resumable = data.paused || data.status === 'handed_off';
  const who = (m: LeadConversationData['messages'][number]) => (m.by === 'homeowner' ? (name ?? 'Homeowner') : m.by === 'person' ? (m.byName ?? 'Staff') : 'Assistant');

  return (
    <section data-testid="lead-conversation">
      <h3 className="text-sm font-medium text-white mb-1">Lead assistant</h3>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <p className="text-sm text-gray-300" data-testid="lead-conversation-state">
          {data.state}
        </p>
        {!stopped &&
          (resumable ? (
            <button type="button" disabled={busy} onClick={() => act(() => leadAssistantAPI.setPaused(intakeLeadId, false))} className={secondary}>
              Resume assistant
            </button>
          ) : data.status !== 'closed' ? (
            <button type="button" disabled={busy} onClick={() => act(() => leadAssistantAPI.setPaused(intakeLeadId, true))} className={secondary}>
              Pause assistant
            </button>
          ) : null)}
      </div>
      {data.summary && <p className="text-xs text-gray-400 mb-2">{data.summary}</p>}
      {!data.inOurArea && <p className="text-xs text-gray-500 mb-2">Outside Midland and Odessa: the assistant asks what they need but books nothing. Confirm and sell it below.</p>}

      {data.messages.length === 0 ? (
        <p className="text-sm text-gray-500 mb-3">Nothing has been sent yet.</p>
      ) : (
        <ul className="space-y-2 mb-3 max-h-80 overflow-y-auto border border-[#2A2A2A] rounded p-3" aria-label="Conversation">
          {data.messages.map((m) => (
            <li key={m.id} className={`flex flex-col ${m.direction === 'in' ? 'items-start' : 'items-end'}`}>
              <span className={`max-w-[85%] rounded px-3 py-2 text-sm whitespace-pre-wrap break-words ${m.direction === 'in' ? 'bg-[#1A1A1A] text-gray-100' : m.error ? 'border border-red-500/40 text-red-200' : 'bg-[#336699]/25 text-gray-100'}`}>{m.body}</span>
              <span className="text-[11px] text-gray-500 mt-0.5">
                {who(m)} · by {m.channel === 'sms' ? 'text' : 'email'} · {when(m.at, data.timezone)}
                {m.error ? ` · not sent: ${m.error}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}

      {stopped ? null : channel ? (
        <>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} placeholder={`Write to ${name ?? 'them'} yourself`} aria-label="Your message" className={`${input} mb-2`} />
          <div className="flex flex-wrap items-center gap-2">
            {data.canText && data.canEmail && (
              <select value={channel} onChange={(e) => setWay(e.target.value as 'sms' | 'email')} aria-label="Send by" className={`${input} !w-auto`}>
                <option value="sms">By text</option>
                <option value="email">By email</option>
              </select>
            )}
            <button type="button" disabled={busy || !draft.trim()} onClick={send} className={primary}>
              {channel === 'sms' ? 'Send text' : 'Send email'}
            </button>
            {data.answering && <span className="text-xs text-gray-500">Sending pauses the assistant on this lead.</span>}
          </div>
        </>
      ) : (
        <p className="text-xs text-gray-500">There is no way to write to them from here right now: texting and email are off, or they gave neither.</p>
      )}
      {notice && (
        <p role="status" className="text-xs text-emerald-300 mt-2">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-400 mt-2">
          {error}
        </p>
      )}
    </section>
  );
};
