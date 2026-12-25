import { askingText, callOk, cutShort, foundNothing, mailingLine, newSourcesOnly, notTheirs, oneLineAddress, openToLook, parcelSize, reachOf, sourceName } from '../format';
import { IDENTITY_REVIEW } from '../../../../convex/lib/skipTrace';

it('limits recent misses to untried sources until the exact monthly refresh boundary', () => {
  const miss = { status: 'none', at: '2026-01-01T00:00:00Z' };
  const refresh = Date.parse('2026-01-31T00:00:00Z');
  const eligible = { ...miss, retrySources: ['usaskips', 'skipreach'] };
  expect(openToLook(miss, refresh - 1)).toBe(false);
  expect(openToLook({ ...miss, retrySources: [] }, refresh - 1)).toBe(false);
  expect(openToLook(eligible, refresh - 1)).toBe(true);
  expect(newSourcesOnly(eligible, refresh - 1)).toEqual(eligible.retrySources);
  expect(openToLook(miss, refresh)).toBe(true);
  expect(newSourcesOnly(eligible, refresh)).toEqual([]);
  expect(newSourcesOnly({ ...eligible, at: undefined }, refresh)).toEqual([]);
  for (const status of ['found', 'running']) {
    expect(openToLook({ ...eligible, status }, refresh - 1)).toBe(false);
    expect(newSourcesOnly({ ...eligible, status }, refresh - 1)).toEqual([]);
  }
});

it.each([['exa', 'Exa'], ['treg', 'Treg']])('names %s in results and live progress', (key, name) => {
  expect(sourceName(key)).toBe(name);
  expect(askingText(key)).toBe(`Searching with ${name}`);
});

describe('addresses on one line', () => {
  it('writes a mailing address as an envelope has it: no comma between the state and the zip', () => {
    expect(mailingLine({ address: '600 ILLINOIS AVE', city: 'MIDLAND', state: 'TX', zip: '79701-4321' })).toBe('600 Illinois Ave, Midland, TX 79701');
    // Whatever is missing leaves no stray comma or space.
    expect(mailingLine({ address: 'PO BOX 9', city: 'DALLAS', state: 'TX' })).toBe('PO Box 9, Dallas, TX');
    expect(mailingLine({ address: '1 MAIN ST', zip: '75201' })).toBe('1 Main St, 75201');
    expect(mailingLine({ city: 'MIDLAND', state: 'TX', zip: '79701' })).toBe('Midland, TX 79701');
    expect(mailingLine({})).toBe('');
  });

  it("tidies the address a state filing gives for a decision maker, which has a comma before the zip", () => {
    expect(oneLineAddress('100 W WALL ST, MIDLAND, TX, 79701')).toBe('100 W Wall St, Midland, TX 79701');
    expect(oneLineAddress('1 MAIN ST STE 400, DALLAS, TX, 75201-1234')).toBe('1 Main St Ste 400, Dallas, TX 75201-1234');
    // Already right, or not that shape: left as it is.
    expect(oneLineAddress('100 W Wall St, Midland, TX 79701')).toBe('100 W Wall St, Midland, TX 79701');
    expect(oneLineAddress('PO BOX 9')).toBe('PO Box 9');
    expect(oneLineAddress(undefined)).toBeUndefined();
  });
});

it('distinguishes full parcel size from the recorded ownership share without estimating a missing share', () => {
  expect(parcelSize({})).toBe('');
  expect(parcelSize({ acres: 1 })).toBe('1 acre');
  expect(parcelSize({ acres: 4, tractAcres: 4 })).toBe('4 acres');
  expect(parcelSize({ tractAcres: 8 })).toBe('8 acres total · share unknown');
  expect(parcelSize({ acres: 4.125, tractAcres: 8.25 })).toBe('8.25 acres total · owner’s share 4.125 acres');
});

it('opens an owner again at once when the free searches were cut short', () => {
  const at = new Date().toISOString();
  expect(openToLook({ status: 'none', at, tries: [{ note: 'Free search limit reached' }] })).toBe(true);
  expect(openToLook({ status: 'none', at, tries: [{ note: 'No match' }] })).toBe(false);
  expect(askingText('free-limit')).toBe('Finishing up');
});

test('a phone or email that may be someone else never counts as ready to use', () => {
  const marked = 'listed under another name, may be someone else';
  expect(callOk({ marked })).toBe(false);
  expect(reachOf({ phones: [{ marked }], emails: [{ marked }], enrichment: { phone: { status: 'found' } } })).toBe('mail');
});

test('a used-up free search is nothing found yet, not a failure, and the next Find still includes it', () => {
  const error = 'A free search hit its limit, so it was skipped. Try again later to include it. Paid searches that already missed are not bought again.';
  expect(cutShort({ status: 'failed', error })).toBe(true);
  expect(cutShort({ status: 'failed', error: 'HTTP 500' })).toBe(false);
  expect(openToLook({ status: 'failed' })).toBe(true);
});

test('an answer that is not clearly this person is nothing found, but any real error stays a failure', () => {
  const failed = (error?: string) => ({ status: 'failed', error });
  const review = 'skipmatch: ' + IDENTITY_REVIEW;
  expect(notTheirs(failed(review))).toBe(true);
  expect(notTheirs(failed(IDENTITY_REVIEW))).toBe(true);
  expect(foundNothing(failed(review + '; usaskips: ' + IDENTITY_REVIEW))).toBe(true);
  for (const error of [undefined, 'HTTP 500', 'tracerfy: HTTP 500; ' + review, review + '; tracerfy: HTTP 500', 'Tracerfy is out of credit. This lookup waits for your approval.'])
    expect(foundNothing(failed(error))).toBe(false);
  expect(notTheirs({ status: 'none', error: review })).toBe(false);
});
