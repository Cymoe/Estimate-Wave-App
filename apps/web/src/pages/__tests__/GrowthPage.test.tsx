import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { GrowthPage, type GrowthPageData } from '../GrowthPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let data: GrowthPageData | undefined;
const apply = jest.fn(async (..._args: unknown[]) => ({ duplicate: false }));
jest.mock('../../lib/live', () => ({ useGrowthPage: () => data }));
jest.mock('../../components/auth/AuthButtons', () => ({ AuthButtons: () => <div data-testid="auth-buttons" /> }));
jest.mock('../../lib/api', () => ({ growthAPI: { apply: (...args: unknown[]) => apply(...args) } }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><GrowthPage /></MemoryRouter>));
};
const labelled = (label: string) => document.body.querySelector(`[aria-label="${label}"]`) as HTMLElement | null;
const type = async (label: string, value: string) => {
  const el = labelled(label)!;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const submit = async () => {
  await act(async () => {
    labelled('Apply')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await act(async () => undefined);
};

beforeEach(() => {
  data = { instagram: null, tiktok: null, videos: [], numbers: null };
  apply.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('GrowthPage', () => {
  it('pitches the crew paid per booked estimate, says the numbers are coming until switched on, shows the handles and videos, and links lead buyers to their page', async () => {
    await render();
    expect(container.textContent).toContain('Hire the crew that books your estimates.');
    expect(container.textContent).toContain('You pay per booked estimate.');
    const crew = Array.from(document.body.querySelectorAll('[data-testid="crew"] li')).map((li) => li.textContent);
    expect(crew).toHaveLength(4);
    expect(crew[0]).toContain('Dispatcher');
    expect(crew[3]).toContain('Closer');
    expect(crew[3]).toContain('Coming next');
    expect(crew.slice(0, 3).some((c) => c!.includes('Coming next'))).toBe(false);
    expect(Array.from(document.body.querySelectorAll('a[href="/lead-buyers"]')).map((a) => a.textContent)).toEqual(['Buying leads from Webb Leads? Go to the lead marketplace']);
    // Sign-in opens on this page, not on a second one.
    expect(document.body.querySelector('[data-testid="auth-buttons"]')).toBeNull();
    await act(async () => (Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sign in') as HTMLButtonElement).click());
    expect(document.body.querySelector('[data-testid="auth-buttons"]')).not.toBeNull();
    expect(container.textContent).not.toMatch(/\bAI\b/);
    expect(container.textContent).toContain('GoodFit’s numbers go up here as they come in');
    expect(document.body.querySelector('[data-testid="growth-numbers"]')).toBeNull();
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    data = {
      instagram: 'goodfitpainting',
      tiktok: 'goodfit',
      videos: [{ title: 'Judge ads by cost per estimate', url: 'https://www.instagram.com/reel/1' }],
      numbers: { running: 6, spendCents: 123400, leads: 41, estimates: 12, jobs: 3, jobCents: 1850000 },
    };
    await render();
    const numbers = document.body.querySelector('[data-testid="growth-numbers"]')!.textContent!;
    expect(numbers).toContain('$1,234');
    expect(numbers).toContain('41');
    expect(numbers).toContain('3 · $18,500');
    expect(document.body.querySelector('[data-testid="growth-videos"] a')!.getAttribute('href')).toBe('https://www.instagram.com/reel/1');
    expect((document.body.querySelector('a[href="https://www.instagram.com/goodfitpainting/"]') as HTMLElement).textContent).toContain('@goodfitpainting');
    expect(document.body.querySelector('a[href="https://www.tiktok.com/@goodfit"]')).not.toBeNull();
  });

  it('the form sends what was typed and thanks them; someone already on the list is told so; an error shows why', async () => {
    await render();
    for (const [label, value] of [['Your name', 'Dana Reyes'], ['Company', 'Reyes Painting'], ['Email', 'dana@reyes.example'], ['Phone', '5125550142'], ['Town', 'Austin'], ['State', 'TX'], ['Jobs a month', '8']])
      await type(label, value);
    await submit();
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ name: 'Dana Reyes', company: 'Reyes Painting', town: 'Austin', state: 'TX', jobsPerMonth: '8' }));
    expect(container.textContent).toContain('Got it. I’ll reach out within one business day.');
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    apply.mockResolvedValueOnce({ duplicate: true });
    await render();
    await submit();
    expect(container.textContent).toContain('You’re already on the list.');
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    apply.mockRejectedValueOnce(new Error('Enter a 10-digit phone number'));
    await render();
    await submit();
    expect(labelled('Apply')!.textContent).toContain('Enter a 10-digit phone number');
  });
});
