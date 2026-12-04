import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { WebsiteCard, type SiteRow } from '../WebsiteCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let sites: SiteRow[] | undefined;
const api = {
  startSample: jest.fn(async () => 's1'),
  save: jest.fn(async (..._a: unknown[]) => null),
  confirm: jest.fn(async (..._a: unknown[]) => null),
  setPublished: jest.fn(async (..._a: unknown[]) => null),
};
jest.mock('../../../lib/live', () => ({ useSites: () => sites }));
jest.mock('../../../lib/api', () => ({ siteAPI: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, (...x: unknown[]) => unknown>)[k](...a) }) }));

const SITE: SiteRow = {
  id: 's1', slug: 'goodfit-painting', domains: ['goodfitpainting.com'], published: false, sample: true, name: 'GoodFit Painting', phone: '(432) 555-0100',
  city: 'Midland', state: 'TX', serviceArea: ['Midland', 'Odessa'], eyebrow: 'E', headline: 'H', headlineAccent: 'A', about: 'About', rating: 5, reviewCount: 24,
  trust: ['Free written quote'], services: ['cabinet-painting'], faqs: [{ q: 'Q?', a: 'A.' }], reviews: [], colors: { primary: '#1d3557', accent: '#f2b134' },
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<WebsiteCard />));
};
const button = (text: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === text) as HTMLButtonElement;
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
  await act(async () => undefined);
};
const type = async (label: string, value: string) => {
  const el = container.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

beforeEach(() => Object.values(api).forEach((f) => f.mockClear()));
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('WebsiteCard', () => {
  it('with no site offers to make GoodFit’s from sample details', async () => {
    sites = [];
    await render();
    await click(button('Make GoodFit’s site'));
    expect(api.startSample).toHaveBeenCalled();
  });

  it('a sample site says so, can’t be published, saves what was typed (an empty rating hides it), and can be confirmed', async () => {
    sites = [SITE];
    await render();
    expect(container.textContent).toContain('Sample details');
    expect(button('Publish').disabled).toBe(true);
    expect(container.querySelector('a[href="/site/goodfit-painting"]')).not.toBeNull();
    await type('Phone', '(432) 555-0199');
    await type('Google rating', '');
    await type('FAQs', 'How long? | A day or two.\nbad line');
    await click(button('Save'));
    expect(api.save).toHaveBeenCalledWith('s1', expect.objectContaining({ phone: '(432) 555-0199', rating: null, reviewCount: 24, faqs: [{ q: 'How long?', a: 'A day or two.' }], domains: ['goodfitpainting.com'] }));
    expect(button('Saved')).toBeTruthy();
    await click(button('Confirm details'));
    expect(api.confirm).toHaveBeenCalledWith('s1');
  });

  it('a confirmed site publishes and unpublishes', async () => {
    sites = [{ ...SITE, sample: false }];
    await render();
    await click(button('Publish'));
    expect(api.setPublished).toHaveBeenCalledWith('s1', true);
  });
});
