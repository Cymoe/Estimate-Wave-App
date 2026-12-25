import { toCsv } from '../../../convex/lib/signals';
import type { OutreachContact } from '../../lib/api';
import { callOk, phoneText, STATUS_LABEL } from './format';
import { tidyCase } from '../../../convex/lib/addressCase';

/** The contacts as a CSV: one row per owner, the mailing address split for a mail merge, phones and emails where unlocked. */
export function outreachCsv(rows: OutreachContact[]): string {
  return toCsv(
    ['Name', 'Company', 'Decision maker', 'Title', 'Phone', 'Phone type', 'Phone line', 'DNC', 'Litigator', 'Other phones', 'Email', 'Status', 'Note', 'Mailing address', 'Mailing city', 'Mailing state', 'Mailing zip', 'Property address', 'Property value', 'Properties', 'Total value', 'Type', 'Why', 'Signals', 'Research', 'Research sources'],
    // An owner with a home posted for foreclosure isn't contacted, so they aren't in a file made to contact people from.
    rows.filter((r) => !r.hold).map((r) => [
      r.name,
      r.company ?? '',
      r.person?.name ?? '',
      r.person?.title ?? '',
      r.phones[0] ? phoneText(r.phones[0].number) : '',
      r.phones[0]?.type ?? '',
      r.phones[0]?.line ?? '',
      [r.phones[0]?.dnc ? 'yes' : r.phones[0]?.unchecked ? 'not checked' : '', r.phones[0]?.marked].filter(Boolean).join(', '),
      r.phones[0]?.litigator ? 'yes' : '',
      r.phones.slice(1).map((p) => `${phoneText(p.number)}${p.line ? ` (${p.line})` : ''}${p.dnc ? ' (DNC)' : p.unchecked ? ' (DNC not checked)' : ''}${p.litigator ? ' (litigator)' : ''}${p.marked ? ` (${p.marked})` : ''}`).join(' '),
      r.emails.map((e) => e.marked ? `${e.email} (${e.marked})` : e.email).join(' '),
      STATUS_LABEL[r.status] ?? r.status,
      r.note ?? '',
      tidyCase(r.mailing.address) ?? '',
      tidyCase(r.mailing.city) ?? '',
      r.mailing.state ?? '',
      r.mailing.zip?.slice(0, 5) ?? '',
      tidyCase(r.property?.address) ?? '',
      r.property?.valueCents ? Math.round(r.property.valueCents / 100) : '',
      r.properties,
      Math.round(r.totalValueCents / 100),
      r.kinds.join(', '),
      r.why,
      r.signals.map((s) => `${s.kind} ${s.date.slice(0, 10)}`).join(' '),
      r.research?.answer ?? '',
      r.research?.sources.map((s) => s.url).join(' ') ?? '',
    ]),
  );
}

/** The lookup's Do Not Call scrub checks only an owner's best few numbers (convex/lib/skipTrace.ts CHECK_AT_MOST). */
const SCRUBBED_AT_MOST = 3;

/** Why an owner is left off a texting list, most common worry first. */
export const TEXT_LEFT_OUT = {
  hold: 'property posted for foreclosure, do not contact',
  none: 'no phone number found yet',
  unchecked: 'number not checked against the Do Not Call list',
  flagged: 'on a Do Not Call list, or a known litigator',
  landline: 'no mobile number',
} as const;
export type TextLeftOut = keyof typeof TEXT_LEFT_OUT;

/**
 * The one number an owner can be texted at, or why there is none. Strict on purpose: only a mobile, only one the
 * Do Not Call scrub actually looked at (it ran, and the number is among the few it checks; a number copied from a
 * related owner was scrubbed there), never one flagged Do Not Call or as a litigator's, never a made-up practice number.
 */
