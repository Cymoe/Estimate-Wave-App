import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { CompanySite, type SiteData } from '../CompanySite';
import { isSiteHost } from '../SiteRoot';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const requestEstimate = jest.fn(async (..._args: unknown[]) => null);
jest.mock('../../lib/api', () => ({ siteAPI: { requestEstimate: (...args: unknown[]) => requestEstimate(...args) } }));
jest.mock('../../lib/live', () => ({}));

const SITE: SiteData = {
  id: 's1',
  slug: 'goodfit-painting',
  name: 'GoodFit Painting',
  phone: '(432) 555-0100',
  city: 'Midland',
  state: 'TX',
  serviceArea: ['Midland', 'Odessa'],
  eyebrow: 'Painting your home should feel easy',
  headline: 'Your Midland Painting Company That',
  headlineAccent: 'Shows Up and Gets It Right',
  about: 'Locally owned.',
  rating: 5,
  reviewCount: 24,
  trust: ['Free written quote', 'Clean job sites'],
  services: [
    { slug: 'cabinet-painting', name: 'Cabinet painting', blurb: 'Cabinets sprayed smooth.' },
    { slug: 'interior-painting', name: 'Interior painting', blurb: 'Walls and trim.' },
  ],
  faqs: [{ q: 'Do I need to move my furniture?', a: 'No.' }],
  reviews: [],
  colors: { primary: '#1d3557', accent: '#f2b134' },
  sample: true,
  photos: { byService: { 'cabinet-painting': [{ url: 'https://x/k.jpg', alt: 'Sage kitchen' }] }, pairs: [{ before: 'https://x/b.jpg', after: 'https://x/a.jpg', caption: 'White cabinets' }] },
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async (site: SiteData, path = '/') => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<CompanySite site={site} base="/site/goodfit-painting" path={path} />));
};
const type = async (id: string, value: string) => {
  const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};
const submit = async () => {
  await act(async () => {
    document.querySelector('form[aria-label="Estimate form"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await act(async () => undefined);
};

beforeEach(() => requestEstimate.mockClear());
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

describe('CompanySite', () => {
  it('shows the headline, rating, trust badges, services, before-and-afters and FAQs; marks a sample; writes the structured data and title', async () => {
    await render(SITE);
    const text = container.textContent!;
    expect(text).toContain('Your Midland Painting Company That Shows Up and Gets It Right');
    expect(text).toContain('5.0 rating');
    expect(text).toContain('Clean job sites');
    expect(text).toContain('Preview with sample details');
    expect(Array.from(container.querySelectorAll('a[href^="/site/goodfit-painting/services/"]')).map((a) => a.getAttribute('href'))).toEqual([
      '/site/goodfit-painting/services/cabinet-painting',
      '/site/goodfit-painting/services/interior-painting',
    ]);
    expect(container.querySelector('#work img[alt="Before"]')).not.toBeNull();
    expect(container.querySelector('#faq')!.textContent).toContain('Do I need to move my furniture?');
    expect(container.querySelector('a[href="tel:+14325550100"]')).not.toBeNull();
    const ld = JSON.parse(document.head.querySelector('script[data-site]')!.textContent!);
    expect(ld[0]).toMatchObject({ '@type': 'HousePainter', name: 'GoodFit Painting' });
    expect(ld[1]['@type']).toBe('FAQPage');
    expect(document.title).toBe('GoodFit Painting | Painting in Midland & Odessa');
  });

  it('hides the rating and sample note when there is none, and a service page names the service and town', async () => {
    await render({ ...SITE, rating: null, reviewCount: null, sample: false }, '/services/cabinet-painting');
    const text = container.textContent!;
    expect(text).not.toContain('rating');
    expect(text).not.toContain('sample details');
    expect(text).toContain('Cabinet painting in Midland, TX');
    expect(document.title).toBe('Cabinet painting in Midland, TX | GoodFit Painting');
    expect((document.getElementById('est-name') as HTMLInputElement)).not.toBeNull();
  });

  it('the two-step form asks who and where, then what and when, and sends it; an error shows why', async () => {
    await render(SITE);
    await submit();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('Fill in your name');
    await type('est-name', 'Dana Reyes');
    await type('est-phone', '(432) 555-0142');
    await type('est-email', 'dana@example.com');
    await type('est-address', '4 Elm St');
    await submit();
    expect(container.textContent).toContain('Step 2 of 2');
    await type('est-service', 'cabinet-painting');
    await type('est-timing', 'Within a month');
    await submit();
    expect(requestEstimate).toHaveBeenCalledWith(expect.objectContaining({ siteId: 's1', name: 'Dana Reyes', phone: '(432) 555-0142', service: 'cabinet-painting', timing: 'Within a month' }));
    expect(container.textContent).toContain('Thank you, Dana.');
  });

  it('tells a company domain from the app’s own hosts', () => {
    expect(isSiteHost('localhost')).toBe(false);
    expect(isSiteHost('estimate-wave-app.vercel.app')).toBe(false);
    // The app's own domains are the app, never a company's website.
    expect(isSiteHost('www.webbleads.com')).toBe(false);
    expect(isSiteHost('webbleads.com')).toBe(false);
    expect(isSiteHost('app.estimatewave.com')).toBe(false);
    expect(isSiteHost('goodfitpainting.com')).toBe(true);
    expect(isSiteHost('www.goodfitpainting.com')).toBe(true);
  });
});
