import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { GrowthPage, type GrowthPageData } from '../GrowthPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let data: GrowthPageData | undefined;
const apply = jest.fn(async (..._args: unknown[]) => ({ duplicate: false }));
jest.mock('../../lib/live', () => ({ useGrowthPage: () => data }));
jest.mock('../../lib/api', () => ({ growthAPI: { apply: (...args: unknown[]) => apply(...args) } }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<GrowthPage />));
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
  it('tells the story, says the numbers are coming until they are switched on, and shows the handles and videos', async () => {
    await render();
    expect(container.textContent).toContain('I run a painting company. Then I built the machine that books its estimates.');
    expect(container.textContent).toContain('So I built the machine.');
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
