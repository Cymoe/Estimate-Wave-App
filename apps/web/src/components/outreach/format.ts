import { callOk } from '../../../convex/lib/ownerText';
import type { OutreachContact, OutreachField } from '../../lib/api';
import { prospectGuide } from '../../lib/prospectGuide';
import { tidyCase } from '../../../convex/lib/addressCase';
import { acresText } from '../../../convex/lib/outreach';
import { contactSource } from '../../../convex/lib/fieldPlan';

type ParcelSize = { acres?: number; tractAcres?: number };
export const sharedTract = (p: ParcelSize): p is ParcelSize & { tractAcres: number } =>
  p.tractAcres !== undefined && p.tractAcres !== p.acres;
export function parcelSize(p: ParcelSize) {
  if (sharedTract(p)) {
    const share = p.acres !== undefined ? `owner’s share ${acresText(p.acres)}` : 'share unknown';
    return `${acresText(p.tractAcres)} total · ${share}`;
  }
  return p.acres !== undefined ? acresText(p.acres) : '';
}

/** The mailing line as a letter would carry it: "1 Main St, Dallas, TX, 75201" (the roll's capitals tidied). */
export const mailingLine = (m: { address?: string; city?: string; state?: string; zip?: string }) =>
  [tidyCase(m.address), [[tidyCase(m.city), m.state].filter(Boolean).join(', '), m.zip?.slice(0, 5)].filter(Boolean).join(' ')].filter(Boolean).join(', ');

/**
 * An address a source sends on one line, as an envelope has it: the state's filings give "…, MIDLAND, TX, 79701", with
 * a comma between the state and the zip that nobody writes.
 */
export const oneLineAddress = (address: string | undefined) => tidyCase(address)?.replace(/,\s*([A-Za-z]{2}),\s*(\d{5}(?:-\d{4})?)\s*$/, (_all, state: string, zip: string) => `, ${state.toUpperCase()} ${zip}`);

/** "4325550100" → "(432) 555-0100". */
export const phoneText = (n: string) => (n.length === 10 ? `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}` : n);

const PHONE_TYPE: Record<string, string> = { mobile: 'mobile', landline: 'landline', voip: 'VoIP', unknown: '' };
/** "mobile · personal", "landline · work": the type, then whose line it is when known. */
export const phoneKind = (p: { type: string; line?: string }) => [PHONE_TYPE[p.type] ?? p.type, p.line].filter(Boolean).join(' · ');

/** "batchdata" → "BatchData", "tx-comptroller" → "Texas Comptroller". */
export const sourceName = (s: string) =>
  contactSource(s)?.label ?? ({
    csv: 'your list',
    roll: 'the appraisal roll',
    district: 'the appraisal district',
    permits: 'city permits',
    leadpost: 'LeadPost',
    spur: 'Spur',
    propwire: 'PropWire',
    leadsbyalex: 'Leads by Alex',
    exa: 'Exa',
    'exa-account': 'Exa (your account)',
    treg: 'Treg',
    quickenrich: 'QuickEnrich',
    'treg-company': 'Treg company lookup',
    'treg-verify': 'Treg email verification',
    linked: 'Owner and portfolio search',
    leadocean: 'LeadOcean',
    emailvalidation: 'EmailValidation',
    bouncelayer: 'BounceLayer',
    reoon: 'Reoon',
    'zerobounce-free': 'ZeroBounce (free allowance)',
    batchdata: 'BatchData',
    hunter: 'Hunter',
    'leadmagic-mobile': 'the LeadMagic mobile finder',
    'tx-comptroller': 'Texas Comptroller',
    cobalt: 'State registry (Cobalt)',
    zerobounce: 'ZeroBounce',
    twilio: 'the carrier (Twilio)',
    trestle: 'the contact check (Trestle)',
    'tracerfy-dnc': 'the Do Not Call scrub (Tracerfy)',
    claude: 'the web',
    shared: 'a related owner (no charge)',
    'saved-contact': 'Saved contact results',
    'officer-records': 'Related officer records',
  })[s] ?? s;

export { callOk };

/** A linked business opens its call record. Only that dialog may offer to dial after the live checks. */
export const historyOnly = (row: OutreachContact) => {
  const phone = row.phones.find(p => row.key === `business:${p.number}`) ?? row.phones[0];
  return row.prospectStatus === 'do_not_call' || row.prospectStatus === 'wrong_number' || row.prospectStatus === 'not_interested' || !phone || !callOk(phone);
};

