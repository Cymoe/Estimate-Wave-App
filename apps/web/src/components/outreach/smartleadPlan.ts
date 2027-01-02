import type { Delivery } from './campaignPlan';

export type SenderMailbox = { id: number; email: string; cap: number; active: boolean };
export type MailboxSnapshot = { revision: number; connected: boolean; checkedAt?: string; mailboxes: SenderMailbox[] };
export type ConnectionResult = { ok: boolean; message: string };
export type MailboxActions = {
  connect: (revision: number, key: string, emails: string[]) => Promise<ConnectionResult>;
  refresh: (revision: number) => Promise<ConnectionResult>;
  disconnect: (revision: number) => Promise<ConnectionResult>;
};
export type SmartleadContext = {
  snapshot?: MailboxSnapshot | null;
  actions?: MailboxActions;
  retry?: () => void;
};

export function targetLimit(boxes: SenderMailbox[], ids: number[]) {
  return Math.min(200, ...boxes.filter((b) => ids.includes(b.id)).map((b) => b.cap));
}

// Only a forecast. No calendar, delivery, provider edits, automated warmup or jobs.
export function weeklyLimits(delivery: Delivery, weeks = 6) {
  return Array.from({ length: weeks }, (_, index) => {
    const each = Math.min(delivery.cap, delivery.start + index * delivery.increase);
    return { week: index + 1, each, total: each * delivery.mailboxIds.length };
  });
}

export function senderIssue(delivery: Delivery | undefined, status?: MailboxSnapshot | null): string {
  if (!delivery) return '';
  if (!status?.connected || status.revision !== delivery.revision)
    return 'Mailbox connection changed. Review Smartlead or remove the mailbox plan.';
  const { start, increase, cap, mailboxIds } = delivery;
  if (!mailboxIds.length) return 'Choose at least one mailbox.';
  if (new Set(mailboxIds).size !== mailboxIds.length || mailboxIds.some((id) => !status.mailboxes.some((b) => b.active && b.id === id)))
    return 'Choose a connected mailbox.';
  const limit = targetLimit(status.mailboxes, mailboxIds);
  if (!Number.isInteger(cap) || cap < 1 || cap > limit) return 'Set a daily ceiling between 1 and ' + limit + '.';
  if (!Number.isInteger(start) || start < 1 || start > cap) return 'Start with 1 to ' + cap + ' emails a day.';
  if (!Number.isInteger(increase) || increase < 0 || increase > cap) return 'Choose a weekly increase from 0 to ' + cap + '.';
  return '';
}
