import { validEmail } from '../../../convex/lib/individualProviders';
import type { Thread } from './Inbox';

export type Channel = 'call' | 'email' | 'text';
export type Step = { channel: Channel; day: number; subject: string; body: string };
export type Delivery = { revision: number; mailboxIds: number[]; start: number; increase: number; cap: number };
export type Personal = { contactId: string; step: number; to: string; subject: string; body: string };
export type PlanInput = {
  id?: string;
  name: string;
  contactIds: string[];
  steps: Step[];
  revision: number;
  delivery?: Delivery;
  personal?: Personal[];
};
export type Plan = PlanInput & { id: string; updatedAt: string };
export type Book = { id: string; title: string };

export function stepFor(channel: Channel, day: number): Step {
  const intro = day === 1;
  if (channel === 'call')
    return {
      day,
      channel,
      subject: '',
      body: intro
        ? 'Hi, this is {{sender}} with {{business}}. Could you connect me with whoever handles maintenance vendors for {{company}}?\n\nWe handle preventive maintenance, painting and drywall repair. How do you add a contractor to your vendor list?'
        : 'Hi, this is {{sender}} with {{business}}. Is there a good time to talk through your vendor requirements or walk a property together?',
    };
  if (channel === 'email')
    return {
      day,
      channel,
      subject: 'Maintenance vendor information for {{company}}',
      body: 'Hello {{contact}},\n\nI’m {{sender}} with {{business}}. We handle preventive maintenance, painting and drywall repair in Midland and Odessa.\n\nWhat paperwork do you need from a new vendor? I’d be happy to meet for a brief property walk.\n\nThank you,\n{{sender}}',
    };
  return {
    day,
    channel,
    subject: '',
    body: 'Hi, this is {{sender}} with {{business}}. What time would work for a brief property walk? Reply STOP to opt out.',
  };
}

export function latestInbound(row: Thread) {
  const last = [...row.events].reverse().find((e) => !e.draft && e.channel !== 'note' && e.direction !== 'internal');
  return last?.direction === 'in' ? last : undefined;
}

export function hold(row: Thread) {
  if (row.plan.state === 'blocked') return 'Do not contact';
  if (row.plan.state === 'paused') return 'Paused';
  if (latestInbound(row)) return 'Reply to review';
  if (row.plan.state === 'done') return 'Complete';
  if (row.truncated) return 'Check history';
  return '';
}

export function newPlan(rows: Thread[], plans: Plan[]): PlanInput {
  let name = 'Vendor introductions';
  for (let i = 2; plans.some((p) => p.name.toLowerCase() === name.toLowerCase()); i++) name = 'Vendor introductions ' + i;
  return {
    name,
    revision: 0,
    contactIds: rows
      .filter((r) => !hold(r))
      .slice(0, 100)
      .map((r) => r.id),
    steps: [stepFor('call', 1), stepFor('email', 3)],
  };
}

export function personalize(message: string, row: Thread, business: string, sender: string) {
  const values = { company: row.name, contact: row.person || row.name, business, sender };
  return message.replace(/{{(company|contact|business|sender)}}/g, (_, key: keyof typeof values) => values[key] || '[name needed]');
}

export function address(row?: Thread) {
  return validEmail(row?.email || '') || '';
}

export function invalidPersonal(item: Personal) {
  if (!item.subject.trim() || item.subject.length > 150 || /[\r\n\u2028\u2029]/.test(item.subject))
    return 'Use a single-line subject of 1–150 characters.';
  if (!item.body.trim() || item.body.length > 2000) return 'Use a message of 1–2,000 characters.';
  if ([item.subject, item.body].some((s) => /{{|}}|\[name needed\]/i.test(s))) return 'Replace the placeholders with final wording.';
  return '';
}

export function invalid(plan: PlanInput, plans: Plan[], audience: Thread[]) {
  if (!plan.id && plans.length >= 50) return 'This list has 50 drafts. Edit an existing one.';
  if (!plan.name.trim()) return 'Name the campaign.';
  if (plans.some((p) => p.id !== plan.id && p.name.toLowerCase() === plan.name.trim().toLowerCase()))
    return 'Choose a different campaign name.';
  if (!plan.contactIds.length) return 'Choose at least one contact.';
  if (plan.contactIds.length > 100) return 'Select up to 100 contacts.';
  if (audience.length !== plan.contactIds.length) return 'Some contacts are missing. Load more or remove unavailable contacts.';
  if (audience.some(hold)) return 'Remove the contacts on hold before saving.';
  if (plan.delivery && !plan.steps.some((s) => s.channel === 'email')) return 'Add an email step for the selected mailboxes.';
  if ((plan.personal?.length ?? 0) > 100) return 'Keep at most 100 personalized emails in this draft.';
  if (plan.delivery || plan.personal?.length) {
    const addresses = audience.map((r) => r.email?.trim().toLowerCase()).filter(Boolean);
    if (new Set(addresses).size !== addresses.length) return 'Select only one contact per email address.';
  }
  for (const item of plan.personal || []) {
    const recipient = audience.find((r) => r.id === item.contactId);
    const issue =
      !recipient || !address(recipient) || address(recipient) !== item.to.trim().toLowerCase()
        ? 'The email address changed. Revert to the template before personalizing again.'
        : invalidPersonal(item);
    if (issue) return [recipient?.name, 'step ' + (item.step + 1), issue].join(' · ');
  }
  for (const [i, step] of plan.steps.entries()) {
    if (!Number.isInteger(step.day) || step.day < 1 || step.day > 30 || (!i && step.day !== 1) || (i && step.day < plan.steps[i - 1].day))
      return 'Start on day 1 and keep steps in order through day 30.';
    if (!step.body.trim() || (step.channel === 'email' && !step.subject.trim())) return 'Finish the wording for step ' + (i + 1) + '.';
  }
  return '';
}
