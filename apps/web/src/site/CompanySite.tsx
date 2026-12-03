import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Calendar, Check, ChevronDown, Menu, Phone, ShieldCheck, Star, X } from 'lucide-react';
import { siteAPI } from '../lib/api';
import { structuredData } from '../../convex/lib/sites';

/**
 * A company's website, served on its own domain (or /site/<slug> to preview). One template for every painting
 * company, filled from its account: the words, trust facts, services and FAQs saved in Ops → Website, the finished
 * jobs and before-and-afters from its photo Library, and an estimate form whose leads go to its Dispatcher.
 *
 * Colours are set as the company's own (CSS variables) and written as values, never Tailwind's white/gray classes,
 * which the app's light theme repaints.
 */

export interface SiteData {
  id: string;
  slug: string;
  name: string;
  phone: string;
  city: string;
  state: string;
  serviceArea: string[];
  eyebrow: string;
  headline: string;
  headlineAccent: string;
  about: string;
  rating: number | null;
  reviewCount: number | null;
  trust: string[];
  services: Array<{ slug: string; name: string; blurb: string }>;
  faqs: Array<{ q: string; a: string }>;
  reviews: Array<{ name: string; text: string; town?: string }>;
  colors: { primary: string; accent: string };
  sample: boolean;
  photos: { byService: Record<string, Array<{ url: string; alt: string }>>; pairs: Array<{ before: string; after: string; caption: string }> };
}

const FONTS = 'https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,600;0,700;1,600;1,700&family=Inter:wght@400;500;600;700&display=swap';
const display = { fontFamily: '"Playfair Display", Georgia, serif' };
const telOf = (phone: string) => `tel:+1${phone.replace(/\D/g, '').slice(-10)}`;

/** The site's own fonts, its structured data for search engines and AI answers, and its title. */
function useHead(site: SiteData, path: string, title: string) {
  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[data-site-fonts]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = FONTS;
      link.dataset.siteFonts = '1';
      document.head.appendChild(link);
    }
    document.title = title;
    const script = document.createElement('script');
    script.type = 'application/ld+json';
    script.dataset.site = '1';
    script.text = JSON.stringify(structuredData({ ...site, rating: site.rating ?? undefined, reviewCount: site.reviewCount ?? undefined, services: site.services.map((s) => s.slug) }, `${window.location.origin}${path}`));
    document.head.querySelectorAll('script[data-site]').forEach((s) => s.remove());
    document.head.appendChild(script);
    return () => script.remove();
  }, [site, path, title]);
}