export function textNumber(r: OutreachContact): { phone: string } | { leftOut: TextLeftOut } {
  if (r.hold) return { leftOut: 'hold' };
  const cell = r.enrichment.phone;
  if (r.phones.length === 0 || cell?.simulated) return { leftOut: 'none' };
  const scrubbed = cell?.source === 'shared' || (cell?.tries ?? []).some((t) => t.source === 'tracerfy-dnc' && (t.outcome === 'hit' || t.outcome === 'miss'));
  if (!scrubbed || r.phones.every((p) => p.unchecked)) return { leftOut: 'unchecked' };
  const checked = r.phones.slice(0, SCRUBBED_AT_MOST);
  const mobiles = checked.filter((p) => p.type === 'mobile');
  if (mobiles.length === 0) return { leftOut: 'landline' };
  const ok = mobiles.find(callOk);
  return ok ? { phone: ok.number } : { leftOut: 'flagged' };
}

/** "COLE JANE M" or "Cole, Jane" → first and last, for a person; a company has neither. */
function firstLast(r: OutreachContact): { first: string; last: string } {
  const person = r.person?.name ?? (r.company ? '' : r.name);
  const parts = (tidyCase(person) ?? '').replace(/,/g, ' ').split(/\s+/).filter((w) => w && !/^(&|and)$/i.test(w));
  if (parts.length < 2) return { first: parts[0] ?? '', last: '' };
  // A person the roll named is "LAST FIRST MIDDLE"; one a lookup named is "First Last".
  return r.person?.name ? { first: parts[0], last: parts[parts.length - 1] } : { first: parts[1], last: parts[0] };
}

/**
 * The owners who can be texted, as the file a texting service takes: one row an owner, one mobile each. `blocked` are
 * numbers on our own or an uploaded Do Not Call list (outreach:textBlocked). Also says who was left out, and why.
 */
export function textingCsv(rows: OutreachContact[], blocked: Iterable<string> = [], listName = ''): { csv: string; kept: number; leftOut: Partial<Record<TextLeftOut, number>> } {
  const no = new Set(blocked);
  const leftOut: Partial<Record<TextLeftOut, number>> = {};
  const seen = new Set<string>();
  const out: Array<Array<string | number>> = [];
  for (const r of rows) {
    const t = textNumber(r);
    const why = 'leftOut' in t ? t.leftOut : no.has(t.phone) ? 'flagged' : undefined;
    if (why || !('phone' in t)) {
      if (why) leftOut[why] = (leftOut[why] ?? 0) + 1;
      continue;
    }
    // One text a number, however many owners share it (a couple, a person and their LLC).
    if (seen.has(t.phone)) continue;
    seen.add(t.phone);
    const { first, last } = firstLast(r);
    out.push([first, last, r.company ?? '', phoneText(t.phone), tidyCase(r.property?.address) ?? '', tidyCase(r.mailing.city) ?? '', r.mailing.state ?? '', listName]);
  }
  return { csv: toCsv(['First name', 'Last name', 'Company', 'Mobile', 'Property', 'Mailing city', 'Mailing state', 'List'], out), kept: out.length, leftOut };
}

/** The numbers a texting export would use, to ask the backend about before it is made. */
export const textNumbers = (rows: OutreachContact[]): string[] => [...new Set(rows.flatMap((r) => { const t = textNumber(r); return 'phone' in t ? [t.phone] : []; }))];

/** "212 owners in the file. Left out: 40 no mobile number; 12 on a Do Not Call list, or a known litigator." */
export function textingSummary(kept: number, leftOut: Partial<Record<TextLeftOut, number>>): string {
  const parts = (Object.keys(TEXT_LEFT_OUT) as TextLeftOut[]).filter((k) => leftOut[k]).map((k) => `${leftOut[k]!.toLocaleString('en-US')} ${TEXT_LEFT_OUT[k]}`);
  const file = kept === 0 ? 'Nobody on this list can be texted yet, so no file was made.' : `${kept.toLocaleString('en-US')} ${kept === 1 ? 'owner is' : 'owners are'} in the texting file.`;
  return `${file}${parts.length ? ` Left out: ${parts.join('; ')}.` : ''}${kept ? ' These owners have not asked to hear from you: the texting rules apply to whoever sends.' : ''}`;
}

/** Hands the browser a file to save. */
export function download(name: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** "shopping-center-owners-midland.csv" */
export const csvName = (title: string) =>
  `${title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}.csv`;
