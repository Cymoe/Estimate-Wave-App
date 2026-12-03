import React, { useState } from 'react';
import { ArrowDown, ArrowRight } from 'lucide-react';
import { growthAPI, type GrowthApplicationForm } from '../lib/api';
import { useGrowthPage } from '../lib/live';

/**
 * /growth: the page painting company owners land on from the owner's Instagram and TikTok. His story (a painting
 * company first, then the system he built to book its estimates), GoodFit's real ad numbers when he switches them
 * on, his latest videos, and a short form for those who won't DM. Applications land in Ops → Content.
 *
 * Dark in every theme: its colours are written as values (text-[#f3f4f6], not text-white) because the app's light
 * theme (styles/light-theme.css) repaints text-white and the white borders dark, which made the page unreadable.
 */

export interface GrowthPageData {
  instagram: string | null;
  tiktok: string | null;
  videos: Array<{ title: string; url: string }>;
  numbers: { running: number; spendCents: number; leads: number; estimates: number; jobs: number; jobCents: number } | null;
}

const money = (cents: number) => `$${Math.round(cents / 100).toLocaleString('en-US')}`;

/** The story, in his order. Each chapter is one short beat. */
const CHAPTERS = [
  {
    n: '01',
    title: 'I run a painting company.',
    text: 'GoodFit Painting, in Midland, Texas. Cabinets, interiors, exteriors. Same work you do, same headaches.',
  },
  {
    n: '02',
    title: 'The leads weren’t the problem. Getting back to them was.',
    text: 'Homeowners asked for quotes while we were on a ladder or done for the day. By the time we called back, a lot of them had already booked someone else.',
  },
  {
    n: '03',
    title: 'So I built the machine.',
    text: 'Ads made from our own jobs. Every lead answered in minutes, nights and weekends too. Estimates booked straight onto the calendar. Every dollar tracked to the job it turned into.',
  },
  {
    n: '04',
    title: 'Now I run it for a few other painters.',
    text: 'Five painting companies at a time, so every one gets it done right. You show up and quote. We handle the rest.',
  },
];

const blank: GrowthApplicationForm = { name: '', company: '', email: '', phone: '', town: '', state: '', jobsPerMonth: '', adSpend: '', instagram: '', notes: '' };

