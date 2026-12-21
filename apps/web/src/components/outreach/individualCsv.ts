import { parseCsv } from '../../../convex/lib/ads';
import { toCsv } from '../../../convex/lib/signals';
import {
  validEmail,
  validPhone,
  type IndividualProvider,
  type IndividualRow,
  type ReturnedContact,
} from '../../../convex/lib/individualProviders';

const safe = (s: string) => (/^[\s\p{Cc}]*[=+@-]/u.test(s) ? "'" + s : s.replace(/[\r\n]/g, ' '));
const header = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export function exportPeople(provider: IndividualProvider, rows: IndividualRow[]) {
  const id = provider.id === 'usaskips' ? 'id' : 'Owner Ref';
  const fields =
    provider.id === 'usaskips' ? ['street', 'city', 'state', 'zip'] : ['Mailing Address', 'Mailing City', 'Mailing State', 'Mailing Zip'];
  return toCsv(
    [id, 'First Name', 'Last Name', ...fields, ...(provider.property ? ['Property Address', 'County', 'Parcel Number'] : [])],
    rows.map((r) =>
      [
        r.ref,
        r.first,
        r.last,
        r.address,
        r.city,
        r.state,
        r.zip,
        ...(provider.property ? [r.property ?? '', r.county ?? '', r.parcel ?? ''] : []),
      ].map(safe),
    ),
  );
}
export const returnTemplate = (rows: IndividualRow[]) =>
  toCsv(
    ['Owner Ref', 'First Name', 'Last Name', 'Phone', 'Email', 'DNC', 'Litigator'],
    rows.map((r) => [r.ref, safe(r.first), safe(r.last), '', '', '', '']),
  );

export function importPeople(text: string, owners: IndividualRow[]): ReturnedContact[] {
  if (text.length > 2_000_000) throw Error('Choose a results CSV under 2 MB.');
  const [first, ...rows] = parseCsv(text).filter((r) => r.some((v) => v.trim()));
  if (!first || !rows.length || rows.length > owners.length) throw Error('Choose a CSV with one row per owner in this batch.');
  const columns = first.map(header);
  const find = (labels: string[]) => labels.map((k) => columns.indexOf(k)).find((i) => i >= 0) ?? -1;
  const key = find(['ownerref', 'outreachref', 'inputid', 'customid', 'id']);
  const phone = find([
    'phone',
    'phonenumber',
    'unverifiedphonenumber',
    'primaryphone',
    'primaryphonenumber',
    'mobile',
    'mobile1',
    'phone1',
    'phone1number',
    'mobilephone',
    'cellphone',
    'phonenumber1',
    'phone01',
  ]);
  const email = find([
    'email',
    'emailaddress',
    'verifiedemailaddress',
    'email1',
    'emailaddress1',
    'primaryemail',
    'email01',
    'personalemail',
  ]);
  if (key < 0 || (phone < 0 && email < 0))
    throw Error('Use the results template with Owner Ref and Phone or Email. Never match by row order.');
  if ([key, phone, email].some((i) => i >= 0 && columns.lastIndexOf(columns[i]) !== i)) throw Error('Remove duplicate column names.');
  const byKey = new Map(owners.map((r) => [r.ref, r]));
  const seen = new Set<string>();
  return rows.map((r, i) => {
    const ref = r[key]?.trim(),
      owner = byKey.get(ref);
    const error = (message: string) => Error('Row ' + (i + 2) + ' · ' + message);
    if (r.length !== columns.length || !owner || seen.has(ref)) throw error('Malformed row, duplicate or unknown owner reference.');
    seen.add(ref);
    for (const [col, value] of [
      ['firstname', owner.first],
      ['lastname', owner.last],
      ['mailingaddress', owner.address],
      ['mailingzip', owner.zip],
    ]) {
      const actual = r[columns.indexOf(col)]?.trim();
      if (actual && actual.toLowerCase() !== safe(value).toLowerCase())
        throw error('The owner details changed. Check against the original batch.');
    }
    const blocked = columns.some(
      (label, index) =>
        /dnc|donotcall|litigat|tcpa|suppress|optout/.test(label) && !/^(?:|no|n|0|false|clear|not listed)$/i.test(r[index].trim()),
    );
    const num = owner.phoneNeeded && !blocked ? r[phone]?.trim() : undefined;
    const mail = owner.emailNeeded ? r[email]?.trim() : undefined;
    if (num && !validPhone(num)) throw error('Enter one US phone or leave it blank.');
    if (mail && !validEmail(mail)) throw error('Enter one email or leave it blank.');
    return { ref, ...(num ? { phone: validPhone(num) } : {}), ...(mail ? { email: validEmail(mail) } : {}), blocked };
  });
}