/** The two-step estimate form: who and where, then what and when. Leads go to the company's Dispatcher. */
export function EstimateForm({ site, service }: { site: SiteData; service?: string }) {
  const [step, setStep] = useState<1 | 2 | 'sent'>(1);
  const [form, setForm] = useState({ name: '', phone: '', email: '', address: '', service: service ?? '', timing: '', details: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const field = 'w-full rounded-lg border border-[#d6dbe3] bg-[#ffffff] px-3 py-2.5 text-[15px] text-[#111827] placeholder-[#9aa3af] focus:outline-none focus:border-[var(--accent)]';
  const label = 'block text-[11px] font-semibold uppercase tracking-wide text-[#374151] mb-1';
  if (step === 'sent')
    return (
      <div className="rounded-2xl bg-[#ffffff] p-6 text-[#111827] shadow-xl" role="status" aria-label="Estimate form">
        <p className="text-2xl" style={display}>
          Thank you, {form.name.split(' ')[0] || 'there'}.
        </p>
        <p className="mt-2 text-[#4b5563]">We’ll be in touch within a few minutes to set up your free estimate.</p>
      </div>
    );
  return (
    <form
      aria-label="Estimate form"
      className="rounded-2xl bg-[#ffffff] p-5 sm:p-6 text-[#111827] shadow-xl space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (step === 1) {
          if (!form.name.trim() || form.phone.replace(/\D/g, '').length < 10 || !form.email.includes('@') || !form.address.trim()) {
            setError('Fill in your name, a 10-digit phone, your email and the address.');
            return;
          }
          setStep(2);
          return;
        }
        setBusy(true);
        siteAPI
          .requestEstimate({ siteId: site.id, ...form })
          .then(() => setStep('sent'))
          .catch((err: unknown) => setError(err instanceof Error && err.message ? err.message : 'That didn’t go through. Try again.'))
          .finally(() => setBusy(false));
      }}
    >
      <div>
        <p className="text-2xl" style={display}>
          Book your free estimate <em className="text-[var(--accent)]">today</em>
        </p>
        <p className="mt-1 text-xs text-[#6b7280]">We only use your details to set up your estimate. No spam.</p>
      </div>
      <div>
        <div className="flex justify-between text-[11px] font-semibold uppercase tracking-wide text-[#374151]">
          <span>Step {step} of 2: {step === 1 ? 'Contact info' : 'Your project'}</span>
          <span className="text-[var(--accent)]">{step === 1 ? '50%' : '100%'}</span>
        </div>
        <div className="mt-1 h-1.5 rounded-full bg-[#e5e7eb]">
          <div className="h-1.5 rounded-full bg-[var(--accent)]" style={{ width: step === 1 ? '50%' : '100%' }} />
        </div>
      </div>
      {step === 1 ? (
        <>
          <label className="block">
            <span className={label}>Full name</span>
            <input id="est-name" className={field} value={form.name} onChange={set('name')} placeholder="Your full name" autoComplete="name" />
          </label>
          <label className="block">
            <span className={label}>Phone number</span>
            <input id="est-phone" className={field} value={form.phone} onChange={set('phone')} placeholder="(432) 000-0000" type="tel" autoComplete="tel" />
          </label>
          <label className="block">
            <span className={label}>Email</span>
            <input id="est-email" className={field} value={form.email} onChange={set('email')} placeholder="you@example.com" type="email" autoComplete="email" />
          </label>
          <label className="block">
            <span className={label}>Property address</span>
            <input id="est-address" className={field} value={form.address} onChange={set('address')} placeholder={`123 Main St, ${site.city}`} autoComplete="street-address" />
          </label>
        </>
      ) : (
        <>
          <label className="block">
            <span className={label}>What would you like painted?</span>
            <select id="est-service" className={field} value={form.service} onChange={set('service')}>
              <option value="">Choose one</option>
              {site.services.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.name}
                </option>
              ))}
              <option value="other">Something else</option>
            </select>
          </label>
          <label className="block">
            <span className={label}>When would you like it done?</span>
            <select id="est-timing" className={field} value={form.timing} onChange={set('timing')}>
              <option value="">Choose one</option>
              <option>As soon as possible</option>
              <option>Within a month</option>
              <option>In 1 to 3 months</option>
              <option>Just getting prices</option>
            </select>
          </label>
          <label className="block">
            <span className={label}>Anything we should know? (optional)</span>
            <textarea id="est-details" className={`${field} min-h-[4.5rem]`} value={form.details} onChange={set('details')} />
          </label>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-[#b91c1c]">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy} className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[#111827] hover:brightness-105 disabled:opacity-60">
        {busy ? 'Sending…' : step === 1 ? 'Continue' : 'Get my free estimate'} <ArrowRight className="w-4 h-4" />
      </button>
      {step === 2 && (
        <button type="button" onClick={() => setStep(1)} className="w-full text-xs text-[#6b7280] underline">
          Back
        </button>
      )}
      <p className="text-[11px] leading-snug text-[#6b7280]">By sending this you agree {site.name} may call, text or email you about this project.</p>
    </form>
  );
}

