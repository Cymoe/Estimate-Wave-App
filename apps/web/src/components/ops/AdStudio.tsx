import React from 'react';
import { createPortal } from 'react-dom';
import { Check, Play, X } from 'lucide-react';
import { usePanel } from './ui';

/**
 * The full-screen look of Create ads (the owner, Dec 2026, after Foreplay): a step bar across the top, the step's
 * choices as large rows on the left, and on the right the post as it will show on Facebook or in Reels, redrawn as
 * each choice is made. Only the look lives here; what is chosen and made stays in AdsCard's CreateAd.
 */

const NAVY = '#0f1c42';
const GOLD = '#f2c043';
export const display = "font-['Anton',_'Roboto_Condensed',_sans-serif] uppercase tracking-[0.01em] font-normal";
export const mono = "font-['Roboto_Mono',_monospace] uppercase tracking-[0.14em]";

export interface StudioStep {
  label: string;
}

export const Studio: React.FC<{
  title: string;
  crumb: string;
  steps: StudioStep[];
  step: number;
  /** Jump back to an earlier step (later ones open with Next). */
  onStep: (i: number) => void;
  onClose: () => void;
  kicker: string;
  question: string;
  help?: string;
  preview: React.ReactNode;
  footer: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, crumb, steps, step, onStep, onClose, kicker, question, help, preview, footer, children }) => {
  const panel = usePanel<HTMLDivElement>(onClose);
  return createPortal(
    <div
      ref={panel}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[10050] flex flex-col bg-[#0b0b0c] text-[#f4f4f5] outline-none"
    >
      <header className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 sm:px-6 py-3 border-b border-[#26262a]">
        <button type="button" onClick={onClose} aria-label="Close" className="w-12 h-12 flex items-center justify-center border border-[#3a3a40] text-[#f4f4f5]">
          <X className="w-5 h-5" />
        </button>
        <div className="flex flex-col">
          <span className={`${mono} text-[11px] text-[#a1a1aa]`}>{crumb}</span>
          <span className={`${display} text-[28px] leading-none`}>{title}</span>
        </div>
        <nav aria-label="Steps" className="flex-[1_1_420px] grid gap-2.5" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
          {steps.map((s, i) => (
            <button
              key={s.label}
              type="button"
              disabled={i > step}
              aria-current={i === step ? 'step' : undefined}
              onClick={() => onStep(i)}
              className={`text-left disabled:cursor-default ${i === step ? 'text-[#f4f4f5]' : 'text-[#a1a1aa]'}`}
            >
              <span className="block h-1 mb-2" style={{ background: i <= step ? GOLD : '#2a2a2e' }} />
              <span className={`${mono} text-[11px]`}>
                {String(i + 1).padStart(2, '0')} {s.label}
              </span>
            </button>
          ))}
        </nav>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden flex flex-col lg:flex-row">
        <section className="flex-1 min-w-0 lg:overflow-y-auto px-4 sm:px-8 py-6 sm:py-8 space-y-5">
          <span className={`${mono} block text-xs text-[#f2c043]`}>{kicker}</span>
          <h2 className={`${display} text-[40px] sm:text-[52px] leading-none m-0`}>{question}</h2>
          {help && <p className="text-[16px] leading-relaxed text-[#a1a1aa] max-w-[640px]">{help}</p>}
          {children}
        </section>
        <aside aria-label="Preview" className="lg:w-[440px] xl:w-[500px] flex-none lg:overflow-y-auto border-t lg:border-t-0 lg:border-l border-[#26262a] bg-[#0f0f11] px-4 sm:px-8 py-6 sm:py-8">
          {preview}
        </aside>
      </div>
      <footer className="flex flex-wrap items-center gap-3 px-4 sm:px-6 py-3 border-t border-[#3a3a40]">
        <p className="flex-[1_1_320px] text-sm text-[#a1a1aa]">
          <b className="text-[#f4f4f5]">Nothing goes live yet.</b> It waits in This week once made. Nothing goes to Meta until you approve it, and nothing runs until the campaign is on.
        </p>
        {footer}
      </footer>
    </div>,
    document.body,
  );
};

/** The footer's buttons, in the studio's lettering. */
export const studioBack = `${display} min-h-[52px] px-7 text-[20px] border-2 border-[#f4f4f5] text-[#f4f4f5] disabled:opacity-40`;
export const studioGo = `${display} min-h-[52px] px-7 text-[20px] bg-[#f2c043] text-[#0f1c42] disabled:bg-[#3a3a40] disabled:text-[#a1a1aa]`;

/**
 * One large choice: a number, its name and a line under it, and a gold box ticked when chosen. The name is the
 * first span, so a list of these reads as its names.
 */
export const ChoiceRow: React.FC<{ n: number; label: string; blurb?: string; checked: boolean; onPick: () => void }> = ({ n, label, blurb, checked, onPick }) => (
  <button
    type="button"
    role="radio"
    aria-checked={checked}
    onClick={onPick}
    className={`w-full grid grid-cols-[32px_1fr_40px] items-center gap-x-4 py-4 pl-3 pr-4 text-left border-b border-[#26262a] border-l-4 ${checked ? 'bg-[#18181b] border-l-[#f2c043]' : 'border-l-transparent'}`}
  >
    <small aria-hidden="true" className={`${mono} text-[13px] row-span-2 ${checked ? 'text-[#f2c043]' : 'text-[#a1a1aa]'}`}>
      {String(n).padStart(2, '0')}
    </small>
    <span className={`${display} text-[24px] sm:text-[28px] leading-tight text-[#f4f4f5]`}>{label}</span>
    <i aria-hidden="true" className={`row-span-2 col-start-3 row-start-1 w-9 h-9 flex items-center justify-center border-2 ${checked ? 'bg-[#f2c043] border-[#f2c043] text-[#0f1c42]' : 'border-[#71717a]'}`}>
      {checked && <Check className="w-5 h-5" strokeWidth={3} />}
    </i>
    {blurb && <span className="col-start-2 text-[15px] text-[#a1a1aa]">{blurb}</span>}
  </button>
);

/** What each service's sample post says. A sample only: the real words are written when the ads are made. */
export const SERVICE_SAMPLES: Record<string, { blurb: string; text: string; head: string }> = {
  cabinets: { blurb: 'Kitchen and bath cabinets, painted', text: 'Paint the cabinets you already have. No remodel. Get a free quote.', head: 'Same cabinets. New kitchen.' },
  exterior: { blurb: 'The outside of a home: siding, trim, brick', text: 'A tired house looks cared for again. Get a free quote.', head: 'Fresh paint. Same house.' },
  interior: { blurb: 'Rooms, doors, closets, built-ins, stairs', text: 'Rooms, doors, closets and trim, sprayed smooth. Get a free quote.', head: 'Every room, refreshed.' },
  everything: { blurb: 'Inside, outside and cabinets in one set', text: 'Inside or out, we paint it. Get a free quote.', head: 'Inside and out.' },
};

export type Placement = 'feed' | 'reels';

const Stripes: React.FC<{ label: string; className?: string; children?: React.ReactNode }> = ({ label, className = '', children }) => (
  <div className={`relative flex items-center justify-center overflow-hidden bg-[repeating-linear-gradient(135deg,#d9d9d9_0_14px,#e8e8e8_14px_28px)] ${className}`}>
    <span className={`${mono} bg-white px-2.5 py-1.5 text-[11px] text-[#333]`}>{label}</span>
    {children}
  </div>
);

/**
 * The post as it will show: the page's name, the text above the picture, the picture laid out as the chosen kind
 * draws it, and the headline and button under it. Feed is 4:5; Reels is 9:16 with the name over the top and the
 * button over the bottom, as Meta lays them.
 */
export const AdPreview: React.FC<{
  brand: string;
  service?: { key: string; label: string };
  medium: 'image' | 'video';
  /** The image type's layout and whether it prints words, or the kind of video. */
  layout?: 'single' | 'pair' | 'grid';
  clean?: boolean;
  videoKind?: string;
  videoLabel?: string;
  poster?: string;
  placement: Placement;
  onPlacement: (p: Placement) => void;
}> = ({ brand, service, medium, layout = 'single', clean, videoKind, videoLabel, poster, placement, onPlacement }) => {
  const sample = (service && SERVICE_SAMPLES[service.key]) ?? { text: service ? `${service.label}. Get a free quote.` : 'Choose what the ad is about.', head: service?.label ?? '' };
  const work = service ? service.label.replace(/ painting$/i, '').toUpperCase() : 'YOUR WORK';
  const mark = brand
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const isClip = medium === 'video' && videoKind === 'clip';
  const reels = placement === 'reels';
  const picture =
    medium === 'video' ? (
      isClip && poster ? (
        <div className="relative w-full h-full bg-black">
          <img src={poster} alt="" className="w-full h-full object-cover" />
          <span className={`${display} absolute left-1/2 top-1/2 -translate-x-1/2 translate-y-10 text-white/50 text-lg`}>{brand}</span>
        </div>
      ) : (
        <Stripes label={isClip ? '[ YOUR CLIP ]' : `[ ${(videoLabel ?? 'VIDEO').toUpperCase()} ]`} className="w-full h-full">
          <span aria-hidden="true" className="absolute top-[calc(50%-72px)] w-14 h-14 rounded-full bg-black/60 flex items-center justify-center">
            <Play className="w-6 h-6 text-white fill-white" />
          </span>
          {videoKind === 'effects' && <span className={`${mono} absolute top-3 right-3 bg-black/70 text-white text-[10px] px-2 py-1`}>AI effects</span>}
        </Stripes>
      )
    ) : layout === 'pair' ? (
      <div className="grid grid-cols-2 gap-0.5 w-full h-full bg-white">
        {['Before', 'After'].map((s) => (
          <Stripes key={s} label={`[ ${work} ]`} className="h-full">
            {!clean && <span className={`${mono} absolute top-2 left-2 bg-[#0f1c42] text-[#f2c043] text-[10px] px-1.5 py-1`}>{s}</span>}
          </Stripes>
        ))}
      </div>
    ) : layout === 'grid' ? (
      <div className="grid grid-cols-2 grid-rows-2 gap-0.5 w-full h-full bg-white">
        <Stripes label="[ JOB 1 ]" className="col-span-2" />
        <Stripes label="[ JOB 2 ]" />
        <Stripes label="[ JOB 3 ]" />
      </div>
    ) : (
      <Stripes label={`[ ${work} PHOTO ]`} className="w-full h-full" />
    );
  // A branded image carries the headline in the brand lettering; a plain one, a job site clip or a video doesn't here.
  const band = medium === 'image' && !clean && (
    <div className="absolute inset-x-0 bottom-0 px-4 py-3 flex flex-col gap-1" style={{ background: NAVY }}>
      <span className={`${display} text-white text-[24px] leading-none`}>{sample.head}</span>
      <span className="font-serif italic text-[15px]" style={{ color: GOLD }}>
        Get your free quote.
      </span>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className={`${mono} text-xs`}>How it will look</span>
        <div role="radiogroup" aria-label="Where it shows" className="flex border border-[#3a3a40]">
          {(
            [
              ['feed', 'Feed 4:5'],
              ['reels', 'Reels 9:16'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={placement === key}
              onClick={() => onPlacement(key)}
              className={`${mono} min-h-[40px] px-3 text-[11px] ${placement === key ? 'bg-[#f2c043] text-[#0f1c42]' : 'text-[#f4f4f5]'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className={`bg-white text-[#1c1e21] shadow-[10px_10px_0_#000] mx-auto ${reels ? 'w-[270px]' : 'w-full max-w-[310px]'}`}>
        {!reels && (
          <>
            <div className="flex items-center gap-2.5 px-4 py-3">
              <span className={`${display} w-10 h-10 flex items-center justify-center text-lg`} style={{ background: NAVY, color: GOLD }}>
                {mark}
              </span>
              <span className="flex flex-col">
                <b className="text-[15px]">{brand}</b>
                <span className="text-[13px] text-[#65676b]">Sponsored</span>
              </span>
            </div>
            <p className="px-4 pb-3 text-[15px] leading-snug">{sample.text}</p>
          </>
        )}
        <div className={`relative overflow-hidden ${reels ? 'aspect-[9/16]' : 'aspect-[4/5]'}`}>
          {picture}
          {!reels && band}
          {reels && (
            <>
              <div className="absolute inset-x-0 top-0 p-3 flex items-center gap-2 bg-gradient-to-b from-black/50 to-transparent">
                <span className={`${display} w-7 h-7 flex items-center justify-center text-xs`} style={{ background: NAVY, color: GOLD }}>
                  {mark}
                </span>
                <b className="text-white text-[13px]">{brand} · Sponsored</b>
              </div>
              <div className="absolute inset-x-3 bottom-3 flex flex-col gap-2">
                <span className="text-white text-[13px] leading-snug [text-shadow:0_1px_2px_#000]">{sample.text}</span>
                <span className="text-center font-bold text-sm py-2.5" style={{ background: GOLD, color: NAVY }}>
                  Get quote
                </span>
              </div>
            </>
          )}
        </div>
        {!reels && (
          <div className="flex items-center justify-between gap-3 px-4 py-3 bg-[#f0f2f5]">
            <b className="text-base">{service?.label ?? 'Your ad'}</b>
            <span className="bg-[#e4e6eb] px-4 py-2.5 font-semibold text-[15px]">Get quote</span>
          </div>
        )}
      </div>
      <p className="text-sm leading-relaxed text-[#a1a1aa]">A sample only. The app picks your real photos and writes the words when you create the ads.</p>
    </div>
  );
};