/** Display-only fallbacks for the existing columns. Never turn a prompt into a lookup result. */
export function tableBrief(row: OutreachContact) {
  if (!row.prospectNotes && !row.prospectContactName) return;
  const guide = row.prospectId && historyOnly(row) ? undefined : prospectGuide(row.prospectNotes);
  const ask = !row.person && !row.prospectContactName && row.enrichment.person.status === 'locked' ? guide?.ask : undefined;
  // Named briefs use "Name, title". A role alone isn't a decision maker.
  const named = ask?.match(/^([^,]+), (.+)$/);
  const note = guide && !row.research && (!row.enrichment.research || row.enrichment.research.status === 'locked')
    ? [guide.question, guide.detail].filter(Boolean).join(' ')
    : undefined;
  return { name: row.prospectContactName || named?.[1], title: named?.[2], role: named ? undefined : ask, note };
}

/** The sources refresh about monthly, so a "none found" is worth another try after this long. */
export const TRY_AGAIN_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** When a "none found" cell is due another try. */
export const tryAgainFrom = (c: { status: string; at?: string }) => (c.status === 'none' && c.at ? new Date(Date.parse(c.at) + TRY_AGAIN_DAYS * DAY_MS) : undefined);
/** The server's note on a free search its limit cut short: that owner is not finished, so there is no month to wait. */
const FREE_LIMIT = 'Free search limit reached';
/** A "none found" old enough to try again (one with no date is). */
export const dueAgain = (c: { status: string; at?: string; tries?: Array<{ note?: string }> }, now = Date.now()) => c.status === 'none' && (!c.at || c.tries?.some((t) => t.note === FREE_LIMIT) || now >= Date.parse(c.at) + TRY_AGAIN_DAYS * DAY_MS);
/** Finished, but a free search was used up for the day: nothing found yet, not a failure. The next Find includes it. */
export const cutShort = (c: { status: string; error?: string }) => c.status === 'failed' && !!c.error?.includes('A free search hit its limit');
/** A source answered, but not clearly about this person, and had nothing to show. The same words as the server's IDENTITY_REVIEW. */
const NOT_THEIRS = 'The returned identity needs review. Check Lookup costs before retrying.';
export const notTheirs = (c: { status: string; error?: string }) =>
  c.status === 'failed' && !!c.error?.endsWith(NOT_THEIRS) && c.error.split('; ').every((part) => part.endsWith(NOT_THEIRS));
/** Written as failed so the next Find asks again, but nothing went wrong. */
export const foundNothing = (c: { status: string; error?: string }) => cutShort(c) || notTheirs(c);
/** An email or phone label that only says a check is still to come. */
export const markColor = (marked?: string) => (marked === 'not verified yet' ? 'text-amber-300' : 'text-red-400');
type LookupCell = { status: string; at?: string; retrySources?: string[]; unchecked?: boolean; tries?: Array<{ note?: string }> };
/** During the monthly wait, only the sources offered by the server for this field may run. */
export const newSourcesOnly = (c: LookupCell, now = Date.now()): string[] =>
  (c.status === 'none' || c.status === 'failed') && c.retrySources?.length && !dueAgain(c, now) ? c.retrySources : [];
/** Include recent misses only if this field has an untried source. */
export const openToLook = (c: LookupCell, now = Date.now()) =>
  c.status === 'locked' || c.status === 'failed' || !!c.unchecked || dueAgain(c, now) || newSourcesOnly(c, now).length > 0;
/** Only request unanswered fields, preserving each field's own refresh window. */
export function lookupFields(row: OutreachContact): OutreachField[] {
  const fields: OutreachField[] = [];
  if (row.company && openToLook(row.enrichment.person)) fields.push('person');
  if (openToLook(row.enrichment.phone)) fields.push('phone');
  if (openToLook(row.enrichment.email)) fields.push('email');
  return fields;
}
/** Nobody to call: no phone found, or every number found is Do Not Call or a litigator. The mailing address is always there. */
export const mailOnly = (r: { phones: Array<{ dnc?: boolean; litigator?: boolean; unchecked?: boolean; marked?: string }>; enrichment: { phone: { status: string } } }) =>
  r.enrichment.phone.status === 'none' || (r.enrichment.phone.status === 'found' && r.phones.length > 0 && !r.phones.some(p => callOk(p) || p.unchecked));

/**
 * Looked up, and nothing to call or write to: no number worth calling and no email. With real sources this is a
 * large share of any list, so it has a look of its own (quiet, the mailing address doing the talking) rather than a
 * row of misses. One not looked up yet isn't this: it still has a lookup to run.
 */
export const nobodyToReach = (r: { phones: Array<{ dnc?: boolean; litigator?: boolean; unchecked?: boolean; marked?: string }>; emails: unknown[]; enrichment: { phone: { status: string } } }) => mailOnly(r) && r.emails.length === 0;

/** How an owner can be reached now: a number to call, else an email, else (looked up, nothing found) the mail; not looked up yet is none of these. */
export type Reach = 'call' | 'email' | 'mail' | 'open';
export const reachOf = (r: { phones: Array<{ dnc?: boolean; litigator?: boolean; unchecked?: boolean; marked?: string }>; emails: unknown[]; enrichment: { phone: { status: string } } }): Reach =>
  r.phones.some(callOk) ? 'call' : r.emails.some(e => !(e as { marked?: string }).marked) ? 'email' : mailOnly(r) ? 'mail' : 'open';

