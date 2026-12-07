import React, { useEffect, useState } from 'react';
import { siteAPI, type SiteChanges } from '../../lib/api';
import { useSites } from '../../lib/live';
import { ErrorLine, Field, describeError, input, primary, secondary } from './ui';

/** A company website as Ops sees it (convex/sites/sites.ts list). */
export interface SiteRow {
  id: string;
  slug: string;
  domains: string[];
  published: boolean;
  sample: boolean;
  name: string;
  phone: string;
  city: string;
  state: string;
  serviceArea: string[];
  eyebrow: string;
  headline: string;
  headlineAccent: string;
  about: string;
  rating?: number;
  reviewCount?: number;
  trust: string[];
  services: string[];
  faqs: Array<{ q: string; a: string }>;
  reviews: Array<{ name: string; text: string; town?: string }>;
  colors: { primary: string; accent: string };
}

const SERVICES: Array<[string, string]> = [
  ['cabinet-painting', 'Cabinet painting'],
  ['interior-painting', 'Interior painting'],
  ['exterior-painting', 'Exterior painting'],
  ['fence-staining', 'Fence staining'],
];

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
/** FAQs as "Question? | Answer" one per line. */
const faqsOf = (s: string) =>
  lines(s).flatMap((l) => {
    const [q, ...a] = l.split('|');
    return q.trim() && a.join('|').trim() ? [{ q: q.trim(), a: a.join('|').trim() }] : [];
  });

interface Draft {
  name: string;
  phone: string;
  city: string;
  state: string;
  serviceArea: string;
  domains: string;
  eyebrow: string;
  headline: string;
  headlineAccent: string;
  about: string;
  rating: string;
  reviewCount: string;
  trust: string;
  services: string[];
  faqs: string;
  primary: string;
  accent: string;
}

const draftOf = (s: SiteRow): Draft => ({
  name: s.name,
  phone: s.phone,
  city: s.city,
  state: s.state,
  serviceArea: s.serviceArea.join(', '),
  domains: s.domains.join(', '),
  eyebrow: s.eyebrow,
  headline: s.headline,
  headlineAccent: s.headlineAccent,
  about: s.about,
  rating: s.rating != null ? String(s.rating) : '',
  reviewCount: s.reviewCount != null ? String(s.reviewCount) : '',
  trust: s.trust.join('\n'),
  services: s.services,
  faqs: s.faqs.map((f) => `${f.q} | ${f.a}`).join('\n'),
  primary: s.colors.primary,
  accent: s.colors.accent,
});

const changesOf = (d: Draft): SiteChanges => ({
  name: d.name.trim(),
  phone: d.phone.trim(),
  city: d.city.trim(),
  state: d.state.trim(),
  serviceArea: d.serviceArea.split(',').map((x) => x.trim()).filter(Boolean),
  domains: d.domains.split(',').map((x) => x.trim()).filter(Boolean),
  eyebrow: d.eyebrow.trim(),
  headline: d.headline.trim(),
  headlineAccent: d.headlineAccent.trim(),
  about: d.about.trim(),
  rating: d.rating.trim() ? Number(d.rating) : null,
  reviewCount: d.reviewCount.trim() ? Number(d.reviewCount) : null,
  trust: lines(d.trust),
  services: d.services,
  faqs: faqsOf(d.faqs),
  colors: { primary: d.primary.trim(), accent: d.accent.trim() },
});