/** Drag to compare a before and its after. */
function BeforeAfter({ pair }: { pair: SiteData['photos']['pairs'][number] }) {
  const [pos, setPos] = useState(50);
  return (
    <figure className="space-y-2">
      <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-[#0b1220]">
        <img src={pair.after} alt={`After: ${pair.caption}`} className="absolute inset-0 h-full w-full object-cover" loading="lazy" />
        <div className="absolute inset-0 overflow-hidden" style={{ width: `${pos}%` }}>
          <img src={pair.before} alt="Before" className="absolute inset-0 h-full w-full max-w-none object-cover" style={{ width: `${10000 / Math.max(pos, 1)}%` }} loading="lazy" />
        </div>
        <div className="absolute inset-y-0 w-0.5 bg-[#ffffff]" style={{ left: `${pos}%` }} aria-hidden="true" />
        <span className="absolute left-2 top-2 rounded bg-[#000000]/60 px-2 py-0.5 text-[11px] font-semibold uppercase text-[#ffffff]">Before</span>
        <span className="absolute right-2 top-2 rounded bg-[#000000]/60 px-2 py-0.5 text-[11px] font-semibold uppercase text-[#ffffff]">After</span>
        <input type="range" min={0} max={100} value={pos} onChange={(e) => setPos(Number(e.target.value))} aria-label="Compare before and after" className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0" />
      </div>
      {pair.caption && <figcaption className="text-sm text-[#4b5563]">{pair.caption}</figcaption>}
    </figure>
  );
}

function Header({ site, base }: { site: SiteData; base: string }) {
  const [open, setOpen] = useState(false);
  const links: Array<[string, string]> = [
    ['Services', `${base}/#services`],
    ['Our work', `${base}/#work`],
    ['FAQ', `${base}/#faq`],
  ];
  return (
    <header className="sticky top-0 z-30 bg-[var(--primary)] text-[#ffffff] border-b border-[#ffffff]/10">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4">
        <a href={`${base}/`} className="text-xl font-bold tracking-tight" style={display}>
          {site.name}
        </a>
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium" aria-label="Site">
          {links.map(([l, h]) => (
            <a key={l} href={h} className="text-[#ffffff]/80 hover:text-[#ffffff]">
              {l}
            </a>
          ))}
          <a href={telOf(site.phone)} className="inline-flex items-center gap-1.5 text-[#ffffff]/90">
            <Phone className="w-4 h-4" /> {site.phone}
          </a>
          <a href={`${base}/#estimate`} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[#111827]">
            Get free estimate
          </a>
        </nav>
        <button type="button" className="md:hidden p-2" aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen(!open)}>
          {open ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
        </button>
      </div>
      {open && (
        <nav className="md:hidden border-t border-[#ffffff]/10 px-4 py-3 space-y-2" aria-label="Site menu">
          {links.map(([l, h]) => (
            <a key={l} href={h} onClick={() => setOpen(false)} className="block py-1 text-[#ffffff]/90">
              {l}
            </a>
          ))}
        </nav>
      )}
    </header>
  );
}

function Hero({ site, title, accent, photo, service }: { site: SiteData; title: string; accent: string; photo?: string; service?: string }) {
  return (
    <section className="relative overflow-hidden bg-[var(--primary)] text-[#ffffff]">
      {photo && <img src={photo} alt="" className="absolute inset-0 h-full w-full object-cover opacity-25" />}
      <div className="absolute inset-0 bg-gradient-to-r from-[var(--primary)] via-[var(--primary)]/90 to-[var(--primary)]/60" aria-hidden="true" />
      <div className="relative mx-auto grid max-w-6xl gap-10 px-4 py-12 md:grid-cols-[1.25fr_1fr] md:py-20">
        <div className="space-y-6">
          <span className="inline-flex items-center gap-2 rounded-full border border-[#ffffff]/20 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" /> {site.eyebrow}
          </span>
          <h1 className="text-4xl leading-tight sm:text-5xl md:text-6xl" style={display}>
            {title} <em className="text-[var(--accent)] underline decoration-[var(--accent)] decoration-2 underline-offset-8">{accent}</em>
          </h1>
          {site.rating && site.reviewCount ? (
            <p className="inline-flex flex-wrap items-center gap-2 rounded-full border border-[#ffffff]/20 px-3 py-1.5 text-sm" aria-label="Google rating">
              <span className="flex text-[var(--accent)]" aria-hidden="true">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Star key={i} className="w-4 h-4 fill-current" />
                ))}
              </span>
              <b>{site.rating.toFixed(1)} rating</b>
              <span className="text-[#ffffff]/70">{site.reviewCount}+ Google reviews</span>
            </p>
          ) : null}
          <p className="max-w-xl text-[#ffffff]/80">{site.about}</p>
          <ul className="grid gap-2 sm:grid-cols-2" aria-label="Why us">
            {site.trust.map((t) => (
              <li key={t} className="flex items-center gap-2 rounded-xl border border-[#ffffff]/15 bg-[#ffffff]/5 px-3 py-2.5 text-sm">
                <ShieldCheck className="w-4 h-4 flex-shrink-0 text-[var(--accent)]" /> {t}
              </li>
            ))}
          </ul>
        </div>
        <div id="estimate" className="scroll-mt-24">
          <EstimateForm site={site} service={service} />
        </div>
      </div>
    </section>
  );
}

