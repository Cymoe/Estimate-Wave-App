import { previewPicks, type PreviewAsset } from '../AdStudio';

const at = (n: number) => `2026-12-0${n}T00:00:00Z`;
const photo = (id: string, tags: string[], o: Partial<PreviewAsset> = {}): PreviewAsset => ({ id, kind: 'photo', tags, posterUrl: `https://files.example/${id}.jpg`, createdAt: at(1), ...o });
const exterior = { works: ['exterior-repaint', 'brick'], notTag: 'interior', not: /\bladders?\b/i };

describe('the Create ads preview takes its pictures from the Library', () => {
  const assets: PreviewAsset[] = [
    photo('house-after', ['exterior', 'exterior-repaint', 'after'], { pairKey: 'p1', jobId: 'j1', createdAt: at(2) }),
    photo('house-before', ['exterior', 'exterior-repaint', 'before'], { pairKey: 'p1', jobId: 'j1' }),
    photo('brick-after', ['exterior', 'brick', 'after'], { jobId: 'j2', best: true }),
    photo('same-job-after', ['exterior', 'exterior-repaint', 'after'], { jobId: 'j2' }),
    photo('third-job', ['exterior', 'exterior-repaint'], { jobId: 'j3' }),
    photo('fireplace', ['interior', 'brick', 'after']),
    photo('ladder', ['exterior', 'exterior-repaint', 'after'], { description: 'A house with a ladder against it.' }),
    photo('kitchen', ['cabinets', 'cabinets-painted', 'after']),
    { id: 'clip1', kind: 'video', tags: ['exterior', 'exterior-repaint'], url: 'https://files.example/clip1.mp4', posterUrl: 'https://files.example/clip1.jpg', createdAt: at(3) },
    { id: 'ai', kind: 'video', tags: ['exterior', 'exterior-repaint'], url: 'https://files.example/ai.mp4', animated: true, createdAt: at(4) },
  ];

  it('uses only finished photos of the service, the starred first; a real before with its own after; three different jobs', () => {
    const p = previewPicks(assets, exterior);
    expect(p.photo).toBe('https://files.example/brick-after.jpg');
    expect([p.before, p.after]).toEqual(['https://files.example/house-before.jpg', 'https://files.example/house-after.jpg']);
    expect(p.trio).toEqual(['https://files.example/brick-after.jpg', 'https://files.example/house-after.jpg', 'https://files.example/third-job.jpg']);
    // Never an indoor fireplace, a ladder shot, another service's photo, or a clip made with AI anywhere but AI effects.
    const { aiClip, ...rest } = p;
    expect(aiClip?.url).toBe('https://files.example/ai.mp4');
    const shown = JSON.stringify(rest);
    for (const no of ['fireplace', 'ladder', 'kitchen', 'ai.mp4']) expect(shown).not.toContain(no);
    expect(p.clip).toEqual({ url: 'https://files.example/clip1.mp4', poster: 'https://files.example/clip1.jpg' });
  });

  it('"Show another" steps to the next example; the chosen clip is the one shown', () => {
    expect(previewPicks(assets, exterior, 1).photo).toBe('https://files.example/house-after.jpg');
    expect(previewPicks(assets, exterior, 0, 'ai').clip?.url).toBe('https://files.example/ai.mp4');
  });

  it('shows nothing made up when there is no Library or no service', () => {
    expect(previewPicks(undefined, exterior)).toEqual({ trio: [], choices: 0 });
    expect(previewPicks(assets, undefined)).toEqual({ trio: [], choices: 0 });
  });

  it('a job site clip counts by its service tag alone, and spraying or masking in it is fine (unlike a photo)', () => {
    const cabinets = { scope: 'cabinets', works: ['cabinets-painted'], notTag: 'exterior', not: /\b(spray\w*|mask\w*|in progress)\b/i };
    const shot: PreviewAsset = { id: 'spray', kind: 'video', tags: ['cabinets'], url: 'https://files.example/spray.mp4', description: 'Spraying masked cabinet doors, in progress.', createdAt: at(5) };
    const outside: PreviewAsset = { id: 'house', kind: 'video', tags: ['cabinets', 'exterior'], url: 'https://files.example/house.mp4', createdAt: at(6) };
    expect(previewPicks([shot, outside], cabinets).clip?.url).toBe('https://files.example/spray.mp4');
    // A photo of work in progress is still never shown.
    expect(previewPicks([{ ...shot, id: 'p', kind: 'photo', tags: ['cabinets-painted'], posterUrl: 'https://files.example/p.jpg' }], cabinets).photo).toBeUndefined();
  });
});