function SiteEditor({ site }: { site: SiteRow }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(site));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => setDraft(draftOf(site)), [site.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setSaved(false);
    setDraft({ ...draft, [k]: e.target.value });
  };
  const attempt = (fn: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    fn()
      .catch((err: unknown) => setError(describeError(err, fallback)))
      .finally(() => setBusy(false));
  };
  const text = (label: string, k: keyof Draft, hint?: string) => (
    <Field label={label} hint={hint}>
      <input aria-label={label} className={input} value={draft[k] as string} onChange={set(k)} />
    </Field>
  );
  const area = (label: string, k: keyof Draft, hint?: string) => (
    <Field label={label} hint={hint}>
      <textarea aria-label={label} className={`${input} min-h-[6rem]`} value={draft[k] as string} onChange={set(k)} />
    </Field>
  );
  return (
    <div className="space-y-5" data-testid="site-editor">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-semibold text-white">{site.name}</h3>
        {site.sample ? (
          <span className="rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">Sample details</span>
        ) : site.published ? (
          <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">Published</span>
        ) : (
          <span className="rounded bg-white/10 px-2 py-0.5 text-xs text-gray-300">Not published</span>
        )}
        <a href={`/site/${site.slug}`} target="_blank" rel="noreferrer" className={secondary}>
          Preview
        </a>
      </div>
      {site.sample && (
        <p className="text-sm text-amber-300" role="note">
          The phone, rating, review count, trust badges, FAQs and review are placeholders. Replace each with GoodFit’s real
          details (or clear it), save, then press Confirm details. Only then can the site be published.
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {text('Company name', 'name')}
        {text('Phone', 'phone')}
        {text('City', 'city')}
        {text('State', 'state')}
        {text('Towns served', 'serviceArea', 'Separated by commas')}
        {text('Domains', 'domains', 'Separated by commas, e.g. goodfitpainting.com')}
        {text('Google rating', 'rating', 'Leave empty to hide it')}
        {text('Google review count', 'reviewCount', 'Leave empty to hide it')}
        {text('Brand color', 'primary', 'e.g. #1d3557')}
        {text('Accent color', 'accent', 'e.g. #f2b134')}
      </div>
      {text('Small line above the headline', 'eyebrow')}
      <div className="grid gap-4 md:grid-cols-2">
        {text('Headline', 'headline')}
        {text('Headline ending (underlined)', 'headlineAccent')}
      </div>
      {area('About', 'about')}
      {area('Trust badges', 'trust', 'One per line. Only what is true: licensed, insured, warranty, years.')}
      <fieldset className="space-y-2">
        <legend className="text-sm text-gray-300">Services shown</legend>
        <div className="flex flex-wrap gap-4">
          {SERVICES.map(([slug, label]) => (
            <label key={slug} className="inline-flex items-center gap-2 text-sm text-gray-200">
              <input
                type="checkbox"
                checked={draft.services.includes(slug)}
                onChange={(e) => {
                  setSaved(false);
                  setDraft({ ...draft, services: e.target.checked ? [...draft.services, slug] : draft.services.filter((s) => s !== slug) });
                }}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {area('FAQs', 'faqs', 'One per line: Question? | Answer')}
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={primary}
          disabled={busy}
          onClick={() =>
            attempt(async () => {
              await siteAPI.save(site.id, changesOf(draft));
              setSaved(true);
            }, 'Couldn’t save the site')
          }
        >
          {saved ? 'Saved' : 'Save'}
        </button>
        {site.sample && (
          <button type="button" className={secondary} disabled={busy} onClick={() => attempt(() => siteAPI.confirm(site.id), 'Couldn’t confirm')}>
            Confirm details
          </button>
        )}
        <button
          type="button"
          className={secondary}
          disabled={busy || site.sample}
          title={site.sample ? 'Replace or confirm the sample details first' : undefined}
          onClick={() => attempt(() => siteAPI.setPublished(site.id, !site.published), 'Couldn’t change it')}
        >
          {site.published ? 'Unpublish' : 'Publish'}
        </button>
      </div>
    </div>
  );
}

/** Ops → Website: each company's site, its words and facts, and whether it is live on its domain. */
export const WebsiteCard: React.FC = () => {
  const sites = useSites<SiteRow[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (sites === undefined) return <p className="text-sm text-gray-500">Loading…</p>;
  return (
    <section className="space-y-6" aria-label="Website">
      <p className="text-sm text-gray-400">
        Each company’s own website, on its own domain. Its photos come from the Library; its estimate form sends leads to the Dispatcher.
      </p>
      {sites.length === 0 ? (
        <div className="space-y-2">
          <button
            type="button"
            className={primary}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              siteAPI
                .startSample()
                .catch((err: unknown) => setError(describeError(err, 'Couldn’t make the site')))
                .finally(() => setBusy(false));
            }}
          >
            Make GoodFit’s site
          </button>
          <p className="text-xs text-gray-500">Starts with sample details you replace before it goes live.</p>
          <ErrorLine error={error} onDismiss={() => setError(null)} />
        </div>
      ) : (
        sites.map((s) => <SiteEditor key={s.id} site={s} />)
      )}
    </section>
  );
};

export default WebsiteCard;
