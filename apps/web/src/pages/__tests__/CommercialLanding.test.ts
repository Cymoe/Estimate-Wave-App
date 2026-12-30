import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const readWebFile = (file: string) => readFileSync(resolve(__dirname, '../../..', file), 'utf8');
const page = new DOMParser().parseFromString(readWebFile('commercial.html'), 'text/html');
const text = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('Commercial landing page', () => {
  it('serves the separate page before the existing app fallback', () => {
    const { rewrites }: { rewrites: { source: string; destination: string }[] } =
      JSON.parse(readWebFile('vercel.json'));
    const commercial = rewrites.findIndex(r => r.source === '/commercial' && r.destination === '/commercial.html');
    const fallback = rewrites.findIndex(r => r.source === '/(.*)' && r.destination === '/');
    expect(commercial).toBeGreaterThanOrEqual(0);
    expect(fallback).toBeGreaterThan(commercial);
  });

  it('makes all four revenue pillars and section links available without scripts', () => {
    expect(page.querySelectorAll('#problems article')).toHaveLength(4);
    expect(Array.from(page.querySelectorAll('#problems article h3'), text)).toEqual([
      'Recover lost revenue',
      'Retain existing revenue',
      'Reactivate dormant accounts',
      'Generate new revenue',
    ]);
    expect(page.getElementById('contact')).not.toBeNull();
    for (const link of page.querySelectorAll('a[href^="#"]')) {
      expect(page.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    }
  });

  it('keeps the page, search and social previews, and email drafts industry-neutral', () => {
    const metadata = Array.from(page.querySelectorAll('meta[content]'), tag => tag.getAttribute('content'));
    const emails = Array.from(page.querySelectorAll('a[href^="mailto:"]'), link => decodeURIComponent(link.getAttribute('href')!));
    expect([page.title, text(page.body), ...metadata, ...emails].join(' ')).not.toMatch(/\bHVAC\b/i);
  });

  it('reserves new account outreach for the monthly plan', () => {
    const [pilot, monthly] = Array.from(page.querySelectorAll('.plans article'), text);
    expect(pilot).toContain('$2,500');
    expect(pilot).toMatch(/up to 25\b/i);
    expect(pilot).not.toMatch(/\b40\b/);
    expect(monthly).toContain('$5,000');
    expect(monthly).toMatch(/\b40 new (commercial )?accounts\b/i);
  });

  it('gives visitors direct contact options without submitting a crew application', () => {
    const contact = page.getElementById('contact')!;
    expect(contact.querySelector('a[href="tel:+14322501127"]')).not.toBeNull();
    expect(contact.querySelector('a[href^="mailto:leads@webbleads.com"]')).not.toBeNull();
    expect(page.querySelector('form:not([method="dialog"]), a[href^="/apply"]')).toBeNull();
  });
});
