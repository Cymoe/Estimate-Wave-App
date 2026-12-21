import { availableRows, providers, type IndividualRow } from '../../../../convex/lib/individualProviders';
import { exportPeople, importPeople, returnTemplate } from '../individualCsv';
const a: IndividualRow = {
  ref: 'R100',
  first: 'Robin',
  last: 'Example',
  address: '1 Test, Apt 2',
  city: 'Midland',
  state: 'TX',
  zip: '79706',
  parcel: 'R12345',
  county: 'Midland',
  property: 'Unnumbered',
  phoneNeeded: true,
  emailNeeded: true,
};
const b: IndividualRow = { ...a, ref: 'R102', first: 'Sam', phoneNeeded: false };

test('each export omits unneeded parcel details and has a stable return key', () => {
  expect(providers.map((p) => availableRows(p, p.cap, 0))).toEqual([142, 33, 10, 25, 25]);
  for (const p of providers) {
    const csv = exportPeople(p, [a]);
    expect(csv).toContain('R100,Robin,Example,"1 Test, Apt 2"');
    expect(csv.includes('R12345')).toBe(p.property);
    expect(csv.startsWith('id,')).toBe(p.id === 'usaskips');
    expect(availableRows(p, p.cap, p.cap)).toBe(0);
    expect(availableRows(p, p.cap + 1, 0)).toBe(0);
  }
  expect(exportPeople(providers[0], [{ ...a, address: '=danger()' }])).toContain("'=danger()");
  expect(importPeople(returnTemplate([a, b]), [a, b])).toEqual([
    { ref: a.ref, blocked: false },
    { ref: b.ref, blocked: false },
  ]);
});
test('accepts reordered provider rows, drops flagged and already filled phones', () => {
  const csv =
    '\uFEFFid,Mobile 1,Email 1,Phone DNC,Known Litigator\r\nR102,4325550114,a@example.com,,\r\nR100,4325550115,b@example.com,no,YES';
  expect(importPeople(csv, [a, b])).toEqual([
    { ref: b.ref, email: 'a@example.com', blocked: false },
    { ref: a.ref, email: 'b@example.com', blocked: true },
  ]);
  expect(importPeople('Owner Ref,Unverified Phone Number,Verified Email Address\nR100,+1 432-555-0152,A@EXAMPLE.com', [a])).toEqual([
    { ref: a.ref, phone: '4325550152', email: 'a@example.com', blocked: false },
  ]);
});
test('rejects invalid keys, conflicting identities and unsafe data instead of guessing', () => {
  for (const bad of [
    'Phone\n4325550123',
    'Owner Ref,Email\nR100,a@b.com\nR100,b@c.com',
    'Owner Ref,First Name,Email\nR100,Other,a@example.com',
    'id,phone\nmissing,4325550111',
    'id,email\nR100,not-an-email',
    'id,phone\nR100,=4325550111',
    'id,email,email\nR100,a@b.com,b@c.com',
  ]) {
    expect(() => importPeople(bad, [a, b])).toThrow();
  }
});