function Faqs({ faqs, city }: { faqs: SiteData['faqs']; city: string }) {
  if (!faqs.length) return null;
  return (
    <section id="faq" className="scroll-mt-20 bg-[#f7f5f0]">
      <div className="mx-auto max-w-4xl px-4 py-14 space-y-6">
        <h2 className="text-3xl md:text-4xl text-[#111827]" style={display}>
          Questions {city} homeowners <em className="text-[var(--accent)]">ask</em>
        </h2>
        <div className="space-y-2">
          {faqs.map((f) => (
            <details key={f.q} className="group rounded-xl border border-[#e5e1d8] bg-[#ffffff] p-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-[#111827]">
                {f.q} <ChevronDown className="w-4 h-4 flex-shrink-0 transition group-open:rotate-180" />
              </summary>
              <p className="mt-2 text-[#4b5563]">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Footer({ site }: { site: SiteData }) {
  return (
    <footer className="bg-[var(--primary)] text-[#ffffff]/80">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-10 pb-28 md:pb-10 text-sm">
        <div>
          <p className="text-lg text-[#ffffff]" style={display}>
            {site.name}
          </p>
          <p>Serving {site.serviceArea.join(', ')}</p>
        </div>
        <a href={telOf(site.phone)} className="inline-flex items-center gap-2 text-[#ffffff]">
          <Phone className="w-4 h-4" /> {site.phone}
        </a>
      </div>
    </footer>
  );
}

/** On phones: Call Now and Free Estimate, always in reach. */
function StickyBar({ site, base }: { site: SiteData; base: string }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-[1fr_1.6fr] gap-2 border-t border-[#ffffff]/10 bg-[var(--primary)] p-3 md:hidden" style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}>
      <a href={telOf(site.phone)} className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#ffffff]/25 py-3 font-semibold text-[#ffffff]">
        <Phone className="w-4 h-4" /> Call now
      </a>
      <a href={`${base}/#estimate`} className="inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--accent)] py-3 font-semibold text-[#111827]">
        <Calendar className="w-4 h-4" /> Free estimate
      </a>
    </div>
  );
}

function Home({ site, base }: { site: SiteData; base: string }) {
  const firstPhoto = Object.values(site.photos.byService).flat()[0]?.url;
  return (
    <>
      <Hero site={site} title={site.headline} accent={site.headlineAccent} photo={firstPhoto} />
      <section id="services" className="scroll-mt-20 bg-[#ffffff]">
        <div className="mx-auto max-w-6xl px-4 py-14 space-y-8">
          <h2 className="text-3xl md:text-4xl text-[#111827]" style={display}>
            What we <em className="text-[var(--accent)]">paint</em>
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {site.services.map((s) => {
              const photo = site.photos.byService[s.slug]?.[0];
              return (
                <a key={s.slug} href={`${base}/services/${s.slug}`} className="group overflow-hidden rounded-2xl border border-[#e5e7eb] bg-[#ffffff] text-[#111827] hover:shadow-lg">
                  <div className="aspect-[4/3] bg-[#e5e7eb]">{photo && <img src={photo.url} alt={photo.alt} className="h-full w-full object-cover" loading="lazy" />}</div>
                  <div className="p-4 space-y-1">
                    <p className="text-xl" style={display}>
                      {s.name}
                    </p>
                    <p className="text-sm text-[#4b5563]">{s.blurb}</p>
                    <span className="inline-flex items-center gap-1 text-sm font-semibold text-[var(--primary)]">
                      Learn more <ArrowRight className="w-4 h-4 transition group-hover:translate-x-0.5" />
                    </span>
                  </div>
                </a>
              );
            })}
          </div>
        </div>
      </section>
      {site.photos.pairs.length > 0 && (
        <section id="work" className="scroll-mt-20 bg-[var(--primary)] text-[#ffffff]">
          <div className="mx-auto max-w-6xl px-4 py-14 space-y-8">
            <h2 className="text-3xl md:text-4xl" style={display}>
              Real projects, <em className="text-[var(--accent)]">before and after</em>
            </h2>
            <div className="grid gap-6 md:grid-cols-2 [&_figcaption]:text-[#ffffff]/70">
              {site.photos.pairs.map((p) => (
                <BeforeAfter key={p.after} pair={p} />
              ))}
            </div>
          </div>
        </section>
      )}
      {site.reviews.length > 0 && (
        <section className="bg-[#ffffff]">
          <div className="mx-auto max-w-6xl px-4 py-14 space-y-6">
            <h2 className="text-3xl md:text-4xl text-[#111827]" style={display}>
              What homeowners <em className="text-[var(--accent)]">say</em>
            </h2>
            <div className="grid gap-4 md:grid-cols-3">
              {site.reviews.map((r) => (
                <blockquote key={r.name + r.text} className="rounded-2xl border border-[#e5e7eb] p-5 text-[#111827]">
                  <p className="text-[#374151]">“{r.text}”</p>
                  <footer className="mt-3 text-sm font-semibold">
                    {r.name}
                    {r.town ? <span className="font-normal text-[#6b7280]"> · {r.town}</span> : null}
                  </footer>
                </blockquote>
              ))}
            </div>
          </div>
        </section>
      )}
      <Faqs faqs={site.faqs} city={site.city} />
      <section className="bg-[#ffffff]">
        <div className="mx-auto max-w-6xl px-4 py-12 flex flex-wrap items-center justify-between gap-4">
          <p className="text-2xl text-[#111827]" style={display}>
            Proudly serving <em className="text-[var(--accent)]">{site.serviceArea.join(' & ')}</em>
          </p>
          <a href={`${base}/#estimate`} className="inline-flex items-center gap-2 rounded-lg bg-[var(--primary)] px-5 py-3 font-semibold text-[#ffffff]">
            <Check className="w-4 h-4" /> Book your free estimate
          </a>
        </div>
      </section>
    </>
  );
}

function ServicePage({ site, slug }: { site: SiteData; slug: string }) {
  const service = site.services.find((s) => s.slug === slug);
  if (!service) return <p className="p-10 text-center text-[#111827]">That service isn’t on this site.</p>;
  const photos = site.photos.byService[slug] ?? [];
  return (
    <>
      <Hero site={site} title={`${service.name} in`} accent={`${site.city}, ${site.state}`} photo={photos[0]?.url} service={slug} />
      <section className="bg-[#ffffff]">
        <div className="mx-auto max-w-6xl px-4 py-14 space-y-6">
          <p className="max-w-2xl text-lg text-[#374151]">{service.blurb}</p>
          {photos.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {photos.map((p) => (
                <img key={p.url} src={p.url} alt={p.alt} className="aspect-[4/3] w-full rounded-xl object-cover" loading="lazy" />
              ))}
            </div>
          )}
        </div>
      </section>
      <Faqs faqs={site.faqs} city={site.city} />
    </>
  );
}

/** The whole site: `base` is "" on its own domain and "/site/<slug>" in a preview; `path` is the page within it. */
export const CompanySite: React.FC<{ site: SiteData; base: string; path: string }> = ({ site, base, path }) => {
  const slug = /^\/services\/([a-z0-9-]+)/.exec(path)?.[1];
  const service = slug ? site.services.find((s) => s.slug === slug) : undefined;
  useHead(site, `${base}${path}`, service ? `${service.name} in ${site.city}, ${site.state} | ${site.name}` : `${site.name} | Painting in ${site.serviceArea.join(' & ')}`);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!window.location.hash) top.current?.scrollIntoView?.();
  }, [path]);
  return (
    <div ref={top} className="min-h-screen shrink-0 bg-[#ffffff] font-[Inter,system-ui,sans-serif]" style={{ '--primary': site.colors.primary, '--accent': site.colors.accent } as React.CSSProperties}>
      {site.sample && (
        <p className="bg-[#fef3c7] px-4 py-2 text-center text-sm text-[#92400e]" role="note">
          Preview with sample details. Not published: replace or confirm them in Ops → Website first.
        </p>
      )}
      <Header site={site} base={base} />
      <main>{slug ? <ServicePage site={site} slug={slug} /> : <Home site={site} base={base} />}</main>
      <Footer site={site} />
      <StickyBar site={site} base={base} />
    </div>
  );
};

export default CompanySite;
