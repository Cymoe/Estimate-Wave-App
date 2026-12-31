import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AskListSheet } from '../AskListSheet';
import { setReadyCounties } from '../county';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const preview = jest.fn(async () => ({
  count: 1, total: 1, parcelCount: 3, truncated: false, limited: false,
  rows: [{
    key: 'tracts', name: 'Example LLC', mailing: { address: '9 Home Lane' },
    property: { address: 'Lot 17' }, properties: 3, totalValueCents: 12_000_000, why: '3 matching lots',
  }],
}));
const save = jest.fn(async () => {});
jest.mock('../../../lib/api', () => ({ outreachAPI: { lists: async () => [], preview: (...args: unknown[]) => preview(...(args as [])) } }));

let root: Root;
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text))!;
const click = async (text: string) => act(async () => button(text).click());
const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
async function open(county = 'Midland') {
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<AskListSheet open organizationId="o1" savedCounty={county} onClose={() => {}} onSave={save} onOpenList={() => {}} />));
  await click('Land');
}
afterEach(() => {
  act(() => root.unmount());
  localStorage.clear();
  setReadyCounties([]);
  jest.clearAllMocks();
});

describe('New list → Land', () => {
  it('previews all land, shows parcel information and lets the user narrow it before saving', async () => {
    await open();
    await click('All land owners');
    expect(preview).toHaveBeenCalledWith('o1', { county: 'Midland', who: 'land' });
    expect(document.querySelector('[data-testid="built"]')!.textContent).toContain('3 parcel records · 1 owner in Midland County');
    const sample = document.querySelector('[aria-label="Preview"]')!.textContent;
    expect(sample).toContain('3 parcels');
    expect(sample).toContain('Lot 17');
    expect(sample).not.toContain('9 Home Lane');
    expect(document.querySelector('[data-testid="county-switch"]')).toBeNull();
    await click('Edit land filters');
    for (const [key, value] of Object.entries({
      land: 'lot', landArea: '  Lot 17 ', minParcelAcres: '0.5', maxParcelAcres: '8', minValue: '20000.50', maxValue: '50000',
      years: '2', deedWithinDays: '1800', minParcels: '3', maxParcels: '7', minAcres: '10',
      landOwner: 'company', landMail: 'outside', zips: '10001, 10002 10001',
    })) field(key).value = value;
    field('exclusiveLand').checked = field('unimproved').checked = true;
    await click('Preview land owners');
    const definition = {
      county: 'Midland', who: 'land', land: 'lot', landArea: 'Lot 17',
      minParcelAcres: 0.5, maxParcelAcres: 8, minValueCents: 2000050, maxValueCents: 5000000,
      ownedForDays: 731, deedWithinDays: 1800, minParcels: 3, maxParcels: 7, minAcres: 10,
      landOwner: 'company', landMail: 'outside', zips: ['10001', '10002'], exclusiveLand: true, unimproved: true,
    };
    expect(preview).toHaveBeenLastCalledWith('o1', definition);
    expect(save).not.toHaveBeenCalled();
    await click('Edit land filters');
    expect(field('minValue').value).toBe('20000.5');
    expect(field('exclusiveLand').checked).toBe(true);
    await click('Preview land owners');
    await click('Save list');
    expect(save).toHaveBeenCalledWith(definition, expect.any(String));
  });

  it('gives each flood zone and wetland its own setting, and keeps them through save, reopen and clear', async () => {
    await open();
    await click('Customize land filters');
    const section = () => document.querySelector('details')!;
    expect(section().open).toBe(false);
    field('hazardMinPercent').value = '10';
    field('includeUnchecked').checked = true;
    await click('Preview land owners');
    // Neither means anything until a hazard is chosen.
    expect(preview).toHaveBeenLastCalledWith('o1', { county: 'Midland', who: 'land' });
    await click('Edit land filters');
    for (const [key, value] of Object.entries({ floodway: 'out', flood500: 'only', wetland: 'out', hazardMinPercent: '101' })) field(key).value = value;
    await click('Preview land owners');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('0 to 100');
    field('hazardMinPercent').value = '12.5';
    field('includeUnchecked').checked = true;
    await click('Preview land owners');
    const definition = { county: 'Midland', who: 'land', landHazards: { floodway: 'out', flood500: 'only', wetland: 'out' }, hazardMinPercent: 12.5, includeUnchecked: true };
    expect(preview).toHaveBeenLastCalledWith('o1', definition);
    expect(document.body.textContent).toContain('leaving out floodway, wetland · only land with 500-year flood zone · ignoring any under 12.5% of a parcel · including land not checked');
    await click('Edit land filters');
    expect(section().open).toBe(true);
    expect([field('floodway').value, field('flood100').value, field('flood500').value, field('hazardMinPercent').value, field('includeUnchecked').checked]).toEqual(['out', '', 'only', '12.5', true]);
    await click('Preview land owners');
    await click('Save list');
    expect(save).toHaveBeenCalledWith(definition, expect.any(String));
  });

  it('clears the flood and wetland settings with the rest', async () => {
    await open();
    await click('Customize land filters');
    field('playa').value = 'out';
    await click('Clear filters');
    expect(field('playa').value).toBe('');
    await click('Preview land owners');
    expect(preview).toHaveBeenLastCalledWith('o1', { county: 'Midland', who: 'land' });
  });

  it('shows the search totals separately from the preview and first saved page, including partial searches', async () => {
    await open();
    const row = { key: 'a', name: 'Example LLC', mailing: { address: '1 Oak St' }, property: { address: 'Lot 3' }, properties: 2, totalValueCents: 100, why: '2 parcels' };
    preview.mockResolvedValueOnce({ count: 500, total: 1234, parcelCount: 7890, truncated: true, limited: true, rows: [row] });
    await click('Vacant lot owners');
    const copy = document.querySelector('[data-testid="built"]')!.textContent;
    expect(copy).toContain('7,890+ parcel records · 1,234+ owners');
    expect(copy).toContain('Save to load the first 500 owners.');
    expect(copy).toContain('Partial results.');
    expect(copy).toContain('Previewing 1 owner.');
    expect(copy).not.toContain('count them all');
  });

  it('keeps the acreage preset separate from individual parcel size, catches reversed ranges and clears fields', async () => {
    await open();
    await click('Land owners with 10+ acres');
    await click('Edit land filters');
    expect(field('minAcres').value).toBe('10');
    expect(field('minParcelAcres').value).toBe('');
    field('minParcelAcres').value = '8';
    field('maxParcelAcres').value = '2';
    await click('Preview land owners');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Maximum acres');
    expect(preview).toHaveBeenCalledTimes(1);
    await click('Clear filters');
    await click('Preview land owners');
    expect(preview).toHaveBeenLastCalledWith('o1', { county: 'Midland', who: 'land' });
  });

  it('lets an owner retry a failed preview without losing their filters', async () => {
    await open();
    await click('Customize land filters');
    field('zips').value = '7970';
    await click('Preview land owners');
    expect(preview).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('five-digit');
    field('zips').value = '79701';
    preview.mockRejectedValueOnce(new Error('Please try again.'));
    await click('Preview land owners');
    expect(document.querySelector('[role="alert"]')!.textContent).toBe('Please try again.');
    expect(field('zips').value).toBe('79701');
    await click('Preview land owners');
    expect(preview).toHaveBeenLastCalledWith('o1', { county: 'Midland', who: 'land', zips: ['79701'] });
    expect(document.querySelector('[aria-label="Preview"]')).not.toBeNull();
  });

  it('keeps the new form and all presets unavailable outside Midland', async () => {
    setReadyCounties(['Ector']);
    await open('Ector');
    expect(button('All land owners').disabled).toBe(true);
    expect(button('Customize land filters')).toBeUndefined();
    expect(preview).not.toHaveBeenCalled();
  });
});