function Numbers({ numbers }: { numbers: GrowthPageData['numbers'] }) {
  if (!numbers)
    return <p className="text-[#f3f4f6]/60">GoodFit’s numbers go up here as they come in: ad spend, leads, booked estimates and jobs sold. Real ones, every week.</p>;
  const cells: Array<[string, string]> = [
    ['Spent on ads', money(numbers.spendCents)],
    ['Leads', String(numbers.leads)],
    ['Estimates booked', String(numbers.estimates)],
    ['Jobs sold', numbers.jobs ? `${numbers.jobs} · ${money(numbers.jobCents)}` : '0'],
  ];
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 md:grid-cols-4 gap-3" data-testid="growth-numbers">
        {cells.map(([label, value]) => (
          <div key={label} className="rounded-2xl border border-[#ffffff]/10 p-4">
            <dt className="font-mono text-[11px] uppercase tracking-[0.15em] text-[#f3f4f6]/50">{label}</dt>
            <dd className="mt-1 font-condensed font-bold text-3xl tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-[#f3f4f6]/50">GoodFit Painting’s own ads, to date. Updated live.</p>
    </div>
  );
}

function ApplyForm() {
  const [form, setForm] = useState<GrowthApplicationForm>(blank);
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'duplicate'>('idle');
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof GrowthApplicationForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const field = 'w-full rounded-xl bg-[#ffffff]/5 border border-[#ffffff]/15 px-4 py-3 text-[#f3f4f6] placeholder-[#f3f4f6]/40 focus:outline-none focus:border-[#34d399]';
  if (state === 'sent' || state === 'duplicate')
    return (
      <p role="status" className="rounded-2xl border border-[#34d399]/30 bg-[#10b981]/10 p-5 text-[#a7f3d0]">
        {state === 'sent' ? 'Got it. I’ll reach out within one business day.' : 'You’re already on the list. I’ll reach out within one business day.'}
      </p>
    );
  return (
    <form
      className="grid sm:grid-cols-2 gap-3"
      aria-label="Apply"
      onSubmit={(e) => {
        e.preventDefault();
        setState('sending');
        setError(null);
        growthAPI
          .apply(form)
          .then((r) => setState(r.duplicate ? 'duplicate' : 'sent'))
          .catch((err: unknown) => {
            setError(err instanceof Error && err.message ? err.message : 'That didn’t go through. Try again.');
            setState('idle');
          });
      }}
    >
      <input id="g-name" className={field} placeholder="Your name" aria-label="Your name" value={form.name} onChange={set('name')} required />
      <input id="g-company" className={field} placeholder="Company" aria-label="Company" value={form.company} onChange={set('company')} required />
      <input id="g-email" className={field} placeholder="Email" aria-label="Email" type="email" value={form.email} onChange={set('email')} required />
      <input id="g-phone" className={field} placeholder="Phone" aria-label="Phone" type="tel" value={form.phone} onChange={set('phone')} required />
      <input id="g-town" className={field} placeholder="Town" aria-label="Town" value={form.town} onChange={set('town')} required />
      <input id="g-state" className={field} placeholder="State" aria-label="State" value={form.state} onChange={set('state')} required />
      <input id="g-jobs" className={field} placeholder="Jobs a month (about)" aria-label="Jobs a month" value={form.jobsPerMonth} onChange={set('jobsPerMonth')} />
      <input id="g-spend" className={field} placeholder="Ad spend a month (about)" aria-label="Ad spend a month" value={form.adSpend} onChange={set('adSpend')} />
      <input id="g-ig" className={`${field} sm:col-span-2`} placeholder="Instagram (optional)" aria-label="Instagram" value={form.instagram} onChange={set('instagram')} />
      <textarea id="g-notes" className={`${field} sm:col-span-2 min-h-[6rem]`} placeholder="Anything else (optional)" aria-label="Anything else" value={form.notes} onChange={set('notes')} />
      {error && (
        <p role="alert" className="sm:col-span-2 text-sm text-[#fca5a5]">
          {error}
        </p>
      )}
      <button type="submit" disabled={state === 'sending'} className="sm:col-span-2 inline-flex items-center justify-center gap-2 bg-[#34d399] text-[#000000] font-semibold rounded-full px-6 py-3 hover:bg-[#6ee7b7] disabled:opacity-60">
        {state === 'sending' ? 'Sending…' : 'Apply'} <ArrowRight className="w-4 h-4" />
      </button>
    </form>
  );
}

export const GrowthPage: React.FC = () => {
  const data = useGrowthPage<GrowthPageData>();
  const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  const handle = (h: string | null, site: 'instagram' | 'tiktok') =>
    h ? (
      <a href={site === 'instagram' ? `https://www.instagram.com/${h}/` : `https://www.tiktok.com/@${h}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-full border border-[#ffffff]/15 px-4 py-2 hover:border-[#34d399]/60">
        {site === 'instagram' ? 'Instagram' : 'TikTok'} <span className="text-[#f3f4f6]/60">@{h}</span>
      </a>
    ) : null;
  return (
    <div className="min-h-screen shrink-0 bg-[#0a0d0b] text-[#f3f4f6]">
      <main>
        <section className="relative overflow-hidden">
          <div className="absolute -top-40 -right-40 w-[40rem] h-[40rem] rounded-full bg-[#10b981]/10 blur-3xl pointer-events-none" aria-hidden="true" />
          <div className="max-w-5xl mx-auto px-4 pt-14 pb-16 md:pt-20 md:pb-24">
            <p className="flex items-center gap-2 font-mono text-[11px] md:text-xs uppercase tracking-[0.2em] text-[#34d399] mb-6">
              <span className="w-1.5 h-1.5 rounded-full bg-[#34d399]" aria-hidden="true" />
              For owner-run painting companies
            </p>
            <h1 className="font-condensed font-black uppercase leading-[0.92] text-5xl sm:text-6xl md:text-7xl tracking-tight">
              I run a painting company. Then I built the machine that <span className="text-[#34d399]">books its estimates.</span>
            </h1>
            <p className="mt-6 text-lg text-[#f3f4f6]/70 max-w-xl">Now I run it for a few other painters. You show up and quote.</p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-2 bg-[#34d399] text-[#000000] font-semibold rounded-full px-6 py-3">
                DM me <code className="font-mono bg-[#000000] text-[#34d399] rounded px-2">GROWTH</code>
              </span>
              <button type="button" onClick={() => go('apply')} className="inline-flex items-center gap-2 text-[#f3f4f6]/80 hover:text-[#ffffff] px-4 py-3">
                Or apply here <ArrowDown className="w-4 h-4" />
              </button>
            </div>
          </div>
        </section>

        <section className="border-t border-[#ffffff]/10" aria-label="The story">
          <ol className="max-w-5xl mx-auto px-4 py-14 md:py-20 grid gap-10">
            {CHAPTERS.map((c) => (
              <li key={c.n} className="grid md:grid-cols-[6rem_1fr] gap-2 md:gap-8">
                <span className="font-mono text-xs text-[#34d399] pt-2">{c.n}</span>
                <div>
                  <h2 className="font-condensed font-bold uppercase text-3xl md:text-4xl tracking-tight">{c.title}</h2>
                  <p className="mt-3 text-[#f3f4f6]/70 max-w-2xl">{c.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="border-t border-[#ffffff]/10" aria-labelledby="numbers-h">
          <div className="max-w-5xl mx-auto px-4 py-14 md:py-20 space-y-6">
            <h2 id="numbers-h" className="font-condensed font-bold uppercase text-3xl md:text-4xl tracking-tight">
              The numbers, <span className="text-[#34d399]">out loud.</span>
            </h2>
            {data === undefined ? <p className="text-[#f3f4f6]/50">Loading…</p> : <Numbers numbers={data.numbers} />}
          </div>
        </section>

        <section className="border-t border-[#ffffff]/10" aria-labelledby="follow-h">
          <div className="max-w-5xl mx-auto px-4 py-14 md:py-20 space-y-6">
            <h2 id="follow-h" className="font-condensed font-bold uppercase text-3xl md:text-4xl tracking-tight">Follow the build.</h2>
            <p className="text-[#f3f4f6]/70 max-w-2xl">What I try on GoodFit, what it cost, and what worked. Every week.</p>
            {data && (data.videos.length > 0 ? (
              <ul className="grid gap-2" data-testid="growth-videos">
                {data.videos.map((v) => (
                  <li key={v.url}>
                    <a href={v.url} target="_blank" rel="noreferrer" className="flex items-center justify-between gap-3 rounded-2xl border border-[#ffffff]/10 px-5 py-4 hover:border-[#34d399]/50">
                      <span className="font-medium">{v.title}</span>
                      <ArrowRight className="w-4 h-4 text-[#f3f4f6]/40 flex-shrink-0" />
                    </a>
                  </li>
                ))}
              </ul>
            ) : null)}
            <div className="flex flex-wrap gap-2">
              {handle(data?.instagram ?? null, 'instagram')}
              {handle(data?.tiktok ?? null, 'tiktok')}
            </div>
          </div>
        </section>

        <section id="apply" className="border-t border-[#ffffff]/10 scroll-mt-6" aria-labelledby="apply-h">
          <div className="max-w-3xl mx-auto px-4 py-14 md:py-20 space-y-6">
            <h2 id="apply-h" className="font-condensed font-bold uppercase text-4xl md:text-5xl tracking-tight">
              Want your calendar <span className="text-[#34d399]">full?</span>
            </h2>
            <p className="text-[#f3f4f6]/70">Five painting companies at a time. DM me GROWTH, or tell me about your company here and I’ll reach out within one business day.</p>
            <ApplyForm />
          </div>
        </section>
      </main>
      <footer className="border-t border-[#ffffff]/10">
        <div className="max-w-5xl mx-auto px-4 py-8 text-sm text-[#f3f4f6]/50">Myles · GoodFit Painting · Midland, Texas</div>
      </footer>
    </div>
  );
};

export default GrowthPage;
