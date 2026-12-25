import type { OutreachContact } from '../../../lib/api';
import { outreachCsv, textingCsv, textingSummary, textNumber, textNumbers } from '../outreachCsv';

const scrubbed = { status: 'found', tries: [{ source: 'batchdata', outcome: 'hit' }, { source: 'tracerfy-dnc', outcome: 'hit', note: '1 of 1 clear' }] };
const owner = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    key: `k-${id}`,
    name: 'COLE JANE M',
    mailing: { address: '1 MAIN ST', city: 'DALLAS', state: 'TX', zip: '75201' },
    property: { parcelId: 'p1', address: 'ALL, SEC 17, BLK 39-T3S', useCode: 'D1', valueCents: 19_200_000 },
    properties: 1,
    totalValueCents: 19_200_000,
    why: 'Rural tract, 640 acres',
    kinds: ['land'],
    listIds: ['l1'],
    status: 'new',
    phones: [{ number: '4325550100', type: 'mobile', source: 'batchdata' }],
    emails: [],
    enrichment: { phone: scrubbed, email: { status: 'locked' }, person: { status: 'locked' }, research: { status: 'locked' } },
    signals: [],
    createdAt: '2026-11-05T15:00:00Z',
    ...over,
  }) as unknown as OutreachContact;

describe('the texting export', () => {
  it('leaves out an owner posted for foreclosure, from the texting file and the CSV', () => {
    const held = owner('z', { hold: 'Do not contact' });
    expect(textNumber(held)).toEqual({ leftOut: 'hold' });
    expect(textNumbers([held])).toEqual([]);
    expect(outreachCsv([held, owner('a')]).split('\n')).toHaveLength(2);
  });

  it('takes one checked, unflagged mobile an owner, and says why anyone else is left out', () => {
    expect(textNumber(owner('a'))).toEqual({ phone: '4325550100' });
    // No number yet, or only a practice one.
    expect(textNumber(owner('b', { phones: [] }))).toEqual({ leftOut: 'none' });
    expect(textNumber(owner('c', { enrichment: { phone: { ...scrubbed, simulated: true } } }))).toEqual({ leftOut: 'none' });
    // The Do Not Call scrub never ran, or failed: the number isn't known to be clear.
    expect(textNumber(owner('d', { enrichment: { phone: { status: 'found', tries: [{ source: 'tracerfy-dnc', outcome: 'error' }] } } }))).toEqual({ leftOut: 'unchecked' });
    expect(textNumber(owner('e', { enrichment: { phone: { status: 'found' } } }))).toEqual({ leftOut: 'unchecked' });
    // A number copied from a related owner was scrubbed there.
    expect(textNumber(owner('f', { enrichment: { phone: { status: 'found', source: 'shared' } } }))).toEqual({ phone: '4325550100' });
    // Landlines can't take a text; a flagged mobile is never used, a clean one after it is.
    expect(textNumber(owner('g', { phones: [{ number: '4325550111', type: 'landline', source: 'x' }] }))).toEqual({ leftOut: 'landline' });
    expect(textNumber(owner('h', { phones: [{ number: '4325550112', type: 'mobile', dnc: true, source: 'x' }] }))).toEqual({ leftOut: 'flagged' });
    expect(textNumber(owner('i', { phones: [{ number: '4325550113', type: 'mobile', litigator: true, source: 'x' }, { number: '4325550114', type: 'mobile', source: 'x' }] }))).toEqual({ phone: '4325550114' });
    // Only the few numbers the scrub looks at count: a fourth was never checked.
    const fourth = [1, 2, 3].map((n) => ({ number: `432555020${n}`, type: 'landline', source: 'x' })).concat({ number: '4325550204', type: 'mobile', source: 'x' });
    expect(textNumber(owner('j', { phones: fourth }))).toEqual({ leftOut: 'landline' });
  });

  it('writes the file a texting service takes, without anyone on our own Do Not Call list, one text a number', () => {
    const rows = [
      owner('a'),
      owner('b', { name: 'COLE JOHN', phones: [{ number: '4325550100', type: 'mobile', source: 'x' }] }),
      owner('c', { name: 'Lot Holdings LLC', company: 'Lot Holdings LLC', person: { name: 'Dana Reyes', source: 'tx-comptroller' }, phones: [{ number: '4325550300', type: 'mobile', source: 'x' }] }),
      owner('d', { phones: [{ number: '4325550400', type: 'mobile', source: 'x' }] }),
      owner('e', { phones: [] }),
    ];
    expect(textNumbers(rows)).toEqual(['4325550100', '4325550300', '4325550400']);
    const made = textingCsv(rows, ['4325550400'], 'Ranch owners');
    expect(made.kept).toBe(2);
    expect(made.leftOut).toEqual({ flagged: 1, none: 1 });
    const lines = made.csv.split('\n');
    expect(lines[0]).toBe('First name,Last name,Company,Mobile,Property,Mailing city,Mailing state,List');
    expect(lines[1]).toBe('Jane,Cole,,(432) 555-0100,"All, Sec 17, Blk 39-T3S",Dallas,TX,Ranch owners');
    expect(lines[2]).toContain('Dana,Reyes,Lot Holdings LLC,(432) 555-0300');
    expect(lines).toHaveLength(3);
    expect(textingSummary(made.kept, made.leftOut)).toBe(
      '2 owners are in the texting file. Left out: 1 no phone number found yet; 1 on a Do Not Call list, or a known litigator. These owners have not asked to hear from you: the texting rules apply to whoever sends.',
    );
    expect(textingSummary(0, { unchecked: 3 })).toBe('Nobody on this list can be texted yet, so no file was made. Left out: 3 number not checked against the Do Not Call list.');
  });

  it('the ordinary export shows the litigator flag too', () => {
    const csv = outreachCsv([owner('a', { phones: [{ number: '4325550100', type: 'mobile', litigator: true, source: 'x' }, { number: '4325550101', type: 'mobile', litigator: true, source: 'x' }] })]);
    expect(csv.split('\n')[0]).toContain('DNC,Litigator,Other phones');
    expect(csv.split('\n')[1]).toContain('(432) 555-0100,mobile,,,yes,(432) 555-0101 (litigator)');
  });
});
