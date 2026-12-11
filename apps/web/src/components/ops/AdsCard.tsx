import { createPortal } from 'react-dom';
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, ExternalLink, Film, ListFilter, Play, Plus, Star, Trash2, Upload } from 'lucide-react';
import { adsAPI, type CampaignState, type MetaLookup } from '../../lib/api';
import { useAdDrive, useAdJobs } from '../../lib/live';
import { backfillThumb, isVideo, prepareAsset, putFile, sendPreparedAsset, stillOfClip, thumbOf, tooBig, type PreparedAsset } from '../../lib/adUpload';
import {
  useAdsBatches,
  useAdsHooks,
  useAdsIdeas,
  useAdsClipEdit,
  useAdsServiceClips,
  useAdsLibrary,
  useAdsLive,
  useAdSetInMeta,
  useAdsPlaybooks,
  useAdsResearchRuns,
  useAdsSettings,
  useAdsSwipes,
} from '../../lib/live';
import { AD_TRADES, DEFAULT_TRADE, AD_SERVICES, BRAND_GUIDE, IMAGE_AD_TYPES, IMAGE_MIX, familyOfAngle, mergeSwipeCsvs, tradeOf } from '../../../convex/lib/ads';
import { ACTOR_VOICES, ACTOR_VOICE_LABELS } from '../../../convex/lib/voiceActors';
import { money } from '../market/wallet';
import { Dialog, ErrorLine, Field, ago, describeError, input, primary, secondary, tap, usePanel } from './ui';
import { AdPreview, KindCard, PostCard, Studio, previewPicks, studioBack, studioGo, type Placement, CartoonSoon } from './AdStudio';

/**
 * Ops → Ads: the week's drafted ads to approve, the live ones with what
 * they cost and brought in, the photo and clip library the ads are cut
 * from, the hooks they open with, the competitor ads kept for inspiration,
 * and the Meta account they go to.
 */

type Section = 'week' | 'live' | 'library' | 'hooks' | 'swipes' | 'settings';
const SECTIONS: Array<[Section, string]> = [
  ['week', 'This week'],
  ['live', 'Live'],
  ['library', 'Library'],
  ['hooks', 'Hooks'],
  ['swipes', 'Competitors'],
  ['settings', 'Settings'],
];

/**
 * The trade the page is working in. Homeowners see one brand for every trade; the photos, competitor ads, ideas
 * and finished ads on this page are one trade's at a time.
 */
const TradeContext = createContext<string>(DEFAULT_TRADE);
const useTrade = () => useContext(TradeContext);
/** What a photo or a hook of a trade can be about: its own subjects, then the crew and the work in progress. */
const scopesFor = (trade: string) => [...tradeOf(trade).scopes, 'crew', 'process'];
/** The trade's types of work (stained cabinets, fence stain...), as tags, in its own order. */
const worksFor = (trade: string) => Object.keys(tradeOf(trade).works ?? {});
const workLabel = (trade: string, w: string) => tradeOf(trade).works?.[w]?.label ?? w;
const TRADE_KEY = 'ads.trade';
function rememberedTrade(): string {
  try {
    const saved = window.localStorage.getItem(TRADE_KEY);
    return saved && AD_TRADES[saved] ? saved : DEFAULT_TRADE;
  } catch {
    return DEFAULT_TRADE;
  }
}
/** The room or subject a hook (or footage) is about, in the owner's words. */
const SCOPE_LABELS: Record<string, string> = {
  ...Object.assign({}, ...Object.values(AD_TRADES).map((t) => t.scopeLabels)),
  crew: 'The crew',
  process: 'The work in progress',
  general: 'all painting',
};
const scopeLabel = (s: string) => SCOPE_LABELS[s] ?? s;
/** How a competitor's ad starts, in plain words. */
const OPENING_LABELS: Record<string, string> = {
  question: 'a question',
  owner: 'the owner talking',
  claim: 'a bold claim',
  before_after: 'a before/after',
  offer: 'the offer',
  other: 'something else',
};
const FAMILIES: Array<[string, string]> = [
  ['owner_story', 'Owner story'],
  ['before_after', 'Before / after'],
  ['proof', 'Trust and proof'],
  ['education', 'Cost education'],
  ['objection', 'Respect for your home'],
  ['seasonal', 'Season and timing'],
];

/** What ads were made of before every ad was drawn as an animated video; old ones still show as what they are. */
export type AdKind = 'video' | 'image' | 'graphic';
const KIND_LABELS: Record<AdKind, string> = { video: 'Video', image: 'Image', graphic: 'Animated graphic' };

export interface AdCreative {
  id: string;
  batchId: string;
  name: string;
  /** The shot list: which file is on screen, the line spoken over it, its on-screen words, and when the line runs. */
  shots?: Array<{ fileName: string; voice: string; onScreen: string; start?: number; end?: number }>;
  ratio: '9x16' | '4x5';
  status: 'draft' | 'recording' | 'voiced' | 'rendering' | 'rendered' | 'paused' | 'live' | 'retired' | 'rejected' | 'failed';
  error?: string;
  /** The voice actor's order at Bunny Studio, when a real person reads this one. */
  actor?: { orderedAt: string; price?: number; test?: boolean };
  /** An on-camera creator's take, when one was added: it is the voice, and they stand in front of the photos. */
  presenter?: { addedAt: string };
  /** Written to be spoken on camera: no voice was made, and it waits for a person's take. */
  awaitsTake?: boolean;
  script: { voice: string; onScreen: string[]; headline: string; primaryText: string };
  hook: { id: string; family: string; familyLabel: string; scope: string; textEn: string; basedOn?: BasedOn } | null;
  /** How it moves ("Light-up", "Before / after", "Counter"); none on ads from before. */
  style?: { id: string; label: string };
  /** What an older ad is made of. An image ad has no voice: script.onScreen is its printed headline and support line. */
  kind?: AdKind;
  /** A job site ad whose clip was made with AI from one of our photos. */
  aiAnimated?: boolean;
  /** How many brand guide rules an image ad was held to when it was made. */
  guide?: number;
  videoUrl?: string;
  imageUrl?: string;
  meta?: { videoId?: string; creativeId?: string; adId?: string; adsetId?: string };
  week?: { at: string; spendCents: number; impressions: number; clicks: number; frequency: number; ctr: number; leadsMeta: number };
  baselineCtr?: number;
  fatigued: boolean;
  createdAt: string;
  activatedAt?: string;
  /** Approved and on its way into Meta. */
  approvedAt?: string;
  /** This size is shown by its other size's ad in Meta: the two are one ad there. */
  partOf?: string;
  retiredAt?: string;
  /** Why the daily pull suggests retiring this one. */
  suggestRetire?: string;
}

export interface Readiness {
  key: string;
  label: string;
  ok: boolean;
  hard: boolean;
  tab: Section;
  detail: string;
}

export interface AdBatch {
  id: string;
  weekOf: string;
  status: 'drafting' | 'rendering' | 'ready' | 'done' | 'failed';
  error?: string;
  summary?: string;
  /** Hooks passed over this week and why. */
  skipped?: string[];
  createdAt: string;
  creatives: AdCreative[];
}
export interface LiveAd extends AdCreative {
  intake: { leads: number; confirmed: number; sold: number; revenueCents: number; estimates?: number; jobs?: number; jobCents?: number };
  /** Spend and Meta's lead count since the ad started. */
  total?: { spendCents: number; leadsMeta: number; days: number };
}
export interface AdAsset {
  id: string;
  url?: string;
  /** A clip made with AI from one of our photos: it makes an AI showcase, not a job site ad. */
  animated?: boolean;
  kind: 'photo' | 'video';
  fileName: string;
  tags: string[];
  pairKey?: string;
  /** "person" when someone paired it by hand; else Claude's match. */
  pairSetBy?: 'person';
  note?: string;
  /** What it shows in detail, from the trade's list (doors, trim, front door...): Claude's, or as fixed. */
  items?: string[];
  /** The small copy the grid shows (about 480 pixels), so the page loads fast. */
  thumbUrl?: string;
  /** The JPEG still made at upload. */
  posterUrl?: string;
  /** What Claude saw in it, and the tags it suggests. */
  description?: string;
  suggestedTags?: string[];
  uses?: number;
  /** One of the owner's best shots (the star): ads lead with these. */
  best?: boolean;
  /** A clip's length. */
  durationSec?: number;
  /** The job it was shot on, when it is filed under one. */
  jobId?: string;
  createdAt: string;
}
/** One job's photos in the library: a story is told from one job, start to finish. */
export interface AdJob {
  id: string;
  name: string;
  projectId?: string;
  photos: number;
  createdAt: string;
}
/** The competitor ad an idea is built around: who ran it, for how many days, and what it offered. */
export interface BasedOn {
  company: string;
  daysRunning?: number;
  offer: string;
  /** Their angle, and what their ad said out loud and in writing. */
  angle?: string;
  spoken?: string;
  written?: string;
  /** The real ad in Meta's Ad Library (or the advertiser's page), and its own video or picture when kept. */
  link?: string;
  videoUrl?: string;
  imageUrl?: string;
}
/** "Rodgers Painting's ad, running 160 days". */
const sourceLine = (b: BasedOn) => `${b.company}'s ad${b.daysRunning !== undefined ? `, running ${b.daysRunning.toLocaleString('en-US')} days` : ''}`;
export interface AdHook {
  basedOn?: BasedOn;
  id: string;
  family: string;
  familyLabel: string;
  scope: string;
  trade: string;
  textEn: string;
  active: boolean;
  uses: number;
  wins: number;
  losses: number;
}
export interface AdSettings {
  brand: string;
  /** Which services are set up; renderer is whether the app can start the drawing of videos itself. */
  keys: { anthropic: boolean; elevenlabs: boolean; renderer: boolean; meta: boolean; apify: boolean; library?: boolean; bunny: boolean };
  /** The Meta token pasted in Settings, as far as it's ever shown: its last four characters and when. */
  metaToken?: { hint?: string; setAt?: string; fromServer: boolean } | null;
  scrapeKey?: { hint?: string; setAt?: string; fromServer: boolean } | null;
  /** The Higgsfield key for AI effects ads: only its last four and when it was saved. */
  higgsfieldKey?: { hint?: string; setAt?: string; fromServer: boolean } | null;
  /** The opening close-ups kept for AI effects ads: the AI effects card plays one until a newer ad has been made. */
  effectOpeners?: Array<{ service: string; url?: string; addedAt: string }>;
  adAccountId?: string;
  pageId?: string;
  leadFormId?: string;
  adsetId?: string;
  primaryColor: string;
  accentColor: string;
  voiceId?: string;
  /** Who reads the ads: the ElevenLabs voice, or a real voice actor from Bunny Studio. */
  voiceSource: 'elevenlabs' | 'actor';
  actorVoice: string;
  actorLanguage: string;
  actorNotes?: string;
  /** Each job site video is also drawn with Tesseract, to compare with the Remotion one. */
  tesseractFootage: boolean;
  weeklyEnabled: boolean;
  hooksPerWeek: number;
  liveTarget: number;
  researchKeywords: string[];
  researchMarkets: string[];
  researchMinDays: number;
  researchMonthly: boolean;
}

export interface Playbook {
  id: string;
  scope: string;
  text: string;
  footagePrefs: string[];
  angleFamilies: string[];
  localCompetitors: Array<{ company: string; angle: string; daysRunning: number }>;
  missingFootage: string[];
  basis: { ads: number; local: number; oldestDays: number };
  writtenAt: string;
  editedAt?: string;
}

export interface ResearchRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  keywords: string[];
  scanned: number;
  kept: number;
  added: number;
  junk: number;
  stopped?: number;
  unreadable: number;
  error?: string;
}

/** A button for an ad on its way into Meta: full strength and gently pulsing, not the faded look of a dead button. */
const GOING = 'disabled:opacity-100 animate-pulse cursor-progress';

/** An ad's state in words: one approved but not yet in Meta is on its way there. */
const statusOf = (c: AdCreative) =>
  c.status === 'rendered' && c.approvedAt
    ? 'Going into Meta…'
    : c.status === 'recording' && c.presenter
      ? 'Timing the take'
      : c.status === 'recording' && c.awaitsTake
        ? 'Waiting for the take'
        : c.partOf && (c.status === 'live' || c.status === 'paused')
          ? `${STATUS_LABELS[c.status]} (same ad)`
          : STATUS_LABELS[c.status];
/** Drawn and waiting on a yes or no: Approve sends it to Meta (or switches it on, if it is already there). */
const awaitsReview = (c: AdCreative) => (c.status === 'paused' || c.status === 'rendered') && !c.approvedAt;

const STATUS_LABELS: Record<AdCreative['status'], string> = {
  draft: 'Writing',
  recording: 'With the voice actor',
  voiced: 'Waiting to render',
  rendering: 'Rendering',
  rendered: 'Ready to approve',
  paused: 'Paused in Meta',
  live: 'Live',
  retired: 'Retired',
  rejected: 'Rejected',
  failed: 'Failed',
};

const chip = 'inline-block text-[10px] uppercase tracking-wide text-gray-400 border border-[#333] rounded px-1';
const pct = (n: number) => `${n.toFixed(2)}%`;



export const AdsCard: React.FC<{ owner: boolean }> = ({ owner }) => {
  // A link can open a tab (Google Drive sends the person back to the Library's clips).
  const [section, setSection] = useState<Section>(() => {
    try {
      const want = new URLSearchParams(window.location.search).get('ads');
      return SECTIONS.some(([v]) => v === want) ? (want as Section) : 'week';
    } catch {
      return 'week';
    }
  });
  const [trade, setTrade] = useState<string>(rememberedTrade);
  const pickTrade = (slug: string) => {
    setTrade(slug);
    setHookStart(null);
    try {
      window.localStorage.setItem(TRADE_KEY, slug);
    } catch {
      /* private browsing: the choice lasts for this visit */
    }
  };
  // A hook started from a swipe: the Hooks form opens with it filled in.
  const [hookStart, setHookStart] = useState<HookDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setError(null);
    try {
      await fn();
      if (done) setNotice(done);
    } catch (err) {
      setError(describeError(err, "That didn't go through"));
    }
  };
  return (
    <TradeContext.Provider value={trade}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2 border-b border-[#2A2A2A]">
        <div role="tablist" aria-label="Ads" className="flex gap-6 flex-wrap">
          {SECTIONS.map(([value, label]) => (
            <button
              key={value}
              role="tab"
              aria-selected={section === value}
              onClick={() => {
                setSection(value);
                setHookStart(null);
              }}
              className={`-mb-px pb-3 pt-1 text-[16px] border-b-2 ${section === value ? 'border-[#e2b350] text-white font-medium' : 'border-transparent text-gray-400 [@media(hover:hover)]:hover:text-white'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {/* The trade the page works in, as one small choice at the end of the tabs. */}
        <select
          aria-label="Trade"
          value={trade}
          onChange={(e) => pickTrade(e.target.value)}
          className="ml-auto mb-2 bg-[#1c1c1e] border border-[#2A2A2A] rounded-full px-4 min-h-[40px] text-[15px] text-white"
        >
          {Object.values(AD_TRADES).map((t) => (
            <option key={t.slug} value={t.slug}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      {notice && (
        <p role="status" className="text-sm text-emerald-300">
          {notice}
        </p>
      )}
      {section === 'week' ? (
        <ThisWeek owner={owner} act={act} />
      ) : section === 'live' ? (
        <Live act={act} />
      ) : section === 'library' ? (
        <Library act={act} />
      ) : section === 'hooks' ? (
        <Hooks act={act} initial={hookStart ?? undefined} />
      ) : section === 'swipes' ? (
        <Swipes
          act={act}
          owner={owner}
          onMakeHook={(draft) => {
            setHookStart(draft);
            setSection('hooks');
          }}
        />
      ) : (
        <Settings owner={owner} act={act} />
      )}
    </div>
    </TradeContext.Provider>
  );
};

type Act = (fn: () => Promise<unknown>, done?: string) => Promise<void>;

export interface AdIdea {
  id: string;
  /** The idea in one sentence. */
  line: string;
  /** The first words the ad would say. */
  opening: string;
  familyLabel: string;
  scope: string;
  status: 'new' | 'kept' | 'killed';
  /** Why a kept idea's ad couldn't be made, when one couldn't. */
  note?: string;
  basedOn?: BasedOn;
}
export interface AdIdeas {
  round: { status: 'writing' | 'ready' | 'failed'; error?: string; startedAt: string } | null;
  ideas: AdIdea[];
  /** What the keeps and kills so far say about the owner's taste. */
  taste?: string;
}

/**
 * Idea cards. Before anything is made, the owner asks for ideas, each one a
 * line and the words it would open on, and keeps or kills them. Only the
 * kept ones are turned into ads.
 */
const Ideas: React.FC<{ owner: boolean; act: Act }> = ({ owner, act }) => {
  const trade = useTrade();
  // What the kept ideas are made as: static images unless the owner picks a kind of video.
  const [makeAs, setMakeAs] = useState('image');
  // One list at a time (the owner's layout, Nov 2026): the ideas to decide, the kept ones, or the killed ones.
  const [tab, setTab] = useState<'new' | 'kept' | 'killed' | null>(null);
  const data = useAdsIdeas<AdIdeas>(trade);
  if (data === undefined) return null;
  const fresh = data.ideas.filter((i) => i.status === 'new');
  const kept = data.ideas.filter((i) => i.status === 'kept');
  const killed = data.ideas.filter((i) => i.status === 'killed');
  const writing = data.round?.status === 'writing';
  // Until a tab is tapped: the ideas waiting, or the kept ones when none are waiting.
  const showing = tab ?? (fresh.length === 0 && kept.length > 0 ? 'kept' : 'new');
  const list = showing === 'new' ? fresh : showing === 'kept' ? kept : killed;
  const tabs: Array<['new' | 'kept' | 'killed', string, number]> = [
    ['new', 'To review', fresh.length],
    ['kept', 'Kept', kept.length],
    ['killed', 'Killed', killed.length],
  ];
  return (
    <section id="ad-ideas" className="space-y-3 scroll-mt-4" aria-label="Ad ideas">
      <header className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[16rem]">
          <h3 className="text-lg font-semibold text-white">Ad ideas</h3>
          <p className="text-sm text-gray-400">Keep the ones you like, kill the rest. Only kept ideas get made.</p>
        </div>
        <div role="tablist" aria-label="Which ideas" className="inline-flex rounded border border-[#2A2A2A] p-1">
          {tabs.map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={showing === key}
              onClick={() => setTab(key)}
              className={`min-h-[36px] px-3 rounded text-sm ${showing === key ? 'bg-[#2A2A2A] text-white font-medium' : 'text-gray-400'}`}
            >
              {label} {count}
            </button>
          ))}
        </div>
        {owner && (
          <button
            type="button"
            className={secondary}
            disabled={writing}
            onClick={() => act(() => adsAPI.ideasNow(trade), 'Writing ideas. They show here in about a minute.')}
          >
            {fresh.length || kept.length ? 'Get new ideas' : 'Get ad ideas'}
          </button>
        )}
      </header>
      {writing && (
        <p role="status" className="text-sm text-gray-300">
          Writing ideas… about a minute.
        </p>
      )}
      {data.round?.status === 'failed' && <p className="text-sm text-red-300">The last ask didn&apos;t work: {data.round.error}</p>}
      {showing === 'kept' && kept.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-gray-300 flex-1">Make the kept ideas into ads.</p>
          {owner && (
            <label className="text-xs text-gray-400 inline-flex items-center gap-2">
              Make as
              <select value={makeAs} onChange={(e) => setMakeAs(e.target.value)} aria-label="Make kept ideas as" className="bg-[#161616] border border-[#2A2A2A] rounded px-2 min-h-[36px] text-sm text-white">
                {IDEA_MAKES.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {owner && (
            <button
              type="button"
              className={primary}
              // Static images or a kind of video, as chosen beside it. One that can't be made stays kept, with the reason on its card.
              onClick={() =>
                makeAs === 'image'
                  ? act(() => adsAPI.makeKeptImages(trade), `Made as ${kept.length === 1 ? 'an image ad' : 'image ads'}. Each shows in To review once drawn; any that couldn't be made stay kept, with the reason.`)
                  : act(
                      () => adsAPI.makeKeptVideos(makeAs, trade),
                      makeAs === 'oncamera'
                        ? 'Writing the scripts. Each shows below as "Waiting for the take": copy its brief, send it to your creator, and add their take.'
                        : 'Making them. Each video shows below as it is written, voiced and drawn.',
                    )
              }
            >
              {kept.length === 1 ? 'Make this ad' : `Make these ${kept.length} ads`}
            </button>
          )}
        </div>
      )}
      {list.length === 0 ? (
        !writing && (
          <p className="text-sm text-gray-500">{showing === 'new' ? 'No ideas waiting.' : showing === 'kept' ? 'Nothing kept yet. Keep an idea under To review.' : 'Nothing killed.'}</p>
        )
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label={showing === 'new' ? 'Ideas to decide' : showing === 'kept' ? 'Kept ideas' : 'Killed ideas'}>
          {list.map((i) => (
            <IdeaCard key={i.id} idea={i} owner={owner} act={act} />
          ))}
        </ul>
      )}
      {data.taste && (
        <p className="text-xs text-gray-500">
          <span className="text-gray-400">What it has learned about your taste:</span> {data.taste}
        </p>
      )}
    </section>
  );
};

const IdeaCard: React.FC<{ idea: AdIdea; owner: boolean; act: Act }> = ({ idea, owner, act }) => (
  <li className={`border rounded p-4 space-y-2 flex flex-col ${idea.status === 'kept' ? 'border-emerald-700/60' : 'border-[#2A2A2A]'} ${idea.status === 'killed' ? 'opacity-70' : ''}`}>
    <p className="text-base text-white font-medium">&ldquo;{idea.opening}&rdquo;</p>
    <p className="text-sm text-gray-300">{idea.line}</p>
    <p className="flex flex-wrap gap-1.5 items-center">
      <span className={chip}>{scopeLabel(idea.scope)}</span>
      <span className={chip}>{idea.familyLabel}</span>
      {idea.basedOn && <span className="text-xs text-gray-500">From {sourceLine(idea.basedOn)}</span>}
    </p>
    {idea.note && <p className="text-xs text-amber-200/80">Couldn&apos;t be made last time: {idea.note}</p>}
    {owner && (
      <div className="flex gap-2">
        {idea.status === 'new' ? (
          <>
            <button type="button" className={`${primary} ${tap}`} aria-label={`Keep: ${idea.opening}`} onClick={() => act(() => adsAPI.decideIdea(idea.id, 'kept'))}>
              Keep
            </button>
            <button type="button" className={`${secondary} ${tap}`} aria-label={`Kill: ${idea.opening}`} onClick={() => act(() => adsAPI.decideIdea(idea.id, 'killed'))}>
              Kill
            </button>
          </>
        ) : (
          <>
            <button type="button" className={`${secondary} ${tap}`} aria-label={`Put back: ${idea.opening}`} onClick={() => act(() => adsAPI.decideIdea(idea.id, 'new'))}>
              Put back
            </button>
            {idea.status !== 'killed' && (
              <button type="button" className={`${secondary} ${tap}`} aria-label={`Kill: ${idea.opening}`} onClick={() => act(() => adsAPI.decideIdea(idea.id, 'killed'))}>
                Kill
              </button>
            )}
          </>
        )}
      </div>
    )}
  </li>
);

/** One step of the way from an idea to an ad in Meta: its number and name, a count, a line, and what to do next. */
const StepTile: React.FC<{ n: number; name: string; count: React.ReactNode; note: React.ReactNode; warn?: boolean; children?: React.ReactNode }> = ({ n, name, count, note, warn, children }) => (
  <div className="p-4 space-y-1 min-w-0" data-testid="step">
    <p className="text-[11px] tracking-wider text-gray-500 uppercase">
      {n} · {name}
    </p>
    <p className="text-3xl font-semibold text-white leading-tight">{count}</p>
    <p className={`text-xs ${warn ? 'text-[#e2b350]' : 'text-gray-400'}`}>{note}</p>
    {children && <div className="pt-2">{children}</div>}
  </div>
);

/**
 * The top of This week (the owner's layout, Nov 2026): the campaign's switch, then the four steps side by side with
 * where each stands: ideas to pick, ads to make, ads approved, ads in Meta.
 */
