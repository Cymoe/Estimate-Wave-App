import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const readWebFile = (file: string) => readFileSync(resolve(__dirname, '../../..', file), 'utf8');
const page = new DOMParser().parseFromString(readWebFile('commercial.html'), 'text/html');

describe('Commercial landing page', () => {
  it('serves the separate page before the existing app fallback', () => {
    const { rewrites }: { rewrites: { source: string; destination: string }[] } =
      JSON.parse(readWebFile('vercel.json'));
    const commercial = rewrites.findIndex(r => r.source === '/commercial' && r.destination === '/commercial.html');
    const fallback = rewrites.findIndex(r => r.source === '/(.*)' && r.destination === '/');
    expect(commercial).toBeGreaterThanOrEqual(0);
    expect(fallback).toBeGreaterThan(commercial);
  });

  it('makes the four problems, both offers and section links available without scripts', () => {
    expect(page.querySelectorAll('#problems article')).toHaveLength(4);
    expect(page.body.textContent).toContain('$2,500');
    expect(page.body.textContent).toContain('$5,000');
    expect(page.getElementById('contact')).not.toBeNull();
    for (const link of page.querySelectorAll('a[href^="#"]')) {
      expect(page.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    }
  });

  it('gives visitors direct contact options without submitting a crew application', () => {
    const contact = page.getElementById('contact')!;
    expect(contact.querySelector('a[href="tel:+14322501127"]')).not.toBeNull();
    expect(contact.querySelector('a[href^="mailto:leads@webbleads.com"]')).not.toBeNull();
    expect(page.querySelector('form:not([method="dialog"]), a[href^="/apply"]')).toBeNull();
  });
});
