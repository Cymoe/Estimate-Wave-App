import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Mail, MailOpen, MessageSquare, MessageSquareReply, Phone, Reply, StickyNote, type LucideIcon } from 'lucide-react';
import { conversationsAPI, type OwnerMoment, type OwnerThread } from '../../lib/api';
import { conversationWith } from '../../lib/conversations';

export const MOMENT_ICON: Record<OwnerMoment['kind'], LucideIcon> = { email: Mail, reply: Reply, text: MessageSquare, text_in: MessageSquareReply, call: Phone, letter: MailOpen, note: StickyNote };
const theirs = (k: OwnerMoment['kind']) => k === 'reply' || k === 'text_in';
const day = (at: string | number | undefined, time = false) =>
  new Date(at ?? 0).toLocaleString('en-US', { month: 'short', day: 'numeric', ...(new Date(at ?? 0).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), ...(time ? { hour: 'numeric', minute: '2-digit' } : {}) });

const coming = (e: OwnerThread['coming'][number]) =>
  e.status === 'scheduled' ? `Goes ${day(e.sendAt)}`
  : e.status === 'sending' ? 'Going now'
  : e.status === 'waiting' ? 'Waits for the first email'
  : e.status === 'handed' ? 'Smartlead sends it'
  : e.status === 'paused' ? 'Held: Gmail isn’t connected'
  : `Didn’t send: ${e.error ?? 'Gmail refused it'}`;

/** Emails on their way, then everything that has happened, the latest first. Long words fold. */
export function Moments({ thread, onRemove }: { thread: OwnerThread; onRemove?: (m: OwnerMoment) => void }) {
  return (
    <ul className="space-y-3" data-testid="owner-history">
      {thread.coming.map((e) => (
        <li key={e.id} className="text-sm"><span className="text-gray-300">{e.subject}</span><span className={`block text-xs ${e.status === 'failed' ? 'text-amber-300' : 'text-gray-500'}`}>{coming(e)}</span></li>
      ))}
      {thread.moments.map((m) => {
        const Icon = MOMENT_ICON[m.kind];
        const long = m.kind === 'email' || (m.words?.length ?? 0) > 400;
        const words = m.words && <p className="whitespace-pre-line break-words text-[15px] text-gray-200">{m.words}</p>;
        return (
          <li key={m.id} className={`flex gap-3 ${theirs(m.kind) ? 'border-l-2 border-emerald-400/60 pl-3' : ''}`}>
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${theirs(m.kind) ? 'text-emerald-300' : 'text-gray-500'}`} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-sm text-gray-300">{m.what} <span className="text-xs text-gray-500">{day(m.at, true)}</span></p>
              {words && (long ? <details><summary className="cursor-pointer py-1 text-xs text-[#7fb0e0]">{m.kind === 'email' ? m.words!.split('\n')[0] : 'Read it'}</summary>{words}</details> : words)}
            </div>
            {(m.log || m.text) && onRemove && <button type="button" className="min-h-[44px] shrink-0 self-start px-2 text-xs text-gray-500 hover:text-white" aria-label={`Remove: ${m.what}`} onClick={() => onRemove(m)}>Remove</button>}
          </li>
        );
      })}
    </ul>
  );
}

/** In an owner's own sheet: the same history, and the way to the whole conversation. Nothing when there's none. */
export function OwnerHistory({ organizationId, contactId, label }: { organizationId: string; contactId: string; label: string }) {
  const [thread, setThread] = useState<OwnerThread | null>(null);
  useEffect(() => {
    setThread(null);
    return conversationsAPI.watchThread(organizationId, contactId, setThread, () => {});
  }, [organizationId, contactId]);
  if (!thread || !(thread.moments.length || thread.coming.length)) return null;
  return (
    <div className="py-3 space-y-2" data-testid="owner-emails">
      <div className="flex items-center justify-between gap-3">
        <div className={label}>History</div>
        <Link to={conversationWith(contactId)} className="inline-flex min-h-[44px] items-center text-sm text-[#7fb0e0] hover:text-white">Open conversation</Link>
      </div>
      <Moments thread={thread} />
      {thread.optedOut && <p className="text-xs text-gray-500">Unsubscribed: they won’t be emailed again.</p>}
    </div>
  );
}
