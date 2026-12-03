import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { ContentCard, type ContentIdea, type ContentTab } from '../ContentCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let data: ContentTab | undefined;
const calls = {
  addExample: jest.fn(async (..._args: unknown[]) => 'e2'),
  removeExample: jest.fn(async (..._args: unknown[]) => null),
  addIdea: jest.fn(async (..._args: unknown[]) => 'i9'),
  seedIdeas: jest.fn(async () => ({ added: 9 })),
  updateIdea: jest.fn(async (..._args: unknown[]) => null),
  removeIdea: jest.fn(async (..._args: unknown[]) => null),
  writeScript: jest.fn(async (..._args: unknown[]) => ({ script: 'HOOK: a', problems: [] as string[] })),
};
let growth: unknown;
const growthCalls = {
  saveSettings: jest.fn(async (..._args: unknown[]) => null),
  setStatus: jest.fn(async (..._args: unknown[]) => null),
  remove: jest.fn(async (..._args: unknown[]) => null),
};
let trends: unknown;
const trendCalls = {
  search: jest.fn(async (..._args: unknown[]) => ({ found: 2, problems: ['Instagram: No Apify key: add it below'] })),
  saveKey: jest.fn(async (..._args: unknown[]) => null),
  removeKey: jest.fn(async (..._args: unknown[]) => null),
  saveAsExample: jest.fn(async (..._args: unknown[]) => 'e9'),
};
jest.mock('../../../lib/live', () => ({ useContent: () => data, useGrowthAdmin: () => growth, useContentTrends: () => trends }));
jest.mock('../../../lib/api', () => ({
  contentAPI: new Proxy({}, { get: (_t, name: string) => (...args: unknown[]) => (calls as Record<string, (...a: unknown[]) => unknown>)[name](...args) }),
  trendsAPI: new Proxy({}, { get: (_t, name: string) => (...args: unknown[]) => (trendCalls as Record<string, (...a: unknown[]) => unknown>)[name](...args) }),
  growthAPI: new Proxy({}, { get: (_t, name: string) => (...args: unknown[]) => (growthCalls as Record<string, (...a: unknown[]) => unknown>)[name](...args) }),
}));

