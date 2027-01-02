import { useEffect, useState } from 'react';
import { conversationsAPI } from './api';

export const CONVERSATIONS = '/outreach?view=conversations';
export const conversationWith = (contactId: string) => `${CONVERSATIONS}&owner=${encodeURIComponent(contactId)}`;

const FIVE_MINUTES = 300_000;
/** The time, to five minutes: a callback comes due while the page is open. */
export function useNow(): string {
  const now = () => new Date(Math.floor(Date.now() / FIVE_MINUTES) * FIVE_MINUTES + FIVE_MINUTES - 1).toISOString();
  const [at, setAt] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setAt(now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return at;
}

/** How many people need attention, up to 99; nothing until it's known. */
export function useWaiting(organizationId: string | undefined): string {
  const now = useNow();
  const [text, setText] = useState('');
  useEffect(() => {
    setText('');
    if (!organizationId) return;
    return conversationsAPI.watchList(organizationId, { waiting: true, now, limit: 99 }, (l) => setText(l.people.length ? `${l.people.length}${l.more ? '+' : ''}` : ''), () => {});
  }, [organizationId, now]);
  return text;
}
