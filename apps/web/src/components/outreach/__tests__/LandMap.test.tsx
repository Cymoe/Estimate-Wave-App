import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LandMap, type LandMapData } from '../LandMap';

jest.mock('leaflet/dist/leaflet.css', () => ({}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const cadId = 'R000000123';
const map: LandMapData = {
  rings: [[[-102.15, 31.93], [-102.15, 31.931], [-102.149, 31.931], [-102.149, 31.93], [-102.15, 31.93]]],
  roads: [[[-102.1501, 31.929], [-102.1501, 31.932]]],
  pipelines: [[[-102.15, 31.929], [-102.149, 31.932]]],
  wells: [[-102.1495, 31.9305]],
  floodZones: ['AE', 'X'],
  frontageFeet: 363,
};
let root: Root;
const onRetry = jest.fn();
const button = (name: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === name)!;
const show = async (data: LandMapData | null, loading = false, error = '') => act(async () => {
  root.render(<LandMap map={data} cadId={cadId} loading={loading} error={error} onRetry={onRetry} />);
});

beforeAll(() => {
  // Enable Leaflet's SVG renderer and give its container real dimensions in jsdom.
  Object.defineProperty(SVGSVGElement.prototype, 'createSVGRect', { value: () => ({}), configurable: true });
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(350);
  jest.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(260);
});
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  onRetry.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});
afterAll(() => jest.restoreAllMocks());

test('mounts the parcel and energy overlays, measures in feet and toggles the FEMA layer', async () => {
  await show(map);
  const canvas = document.querySelector('.leaflet-container')!;
  expect(canvas.querySelectorAll('.leaflet-overlay-pane svg path')).toHaveLength(5);
  expect(canvas.querySelector('img[src*="imagery.nationalmap.gov"]')).not.toBeNull();
  expect(canvas.querySelector('img[src*="basemap.nationalmap.gov"]')).not.toBeNull();
  expect(document.body.textContent).toContain('≈ 363 ft');
  expect(document.body.textContent).toContain('AE, X');
  act(() => button('Measure').click());
  for (const clientX of [60, 150]) {
    act(() => { canvas.dispatchEvent(new MouseEvent('click', { clientX, clientY: 120, bubbles: true })); });
  }
  expect(document.body.textContent).toMatch(/Measured ≈ [1-9][\d,]* ft/);
  act(() => button('Clear').click());
  act(() => button('Show FEMA').click());
  expect(canvas.querySelector('img[src*="hazards.fema.gov"]')).not.toBeNull();
  act(() => button('Hide FEMA').click());
  expect(canvas.querySelector('img[src*="hazards.fema.gov"]')).toBeNull();
  expect(canvas.querySelectorAll('.leaflet-overlay-pane svg path')).toHaveLength(5);
});

test('distinguishes an unreported layer from an empty result and leaves parcel records accessible', async () => {
  await show({ ...map, floodZones: [], wells: null, pipelines: [], frontageFeet: 0 });
  expect(Array.from(document.querySelectorAll('dd'), (el) => el.textContent)).toEqual(['None detected', 'Unmapped', 'None mapped', 'Unknown']);
  act(() => button('Retry missing data').click());
  expect(onRetry).toHaveBeenCalledTimes(1);
  await show(map, true);
  expect(document.querySelector('.leaflet-container')).toBeNull();
  await show({ ...map, rings: [] });
  expect(document.body.textContent).toContain('No parcel outline');
  expect(document.body.textContent).not.toContain('None mapped');
  expect(document.querySelector('a[href*="MIDLANDCAD"]')?.getAttribute('href')).toContain(cadId);
  await show(null, false, 'Map lookup timed out');
  expect(document.body.textContent).toContain('Map lookup timed out');
  act(() => button('Try again').click());
  expect(onRetry).toHaveBeenCalledTimes(2);
});