const IDEA: ContentIdea = {
  id: 'i1',
  title: 'Judge ads by cost per estimate',
  notes: 'A cheap lead that never books is worth nothing.',
  script: null,
  scriptProblems: [],
  exampleId: null,
  status: 'idea',
  postUrl: null,
  dms: 0,
  updatedAt: '2026-12-02T00:00:00.000Z',
};
const EXAMPLE = { id: 'e1', url: 'https://www.tiktok.com/@a/video/1', platform: 'TikTok', hook: 'I lost $10k on ads', why: 'a loss up front', createdAt: '2026-12-01T00:00:00.000Z' };

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<ContentCard />));
};
const rerender = async () => act(async () => root.render(<ContentCard />));
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
};
const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
const labelled = (label: string) => document.body.querySelector(`[aria-label="${label}"]`) as HTMLElement | null;
const type = async (el: Element | null, value: string) => {
  if (!el) throw new Error('nothing to type into');
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const pick = async (el: Element | null, value: string) => {
  if (!el) throw new Error('nothing to pick from');
  await act(async () => {
    (el as HTMLSelectElement).value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

beforeEach(() => {
  trends = undefined;
  for (const fn of Object.values(trendCalls)) fn.mockClear();
  growth = undefined;
  for (const fn of Object.values(growthCalls)) fn.mockClear();
  data = { examples: [], ideas: [], canSeed: true };
  for (const fn of Object.values(calls)) fn.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('ContentCard', () => {
  it('starts empty: offers the tactics already done, and adds an idea and a video to copy', async () => {
    await render();
    await click(button('Add the tactics you’ve already done'));
    expect(calls.seedIdeas).toHaveBeenCalled();
    await type(labelled('New video title'), 'Week one numbers');
    await type(labelled('What happened'), 'Spent what Live says.');
    await click(button('Add idea'));
    expect(calls.addIdea).toHaveBeenCalledWith('Week one numbers', 'Spent what Live says.');
    expect((button('Save this video') as HTMLButtonElement).disabled).toBe(true);
    await type(labelled('Video link'), 'https://www.tiktok.com/@a/video/1');
    await type(labelled('Its hook'), 'I lost $10k on ads');
    await click(button('Save this video'));
    expect(calls.addExample).toHaveBeenCalledWith('https://www.tiktok.com/@a/video/1', 'I lost $10k on ads', undefined);
  });

  it('an idea opens to write its script in the shape of an example, shows what the checks found, and saves an edit', async () => {
    data = { examples: [EXAMPLE], ideas: [IDEA], canSeed: false };
    await render();
    expect(button('Add the tactics you’ve already done')).toBeUndefined();
    await click(button(IDEA.title));
    expect(container.textContent).toContain(IDEA.notes);
    await pick(labelled('Copy the shape of'), 'e1');
    expect(calls.updateIdea).toHaveBeenCalledWith('i1', { exampleId: 'e1' });
    await click(button('Write the script'));
    expect(calls.writeScript).toHaveBeenCalledWith('i1');
    data = { ...data, ideas: [{ ...IDEA, exampleId: 'e1', script: 'HOOK: one\nSHOW: two\nSAY: 47 leads\nEND: DM me', scriptProblems: ["numbers the app can't back: 47"] }] };
    await rerender();
    expect(container.textContent).toContain("Check before filming: numbers the app can't back: 47.");
    expect((labelled('Script') as HTMLTextAreaElement).value).toContain('SAY: 47 leads');
    expect(button('Write it again')).toBeDefined();
    await type(labelled('Script'), 'HOOK: one\nSHOW: two\nSAY: [leads] leads\nEND: DM me');
    await click(button('Save the script'));
    expect(calls.updateIdea).toHaveBeenLastCalledWith('i1', { script: 'HOOK: one\nSHOW: two\nSAY: [leads] leads\nEND: DM me' });
  });

  it('a posted video takes its link and GROWTH DMs, counted at the top', async () => {
    data = { examples: [], ideas: [{ ...IDEA, status: 'posted', dms: 2 }], canSeed: false };
    await render();
    expect(container.textContent).toContain('1 posted · 2 GROWTH DMs');
    await pick(labelled(`Where “${IDEA.title}” stands`), 'filmed');
    expect(calls.updateIdea).toHaveBeenCalledWith('i1', { status: 'filmed' });
    await click(button(IDEA.title));
    await type(labelled('Link to the post'), 'https://www.instagram.com/reel/x');
    await type(labelled('GROWTH DMs'), '5');
    await click(button('Save'));
    expect(calls.updateIdea).toHaveBeenLastCalledWith('i1', { postUrl: 'https://www.instagram.com/reel/x', dms: 5 });
  });

  it('the growth page section: handles and the numbers switch save; applications show and move along', async () => {
    growth = {
      settings: { instagram: '', tiktok: '', showNumbers: false },
      applications: [{ id: 'g1', name: 'Dana Reyes', company: 'Reyes Painting', email: 'dana@reyes.example', phone: '5125550142', town: 'Austin', state: 'TX', jobsPerMonth: '8', adSpend: '$1,500', instagram: 'reyespainting', notes: null, status: 'new', createdAt: '2026-12-03T00:00:00.000Z' }],
    };
    await render();
    const section = labelled('Growth page')!;
    expect(section.textContent).toContain('1 application, 1 new.');
    expect(section.textContent).toContain('Reyes Painting · Dana Reyes');
    expect(section.textContent).toContain('8 jobs a month · $1,500 a month on ads');
    await type(labelled('Instagram handle'), '@goodfitpainting');
    await click(button('Save handles'));
    expect(growthCalls.saveSettings).toHaveBeenCalledWith({ instagram: '@goodfitpainting', tiktok: '' });
    await click(labelled("Show GoodFit's numbers"));
    expect(growthCalls.saveSettings).toHaveBeenLastCalledWith({ showNumbers: true });
    await pick(labelled('Where Reyes Painting stands'), 'talking');
    expect(growthCalls.setStatus).toHaveBeenCalledWith('g1', 'talking');
  });

  it("find what's working: searches the chosen platforms, says what came back, lists the videos most viewed first, saves one; keys are pasted once", async () => {
    trends = {
      keys: { youtube: null, apify: { hint: 'oken', fromServer: false } },
      topics: ['ai for contractors'],
      topic: 'ai for contractors',
      videos: [
        { id: 't2', platform: 'youtube', url: 'https://youtu.be/x', creator: 'Chan', views: 5000, likes: null, postedAt: null, hook: 'AI books my estimates', perDay: 2500 },
        { id: 't1', platform: 'tiktok', url: 'https://www.tiktok.com/@a/video/1', creator: 'a', views: 90000, likes: 9000, postedAt: null, hook: 'My AI dispatcher', perDay: 30000 },
      ],
    };
    await render();
    const box = labelled("Find what's working")!;
    const rows = Array.from(labelled('Videos found')!.querySelectorAll('li')).map((li) => li.textContent);
    expect(rows[0]).toContain('My AI dispatcher');
    expect(rows[0]).toContain('TikTok · 90K views · 30K a day · @a');
    await click(labelled('YouTube'));
    await type(labelled('Topic'), 'AI for contractors');
    await click(button('Search'));
    expect(trendCalls.search).toHaveBeenCalledWith('AI for contractors', ['tiktok', 'instagram']);
    expect(box.textContent).toContain('2 videos found. Instagram: No Apify key: add it below');
    await click(Array.from(labelled('Videos found')!.querySelectorAll('button')).find((b) => b.textContent === 'Save'));
    expect(trendCalls.saveAsExample).toHaveBeenCalledWith('t1');
    expect(labelled('Apify token saved')!.textContent).toContain('ends …oken');
    await type(labelled('YouTube key'), 'AIzaSy-test-key-123');
    await click(button('Save youtube key'));
    expect(trendCalls.saveKey).toHaveBeenCalledWith('youtube', 'AIzaSy-test-key-123');
  });
});