const Steps: React.FC<{ owner: boolean; act: Act; batches: AdBatch[] }> = ({ owner, act, batches }) => {
  const trade = useTrade();
  const ideas = useAdsIdeas<AdIdeas>(trade);
  const meta = useAdSetInMeta<AdSetInMeta | null>();
  const [on, setOn] = useState<boolean | null>(null);
  const fresh = ideas?.ideas.filter((i) => i.status === 'new').length ?? 0;
  const kept = ideas?.ideas.filter((i) => i.status === 'kept').length ?? 0;
  const groups = batches.flatMap((b) => groupByHook(b.creatives));
  const approved = groups.filter((g) => g.items.some((c) => c.status === 'live')).length;
  const waiting = groups.filter((g) => adStageOf(g.items) === 'review').length;
  return (
    <section className="border border-[#2A2A2A] rounded overflow-hidden" aria-label="Where things stand">
      {owner && <CampaignSwitch bare onState={setOn} />}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-y lg:divide-y-0 divide-[#2A2A2A]">
        <StepTile n={1} name="Pick ideas" count={fresh} note="to review · keep the good ones">
          <a href="#ad-ideas" className="text-sm text-[#7aa2ff]">
            Review ideas ↓
          </a>
        </StepTile>
        <StepTile n={2} name="Make ads" count={kept} note={`kept ${kept === 1 ? 'idea' : 'ideas'} ready · images or videos`}>
          {owner && <CreateAd act={act} tile />}
        </StepTile>
        <StepTile
          n={3}
          name="Approved"
          count={approved}
          warn={on === false && approved > 0}
          note={on === false && approved > 0 ? 'waiting · go live when ads are on' : on ? 'running now' : 'approved by you'}
        >
          {waiting > 0 && (
            <a href="#ads-to-review" className="text-sm text-[#7aa2ff]">
              {waiting} to review ↓
            </a>
          )}
        </StepTile>
        <StepTile
          n={4}
          name="In Meta"
          count={meta ? meta.total : '–'}
          note={
            meta
              ? `${meta.ours} made here${meta.outside.length > 0 ? ` · ${meta.outside.length} made in Ads Manager` : ''} · ${meta.checkedAt ? `checked ${ago(meta.checkedAt)}` : 'not checked yet'}`
              : 'not checked yet'
          }
        >
          <button
            type="button"
            className="rounded border border-[#2A2A2A] px-3 py-1.5 text-sm text-gray-200"
            onClick={() => act(() => adsAPI.checkMetaNow(), 'Checking Meta. The count updates in a moment.')}
          >
            Check Meta now
          </button>
        </StepTile>
      </div>
      {meta && meta.outside.length > 0 && (
        <div className="border-t border-[#2A2A2A] px-4 py-3" aria-label="In Meta now">
          <p className="text-xs text-gray-500">Made in Ads Manager, not here: edit or remove these in Ads Manager. Unpublished drafts there don't show.</p>
          <ul className="mt-1 space-y-1" aria-label="Made in Ads Manager">
            {meta.outside.map((a) => (
              <li key={a.adId} className="text-sm text-gray-200 flex flex-wrap gap-2">
                <span className="break-all">{a.name}</span>
                <span className={a.status === 'ACTIVE' ? 'text-emerald-300' : 'text-gray-400'}>{META_STATES[a.status] ?? a.status.toLowerCase().replace(/_/g, ' ')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};

/** The idea cards, then the batch cards: watch, approve or reject each creative. */
const ThisWeek: React.FC<{ owner: boolean; act: Act }> = ({ owner, act }) => {
  const batches = useAdsBatches<AdBatch[]>(useTrade());
  if (batches === undefined) return <p className="text-sm text-gray-500">Loading…</p>;
  return (
    <div className="space-y-6">
      <Steps owner={owner} act={act} batches={batches} />
      <Ideas owner={owner} act={act} />
      <p className="text-sm text-gray-400">
        Ads you create, and ideas you keep and make, show below as static image ads. Nothing goes to Meta until you approve it: Approve sends an ad to Meta and turns it on.
      </p>
      {batches.length === 0 ? (
        <div className="border border-dashed border-[#333] rounded p-8 text-center">
          <Film className="w-8 h-8 mx-auto text-gray-500 mb-2" />
          <p className="text-sm text-gray-400">No ads yet. Fill the Library, then ask for ideas above and keep the ones you like.</p>
        </div>
      ) : (
        <AdGroups batches={batches} act={act} />
      )}
    </div>
  );
};

/** Which group an ad sits in on This week, by what the owner does with it. */
type AdStage = 'review' | 'running' | 'making' | 'done';
function adStageOf(items: AdCreative[]): AdStage {
  if (items.some((c) => c.status === 'live')) return 'running';
  if (items.some((c) => c.status === 'paused' || c.status === 'rendered')) return 'review';
  if (items.some((c) => c.status !== 'retired' && c.status !== 'rejected')) return 'making';
  return 'done';
}

interface AdSetInMeta {
  checkedAt?: string;
  total: number;
  ours: number;
  outside: Array<{ adId: string; name: string; status: string; createdAt?: string }>;
}

/**
 * What a lead from this ad has cost: everything spent on it, over the leads that reached Intake. Until one has, Meta's
 * own count is used. With money spent and no lead yet, it says so rather than showing nothing.
 */
function costPerLead(r: { intake: { leads: number }; total?: { spendCents: number; leadsMeta: number; days: number } }): string {
  if (!r.total || r.total.days === 0) return '—';
  const leads = r.intake.leads || r.total.leadsMeta;
  if (leads > 0) return money(Math.round(r.total.spendCents / leads));
  return r.total.spendCents > 0 ? 'no leads yet' : '—';
}

/** What a booked estimate from this ad has cost: everything spent on it, over the estimates booked. */
function costPerEstimate(r: { intake: { estimates?: number }; total?: { spendCents: number; days: number } }): string {
  if (!r.total || r.total.days === 0) return '—';
  const n = r.intake.estimates ?? 0;
  if (n > 0) return money(Math.round(r.total.spendCents / n));
  return r.total.spendCents > 0 ? 'none yet' : '—';
}

/** Meta's states for an ad, in plain words. */
const META_STATES: Record<string, string> = {
  ACTIVE: 'On',
  PAUSED: 'Off',
  CAMPAIGN_PAUSED: 'Off (campaign is off)',
  ADSET_PAUSED: 'Off (ad set is off)',
  PENDING_REVIEW: 'In review at Meta',
  IN_PROCESS: 'Being set up by Meta',
  DISAPPROVED: 'Turned down by Meta',
  WITH_ISSUES: 'Has a problem in Meta',
};

const AD_STAGES: Array<[AdStage, string, string]> = [
  ['review', 'To review', 'Ads to review'],
  ['running', 'Running', 'Ads running'],
  ['making', 'Being made', 'Ads being made'],
  ['done', 'Stopped or set aside', 'Ads stopped or set aside'],
];

/**
 * Every ad on one page, side by side, grouped by what the owner does with it (the owner asked, Nov 2026: a set of
 * four belongs in one row, not a box each). How the app filed them (a batch per run) only shows as a note when a
 * run failed or passed an idea over.
 */
const AdGroups: React.FC<{ batches: AdBatch[]; act: Act }> = ({ batches, act }) => {
  const newest = (g: HookGroupData) => g.items.reduce((at, c) => (c.createdAt > at ? c.createdAt : at), '');
  const groups = batches
    .flatMap((b) => groupByHook(b.creatives).map((g) => ({ ...g, key: `${b.id}:${g.key}` })))
    .sort((a, b) => newest(b).localeCompare(newest(a)));
  const notes = batches.filter((b) => b.error || (b.skipped ?? []).length > 0 || (b.creatives.length === 0 && b.summary));
  const count = (list: HookGroupData[], ...statuses: AdCreative['status'][]) => list.filter((g) => g.items.some((c) => statuses.includes(c.status))).length;
  return (
    <div className="space-y-6">
      {groups.length === 0 && <p className="text-xs text-gray-500">Nothing drafted yet.</p>}
      {AD_STAGES.map(([stage, title, label]) => {
        const list = groups.filter((g) => adStageOf(g.items) === stage);
        if (list.length === 0) return null;
        const inMeta = count(list, 'paused');
        const drawn = list.length - inMeta;
        return (
          <section key={stage} id={stage === 'review' ? 'ads-to-review' : undefined} className="border border-[#2A2A2A] rounded scroll-mt-4" aria-label={title}>
            <header className="flex flex-wrap items-baseline gap-3 px-4 py-3 border-b border-[#2A2A2A]">
              <h3 className="text-sm font-medium text-white">
                {title} · {list.length}
              </h3>
              {stage === 'review' && (
                <span className="text-xs text-gray-500">
                  {drawn > 0 ? `${drawn} ready to approve` : ''}
                  {drawn > 0 && inMeta > 0 ? ' · ' : ''}
                  {inMeta > 0 ? `${inMeta} already in Meta, paused` : ''}
                </span>
              )}
            </header>
            <ul className="grid gap-4 p-4 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4" aria-label={label}>
              {list.map((g) => (
                <AdTile key={g.key} group={g} act={act} />
              ))}
            </ul>
          </section>
        );
      })}
      {notes.length > 0 && (
        <ul className="text-xs space-y-1" aria-label="Notes from runs">
          {notes.map((b) => (
            <li key={b.id} className="text-gray-500">
              Run {ago(b.createdAt)}
              {b.summary ? `: ${b.summary}` : ''}
              {b.error && <span className="text-red-300"> {b.error}</span>}
              {(b.skipped ?? []).length > 0 && (
                <ul className="text-amber-200/80 space-y-0.5 mt-0.5" aria-label="Passed over">
                  {b.skipped!.map((x) => (
                    <li key={x}>Passed over {x}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** The kinds of video on offer, in the owner's words. A job site clip is made from a clip; the rest are written. */
const VIDEO_TYPES: Array<[string, string, string]> = [
  ['effects', 'AI effects', 'Scroll-stopping paint effects the whole way through, made by Higgsfield from your real job photos: each scene starts and ends on your own work. Music, a line per scene, then the free quote.'],
  ['clip', 'Job site clip', 'A clip the crew shot, run as it was filmed, with captions of what is said. The natural one.'],
  ['oncamera', 'On camera (UGC)', 'A real person speaks the script in front of your job photos. The app writes the script and the brief; you upload their take.'],
  ['story', 'Story', "One job's photos with a voice-over, from before to after."],
  ['lesson', 'Lesson', 'A checklist over your photos: what to look for before hiring.'],
  ['quick', 'Quick offer', 'About 9 seconds: one job, three lines, a free quote.'],
];
/** What kept ideas can be made as. */
const IDEA_MAKES: Array<[string, string]> = [
  ['image', 'Static images'],
  ['story', 'Story videos'],
  ['lesson', 'Lesson videos'],
  ['quick', 'Quick offer videos'],
  ['oncamera', 'On camera (UGC) videos'],
];
/** How much spraying and finish the app found in a clip, in words. */
const CLIP_RATINGS: Record<string, [string, string]> = {
  good: ['Good', 'text-emerald-300'],
  thin: ['Thin', 'text-amber-200'],
  none: ['Not enough to use', 'text-red-300'],
};
const foundLine = (c: { spraySec?: number; finishSec?: number }) => `${Math.round(c.spraySec ?? 0)}s spraying, ${Math.round(c.finishSec ?? 0)}s finish`;
/** The colour under a frame for what the app saw in it: spraying, the finish, other work; nothing for what it leaves out. */
const FRAME_MARKS: Record<string, string> = { S: 'bg-sky-400', F: 'bg-[#e2b350]', W: 'bg-gray-500', O: 'bg-transparent' };

interface ServiceClip {
  id: string;
  fileName: string;
  rating?: 'good' | 'thin' | 'none';
  spraySec?: number;
  finishSec?: number;
  seconds?: number;
  description?: string;
  posterUrl?: string;
}

interface ClipCut {
  from: number;
  to: number;
}
/** What a clip's work is, in the owner's words. An ad made from the clip says this; left empty, no finish is named. */
const WhatItIs: React.FC<{ assetId: string; saved: string; act: Act }> = ({ assetId, saved, act }) => {
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  return (
    <label className="block text-xs text-gray-400">
      What this is (the ad names the work from this)
      <span className="mt-1 flex gap-2">
        <input
          type="text"
          value={text}
          maxLength={120}
          placeholder="e.g. lacquer finish, kitchen cabinets"
          onChange={(e) => setText(e.target.value)}
          className="flex-1 min-w-0 rounded bg-[#1A1A1A] border border-[#2A2A2A] px-2 py-1.5 text-sm text-white"
        />
        <button
          type="button"
          className="rounded border border-[#2A2A2A] px-3 py-1.5 text-sm text-gray-200 disabled:opacity-40"
          disabled={text.trim() === saved.trim()}
          onClick={() => act(() => adsAPI.setWhatItIs(assetId, text), 'Saved. Ads made from this clip will say it.')}
        >
          Save
        </button>
      </span>
    </label>
  );
};

/**
 * A clip made with AI from one of our real photos (a camera move, nothing invented): the photo it came from. Its ad
 * is written as a finished job's photo with movement, never as the crew at work, and is tagged on Live.
 */
const AnimatedFrom: React.FC<{ assetId: string; saved: string | null; photos: Array<{ id: string; fileName: string }>; act: Act }> = ({ assetId, saved, photos, act }) => {
  const [on, setOn] = useState(Boolean(saved));
  useEffect(() => setOn(Boolean(saved)), [saved]);
  return (
    <div className="space-y-1 text-xs text-gray-400" role="group" aria-label="Made with AI">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            if (!e.target.checked && saved) act(() => adsAPI.setAnimatedFrom(assetId, null), 'Unmarked. Ads from this clip are written as real footage again.');
          }}
        />
        Animated from one of our photos (AI)
      </label>
      {on && (
        <select
          aria-label="The photo it was made from"
          value={saved ?? ''}
          onChange={(e) => e.target.value && act(() => adsAPI.setAnimatedFrom(assetId, e.target.value), 'Marked. Its ad won’t pass it off as the crew at work.')}
          className="w-full rounded bg-[#1A1A1A] border border-[#2A2A2A] px-2 py-1.5 text-sm text-white"
        >
          <option value="">Choose the real photo it was made from</option>
          {photos.map((p) => (
            <option key={p.id} value={p.id}>
              {p.fileName}
            </option>
          ))}
        </select>
      )}
    </div>
  );
};

interface ClipEdit {
  id: string;
  fileName: string;
  videoUrl?: string;
  durationSec: number;
  scan?: { every: number; frames: number; cols: number; per: number; tileW: number; tileH: number; sheets: string[] };
  looking: boolean;
  choosing: boolean;
  tooLong: boolean;
  cuts: ClipCut[];
  /** What the app saw in each frame ("S3F2O0…": spraying, finish, other work, leave out, each scored 0 to 3). */
  labels?: string;
  /** What the work is, in the owner's words: ads made from the clip name it from this. */
  whatItIs?: string;
  /** Made with AI from this photo of ours; null when it is real footage. */
  animatedFrom?: string | null;
  photos?: Array<{ id: string; fileName: string }>;
  rating?: 'good' | 'thin' | 'none';
  spraySec?: number;
  finishSec?: number;
  /** How far the clip is turned clockwise so it plays upright (it is stored as filmed). */
  turn?: number;
  turnedBy?: 'app' | 'person';
  total: number;
  cutsBy?: 'app' | 'person';
  note?: string;
  error?: string;
  canLook: boolean;
}
const secs = (n: number) => `${Math.round(n * 10) / 10}s`;

/** One frame of a looked-through clip, shown from its contact sheet: the frame nearest `at` seconds. */
const ClipFrame: React.FC<{ scan: NonNullable<ClipEdit['scan']>; at: number; width: number; dim?: boolean }> = ({ scan, at, width, dim }) => {
  const i = Math.max(0, Math.min(scan.frames - 1, Math.round(at / scan.every)));
  const pos = i % scan.per;
  const rows = scan.per / scan.cols;
  const col = pos % scan.cols;
  const row = Math.floor(pos / scan.cols);
  return (
    <span
      aria-hidden="true"
      className={`block rounded-sm bg-black flex-none ${dim ? 'opacity-35' : ''}`}
      style={{
        width,
        height: Math.round((width * scan.tileH) / scan.tileW),
        backgroundImage: `url(${scan.sheets[Math.floor(i / scan.per)]})`,
        backgroundSize: `${scan.cols * 100}% ${rows * 100}%`,
        backgroundPosition: `${scan.cols > 1 ? (col / (scan.cols - 1)) * 100 : 0}% ${rows > 1 ? (row / (rows - 1)) * 100 : 0}%`,
      }}
    />
  );
};

/**
 * A job site clip cut to its good parts before it becomes an ad (the owner, Nov 2026: clips ran whole, dead time
 * and all). The app looks through the clip and proposes the parts, the opener first; here the owner plays them,
 * moves where each starts and ends, drops or adds one, and saves. `onReady` says whether an ad can be made now and
 * hands back how to save any change first.
 */
const ClipEditor: React.FC<{ assetId: string; act: Act; onReady: (ready: boolean, save: () => Promise<void>) => void }> = ({ assetId, act, onReady }) => {
  const data = useAdsClipEdit<ClipEdit | null>(assetId);
  const video = useRef<HTMLVideoElement>(null);
  const [parts, setParts] = useState<ClipCut[]>([]);
  const [dirty, setDirty] = useState(false);
  // Which part is playing, and (for the whole edit) which come after it.
  const playing = useRef<{ list: ClipCut[]; i: number } | null>(null);
  const saved = data?.cuts ?? [];
  const savedKey = saved.map((c) => `${c.from}-${c.to}`).join(',');
  // What is saved shows until the owner changes something; a new proposal then never overwrites their work here.
  useEffect(() => {
    if (!dirty) setParts(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey, assetId]);
  useEffect(() => {
    setDirty(false);
    void adsAPI.prepareClip(assetId).catch(() => undefined);
  }, [assetId]);
  const total = Math.round(parts.reduce((n, c) => n + (c.to - c.from), 0) * 10) / 10;
  const usable = parts.length > 0 && parts.every((c) => c.to - c.from >= 1);
  const save = async () => {
    if (!dirty || !usable) return;
    await adsAPI.setCuts(assetId, parts);
    setDirty(false);
  };
  useEffect(() => {
    onReady(Boolean(data && usable), save);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usable, data?.looking, dirty, parts]);
  if (data === undefined) return <p className="text-xs text-gray-500">Opening the clip…</p>;
  if (data === null) return <p className="text-sm text-red-300">That clip is gone from the Library.</p>;
  const max = data.durationSec || 0;
  const change = (next: ClipCut[]) => {
    setParts(next.map((c) => ({ from: Math.round(Math.max(0, Math.min(c.from, max)) * 10) / 10, to: Math.round(Math.max(0, Math.min(c.to, max)) * 10) / 10 })));
    setDirty(true);
  };
  const edit = (i: number, patch: Partial<ClipCut>) => change(parts.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const now = () => Math.round((video.current?.currentTime ?? 0) * 10) / 10;
  const play = (list: ClipCut[]) => {
    const v = video.current;
    if (!v || list.length === 0) return;
    playing.current = { list, i: 0 };
    v.currentTime = list[0].from;
    void v.play();
  };
  // A part stops where it ends; in the whole edit the next one starts at once.
  const onTime = () => {
    const v = video.current;
    const p = playing.current;
    if (!v || !p) return;
    if (v.currentTime < p.list[p.i].to) return;
    if (p.i + 1 < p.list.length) {
      p.i += 1;
      v.currentTime = p.list[p.i].from;
    } else {
      playing.current = null;
      v.pause();
    }
  };
  const kept = (t: number) => parts.some((c) => t >= c.from && t < c.to);
  const marks = data.labels?.match(/[SFWO][0-3]/g) ?? [];
  const small = `${secondary} min-h-[36px] px-2 text-xs`;
  return (
    <div className="space-y-3" data-testid="clip-editor">
      {data.videoUrl && (
        <div className="rounded bg-black overflow-hidden flex items-center justify-center">
          {/* The file is stored as filmed; a clip turned upright is shown turned (a quarter turn is shrunk to fit). */}
          <video
            ref={video}
            src={data.videoUrl}
            controls
            playsInline
            preload="metadata"
            onTimeUpdate={onTime}
            className="w-full max-h-[50vh]"
            style={data.turn ? { transform: `rotate(${data.turn}deg)${data.turn === 180 ? '' : ' scale(0.56)'}` } : undefined}
          />
        </div>
      )}
      <WhatItIs assetId={assetId} saved={data.whatItIs ?? ''} act={act} />
      <AnimatedFrom assetId={assetId} saved={data.animatedFrom ?? null} photos={data.photos ?? []} act={act} />
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-400">
          {data.turn ? `Turned ${data.turn === 180 ? 'the right way up' : 'a quarter'}${data.turnedBy === 'app' ? ' by the app' : ''}.` : 'Sideways or upside down?'}
        </span>
        <button type="button" className={small} onClick={() => act(() => adsAPI.turnClip(assetId, 180), 'Turned over. Its frames are being taken again.')}>
          Flip upside down
        </button>
        <button type="button" className={small} onClick={() => act(() => adsAPI.turnClip(assetId, 90), 'Turned a quarter. Its frames are being taken again.')}>
          Turn a quarter
        </button>
      </div>
      {data.tooLong ? (
        <p className="text-sm text-amber-200/80">This clip is too long to look through. Upload one of ten minutes or less.</p>
      ) : data.looking ? (
        <p role="status" className="text-sm text-gray-300">
          {data.canLook ? 'Looking through the clip to find its good parts. This takes a minute or two; you can leave this open.' : "The clip can't be looked through yet: the renderer isn't connected (ADS_RENDER_TOKEN). You can still choose the parts yourself below."}
        </p>
      ) : data.choosing ? (
        <p role="status" className="text-sm text-gray-300">
          Choosing the good parts…
        </p>
      ) : null}
      {data.error && (
        <p className="text-sm text-amber-200/80">
          The app couldn&apos;t propose an edit: {data.error}{' '}
          <button type="button" className="underline" onClick={() => act(() => adsAPI.prepareClip(assetId, true), 'Asking again.')}>
            Ask again
          </button>
        </p>
      )}
      {data.scan && (
        <div className="flex gap-0.5 overflow-x-auto pb-1" aria-label="The clip, frame by frame">
          {Array.from({ length: data.scan.frames }, (_, i) => i * data.scan!.every).map((t) => (
            <button
              key={t}
              type="button"
              aria-label={`Go to ${t} seconds`}
              title={`${t}s`}
              onClick={() => {
                playing.current = null;
                if (video.current) video.current.currentTime = t;
              }}
              className={`flex-none rounded-sm ${kept(t) ? 'ring-2 ring-[#e2b350]' : ''}`}
            >
              <ClipFrame scan={data.scan!} at={t} width={54} dim={parts.length > 0 && !kept(t)} />
              {/* What the app saw in this frame: spraying, the finish, other work, or nothing worth showing. */}
              {marks.length > 0 && <span className={`block h-1 mt-0.5 rounded-sm ${FRAME_MARKS[marks[Math.round(t / data.scan!.every)]?.[0] ?? 'O']}`} />}
            </button>
          ))}
        </div>
      )}
      {marks.length > 0 && (
        <p className="text-xs text-gray-400 flex flex-wrap items-center gap-x-3 gap-y-1">
          {data.rating && (
            <span className={CLIP_RATINGS[data.rating][1]}>
              {CLIP_RATINGS[data.rating][0]}: {foundLine(data)} found
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <span className="inline-block w-3 h-1 rounded-sm bg-sky-400" /> spraying
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block w-3 h-1 rounded-sm bg-[#e2b350]" /> finish
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block w-3 h-1 rounded-sm bg-gray-500" /> other work
          </span>
        </p>
      )}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <p className="text-sm text-white">
          {parts.length === 0 ? 'No parts chosen yet' : `${parts.length} part${parts.length === 1 ? '' : 's'}, ${secs(total)} of ${secs(max)}`}
        </p>
        <p className="text-xs text-gray-400">{dirty ? 'Your changes, not saved yet' : data.cutsBy === 'person' ? 'Your edit' : data.cutsBy === 'app' ? `The app's edit${data.note ? `: ${data.note}` : ''}` : ''}</p>
      </div>
      {total > 30 && <p className="text-xs text-amber-200/80">That is long for an ad. Ten to twenty seconds of the best parts usually does better.</p>}
      <ol className="space-y-2" aria-label="Parts kept">
        {parts.map((c, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2 rounded border border-[#2A2A2A] p-2">
            {data.scan && <ClipFrame scan={data.scan} at={c.from} width={56} />}
            <span className="text-xs text-gray-300 w-14">{i === 0 ? 'Opener' : `Part ${i + 1}`}</span>
            {(['from', 'to'] as const).map((edge) => (
              <span key={edge} className="inline-flex items-center gap-1">
                <span className="text-xs text-gray-500">{edge === 'from' ? 'Starts' : 'Ends'}</span>
                <button type="button" className={small} aria-label={`${edge === 'from' ? 'Start' : 'End'} part ${i + 1} half a second earlier`} onClick={() => edit(i, { [edge]: c[edge] - 0.5 })}>
                  −
                </button>
                <span className="text-sm text-white tabular-nums w-12 text-center">{secs(c[edge])}</span>
                <button type="button" className={small} aria-label={`${edge === 'from' ? 'Start' : 'End'} part ${i + 1} half a second later`} onClick={() => edit(i, { [edge]: c[edge] + 0.5 })}>
                  +
                </button>
                <button type="button" className={small} aria-label={`${edge === 'from' ? 'Start' : 'End'} part ${i + 1} where the video is now`} onClick={() => edit(i, { [edge]: now() })}>
                  Here
                </button>
              </span>
            ))}
            <span className="inline-flex gap-1 ml-auto">
              <button type="button" className={small} aria-label={`Play part ${i + 1}`} onClick={() => play([c])}>
                Play
              </button>
              {i > 0 && (
                <button type="button" className={small} aria-label={`Move part ${i + 1} earlier`} onClick={() => change(parts.map((x, k) => (k === i - 1 ? parts[i] : k === i ? parts[i - 1] : x)))}>
                  ↑
                </button>
              )}
              <button type="button" className={small} aria-label={`Remove part ${i + 1}`} onClick={() => change(parts.filter((_, k) => k !== i))}>
                ✕
              </button>
            </span>
            {c.to - c.from < 1 && <span className="basis-full text-xs text-amber-200/80">A part has to run at least a second.</span>}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} disabled={parts.length === 0} onClick={() => play(parts)}>
          Play the edit
        </button>
        <button type="button" className={secondary} disabled={parts.length >= 8} onClick={() => change([...parts, { from: now(), to: Math.min(max || now() + 3, now() + 3) }])}>
          Add a part from where the video is
        </button>
        {dirty && (
          <button type="button" className={secondary} disabled={!usable} onClick={() => act(save, 'Your edit is saved.')}>
            Save my edit
          </button>
        )}
        {data.scan && (
          <button
            type="button"
            className={secondary}
            onClick={() => {
              setDirty(false);
              void act(() => adsAPI.prepareClip(assetId, true), 'Asking the app for a new edit.');
            }}
          >
            Ask the app again
          </button>
        )}
      </div>
      <p className="text-xs text-gray-500">The first part is what people see first: make it the most striking few seconds. The ad is made from these parts only, in this order.</p>
    </div>
  );
};

/** The static image ads on offer (convex/lib/ads.ts IMAGE_AD_TYPES), in the owner's words. */
const IMAGE_TYPES: Array<[string, string, string]> = [
  ['mix', 'Mix (recommended)', 'Plain photos, branded designs and plain before and afters in turn, so you see which brings the leads.'],
  ...IMAGE_AD_TYPES.map((t): [string, string, string] => [t.key, t.label, t.blurb]),
];

/**
 * Create an ad: one static image at a time. The owner picks the type and, if they like, the competitor ad to model;
 * the app chooses the photos and writes the words. It shows below as a tile once written, then drawn.
 */
const CreateAd: React.FC<{ act: Act; tile?: boolean }> = ({ act, tile }) => {
  const trade = useTrade();
  const [open, setOpen] = useState(false);
  // What the ads are about: the owner picks it every time, so a set never wanders to other work.
  const services = AD_SERVICES[trade] ?? [];
  const [service, setService] = useState('');
  const picked = services.find((s) => s.key === service);
  const [type, setType] = useState(IMAGE_TYPES[0][0]);
  // A static image, or a video and which kind (the owner asked to choose each time, Nov 2026).
  const [medium, setMedium] = useState<'image' | 'video'>('image');
  const [videoType, setVideoType] = useState(VIDEO_TYPES[0][0]);
  const [clip, setClip] = useState('');
  // Whether the chosen clip's parts are ready to be made into an ad, and how to save a change to them first.
  const [clipReady, setClipReady] = useState(false);
  const saveClip = useRef<() => Promise<void>>(async () => undefined);
  const isClip = medium === 'video' && videoType === 'clip';
  // AI effects: one ad, its scenes made by Higgsfield from the Library's photos of the work.
  const isEffects = medium === 'video' && videoType === 'effects';
  const adsSettings = useAdsSettings<AdSettings>();
  const effectsReady = Boolean(adsSettings?.higgsfieldKey);
  const clips = useAdsServiceClips<ServiceClip[]>(service, trade === DEFAULT_TRADE ? undefined : trade, open && Boolean(service));
  // 'auto': the app builds each ad on one of the best long-running competitor image ads, a different one each.
  const [model, setModel] = useState('auto');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState(3);
  const [made, setMade] = useState<string | null>(null);
  // Which step of the studio is showing, and where the preview shows the post.
  const [step, setStep] = useState(0);
  const [placement, setPlacement] = useState<Placement>('feed');
  // The preview shows the Library's own photos and clips of the service; "Show another" steps through them.
  const library = useAdsLibrary<AdAsset[]>(trade, open);
  const [turn, setTurn] = useState(0);
  // A different start each time Create ads opens, so the cards show other photos of the same work.
  useEffect(() => {
    if (open) setTurn(Math.floor(Math.random() * 1000));
  }, [open]);
  // Each kind's card shows different photos and clips from the Library (as many as there are), and the preview the
  // chosen card's own, so the picture on the right is the one on the card.
  // Counted among the cards that use the same kind of picture (one photo, a before and after, three jobs, a clip).
  const needOf = (m: 'image' | 'video', key: string) =>
    m === 'video' ? (key === 'clip' ? 'clip' : key === 'story' || key === 'quick' ? 'pair' : 'single') : (IMAGE_AD_TYPES.find((t) => t.key === key)?.layout ?? 'single');
  const rankOf = (m: 'image' | 'video', key: string) => {
    const keys = (m === 'video' ? VIDEO_TYPES : IMAGE_TYPES).map(([k]) => k);
    return Math.max(0, keys.filter((k) => needOf(m, k) === needOf(m, key)).indexOf(key));
  };
  // Finished video ads already made of this work, by kind: each kind's card, and the preview, plays a real one.
  // The kind of ad is chosen first (the owner, Dec 2026), before what it is about: until a topic is picked, the kind
  // cards and the preview show the first topic's work, so they are never empty.
  const shown = picked ?? services[0];
  const madeAds = useAdsBatches<AdBatch[]>(trade, open && Boolean(shown));
  const allFinished = (madeAds ?? []).flatMap((b) => b.creatives).filter((c) => c.videoUrl && c.status !== 'failed' && c.status !== 'rejected');
  const finishedAds = allFinished.filter((c) => c.hook?.scope === shown?.scope);
  const madeOf = (key: string, ratio: AdCreative['ratio']) => {
    const label = (c: AdCreative) => c.style?.label ?? '';
    const ofKind = (ads: AdCreative[]) => ads.filter((c) =>
      key === 'oncamera'
        ? Boolean(c.presenter)
        : !c.presenter &&
          (key === 'effects'
            ? label(c) === 'AI effects'
            : key === 'clip'
              ? label(c).startsWith('Job site video')
              : key === 'story'
                ? label(c) === 'Story'
                : key === 'lesson'
                  ? label(c).startsWith('Lesson')
                  : key === 'quick' && label(c) === 'Quick offer'),
    );
    // Of this work first. With none, a real ad of the kind from other work (the owner, Dec 2026: Story, Lesson and
    // Quick offer showed "no real example"): the tile shows what the kind is, the preview says it is of other work.
    const own = ofKind(finishedAds);
    const of = own.length ? own : ofKind(allFinished);
    const sized = of.filter((c) => c.ratio === ratio);
    return sized.length ? sized : of;
  };
  const picksFor = (m: 'image' | 'video', key: string, ratio: AdCreative['ratio'] = '4x5') => {
    const p = previewPicks(library, shown, turn + rankOf(m, key), m === 'video' && key === 'clip' && isClip ? clip : undefined);
    // A clip chosen for a job site ad shows itself, not an earlier ad.
    const ads = m === 'video' && !(key === 'clip' && isClip && clip) ? madeOf(key, ratio) : [];
    const ad = ads.length ? ads[turn % ads.length] : undefined;
    // AI effects: the opening close-up these ads now start on, until an ad has been made since it was added (the
    // ones from before open differently, and the owner called the first "pretty bad").
    const openers = m === 'video' && key === 'effects' ? (adsSettings?.effectOpeners ?? []).filter((o) => o.service === shown?.key && o.url) : [];
    const opener = openers.length ? openers[turn % openers.length] : undefined;
    if (opener && !ads.some((c) => c.createdAt > opener.addedAt)) return { ...p, made: { url: opener.url, opener: true } };
    return ad ? { ...p, made: { url: ad.videoUrl, poster: ad.imageUrl, text: ad.script.primaryText, ...(ad.hook?.scope !== shown?.scope ? { other: true } : {}) } } : p;
  };
  const picks = picksFor(medium, medium === 'video' ? videoType : type, placement === 'reels' ? '9x16' : '4x5');
  const brand = adsSettings?.brand || 'Your page';
  const imageType = medium === 'image' ? (type === 'mix' ? { layout: 'single' as const, clean: false } : IMAGE_AD_TYPES.find((t) => t.key === type)) : undefined;
  // The steps follow the choices: a job site clip ends on its clip, AI effects on its kind; the rest pick a model, then how many.
  // The kind comes first, then what it is about, then the deeper choices of that kind: a static image picks its
  // type, a job site clip its clip, AI effects nothing more; the rest pick a model, then how many.
  const steps = [{ label: 'Where' }, { label: 'Kind' }, { label: 'Topic' }, ...(medium === 'image' ? [{ label: 'Type' }] : []), ...(isClip ? [{ label: 'Clip' }] : isEffects ? [] : [{ label: 'Model' }, { label: 'Create' }])];
  const last = steps.length - 1;
  const at = Math.min(step, last);
  const on = steps[at].label;
  // Each kind's card shows a small copy of the post it makes, from the same photos as the preview.
  const post = { brand, service: shown };
  const imageLook = (key: string) => {
    const t = IMAGE_AD_TYPES.find((x) => x.key === key);
    return { layout: t?.layout ?? ('single' as const), clean: t?.clean ?? false };
  };
  // A gallery: the tiles touch, and the whole block has the rounded corners.
  /** Where an ad can run: the name, and whether it is still to come. */
const AD_PLACES: [string, string, boolean][] = [
  ['Meta', 'Facebook and Instagram', false],
  ['Google Local Services', 'The Google Guaranteed listings at the top of a search', true],
  ['Google Search', 'Text ads on Google searches', true],
  ['Nextdoor', 'Neighbourhood ads', true],
  ['Local paper', 'Print ads in local papers', true],
];
const kindGrid = 'grid grid-cols-2 lg:grid-cols-3 gap-0 rounded-lg overflow-hidden';
  // What the Library has for this work, so a kind with nothing to make it from says so (greyed out where it is certain).
  const work = picked ? picked.label.replace(/ painting$/i, '').toLowerCase() : '';
  const loaded = Boolean(library && picked);
  const noPhotos = loaded && !picks.photo ? `No finished photos of ${work} in the Library yet.` : undefined;
  const photoNote = (layout?: string) =>
    noPhotos ?? (loaded && layout === 'pair' && !picks.before ? `No before and after pair of ${work} in the Library yet.` : loaded && layout === 'grid' && picks.trio.length < 3 ? `Fewer than three finished ${work} jobs in the Library yet.` : undefined);
  const noClips = Boolean(picked && clips && clips.length === 0);
  const kindLabel = medium === 'video' ? VIDEO_TYPES.find(([k]) => k === videoType)?.[1] : IMAGE_TYPES.find(([k]) => k === type)?.[1];
  const [question, help] = (
    {
      Where: ['Where will this ad run?', 'Meta is the one ready today. The others are coming.'],
      Kind: ['What kind of ad?', 'The style of ad first. The preview on the right shows the one you pick.'],
      Topic: ['What are we selling?', 'One topic per set. Every ad in it shows and talks about this work, and nothing else.'],
      Type: ['Which type of image?', 'The layout of the image ad. The preview on the right shows the one you pick.'],
      Clip: ['Which clip?', picked ? `Your Library clips of ${picked.label.toLowerCase()}, the most spraying and finish first. Then choose the parts to keep.` : ''],
      Model: ['Which competitor ad is it built on?', 'Every ad follows a real competitor ad that has run a long time.'],
      Create: ['Ready to make it?', picked ? `${picked.label} · ${kindLabel ?? ''}. Check the preview, then create.` : ''],
    } as Record<string, [string, string]>
  )[on];
  const swipes = useAdsSwipes<Swipe[]>(trade === DEFAULT_TRADE ? undefined : trade, open);
  const needle = search.trim().toLowerCase();
  // The best competitor ads first (they arrive sorted by star, then fit); the search narrows by company or angle.
  const choices = (swipes ?? [])
    .filter((x) => !needle || `${x.company} ${x.hook} ${x.paintingType}`.toLowerCase().includes(needle))
    // The service's own competitor ads first, in the order they came (star, then fit).
    .map((x, i) => ({ x, i }))
    .sort((a, b) => Number(b.x.scope === picked?.scope) - Number(a.x.scope === picked?.scope) || a.i - b.i)
    .map(({ x }) => x)
    .slice(0, 40);
  const create = () => {
    setBusy(true);
    setMade(null);
    void act(async () => {
      const inTrade = trade === DEFAULT_TRADE ? undefined : trade;
      if (isEffects) {
        const e = await adsAPI.createEffectsAd(service, inTrade);
        setOpen(false);
        setMade(`Higgsfield is making the ${e.scenes} effect scenes from your photos. It takes a few minutes; the ad shows below once the scenes are in, written and drawn.`);
        return;
      }
      if (isClip) {
        await saveClip.current();
        await adsAPI.makeFootage(clip);
        setOpen(false);
        setMade('Making a job site ad from that clip. It shows below once it is written, then drawn.');
        return;
      }
      if (medium === 'video') {
        const n = Math.min(count, 3);
        const v = await adsAPI.createVideoAd(service, videoType, model, inTrade, n);
        setOpen(false);
        setModel('auto');
        setMade(
          videoType === 'oncamera'
            ? `${v.made === 1 ? 'The script is' : `${v.made} scripts are`} being written. Each shows below as "Waiting for the take": copy its on-camera brief, send it to your creator, and add their take.`
            : `${v.made === 1 ? `Your ${v.kind.toLowerCase()} video is` : `${v.made} ${v.kind.toLowerCase()} videos are`} being written. ${v.made === 1 ? 'It shows' : 'They show'} below as each is written, voiced and drawn.`,
        );
        return;
      }
      const out = await adsAPI.createImageAd(service, type, model, inTrade, count);
      setOpen(false);
      setModel('auto');
      const n = out.made.length;
      setMade(
        `${n === 1 ? 'Your image ad is' : `${n} image ads are`} written. ${n === 1 ? 'It shows' : 'They show'} below once drawn, in a minute or two.${
          out.missed.length ? ` ${out.missed.length} couldn't be made: ${out.missed[0]}` : ''
        }${out.made.some((m) => m.builtOn) ? ` Built on: ${[...new Set(out.made.map((m) => m.builtOn).filter(Boolean))].join('; ')}.` : ''}`,
      );
    }).finally(() => setBusy(false));
  };
  return (
    <>
      <div className={tile ? 'space-y-2' : 'flex flex-wrap items-center gap-3 rounded border border-[#2A2A2A] px-4 py-3'}>
        {!tile && (
          <div className="flex-1 min-w-[16rem]">
            <h3 className="text-sm font-medium text-white">Create ads</h3>
            <p className="text-xs text-gray-400">Facebook and Instagram. Static images or videos. You pick what they're about and the kind; the app picks the photos and writes the words.</p>
          </div>
        )}
        <button type="button" className="min-h-[40px] px-4 rounded bg-[#e2b350] text-black text-sm font-medium inline-flex items-center gap-1.5" onClick={() => {
            setStep(0);
            setOpen(true);
          }}>
          <Plus className="w-4 h-4" /> Create ads
        </button>
        {made && (
          <p role="status" className="basis-full text-sm text-emerald-300">
            {made}
          </p>
        )}
      </div>
      {open && (
        <Studio
          title="Create ads"
          onClose={() => !busy && setOpen(false)}
          question={question}
          help={help}
          preview={on === 'Where' ? null :
            <AdPreview
              brand={brand}
              service={shown}
              medium={medium}
              layout={imageType?.layout}
              clean={imageType?.clean}
              videoKind={videoType}
              videoLabel={VIDEO_TYPES.find(([k]) => k === videoType)?.[1]}
              picks={picks}
              onAnother={() => setTurn((n) => n + 1)}
              placement={placement}
              onPlacement={setPlacement}
            />
          }
          footer={
            <>
              <button type="button" className={studioBack} disabled={busy} onClick={() => (at === 0 ? setOpen(false) : setStep(at - 1))}>
                {at === 0 ? 'Cancel' : 'Back'}
              </button>
              {at < last ? (
                <button type="button" className={studioGo} disabled={on !== 'Where' && on !== 'Kind' && !picked} onClick={() => setStep(at + 1)}>
                  {on === 'Where' || on === 'Kind' || picked ? 'Next →' : 'Choose what it is about first'}
                </button>
              ) : (
                <button type="button" className={studioGo} disabled={busy || !picked || (isClip && (!clip || !clipReady)) || (isEffects && !effectsReady)} onClick={create}>
                  {busy
                    ? isClip || isEffects
                      ? 'Starting…'
                      : `Choosing photos and writing${count > 1 ? ` ${count} ads` : ''}…`
                    : !picked
                      ? 'Choose what it is about first'
                      : isEffects
                        ? 'Make the AI effects ad'
                        : isClip
                          ? clip
                            ? clipReady
                              ? 'Make a job site ad from these parts'
                              : 'Choose the parts to keep first'
                            : 'Choose a clip'
                          : medium === 'video'
                            ? `Create ${count} ${picked.label.toLowerCase()} ${VIDEO_TYPES.find(([k]) => k === videoType)![1].toLowerCase()} video${count === 1 ? '' : 's'}`
                            : count === 1
                              ? `Create 1 ${picked.label.toLowerCase()} ad`
                              : `Create ${count} ${picked.label.toLowerCase()} ads`}
                </button>
              )}
            </>
          }
        >
          {on === 'Where' && (
            // Where the ad runs, asked on its own first (the owner, Dec 2026). Only Meta is built; the rest are shown as coming.
            <div className="max-w-xl mx-auto space-y-4 pt-2">
              <h3 className="text-lg font-medium text-white">Where will this ad run?</h3>
              <div role="radiogroup" aria-label="Where the ad runs" className="space-y-2">
                {AD_PLACES.map(([label, about, soon]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={!soon}
                    disabled={soon}
                    onClick={() => setStep(at + 1)}
                    className={`w-full min-h-[64px] px-4 py-3 rounded-lg border text-left flex items-center gap-3 ${soon ? 'border-[#2A2A2A] text-gray-500' : 'border-[#e2b350] bg-[#e2b350]/10 text-white'}`}
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium">{label}</span>
                      <span className={`block text-xs ${soon ? 'text-gray-600' : 'text-gray-400'}`}>{about}</span>
                    </span>
                    {soon ? <span className="text-[10px] uppercase tracking-wide text-gray-500">Coming soon</span> : <Check className="w-5 h-5 text-[#e2b350]" />}
                  </button>
                ))}
              </div>
            </div>
          )}
          {on === 'Kind' && (
            <div role="radiogroup" aria-label="Kind of ad" className={kindGrid}>
              {VIDEO_TYPES.map(([key, label]) => (
                <KindCard
                  key={key}
                  {...post}
                  picks={picksFor('video', key)}
                  medium="video"
                  videoKind={key}
                  videoLabel={label}
                  label={label}
                  checked={medium === 'video' && videoType === key}
                  note={key === 'clip' ? (noClips ? `No job site clips of ${work} yet. Upload one in Library.` : undefined) : photoNote()}
                  onPick={() => {
                    setMedium('video');
                    setVideoType(key);
                    // Videos cost a voice-over and a render each: three at most.
                    if (count > 3) setCount(3);
                  }}
                />
              ))}
              <KindCard {...post} picks={picksFor('image', 'plain_photo')} medium="image" layout="single" label="Static image" checked={medium === 'image'} onPick={() => setMedium('image')} />
              {/* Not built yet (the owner, Dec 2026): the cartoon-style animated story ads AI has been making. Shown so people know it is on the way. */}
              <KindCard {...post} art={<CartoonSoon />} medium="image" layout="single" label="Cartoon animation story" note="Coming soon" checked={false} disabled onPick={() => undefined} />
            </div>
          )}
          {on === 'Topic' && (
            <>
              <div role="radiogroup" aria-label="What it is about" className={kindGrid}>
                {services.map((s) => (
                  <KindCard
                    key={s.key}
                    plain
                    brand={brand}
                    service={s}
                    medium="image"
                    layout="single"
                    picks={previewPicks(library, s, turn)}
                    label={s.label}
                    checked={service === s.key}
                    onPick={() => {
                      setService(s.key);
                    }}
                  />
                ))}
              </div>
              {isEffects && (
                <p className={`text-sm ${effectsReady ? 'text-gray-300' : 'text-amber-200/80'}`} role="status">
                  {effectsReady
                    ? 'One ad of three effect scenes, 5 seconds each, from your real photos of this work. About $4 an ad from your Higgsfield API balance (15 seconds at 720p). It takes a few minutes.'
                    : 'AI effects need the Higgsfield key: add it in Ads → Settings first.'}
                </p>
              )}
            </>
          )}
          {on === 'Type' && (
            <div role="radiogroup" aria-label="Type of ad" className={kindGrid}>
              {IMAGE_TYPES.map(([key, label]) => (
                <KindCard
                  key={key}
                  {...post}
                  picks={picksFor('image', key)}
                  medium="image"
                  {...imageLook(key)}
                  label={label}
                  checked={type === key}
                  note={photoNote(IMAGE_AD_TYPES.find((t) => t.key === key)?.layout)}
                  onPick={() => {
                    setType(key);
                  }}
                />
              ))}
            </div>
          )}
          {on === 'Clip' && (
            <>
              {!picked ? null : clips === undefined ? (
                <p className="text-sm text-gray-400">Loading clips…</p>
              ) : clips.length === 0 ? (
                <p className="text-sm text-amber-200/80">No {picked.label.toLowerCase()} clip in the Library yet. Upload one in Library.</p>
              ) : (
                <div role="radiogroup" aria-label="Clip" className="grid gap-3 grid-cols-2 sm:grid-cols-3">
                  {clips.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={clip === c.id}
                      onClick={() => {
                        setClip(c.id);
                        setClipReady(false);
                      }}
                      className={`text-left rounded-lg border overflow-hidden ${clip === c.id ? 'border-[#e2b350] bg-[#1A1A1A]' : 'border-[#2A2A2A] bg-[#161616]'}`}
                    >
                      {c.posterUrl && <img src={c.posterUrl} alt="" className="w-full aspect-video object-cover" loading="lazy" />}
                      <span className="block px-2.5 pt-2 text-sm text-white truncate">{c.fileName}</span>
                      {c.rating && (
                        <span className={`block px-2.5 text-xs ${CLIP_RATINGS[c.rating][1]}`}>
                          {CLIP_RATINGS[c.rating][0]} · {foundLine(c)}
                        </span>
                      )}
                      <span className="block px-2.5 pb-2 text-xs text-gray-400 line-clamp-2">
                        {c.seconds ? `${c.seconds}s` : ''}
                        {c.seconds && c.description ? ' · ' : ''}
                        {c.description}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {clip && (
                <fieldset>
                  <legend className="text-sm font-medium text-gray-200 mb-2">Which parts of it?</legend>
                  <ClipEditor
                    assetId={clip}
                    act={act}
                    onReady={(ready, save) => {
                      setClipReady(ready);
                      saveClip.current = save;
                    }}
                  />
                </fieldset>
              )}
            </>
          )}
          {on === 'Model' && (
            <>
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search company or angle" aria-label="Search competitor ads" className={`${input} max-w-[620px]`} />
              <div role="radiogroup" aria-label="Competitor ad to model" className="rounded-lg border border-[#2A2A2A] divide-y divide-[#2A2A2A] overflow-hidden">
                <button type="button" role="radio" aria-checked={model === 'auto'} onClick={() => {
                    setModel('auto');
                  }}
                  className={`block w-full text-left px-4 py-3 border-l-4 ${model === 'auto' ? 'bg-[#1A1A1A] border-l-[#e2b350]' : 'border-l-transparent'}`}>
                  <span className="block text-base font-medium text-white">Best match (recommended)</span>
                  <span className="block text-sm text-gray-400">The app builds each ad on one of the top-scoring, longest-running competitor image ads for this service, a different one for each ad.</span>
                </button>
                <button type="button" role="radio" aria-checked={model === 'none'} onClick={() => {
                    setModel('none');
                  }}
                  className={`block w-full text-left px-4 py-3 text-[15px] border-l-4 ${model === 'none' ? 'bg-[#1A1A1A] border-l-[#e2b350] text-white' : 'border-l-transparent text-gray-300'}`}>
                  None: write it fresh, without competitor ads
                </button>
                {choices.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    role="radio"
                    aria-checked={model === x.id}
                    onClick={() => {
                      setModel(x.id);
                    }}
                    className={`block w-full text-left px-4 py-3 border-l-4 ${model === x.id ? 'bg-[#1A1A1A] border-l-[#e2b350]' : 'border-l-transparent'}`}
                  >
                    <span className="block text-[15px] text-white">{x.hook}</span>
                    <span className="block text-sm text-gray-400">
                      {x.company} · {x.paintingType}
                      {x.endedAt ? ` · ${stoppedLine(x.endedAt, x.daysRunning)}` : x.daysRunning ? ` · running ${x.daysRunning} days` : ''}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
          {on === 'Create' && (
            <>
              <div className="space-y-2">
                <span className="block text-sm font-medium text-gray-300">How many</span>
                <div role="radiogroup" aria-label="How many" className="flex gap-2">
                  {(medium === 'video' ? [1, 2, 3] : [1, 3, 6]).map((n) => (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={count === n}
                      onClick={() => setCount(n)}
                      className={`min-h-[44px] min-w-[52px] px-4 rounded border text-base font-semibold ${count === n ? 'bg-[#e2b350] border-[#e2b350] text-black' : 'border-[#333] text-gray-200 hover:bg-[#1A1A1A]'}`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                <p className="text-sm text-gray-400">{medium === 'video' ? 'Each is built on a different competitor ad. A video costs a voice-over and a render, so three at most.' : 'Each one gets different photos and a different angle.'}</p>
              </div>
              <div className="space-y-2">
                <span className="block text-sm font-medium text-gray-300">What you'll get</span>
                <div aria-label="The ads it will make" className="grid grid-cols-3 lg:grid-cols-6 gap-2">
                  {Array.from({ length: count }, (_, i) => {
                    // A mix takes the kinds in turn, as the app makes them (IMAGE_MIX).
                    const key = medium === 'image' && type === 'mix' ? IMAGE_MIX[i % IMAGE_MIX.length] : type;
                    return (
                      <div key={i} aria-hidden="true" className="flex justify-center rounded-lg bg-[#0d0d0d] border border-[#2A2A2A] py-2 overflow-hidden">
                        <div style={{ zoom: 0.4 }}>
                          <PostCard {...post} medium={medium} videoKind={videoType} {...(medium === 'image' ? imageLook(key) : {})} picks={previewPicks(library, picked, turn + i)} mini />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-gray-500">Each from different photos in your Library. The app picks the real ones, and writes the words, when you create them.</p>
              </div>
              <details className="rounded-lg border border-[#2A2A2A] px-4 py-3">
                <summary className="text-sm text-white cursor-pointer">Brand guide ({BRAND_GUIDE.length} rules every ad is checked against)</summary>
                {(
                  [
                    ['look', 'The look'],
                    ['words', 'The words'],
                    ['photos', 'The photos'],
                  ] as const
                ).map(([where, label]) => (
                  <div key={where} className="mt-3">
                    <p className="text-xs font-medium text-gray-300">{label}</p>
                    <ul className="mt-1 space-y-1">
                      {BRAND_GUIDE.filter((g) => g.where === where).map((g) => (
                        <li key={g.id} className="text-xs text-gray-400 flex gap-2">
                          <span className="text-[#e2b350]" aria-hidden="true">
                            ✓
                          </span>
                          {g.rule}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </details>
            </>
          )}
        </Studio>
      )}
    </>
  );
};

/**
 * The campaign's master switch in Meta. Approve turns single ads on; nothing spends until the campaign is on too.
 * Read from Meta when the page opens, so it shows what Meta has, even if someone changed it in Ads Manager.
 */
const CampaignSwitch: React.FC<{ bare?: boolean; onState?: (on: boolean) => void }> = ({ bare, onState }) => {
  const [state, setState] = useState<CampaignState | null>(null);
  const isOn = state ? Boolean(state.campaign.on) : null;
  useEffect(() => {
    if (isOn !== null) onState?.(isOn);
  }, [isOn, onState]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    let live = true;
    adsAPI
      .campaignState()
      .then((s) => live && setState(s))
      .catch((e) => live && setProblem(describeError(e, "Couldn't read the campaign from Meta")));
    return () => {
      live = false;
    };
  }, []);
  const flip = async (on: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      setState(await adsAPI.setCampaign(on));
      setConfirming(false);
    } catch (e) {
      setProblem(describeError(e, "Meta didn't take the change"));
    } finally {
      setBusy(false);
    }
  };
  if (!state && !problem) return <p className={`text-sm text-gray-500 ${bare ? 'px-4 py-3 border-b border-[#2A2A2A]' : ''}`}>Checking the campaign in Meta…</p>;
  const on = Boolean(state?.campaign.on);
  const budget = state?.dailyBudget !== undefined ? `$${state.dailyBudget.toFixed(0)} a day` : null;
  return (
    <section
      aria-label="Campaign"
      className={`px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 ${bare ? `border-b border-[#2A2A2A] ${on ? 'bg-emerald-950/30' : ''}` : `rounded border ${on ? 'border-emerald-700/70 bg-emerald-950/30' : 'border-[#2A2A2A]'}`}`}
    >
      <div className="flex-1 min-w-[16rem]">
        <h3 className="text-sm font-medium text-white flex items-center gap-2">
          <span aria-hidden="true" className={`inline-block w-2 h-2 rounded-full ${on ? 'bg-emerald-400' : 'bg-gray-500'}`} />
          {state ? (on ? 'Ads are running' : 'Ads are off') : 'Campaign'}
        </h3>
        {state && (
          <p className="text-xs text-gray-400">
            {state.campaign.name}
            {budget ? ` · ${budget}` : ''} · {state.approved} approved {state.approved === 1 ? 'ad' : 'ads'}
            {on && state.approved === 0 ? '. Approve an ad below, or nothing shows.' : ''}
            {!on ? '. Approved ads wait here until you turn this on.' : ''}
          </p>
        )}
        {problem && <p className="text-xs text-red-300">{problem}</p>}
      </div>
      {state &&
        (confirming ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-amber-200">Start spending{budget ? ` up to ${budget}` : ''}?</span>
            <button type="button" disabled={busy} onClick={() => void flip(true)} className="min-h-[40px] px-4 rounded bg-[#e2b350] text-black text-sm font-medium disabled:opacity-50">
              {busy ? 'Turning on…' : 'Yes, turn on'}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="min-h-[40px] px-3 text-sm text-gray-300">
              Cancel
            </button>
          </div>
        ) : on ? (
          <button type="button" disabled={busy} onClick={() => void flip(false)} className="min-h-[40px] px-4 rounded border border-[#444] text-sm text-white disabled:opacity-50">
            {busy ? 'Turning off…' : 'Turn ads off'}
          </button>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} className="min-h-[40px] px-4 rounded bg-[#e2b350] text-black text-sm font-medium">
            Turn ads on
          </button>
        ))}
    </section>
  );
};

/** A batch's creatives, two sizes to a hook and kind, in the order they were drafted. */
function groupByHook(creatives: AdCreative[]): Array<{ key: string; hook: AdCreative['hook']; items: AdCreative[] }> {
  const groups: Array<{ key: string; hook: AdCreative['hook']; items: AdCreative[] }> = [];
  for (const c of creatives) {
    const key = `${c.hook?.id ?? c.id}:${c.kind ?? 'video'}`;
    const g = groups.find((x) => x.key === key);
    if (g) g.items.push(c);
    else groups.push({ key, hook: c.hook, items: [c] });
  }
  return groups;
}

/** One hook's drafts: the hook, both sizes side by side, the shot list once, and approve or reject for the pair. */
type HookGroupData = { key: string; hook: AdCreative['hook']; items: AdCreative[] };

/**
 * One ad in the grid: its picture, its title, what kind it is, and Approve / Reject for all its sizes. Tapping it opens
 * everything else (both sizes, the script, the competitor ad it's built on) in a window.
 */
const AdTile: React.FC<{ group: HookGroupData; act: Act }> = ({ group, act }) => {
  const [open, setOpen] = useState(false);
  // The tall size leads; a still shows its picture.
  const lead = group.items.find((c) => c.ratio === '9x16' && (c.videoUrl || c.imageUrl)) ?? group.items.find((c) => c.videoUrl || c.imageUrl) ?? group.items[0];
  const reviewable = group.items.filter(awaitsReview);
  const rejectable = group.items.filter((c) => c.status === 'paused' || c.status === 'rendered');
  const title = lead.script.onScreen[0] || lead.script.headline || group.hook?.textEn || lead.name;
  const onCamera = group.items.some((c) => c.awaitsTake || c.presenter);
  const kind = lead.kind === 'image' ? 'Still' : onCamera ? 'On camera' : lead.style ? lead.style.label : KIND_LABELS[lead.kind ?? 'video'];
  // One state for the tile: while a size is still waiting or running, a size that was rejected or removed isn't named
  // here (it is inside the opened window).
  const current = group.items.filter((c) => !c.partOf && c.status !== 'rejected' && c.status !== 'retired' && c.status !== 'failed');
  const statuses = [...new Set((current.length ? current : group.items.some((c) => !c.partOf) ? group.items.filter((c) => !c.partOf) : group.items).map((c) => (c.status === 'recording' && c.awaitsTake && !c.presenter ? 'Waiting for the take' : statusOf(c))))];
  // Why Meta turned an approved ad away: it stays here to be approved again.
  const refusal = group.items.find((c) => c.status === 'rendered' && c.error)?.error;
  const live = group.items.some((c) => c.status === 'live');
  const sizes = group.items.length;
  // Approved and on its way: the button says so rather than going grey (the owner, Nov 2026). It says it from the
  // moment it is pressed; a refusal from Meta brings Approve back with the reason.
  const [sent, setSent] = useState(false);
  const onItsWay = group.items.some((c) => c.status === 'rendered' && c.approvedAt);
  useEffect(() => {
    if (sent && (refusal || !group.items.some((c) => c.status === 'rendered' || c.status === 'paused'))) setSent(false);
  }, [sent, refusal, group.items]);
  // A stopped ad that was drawn can go back into Meta.
  const stopped = group.items.every((c) => c.status === 'retired' || c.status === 'rejected') && group.items.some((c) => c.videoUrl || c.imageUrl);
  // A stopped (or failed) ad can be deleted for good, after a second tap to confirm.
  const deletable = group.items.every((c) => c.status === 'retired' || c.status === 'rejected' || c.status === 'failed');
  const [confirming, setConfirming] = useState(false);
  const going = onItsWay || (sent && reviewable.length > 0 && !refusal);
  return (
    <li className="flex flex-col min-w-0" data-testid="ad-tile">
      <button type="button" onClick={() => setOpen(true)} aria-label={`Open ${title}`} className="block w-full text-left">
        <div className="relative rounded-lg overflow-hidden bg-black aspect-[4/5]">
          {lead.imageUrl ? (
            <img src={lead.imageUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
          ) : lead.videoUrl ? (
            <video src={`${lead.videoUrl}#t=1`} muted playsInline preload="metadata" className="w-full h-full object-cover pointer-events-none" />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-gray-600">
              <Play className="w-8 h-8" />
            </div>
          )}
          {lead.videoUrl && (
            <span className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
              <span className="w-11 h-11 rounded-full bg-black/60 flex items-center justify-center">
                <Play className="w-5 h-5 text-white" fill="currentColor" />
              </span>
            </span>
          )}
        </div>
        <p className="mt-2 text-sm font-medium text-white line-clamp-2">{title}</p>
        {/* A still's text above the picture in the feed: on the plain kinds it is the whole pitch, so it shows here. */}
        {lead.kind === 'image' && lead.script.primaryText && (
          <p className="mt-1 text-xs text-gray-300 line-clamp-4" data-testid="primary-text">
            {lead.script.primaryText}
          </p>
        )}
        <p className="text-xs text-gray-400">
          <span className={live ? 'text-emerald-300' : 'text-gray-300'}>{statuses.join(' · ')}</span>
          {' · '}
          {kind}
          {group.hook ? ` · ${scopeLabel(group.hook.scope)}` : ''}
          {sizes > 1 ? ` · ${sizes} sizes` : ''}
          {lead.guide ? <span className="text-[#e2b350]"> · Brand check ✓</span> : null}
        </p>
        <p className="text-xs text-gray-500">made {ago(lead.createdAt)}</p>
      </button>
      {refusal && (
        <p className="mt-1 text-xs text-amber-300" role="status">
          {refusal}
        </p>
      )}
      {rejectable.length > 0 && (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            className={`${primary} flex-1 py-1.5 text-sm ${going ? GOING : ''}`}
            disabled={going || reviewable.length === 0}
            aria-busy={going}
            onClick={() => {
              setSent(true);
              void act(
                () => Promise.all(reviewable.map((c) => adsAPI.activate(c.id))).catch((e) => (setSent(false), Promise.reject(e))),
                sizes > 1 ? 'Approved: going into Meta as one ad with both sizes.' : 'Approved: going into Meta.',
              );
            }}
          >
            {going ? 'Going into Meta…' : 'Approve'}
          </button>
          <button
            type="button"
            aria-label={`Reject ${title}`}
            className={`${secondary} px-3 py-1.5 text-sm`}
            onClick={() => act(() => Promise.all(rejectable.map((c) => adsAPI.reject(c.id))))}
          >
            ✕
          </button>
        </div>
      )}
      {live && (
        <div className="mt-2">
          <button
            type="button"
            className={`${secondary} w-full py-1.5 text-sm`}
            aria-label={`Stop: ${title}`}
            onClick={() => act(() => adsAPI.retire((group.items.find((c) => c.status === 'live') ?? lead).id), 'Stopped: switched off in Meta. Run again brings it back.')}
          >
            Stop this ad
          </button>
        </div>
      )}
      {stopped && (
        <div className="mt-2">
          <button
            type="button"
            className={`${secondary} w-full py-1.5 text-sm`}
            aria-label={`Run again: ${title}`}
            onClick={() => act(() => adsAPI.runAgain(lead.id), 'Going back into Meta, switched on.')}
          >
            Run again
          </button>
        </div>
      )}
      {deletable &&
        (confirming ? (
          <div className="mt-2 flex items-center gap-2">
            <span className="text-xs text-amber-200 flex-1">Delete for good?</span>
            <button
              type="button"
              className="min-h-[36px] px-3 rounded bg-red-700 text-white text-sm"
              onClick={() => act(() => adsAPI.deleteAd(lead.id), 'Deleted.').finally(() => setConfirming(false))}
            >
              Yes, delete
            </button>
            <button type="button" className="min-h-[36px] px-2 text-sm text-gray-300" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className="mt-2 w-full py-1.5 text-sm text-gray-400 underline-offset-2 hover:underline" aria-label={`Delete: ${title}`} onClick={() => setConfirming(true)}>
            Delete
          </button>
        ))}
      {open && (
        <Dialog title={title} onClose={() => setOpen(false)} wide="xl">
          <ul>
            <HookGroup group={group} act={act} />
          </ul>
        </Dialog>
      )}
    </li>
  );
};

const HookGroup: React.FC<{ group: HookGroupData; act: Act }> = ({ group, act }) => {
  const reviewable = group.items.filter(awaitsReview);
  const rejectable = group.items.filter((c) => c.status === 'paused' || c.status === 'rendered');
  const pairGoing = group.items.some((c) => c.status === 'rendered' && c.approvedAt);
  const first = group.items[0];
  const image = first.kind === 'image';
  return (
    <li className="border border-[#2A2A2A] rounded p-3 space-y-3" data-testid="hook-group">
      {group.hook && (
        <p className="text-sm text-white">
          <span className="text-xs text-gray-500">
            {first.style ? `${first.style.label} style` : KIND_LABELS[first.kind ?? 'video']} · {group.hook.familyLabel} · {scopeLabel(group.hook.scope)} ·{' '}
          </span>
          {group.hook.textEn}
          {group.hook.basedOn && (
            <span className="block text-xs text-emerald-300 mt-0.5">
              Built around {sourceLine(group.hook.basedOn)}. Their offer: {group.hook.basedOn.offer}
            </span>
          )}
        </p>
      )}
      {group.hook?.basedOn && !image && <Compare theirs={group.hook.basedOn} ours={first} />}
      <ul className="grid gap-3 grid-cols-2">
        {group.items.map((c) => (
          <CreativeCard key={c.id} c={c} act={act} />
        ))}
      </ul>
      <details className="text-xs text-gray-500">
        <summary className="cursor-pointer">{image ? 'Words on the image' : first.style ? 'Lines' : 'Shots'}</summary>
        {image ? (
          <p className="mt-1">
            <span className="text-gray-300">{first.shots?.[0]?.fileName}</span>
            <br />
            Headline: {first.script.onScreen[0]}
            <br />
            Under it: {first.script.onScreen[1]}
          </p>
        ) : first.shots && first.shots.length > 0 ? (
          <ol className="mt-1 space-y-1.5" aria-label="Shot list">
            {first.style && first.script.onScreen[0] && <li className="list-none text-gray-400">At the top: {first.script.onScreen[0]}</li>}
            {first.shots.map((shot, i) => (
              <li key={i}>
                <span className="text-gray-300">
                  {i + 1}. {shot.fileName}
                  {shot.start !== undefined && shot.end !== undefined ? ` · ${shot.start.toFixed(1)}–${shot.end.toFixed(1)}s` : ''}
                </span>
                <br />“{shot.voice}”
                {shot.onScreen && (
                  <>
                    <br />
                    <span className="text-gray-400">
                      {first.style ? 'Label' : 'On screen'}: {shot.onScreen}
                    </span>
                  </>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-1 whitespace-pre-wrap">{first.script.voice}</p>
        )}
      </details>
      {rejectable.length > 1 && (
        <div className="flex gap-2">
          <button
            type="button"
            className={`${primary} flex-1 ${pairGoing ? GOING : ''}`}
            disabled={pairGoing || reviewable.length === 0}
            aria-busy={pairGoing}
            onClick={() => act(() => Promise.all(reviewable.map((c) => adsAPI.activate(c.id))), 'Approved: going into Meta as one ad with both sizes.')}
          >
            {pairGoing ? 'Going into Meta…' : 'Approve both'}
          </button>
          <button type="button" className={secondary} onClick={() => act(() => Promise.all(rejectable.map((c) => adsAPI.reject(c.id))))}>
            Reject both
          </button>
        </div>
      )}
    </li>
  );
};

/**
 * The competitor's ad beside ours: what theirs said, out loud and on the page, and what our video says, line by line,
 * so it is plain what was taken from it and what was written new.
 */
const Compare: React.FC<{ theirs: BasedOn; ours: AdCreative }> = ({ theirs, ours }) => {
  const lines = ours.shots?.length ? ours.shots.map((s) => s.voice) : [ours.script.voice];
  return (
    <div className="grid gap-3 md:grid-cols-2 text-xs" data-testid="compare">
      <div className="rounded border border-[#2A2A2A] bg-[#121212] p-3 space-y-1.5 min-w-0">
        <p className="uppercase tracking-wide text-[10px] text-gray-500">Their ad · {theirs.company}</p>
        {theirs.videoUrl ? (
          <video src={theirs.videoUrl} poster={theirs.imageUrl} controls playsInline preload="metadata" className="w-full max-h-80 rounded bg-black" />
        ) : theirs.imageUrl ? (
          <a href={theirs.link ?? theirs.imageUrl} target="_blank" rel="noreferrer">
            <img src={theirs.imageUrl} alt={`${theirs.company}'s ad`} className="w-full max-h-80 object-contain rounded bg-black" />
          </a>
        ) : null}
        {theirs.link && (
          <a href={theirs.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-gray-200 underline">
            Open their ad <ExternalLink size={12} />
          </a>
        )}
        {theirs.angle && <p className="text-gray-300">Angle: {theirs.angle}</p>}
        {theirs.spoken && (
          <p className="text-gray-200 whitespace-pre-wrap">
            <span className="text-gray-500">Said: </span>“{theirs.spoken}”
          </p>
        )}
        {theirs.written && (
          <p className="text-gray-200 whitespace-pre-wrap">
            <span className="text-gray-500">Written: </span>“{theirs.written}”
          </p>
        )}
        {!theirs.spoken && !theirs.written && <p className="text-gray-500">Their words weren't saved, only the angle and the offer.</p>}
        <p className="text-gray-400">Offer: {theirs.offer}</p>
      </div>
      <div className="rounded border border-emerald-900 bg-[#0f1a14] p-3 space-y-1.5 min-w-0">
        <p className="uppercase tracking-wide text-[10px] text-emerald-400">Our ad</p>
        {ours.script.onScreen[0] && <p className="text-gray-300">At the top: {ours.script.onScreen[0]}</p>}
        <ol className="space-y-1 list-decimal pl-4 text-gray-200">
          {lines.map((line, i) => (
            <li key={i}>“{line}”</li>
          ))}
        </ol>
      </div>
    </div>
  );
};

const CreativeCard: React.FC<{ c: AdCreative; act: Act }> = ({ c, act }) => (
  <li className="border border-[#2A2A2A] rounded bg-[#121212] flex flex-col" data-testid="creative">
    {c.imageUrl ? (
      <a href={c.imageUrl} target="_blank" rel="noreferrer">
        <img src={c.imageUrl} alt={c.script.onScreen[0] ?? c.script.headline} className={`w-full bg-black ${c.ratio === '9x16' ? 'aspect-[9/16]' : 'aspect-[4/5]'}`} />
      </a>
    ) : c.videoUrl ? (
      <video src={c.videoUrl} controls preload="metadata" className={`w-full bg-black ${c.ratio === '9x16' ? 'aspect-[9/16]' : 'aspect-[4/5]'}`} />
    ) : (
      <div className={`w-full bg-[#0c0c0c] flex items-center justify-center text-gray-600 ${c.ratio === '9x16' ? 'aspect-[9/16]' : 'aspect-[4/5]'}`}>
        <Play className="w-8 h-8" />
      </div>
    )}
    <div className="p-3 space-y-2 flex-1">
      <p className="flex flex-wrap gap-1 items-center">
        <span className={chip}>{c.ratio}</span>
        {c.kind && c.kind !== 'video' && <span className={chip}>{KIND_LABELS[c.kind]}</span>}
        <span
          className={`${chip} ${c.status === 'live' ? 'text-emerald-300 border-emerald-900' : c.status === 'failed' ? 'text-red-300 border-red-900' : ''}`}
        >
          {statusOf(c)}
        </span>
        {c.presenter && <span className={chip}>On camera</span>}
      </p>
      <p className="text-sm text-white">{c.script.headline}</p>
      <p className="text-xs text-gray-400 line-clamp-3" title={c.script.primaryText}>
        {c.script.primaryText}
      </p>
      {c.presenter && <p className="text-xs text-gray-400">Creator's take added {ago(c.presenter.addedAt)}</p>}
      {c.actor && !c.presenter && (
        <p className="text-xs text-gray-400">
          {c.status === 'recording' ? 'Voice actor ordered' : 'Read by a voice actor'} {ago(c.actor.orderedAt)}
          {c.actor.price !== undefined ? ` · $${c.actor.price.toFixed(2)}` : ''}
          {c.actor.test ? ' · test order' : ''}
        </p>
      )}
      {c.error && <p className={`text-xs ${c.status === 'rendered' ? 'text-amber-300' : 'text-red-300'}`}>{c.error}</p>}
      <p className="text-[10px] text-gray-600 break-all">{c.name}</p>
    </div>
    {(c.status === 'paused' || c.status === 'rendered') && (
      <div className="flex gap-2 p-3 pt-0">
        <button
          type="button"
          className={`${primary} flex-1 ${c.approvedAt ? GOING : ''}`}
          disabled={!awaitsReview(c)}
          aria-busy={Boolean(c.approvedAt)}
          onClick={() => act(() => adsAPI.activate(c.id), c.meta?.adId ? `${c.name} is live.` : `${c.name} is going into Meta.`)}
        >
          {c.approvedAt ? 'Going into Meta…' : 'Approve'}
        </button>
        <button type="button" className={secondary} onClick={() => act(() => adsAPI.reject(c.id))}>
          Reject
        </button>
      </div>
    )}
    <div className="flex flex-wrap gap-2 p-3 pt-0">
      {c.status === 'recording' && !c.presenter && !c.awaitsTake && (
        <button type="button" className={secondary} onClick={() => act(() => adsAPI.checkActors(), 'Checking Bunny Studio for the read.')}>
          Check now
        </button>
      )}
      {/* A job site video is already the crew's own footage: no creator brief for it. */}
      {c.style?.id !== 'footage' && (
        <button
          type="button"
          className={secondary}
          onClick={() =>
            act(async () => {
              const brief = await adsAPI.creatorBrief(c.id);
              await navigator.clipboard.writeText(brief);
            }, 'On-camera brief copied. Paste it to the creator.')
          }
        >
          Copy on-camera brief
        </button>
      )}
      {takeable(c) && (
        <label className={`${secondary} cursor-pointer`}>
          {c.presenter ? 'Replace on-camera take' : 'Add on-camera take'}
          <input
            type="file"
            accept="video/*"
            className="sr-only"
            aria-label={`On-camera take for ${c.name}`}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              void act(async () => {
                const storageId = await putFile(file, file.type || 'video/mp4');
                await adsAPI.addTake(c.id, storageId, file.name);
              }, 'Take added. It is checked against the script, then drawn with the creator in front of the photos.');
            }}
          />
        </label>
      )}
    </div>
  </li>
);

/** The ads in Meta: spend, clicks, what came through intake, and the fatigue flag. */
const Live: React.FC<{ act: Act }> = ({ act }) => {
  const rows = useAdsLive<LiveAd[]>();
  if (rows === undefined) return <p className="text-sm text-gray-500">Loading…</p>;
  if (rows.length === 0) return <p className="text-sm text-gray-400">Nothing in Meta yet. Approve a creative under This week.</p>;
  return (
    <div className="overflow-x-auto border border-[#2A2A2A] rounded">
      <table className="w-full text-sm" aria-label="Live ads">
        <thead className="text-xs text-gray-500">
          <tr className="text-left">
            <th className="px-3 py-2">Ad</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2 text-right">7-day spend</th>
            <th className="px-3 py-2 text-right">CTR</th>
            <th className="px-3 py-2 text-right">Freq.</th>
            <th className="px-3 py-2 text-right">Meta leads</th>
            <th className="px-3 py-2 text-right">Ours</th>
            <th className="px-3 py-2 text-right" title="Everything spent on this ad since it started">Spent in all</th>
            <th className="px-3 py-2 text-right" title="Spent in all, divided by the leads that reached Intake (Meta's count when none has yet)">Cost per lead</th>
            <th className="px-3 py-2 text-right" title="Leads from this ad with an estimate visit booked or an estimate written, read from the company's own Leads">Estimates</th>
            <th className="px-3 py-2 text-right" title="Spent in all, divided by the estimates booked">Cost per estimate</th>
            <th className="px-3 py-2 text-right" title="Jobs won from this ad and what they sold for: the accepted estimate's total">Jobs</th>
            <th className="px-3 py-2 text-right">Confirmed</th>
            <th className="px-3 py-2 text-right">Sold</th>
            <th className="px-3 py-2 text-right" title="What leads from this ad sold for to other companies">Lead sales</th>
            <th className="px-3 py-2"></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#2A2A2A]">
          {rows.map((r) => (
            <tr key={r.id} data-testid="live-ad">
              <td className="px-3 py-2">
                <p className="text-white">
                  {r.hook ? `${r.hook.familyLabel} · ${scopeLabel(r.hook.scope)}` : 'Hook'} · {r.ratio}
                </p>
                <p className="text-[10px] text-gray-600 break-all">{r.name}</p>
                {r.aiAnimated && <span className="inline-block mt-1 rounded bg-[#2A2340] px-1.5 py-0.5 text-[10px] text-purple-200" data-testid="ai-animated">AI-animated</span>}
              </td>
              <td className="px-3 py-2">
                <span className={chip}>{STATUS_LABELS[r.status]}</span>
                {r.fatigued && <span className={`${chip} ml-1 text-amber-300 border-amber-900`}>fatigued</span>}
                {r.suggestRetire && (
                  <span className={`${chip} ml-1 text-amber-300 border-amber-900`} title={r.suggestRetire}>
                    retire?
                  </span>
                )}
              </td>
              <td className="px-3 py-2 text-right text-gray-300">{r.week ? money(r.week.spendCents) : '—'}</td>
              <td className="px-3 py-2 text-right text-gray-300">{r.week ? pct(r.week.ctr) : '—'}</td>
              <td className="px-3 py-2 text-right text-gray-300">{r.week ? r.week.frequency.toFixed(1) : '—'}</td>
              <td className="px-3 py-2 text-right text-gray-300">{r.week ? r.week.leadsMeta : '—'}</td>
              <td className="px-3 py-2 text-right text-white">{r.intake.leads}</td>
              <td className="px-3 py-2 text-right text-gray-300">{r.total && r.total.days > 0 ? money(r.total.spendCents) : '—'}</td>
              <td className="px-3 py-2 text-right text-white font-medium" data-testid="cost-per-lead">
                {costPerLead(r)}
              </td>
              <td className="px-3 py-2 text-right text-white">{r.intake.estimates ?? 0}</td>
              <td className="px-3 py-2 text-right text-white font-medium" data-testid="cost-per-estimate">
                {costPerEstimate(r)}
              </td>
              <td className="px-3 py-2 text-right text-emerald-300" data-testid="jobs">
                {r.intake.jobs ? `${r.intake.jobs} · ${money(r.intake.jobCents ?? 0)}` : '—'}
              </td>
              <td className="px-3 py-2 text-right text-white">{r.intake.confirmed}</td>
              <td className="px-3 py-2 text-right text-white">{r.intake.sold}</td>
              <td className="px-3 py-2 text-right text-emerald-300">{money(r.intake.revenueCents)}</td>
              <td className="px-3 py-2 text-right">
                {r.status === 'live' && (
                  <button type="button" className={secondary} onClick={() => act(() => adsAPI.retire(r.id), 'Paused in Meta.')}>
                    Retire
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** Whether a creator's take can still be added: a video ad not yet in Meta and not being drawn right now. */
const takeable = (c: AdCreative) =>
  c.kind !== 'image' && c.style?.id !== 'footage' && !c.meta?.adId && !['rendering', 'live', 'retired', 'rejected'].includes(c.status);


const Library: React.FC<{ act: Act }> = ({ act }) => {
  const trade = useTrade();
  const assets = useAdsLibrary<AdAsset[]>(trade);
  const jobs = useAdJobs<AdJob[]>(trade) ?? [];
  // Photos and clips are kept apart: clips have no jobs and no before or after.
  // Back from connecting Google Drive (or asked for by link): the clips, where its imports show.
  const [view, setView] = useState<'photos' | 'pairs' | 'clips'>(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      return p.get('view') === 'clips' || p.has('drive') ? 'clips' : p.get('view') === 'pairs' ? 'pairs' : 'photos';
    } catch {
      return 'photos';
    }
  });
  // The file open in its window (read fresh from the live list, so a change shows at once), and the upload window.
  const [openId, setOpenId] = useState<string | null>(null);
  // The before and after open side by side, by its pair key.
  const [openPair, setOpenPair] = useState<string | null>(null);
  // "Add its after" (or its before): the photo whose other half is being found.
  const [finding, setFinding] = useState<string | null>(null);
  // The upload window: for the library, or straight into one job's box.
  const [adding, setAdding] = useState<{ jobId?: string } | null>(null);
  // "New job": name it, then its photos go straight in.
  const [naming, setNaming] = useState(false);
  // "Select": tap several photos, then one job tag puts them all in that job.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const stopSelecting = () => {
    setSelecting(false);
    setPicked([]);
  };
  // The dotted tile at the end of a grid: the files picked go straight in, into that job when it is a job's box.
  // No tags: Claude looks at each one and tags it.
  // What is being sent right now, shown as a bar: a clip can take minutes on a phone's connection.
  const [sending, setSending] = useState<Sending | null>(null);
  // Closing or reloading the page while a file is still on its way would stop it: the browser asks first.
  useEffect(() => {
    if (!sending) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [sending !== null]);
  const send = async (files: File[], tags: string[], jobId?: string) => {
    // A photo too big is said before anything goes; a clip is made smaller first, then checked (uploadAsset).
    const big = files.filter((f) => !isVideo(f)).map(tooBig).find(Boolean);
    if (big) throw new Error(big);
    // Each file on its own: one that fails doesn't stop the rest, and the end says which didn't go. While one is
    // being sent the next is made ready (made smaller, its still), so the device and the connection both keep busy.
    const failed: string[] = [];
    const why = (err: unknown) => (err instanceof Error ? err.message : 'it failed');
    type Ready = { ok: true; p: PreparedAsset } | { ok: false; error: string };
    const prepare = (n: number): Promise<Ready> => {
      const f = files[n];
      return prepareAsset(f, (x) =>
        setSending((s) => {
          const base: Sending = s ?? { name: f.name, at: n + 1, of: files.length, pct: 0, step: 'shrinking' };
          // The one being sent leads the bar; the one being made ready shows under it.
          return base.at === n + 1 && base.step === 'shrinking'
            ? { ...base, pct: Math.round(x * 100) }
            : { ...base, next: { name: f.name, at: n + 1, pct: Math.round(x * 100) } };
        }),
      ).then(
        (p): Ready => ({ ok: true, p }),
        (err): Ready => ({ ok: false, error: why(err) }),
      );
    };
    try {
      setSending({ name: files[0].name, at: 1, of: files.length, pct: 0, step: isVideo(files[0]) ? 'shrinking' : 'sending' });
      let ready = files.length ? prepare(0) : null;
      for (const [n, f] of files.entries()) {
        const got = await ready!;
        // The next one starts getting ready now, while this one is sent.
        ready = n + 1 < files.length ? prepare(n + 1) : null;
        if (!got.ok) {
          failed.push(`${f.name}: ${got.error}`);
          continue;
        }
        setSending((s) => ({ name: f.name, at: n + 1, of: files.length, pct: 0, step: 'sending', next: s?.next?.at === n + 2 ? s.next : undefined }));
        try {
          await sendPreparedAsset(got.p, { tags, trade, job: jobId && !isVideo(f) ? { jobId } : undefined }, (x) =>
            setSending((s) => (s ? { ...s, pct: Math.round(x * 100) } : s)),
          );
        } catch (err) {
          failed.push(`${f.name}: ${why(err)}`);
        }
        // The next one, if it's still being made ready, leads the bar now.
        setSending((s) =>
          n + 1 < files.length
            ? s?.next
              ? { name: s.next.name, at: s.next.at, of: files.length, pct: s.next.pct, step: 'shrinking' }
              : { name: files[n + 1].name, at: n + 2, of: files.length, pct: 0, step: isVideo(files[n + 1]) ? 'shrinking' : 'sending' }
            : s,
        );
      }
    } finally {
      setSending(null);
    }
    if (failed.length)
      throw new Error(
        `${files.length - failed.length} of ${files.length} uploaded. ${failed.length === 1 ? "This one didn't" : "These didn't"}, try ${failed.length === 1 ? 'it' : 'them'} again: ${failed.join(' · ')}`,
      );
  };
  const addHere = (files: File[], jobId?: string) =>
    act(
      () => send(files, [], jobId),
      `✓ ${files.length === 1 ? 'Sent' : `All ${files.length} sent`}. You can leave this page: Claude tags ${files.length === 1 ? 'it' : 'them'} in the background.`,
    );
  const toJob = (job: { jobId?: string; name?: string }, label: string) =>
    act(async () => {
      await adsAPI.groupIntoJob(picked, job, trade);
      stopSelecting();
    }, `${picked.length} photo${picked.length === 1 ? '' : 's'} tagged ${label}.`);
  const photos = (assets ?? []).filter((a) => a.kind === 'photo');
  const clips = (assets ?? []).filter((a) => a.kind === 'video');
  const open = (assets ?? []).find((a) => a.id === openId);
  const loose = photos.filter((a) => !a.jobId || !jobs.some((j) => j.id === a.jobId));
  const pairs = pairsOf(photos);
  const shownPair = pairs.find((p) => p.key === openPair);
  // A photo that already holds both (a side by side made elsewhere) is its own before and after.
  const joined = photos.filter((a) => a.tags.includes('before') && a.tags.includes('after'));
  const paired = new Set(pairs.flatMap((p) => [p.before.id, p.after.id]));
  const needsAfter = photos.filter((a) => a.tags.includes('before') && !a.tags.includes('after') && !paired.has(a.id));
  const loneAfters = photos.filter((a) => a.tags.includes('after') && !a.tags.includes('before') && !paired.has(a.id));
  // The photos in groups: by type of work (a photo of two shows under its first; those with none last), or by project
  // (each project, then those in none). In each group the finished photos come first, its befores after them.
  const [groupBy, setGroupBy] = useState<'job' | 'work'>('work');
  // One group alone ("See all", or its chip), or every group with its first rows.
  const [only, setOnly] = useState<string | null>(null);
  const beforeOnly = (a: AdAsset) => a.tags.includes('before') && !a.tags.includes('after');
  const settle = (list: AdAsset[]) => [...list.filter((a) => !beforeOnly(a)), ...list.filter(beforeOnly)];
  const firstWork = (a: AdAsset) => a.tags.find((t) => worksFor(trade).includes(t));
  type Group = { key: string; title: string; list: AdAsset[]; job?: AdJob };
  const groups: Group[] = (
    groupBy === 'work'
      ? [
          ...worksFor(trade).map((w) => ({ key: w, title: workLabel(trade, w), list: settle(photos.filter((a) => firstWork(a) === w)) })),
          { key: 'none', title: 'No type of work yet', list: photos.filter((a) => !firstWork(a)) },
        ]
      : [
          ...jobs.map((j) => ({ key: j.id, title: j.name, list: settle(photos.filter((a) => a.jobId === j.id)), job: j })),
          { key: 'loose', title: 'Not in a project', list: settle(loose) },
        ]
  ).filter((g) => g.list.length > 0 || (g.job && !selecting));
  const shown = only ? groups.filter((g) => g.key === only) : groups;
  // The files in the order the page shows them, so an open one can flip to the one beside it.
  const order = (view === 'clips' ? clips : view === 'pairs' ? [...joined, ...needsAfter, ...(selecting ? loneAfters : [])] : shown.flatMap((g) => g.list)).map((a) => a.id);
  const at = openId ? order.indexOf(openId) : -1;
  // Files uploaded before thumbnails were made get one here, quietly, one at a time; each is tried once a visit.
  const tried = useRef(new Set<string>());
  useEffect(() => {
    const todo = (assets ?? []).filter((a) => !a.thumbUrl && !tried.current.has(a.id) && (a.posterUrl || (a.kind === 'photo' && a.url)));
    if (todo.length === 0) return;
    let stop = false;
    void (async () => {
      for (const a of todo) {
        if (stop) return;
        tried.current.add(a.id);
        await backfillThumb(a.id, (a.posterUrl ?? a.url)!);
      }
    })();
    return () => {
      stop = true;
    };
  }, [assets]);
  // In a job's box the job is its heading, so the card doesn't repeat it.
  const tile = (a: AdAsset, inBox = false) => (
    <AssetTile
      key={a.id}
      a={a}
      jobs={inBox ? [] : jobs}
      onOpen={() => setOpenId(a.id)}
      act={act}
      pick={
        selecting
          ? { on: picked.includes(a.id), toggle: () => setPicked((cur) => (cur.includes(a.id) ? cur.filter((x) => x !== a.id) : [...cur, a.id])) }
          : undefined
      }
    />
  );
  return (
    <div className={`space-y-4 ${selecting ? 'pb-40' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl bg-[#151515] border border-[#2A2A2A] p-1" role="group" aria-label="Show">
          {(
            [
              ['photos', `Photos ${photos.length}`],
              ['pairs', `Before & after ${pairs.length + joined.length}`],
              ['clips', `Clips ${clips.length}`],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => {
                setView(v);
                stopSelecting();
              }}
              className={`px-3.5 min-h-[36px] rounded-lg text-sm ${view === v ? 'bg-[#2a2a2a] text-white font-medium' : 'text-gray-300'}`}
            >
              {label.replace(/ \d+$/, '')} <span className="text-gray-500">{label.match(/\d+$/)?.[0]}</span>
            </button>
          ))}
        </div>
        {view === 'photos' && (
          <label className="inline-flex items-center gap-2 rounded-lg bg-[#151515] border border-[#2A2A2A] pl-3 pr-1 min-h-[40px] text-sm">
            <ListFilter className="w-4 h-4 text-gray-400" aria-hidden="true" />
            <span className="text-gray-400">Group by</span>
            <select
              aria-label="Group photos"
              value={groupBy}
              onChange={(e) => {
                setGroupBy(e.target.value as 'job' | 'work');
                setOnly(null);
              }}
              className="bg-transparent text-white pr-1 min-h-[36px] outline-none"
            >
              <option value="work">Type of work</option>
              <option value="job">Project</option>
            </select>
          </label>
        )}
        <div className="ml-auto flex items-center gap-2">
          {view !== 'clips' && photos.length > 0 && (
            <button type="button" className="px-3 min-h-[40px] rounded-lg text-[15px] text-[#e2b350] [@media(hover:hover)]:hover:text-[#f0c76a]" aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
              {selecting ? 'Cancel' : 'Select'}
            </button>
          )}
          {view === 'photos' && !selecting && (
            <button type="button" className="px-3 min-h-[40px] rounded-lg text-[15px] text-[#e2b350] [@media(hover:hover)]:hover:text-[#f0c76a]" onClick={() => setNaming(true)}>
              New project
            </button>
          )}
          <button
            type="button"
            aria-label="Add photos or clips"
            className="inline-flex items-center gap-1.5 rounded-full bg-[#e2b350] px-4 min-h-[40px] text-[15px] font-semibold text-black [@media(hover:hover)]:hover:bg-[#f0c76a]"
            onClick={() => setAdding({})}
          >
            <Plus className="w-4 h-4" /> Add
          </button>
        </div>
      </div>
      {sending && <SendingBar s={sending} />}
      {selecting && (
        <p className="text-xs text-gray-500">
          {view === 'pairs' ? 'Pick a before and its after, then tap Pair these two.' : 'Tap the photos from one project, then tap the project below. Or pick two to pair them as a before and after.'}
        </p>
      )}
      {assets === undefined ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : view === 'pairs' ? (
        <div className="space-y-5" aria-label="Before & after">
          {pairs.length + joined.length === 0 ? (
            <p className="text-sm text-gray-500">No befores and afters yet. Claude pairs them as photos come in. You can also pick two in Select.</p>
          ) : (
            !selecting && (
              <ul className={grid} aria-label="Pairs">
                {pairs.map((p) => (
                  <PairTile key={p.key} p={p} onOpen={() => setOpenPair(p.key)} />
                ))}
                {joined.map((a) => (
                  <PairTile key={a.id} p={{ key: a.id, before: a }} onOpen={() => setOpenId(a.id)} />
                ))}
              </ul>
            )
          )}
          {needsAfter.length > 0 && (
            <section className="space-y-2" aria-label="Befores with no after yet">
              <h3 className="text-sm font-semibold text-gray-300">
                Befores with no after yet <span className="text-gray-500 font-normal">{needsAfter.length}</span>
              </h3>
              <p className="text-xs text-gray-500">Shoot these spots when the project's done, or pick one with its after in Select to pair them.</p>
              <ul className={grid}>
                {needsAfter.map((a) => (
                  <li key={a.id} className="flex flex-col gap-1.5">
                    <ul>{tile(a)}</ul>
                    {!selecting && (
                      <button
                        type="button"
                        aria-label={`Add the after for ${a.fileName}`}
                        onClick={() => setFinding(a.id)}
                        className="min-h-[40px] rounded-lg border border-[#c9a24a]/70 text-[#e2c578] text-sm [@media(hover:hover)]:hover:bg-[#c9a24a]/10"
                      >
                        + Add its after
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {selecting && loneAfters.length > 0 && (
            <section className="space-y-2" aria-label="Afters with no before">
              <h3 className="text-sm font-semibold text-gray-300">
                Afters with no before <span className="text-gray-500 font-normal">{loneAfters.length}</span>
              </h3>
              <ul className={grid}>{loneAfters.map((a) => tile(a))}</ul>
            </section>
          )}
        </div>
      ) : view === 'photos' ? (
        <div className="space-y-8" aria-label="Library">
          {/* A chip per group, wrapping (never a scrolling row): tap one to see that group alone. */}
          {groups.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Groups">
              {[{ key: '', title: 'All' }, ...groups].map((g) => {
                const on = (only ?? '') === g.key;
                return (
                  <button
                    key={g.key || 'all'}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setOnly(g.key || null)}
                    className={`px-4 min-h-[40px] rounded-full text-[15px] border ${on ? 'bg-white text-black border-white font-medium' : 'border-[#3a3a3a] text-gray-200 [@media(hover:hover)]:hover:border-gray-500'}`}
                  >
                    {g.title}
                  </button>
                );
              })}
            </div>
          )}
          {shown.map((g) => {
            const finished = g.list.filter((a) => !beforeOnly(a));
            const befores = g.list.filter(beforeOnly);
            // Every group shows its first two rows; "See all" (or its chip) shows the rest, its befores apart.
            const preview = only ? finished : g.list.slice(0, PREVIEW);
            const body = (
              <>
                {(preview.length > 0 || (g.job && !selecting)) && (
                  <ul className={grid}>
                    {g.job && !selecting && <AddTile label={`Add photos to ${g.title}`} photos onFiles={(files) => addHere(files, g.job!.id)} />}
                    {preview.map((a) => tile(a, !!g.job))}
                  </ul>
                )}
                {only && befores.length > 0 && (
                  <div className="space-y-2 pt-2" aria-label={`${g.title} befores`}>
                    <p className="text-sm text-gray-400">
                      Befores <span className="text-gray-600">{befores.length}</span> · used in ads only beside their after
                    </p>
                    <ul className={grid}>{befores.map((a) => tile(a, !!g.job))}</ul>
                  </div>
                )}
              </>
            );
            const head = (
              <div className="flex items-baseline gap-3">
                <h3 className="text-2xl font-semibold text-white">
                  {g.title} <span className="text-lg font-normal text-gray-500">{finished.length}</span>
                </h3>
                {!only && g.list.length > PREVIEW && (
                  <button type="button" aria-label={`See all ${g.title}`} className="ml-auto inline-flex items-center gap-0.5 text-[15px] text-[#e2b350]" onClick={() => setOnly(g.key)}>
                    See all <ChevronRight className="w-4 h-4" />
                  </button>
                )}
                {only && (
                  <button type="button" className="ml-auto inline-flex items-center gap-0.5 text-[15px] text-[#e2b350]" onClick={() => setOnly(null)}>
                    <ChevronLeft className="w-4 h-4" /> All groups
                  </button>
                )}
              </div>
            );
            return g.job ? (
              <JobGroup key={g.key} job={g.job} assets={g.list} act={act} head={head}>
                {body}
              </JobGroup>
            ) : (
              <section key={g.key} className="space-y-3" aria-label={g.title}>
                {head}
                {body}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="space-y-4">
        <DriveFolder act={act} />
        <ul className={grid} aria-label="Clips">
          <AddTile label="Add clips" onFiles={(files) => addHere(files)} />
          {clips.map((a) => tile(a))}
        </ul>
        </div>
      )}
      {selecting && (
        // Held at the bottom of the screen while photos are picked.
        <div className="fixed inset-x-3 bottom-3 z-40 mx-auto max-w-3xl rounded-lg border border-[#7c5cc4] bg-[#16121f]/95 p-3 shadow-2xl space-y-2" aria-label="Tag picked photos">
          <p className="text-sm text-white">
            {picked.length === 0 ? 'Tap photos to pick them.' : `${picked.length} photo${picked.length === 1 ? '' : 's'} picked. Tap the project they belong to:`}
          </p>
          {picked.length === 2 && (
            <button
              type="button"
              className={`${secondary} w-full justify-center`}
              onClick={() =>
                act(async () => {
                  await adsAPI.pairPhotos(picked);
                  stopSelecting();
                }, 'Paired as a before and after. Claude won’t change it.')
              }
            >
              Pair these two as a before and after
            </button>
          )}
          {picked.length > 0 && (
            <JobPicker
              jobs={jobs}
              where="the picked photos"
              open
              onPick={(jobId) => jobId && toJob({ jobId }, jobs.find((j) => j.id === jobId)?.name ?? 'with the project')}
              onNew={(name) => toJob({ name }, name)}
            />
          )}
        </div>
      )}
      {open && (
        <AssetEditor
          a={open}
          jobs={jobs}
          act={act}
          partner={open.pairKey ? (assets ?? []).find((x) => x.id !== open.id && x.pairKey === open.pairKey) : undefined}
          onFindPartner={
            open.kind === 'photo' && !paired.has(open.id) && open.tags.includes('before') !== open.tags.includes('after') ? () => setFinding(open.id) : undefined
          }
          onOpen={setOpenId}
          onClose={() => setOpenId(null)}
          flip={at >= 0 && order.length > 1 ? { at, of: order.length, prev: at > 0 ? order[at - 1] : undefined, next: at < order.length - 1 ? order[at + 1] : undefined } : undefined}
          strip={at >= 0 ? order.slice(Math.max(0, at - 5), at + 6).flatMap((id) => (assets ?? []).filter((x) => x.id === id)) : undefined}
        />
      )}
      {finding && photos.some((a) => a.id === finding) && (
        <FindPartner
          a={photos.find((x) => x.id === finding)!}
          photos={photos}
          paired={paired}
          act={act}
          onClose={() => setFinding(null)}
        />
      )}
      {shownPair && (
        <PairView
          p={shownPair}
          act={act}
          onClose={() => setOpenPair(null)}
          onOpen={(id) => {
            setOpenPair(null);
            setOpenId(id);
          }}
        />
      )}
      {adding && <AddFiles jobs={jobs} act={act} startJob={adding.jobId} onClose={() => setAdding(null)} send={send} sending={sending} />}
      {naming && (
        <NewJob
          act={act}
          onClose={() => setNaming(false)}
          onMade={() => {
            // Its box shows at once, with the dotted tile to add its photos.
            setNaming(false);
            setView('photos');
          }}
        />
      )}
    </div>
  );
};

const grid = 'grid gap-1.5 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5';
/** How many photos a group shows before "See all": two rows of the widest grid. */
const PREVIEW = 10;

/** The last tile of a grid: a dotted box the size of the others. Tapping it picks files that go straight in. */
const AddTile: React.FC<{ label: string; photos?: boolean; onFiles: (files: File[]) => Promise<unknown> }> = ({ label, photos, onFiles }) => {
  const [busy, setBusy] = useState(false);
  return (
    <li data-testid="add-tile">
      <label
        className={`flex flex-col items-center justify-center gap-2 aspect-square w-full rounded border-2 border-dashed border-[#3a3a3a] text-gray-400 cursor-pointer [@media(hover:hover)]:hover:border-[#336699] [@media(hover:hover)]:hover:text-white ${busy ? 'opacity-60' : ''}`}
      >
        <Upload className="w-6 h-6" aria-hidden="true" />
        <span className="text-sm">{busy ? 'Adding…' : photos ? '+ Add photos' : '+ Add clips'}</span>
        <input
          type="file"
          accept={photos ? 'image/*' : 'video/*'}
          multiple
          className="sr-only"
          aria-label={label}
          disabled={busy}
          onChange={async (e) => {
            const input = e.target;
            const files = Array.from(input.files ?? []);
            if (files.length === 0) return;
            setBusy(true);
            await onFiles(files);
            setBusy(false);
            input.value = '';
          }}
        />
      </label>
    </li>
  );
};

/** The picture of a library file: its still, else the photo, else the clip's first frame. */
/**
 * A card's picture: the small copy where there is one, loaded only as it scrolls near, on a soft grey box that it
 * fades in over, so there is never a blank pause.
 */
type Pair = { key: string; before: AdAsset; after: AdAsset; byPerson: boolean };

/** The library's pairs: two photos sharing a key, one the before and one the after; newest first. */
function pairsOf(photos: AdAsset[]): Pair[] {
  const byKey = new Map<string, AdAsset[]>();
  for (const a of photos) if (a.pairKey) byKey.set(a.pairKey, [...(byKey.get(a.pairKey) ?? []), a]);
  const stage = (a: AdAsset, s: string) => a.tags.includes(s) && !a.tags.includes(s === 'before' ? 'after' : 'before');
  const out: Pair[] = [];
  for (const [key, list] of byKey) {
    const before = list.find((a) => stage(a, 'before'));
    const after = list.find((a) => stage(a, 'after'));
    if (list.length === 2 && before && after) out.push({ key, before, after, byPerson: list.some((a) => a.pairSetBy === 'person') });
  }
  return out.sort((x, y) => (y.after.createdAt ?? '').localeCompare(x.after.createdAt ?? ''));
}

const srcOf = (a: AdAsset, big = false) => (big ? (a.posterUrl ?? a.url ?? a.thumbUrl) : (a.thumbUrl ?? a.posterUrl ?? a.url));

/** A before and its after as one square, split down the middle; or one photo that holds both. */
const PairTile: React.FC<{ p: { key: string; before: AdAsset; after?: AdAsset; byPerson?: boolean }; onOpen: () => void }> = ({ p, onOpen }) => {
  const trade = useTrade();
  const work = [...p.before.tags, ...(p.after?.tags ?? [])].find((t) => worksFor(trade).includes(t));
  const tag = 'absolute bottom-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white';
  return (
    <li className="border border-[#2A2A2A] rounded bg-[#121212] overflow-hidden" data-testid="pair">
      <button type="button" onClick={onOpen} aria-label={`Open the before and after: ${p.before.fileName}`} className="block w-full text-left">
        <div className={`relative aspect-square bg-[#1d1d1d] ${p.after ? 'grid grid-cols-2' : ''}`}>
          {(p.after ? [p.before, p.after] : [p.before]).map((a) => (
            <img key={a.id} src={srcOf(a)} alt={a.fileName} loading="lazy" decoding="async" className="w-full h-full object-cover" />
          ))}
          {p.after ? (
            <>
              <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-0.5 -ml-px bg-white/80" />
              <span className={`${tag} left-1.5`}>Before</span>
              <span className={`${tag} right-1.5`}>After</span>
            </>
          ) : (
            <span className={`${tag} left-1.5`}>Before and after in one</span>
          )}
        </div>
        <div className="p-2 text-[11px] text-gray-400 min-h-[2.25rem] flex items-center gap-1">
          {work && <span className="text-amber-200">{workLabel(trade, work)}</span>}
          {work && p.after && <span aria-hidden="true">·</span>}
          {p.after && <span>{p.byPerson ? 'Paired by you' : 'Paired by Claude'}</span>}
        </div>
      </button>
    </li>
  );
};

/** A pair side by side: the before, its after, and the two fixes (swap them, or they're not a pair). */
const PairView: React.FC<{ p: Pair; act: Act; onClose: () => void; onOpen: (id: string) => void }> = ({ p, act, onClose, onOpen }) => (
  <Dialog title="Before and after" onClose={onClose} wide>
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        {(
          [
            ['Before', p.before],
            ['After', p.after],
          ] as const
        ).map(([label, a]) => (
          <figure key={a.id} className="space-y-1">
            <button type="button" onClick={() => onOpen(a.id)} aria-label={`Open the ${label.toLowerCase()}: ${a.fileName}`} className="block w-full">
              <img src={srcOf(a, true)} alt={a.fileName} className="w-full h-[min(55dvh,420px)] object-contain bg-black rounded" />
            </button>
            <figcaption className="text-sm text-gray-300">{label}</figcaption>
          </figure>
        ))}
      </div>
      <p className="text-xs text-gray-500">
        {p.byPerson ? 'You paired these.' : 'Claude paired these as the same spot, before and after.'} Ads show them together.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} onClick={() => act(() => adsAPI.swapPair(p.before.id), 'Swapped: the before is now the after.')}>
          Swap before and after
        </button>
        <button
          type="button"
          className="px-3 min-h-[40px] rounded-lg text-sm text-red-300 border border-red-400/30 [@media(hover:hover)]:hover:bg-red-500/10"
          onClick={() =>
            act(async () => {
              await adsAPI.splitPair(p.before.id);
              onClose();
            }, 'Split. Claude won’t pair these two again.')
          }
        >
          Not a pair
        </button>
      </div>
    </div>
  </Dialog>
);

/**
 * "Add its after" (or "Add its before"): the other half of a photo, uploaded now or picked from the library, and
 * paired with it at once. The likeliest first: the same job, then the same type of work, then the nearest in time.
 */
const FindPartner: React.FC<{ a: AdAsset; photos: AdAsset[]; paired: Set<string>; act: Act; onClose: () => void }> = ({ a, photos, paired, act, onClose }) => {
  const trade = useTrade();
  const want: 'before' | 'after' = a.tags.includes('before') ? 'after' : 'before';
  const work = a.tags.find((t) => worksFor(trade).includes(t));
  const [all, setAll] = useState(false);
  const [sendingPct, setSendingPct] = useState<number | null>(null);
  const when = (x: AdAsset) => Date.parse(x.createdAt ?? '') || 0;
  const score = (x: AdAsset) => [a.jobId && x.jobId === a.jobId ? 0 : 1, work && x.tags.includes(work) ? 0 : 1, Math.abs(when(x) - when(a))];
  const options = photos
    .filter((x) => x.id !== a.id && !paired.has(x.id) && x.tags.includes(want) && !x.tags.includes(want === 'after' ? 'before' : 'after'))
    .sort((x, y) => {
      const [p, q] = [score(x), score(y)];
      return p[0] - q[0] || p[1] - q[1] || p[2] - q[2];
    });
  const shown = all ? options : options.slice(0, 12);
  const pairWith = (id: string) =>
    act(async () => {
      await adsAPI.pairPhotos(want === 'after' ? [a.id, id] : [id, a.id]);
      onClose();
    }, `Paired: shown together as a before and after.`);
  const upload = (file: File) =>
    act(async () => {
      const big = tooBig(file);
      if (big) throw new Error(big);
      setSendingPct(0);
      try {
        const ready = await prepareAsset(file);
        const id = await sendPreparedAsset(
          ready,
          { tags: [...(work ? [work] : []), want], trade, job: a.jobId ? { jobId: a.jobId } : undefined },
          (x) => setSendingPct(Math.round(x * 100)),
        );
        await adsAPI.pairPhotos(want === 'after' ? [a.id, id] : [id, a.id]);
      } finally {
        setSendingPct(null);
      }
      onClose();
    }, `Uploaded and paired: shown together as a before and after.`);
  return (
    <Dialog title={`Add its ${want}`} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <img src={a.thumbUrl ?? a.posterUrl ?? a.url} alt={a.fileName} className="w-20 h-20 rounded object-cover bg-[#1d1d1d] flex-none" />
          <p className="text-sm text-gray-400">
            The {want === 'after' ? 'before' : 'after'}
            {work ? ` · ${workLabel(trade, work)}` : ''}. Upload its {want}, or pick it below.
          </p>
        </div>
        <label className={`${primary} w-full justify-center cursor-pointer ${sendingPct !== null ? 'opacity-60 pointer-events-none' : ''}`}>
          <Upload className="w-4 h-4" /> {sendingPct !== null ? `Sending… ${sendingPct}%` : `Upload the ${want}`}
          <input
            type="file"
            accept="image/*"
            aria-label={`Upload the ${want}`}
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void upload(f);
            }}
          />
        </label>
        {options.length === 0 ? (
          <p className="text-sm text-gray-500">No {want}s without a {want === 'after' ? 'before' : 'after'} in the library yet.</p>
        ) : (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-300">Or pick it from the library</h3>
            <ul className="grid gap-2 grid-cols-3 sm:grid-cols-4" aria-label={`${want}s to pick`}>
              {shown.map((x) => (
                <li key={x.id}>
                  <button type="button" aria-label={`Pair with ${x.fileName}`} onClick={() => pairWith(x.id)} className="block w-full rounded overflow-hidden border border-[#2A2A2A] [@media(hover:hover)]:hover:border-[#c9a24a]">
                    <img src={x.thumbUrl ?? x.posterUrl ?? x.url} alt={x.fileName} loading="lazy" className="w-full aspect-square object-cover bg-[#1d1d1d]" />
                  </button>
                </li>
              ))}
            </ul>
            {!all && options.length > shown.length && (
              <button type="button" className="text-sm text-[#e2c578] min-h-[40px]" onClick={() => setAll(true)}>
                Show all {options.length}
              </button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
};

const Thumb: React.FC<{ a: AdAsset }> = ({ a }) => {
  const src = a.thumbUrl ?? a.posterUrl ?? (a.kind === 'photo' ? a.url : undefined);
  const [loaded, setLoaded] = useState(false);
  if (!src) return <Picture a={a} className="w-full aspect-square object-cover" />;
  return (
    <div className={`w-full aspect-square bg-[#1d1d1d] ${loaded ? '' : 'animate-pulse'}`}>
      <img
        src={src}
        alt={a.fileName}
        loading="lazy"
        decoding="async"
        onLoad={() => setLoaded(true)}
        className={`w-full h-full object-cover transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
      />
    </div>
  );
};

/**
 * A photo opened on its own: its small copy at once, softened, then the full picture in its place once it has
 * loaded, so the window never opens on an empty box.
 */
const Progressive: React.FC<{ small?: string; full: string; alt: string; className: string; box?: string }> = ({
  small,
  full,
  alt,
  className,
  box = 'relative w-full h-full flex items-center justify-center',
}) => {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(false), [full]);
  return (
    <div className={box} data-testid="progressive" data-ready={ready ? 'yes' : 'no'}>
      {small && !ready && <img src={small} alt="" aria-hidden="true" className={`${className} blur-sm`} />}
      <img
        src={full}
        alt={alt}
        onLoad={() => setReady(true)}
        className={`${className} transition-opacity duration-300 ${ready || !small ? 'opacity-100' : 'opacity-0 absolute inset-0 m-auto'}`}
      />
    </div>
  );
};

const Picture: React.FC<{ a: AdAsset; className: string; play?: boolean }> = ({ a, className, play }) =>
  a.kind === 'photo' && play && a.url ? (
    <Progressive key={a.id} small={a.thumbUrl} full={a.url} alt={a.fileName} className={className} />
  ) : a.kind === 'video' && play && a.url ? (
    <video src={a.url} controls playsInline poster={a.posterUrl} className={`${className} bg-black`} />
  ) : a.posterUrl ? (
    <img src={a.posterUrl} alt={a.fileName} className={className} />
  ) : a.kind === 'video' ? (
    a.url ? (
      // "#t=0.1" asks the browser to show a frame; iPhones and iPads show black without it.
      <video src={`${a.url}#t=0.1`} muted playsInline preload="metadata" className={`${className} bg-black`} />
    ) : (
      <div className={`${className} bg-black`} />
    )
  ) : a.url ? (
    <img src={a.url} alt={a.fileName} className={className} />
  ) : (
    <div className={`${className} bg-black`} />
  );

/** A file in the grid: its picture and what it is tagged, nothing to fill in. Tapping it opens it. */
const AssetTile: React.FC<{ a: AdAsset; jobs: AdJob[]; onOpen: () => void; act: Act; pick?: { on: boolean; toggle: () => void } }> = ({
  a,
  jobs,
  onOpen,
  act,
  pick,
}) => {
  const trade = useTrade();
  const job = jobs.find((j) => j.id === a.jobId);
  // The picture alone, edge to edge; on it only its stage (not "After": finished is the norm), its project, how many
  // ads it's in, a clip's length, and "No tags yet" while Claude hasn't looked.
  const stage = stageOf(a.tags);
  const stageName = stage === 'both' ? 'Before + after' : stage === 'process' ? 'In progress' : stage === 'before' ? 'Before' : '';
  const chip = 'rounded-full bg-black/70 backdrop-blur-sm px-2.5 py-1 text-[12px] font-medium text-white';
  const pill = `absolute ${chip}`;
  return (
    <li className={`relative ${pick?.on ? 'ring-2 ring-[#e2b350] rounded-md' : ''}`} data-testid="asset">
      <button
        type="button"
        onClick={pick ? pick.toggle : onOpen}
        aria-label={pick ? `Pick ${a.fileName}` : `Open ${a.fileName}`}
        aria-pressed={pick ? pick.on : undefined}
        className="block w-full text-left rounded-md overflow-hidden"
        title={[...a.tags.map((t) => (worksFor(trade).includes(t) ? workLabel(trade, t) : t)), ...(a.items ?? [])].join(' · ')}
      >
        <div className="relative">
          <Thumb a={a} />
          {pick && (
            <span
              aria-hidden="true"
              className={`absolute top-2 right-2 w-7 h-7 rounded-full border-2 flex items-center justify-center text-sm font-bold ${pick.on ? 'bg-[#e2b350] border-[#e2b350] text-black' : 'bg-black/50 border-white text-transparent'}`}
            >
              ✓
            </span>
          )}
          {stageName ? (
            <span className={`${pill} top-2 left-2 inline-flex items-center gap-1.5`} data-testid="stage">
              <span className={`w-1.5 h-1.5 rounded-full ${stage === 'process' ? 'bg-sky-400' : 'bg-[#e2b350]'}`} aria-hidden="true" />
              {stageName}
            </span>
          ) : a.tags.length === 0 ? (
            <span className={`${pill} top-2 left-2 text-amber-200`}>No tags yet</span>
          ) : null}
          {!pick && (a.best || a.uses) ? (
            <span className="absolute top-2 right-2 flex items-center gap-1">
              {a.best && (
                <span className={`${chip} text-[#e2b350] inline-flex items-center`} aria-label="Best shot" data-testid="best">
                  <Star className="w-3.5 h-3.5" fill="currentColor" />
                </span>
              )}
              {a.uses ? <span className={`${chip} text-gray-200`}>in {a.uses} ad{a.uses === 1 ? '' : 's'}</span> : null}
            </span>
          ) : null}
          {(job || a.kind === 'video') && (
            <span className="absolute bottom-2 left-2 right-2 flex items-center gap-1.5">
              {job && <span className={`${chip} min-w-0 truncate`}>{job.name}</span>}
              {a.kind === 'video' && (
                <span className={`${chip} flex-none inline-flex items-center gap-1 ml-auto`}>
                  <Film className="w-3 h-3" /> {a.durationSec ? `${Math.round(a.durationSec)}s` : 'clip'}
                </span>
              )}
            </span>
          )}
        </div>
      </button>
      {a.kind === 'video' && (
        <div className="px-2 pb-2">
          <button
            type="button"
            className={`${secondary} text-xs py-1 w-full`}
            onClick={() =>
              act(
                () => adsAPI.makeFootage(a.id),
                a.animated
                  ? 'Making an AI showcase from this clip: music and a line per scene. It shows under This week once it is written, then drawn.'
                  : 'Making a job site ad from this clip. It shows under This week once it is written, then drawn.',
              )
            }
          >
            {a.animated ? 'Make a showcase ad' : 'Make a job site ad'}
          </button>
        </div>
      )}
    </li>
  );
};

/** Where a photo is in the job, in the owner's words: the before, the work going on, the finish. */
const STAGES: Array<[string, string]> = [
  ['before', 'Before'],
  ['process', 'In progress'],
  ['after', 'After'],
];

/**
 * A photo's stage is one choice: Before, In progress or After. "Both in one" is the one exception, an image that is a
 * before and its after joined (a side-by-side), tagged before and after.
 */
const STAGE_CHOICES: Array<[string, string, string[]]> = [
  ['before', 'Before', ['before']],
  ['process', 'In progress', ['process']],
  ['after', 'After', ['after']],
  ['both', 'Both in one', ['before', 'after']],
];
const stageOf = (tags: string[]) =>
  tags.includes('before') && tags.includes('after') ? 'both' : tags.includes('after') ? 'after' : tags.includes('process') ? 'process' : tags.includes('before') ? 'before' : '';
/** The tags with this stage instead of any other (none when the stage is ''). */
const withStage = (tags: string[], key: string) => [
  ...tags.filter((t) => t !== 'before' && t !== 'process' && t !== 'after'),
  ...(STAGE_CHOICES.find(([k]) => k === key)?.[2] ?? []),
];
const stageChoices = (photo: boolean) => (photo ? STAGE_CHOICES : STAGE_CHOICES.filter(([k]) => k === 'process'));

/**
 * A photo's types of work changed: its scopes (interior, exterior, cabinets) follow from them, so they aren't picked
 * by hand. With no type of work left, the scopes it had stay.
 */
function withWork(tags: string[], works: string[], trade: string): string[] {
  const t = tradeOf(trade);
  const all = worksFor(trade);
  const rest = tags.filter((x) => !all.includes(x));
  if (works.length === 0) return rest;
  const scopes = [...new Set(works.map((w) => t.works![w].scope))];
  return [...works, ...rest.filter((x) => !t.scopes.includes(x)), ...scopes];
}

/**
 * Tags, picked: the type of work as cards, inside and outside apart; where in the job it is (before, in progress,
 * after) as one switch; and whether the crew is in it. Claude's picks carry a dot. A trade with no types of work
 * picks its kinds of job as plain buttons.
 */
const KindTags: React.FC<{ value: string[]; onChange: (tags: string[]) => void; photo: boolean; label: string; marked?: string[] }> = ({
  value,
  onChange,
  photo,
  label,
  marked = [],
}) => {
  const trade = useTrade();
  const works = worksFor(trade);
  const toggle = (t: string) => onChange(value.includes(t) ? value.filter((x) => x !== t) : [...value, t]);
  const dot = (t: string, on: boolean) =>
    marked.includes(t) ? <span className={`w-1.5 h-1.5 rounded-full flex-none ${on ? 'bg-[#b08d3c]' : 'bg-[#c9a24a]'}`} aria-label="Claude's pick" /> : null;
  if (works.length === 0)
    return (
      <div className="flex flex-wrap gap-2" aria-label={label}>
        {[...scopesFor(trade), ...(photo ? ['before', 'after'] : [])].map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={value.includes(t)}
            onClick={() => toggle(t)}
            className={`px-3.5 min-h-[40px] text-sm rounded-lg border ${value.includes(t) ? 'bg-white border-white text-black' : 'border-[#333] text-gray-300'}`}
          >
            {t}
          </button>
        ))}
      </div>
    );
  const picked = works.filter((w) => value.includes(w));
  const pickWork = (w: string) => onChange(withWork(value, picked.includes(w) ? picked.filter((x) => x !== w) : [...picked, w], trade));
  const areas: Array<[string, string[]]> = [
    ['Inside', works.filter((w) => tradeOf(trade).works![w].scope !== 'exterior')],
    ['Outside', works.filter((w) => tradeOf(trade).works![w].scope === 'exterior')],
  ];
  const heading = 'text-[11px] font-medium uppercase tracking-[0.14em] text-gray-500';
  return (
    <div className="space-y-5" aria-label={label}>
      {areas.map(([area, list]) => (
        <div key={area} className="space-y-2">
          <p className={heading}>{area}</p>
          <div className="grid grid-cols-2 gap-2">
            {list.map((w) => {
              const on = picked.includes(w);
              return (
                <button
                  key={w}
                  type="button"
                  aria-pressed={on}
                  onClick={() => pickWork(w)}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-4 min-h-[48px] text-left text-[15px] transition-colors ${
                    on ? 'bg-white border-white text-black font-medium' : 'border-[#2E2E2E] bg-[#151515] text-gray-200 [@media(hover:hover)]:hover:border-[#4a4a4a]'
                  }`}
                >
                  <span className="leading-tight">{workLabel(trade, w)}</span>
                  {dot(w, on)}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <div className="space-y-2">
        <p className={heading}>Stage</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 rounded-lg bg-[#151515] border border-[#2E2E2E] p-1" role="group" aria-label="Stage">
          {stageChoices(photo).map(([t, name]) => {
            const on = stageOf(value) === t;
            return (
              <button
                key={t}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(withStage(value, on ? '' : t))}
                className={`inline-flex items-center justify-center gap-2 min-h-[44px] rounded-md text-[15px] ${on ? 'bg-white text-black font-medium' : 'text-gray-300'}`}
              >
                {name}
                {dot(t, on)}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex items-center justify-between border-t border-[#242424] pt-4">
        <span className="text-[15px] text-gray-200">Crew in the shot</span>
        <button
          type="button"
          role="switch"
          aria-checked={value.includes('crew')}
          aria-pressed={value.includes('crew')}
          aria-label="Crew in the shot"
          onClick={() => toggle('crew')}
          className={`relative w-12 h-7 rounded-full transition-colors ${value.includes('crew') ? 'bg-[#c9a24a]' : 'bg-[#2E2E2E]'}`}
        >
          <span className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-all ${value.includes('crew') ? 'left-6' : 'left-1'}`} />
        </button>
      </div>
    </div>
  );
};

/** One file, opened: the photo fills the screen; one bar under it changes its type of work, stage, crew, job and pair. */
const AssetEditor: React.FC<{
  a: AdAsset;
  jobs: AdJob[];
  act: Act;
  /** The before or after this one is paired with. */
  partner?: AdAsset;
  /** A before (or an after) with no other half: opens "Add its after" (or its before). */
  onFindPartner?: () => void;
  onOpen: (id: string) => void;
  onClose: () => void;
  /** Its place among the files on the page, and the ones either side, to flip to. */
  flip?: { at: number; of: number; prev?: string; next?: string };
  /** The files around it on the page, for the strip of small pictures under the photo. */
  strip?: AdAsset[];
}> = ({ a, jobs, act, partner, onFindPartner, onOpen, onClose, flip, strip }) => {
  // The photo on the left with its stage on it, arrows either side and a strip of the files around it; on the right
  // a panel: Stage, Details (type of work, project, crew), Before & after, then the file and Delete. Every change
  // saves as it's made. The ⓘ button hides the panel, for the photo alone.
  const trade = useTrade();
  const photo = a.kind === 'photo';
  const works = worksFor(trade);
  const claude = a.suggestedTags ?? [];
  const [tags, setTags] = useState(a.tags);
  const [deleting, setDeleting] = useState(false);
  const [mode, setMode] = useState<'read' | 'work' | 'project'>('read');
  const [info, setInfo] = useState(true);
  useEffect(() => {
    setTags(a.tags);
    setDeleting(false);
    setMode('read');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.id, a.tags.join(',')]);
  const saveTags = (next: string[]) => {
    setTags(next);
    void act(() => adsAPI.tagAsset(a.id, next, undefined, a.note));
  };
  const go = (id?: string) => id && onOpen(id);
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key === 'ArrowLeft') goRef.current(flip?.prev);
      if (e.key === 'ArrowRight') goRef.current(flip?.next);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [flip?.prev, flip?.next]);
  const panel = usePanel<HTMLDivElement>(onClose);
  const touch = useRef<number | null>(null);
  const picked = works.filter((w) => tags.includes(w));
  const job = jobs.find((j) => j.id === a.jobId);
  const stages = photo ? STAGES : STAGES.filter(([t]) => t === 'process');
  const stageNames = stages.filter(([t]) => tags.includes(t)).map(([, n]) => n);
  const added = a.createdAt ? new Date(a.createdAt) : null;
  const day = added ? added.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
  const time = added ? added.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
  // The most the photo may take: the screen less the bars (and the panel beside it, or under it on a phone).
  const fit = info
    ? 'max-h-[calc(45dvh-12.5rem)] max-w-[calc(100vw-2rem)] md:max-h-[calc(100dvh-13rem)] md:max-w-[calc(100vw-420px-12rem)]'
    : 'max-h-[calc(100dvh-13rem)] max-w-[calc(100vw-2rem)] sm:max-w-[calc(100vw-12rem)]';
  const title = picked.length ? picked.map((w) => workLabel(trade, w)).join(' + ') : photo ? 'Photo' : 'Clip';
  const head = 'px-6 pt-6 pb-2 text-[13px] tracking-wide uppercase text-gray-400';
  const card = 'mx-4 rounded-xl bg-[#1c1c1e] overflow-hidden';
  const row = 'w-full flex items-center gap-3 px-4 min-h-[52px] text-left text-[16px] text-white border-b border-[#2c2c2e] last:border-b-0';
  const gold = 'text-[#e2b350]';
  const share = async () => {
    const url = a.url ?? a.posterUrl;
    if (!url) return;
    const nav = navigator as Navigator & { share?: (d: { title?: string; url?: string }) => Promise<void> };
    if (nav.share) await nav.share({ title: a.fileName, url }).catch(() => undefined);
    else await act(() => navigator.clipboard.writeText(url), 'Link copied.');
  };
  const listHeader = (name: string) => (
    <div className="flex items-center gap-2 px-4 pt-4 pb-2">
      <button type="button" aria-label="Back" className={`inline-flex items-center gap-0.5 min-h-[40px] pr-2 text-[16px] ${gold}`} onClick={() => setMode('read')}>
        <ChevronLeft className="w-5 h-5" aria-hidden="true" /> Back
      </button>
      <span className="text-[16px] font-medium text-white">{name}</span>
    </div>
  );
  // The other half's slot: its picture (tap to open it), or a dashed "+ Pick before" that finds or uploads it.
  const want: 'before' | 'after' = tags.includes('before') && !tags.includes('after') ? 'after' : 'before';
  const slot = (side: 'before' | 'after') => {
    const mine = side !== want || (!partner && !onFindPartner);
    const pic = mine ? a : partner;
    const label = mine && side === (want === 'after' ? 'before' : 'after') ? `${side === 'before' ? 'Before' : 'After'} · this photo` : side === 'before' ? 'Before' : 'After';
    return (
      <figure className="flex-1 min-w-0 space-y-2 text-center">
        {pic ? (
          <button
            type="button"
            disabled={pic === a}
            onClick={() => onOpen(pic.id)}
            data-testid={pic === a ? undefined : 'pair'}
            aria-label={pic === a ? undefined : `Open its ${side}: ${pic.fileName}`}
            className="block w-full aspect-square rounded-lg overflow-hidden bg-[#2c2c2e]"
          >
            <img src={pic.thumbUrl ?? pic.posterUrl ?? pic.url} alt="" className="w-full h-full object-cover" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onFindPartner}
            className={`w-full aspect-square rounded-lg border-2 border-dashed border-[#48484a] flex flex-col items-center justify-center gap-1 ${gold}`}
          >
            <span className="text-3xl leading-none">+</span>
            <span className="text-[15px] font-medium">Pick {side}</span>
          </button>
        )}
        <figcaption className={`text-[14px] ${mine && pic === a ? 'text-white font-medium' : 'text-gray-400'}`}>{label}</figcaption>
      </figure>
    );
  };
  return createPortal(
    <div
      ref={panel}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={a.fileName}
      className="fixed inset-0 z-[10050] flex flex-col bg-black outline-none"
    >
      <div className="flex-none grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 h-16 bg-[#161618] border-b border-[#2c2c2e]">
        <button type="button" onClick={onClose} aria-label="Close" className={`justify-self-start inline-flex items-center gap-1 min-h-[44px] pr-2 text-[17px] ${gold}`}>
          <ChevronLeft className="w-6 h-6" aria-hidden="true" /> Photos
        </button>
        <div className="text-center min-w-0">
          <p className="text-[17px] font-semibold text-white truncate">{title}</p>
          <p className="text-[13px] text-gray-400" data-testid="flip-place">
            {flip ? `${photo ? 'Photo' : 'Clip'} ${flip.at + 1} of ${flip.of}` : ''}
            {flip && day ? ' · ' : ''}
            {day}
          </p>
        </div>
        <div className="justify-self-end flex items-center gap-1">
          {photo && (
            <button
              type="button"
              aria-label={a.best ? 'Unmark best shot' : 'Mark as a best shot'}
              aria-pressed={!!a.best}
              title="Best shot: ads lead with these"
              className={`${tap} ${gold}`}
              onClick={() => act(() => adsAPI.setBest(a.id, !a.best), a.best ? 'No longer a best shot.' : 'Marked as a best shot: ads will lead with it.')}
            >
              <Star className="w-5 h-5" fill={a.best ? 'currentColor' : 'none'} />
            </button>
          )}
          <button type="button" aria-label="Share" className={`${tap} ${gold}`} onClick={() => void share()}>
            <Upload className="w-5 h-5" />
          </button>
          <button
            type="button"
            aria-label={info ? 'Hide the details' : 'Show the details'}
            aria-pressed={info}
            className={`${tap} rounded-xl ${info ? 'bg-[#3a3020]' : ''} ${gold}`}
            onClick={() => setInfo(!info)}
          >
            <span className="w-6 h-6 rounded-full border-2 border-current flex items-center justify-center text-[13px] font-bold">i</span>
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <div className="flex-1 min-h-0 min-w-0 flex flex-col">
          <div
            className="relative flex-1 min-h-0 flex items-center justify-center px-4 py-3 sm:py-6 sm:px-24"
            onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
            onTouchEnd={(e) => {
              const start = touch.current;
              touch.current = null;
              const end = e.changedTouches[0]?.clientX;
              if (start === null || end === undefined || Math.abs(end - start) < 50) return;
              go(end < start ? flip?.next : flip?.prev);
            }}
          >
            {/* Sized to the screen (not the box, whose height a browser may not know), so a tall photo never pushes
                the arrows off; the stage sits on the photo's own corner. */}
            <div className="relative flex">
              {photo && a.url ? (
                <Progressive key={a.id} small={a.thumbUrl} full={a.url} alt={a.fileName} box="relative flex items-center justify-center" className={`${fit} w-auto h-auto object-contain rounded-xl`} />
              ) : (
                <Picture a={a} play className={`${fit} w-auto h-auto object-contain rounded-xl`} />
              )}
              {stageNames.length > 0 && (
                <span className="absolute top-4 left-4 inline-flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-[13px] font-semibold tracking-wide uppercase text-white">
                  <span className="w-2 h-2 rounded-full bg-[#e2b350]" aria-hidden="true" />
                  {stageNames.join(' + ')}
                </span>
              )}
            </div>
            {flip && (
              <>
                <button
                  type="button"
                  aria-label="Previous"
                  disabled={!flip.prev}
                  className="absolute left-4 top-1/2 -translate-y-1/2 w-14 h-14 rounded-full bg-[#2c2c2e]/90 text-white flex items-center justify-center disabled:opacity-0"
                  onClick={() => go(flip.prev)}
                >
                  <ChevronLeft className="w-6 h-6" />
                </button>
                <button
                  type="button"
                  aria-label="Next"
                  disabled={!flip.next}
                  className="absolute right-4 top-1/2 -translate-y-1/2 w-14 h-14 rounded-full bg-[#2c2c2e]/90 text-white flex items-center justify-center disabled:opacity-0"
                  onClick={() => go(flip.next)}
                >
                  <ChevronRight className="w-6 h-6" />
                </button>
              </>
            )}
          </div>
          {strip && strip.length > 1 && (
            <div className="flex-none px-4 py-3 border-t border-[#2c2c2e] overflow-x-auto" aria-label="Photos around this one">
              <div className="flex gap-1.5 w-max mx-auto">
                {strip.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  aria-label={`Open ${x.fileName}`}
                  aria-current={x.id === a.id}
                  onClick={() => onOpen(x.id)}
                  className={`flex-none w-14 h-[72px] rounded-md overflow-hidden bg-[#2c2c2e] ${x.id === a.id ? 'ring-2 ring-white w-[72px]' : 'opacity-60 hover:opacity-100'}`}
                >
                  <img src={x.thumbUrl ?? x.posterUrl ?? (x.kind === 'photo' ? x.url : undefined)} alt="" loading="lazy" className="w-full h-full object-cover" />
                </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {info && (
          <div className="flex-none md:w-[420px] max-h-[55dvh] md:max-h-none flex flex-col min-h-0 bg-[#161618] border-t md:border-t-0 md:border-l border-[#2c2c2e] overflow-y-auto" aria-label={`Tags for ${a.fileName}`}>
            {mode === 'work' && (
              <div>
                {listHeader('Type of work')}
                <div className={card}>
                  {works.map((w) => (
                    <button
                      key={w}
                      type="button"
                      aria-pressed={picked.includes(w)}
                      className={row}
                      onClick={() => {
                        saveTags(withWork(tags, picked.includes(w) ? picked.filter((x) => x !== w) : [w, ...picked], trade));
                        setMode('read');
                      }}
                    >
                      <span className="flex-1">{workLabel(trade, w)}</span>
                      {picked.includes(w) && <span className={gold}>✓</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {mode === 'project' && photo && (
              <div>
                {listHeader('Project')}
                <div className="px-4" aria-label={`Project of ${a.fileName}`}>
                  <JobPicker
                    jobs={jobs}
                    value={a.jobId}
                    where={a.fileName}
                    open
                    onPick={(jobId) => {
                      void act(() => adsAPI.setAssetJob(a.id, jobId), jobId ? 'Tagged with the project.' : 'Project tag taken off.');
                      setMode('read');
                    }}
                    onNew={(name) =>
                      act(async () => {
                        const jobId = await adsAPI.addJob(name, trade);
                        await adsAPI.setAssetJob(a.id, jobId);
                      }, `Project "${name}" added and this photo tagged with it.`).then(() => setMode('read'))
                    }
                  />
                </div>
              </div>
            )}
            {mode === 'read' && (
              <>
                <p className={head}>Stage</p>
                <div className="mx-4 grid grid-cols-2 gap-1 rounded-xl bg-[#1c1c1e] p-1" role="group" aria-label="Stage">
                  {stageChoices(photo).map(([t, name]) => (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={stageOf(tags) === t}
                      className={`min-h-[48px] rounded-lg text-[16px] whitespace-nowrap ${stageOf(tags) === t ? 'bg-[#636366] text-white font-semibold' : 'text-gray-300'}`}
                      onClick={() => saveTags(withStage(tags, stageOf(tags) === t ? '' : t))}
                    >
                      {name}
                    </button>
                  ))}
                </div>
                <p className={head}>Details</p>
                <div className={card}>
                  {works.length > 0 && (
                    <button type="button" className={row} onClick={() => setMode('work')} aria-label="Change the type of work">
                      <span className="flex-1">Type of work</span>
                      <span className={picked.length ? 'text-gray-400' : gold}>{picked.length ? picked.map((w) => workLabel(trade, w)).join(', ') : 'Assign'}</span>
                      <ChevronRight className="w-4 h-4 text-gray-500" aria-hidden="true" />
                    </button>
                  )}
                  {photo && (
                    <button type="button" className={row} onClick={() => setMode('project')} data-testid="row-job">
                      <span className="flex-1">Project</span>
                      <span className={job ? 'text-gray-400 truncate max-w-[60%]' : gold}>{job ? job.name : 'Assign'}</span>
                      <ChevronRight className="w-4 h-4 text-gray-500" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className={row}
                    aria-pressed={tags.includes('crew')}
                    aria-label="Crew in the shot"
                    onClick={() => saveTags(tags.includes('crew') ? tags.filter((x) => x !== 'crew') : [...tags, 'crew'])}
                  >
                    <span className="flex-1">Crew</span>
                    <span className={tags.includes('crew') ? 'text-gray-400' : gold}>{tags.includes('crew') ? 'In the shot' : 'Assign'}</span>
                    <ChevronRight className="w-4 h-4 text-gray-500" aria-hidden="true" />
                  </button>
                </div>
                {claude.length > 0 && claude.join(',') !== tags.join(',') && (
                  <button type="button" className={`mx-6 mt-2 min-h-[36px] text-left text-[14px] ${gold}`} onClick={() => saveTags(claude)}>
                    Use Claude&apos;s tags
                  </button>
                )}
                {photo && (partner || onFindPartner) && (
                  <>
                    <p className={head}>Before &amp; after</p>
                    <div className={`${card} p-4 space-y-4`}>
                      <div className="flex gap-4">
                        {slot('before')}
                        {slot('after')}
                      </div>
                      <p className="text-[14px] text-gray-400">
                        {partner ? 'Shown together as a before and after in ads.' : `Link ${want === 'after' ? 'an after' : 'a before'} shot to use this pair in ads.`}
                      </p>
                    </div>
                  </>
                )}
                {a.kind === 'video' && !a.posterUrl && a.url && (
                  <button
                    type="button"
                    className={`${secondary} mx-4 mt-4`}
                    onClick={() =>
                      act(async () => {
                        const { still, durationSec } = await stillOfClip(a.url!, true);
                        if (!still) throw new Error("This device couldn't read a frame of the clip. Try it from a computer, or upload it again.");
                        await adsAPI.setPoster(a.id, await putFile(still, 'image/jpeg'), durationSec);
                        const thumb = await thumbOf(still);
                        if (thumb) await adsAPI.setThumb(a.id, await putFile(thumb, 'image/jpeg'));
                      }, 'Still made. Claude is looking at the clip and will suggest its tags.')
                    }
                  >
                    Make its still
                  </button>
                )}
                <div className="mt-auto pt-8 pb-4 space-y-3">
                  <p className="px-6 text-center text-[14px] text-gray-500 truncate">
                    {a.fileName}
                    {added ? ` · Added ${day}, ${time}` : ''}
                  </p>
                  {deleting ? (
                    <div className="mx-4 rounded-xl border border-red-500/40 bg-red-500/10 p-4 space-y-3" role="alertdialog" aria-label={`Delete ${a.fileName}?`}>
                      <p className="text-[15px] text-white">
                        Delete this {photo ? 'photo' : 'clip'} for good?{a.uses ? ` It's been used in ${a.uses} ad${a.uses === 1 ? '' : 's'}.` : ''}
                      </p>
                      <div className="flex gap-2">
                        <button type="button" className="flex-1 min-h-[44px] rounded-lg border border-[#3a3a3a] text-sm text-gray-200" onClick={() => setDeleting(false)}>
                          Keep it
                        </button>
                        <button
                          type="button"
                          className="flex-1 min-h-[44px] rounded-lg bg-red-600 text-sm font-semibold text-white"
                          onClick={() => {
                            // The next file opens in its place, so deleting a run of bad photos stays quick.
                            const after = flip?.next ?? flip?.prev;
                            void act(() => adsAPI.removeAsset(a.id), 'Deleted.').then(() => (after ? onOpen(after) : onClose()));
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-label={`Remove ${a.fileName}`}
                      className="mx-4 w-[calc(100%-2rem)] min-h-[52px] rounded-xl bg-[#1c1c1e] inline-flex items-center justify-center gap-2 text-[17px] text-[#ff6b5e]"
                      onClick={() => setDeleting(true)}
                    >
                      <Trash2 className="w-5 h-5" /> Delete {photo ? 'photo' : 'clip'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
};

/** The upload, in its own window: tags and a job for what comes next, the rest under More, then the files. */
/** "New job": a name, then straight on to its photos. */
const NewJob: React.FC<{ act: Act; onClose: () => void; onMade: (jobId: string) => void }> = ({ act, onClose, onMade }) => {
  const trade = useTrade();
  const [name, setName] = useState('');
  return (
    <Dialog title="New project" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const clean = name.trim();
          if (!clean) return;
          void act(async () => onMade(await adsAPI.addJob(clean, trade)), `Project "${clean}" added.`);
        }}
      >
        <Field label="Project name" hint="Your own name for it, like Smith kitchen. It never shows in an ad.">
          <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Project name" className={input} autoFocus />
        </Field>
        <button type="submit" className={`${primary} w-full`} disabled={!name.trim()}>
          Make the project
        </button>
      </form>
    </Dialog>
  );
};

type DriveStatus = {
  setupMissing: string[];
  connected: { email?: string; folderName: string; found: boolean; lastCheckedAt?: string; error?: string } | null;
  imports: Array<{ id: string; name: string; status: 'waiting' | 'working' | 'done' | 'failed'; error?: string; note?: string; updatedAt: string }>;
};

/** What came back from Google's consent screen, said once. */
const DRIVE_BACK: Record<string, string> = {
  connected: 'Google Drive is connected. Clips shared to the "Ad clips" folder come in here on their own.',
  denied: 'Google Drive wasn’t connected: the permission wasn’t given.',
  no_read: 'Google Drive wasn’t connected: tick the box that lets it see your Drive files, then try again.',
  failed: 'Google Drive couldn’t be connected. Try again.',
};

/**
 * Clips without the page open: shared from the iPad to a Google Drive folder, then brought in by the server
 * (convex/adDrive.ts). Connect it here; what's being brought in, and what couldn't be, shows under it.
 */
const DriveFolder: React.FC<{ act: Act }> = ({ act }) => {
  const trade = useTrade();
  const d = useAdDrive<DriveStatus>(trade);
  const [back] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('drive');
    } catch {
      return null;
    }
  });
  if (!d) return null;
  const busy = d.imports.filter((i) => i.status === 'waiting' || i.status === 'working');
  const failed = d.imports.filter((i) => i.status === 'failed');
  const recent = d.imports.filter((i) => i.status === 'done').slice(0, 3);
  const box = 'rounded-xl border border-[#2A2A2A] bg-[#111] p-4 space-y-3';
  return (
    <section className={box} aria-label="Google Drive folder">
      {back && DRIVE_BACK[back] && <p className={`text-sm ${back === 'connected' ? 'text-emerald-300' : 'text-amber-300'}`}>{DRIVE_BACK[back]}</p>}
      {!d.connected ? (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-[16rem]">
            <p className="text-[15px] font-medium text-white">Upload with the page closed</p>
            <p className="text-sm text-gray-400">
              Share clips from your iPad to a Google Drive folder named <span className="text-gray-200">Ad clips</span>. The Drive app keeps uploading in the
              background, and they come in here on their own: made smaller, tagged by Claude.
            </p>
            {d.setupMissing.length > 0 && <p className="text-xs text-amber-300 mt-1">Not set up on the server yet: {d.setupMissing.join(' and ')}.</p>}
          </div>
          <button
            type="button"
            className={primary}
            disabled={d.setupMissing.length > 0}
            onClick={() =>
              act(async () => {
                window.location.href = await adsAPI.driveConnect(trade);
              })
            }
          >
            Connect Google Drive
          </button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-white font-medium">Google Drive · {d.connected.folderName}</span>
            {d.connected.email && <span className="text-gray-500">{d.connected.email}</span>}
            <span className="text-gray-500" data-testid="drive-checked">
              {d.connected.lastCheckedAt ? `checked ${ago(d.connected.lastCheckedAt)}` : 'checking…'}
            </span>
            <button type="button" className="ml-auto text-sm text-gray-500 hover:text-gray-300" onClick={() => act(() => adsAPI.driveDisconnect(trade), 'Google Drive disconnected.')}>
              Disconnect
            </button>
          </div>
          {d.connected.error && <p className="text-sm text-amber-300">{d.connected.error}</p>}
          {busy.length > 0 && (
            <p className="text-sm text-gray-300" data-testid="drive-busy">
              Bringing in {busy.length} clip{busy.length === 1 ? '' : 's'}: {busy.map((i) => i.name).join(', ')}. They show here once ready.
            </p>
          )}
          {recent.length > 0 && busy.length === 0 && (
            <p className="text-sm text-gray-500">
              Latest from Drive: {recent.map((i) => i.name).join(', ')}
              {recent.some((i) => i.note) ? ' (some without sound: it couldn’t be read)' : ''}.
            </p>
          )}
          {failed.map((i) => (
            <p key={i.id} className="text-sm text-amber-300 flex flex-wrap items-center gap-2" data-testid="drive-failed">
              <span>
                {i.name} couldn’t come in: {i.error}
              </span>
              <button type="button" className="underline text-gray-300" onClick={() => act(() => adsAPI.driveRetry(i.id), 'Trying it again.')}>
                Try again
              </button>
            </p>
          ))}
          {busy.length === 0 && failed.length === 0 && recent.length === 0 && !d.connected.error && (
            <p className="text-sm text-gray-500">Share clips to the {d.connected.folderName} folder in Google Drive; they come in here within about 10 minutes.</p>
          )}
        </>
      )}
    </section>
  );
};

type Sending = {
  name: string;
  at: number;
  of: number;
  pct: number;
  step: 'shrinking' | 'sending';
  /** The next file, being made ready while this one is sent. */
  next?: { name: string; at: number; pct: number };
};

/** A file on its way: which, of how many, and how far along. */
const SendingBar: React.FC<{ s: Sending }> = ({ s }) => (
  <div className="rounded-lg border border-[#2A2A2A] bg-[#141414] px-4 py-3 space-y-2" role="status" data-testid="sending">
    <div className="flex items-center gap-3 text-sm">
      <span className="flex-1 min-w-0 truncate text-gray-200">
        {s.step === 'shrinking' ? 'Making a smaller copy of' : 'Uploading'} {s.name}
        {s.of > 1 ? ` (${s.at} of ${s.of})` : ''}
      </span>
      <span className="font-mono text-gray-400">{s.pct}%</span>
    </div>
    <div className="h-1.5 rounded-full bg-[#2A2A2A] overflow-hidden">
      <div className="h-full bg-[#c9a24a] transition-all" style={{ width: `${s.pct}%` }} />
    </div>
    {s.next && (
      <p className="text-xs text-gray-400" data-testid="sending-next">
        Meanwhile, making a smaller copy of {s.next.name} ({s.next.at} of {s.of}) · {s.next.pct}%
      </p>
    )}
    <p className="text-xs text-gray-500">
      {s.step === 'shrinking'
        ? 'A big clip is made at 1080p on this device first, so it sends in a fraction of the time. Keep this page open.'
        : 'Keep this page open until it’s sent. Once it is, you can leave: the rest happens on the server.'}
    </p>
  </div>
);

const AddFiles: React.FC<{
  jobs: AdJob[];
  act: Act;
  onClose: () => void;
  startJob?: string;
  send: (files: File[], tags: string[], jobId?: string) => Promise<void>;
  sending: Sending | null;
}> = ({ jobs, act, onClose, startJob, send, sending }) => {
  const trade = useTrade();
  // Nothing lit up by default: an upload with no tags takes the tags Claude suggests.
  const [tags, setTags] = useState<string[]>([]);
  const [jobId, setJobId] = useState(startJob ?? '');
  const into = startJob ? jobs.find((j) => j.id === startJob) : undefined;
  const [busy, setBusy] = useState(false);
  const onFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    await act(
      async () => {
        // A job is for photos: a clip goes up without one (send leaves it off).
        await send(Array.from(files), tags, jobId || undefined);
        onClose();
      },
      `✓ ${files.length === 1 ? 'Sent' : `All ${files.length} sent`}. You can leave this page: Claude tags ${files.length === 1 ? 'it' : 'them'} in the background.`,
    );
    setBusy(false);
  };
  return (
    <Dialog title={into ? `Add photos to ${into.name}` : 'Add photos or clips'} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-gray-400">Just pick them: Claude looks at each one and sorts it by type of work. Nothing to fill in.</p>
        {sending && <SendingBar s={sending} />}
        <label className={`${primary} w-full cursor-pointer min-h-[52px]`}>
          <Upload className="w-4 h-4" /> {busy ? (sending ? `Uploading… ${sending.pct}%` : 'Uploading…') : 'Choose files'}
          <input
            type="file"
            accept="image/*,video/*"
            multiple
            className="sr-only"
            aria-label="Upload photos or clips"
            disabled={busy}
            onChange={(e) => onFiles(e.target.files)}
          />
        </label>
        <details className="text-sm" open={Boolean(startJob)}>
          <summary className="cursor-pointer text-gray-400">Tag them yourself (optional)</summary>
          <div className="mt-3 space-y-4">
            <p className="text-xs text-gray-500">Only if you want: what you pick here goes on every file in this upload, instead of Claude&apos;s.</p>
            <KindTags value={tags} onChange={setTags} photo label="Tags for the next upload" />
            <div className="space-y-2">
              <p className="text-xs text-gray-400">Project (photos only)</p>
              <div>
                <JobPicker
                  jobs={jobs}
                  value={jobId}
                  where="the next upload"
                  onPick={(id) => setJobId(id ?? '')}
                  onNew={(name) => act(async () => setJobId(await adsAPI.addJob(name, trade)), `Project "${name}" added. The next upload is tagged with it.`)}
                />
              </div>
            </div>
          </div>
        </details>
      </div>
    </Dialog>
  );
};

/**
 * Which job a photo is from, made for a finger: the job shown as one wide row; tapping it opens the jobs as a list
 * of big rows (newest first), with "No job" and a new one by name. Picking one closes the list. Open from the start
 * where a job is the only thing being asked (the bar for picked photos).
 */
const JobPicker: React.FC<{
  jobs: AdJob[];
  value?: string;
  onPick: (jobId?: string) => void;
  onNew: (name: string) => Promise<unknown>;
  where: string;
  open?: boolean;
}> = ({ jobs, value, onPick, onNew, where, open: startOpen = false }) => {
  const [open, setOpen] = useState(startOpen);
  const [name, setName] = useState('');
  const current = jobs.find((j) => j.id === value);
  const row = 'w-full min-h-[48px] px-4 flex items-center gap-3 text-left text-[15px] rounded-lg';
  const pick = (jobId?: string) => {
    onPick(jobId);
    if (!startOpen) setOpen(false);
  };
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Change the project for ${where}`}
        className={`${row} border ${current ? 'border-[#7c5cc4] bg-[#7c5cc4]/15 text-white' : 'border-[#333] text-gray-300'}`}
      >
        <span className={`w-3 h-3 rounded-full flex-none ${current ? 'bg-[#7c5cc4]' : 'border border-gray-500'}`} aria-hidden="true" />
        <span className="flex-1 truncate">{current ? current.name : 'No project'}</span>
        <span className="text-sm text-[#c9b8f0]">Change</span>
      </button>
    );
  return (
    <div className="rounded-lg border border-[#333] bg-[#141414] overflow-hidden" aria-label={`Projects for ${where}`}>
      <form
        className="flex gap-2 p-2 border-b border-[#2A2A2A]"
        onSubmit={(e) => {
          e.preventDefault();
          const clean = name.trim();
          if (!clean) return;
          void onNew(clean).then(() => {
            setName('');
            if (!startOpen) setOpen(false);
          });
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="New project, e.g. Smith kitchen"
          aria-label={`New project for ${where}`}
          className={`${input} min-h-[44px] flex-1 min-w-0`}
        />
        <button type="submit" className={`${primary} min-h-[44px]`} disabled={!name.trim()}>
          Add
        </button>
      </form>
      <ul className="max-h-[40dvh] overflow-y-auto divide-y divide-[#222]">
        {jobs.map((j) => (
          <li key={j.id}>
            <button
              type="button"
              aria-pressed={value === j.id}
              aria-label={`Project ${j.name} for ${where}`}
              onClick={() => pick(value === j.id && startOpen ? undefined : j.id)}
              className={`${row} rounded-none ${value === j.id ? 'bg-[#7c5cc4]/20 text-white' : 'text-gray-200 [@media(hover:hover)]:hover:bg-[#1d1d1d]'}`}
            >
              <span className={`w-3 h-3 rounded-full flex-none ${value === j.id ? 'bg-[#7c5cc4]' : 'bg-[#7c5cc4]/40'}`} aria-hidden="true" />
              <span className="flex-1 truncate">{j.name}</span>
              <span className="text-xs text-gray-500">
                {j.photos} photo{j.photos === 1 ? '' : 's'}
              </span>
              {value === j.id && <span className="text-[#c9b8f0]">✓</span>}
            </button>
          </li>
        ))}
        {!startOpen && (
          <li>
            <button type="button" onClick={() => pick(undefined)} aria-pressed={!value} className={`${row} rounded-none text-gray-400`}>
              <span className="w-3 h-3 rounded-full flex-none border border-gray-500" aria-hidden="true" />
              <span className="flex-1">No project</span>
              {!value && <span>✓</span>}
            </button>
          </li>
        )}
      </ul>
    </div>
  );
};

/** One job's photos together, with its name to change and a way to take the job away (its photos stay). */
const JobGroup: React.FC<{ job: AdJob; assets: AdAsset[]; act: Act; children: React.ReactNode; head?: React.ReactNode }> = ({ job, assets, act, children, head }) => {
  const [name, setName] = useState<string | null>(null);
  const hasBefore = assets.some((a) => a.tags.includes('before'));
  const hasAfter = assets.some((a) => a.tags.includes('after'));
  // Claude's matches of a before with the after of the same spot.
  const pairs = new Set(assets.flatMap((a) => (a.pairKey && assets.filter((b) => b.pairKey === a.pairKey).length === 2 ? [a.pairKey] : []))).size;
  return (
    <section className="space-y-3" aria-label={`Project ${job.name}`} data-testid="job">
      {name === null && head}
      <div className="flex flex-wrap items-center gap-2">
        {name === null ? (
          !head && <h3 className="text-sm font-semibold text-white">{job.name}</h3>
        ) : (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void act(() => adsAPI.renameJob(job.id, name), 'Project renamed.').then(() => setName(null));
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Project name" className={`${input} text-sm py-1`} />
            <button type="submit" className={`${primary} text-xs py-1`}>
              Save
            </button>
          </form>
        )}
        <span className="text-xs text-gray-500">
          {assets.length} photo{assets.length === 1 ? '' : 's'}
          {assets.length > 0 &&
            (pairs > 0
              ? ` · ${pairs} before/after pair${pairs === 1 ? '' : 's'}`
              : hasBefore && hasAfter
                ? ' · before and after'
                : hasAfter
                  ? ' · no before yet'
                  : hasBefore
                    ? ' · no finish yet'
                    : ' · tag a before and an after')}
        </span>
        <span className="ml-auto flex items-center gap-2 text-xs">
          {name === null && (
            <button type="button" className="text-gray-400 underline" onClick={() => setName(job.name)}>
              Rename
            </button>
          )}
          <button
            type="button"
            className="text-gray-400 hover:text-red-300 underline"
            onClick={() => act(() => adsAPI.removeJob(job.id), 'Project taken away. Its photos stay in the library.')}
          >
            Take away job
          </button>
        </span>
      </div>
      {assets.length < 3 && (
        <p className="text-xs text-gray-500">A story is told from one project once it has 3 photos or more.</p>
      )}
      <ul className={grid}>{children}</ul>
    </section>
  );
};

const EMPTY_HOOK = { family: 'before_after', scope: 'cabinets', trade: 'painting', textEn: '', active: true };

type HookDraft = typeof EMPTY_HOOK;
/** A blank hook for a trade: painting's starts on cabinets as it always has, another trade's on its first subject. */
const emptyHook = (trade: string): HookDraft => (trade === DEFAULT_TRADE ? EMPTY_HOOK : { ...EMPTY_HOOK, trade, scope: tradeOf(trade).scopes[0] ?? 'general' });

const Hooks: React.FC<{ act: Act; initial?: HookDraft }> = ({ act, initial }) => {
  const trade = useTrade();
  const hooks = useAdsHooks<AdHook[]>(trade);
  const [draft, setDraft] = useState<{ id?: string } & HookDraft>(initial ?? emptyHook(trade));
  // Switching trade starts the form over: a half-written painting hook isn't saved as a hardscaping one.
  useEffect(() => {
    setDraft((d) => (d.trade === trade ? d : emptyHook(trade)));
  }, [trade]);
  const set = (k: keyof typeof EMPTY_HOOK) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setDraft((d) => ({ ...d, [k]: e.target.value }));
  const save = () => act(() => adsAPI.saveHook(draft).then(() => setDraft(emptyHook(trade))), 'Hook saved.');
  if (hooks === undefined) return <p className="text-sm text-gray-500">Loading…</p>;
  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-400">
        The ideas an ad is built on. Every competitor ad in Competitors becomes one, and a batch writes the longest-running ones first, each ad
        built around the competitor ad it came from. The ones you write yourself come after. Wins and losses come from how each idea's ads did
        against the batch.
      </p>
      {hooks.length === 0 && trade === DEFAULT_TRADE && (
        <button type="button" className={secondary} onClick={() => act(() => adsAPI.seedHooks(), 'Six painting hooks added.')}>
          Add the six painting hooks
        </button>
      )}
      <form
        className="border border-[#2A2A2A] rounded p-4 grid gap-3 sm:grid-cols-2"
        aria-label={draft.id ? 'Edit hook' : 'New hook'}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Type of angle">
          <select value={draft.family} onChange={set('family')} className={input}>
            {FAMILIES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Room or subject">
          <select value={draft.scope} onChange={set('scope')} className={input}>
            {[...scopesFor(trade), 'general'].map((s) => (
              <option key={s} value={s}>
                {scopeLabel(s)}
              </option>
            ))}
          </select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Hook">
            <textarea value={draft.textEn} onChange={set('textEn')} rows={2} className={input} />
          </Field>
        </div>
        <div className="sm:col-span-2 flex gap-2">
          <button type="submit" className={primary} disabled={draft.textEn.trim().length < 10}>
            {draft.id ? 'Save hook' : 'Add hook'}
          </button>
          {draft.id && (
            <button type="button" className={secondary} onClick={() => setDraft(emptyHook(trade))}>
              Cancel
            </button>
          )}
        </div>
      </form>
      <ul className="divide-y divide-[#2A2A2A] border border-[#2A2A2A] rounded" aria-label="Hooks">
        {hooks.map((h) => (
          <li key={h.id} className="px-4 py-3 flex flex-wrap items-start gap-3" data-testid="hook">
            <div className="flex-1 min-w-[14rem]">
              <p className="text-xs text-gray-500">
                {h.familyLabel} · {scopeLabel(h.scope)} · used {h.uses} · {h.wins} won · {h.losses} lost
              </p>
              <p className={`text-sm ${h.active ? 'text-white' : 'text-gray-500'}`}>{h.textEn}</p>
              {h.basedOn && <p className="text-xs text-emerald-300">From {sourceLine(h.basedOn)}</p>}
            </div>
            <label className="text-xs text-gray-300 inline-flex items-center gap-1">
              <input
                type="checkbox"
                checked={h.active}
                onChange={(e) =>
                  act(() =>
                    adsAPI.saveHook({
                      id: h.id,
                      family: h.family,
                      scope: h.scope,
                      trade: h.trade,
                      textEn: h.textEn,
                      active: e.target.checked,
                    }),
                  )
                }
              />{' '}
              active
            </label>
            <button
              type="button"
              className="text-xs text-gray-400 underline"
              onClick={() => setDraft({ id: h.id, family: h.family, scope: h.scope, trade: h.trade, textEn: h.textEn, active: h.active })}
            >
              Edit
            </button>
            <button
              type="button"
              aria-label={`Remove hook ${h.textEn.slice(0, 20)}`}
              className="text-gray-500 hover:text-red-300"
              onClick={() => act(() => adsAPI.removeHook(h.id))}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};

export interface Swipe {
  id: string;
  company: string;
  paintingType: string;
  scope?: string;
  hook: string;
  offer: string;
  creative: string;
  area: string;
  cta: string;
  adaptation: string;
  startedAt?: string;
  status?: string;
  pageUrl?: string;
  destination?: string;
  metaAdId?: string;
  adCopy?: string;
  transcript?: string;
  durationSec?: number;
  starred: boolean;
  source: string;
  pageLikes?: number;
  daysRunning?: number;
  /** When it stopped running, if it has. */
  endedAt?: string;
  variants?: number;
  title?: string;
  landing?: string;
  imageUrl?: string;
  posterUrl?: string;
  mediaType?: string;
  family?: string;
  claims?: string[];
  opening?: string;
  footage?: string[];
  quality?: number;
  local?: boolean;
  tagError?: string;
  score?: number;
}

const readText = (file: File) =>
  typeof file.text === 'function'
    ? file.text()
    : new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(file);
      });

/** "Stopped Nov 20 · ran 167 days", for a competitor ad that has stopped running. */
export const stoppedLine = (endedAt: string, days?: number) =>
  `Stopped ${new Date(`${endedAt}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}${days ? ` · ran ${days} days` : ''}`;

const SWIPE_VIEW_KEY = 'ads.swipeView';

type SwipeSort = 'score' | 'days' | 'company' | 'started';
const SWIPE_SORTS: Array<[SwipeSort, string]> = [
  ['score', 'Fit'],
  ['days', 'Days'],
  ['company', 'Company'],
  ['started', 'Started'],
];

/**
 * Every competitor ad on one screen: a row each, the columns that matter at a glance, sortable by fit, days running,
 * company or start date. Scrolls sideways inside its box on a phone.
 */
const SwipeTable: React.FC<{ rows: Swipe[]; act: Act }> = ({ rows, act }) => {
  const [sort, setSort] = useState<SwipeSort>('score');
  const [desc, setDesc] = useState(true);
  const value = (x: Swipe): string | number =>
    sort === 'score' ? x.score ?? 0 : sort === 'days' ? x.daysRunning ?? 0 : sort === 'company' ? x.company.toLowerCase() : x.startedAt ?? '';
  // Starred ads stay on top, as on the cards; the chosen column orders the rest.
  const sorted = [...rows].sort((a, b) => {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    const va = value(a);
    const vb = value(b);
    const c = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
    return desc ? -c : c;
  });
  const head = (label: string, key?: SwipeSort, className = '') => (
    <th scope="col" className={`px-2 py-2 font-medium text-gray-400 whitespace-nowrap ${className}`} aria-sort={key && sort === key ? (desc ? 'descending' : 'ascending') : undefined}>
      {key ? (
        <button
          type="button"
          className={sort === key ? 'text-white' : ''}
          onClick={() => {
            if (sort === key) setDesc((d) => !d);
            else {
              setSort(key);
              setDesc(key !== 'company');
            }
          }}
        >
          {label}
          {sort === key ? (desc ? ' ↓' : ' ↑') : ''}
        </button>
      ) : (
        label
      )}
    </th>
  );
  return (
    <div className="overflow-x-auto rounded border border-[#2A2A2A]" data-testid="swipe-table">
      <table className="w-full min-w-[54rem] text-sm text-left">
        <thead className="bg-[#141414] border-b border-[#2A2A2A]">
          <tr>
            {head('', undefined, 'w-8')}
            {head('Company', 'company')}
            {head('Type')}
            {head('Angle')}
            {head('Approach')}
            {head('Offer')}
            {head('Format')}
            {head('Days', 'days', 'text-right')}
            {head('Started', 'started')}
            {head('Fit', 'score', 'text-right')}
            {head('')}
          </tr>
        </thead>
        <tbody>
          {sorted.map((x) => (
            <tr key={x.id} className="border-b border-[#1f1f1f] align-top" data-testid="swipe-row">
              <td className="px-2 py-2">
                <button
                  type="button"
                  className={x.starred ? 'text-amber-300' : 'text-gray-600'}
                  aria-label={x.starred ? `Unstar ${x.company}` : `Star ${x.company}`}
                  aria-pressed={x.starred}
                  onClick={() => act(() => adsAPI.starSwipe(x.id, !x.starred))}
                >
                  <Star size={16} fill={x.starred ? 'currentColor' : 'none'} />
                </button>
              </td>
              <td className="px-2 py-2 text-white max-w-[12rem]">{x.company}</td>
              <td className="px-2 py-2 text-gray-300 whitespace-nowrap">{x.paintingType}</td>
              <td className="px-2 py-2 text-gray-200 max-w-[16rem]">{x.hook}</td>
              <td className="px-2 py-2 text-gray-400 whitespace-nowrap">{x.family ? FAMILIES.find(([v]) => v === x.family)?.[1] ?? x.family : '—'}</td>
              <td className="px-2 py-2 text-gray-400 max-w-[12rem]">{x.offer || '—'}</td>
              <td className="px-2 py-2 text-gray-400 whitespace-nowrap">
                {x.mediaType ?? x.creative ?? '—'}
                {x.variants && x.variants > 1 ? ` · ${x.variants} versions` : ''}
              </td>
              <td className="px-2 py-2 text-right whitespace-nowrap">
                <span className="text-white">{x.daysRunning ?? '—'}</span>
                {x.endedAt && <span className="block text-xs text-amber-300">{stoppedLine(x.endedAt)}</span>}
              </td>
              <td className="px-2 py-2 text-gray-400 whitespace-nowrap">{x.startedAt ?? '—'}</td>
              <td className="px-2 py-2 text-right text-white">{x.score ?? '—'}</td>
              <td className="px-2 py-2 whitespace-nowrap">
                {x.metaAdId && (
                  <a
                    href={`https://www.facebook.com/ads/library/?id=${encodeURIComponent(x.metaAdId)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-gray-300 underline text-xs"
                  >
                    View <ExternalLink size={12} />
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** Competitor ads kept for inspiration: browse, star, turn an angle into a hook, import more research. */
const runLine = (r: ResearchRun) => {
  const when = new Date(r.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (r.error) return `${when} · stopped: ${r.error}`;
  if (!r.finishedAt) return `${when} · searching ${r.keywords.join(', ')}…`;
  return `${when} · scanned ${r.scanned} · ${r.kept} past the bar · ${r.added} new${r.stopped ? ` · ${r.stopped} stopped` : ''}${r.junk ? ` · ${r.junk} junk dropped` : ''}${
    r.unreadable ? ` · ${r.unreadable} unreadable` : ''
  }`;
};

const FOOTAGE_LABELS: Record<string, string> = {
  owner_to_camera: 'owner to camera',
  before_after: 'before / after',
  process: 'process',
  crew: 'crew',
  finished: 'finished work',
  graphic: 'graphic',
};

/** The playbooks: what the long-running ads in each scope have in common, editable, rewritable. */
const Playbooks: React.FC<{ act: Act }> = ({ act }) => {
  const playbooks = useAdsPlaybooks<Playbook[]>();
  const [editing, setEditing] = useState<{ scope: string; text: string } | null>(null);
  if (!playbooks || playbooks.length === 0) return null;
  return (
    <div className="grid gap-3 lg:grid-cols-3" aria-label="Playbooks">
      {playbooks.map((p) => (
        <section key={p.scope} className="border border-[#2A2A2A] rounded p-4 space-y-2 text-sm" data-testid="playbook">
          <div className="flex items-start gap-2">
            <h3 className="flex-1 text-white font-medium">What works: {scopeLabel(p.scope).toLowerCase()}</h3>
            <span className="text-xs text-gray-500">
              {p.basis.ads} ads
              {p.editedAt ? ' · edited' : ''}
            </span>
          </div>
          {editing?.scope === p.scope ? (
            <form
              aria-label={`Edit what works: ${scopeLabel(p.scope).toLowerCase()}`}
              onSubmit={(e) => {
                e.preventDefault();
                void act(
                  () => adsAPI.savePlaybook(p.scope, editing.text).then(() => setEditing(null)),
                  'Playbook saved. It holds until you ask for a rewrite.',
                );
              }}
              className="space-y-2"
            >
              <textarea value={editing.text} onChange={(e) => setEditing({ scope: p.scope, text: e.target.value })} rows={8} className={input} />
              <div className="flex gap-2">
                <button type="submit" className={primary}>
                  Save
                </button>
                <button type="button" className={secondary} onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <p className="whitespace-pre-wrap text-gray-200">{p.text}</p>
          )}
          {p.footagePrefs.length > 0 && (
            <p className="text-xs text-gray-400">
              <span className="text-gray-500">Footage the winners use: </span>
              {p.footagePrefs.join(', ')}
            </p>
          )}
          {p.missingFootage.length > 0 && (
            <ul className="text-xs text-amber-300 list-disc pl-4" aria-label="Footage you're missing">
              {p.missingFootage.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
          {editing?.scope !== p.scope && (
            <div className="flex gap-2 text-xs">
              <button type="button" className={secondary} onClick={() => setEditing({ scope: p.scope, text: p.text })}>
                Edit
              </button>
              <button
                type="button"
                className={secondary}
                onClick={() => act(() => adsAPI.rewritePlaybook(p.scope), `Claude is rewriting what works for ${scopeLabel(p.scope).toLowerCase()}.`)}
              >
                Rewrite
              </button>
            </div>
          )}
        </section>
      ))}
    </div>
  );
};

/** The newest research run, when there has been one. */
const lastRunOf = (runs: ResearchRun[] | undefined): ResearchRun | undefined => runs?.[0];

/**
 * Each trade's competitor ads. Painting's page also has its playbooks and the older ways in (the October research,
 * the sheet's CSVs); another trade's starts empty, with the owner's button to search for its ads.
 */
const Swipes: React.FC<{ act: Act; owner: boolean; onMakeHook: (draft: HookDraft) => void }> = ({ act, owner, onMakeHook }) => {
  const trade = useTrade();
  const painting = trade === DEFAULT_TRADE;
  const swipes = useAdsSwipes<Swipe[]>(painting ? undefined : trade);
  const runs = useAdsResearchRuns<ResearchRun[]>();
  const settings = useAdsSettings<AdSettings>();
  const minDays = settings?.researchMinDays ?? 90;
  const [type, setType] = useState('All');
  const [onlyLong, setOnlyLong] = useState(false);
  const [search, setSearch] = useState('');
  // Cards or a table, remembered on this device.
  const [view, setViewState] = useState<'cards' | 'table'>(() => {
    try {
      return window.localStorage.getItem(SWIPE_VIEW_KEY) === 'table' ? 'table' : 'cards';
    } catch {
      return 'cards';
    }
  });
  const setView = (v: 'cards' | 'table') => {
    setViewState(v);
    try {
      window.localStorage.setItem(SWIPE_VIEW_KEY, v);
    } catch {
      /* private browsing: the choice lasts for this visit */
    }
  };
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const importCsv = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    try {
      const texts = await Promise.all(Array.from(files).map(readText));
      const { rows } = mergeSwipeCsvs(texts);
      const source = Array.from(files)
        .map((f) => f.name.replace(/\.csv$/i, ''))
        .join(', ');
      await act(async () => {
        const { added, updated } = await adsAPI.importSwipes(rows as unknown as Record<string, unknown>[], source);
        setImported(`${rows.length} ads read from ${files.length} file${files.length === 1 ? '' : 's'}: ${added} added, ${updated} updated.`);
      });
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  if (swipes === undefined) return <p className="text-sm text-gray-500">Loading…</p>;
  const searchButton = owner && (
    <button
      type="button"
      className={primary}
      disabled={Boolean(lastRunOf(runs) && !lastRunOf(runs)!.finishedAt)}
      onClick={() =>
        act(
          () => adsAPI.researchNow(painting ? undefined : trade),
          'Searching the niche. The new ads and the playbooks land here as Claude reads them.',
        )
      }
    >
      Search the niche
    </button>
  );
  if (!painting && swipes.length === 0)
    return (
      <div className="border border-dashed border-[#333] rounded p-8 text-center space-y-3">
        <p className="text-sm text-gray-300">No competitor ads on file for {tradeOf(trade).label.toLowerCase()} yet.</p>
        <p className="text-sm text-gray-500">
          Search the niche pulls this trade&apos;s ads still running after months from Meta&apos;s Ad Library, and Claude reads each one.
        </p>
        {(searchButton || lastRunOf(runs)) && (
          <div className="flex flex-wrap gap-2 items-center justify-center">
            {searchButton}
            {lastRunOf(runs) && <span className="text-xs text-gray-400">{runLine(lastRunOf(runs)!)}</span>}
          </div>
        )}
      </div>
    );
  const types = ['All', ...Array.from(new Set(swipes.map((x) => x.paintingType))).sort()];
  const needle = search.trim().toLowerCase();
  const shown = swipes.filter(
    (x) =>
      (type === 'All' || x.paintingType === type) &&
      (!onlyLong || (x.daysRunning ?? 0) >= minDays) &&
      (!needle || [x.company, x.hook, x.offer, x.creative, x.adaptation, x.adCopy ?? '', x.area].join(' ').toLowerCase().includes(needle)),
  );
  const lastRun = runs?.[0];
  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-400">
        Competitor ads, kept here for inspiration. "Search the niche" pulls the ads still running after months from Meta's Ad Library; Claude reads
        each one and writes a playbook per category that the ad writer follows. Star the ones you like: they lead the examples the writer sees, as
        tone and shape, never as claims. "Make a hook" starts a hook from an ad's angle.
      </p>
      {painting && <Playbooks act={act} />}
      <div className="flex flex-wrap gap-2 items-center">
        {searchButton}
        {lastRun && (
          <span className="text-xs text-gray-400" data-testid="research-run">
            {runLine(lastRun)}
          </span>
        )}
      </div>
      {painting && (
      <details className="text-xs text-gray-400" open={swipes.length === 0}>
        <summary className="cursor-pointer">Other ways to add ads</summary>
        <div className="flex flex-wrap gap-2 items-center mt-2">
          {swipes.length === 0 && (
            <button type="button" className={secondary} onClick={() => act(() => adsAPI.seedSwipes(), 'The October 10 research is in.')}>
              Load the October 10 research
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            multiple
            aria-label="Import research CSV files"
            className="text-xs text-gray-400"
            disabled={importing}
            onChange={(e) => void importCsv(e.target.files)}
          />
          <span className="text-xs text-gray-500">Download each tab of the research sheet as CSV and pick them all at once.</span>
        </div>
      </details>
      )}
      {imported && (
        <p role="status" className="text-sm text-emerald-300">
          {imported}
        </p>
      )}
      {swipes.length > 0 && (
        <div className="flex flex-wrap gap-2 items-center">
          <div role="group" aria-label={painting ? 'Painting type' : 'Job type'} className="flex gap-1 flex-wrap">
            {types.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={type === t}
                onClick={() => setType(t)}
                className={`px-2 py-1 text-xs rounded border ${type === t ? 'border-white text-white' : 'border-[#333] text-gray-400'}`}
              >
                {t}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-pressed={onlyLong}
            onClick={() => setOnlyLong((v) => !v)}
            className={`px-2 py-1 text-xs rounded border ${onlyLong ? 'border-white text-white' : 'border-[#333] text-gray-400'}`}
          >
            {minDays}+ days
          </button>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search company, angle, offer, copy"
            aria-label="Search the swipe file"
            className={`${input} max-w-xs`}
          />
          <span className="text-xs text-gray-500">
            {shown.length} of {swipes.length}
          </span>
          <div role="group" aria-label="View" className="ml-auto flex rounded border border-[#333] overflow-hidden text-xs">
            {(['cards', 'table'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`px-3 py-1 ${view === v ? 'bg-[#e2b350] text-black font-medium' : 'text-gray-400'}`}
              >
                {v === 'cards' ? 'Cards' : 'Table'}
              </button>
            ))}
          </div>
        </div>
      )}
      {view === 'table' && shown.length > 0 && <SwipeTable rows={shown} act={act} />}
      {view === 'cards' && (
      <ul className="space-y-3" aria-label="Swipe file">
        {shown.map((x) => (
          <li key={x.id} className="border border-[#2A2A2A] rounded p-4 space-y-2" data-testid="swipe">
            <div className="flex items-start gap-2">
              {(x.posterUrl || x.imageUrl) && (
                <img src={x.posterUrl ?? x.imageUrl} alt="" className="w-16 h-16 object-cover rounded bg-[#111] flex-none" loading="lazy" />
              )}
              <div className="flex-1 min-w-0">
                <p className="text-xs text-gray-500">
                  {x.company} · {x.paintingType}
                  {x.area ? ` · ${x.area}` : ''}
                  {x.endedAt ? '' : x.startedAt ? ` · since ${x.startedAt}` : ''}
                  {x.endedAt ? '' : x.daysRunning ? ` · ${x.daysRunning} days` : ''}
                  {x.variants && x.variants > 1 ? ` · ${x.variants} versions` : ''}
                  {x.pageLikes ? ` · ${x.pageLikes.toLocaleString('en-US')} page likes` : ''}
                </p>
                {x.endedAt && <p className={`${chip} text-amber-300 border-amber-900`}>{stoppedLine(x.endedAt, x.daysRunning)}</p>}
                <p className="text-sm text-white font-medium">
                  {x.hook}
                </p>
                {(x.family || x.opening || x.footage?.length) && (
                  <p className="text-xs text-gray-500">
                    {[
                      x.family ? FAMILIES.find(([v]) => v === x.family)?.[1] : '',
                      x.opening ? `Opens with: ${OPENING_LABELS[x.opening] ?? x.opening}` : '',
                      x.footage?.length ? x.footage.map((f) => FOOTAGE_LABELS[f] ?? f).join(', ') : '',
                      x.score !== undefined ? `fit ${x.score}/100` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                {x.tagError && <p className="text-xs text-amber-300">Claude couldn't read this one: {x.tagError}</p>}
              </div>
              <button
                type="button"
                className={`${tap} ${x.starred ? 'text-amber-300' : 'text-gray-500'}`}
                aria-label={x.starred ? `Unstar ${x.company}` : `Star ${x.company}`}
                aria-pressed={x.starred}
                onClick={() => act(() => adsAPI.starSwipe(x.id, !x.starred))}
              >
                <Star size={18} fill={x.starred ? 'currentColor' : 'none'} />
              </button>
            </div>
            <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[6rem_1fr] text-sm">
              <dt className="text-gray-500">Offer</dt>
              <dd className="text-gray-200">{x.offer}</dd>
              <dt className="text-gray-500">Creative</dt>
              <dd className="text-gray-200">{x.creative}</dd>
              <dt className="text-gray-500">Button</dt>
              <dd className="text-gray-200">{x.cta}</dd>
              <dt className="text-gray-500">For us</dt>
              <dd className="text-gray-200">{x.adaptation}</dd>
              {x.claims && x.claims.length > 0 && (
                <>
                  <dt className="text-gray-500">Never copy</dt>
                  <dd className="text-amber-200/80">{x.claims.join(' · ')}</dd>
                </>
              )}
            </dl>
            {x.adCopy && (
              <details className="text-sm">
                <summary className="cursor-pointer text-gray-300">Ad copy</summary>
                <p className="whitespace-pre-wrap text-gray-200 mt-1">{x.adCopy}</p>
              </details>
            )}
            {x.transcript && (
              <details className="text-sm">
                <summary className="cursor-pointer text-gray-300">Script{x.durationSec ? ` · ${Math.round(x.durationSec)}s` : ''}</summary>
                <p className="whitespace-pre-wrap text-gray-200 mt-1">{x.transcript}</p>
              </details>
            )}
            <div className="flex flex-wrap gap-2 items-center text-xs">
              <button
                type="button"
                className={secondary}
                onClick={() =>
                  onMakeHook({
                    ...EMPTY_HOOK,
                    family: familyOfAngle(`${x.hook} ${x.creative}`),
                    scope: x.scope ?? EMPTY_HOOK.scope,
                    textEn: x.hook,
                  })
                }
              >
                Make a hook
              </button>
              {x.metaAdId && (
                <a
                  href={`https://www.facebook.com/ads/library/?id=${encodeURIComponent(x.metaAdId)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-gray-300 underline"
                >
                  View in Ad Library <ExternalLink size={12} />
                </a>
              )}
              {x.pageUrl && (
                <a href={x.pageUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-gray-300 underline">
                  Their page <ExternalLink size={12} />
                </a>
              )}
              <span className="text-gray-600">{x.source}</span>
              <button
                type="button"
                className={`${tap} text-gray-500 ml-auto`}
                aria-label={`Remove ${x.company}`}
                onClick={() => act(() => adsAPI.removeSwipe(x.id))}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </li>
        ))}
      </ul>
      )}
    </div>
  );
};

/** The Higgsfield developer API key, for AI effects ads: pasted once, checked with Higgsfield, stored locked. */
const HiggsfieldKey: React.FC<{ owner: boolean; act: Act }> = ({ owner, act }) => {
  const live = useAdsSettings<AdSettings>();
  const saved = live?.higgsfieldKey;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  if (saved?.fromServer) return <p className="text-sm text-emerald-300">A Higgsfield key is set on the server.</p>;
  if (saved)
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Higgsfield key">
        <span className="text-emerald-300">Higgsfield key saved</span>
        <span className="text-gray-500">
          ends …{saved.hint}
          {saved.setAt ? ` · ${ago(saved.setAt)}` : ''}
        </span>
        {owner && (
          <button type="button" className="text-gray-400 underline text-xs" onClick={() => act(() => adsAPI.removeHiggsfieldKey(), 'Higgsfield key removed.')}>
            Remove
          </button>
        )}
      </div>
    );
  if (!owner) return <p className="text-sm text-gray-500">No Higgsfield key yet: AI effects ads are off.</p>;
  return (
    <div className="flex flex-wrap gap-2 items-end" aria-label="Higgsfield key">
      <Field label="Higgsfield key (for AI effects ads)" hint='From Higgsfield’s developer console → API keys, as "KEY_ID:KEY_SECRET". Separate from your Higgsfield plan: it bills a pay-as-you-go balance. Checked with Higgsfield, stored locked, never shown again.'>
        <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} className={input} aria-label="Higgsfield key value" />
      </Field>
      <button
        type="button"
        className={secondary}
        disabled={!key.trim() || busy}
        onClick={() => {
          setBusy(true);
          void act(async () => {
            await adsAPI.saveHiggsfieldKey(key);
            setKey('');
          }, 'Higgsfield took the key: AI effects ads are on.').finally(() => setBusy(false));
        }}
      >
        {busy ? 'Checking…' : 'Save Higgsfield key'}
      </button>
    </div>
  );
};

/**
 * The competitor search key (ScrapeCreators): pasted once, checked with one small search, stored locked. Only its last
 * four characters show after.
 */
const ScrapeKey: React.FC<{ owner: boolean; act: Act; saved: AdSettings['scrapeKey'] }> = ({ owner, act, saved: fromForm }) => {
  const live = useAdsSettings<AdSettings>();
  const saved = live?.scrapeKey ?? fromForm;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  if (saved && !saved.fromServer)
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Competitor search key">
        <span className="text-emerald-300">Search key saved</span>
        <span className="text-gray-500">
          ends …{saved.hint}
          {saved.setAt ? ` · ${ago(saved.setAt)}` : ''}
        </span>
        {owner && (
          <button type="button" className="text-gray-400 underline text-xs" onClick={() => act(() => adsAPI.removeScrapeKey(), 'Search key removed.')}>
            Remove
          </button>
        )}
      </div>
    );
  if (saved?.fromServer) return <p className="text-sm text-emerald-300">A search key is set on the server.</p>;
  if (!owner) return null;
  return (
    <div className="flex flex-wrap gap-2 items-end" aria-label="Competitor search key">
      <Field label="Competitor search key (ScrapeCreators)" hint="From scrapecreators.com → API key. It's checked with one small search, stored locked and never shown again.">
        <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} className={input} aria-label="ScrapeCreators key" />
      </Field>
      <button
        type="button"
        className={secondary}
        disabled={!key.trim() || busy}
        onClick={() => {
          setBusy(true);
          void act(async () => {
            const r = await adsAPI.saveScrapeKey(key);
            setKey('');
            return r;
          }, 'ScrapeCreators took the key: it is saved.').finally(() => setBusy(false));
        }}
      >
        {busy ? 'Checking…' : 'Save key'}
      </button>
    </div>
  );
};

/**
 * Meta, in two steps: paste the token (checked with Meta, then stored locked and never shown again), then "Find my
 * accounts" lists what it reaches, so the ad account, Page, ad set and instant form are picked, not typed. Save
 * settings keeps the picks.
 */
const MetaConnect: React.FC<{
  owner: boolean;
  act: Act;
  form: AdSettings;
  setForm: (f: AdSettings) => void;
  text: (k: keyof AdSettings, label: string, hint?: string) => React.ReactNode;
}> = ({ owner, act, form, setForm, text }) => {
  const live = useAdsSettings<AdSettings>();
  const saved = live?.metaToken ?? form.metaToken;
  const [token, setToken] = useState('');
  const [found, setFound] = useState<MetaLookup | null>(null);
  const [busy, setBusy] = useState(false);
  const hasToken = Boolean(saved) || form.keys.meta;
  const account = found?.accounts.find((a) => a.id === form.adAccountId);
  const page = found?.pages.find((p) => p.id === form.pageId);
  const pick = (label: string, value: string | undefined, options: Array<{ id: string; name: string; note?: string }>, onPick: (id: string) => void, none?: string) => (
    <Field label={label}>
      <select value={value ?? ''} onChange={(e) => onPick(e.target.value)} className={input} disabled={!owner} aria-label={label}>
        <option value="">{none ?? 'Choose…'}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
            {o.note ? ` · ${o.note}` : ''}
          </option>
        ))}
      </select>
    </Field>
  );
  return (
    <section className="space-y-3 rounded-lg border border-[#2A2A2A] p-4" aria-label="Meta">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="text-sm font-semibold text-white">Meta (Facebook and Instagram)</h3>
        <span className="text-xs text-gray-500">Nothing goes to Meta until you approve it here.</span>
      </div>
      {saved && !saved.fromServer ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-emerald-300">Token saved</span>
          <span className="text-gray-500">
            ends …{saved.hint}
            {saved.setAt ? ` · ${ago(saved.setAt)}` : ''}
          </span>
          {owner && (
            <button type="button" className="text-gray-400 underline text-xs" onClick={() => act(() => adsAPI.removeMetaToken(), 'Meta token removed.')}>
              Remove
            </button>
          )}
        </div>
      ) : form.keys.meta ? (
        <p className="text-sm text-emerald-300">A token is set on the server.</p>
      ) : null}
      {owner && !(saved && !saved.fromServer) && (
        <div className="flex flex-wrap gap-2 items-end">
          <Field label="Meta token" hint="Paste the whole token from Meta's system user. It's stored locked and never shown again.">
            <input
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className={input}
              aria-label="Meta token"
            />
          </Field>
          <button
            type="button"
            className={secondary}
            disabled={!token.trim() || busy}
            onClick={() => {
              setBusy(true);
              void act(async () => {
                const r = await adsAPI.saveMetaToken(token);
                setToken('');
                return r;
              }, 'Meta took the token: it is saved.').finally(() => setBusy(false));
            }}
          >
            Save token
          </button>
        </div>
      )}
      {hasToken && owner && (
        <button
          type="button"
          className={secondary}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void act(async () => setFound(await adsAPI.metaLookup())).finally(() => setBusy(false));
          }}
        >
          {busy ? 'Asking Meta…' : found ? 'Look again' : 'Find my accounts'}
        </button>
      )}
      {found ? (
        <div className="space-y-2">
          <p className="text-xs text-gray-500">Signed in to Meta as {found.who}. Pick each one, then Save settings below.</p>
          <div className="grid sm:grid-cols-2 gap-3">
            {pick('Ad account', form.adAccountId, found.accounts.map((a) => ({ id: a.id, name: a.name, note: a.status === 'ACTIVE' ? undefined : 'not active' })), (id) =>
              setForm({ ...form, adAccountId: id || undefined, adsetId: undefined }),
            )}
            {pick('Facebook Page', form.pageId, found.pages, (id) => setForm({ ...form, pageId: id || undefined, leadFormId: undefined }))}
            {pick(
              'Ad set the ads go into',
              form.adsetId,
              (account?.adsets ?? []).map((x) => ({ id: x.id, name: x.name, note: [x.campaign, x.status?.toLowerCase()].filter(Boolean).join(', ') })),
              (id) => setForm({ ...form, adsetId: id || undefined }),
              account ? (account.adsets.length ? 'Choose…' : 'No ad sets in this account yet') : 'Pick the ad account first',
            )}
            {pick(
              'Instant form (optional)',
              form.leadFormId,
              (page?.forms ?? []).map((f) => ({ id: f.id, name: f.name, note: f.status === 'ACTIVE' ? undefined : f.status?.toLowerCase() })),
              (id) => setForm({ ...form, leadFormId: id || undefined }),
              'None: Get quote opens the website',
            )}
          </div>
          {found.problems.length > 0 && (
            <ul className="text-xs text-amber-300 space-y-1" aria-label="What Meta wouldn't show">
              {found.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="grid sm:grid-cols-2 gap-3">
          {text('adAccountId', 'Ad account id', 'Digits only; the act_ prefix is dropped')}
          {text('pageId', 'Page id')}
          {text('leadFormId', 'Instant form id')}
          {text('adsetId', 'Ad set id')}
        </div>
      )}
    </section>
  );
};

const Settings: React.FC<{ owner: boolean; act: Act }> = ({ owner, act }) => {
  const s = useAdsSettings<AdSettings>();
  const [form, setForm] = useState<AdSettings | null>(null);
  useEffect(() => {
    if (s && !form) setForm(s);
  }, [s, form]);
  if (!form) return <p className="text-sm text-gray-500">Loading…</p>;
  const text = (k: keyof AdSettings, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <input
        value={(form[k] as string | undefined) ?? ''}
        onChange={(e) => setForm({ ...form, [k]: e.target.value })}
        className={input}
        disabled={!owner}
        aria-label={label}
      />
    </Field>
  );
  const key = (ok: boolean, name: string) => (
    <span className={`${chip} ${ok ? 'text-emerald-300 border-emerald-900' : 'text-amber-300 border-amber-900'}`}>
      {name}: {ok ? 'set' : 'missing'}
    </span>
  );
  return (
    <form
      className="space-y-4"
      aria-label="Ad settings"
      onSubmit={(e) => {
        e.preventDefault();
        const rest: Record<string, unknown> = {
          ...form,
          researchKeywords: form.researchKeywords.filter(Boolean),
          researchMarkets: form.researchMarkets.filter(Boolean),
        };
        delete rest.brand;
        delete rest.keys;
        delete rest.metaToken;
        delete rest.scrapeKey;
        delete rest.higgsfieldKey;
        void act(() => adsAPI.saveSettings(rest), 'Settings saved.');
      }}
    >
      <div className="flex flex-wrap gap-2 items-center">
        <span className="text-sm text-gray-400">Homeowners see the ads as {form.brand}.</span>
        {key(form.keys.anthropic, 'ANTHROPIC_API_KEY')}
        {key(form.keys.elevenlabs, 'ELEVENLABS_API_KEY')}
        {key(form.keys.renderer, 'ADS_RENDER_TOKEN')}
        {key(form.keys.meta, 'META_ACCESS_TOKEN')}
        {key(Boolean(form.keys.library ?? form.keys.apify), 'Competitor search key')}
        {form.voiceSource === 'actor' && key(form.keys.bunny, 'BUNNY_STUDIO_TOKEN')}
      </div>
      <MetaConnect owner={owner} act={act} form={form} setForm={setForm} text={text} />
      <div className="grid sm:grid-cols-2 gap-3">
        {text('voiceId', 'ElevenLabs voice id')}
        {text('primaryColor', 'Brand colour')}
        {text('accentColor', 'Accent colour')}
        <Field label="Most ads running at once">
          <input
            type="number" inputMode="decimal"
            min={2}
            max={12}
            value={form.liveTarget}
            onChange={(e) => setForm({ ...form, liveTarget: Number(e.target.value) })}
            className={input}
            disabled={!owner}
            aria-label="Most ads running at once"
          />
        </Field>
      </div>
      <label className="text-sm text-gray-300 inline-flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.tesseractFootage}
          onChange={(e) => setForm({ ...form, tesseractFootage: e.target.checked })}
          disabled={!owner}
          aria-label="Also draw job site videos with Tesseract"
        />{' '}
        Also draw job site videos with Tesseract, to compare
      </label>
      <p className="text-xs text-gray-500">
        Each ad idea becomes one animated video in two sizes. The videos are drawn on GitHub, about three minutes each.{' '}
        {form.keys.renderer
          ? 'The app starts the drawing itself once a batch is voiced.'
          : 'Until ADS_RENDER_TOKEN is set, a batch shows Waiting to render until the drawing is started by hand.'}
      </p>
      <fieldset className="border border-[#2A2A2A] rounded p-4 space-y-3">
        <legend className="text-sm text-gray-300 px-1">Voice</legend>
        <Field label="Who reads the ads">
          <select
            value={form.voiceSource}
            onChange={(e) => setForm({ ...form, voiceSource: e.target.value as AdSettings['voiceSource'] })}
            className={input}
            disabled={!owner}
            aria-label="Who reads the ads"
          >
            <option value="elevenlabs">The ElevenLabs voice (ready in a minute)</option>
            <option value="actor">A real voice actor from Bunny Studio (back in about a day)</option>
          </select>
        </Field>
        {form.voiceSource === 'actor' && (
          <>
            <p className="text-xs text-gray-500">
              Once an ad is written, its lines go to Bunny Studio and a voice actor records them. The app checks every half hour. When the read is
              in, the ad is timed to it and drawn as usual. A read that skips or changes the words is held back, and you ask for a redo in Bunny
              Studio. Each read is paid for at Bunny Studio.
            </p>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Who reads">
                <select
                  value={form.actorVoice}
                  onChange={(e) => setForm({ ...form, actorVoice: e.target.value })}
                  className={input}
                  disabled={!owner}
                  aria-label="Who reads"
                >
                  {ACTOR_VOICES.map((v) => (
                    <option key={v} value={v}>
                      {ACTOR_VOICE_LABELS[v]}
                    </option>
                  ))}
                </select>
              </Field>
              {text('actorLanguage', 'Language and accent', "Bunny Studio's code, e.g. eng-us")}
            </div>
            <Field label="Notes for the voice actor" hint="How it should sound, e.g. West Texas, easygoing">
              <input
                value={form.actorNotes ?? ''}
                onChange={(e) => setForm({ ...form, actorNotes: e.target.value })}
                className={input}
                disabled={!owner}
                aria-label="Notes for the voice actor"
              />
            </Field>
          </>
        )}
      </fieldset>
      <fieldset className="border border-[#2A2A2A] rounded p-4 space-y-3">
        <legend className="text-sm text-gray-300 px-1">AI effects</legend>
        <p className="text-xs text-gray-500">Paint-effect video ads made by Higgsfield from your real job photos (Create ads → Video → AI effects).</p>
        <HiggsfieldKey owner={owner} act={act} />
      </fieldset>
      <fieldset className="border border-[#2A2A2A] rounded p-4 space-y-3">
        <legend className="text-sm text-gray-300 px-1">Niche research</legend>
        <p className="text-xs text-gray-500">
          "Search the niche" looks these words up in Meta's Ad Library (US), through ScrapeCreators, and keeps the ads still running past the bar.
        </p>
        <ScrapeKey owner={owner} act={act} saved={form.scrapeKey ?? null} />
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Search words" hint="Comma-separated">
            <input
              value={form.researchKeywords.join(', ')}
              onChange={(e) => setForm({ ...form, researchKeywords: e.target.value.split(',').map((w) => w.trim()) })}
              className={input}
              disabled={!owner}
              aria-label="Search words"
            />
          </Field>
          <Field label="Your markets" hint="Comma-separated; the first is home and goes in the ads">
            <input
              value={form.researchMarkets.join(', ')}
              onChange={(e) => setForm({ ...form, researchMarkets: e.target.value.split(',').map((w) => w.trim()) })}
              className={input}
              disabled={!owner}
              aria-label="Your markets"
            />
          </Field>
          <Field label="Days an ad must have run">
            <input
              type="number" inputMode="decimal"
              min={30}
              max={365}
              value={form.researchMinDays}
              onChange={(e) => setForm({ ...form, researchMinDays: Number(e.target.value) })}
              className={input}
              disabled={!owner}
              aria-label="Days an ad must have run"
            />
          </Field>
        </div>
        <label className="text-sm text-gray-300 inline-flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.researchMonthly}
            onChange={(e) => setForm({ ...form, researchMonthly: e.target.checked })}
            disabled={!owner}
          />{' '}
          Search the niche every Monday, for every trade
        </label>
      </fieldset>
      {owner && (
        <div>
          <button type="submit" className={primary}>
            Save settings
          </button>
        </div>
      )}
    </form>
  );
};
