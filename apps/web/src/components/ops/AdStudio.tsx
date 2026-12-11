import React from "react";
import { createPortal } from "react-dom";
import { Check, Globe, MessageCircle, MoreHorizontal, Share2, ThumbsUp, X } from "lucide-react";
import { usePanel } from "./ui";

/**
 * The look of Create ads (the owner, Dec 2026, after Foreplay), a centred window: the step's question and its
 * choices as cards on the left, and on the right the post as it will show on Facebook or in Reels, redrawn as
 * each choice is made. Only the look lives here; what is chosen and made stays in AdsCard's CreateAd.
 */

const NAVY = "#0f1c42";
const GOLD = "#f2c043";
/** The ad's own lettering, used only inside the preview of the post: the screen around it is in the app's own type. */
const adFont =
  "font-['Anton',_'Roboto_Condensed',_sans-serif] uppercase tracking-[0.01em] font-normal";

export const Studio: React.FC<{
  title: string;
  onClose: () => void;
  question: string;
  help?: string;
  preview: React.ReactNode;
  footer: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, onClose, question, help, preview, footer, children }) => {
  const panel = usePanel<HTMLDivElement>(onClose);
  return createPortal(
    <div
      className="fixed inset-0 z-[10050] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full sm:max-w-6xl h-[94dvh] sm:h-[min(92dvh,900px)] flex flex-col overflow-hidden outline-none bg-[#121212] text-gray-100 border border-[#2A2A2A] rounded-t-lg sm:rounded-lg shadow-2xl"
      >
        {/* No title bar (the owner, Dec 2026: "unnecessary"). */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-2 right-2 z-10 w-11 h-11 flex items-center justify-center rounded text-gray-400 hover:text-white hover:bg-[#1A1A1A]"
        >
          <X className="w-5 h-5" />
        </button>
        <div className="flex-1 min-h-0 overflow-y-auto md:overflow-hidden flex flex-col md:flex-row">
          <section className="flex-1 min-w-0 md:overflow-y-auto p-5 sm:p-6 pt-14 md:pt-6 space-y-4">
            {/* The question and its help aren't shown (the owner, Dec 2026: only the choices); a screen reader still gets them. */}
            <h3 className="sr-only">{question}</h3>
            {help && <p className="sr-only">{help}</p>}
            {children}
          </section>
{preview && (
                    <aside
            aria-label="Preview"
            className="md:w-[360px] lg:w-[400px] flex-none md:overflow-y-auto border-t md:border-t-0 md:border-l border-[#2A2A2A] bg-[#0d0d0d] p-5 sm:p-6 md:pt-14"
          >
            {preview}
          </aside>
          )}
        </div>
        <footer className="flex flex-wrap items-center gap-3 px-5 py-3 border-t border-[#2A2A2A]">
          <p className="flex-[1_1_280px] text-xs text-gray-400">
            <b className="text-gray-200 font-medium">Nothing goes live yet.</b>{" "}
            It waits in This week once made. Nothing goes to Meta until you
            approve it, and nothing runs until the campaign is on.
          </p>
          {footer}
        </footer>
      </div>
    </div>,
    document.body,
  );
};

/** The footer's buttons, in the studio's lettering. */
export const studioBack =
  "min-h-[44px] px-5 rounded border border-[#333] text-gray-200 text-sm font-medium hover:bg-[#1A1A1A] disabled:opacity-40";
export const studioGo =
  "min-h-[44px] px-5 rounded bg-[#e2b350] text-black text-sm font-semibold hover:bg-[#d4a640] disabled:bg-[#2A2A2A] disabled:text-gray-500";

/**
 * One large choice: a number, its name and a line under it, and a gold box ticked when chosen. The name is the
 * first span, so a list of these reads as its names.
 */
export const ChoiceRow: React.FC<{
  n: number;
  label: string;
  blurb?: string;
  checked: boolean;
  onPick: () => void;
  /** Why this one cannot be made, or may come out thin, with what the Library has now. */
  note?: string;
  /** Nothing to make it from: greyed out and not tappable. */
  disabled?: boolean;
}> = ({ n, label, blurb, checked, onPick, note, disabled }) => (
  <button
    type="button"
    role="radio"
    aria-checked={checked}
    disabled={disabled}
    onClick={onPick}
    className={`w-full grid grid-cols-[28px_1fr_32px] items-center gap-x-3 py-3 px-3 mb-2 text-left rounded-lg border disabled:opacity-45 disabled:cursor-not-allowed ${checked ? "bg-[#1A1A1A] border-[#e2b350]" : "border-[#2A2A2A] enabled:hover:bg-[#161616]"}`}
  >
    <small
      aria-hidden="true"
      className={`text-xs row-span-3 ${checked ? "text-[#e2b350]" : "text-gray-500"}`}
    >
      {String(n).padStart(2, "0")}
    </small>
    <span className="text-base sm:text-lg font-medium leading-snug text-gray-100">
      {label}
    </span>
    <i
      aria-hidden="true"
      className={`row-span-3 col-start-3 row-start-1 w-6 h-6 rounded-full flex items-center justify-center border-2 text-xs ${checked ? "bg-[#e2b350] border-[#e2b350] text-black" : "border-[#555]"}`}
    >
      {checked && <Check className="w-5 h-5" strokeWidth={3} />}
    </i>
    {blurb && (
      <span className="col-start-2 text-sm text-gray-400">{blurb}</span>
    )}
    {note && (
      <span className="col-start-2 text-sm text-amber-200/80">{note}</span>
    )}
  </button>
);

/** What each service's sample post says. A sample only: the real words are written when the ads are made. */
export const SERVICE_SAMPLES: Record<
  string,
  { blurb: string; text: string; head: string }
> = {
  cabinets: {
    blurb: "Kitchen and bath cabinets, painted",
    text: "Paint the cabinets you already have. No remodel. Get a free quote.",
    head: "Same cabinets. New kitchen.",
  },
  exterior: {
    blurb: "The outside of a home: siding, trim, brick",
    text: "A tired house looks cared for again. Get a free quote.",
    head: "Fresh paint. Same house.",
  },
  interior: {
    blurb: "Rooms, doors, closets, built-ins, stairs",
    text: "Rooms, doors, closets and trim, sprayed smooth. Get a free quote.",
    head: "Every room, refreshed.",
  },
  everything: {
    blurb: "Inside, outside and cabinets in one set",
    text: "Inside or out, we paint it. Get a free quote.",
    head: "Inside and out.",
  },
};

export type Placement = "feed" | "reels";

const Stripes: React.FC<{
  label: string;
  className?: string;
  children?: React.ReactNode;
}> = ({ label, className = "", children }) => (
  <div
    className={`relative flex items-center justify-center overflow-hidden bg-[repeating-linear-gradient(135deg,#d9d9d9_0_14px,#e8e8e8_14px_28px)] ${className}`}
  >
    <span className="bg-white rounded px-2.5 py-1.5 text-[11px] font-medium text-[#333]">
      {label}
    </span>
    {children}
  </div>
);

/** A Library file as the preview needs it. */
export interface PreviewAsset {
  id: string;
  kind: "photo" | "video";
  tags: string[];
  description?: string;
  url?: string;
  posterUrl?: string;
  thumbUrl?: string;
  pairKey?: string;
  jobId?: string;
  best?: boolean;
  animated?: boolean;
  createdAt: string;
}
interface PreviewService {
  /** The service's own tag (cabinets, exterior...): a clip tagged only with it still counts, as ads:serviceClips has it. */
  scope?: string;
  works: string[];
  notTag?: string;
  not?: RegExp;
}
/** What the preview shows, all from the Library: one finished photo, a real before and its after, three jobs, a clip. */
export interface PreviewPicks {
  photo?: string;
  before?: string;
  after?: string;
  trio: string[];
  /** Up to four finished photos of the work, for a video card to move through. */
  reel?: string[];
  clip?: { url?: string; poster?: string };
  /** A clip the app already made with AI from one of these photos: what an AI effects ad looks like, for real. */
  aiClip?: { url?: string; poster?: string };
  /** A finished ad of this kind and this work the app already made: the card and the preview play it, as it is. */
  made?: { url?: string; poster?: string; text?: string; opener?: boolean; /** A real ad of the kind, but of other work than the one picked. */ other?: boolean };
  /** How many different examples there are to step through with "Show another". */
  choices: number;
}

const still = (a: PreviewAsset) =>
  a.posterUrl ?? (a.kind === "photo" ? a.url : undefined) ?? a.thumbUrl;
const finished = (a: PreviewAsset) =>
  !a.tags.includes("before") && !a.tags.includes("process");

/**
 * The service's own real photos and clips for the preview, picked as the ad maker picks them (its type of work, and
 * nothing its rules turn away), the starred ones first, then the newest. `turn` steps to another example of each.
 */
export function previewPicks(
  assets: PreviewAsset[] | undefined,
  service: PreviewService | undefined,
  turn = 0,
  clipId?: string,
): PreviewPicks {
  if (!assets || !service) return { trio: [], choices: 0 };
  const fits = (a: PreviewAsset) =>
    !a.animated &&
    a.tags.some((t) => service.works.includes(t)) &&
    !(service.notTag && a.tags.includes(service.notTag)) &&
    !service.not?.test(a.description ?? "");
  const order = (a: PreviewAsset, b: PreviewAsset) =>
    Number(Boolean(b.best)) - Number(Boolean(a.best)) ||
    b.createdAt.localeCompare(a.createdAt);
  const photos = assets
    .filter((a) => a.kind === "photo" && still(a) && fits(a))
    .sort(order);
  const afters = photos.filter(finished);
  const pairs = photos
    .filter((a) => a.tags.includes("before") && a.pairKey)
    .map((b) => [b, afters.find((a) => a.pairKey === b.pairKey)] as const)
    .filter((x): x is readonly [PreviewAsset, PreviewAsset] => Boolean(x[1]));
  const pick = <T,>(list: readonly T[]): T | undefined =>
    list.length ? list[turn % list.length] : undefined;
  const pair = pick(pairs);
  // Three finished jobs: no two from the same job (or the same pair).
  const trio: string[] = [];
  const seen = new Set<string>();
  for (const a of [
    ...afters.slice(turn % Math.max(1, afters.length)),
    ...afters,
  ]) {
    const job = a.jobId ?? a.pairKey ?? a.id;
    if (seen.has(job)) continue;
    seen.add(job);
    trio.push(still(a)!);
    if (trio.length === 3) break;
  }
  // A job site clip is offered as ads:serviceClips offers it: its service's tag or a type of work, never the other
  // side's tag. It isn't held to the photos' rule against work in progress: spraying and masking are what a clip shows.
  const clipFits = (a: PreviewAsset) =>
    a.tags.some((t) => t === service.scope || service.works.includes(t)) &&
    !(service.notTag && a.tags.includes(service.notTag));
  const clips = assets
    .filter((a) => a.kind === "video" && !a.animated && a.url && clipFits(a))
    .sort(order);
  const clip = (clipId && assets.find((a) => a.id === clipId)) || pick(clips);
  const aiClip = pick(
    assets
      .filter((a) => a.kind === "video" && a.animated && a.url && clipFits(a))
      .sort(order),
  );
  const photo = pick(afters);
  return {
    photo: photo && still(photo),
    before: pair && still(pair[0]),
    after: pair && still(pair[1]),
    trio,
    reel: [...new Set([...afters.slice(turn % Math.max(1, afters.length)), ...afters].map((a) => still(a)!))].slice(0, 4),
    clip: clip
      ? { url: clip.url, poster: clip.posterUrl ?? clip.thumbUrl }
      : undefined,
    aiClip: aiClip
      ? { url: aiClip.url, poster: aiClip.posterUrl ?? aiClip.thumbUrl }
      : undefined,
    choices: Math.max(afters.length, pairs.length, clips.length),
  };
}

/** A real clip, playing silently on a loop as it would in the feed. */
const Playing: React.FC<{ clip: { url?: string; poster?: string } }> = ({
  clip,
}) => (
  <video
    key={clip.url}
    src={clip.url}
    poster={clip.poster}
    autoPlay
    muted
    loop
    playsInline
    className="absolute inset-0 w-full h-full object-cover"
  />
);

const Pic: React.FC<{
  src?: string;
  label: string;
  className?: string;
  move?: boolean;
  children?: React.ReactNode;
}> = ({ src, label, className = "", move, children }) =>
  src ? (
    <div className={`relative overflow-hidden bg-black ${className}`}>
      <img
        src={src}
        alt=""
        className={`w-full h-full object-cover ${move ? "animate-[studioDrift_5s_ease-in-out_infinite_alternate]" : ""}`}
      />
      {children}
    </div>
  ) : (
    <Stripes label={label} className={className}>
      {children}
    </Stripes>
  );

/**
 * Where the creator stands in an on-camera ad: low on the right, in front of the job photos, holding a mic. An
 * outline only, until a real take has been added (then the card plays that ad): never a drawn or made-up person.
 */
const Creator: React.FC = () => (
  <svg
    viewBox="0 0 120 160"
    aria-hidden="true"
    className="absolute right-0 bottom-0 h-[62%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.6)]"
  >
    <g
      fill="rgba(15,28,66,0.82)"
      stroke="#f2c043"
      strokeWidth="2"
      strokeDasharray="5 4"
      strokeLinejoin="round"
    >
      <circle cx="66" cy="34" r="20" />
      <path d="M24 160c0-42 14-66 42-66s44 24 44 66z" />
    </g>
    {/* The mic, held up at the chest. */}
    <g stroke="#f2c043" strokeWidth="2" strokeLinecap="round">
      <rect x="30" y="74" width="12" height="20" rx="6" fill="#f2c043" />
      <path d="M36 94v26" fill="none" strokeWidth="4" />
    </g>
  </svg>
);

/**
 * A stand-in picture for the cartoon animation story ads, which are not built yet (the owner, Dec 2026): a drawn
 * paint can with a face, so the Coming soon card shows the kind of thing it will be. A drawing, not a made ad.
 */
export const CartoonSoon: React.FC = () => (
  <svg viewBox="0 0 400 300" aria-hidden="true" preserveAspectRatio="xMidYMid meet" className="w-full h-full bg-[#14224f]" data-testid="cartoon-soon">
    <defs>
    <linearGradient id="cs-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#1b2f6b"/><stop offset="1" stopColor="#0f1c42"/></linearGradient>
    <linearGradient id="cs-can" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#c9ced8"/><stop offset="0.45" stopColor="#f4f6fa"/><stop offset="1" stopColor="#9aa2b1"/></linearGradient>
    <linearGradient id="cs-paint" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#6f8f6a"/><stop offset="0.5" stopColor="#9dbb95"/><stop offset="1" stopColor="#5d7c59"/></linearGradient>
    <radialGradient id="cs-glow" cx="0.5" cy="0.55" r="0.6"><stop offset="0" stopColor="#f2c043" stopOpacity="0.35"/><stop offset="1" stopColor="#f2c043" stopOpacity="0"/></radialGradient>
  </defs>
  <rect width="400" height="300" fill="url(#cs-sky)"/>
  <rect width="400" height="300" fill="url(#cs-glow)"/>
  <ellipse cx="200" cy="262" rx="150" ry="14" fill="#0a1330"/>
    <g fill="#f2c043"><path d="M70 60l4 10 10 4-10 4-4 10-4-10-10-4 10-4z"/><path d="M330 90l3 7 7 3-7 3-3 7-3-7-7-3 7-3z"/><path d="M95 190l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/></g>
    <path d="M138 128c-34-70 158-70 124 0" fill="none" stroke="#9aa2b1" strokeWidth="6" strokeLinecap="round"/>
    <g stroke="#0a1330" strokeWidth="9" strokeLinecap="round"><path d="M178 246v14"/><path d="M222 246v14"/></g>
  <g fill="#f2c043"><ellipse cx="172" cy="262" rx="14" ry="7"/><ellipse cx="228" cy="262" rx="14" ry="7"/></g>
    <path d="M136 130h128v104c0 10-28 18-64 18s-64-8-64-18z" fill="url(#cs-can)"/>
  <ellipse cx="200" cy="130" rx="64" ry="18" fill="url(#cs-paint)"/>
  <ellipse cx="200" cy="130" rx="64" ry="18" fill="none" stroke="#8b93a3" strokeWidth="4"/>
    <path d="M150 138c0 18 4 30 10 30s9-10 9-22c6 4 12 26 20 26s10-18 10-26l-49-8z" fill="url(#cs-paint)"/>
    <g>
    <ellipse cx="180" cy="188" rx="15" ry="18" fill="#fff"/><ellipse cx="222" cy="188" rx="15" ry="18" fill="#fff"/>
    <circle cx="184" cy="191" r="8" fill="#0f1c42"/><circle cx="226" cy="191" r="8" fill="#0f1c42"/>
    <circle cx="187" cy="187" r="3" fill="#fff"/><circle cx="229" cy="187" r="3" fill="#fff"/>
    <path d="M184 216q17 16 34 0" fill="none" stroke="#0f1c42" strokeWidth="5" strokeLinecap="round"/>
    <ellipse cx="164" cy="210" rx="8" ry="5" fill="#f2a0a0" opacity="0.7"/><ellipse cx="238" cy="210" rx="8" ry="5" fill="#f2a0a0" opacity="0.7"/>
  </g>
    <path d="M136 190q-30 6-36-22" fill="none" stroke="#0a1330" strokeWidth="8" strokeLinecap="round"/>
  <path d="M264 190q26-4 40-40" fill="none" stroke="#0a1330" strokeWidth="8" strokeLinecap="round"/>
  <circle cx="100" cy="166" r="8" fill="#f2c043"/>
    <g transform="rotate(-18 310 120)">
    <path d="M306 152v-26h30v-16" fill="none" stroke="#c9ced8" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"/>
    <rect x="292" y="84" width="74" height="26" rx="13" fill="url(#cs-paint)"/>
    <rect x="292" y="84" width="74" height="9" rx="4.5" fill="#fff" opacity="0.25"/>
  </g>
  <circle cx="304" cy="150" r="8" fill="#f2c043"/>
  </svg>
);

const Chip: React.FC<{ children: React.ReactNode; className?: string }> = ({
  children,
  className = "",
}) => (
  <span
    className={`absolute bg-[#0f1c42] text-[#f2c043] text-[10px] font-bold uppercase tracking-wider px-1.5 py-1 ${className}`}
  >
    {children}
  </span>
);

/**
 * The post as it will show: the page's name, the text above the picture, the picture laid out as the chosen kind
 * draws it from the Library's real photos and clips, and the headline and button under it. Feed is 4:5; Reels is
 * 9:16 with the name over the top and the button over the bottom, as Meta lays them.
 */
type PostProps = {
  brand: string;
  service?: { key: string; label: string };
  medium: "image" | "video";
  /** The image type's layout and whether it prints words, or the kind of video. */
  layout?: "single" | "pair" | "grid";
  clean?: boolean;
  videoKind?: string;
  videoLabel?: string;
  picks?: PreviewPicks;
};

/**
 * The post itself, as Facebook shows it: in the feed (name, words, the picture, the button) or in Reels. `mini` is
 * the small copy on each kind's card: the name and the picture only, drawn smaller.
 */
export const PostCard: React.FC<
  PostProps & { placement?: Placement; mini?: boolean; /** The ad's picture alone, filling its box: no page name, text or button around it (a gallery tile). */ bare?: boolean }
> = ({
  brand,
  service,
  medium,
  layout = "single",
  clean,
  videoKind,
  videoLabel,
  picks = { trio: [], choices: 0 },
  placement = "feed",
  mini,
  bare,
}) => {
  const sample = (service && SERVICE_SAMPLES[service.key]) ?? {
    text: service
      ? `${service.label}. Get a free quote.`
      : "Choose what the ad is about.",
    head: service?.label ?? "",
  };
  const work = service
    ? service.label.replace(/ painting$/i, "").toUpperCase()
    : "YOUR WORK";
  const none = service ? `[ NO ${work} PHOTO YET ]` : "[ YOUR PHOTO ]";
  const mark = brand
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const isClip = medium === "video" && videoKind === "clip";
  const reels = placement === "reels" && !mini;
  const chipAt = reels ? "top-14 left-3" : "top-2 left-2";
  const before = picks.before;
  const after = picks.after ?? picks.photo;
  const made = medium === "video" ? picks.made : undefined;
  const picture =
    medium === "video" ? (
      made?.url ? (
        // The real thing: an ad of this kind already made, playing as it was drawn. Nothing is laid over it.
        <div className="relative w-full h-full bg-black">
          <Playing clip={made} />
        </div>
      ) : isClip ? (
        picks.clip?.url ? (
          <div className="relative w-full h-full bg-black">
            <video
              key={picks.clip.url}
              src={picks.clip.url}
              poster={picks.clip.poster}
              autoPlay
              muted
              loop
              playsInline
              className="w-full h-full object-cover"
            />
            <span
              className={`${adFont} absolute left-1/2 top-1/2 -translate-x-1/2 translate-y-10 text-white/50 text-lg pointer-events-none`}
            >
              {brand}
            </span>
          </div>
        ) : (
          <Stripes label="[ YOUR CLIP ]" className="w-full h-full" />
        )
      ) : (
        // No ad of this kind made yet: it still moves as its ad will, an AI clip of this work where the app has one,
        // otherwise the real photos, moving as that kind moves.
        <div className="relative w-full h-full bg-black overflow-hidden">
          {videoKind === "effects" && picks.aiClip?.url ? (
            <Playing clip={picks.aiClip} />
          ) : (videoKind === "story" || videoKind === "quick") &&
            before &&
            after ? (
            // Opens on the before and turns to its after.
            <>
              <img
                src={after}
                alt=""
                className="absolute inset-0 w-full h-full object-cover animate-[studioDrift_5s_ease-in-out_infinite_alternate]"
              />
              <img
                src={before}
                alt=""
                className="absolute inset-0 w-full h-full object-cover animate-[studioTurn_6s_ease-in-out_infinite]"
              />
            </>
          ) : (picks.reel?.length ?? 0) > 1 ? (
            // The real photos of the work, one after another, each zooming in: as these videos move.
            picks.reel!.map((src, i, all) => (
              <img
                key={src + i}
                src={src}
                alt=""
                className="absolute inset-0 w-full h-full object-cover"
                style={{
                  animation: `studioShow${all.length} ${all.length * 2.5}s linear infinite both`,
                  animationDelay: `${-i * 2.5}s`,
                }}
              />
            ))
          ) : (
            <Pic
              src={picks.photo}
              label={none}
              className="w-full h-full"
              move
            />
          )}
          {videoKind === "oncamera" && <Creator />}
{/* A gallery tile carries its name along the bottom: no chip repeating it. */}
          {!bare && (
                      <Chip className={chipAt}>
              {videoKind === "effects"
                ? "AI effects"
                : videoKind === "oncamera"
                  ? "Your creator on camera"
                  : videoLabel}
            </Chip>
          )}
        </div>
      )
    ) : layout === "pair" ? (
      <div className="grid grid-cols-2 gap-0.5 w-full h-full bg-white">
        <Pic src={before} label={`[ ${work} BEFORE ]`} className="h-full">
          {!clean && <Chip className="top-2 left-2">Before</Chip>}
        </Pic>
        <Pic
          src={before && after}
          label={`[ ${work} AFTER ]`}
          className="h-full"
        >
          {!clean && <Chip className="top-2 left-2">After</Chip>}
        </Pic>
      </div>
    ) : layout === "grid" ? (
      <div className="grid grid-cols-2 grid-rows-2 gap-0.5 w-full h-full bg-white">
        <Pic src={picks.trio[0]} label="[ JOB 1 ]" className="col-span-2" />
        <Pic src={picks.trio[1]} label="[ JOB 2 ]" />
        <Pic src={picks.trio[2]} label="[ JOB 3 ]" />
      </div>
    ) : (
      <Pic src={picks.photo} label={none} className="w-full h-full" />
    );
  // A branded image carries the headline in the brand lettering; a plain one, a job site clip or a video doesn't here.
  const band = medium === "image" && !clean && (
    <div
      className="absolute inset-x-0 bottom-0 px-4 py-3 flex flex-col gap-1"
      style={{ background: NAVY }}
    >
      <span className={`${adFont} text-white text-[24px] leading-none`}>
        {sample.head}
      </span>
      <span className="font-serif italic text-[15px]" style={{ color: GOLD }}>
        Get your free quote.
      </span>
    </div>
  );
  const moves = (
    <style>
      {
        "@keyframes studioDrift{from{transform:scale(1)}to{transform:scale(1.15) translate(-3%,-2%)}}@keyframes studioTurn{0%,35%{opacity:1}55%,90%{opacity:0}100%{opacity:1}}@keyframes studioShow2{0%{opacity:0;transform:scale(1)}6.0%{opacity:1}50.0%{opacity:1;transform:scale(1.12)}56.0%,100%{opacity:0;transform:scale(1.12)}}@keyframes studioShow3{0%{opacity:0;transform:scale(1)}4.0%{opacity:1}33.3%{opacity:1;transform:scale(1.12)}37.3%,100%{opacity:0;transform:scale(1.12)}}@keyframes studioShow4{0%{opacity:0;transform:scale(1)}3.0%{opacity:1}25.0%{opacity:1;transform:scale(1.12)}28.0%,100%{opacity:0;transform:scale(1.12)}}"
      }
    </style>
  );
  if (bare)
    return (
      <div className="relative w-full h-full overflow-hidden pointer-events-none">
        {picture}
        {moves}
      </div>
    );
  const words = made?.url && made.text ? made.text : sample.text;
  const avatar = (size: string) => (
    <span
      className={`${adFont} ${size} flex-none rounded-full flex items-center justify-center`}
      style={{ background: NAVY, color: GOLD }}
    >
      {mark}
    </span>
  );
  return (
    <>
      <div
        className={`bg-white text-[#050505] rounded-lg overflow-hidden shadow-xl shadow-black/40 mx-auto ${mini ? "w-[270px] pointer-events-none" : reels ? "w-[270px]" : "w-full max-w-[300px]"}`}
      >
        {!reels && (
          <>
            <div className="flex items-center gap-2 px-3 pt-3 pb-2">
              {avatar("w-10 h-10 text-base")}
              <span className="flex flex-col min-w-0 flex-1 leading-tight">
                <b className="text-[15px] truncate">{brand}</b>
                <span className="flex items-center gap-1 text-[13px] text-[#65676b]">
                  Sponsored
                  {!mini && (
                    <>
                      <span aria-hidden>·</span>
                      <Globe className="w-3 h-3" aria-hidden />
                    </>
                  )}
                </span>
              </span>
              {!mini && (
                <span className="flex items-center gap-3 text-[#65676b]" aria-hidden>
                  <MoreHorizontal className="w-5 h-5" />
                  <X className="w-5 h-5" />
                </span>
              )}
            </div>
            {!mini && (
              <p className="px-3 pb-2.5 text-[15px] leading-snug">
                {words.length > 110 ? (
                  <>
                    {words.slice(0, 110).replace(/\s+\S*$/, "")}…{" "}
                    <span className="text-[#65676b] font-semibold">See more</span>
                  </>
                ) : (
                  words
                )}
              </p>
            )}
          </>
        )}
        <div
          className={`relative overflow-hidden ${reels ? "aspect-[9/16]" : "aspect-[4/5]"}`}
        >
          {picture}
          {!reels && band}
          {reels && (
            <>
              <div className="absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-black/40 to-transparent" />
              <div
                className="absolute right-2 bottom-28 flex flex-col items-center gap-4 text-white [filter:drop-shadow(0_1px_2px_#000)]"
                aria-hidden
              >
                <ThumbsUp className="w-6 h-6" />
                <MessageCircle className="w-6 h-6" />
                <Share2 className="w-6 h-6" />
                <MoreHorizontal className="w-6 h-6" />
              </div>
              <div className="absolute inset-x-0 bottom-0 px-3 pb-3 pt-14 flex flex-col gap-2 bg-gradient-to-t from-black/75 to-transparent">
                <div className="flex items-center gap-2">
                  {avatar("w-8 h-8 text-xs")}
                  <span className="flex flex-col leading-tight min-w-0">
                    <b className="text-white text-[13px] truncate">{brand}</b>
                    <span className="text-white/80 text-[11px]">Sponsored</span>
                  </span>
                </div>
                <span className="text-white text-[13px] leading-snug line-clamp-2 pr-8 [text-shadow:0_1px_2px_#000]">
                  {words}
                </span>
                <span className="text-center font-semibold text-sm py-2 rounded-md bg-white/90 text-[#050505]">
                  Get quote
                </span>
              </div>
            </>
          )}
        </div>
        {!reels && !mini && (
          <>
            <div className="flex items-center justify-between gap-3 px-3 py-2.5 bg-[#f0f2f5]">
              <span className="flex flex-col min-w-0 leading-tight">
                <span className="text-[11px] uppercase tracking-wide text-[#65676b]">
                  Form on Facebook
                </span>
                <b className="text-[15px] line-clamp-2">
                  {sample.head || service?.label || "Your ad"}
                </b>
              </span>
              <span className="flex-none bg-[#e4e6eb] rounded-md px-3 py-2 font-semibold text-[14px]">
                Get quote
              </span>
            </div>
            <div
              className="flex items-center justify-around px-2 py-2 border-t border-[#ced0d4] text-[#65676b] text-[13px] font-semibold"
              aria-hidden
            >
              <span className="flex items-center gap-1.5"><ThumbsUp className="w-4 h-4" />Like</span>
              <span className="flex items-center gap-1.5"><MessageCircle className="w-4 h-4" />Comment</span>
              <span className="flex items-center gap-1.5"><Share2 className="w-4 h-4" />Share</span>
            </div>
          </>
        )}
      </div>
      {moves}
    </>
  );
};

/** The right-hand column: where it shows (feed or Reels), the post, "Show another" and what is real. */
export const AdPreview: React.FC<
  PostProps & {
    onAnother?: () => void;
    placement: Placement;
    onPlacement: (p: Placement) => void;
  }
> = ({ onAnother, placement, onPlacement, ...post }) => (
  <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className="text-sm font-medium text-gray-300">
        How it will look
      </span>
      <div
        role="radiogroup"
        aria-label="Where it shows"
        className="flex rounded overflow-hidden border border-[#333]"
      >
        {(
          [
            ["feed", "Feed 4:5"],
            ["reels", "Reels 9:16"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={placement === key}
            onClick={() => onPlacement(key)}
            className={`min-h-[36px] px-3 text-xs font-medium ${placement === key ? "bg-[#e2b350] text-black" : "text-gray-200 hover:bg-[#1A1A1A]"}`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
    <PostCard {...post} placement={placement} />
    {(post.picks?.choices ?? 0) > 1 && onAnother && (
      <button
        type="button"
        onClick={onAnother}
        className="min-h-[36px] px-3 rounded text-xs font-medium border border-[#333] text-gray-200 hover:bg-[#1A1A1A]"
      >
        Show another
      </button>
    )}
    <p className="text-sm leading-relaxed text-gray-400">
      {post.medium === "video" && post.picks?.made?.url
        ? post.picks.made.opener
          ? "A scene from an AI effects ad, one of the clips you picked. A new ad gets its own, made from your real job photos."
          : post.picks.made.other
            ? "A real ad of this kind the app already made, of other work. A new one is made from your photos of this work, with its own words."
            : "A real ad of this kind the app already made of this work. A new one gets its own words and photos."
        : "Your real photos and clips from the Library. The words are a sample: the app writes the real ones, and picks the photos, when you create the ads."}
    </p>
  </div>
);

/**
 * One kind of ad as a card: a small copy of the post it makes, from the Library's own photos of the work, then its
 * name and what it is. The name is the card's first span (tests read it); the picture shows above it.
 */
type PickProps = {
  label: string;
  blurb?: string;
  /** A small line under the blurb, such as how long a competitor ad has run. */
  meta?: string;
  note?: string;
  checked: boolean;
  disabled?: boolean;
  onPick: () => void;
};

/**
 * One choice as a gallery tile (the owner, Dec 2026: "a gallery where they are all touching, the rectangles they are,
 * with the title only"): the picture fills the tile and its name sits along the bottom; no description. The name is
 * the tile's first span (tests read it). Tiles touch: the grid that holds them has no gap.
 */
export const PickCard: React.FC<
  PickProps & { picture: React.ReactNode; plain?: boolean }
> = ({ plain, label, note, checked, disabled, onPick, picture }) => (
  <button
    type="button"
    role="radio"
    aria-checked={checked}
    disabled={disabled}
    onClick={onPick}
    className={`group relative block text-left overflow-hidden bg-[#0d0d0d] disabled:cursor-not-allowed ${plain ? "aspect-[4/3]" : "aspect-[4/5]"}`}
  >
    <div className="absolute inset-x-0 bottom-0 z-10 px-3 pt-8 pb-2.5 bg-gradient-to-t from-black/85 via-black/55 to-transparent [text-shadow:0_1px_2px_#000]">
      <span className="block text-sm font-semibold text-white leading-snug">
        {label}
      </span>
      {note && (
        <span className="block pt-0.5 text-xs text-amber-200">{note}</span>
      )}
    </div>
    <div
      aria-hidden="true"
      className={`absolute inset-0 ${disabled ? "opacity-45" : "transition-opacity group-enabled:group-hover:opacity-90"}`}
    >
      {picture}
    </div>
    {/* The pick: a gold edge inside the tile, so neighbours that touch are not pushed apart. */}
    <i
      aria-hidden="true"
      className={`absolute inset-0 z-10 pointer-events-none ${checked ? "ring-[3px] ring-inset ring-[#e2b350]" : "ring-1 ring-inset ring-black/40"}`}
    />
    {checked && (
      <i
        aria-hidden="true"
        className="absolute top-2 right-2 z-10 w-6 h-6 rounded-full flex items-center justify-center bg-[#e2b350] text-black"
      >
        <Check className="w-4 h-4" strokeWidth={3} />
      </i>
    )}
  </button>
);

/** A kind of ad as a card: a small copy of the post it makes, from the Library's own photos. `plain` shows the photo alone. */
export const KindCard: React.FC<
  PostProps & PickProps & { plain?: boolean; /** A drawing shown in place of the photo, on a plain card. */ art?: React.ReactNode }
> = ({
  plain,
  art,
  label,
  blurb,
  meta,
  note,
  checked,
  disabled,
  onPick,
  ...post
}) => (
  <PickCard
    label={label}
    blurb={blurb}
    meta={meta}
    note={note}
    checked={checked}
    disabled={disabled}
    onPick={onPick}
    plain={plain}
    picture={
      art ? (
        art
      ) : plain ? (
        // The photo as it is: the topic step shows the work, not a made-up ad of it.
        <Pic
          src={post.picks?.photo ?? post.picks?.after ?? post.picks?.trio[0]}
          label={`[ NO ${post.service?.label.toUpperCase() ?? "WORK"} PHOTO YET ]`}
          className="w-full h-full"
        />
      ) : (
        <PostCard {...post} bare />
      )
    }
  />
);