/** "the appraisal roll and city permits", for a person two or more sources agree on. */
export const sourceList = (sources: string[]) => {
  const names = sources.map(sourceName);
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

/**
 * The county clerk's deed records for an owner, where the deed of trust names who signed for the company.
 * Midland's opens on the owner's name; Ector's, Lubbock's and Taylor's clerks open on their own search page (it asks
 * you to accept its terms first), so the name is typed there: `named` says which.
 */
export const deedSearch = (owner: string, county = 'Midland'): { url: string; named: boolean } | undefined =>
  county === 'Midland'
    ? { url: `https://midland.tx.publicsearch.us/results?department=RP&limit=50&offset=0&searchOcrText=false&searchType=quickSearch&searchValue=${encodeURIComponent(owner)}`, named: true }
    : county === 'Ector'
      ? { url: 'https://ectorcountytx-web.tylerhost.net/web/', named: false }
      : county === 'Lubbock'
        ? { url: 'https://erecord.lubbockcounty.gov/recorder/web/', named: false }
        : county === 'Taylor'
          ? { url: 'https://taylorcountytx-web.tylerhost.net/web/', named: false }
          : undefined;
/** The deed search's address, for Midland's links that open on the name. */
export const deedSearchUrl = (owner: string, county = 'Midland') => deedSearch(owner, county)?.url;

/** What a running lookup is doing, for its cell: "Asking the Texas Comptroller". */
/** How long a lookup can sit before its first source without looking stuck: after that it says it's waiting its turn. */
export const QUEUED_AFTER_MS = 20_000;
export const askingText = (s?: string, since?: string) =>
  s
    ? ({
        roll: 'Reading the appraisal roll',
        'free-limit': 'Finishing up',
        district: 'Checking who owns it today',
        permits: 'Reading city permits',
        linked: 'Checking related owner records',
        'saved-contact': 'Checking saved contact results',
        'officer-records': 'Checking related officer records',
        leadocean: 'Searching with LeadOcean',
        exa: 'Searching with Exa',
        treg: 'Searching with Treg',
        'tx-comptroller': 'Asking the Texas Comptroller',
        cobalt: 'Asking the state registry',
        batchdata: 'Asking BatchData',
        tracerfy: 'Asking Tracerfy',
        enformion: 'Asking EnformionGO',
        hunter: 'Asking Hunter',
        leadmagic: 'Asking LeadMagic',
        'leadmagic-mobile': 'Asking LeadMagic for the mobile',
        trestle: 'Checking the lines',
        twilio: 'Checking the lines',
        'tracerfy-dnc': 'Do Not Call scrub',
        zerobounce: 'Checking the email',
        claude: 'Reading the web',
      }[s] ?? `Asking ${sourceName(s)}`)
    : since && Date.now() - Date.parse(since) > QUEUED_AFTER_MS
      ? 'Waiting its turn'
      : 'Starting';

/** Each status in words. Only New, In Leads and Skipped are set now; the rest are earlier statuses some rows still have. */
export const STATUS_LABEL: Record<string, string> = {
  new: 'New',
  lead: 'In Leads',
  skip: 'Skipped',
  no_answer: 'No answer',
  callback: 'Call back',
  interested: 'Interested',
  not_interested: 'Not interested',
  client: 'Client',
  sent: 'Sent',
  done: 'Done',
};

/** A lead's stage as Leads names it, for an owner already sent: "Contacted", "Estimate Sent", "Job sold". */
export const LEAD_STAGE: Record<string, string> = {
  new: 'New lead',
  no_answer: 'No answer',
  contacted: 'Contacted',
  scheduled: 'Estimate scheduled',
  quoted: 'Estimate sent',
  won: 'Job sold',
  lost: 'Lost',
};

/** True when any of an owner's answers came from the stand-in, not a real source. */
export const isSimulated = (r: { enrichment: Record<string, { simulated?: boolean } | undefined> }) => Object.values(r.enrichment).some((c) => c?.simulated);

/** "Texted Dec 25", under the name of someone texted by hand. */
export const textedText = (at: string) => `Texted ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;

/** Where email outreach stands with an owner, in a few words for under their name: "Emailed Nov 12", "Replied Nov 13". */
export function emailStateText(e?: { state: string; at: string }): string | undefined {
  if (!e) return undefined;
  const day = new Date(e.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  switch (e.state) {
    case 'scheduled':
      return 'Email scheduled';
    case 'emailed':
      return `Emailed ${day}`;
    case 'replied':
      return `Replied ${day}`;
    case 'opted_out':
      return 'Unsubscribed';
    default:
      return undefined;
  }
}
