import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { contactOrder } from '../../../../convex/lib/fieldPlan';
import { LookupOrder } from '../LookupOrder';
import { askingText, sourceName } from '../format';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('opens a read-only reference using the worker order and current connection state, without disclosing source details', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const sources = [
    { name: 'tracerfy', connected: true, outOfCredit: 'private-hold-reason' },
    { name: 'millionphones', connected: true, stats: [{ problem: 'private-diagnostic' }] },
    { name: 'leadmagic', connected: false },
    { name: 'private-route', connected: true },
  ];
  try {
    await act(async () => root.render(<LookupOrder sources={sources} />));
    const detail = host.querySelector('details')!;
    const summary = detail.querySelector('summary')!;
    expect(detail.open).toBe(false);
    expect(summary.textContent).toBe('How phone and email lookups work');
    await act(async () => summary.click());
    expect(detail.open).toBe(true);
    const text = host.textContent!;
    expect(text.indexOf('Free sources first')).toBeLessThan(text.indexOf('Paid sources in order'));
    expect(text).toContain('each missing field');
    expect(text).toContain('approved lookups');
    expect(text).toContain('Your Outreach wallet is charged only for phones found.');
    expect(text).not.toMatch(/\bcap\b|\$19\.80/);
    expect(text).toContain('only with newly available sources');
    expect(text).toContain('Verify email');
    expect(text).toContain('Do Not Call (DNC)');
    expect(text).not.toMatch(/private-|Free first pass/);
    const rows = Array.from(host.querySelectorAll('dt'));
    expect(rows.map(row => row.textContent)).toEqual(contactOrder.map((s, i) => (i + 1) + '. ' + s.label + s.needs));
    const status = (name: string) => rows.find(row => row.textContent?.includes(name))?.nextElementSibling?.textContent;
    expect(status('Tracerfy')).toBe('On hold');
    expect(status('MillionPhones')).toBe('Connected');
    expect(status('LeadMagic')).toBe('Not connected');
    expect(status('EnformionGO')).toBe('Not listed');
    expect(host.querySelector('button, input, a, form')).toBeNull();
    await act(async () => summary.click());
    expect(detail.open).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('uses the same provider labels for source history and in-progress searches', () => {
  for (const { id, label } of contactOrder) {
    expect(sourceName(id)).toBe(label);
    expect(askingText(id)).toContain(label);
  }
  expect(sourceName('saved-contact')).toBe('Saved contact results');
  expect(sourceName('officer-records')).toBe('Related officer records');
});
