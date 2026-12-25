import type { OutreachContact } from '../../../lib/api';
import { outreachCsv } from '../outreachCsv';
import { textNumber } from '../../../../convex/lib/ownerText';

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

describe('the number to text', () => {
  it('takes the cleanest mobile, and notes what to know instead of leaving anyone out', () => {
    const m = (number: string, over = {}) => ({ number, type: 'mobile', source: 'x', ...over });
    expect(textNumber(owner('a'))).toEqual({ phone: '4325550100', notes: [] });
    // Nothing to text: no number, a practice one, or only a landline.
    expect(textNumber(owner('b', { phones: [] }))).toBeUndefined();
    expect(textNumber(owner('c', { enrichment: { phone: { ...scrubbed, simulated: true } } }))).toBeUndefined();
    expect(textNumber(owner('d', { phones: [m('4325550111', { type: 'landline' })] }))).toBeUndefined();
    // A clean number comes before a noted one, wherever it is.
    expect(textNumber(owner('e', { phones: [m('4325550113', { litigator: true }), m('4325550112', { dnc: true }), m('4325550114')] }))).toEqual({ phone: '4325550114', notes: [] });
    // With no clean one, the least noted comes up, and says so.
    expect(textNumber(owner('f', { phones: [m('4325550113', { litigator: true }), m('4325550112', { dnc: true })] }))).toEqual({ phone: '4325550112', notes: ['On the Do Not Call list'] });
    expect(textNumber(owner('g', { phones: [m('4325550115', { marked: 'reported deceased' })] }))!.notes).toEqual(['Reported deceased']);
    // The scrub never ran, or never looked that far down.
    expect(textNumber(owner('h', { enrichment: { phone: { status: 'found' } } }))!.notes).toEqual(['Not checked against the Do Not Call list']);
    const fourth = [1, 2, 3].map((n) => m(`432555020${n}`, { type: 'landline' })).concat(m('4325550204'));
    expect(textNumber(owner('i', { phones: fourth }))).toEqual({ phone: '4325550204', notes: ['Not checked against the Do Not Call list'] });
    expect(textNumber(owner('j', { enrichment: { phone: { status: 'found', source: 'shared' } } }))!.notes).toEqual([]);
  });

  it('the ordinary export shows the litigator flag too', () => {
    const csv = outreachCsv([owner('a', { phones: [{ number: '4325550100', type: 'mobile', litigator: true, source: 'x' }, { number: '4325550101', type: 'mobile', litigator: true, source: 'x' }] })]);
    expect(csv.split('\n')[0]).toContain('DNC,Litigator,Other phones');
    expect(csv.split('\n')[1]).toContain('(432) 555-0100,mobile,,,yes,(432) 555-0101 (litigator)');
  });
});
