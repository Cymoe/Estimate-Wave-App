// Job site videos (footage.ts): a clip the crew shot on the job runs as the ad, as it was shot.
//
// Nothing is drawn over the work but the brand, captions of what is said in it, its title at the start and the
// ask at the end. Its own sound plays. The words around it (the title, and the headline and text Facebook shows)
// are written by Claude from what can be seen and heard in the clip, following a long-running competitor ad's
// written copy the way every other ad follows one, and are checked against the same banned claims.

import { HEADLINE_MAX, TITLE_MAX, forbiddenIn, onceOnly, parseJson, pickExamples } from "./ads";
import type { HeardWord } from "./voiceActors";

/** The longest clip that runs as an ad: Meta's reels and stories run to 90 seconds. */
export const FOOTAGE_MAX_SEC = 90;
/** A caption line ends at a sentence's end, a pause this long, or this many words. */
export const LINE_PAUSE_SEC = 0.8;
export const LINE_WORDS = 12;

/**
 * Whether a competitor ad is itself work being done on camera: what the swipe tagging calls "process" footage, or,
 * for an ad not tagged yet, a description of its creative that says so ("Door-painting process video"). Ads like
 * that keep running (Spray Tex's process videos have run well over a year), so a job site video follows one.
 */
export function isWorkFootage(swipe: { footage?: string[]; creative?: string }): boolean {
  if (swipe.footage?.length) return swipe.footage.includes("process");
  const creative = swipe.creative ?? "";
  return /\b(process|spray(ing|ed)?|working|in action|job ?site|on the job)\b/i.test(creative) && !/\b(graphic|carousel|collage)\b/i.test(creative);
}

/** The competitor ad a job site video follows: the best work-footage ad for its subject, else the best of any kind. */
export function pickFootageSwipe<S extends Parameters<typeof pickExamples>[0][number] & { footage?: string[]; creative?: string }>(swipes: S[], scope: string): S | undefined {
  return pickExamples(swipes.filter(isWorkFootage), scope, 1)[0] ?? pickExamples(swipes, scope, 1)[0];
}

/** Marks the prompt, so a test can tell it apart. */
export const FOOTAGE_MARK = "This ad is a job site video";

/**
 * What is said in a clip, as caption lines: a line ends where a sentence ends, at a pause, or after a dozen words.
 * Each keeps its words' times, so the captions follow the voice in the clip.
 */
export function linesFromHeard(heard: HeardWord[]): Array<{ voice: string; start: number; end: number; words: Array<{ text: string; start: number; end: number }> }> {
  const words = heard.filter((w) => w.text.trim()).map((w) => ({ text: w.text.trim(), start: round(w.start), end: round(Math.max(w.start, w.end)) }));
  const lines: Array<{ voice: string; start: number; end: number; words: typeof words }> = [];
  let current: typeof words = [];
  const close = () => {
    if (current.length === 0) return;
    lines.push({ voice: current.map((w) => w.text).join(" "), start: current[0].start, end: current[current.length - 1].end, words: current });
    current = [];
  };
  words.forEach((w, i) => {
    const next = words[i + 1];
    current.push(w);
    if (/[.!?]["')\]]?$/.test(w.text) || current.length >= LINE_WORDS || (next && next.start - w.end >= LINE_PAUSE_SEC)) close();
  });
  close();
  return lines;
}

const round = (n: number) => Math.round(n * 100) / 100;

export interface FootageCopy {
  /** A few words naming the ad on its card (not drawn on the video). */
  title: string;
  headline: string;
  primaryText: string;
  /**
   * What the words heard in the clip are: the crew talking (they become the captions), a song or radio playing in
   * the background (no captions, and the clip's sound is replaced with our music: a copyrighted song gets an ad
   * muted or blocked), or nothing worth a caption.
   */
  speech: Speech;
}

/** The competitor ad the words follow, as the swipe file holds it. */
export interface FootageSwipe {
  company: string;
  hook: string;
  offer: string;
  adCopy?: string;
  transcript?: string;
  daysRunning?: number;
}

/**
 * How long the text Facebook shows above a job site video may run: one or two short sentences. The work in the
 * clip does the talking (the owner found the competitor-length text ridiculous, Nov 2026).
 */
// Three short parts: what the homeowner wants, what the work is, the free quote (150 cut the quote off, Nov 2026).
export const FOOTAGE_PRIMARY_MAX = 220;
/** Emoji and checklist marks: none in a job site video's text. */
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2705}]/u;

/** What is heard in a clip: the crew talking, a song or radio playing, or nothing to speak of. */
export const SPEECH = ["crew", "song", "none"] as const;
export type Speech = (typeof SPEECH)[number];

/** The instructions for the words around a job site video. */
/** The longest "what this is" line a clip carries. */
export const WHAT_IT_IS_MAX = 120;

/** A text's first sentence: how the words above a video open. */
export function firstSentence(text: string): string {
  return (text.trim().match(/^[^.!?]+[.!?]+/)?.[0] ?? text).trim();
}

/** Words in a clip's "what this is" line that say nothing by themselves; the rest (lacquer, stain, epoxy) must be in the ad. */
const PLAIN_WORK_WORDS = new Set(["spray", "sprayed", "spraying", "finish", "finished", "cabinet", "cabinets", "kitchen", "door", "doors", "paint", "painted", "painting", "interior", "exterior", "house", "home", "with", "from", "that", "this"]);

/** The words of the owner's "what this is" line that an ad made from the clip has to say. */
export function workWords(what: string | undefined): string[] {
  return [...new Set((what ?? "").toLowerCase().match(/[a-z]{4,}/g) ?? [])].filter((w) => !PLAIN_WORK_WORDS.has(w));
}

const plainWords = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function footagePrompt(opts: { brand: string; trade: string; town: string; heard: string; seen?: string; what?: string; usedHeadlines?: string[]; usedOpenings?: string[]; animated?: boolean }): string {
  return [
    ...(opts.animated
      ? [
          `${FOOTAGE_MARK}: a short clip made from a real photo of a finished ${opts.trade.toLowerCase()} job by ${opts.brand}. The photo and the work in it are real; only the camera movement was added. It is NOT footage of the crew at work: never say or hint that it is (no "watch us", "on the job today", "in action", "behind the scenes").`,
        ]
      : [`${FOOTAGE_MARK}: a clip ${opts.brand}'s crew shot on a ${opts.trade.toLowerCase()} job, run as it was shot, with its own sound.`]),
    "Write only the short words around it. Nothing is written over the clip but captions of what the crew says in it.",
    "",
    "What speech-to-text heard in the clip's sound:",
    opts.heard.trim() ? `"${opts.heard.trim()}"` : "(nothing: it is the work and the job site's sound)",
    "First decide what that is. A crew member or the owner talking on the job is \"crew\". Lyrics of a song or a radio",
    "playing in the background is \"song\" (lines that rhyme or sound like a song are a song, not the crew). Nothing,",
    "or a few stray words, is \"none\".",
    ...(opts.seen ? ["", `What the clip shows: ${opts.seen}`] : []),
    "",
    // No competitor ad is followed (the owner, Nov 2026). The words never narrate the clip (the owner, Nov 2026: "it's
    // describing what is going on in the video"): the video already shows the work, so the words sell it.
    "The viewer can already see the clip, so NEVER describe or narrate it (\"Our crew sprays a tall cabinet side and the wet finish catches the light\" is a caption, and is wrong).",
    "Use what the clip shows only to know which kind of job this is. Then write to the homeowner about THEIR home, from the clip alone and not modelled on anyone else's ad:",
    "- Open on what they want or are tired of: a question about their problem (\"Tired of dated oak cabinets?\"), the outcome they want (\"A new-looking kitchen without replacing a thing\"), or the smarter choice (\"Paint them. Don't replace them.\").",
    ...(opts.what?.trim()
      ? [
          `- Then say what this is, by name, from the owner's own words for this work: "${opts.what.trim()}". Name it plainly (for a lacquer finish: "This is a sprayed lacquer finish on the cabinets you already have") and, if it fits, one thing that is true of that kind of work in general (smooth, no brush marks; nothing torn out). Naming the work is not narrating the clip. Never add a product, brand or claim the owner's words don't give.`,
        ]
      : [
          "- Then one plain reason to pick this kind of work that is true of it in general and that the clip bears out (sprayed, not brushed, for a smooth finish; the cabinets you have are kept, not torn out). Never name a product or finish (lacquer, enamel, a brand): you can't tell that from a clip.",
        ]),
    "- End on the offer: a free quote. That is the whole offer.",
    ...((opts.usedHeadlines?.length ?? 0) + (opts.usedOpenings?.length ?? 0) > 0
      ? [
          "",
          "Other job site ads of ours already run with the words below. This one must not read like a copy of them: a different headline, a different first sentence, and a different way in (if they ask a question, state the outcome or the smarter choice instead; speak to another reason a homeowner has, such as the cost of replacing, the mess of a tear-out, a kitchen that looks worn, brush marks from an old paint job).",
          ...(opts.usedHeadlines ?? []).map((h) => `- Headline already used: ${h}`),
          ...(opts.usedOpenings ?? []).map((o) => `- Opening already used: ${o}`),
        ]
      : []),
    "",
    "Rules:",
    `- Speak as ${opts.brand}, the company doing the work ("we", "our crew"), never as a homeowner or customer.`,
    "- Never name or hint where the job was, and never invent a detail about this job, its homeowner or its result.",
    `- The only offer is a free quote from ${opts.brand}. ${opts.town ? `You may speak to ${opts.town} homeowners, but never place the job.` : ""}`,
    "- No prices, dollar amounts, discounts, guarantees or warranties. No promise of how fast anyone answers or finishes.",
    "- Never say vetted, screened, top-rated or the best.",
    `- Keep it short: the text above the video is two or three short plain sentences, at most ${FOOTAGE_PRIMARY_MAX} characters, ending on the free quote. No emoji, no checklists, no lists of what can be seen.`,
    "- The headline is a hook to the homeowner too (\"Tired of your brown cabinets?\", \"Paint them. Don't replace them.\"), never a label of the work (\"Cabinet spraying by ...\" is a label, and is wrong).",
    "",
    "Answer with JSON only:",
    `{"speech": "crew|song|none", "title": "3 to 6 words naming the ad, a complete phrase of at most ${TITLE_MAX} characters", "headline": "at most ${HEADLINE_MAX} characters", "primaryText": "at most ${FOOTAGE_PRIMARY_MAX} characters"}`,
  ].join("\n");
}

/**
 * A title cut to fit, at a whole word: a job site video shows no title on screen (it only names the ad), so one a
 * few characters over is shortened rather than the whole ad failing on it (it did, on the owner's first try from
 * Create ads, Nov 2026).
 */
const DANGLING = /[\s,;:]+(not|and|or|but|the|a|an|to|of|for|with|in|on|your|by|at|is|are|don'?t)$/i;

export function fitTitle(title: string, max = TITLE_MAX): string {
  const t = title.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  let out = (at > max / 2 ? cut.slice(0, at) : t.slice(0, max)).replace(/[\s,;:.\-–]+$/, "");
  // A cut never ends mid-thought ("Spray Finish Cabinets, Not" became "Spray Finish Cabinets", Nov 2026).
  for (let i = 0; i < 3 && DANGLING.test(out) && out.includes(" "); i++) out = out.replace(DANGLING, "").replace(/[\s,;:.\-–]+$/, "");
  return out;
}

/**
 * The text above the video cut to fit, at the end of a sentence: one a few characters over is shortened rather than
 * the whole ad failing on it (it did, Nov 2026). With no sentence that fits, it is left for the check to send back.
 */
export function fitPrimary(text: string, max = FOOTAGE_PRIMARY_MAX): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const sentences = (t.match(/[^.!?]+[.!?]+/g) ?? []).map((x) => x.trim());
  if (sentences.length < 2) return t;
  // The last sentence is the offer (the free quote): it is kept, and a middle sentence goes instead.
  const last = sentences[sentences.length - 1];
  const kept: string[] = [];
  for (const x of sentences.slice(0, -1)) {
    if ([...kept, x, last].join(" ").length > max) break;
    kept.push(x);
  }
  return kept.length ? [...kept, last].join(" ") : t;
}

/**
 * Words that narrate the clip rather than sell the work: they open on the crew doing something ("Our crew sprays a
 * tall cabinet side..."), or point at the video itself.
 */
export function narrates(text: string): boolean {
  const t = text.trim();
  return /^(our (crew|team|painters?)|watch|here|see|this (clip|video))\b[^.?!]*\b(spray|sprays|spraying|paint|paints|painting|roll|rolls|sand|sands|coat|coats|lay|lays|apply|applies|is|are|us)\b/i.test(t) || /\b(in|from) this (clip|video)\b|\bcatch(es)? the light\b/i.test(t);
}

/** What is wrong with the words written for a job site video. */
/** Words that pass a clip off as footage of the work happening: wrong for one animated from a photo. */
const LIVE_FOOTAGE = /\bwatch (us|our|the crew|them)\b|\bon the job (today|right now)\b|\bin action\b|behind[- ]the[- ]scenes|\bright now\b|\blive\b/i;

// ------------------------------------------------------------------ The AI showcase
//
// A clip made with AI from our own finished-job photos (a camera move, a before turning into its after) is not a
// job site clip (the owner, Dec 2026: "these are not job site clips, not truly"). It is its own ad: the clip plays
// silent under music, one short line per scene in the clear middle of the screen, then the end card.

/** How a showcase prompt opens (the tests' stand-in for Claude tells it from a job site ad's by this). */
export const SHOWCASE_MARK = "This ad is an AI showcase";
/** How long each scene of a showcase runs: the clips are made five seconds each. */
export const SHOWCASE_SCENE_SEC = 5;
/** A scene's line: a few words, read at a glance. */
export const SHOWCASE_LINE_WORDS = 5;
export const SHOWCASE_LINE_MAX = 32;

/** How many scenes a showcase clip of this length holds. */
export const scenesIn = (durationSec: number) => Math.max(1, Math.round(durationSec / SHOWCASE_SCENE_SEC));

export interface ShowcaseCopy {
  title: string;
  headline: string;
  primaryText: string;
  /** One short line per scene, in order. */
  lines: string[];
}

export function showcasePrompt(opts: { brand: string; trade: string; scenes: number; seen?: string; what?: string; usedHeadlines?: string[]; usedOpenings?: string[] }): string {
  return [
    `${SHOWCASE_MARK} for ${opts.brand}, a ${opts.trade.toLowerCase()} company. The video is ${opts.scenes} scene${opts.scenes === 1 ? "" : "s"} of ${SHOWCASE_SCENE_SEC} seconds, each made from a real photo of a finished job of ours (one may turn a real "before" photo into its real "after"): the work in them is real; the camera moves and the paint effects (splashes, pours, ribbons, shine) are added to it. Never say the effects are how we paint.`,
    "It plays silent under music. Most people watch muted, so the words on screen do the talking.",
    ...(opts.seen ? ["", `What the clip shows: ${opts.seen}`] : []),
    "",
    `Write ${opts.scenes} on-screen line${opts.scenes === 1 ? "" : "s"}, one per scene in order, each at most ${SHOWCASE_LINE_WORDS} words: short, plain, to the homeowner about their own home. Together they make one thought that builds: the first stops the scroll (a pointed question or a bold plain claim), the middle gives the one reason, the last asks for the free quote. Write your own; never copy these examples, which only show the length: \"Tired of your cabinets?\", \"Painted, not replaced.\", \"Get your free quote.\" A line must make sense with nothing but these scenes on screen: never \"same kitchen\" or a before-and-after line unless a scene turns a before into its after. Never describe what is on screen, never say or hint it is footage of the crew at work, and no prices, discounts, guarantees or deadlines.`,
    "Then the words around the ad, to the homeowner about THEIR home:",
    ...(opts.what?.trim() ? [`- Name the work as the owner does: "${opts.what.trim()}".`] : []),
    "- End the primary text on the offer: a free quote. That is the whole offer.",
    ...((opts.usedHeadlines?.length ?? 0) + (opts.usedOpenings?.length ?? 0) > 0
      ? [
          ...(opts.usedHeadlines?.length ? [`- Headlines already used, never repeat one: ${opts.usedHeadlines.join(" | ")}`] : []),
          ...(opts.usedOpenings?.length ? [`- Openings already used, open another way: ${opts.usedOpenings.join(" | ")}`] : []),
        ]
      : []),
    "",
    `Answer with JSON only: {"title": "a few words naming the ad (${TITLE_MAX} characters at most)", "headline": "${HEADLINE_MAX} characters at most", "primaryText": "one or two short sentences, ${FOOTAGE_PRIMARY_MAX} characters at most", "lines": ["one per scene"]}`,
  ].join("\n");
}

const BEFORE_AFTER_LINE = /\b(same (kitchen|room|house|home|cabinets|space)|before and after|was this|used to be)\b/i;

export function showcaseProblems(copy: Partial<ShowcaseCopy> | null, opts: { scenes: number; what?: string; usedHeadlines?: string[]; usedOpenings?: string[]; beforeAfter?: boolean }): string[] {
  if (!copy) return ["the reply wasn't JSON"];
  // The words around it follow a job site ad's rules, for a clip that is no footage of the work.
  const out = footageProblems({ ...copy, speech: "none" }, { ...opts, animated: true });
  const lines = Array.isArray(copy.lines) ? copy.lines.map((l) => String(l ?? "").trim()) : [];
  if (lines.length !== opts.scenes) out.push(`${opts.scenes} on-screen line${opts.scenes === 1 ? "" : "s"}, one per scene (there were ${lines.length})`);
  lines.forEach((l, i) => {
    if (!l) out.push(`line ${i + 1} is empty`);
    else if (l.split(/\s+/).length > SHOWCASE_LINE_WORDS || l.length > SHOWCASE_LINE_MAX) out.push(`line ${i + 1} is over ${SHOWCASE_LINE_WORDS} words`);
  });
  const all = lines.join(" ");
  if (EMOJI.test(all)) out.push("emoji in the on-screen lines");
  if (LIVE_FOOTAGE.test(all)) out.push("an on-screen line passes the clip off as footage of the work happening");
  // With no before in the ad, "Same kitchen." means nothing: the first live effects ad said it over three finished photos (Dec 2026).
  if (opts.beforeAfter === false && BEFORE_AFTER_LINE.test(all)) out.push("a before-and-after line, but no scene shows a before");
  out.push(...forbiddenIn(all).map((p) => `on screen: ${p}`));
  return out;
}

/**
 * The lines as timed captions: each up whole for its own scene. One caption word per line, so the renderer never
 * splits a line at its comma ("Painted," then "not replaced.").
 */
export function sceneLines(lines: string[], durationSec: number): Array<{ voice: string; start: number; end: number; words: Array<{ text: string; start: number; end: number }> }> {
  const per = durationSec / Math.max(1, lines.length);
  const round = (n: number) => Math.round(n * 100) / 100;
  return lines.map((line, i) => {
    const start = round(i * per + 0.3);
    const end = round((i + 1) * per - 0.6);
    return { voice: line.trim(), start, end, words: [{ text: line.trim(), start, end }] };
  });
}

export function footageProblems(copy: Partial<FootageCopy> | null, opts: { what?: string; usedHeadlines?: string[]; usedOpenings?: string[]; animated?: boolean } = {}): string[] {
  if (!copy) return ["the reply wasn't JSON"];
  const out: string[] = [];
  const title = copy.title?.trim() ?? "";
  const headline = copy.headline?.trim() ?? "";
  const primary = copy.primaryText?.trim() ?? "";
  if (!title) out.push("no title");
  else if (title.length > TITLE_MAX) out.push(`title over ${TITLE_MAX} characters`);
  if (!headline) out.push("no headline");
  else if (headline.length > HEADLINE_MAX) out.push(`headline over ${HEADLINE_MAX} characters`);
  if (!primary) out.push("no primary text");
  else if (primary.length > FOOTAGE_PRIMARY_MAX) out.push(`primary text over ${FOOTAGE_PRIMARY_MAX} characters`);
  else if (!/free\s+(\w+\s+){0,3}quote/i.test(primary)) out.push("the primary text doesn't end on the offer: a free quote");
  if (EMOJI.test([title, headline, primary].join(" "))) out.push("emoji or check marks in the text");
  if (headline && (opts.usedHeadlines ?? []).some((h) => plainWords(h) === plainWords(headline))) out.push(`the headline "${headline}" is already another job site ad's: write a different one`);
  if (primary && (opts.usedOpenings ?? []).some((o) => plainWords(o) === plainWords(firstSentence(primary)))) out.push(`the first sentence "${firstSentence(primary)}" already opens another job site ad: open another way`);
  const missing = workWords(opts.what).filter((w) => !new RegExp(`\\b${w}`, "i").test(primary));
  if (primary && missing.length) out.push(`the primary text doesn't name the work as the owner does: say "${missing.join('", "')}"`);
  if (narrates(primary)) out.push("the primary text describes the video: speak to the homeowner about their home instead (what they want or are tired of, one reason, the free quote)");
  if (opts.animated && LIVE_FOOTAGE.test([title, headline, primary].join(" ")))
    out.push("the words pass the clip off as footage of the work happening; it is a finished job's photo with camera movement: speak to the homeowner about their home instead");
  if (!SPEECH.includes(copy.speech as Speech)) out.push('no "speech" (crew, song or none)');
  out.push(...forbiddenIn([title, headline, primary].join(" ")));
  return out;
}


// ------------------------------------------------------------------ Editing a clip down to its good parts
//
// A job site clip used to run whole, from its first second (the owner, Nov 2026: "you have no clue where to edit
// the clips"). Now it is cut: the app looks through the clip (frames taken every second or two, and what is said
// when) and proposes the parts to keep, the opener first; the owner adjusts them; the ad is made from those only.

/** One part of a clip to keep, in seconds from its start. */
export interface Cut {
  from: number;
  to: number;
}
/** The shortest part worth keeping, the most parts, and how long an edit should run. */
export const CUT_MIN_SEC = 1;
export const CUT_PARTS_MAX = 8;
export const EDIT_MIN_SEC = 6;
export const EDIT_MAX_SEC = 30;
/** The longest clip that can be looked through and cut (an uncut clip still has to be FOOTAGE_MAX_SEC or less). */
export const CLIP_MAX_SEC = 600;

const tenth = (n: number) => Math.round(n * 10) / 10;

/** Parts as they are stored: within the clip, a tenth of a second fine, each at least a second, in the order given. */
export function cleanCuts(cuts: Array<Partial<Cut>> | undefined | null, durationSec: number): Cut[] {
  const end = Math.max(0, durationSec);
  const out: Cut[] = [];
  for (const c of cuts ?? []) {
    const from = tenth(Math.min(Math.max(0, Number(c.from)), end));
    const to = tenth(Math.min(Math.max(0, Number(c.to)), end));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to - from < CUT_MIN_SEC) continue;
    out.push({ from, to });
    if (out.length >= CUT_PARTS_MAX) break;
  }
  return out;
}

/** How long the parts run together. */
export const cutTotal = (cuts: Cut[]): number => tenth(cuts.reduce((n, c) => n + (c.to - c.from), 0));

/**
 * The words said inside the parts kept, timed on the cut clip: a word counts where its middle falls, and its time
 * moves to where its part now starts.
 */
export function wordsInCuts<W extends { text: string; start: number; end: number }>(words: W[], cuts: Cut[]): W[] {
  const out: W[] = [];
  let offset = 0;
  for (const c of cuts) {
    for (const w of words) {
      const mid = (w.start + w.end) / 2;
      if (mid < c.from || mid >= c.to) continue;
      out.push({ ...w, start: tenth(Math.max(w.start, c.from) - c.from + offset), end: tenth(Math.min(w.end, c.to) - c.from + offset) });
    }
    offset += c.to - c.from;
  }
  return out;
}

/** How often a frame is taken for a clip of this length, so the whole clip fits on a few sheets. */
/** The most frames taken from one clip: a clip of two minutes or less gets one a second. */
export const SCAN_FRAMES_MAX = 128;
export const scanEvery = (durationSec: number): number => Math.max(1, Math.ceil(durationSec / SCAN_FRAMES_MAX));

export const CUTS_MARK = "You are editing a clip filmed on a job site into a short ad";

/** The brief for proposing the parts of a clip to keep. The contact sheets follow it. */
export function cutsPrompt(input: { trade: string; durationSec: number; every: number; frames: number; seen?: string; lines: Array<{ voice: string; start: number; end: number }> }): string {
  const said = input.lines.length
    ? ["What is said in it, with the seconds each line runs:", ...input.lines.map((l) => `- ${l.start.toFixed(1)} to ${l.end.toFixed(1)}: ${l.voice}`)]
    : ["Nobody speaks in it."];
  return [
    `${CUTS_MARK} for Facebook and Instagram, for a ${input.trade.toLowerCase()} company. The clip runs ${Math.round(input.durationSec)} seconds.`,
    `Frames from it are attached as contact sheets, one frame every ${input.every} second${input.every === 1 ? "" : "s"}, read left to right, top to bottom. Each frame is stamped with its time in seconds.`,
    input.seen ? `What the clip shows, as described when it was filed: ${input.seen.replace(/\s+/g, " ").slice(0, 400)}` : "",
    ...said,
    "",
    `Choose the parts to keep: 1 to 5 parts, ${EDIT_MIN_SEC} to ${EDIT_MAX_SEC} seconds together (a clip shorter than that: what is good in it).`,
    "- The FIRST part is the opener, and it decides whether anyone watches: the single most striking two to four seconds, wherever it is in the clip. Work visibly happening (paint going on, a spray gun moving, tape coming off) or the finished result filling the frame. Never a person walking in, a hand adjusting the camera, or a wide shot of nothing happening.",
    "- After the opener, the rest in the order they happen in the clip.",
    "- Keep: the work being done, the finish up close, the before turning into the after, a person speaking to the camera about the work.",
    "- Leave out: walking and setting up, the camera pointing at the floor or the ceiling, blur, dark stretches, long stretches where nothing changes, and mess that isn't the work.",
    "- Don't cut a spoken sentence in half: start and end a part in a pause in the speech.",
    "- You can only see still frames, so prefer stretches where the frames change from one to the next (something is happening) over ones where they look the same.",
    "",
    "- If the frames are plainly the wrong way up (a ceiling along the bottom, people hanging down from the top, everything on its side), also say how far to turn the picture clockwise to stand it upright: \"turn\": 180, 90 or 270. Leave it out when the clip is upright or you can't tell.",
    "",
    'Return only JSON: {"parts":[{"from":12,"to":15.5,"why":"spray going onto the doors"}],"note":"one plain sentence on what the edit shows"}',
  ]
    .filter((l, i, all) => l !== "" || all[i - 1] !== "")
    .join("\n");
}

/** Claude's proposed parts; null when the reply can't be read or keeps nothing. */
export function readCuts(reply: string, durationSec: number): { cuts: Cut[]; note?: string; turn?: 90 | 180 | 270 } | null {
  const out = parseJson<{ parts?: Array<Partial<Cut>>; note?: string; turn?: number }>(reply);
  if (!out) return null;
  const cuts = cleanCuts(out.parts, durationSec);
  if (cuts.length === 0) return null;
  // Never over the longest an edit may run: parts are dropped from the end.
  while (cuts.length > 1 && cutTotal(cuts) > EDIT_MAX_SEC + 5) cuts.pop();
  const note = typeof out.note === "string" ? out.note.replace(/\s+/g, " ").trim().slice(0, 200) : undefined;
  const turn = out.turn === 90 || out.turn === 180 || out.turn === 270 ? out.turn : undefined;
  return { cuts, ...(note ? { note } : {}), ...(turn ? { turn } : {}) };
}


export const UPRIGHT_MARK = "Decide which way up a phone video is";

/**
 * The brief for checking which way up a clip is, on its own (asked alongside the edit, the app missed an upside-down
 * clip). The frames follow it.
 */
export function uprightPrompt(): string {
  return [
    `${UPRIGHT_MARK}. Its frames are attached on a contact sheet, each stamped with its second. A phone held pointing up at a ceiling or a tall cabinet often records the picture upside down or on its side.`,
    "Look for what shows which way is down: people (heads above feet, arms reaching up to high things, not hanging down from the top of the frame), floors and ceilings (a floor with things standing on it is at the bottom; a ceiling with lights or vents is at the top), cabinets and doors (upper cabinets meet the ceiling at the top; base cabinets and baseboards sit on the floor), and anything hanging, pouring or resting.",
    "Ignore the time stamps: they are always printed upright.",
    'Answer with JSON only: {"turn": 0, "sure": true, "why": "one short sentence on what shows it"}',
    "turn is how far to turn the picture CLOCKWISE to stand it upright: 0 (already upright), 180 (upside down), 90 or 270 (on its side). Set sure to false when the frames don't settle it (a shot straight up or down, a close-up of a surface).",
  ].join("\n");
}

/** Claude's answer on which way up a clip is; a turn only when it is sure. */
export function readUpright(reply: string): { turn: 0 | 90 | 180 | 270; sure: boolean; why?: string } | null {
  const out = parseJson<{ turn?: number; sure?: boolean; why?: string }>(reply);
  if (!out) return null;
  const turn = out.turn === 90 || out.turn === 180 || out.turn === 270 ? out.turn : 0;
  const why = typeof out.why === "string" ? out.why.replace(/\s+/g, " ").trim().slice(0, 200) : undefined;
  return { turn, sure: out.sure === true, ...(why ? { why } : {}) };
}


// ------------------------------------------------------------------ Finding the spraying and the shine
//
// The first edits kept whatever looked "striking" in a few stills: a hand opening a door, empty shelves. The owner
// wants spraying and the shiny finish (Nov 2026). So every frame is labelled for what it shows, and the edit is
// built in code from the runs of spraying and finish, leaving out seconds the scan measured as blurred or lurching.

/** What one frame of a clip shows: S spraying, F the finish, W other work, O leave out. */
export type FrameKind = "S" | "F" | "W" | "O";
export interface FrameLabel {
  kind: FrameKind;
  /** How good it looks, 0 to 3. */
  score: number;
}
export type ClipRating = "good" | "thin" | "none";

/** The brief for labelling a clip's frames. It opens as the old edit brief did, so it is recognised the same way. */
export function labelsPrompt(input: { trade: string; durationSec: number; every: number; frames: number; seen?: string }): string {
  return [
    `${CUTS_MARK} for Facebook and Instagram, for a ${input.trade.toLowerCase()} company. The clip runs ${Math.round(input.durationSec)} seconds.`,
    `Its frames are attached as contact sheets, one frame every ${input.every} second${input.every === 1 ? "" : "s"}, read left to right, top to bottom. Each frame is stamped with its time in seconds. There are ${input.frames} frames.`,
    input.seen ? `What the clip shows, as described when it was filed: ${input.seen.replace(/\s+/g, " ").slice(0, 300)}` : "",
    "",
    "The ad will show only two things: paint or finish being SPRAYED, and the FINISH itself looking good. Label every frame as one of:",
    '- "S" spraying: a spray gun in use, with paint, stain or clear coat visibly going onto a surface, or mist in the air in front of the work.',
    '- "F" finish: a freshly sprayed or finished surface filling most of the frame, wet or glossy, with shine or reflection you can see. The surface is the subject, not a person.',
    '- "W" other work: masking, sanding, filling, setting up equipment, a gun held but not spraying.',
    '- "O" leave out: walking, the camera pointing at the floor, ceiling or a wall, a hand opening a door or drawer, empty shelves or the inside of a cabinet, a person or face filling the frame, clutter, blur, anything else.',
    "Be strict. A gun in someone's hand that isn't spraying is W, not S. A cabinet that is simply there, dry and unlit, is O, not F.",
    "Give each frame a score from 0 to 3 for how good it looks as an ad: 3 the spray or the shine is unmistakable and well framed; 2 clear; 1 you can tell but it is weak; 0 not worth showing.",
    "",
    'Return only JSON, one entry per frame in order, as [second, label, score]: {"frames":[[0,"O",0],[1,"S",3],[2,"S",2]],"note":"one plain sentence on what the best of it shows"}',
  ]
    .filter((l, i, all) => l !== "" || all[i - 1] !== "")
    .join("\n");
}

/** Claude's labels, one per frame in order (a frame it skipped is left out); null when the reply can't be read. */
export function readLabels(reply: string, frames: number, every: number): { labels: FrameLabel[]; note?: string } | null {
  const out = parseJson<{ frames?: unknown[]; note?: string }>(reply);
  if (!out || !Array.isArray(out.frames) || out.frames.length === 0) return null;
  const labels: FrameLabel[] = Array.from({ length: frames }, () => ({ kind: "O" as FrameKind, score: 0 }));
  let read = 0;
  for (const row of out.frames) {
    if (!Array.isArray(row)) continue;
    const i = Math.round(Number(row[0]) / every);
    const kind = String(row[1] ?? "").toUpperCase();
    if (!Number.isInteger(i) || i < 0 || i >= frames || !["S", "F", "W", "O"].includes(kind)) continue;
    labels[i] = { kind: kind as FrameKind, score: Math.max(0, Math.min(3, Math.round(Number(row[2]) || 0))) };
    read++;
  }
  if (read === 0) return null;
  const note = typeof out.note === "string" ? out.note.replace(/\s+/g, " ").trim().slice(0, 200) : undefined;
  return { labels, ...(note ? { note } : {}) };
}

/** Labels as stored on the clip: a letter and a score per frame ("S3F2O0…"), and read back. */
export const packLabels = (labels: FrameLabel[]): string => labels.map((l) => `${l.kind}${l.score}`).join("");
export const unpackLabels = (packed: string | undefined): FrameLabel[] =>
  (packed?.match(/[SFWO][0-3]/g) ?? []).map((x) => ({ kind: x[0] as FrameKind, score: Number(x[1]) }));

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/**
 * The frames the scan measured as not worth showing whatever they are of: much blurrier than the clip's usual, or
 * changed so much from the second before that the camera was swinging (both relative to the clip, since phones differ).
 */
export function shakyFrames(frames: number, blur?: number[], motion?: number[]): boolean[] {
  const b = median(blur ?? []);
  const m = median(motion ?? []);
  return Array.from({ length: frames }, (_, i) => {
    const blurry = blur?.[i] !== undefined && b > 0 && blur[i] > b * 1.6 && blur[i] > b + 1.5;
    const lurch = motion?.[i] !== undefined && motion[i] > Math.max(m * 3, 40);
    return blurry || lurch;
  });
}

/** How long one part of the edit may run, how long the edit runs, and how much spraying and finish makes a clip good. */
export const PART_MIN_SEC = 2;
export const PART_MAX_SEC = 6;
export const SMART_EDIT_MAX_SEC = 20;
export const GOOD_CLIP_SEC = 8;
export const THIN_CLIP_SEC = 3;

/** No second shown twice: where two parts overlap (a short run stretched into the next), the later-starting one starts after the other ends. */
function apart<T extends { from: number; to: number }>(parts: T[]): T[] {
  const out = parts.map((p) => ({ ...p }));
  const inTime = [...out].sort((a, b) => a.from - b.from);
  for (let i = 1; i < inTime.length; i++) if (inTime[i].from < inTime[i - 1].to) inTime[i].from = Math.min(inTime[i].to, inTime[i - 1].to);
  return out;
}

interface Run {
  kind: FrameKind;
  from: number;
  to: number;
  score: number;
}

/** Runs of frames of one kind in a row (scored 1 or more, not shaky), each as the seconds it covers and its average score. */
function runsOf(labels: FrameLabel[], every: number, shaky: boolean[], kinds: FrameKind[], durationSec: number): Run[] {
  const runs: Run[] = [];
  let at = -1;
  const close = (end: number) => {
    if (at < 0) return;
    const part = labels.slice(at, end);
    // Each frame stands for the seconds around it: the run ends half a step after its last frame.
    let from = at * every;
    let to = Math.min(durationSec, (end - 1) * every + every * 0.6);
    if (to - from < PART_MIN_SEC) to = Math.min(durationSec, from + Math.max(every * 0.9, PART_MIN_SEC * (every >= 2 ? 1 : 0.95)));
    let score = part.reduce((n, l) => n + l.score, 0) / part.length;
    // Too long: the stretch of it that scores best.
    const most = Math.max(1, Math.floor(PART_MAX_SEC / every));
    if (part.length > most) {
      let best = 0;
      let bestSum = -1;
      for (let i = 0; i + most <= part.length; i++) {
        const sum = part.slice(i, i + most).reduce((n, l) => n + l.score, 0);
        if (sum > bestSum) [best, bestSum] = [i, sum];
      }
      from = (at + best) * every;
      to = Math.min(durationSec, from + PART_MAX_SEC);
      score = bestSum / most;
    }
    if (to - from >= Math.min(PART_MIN_SEC, every) * 0.9) runs.push({ kind: labels[at].kind, from: tenth(from), to: tenth(to), score });
    at = -1;
  };
  // A single frame between two frames of the kind wanted doesn't break the run when it is other work, or the same
  // kind scored 0 (the gun still on, the framing off for a second): the ad plays through rather than jump-cutting.
  const wanted = (i: number) => i >= 0 && i < labels.length && kinds.includes(labels[i].kind) && labels[i].score >= 1 && !shaky[i];
  const bridge = (i: number) => !shaky[i] && (labels[i].kind === "W" || kinds.includes(labels[i].kind)) && wanted(i - 1) && wanted(i + 1) && labels[i - 1].kind === labels[i + 1].kind;
  labels = labels.map((l, i) => (!wanted(i) && bridge(i) ? { kind: labels[i - 1].kind, score: 1 } : l));
  labels.forEach((l, i) => {
    const ok = kinds.includes(l.kind) && l.score >= 1 && !shaky[i];
    if (ok && at >= 0 && labels[at].kind !== l.kind) close(i);
    if (ok && at < 0) at = i;
    if (!ok) close(i);
  });
  close(labels.length);
  return runs;
}

/**
 * The edit, built from the labels: it opens on the best spraying, keeps more spraying in the order it happened, and
 * ends on the best of the finish. Nothing is padded: a clip with little of either gets a short edit and a low rating.
 * With no spraying or finish at all, the best of the other work is kept so there is something to start from.
 */
export function buildCuts(labels: FrameLabel[], every: number, durationSec: number, blur?: number[], motion?: number[]): { cuts: Cut[]; rating: ClipRating; spraySec: number; finishSec: number } {
  const shaky = shakyFrames(labels.length, blur, motion);
  const secOf = (kind: FrameKind) => labels.filter((l, i) => l.kind === kind && l.score >= 1 && !shaky[i]).length * every;
  const spraySec = secOf("S");
  const finishSec = secOf("F");
  const rating: ClipRating = spraySec + finishSec >= GOOD_CLIP_SEC ? "good" : spraySec + finishSec >= THIN_CLIP_SEC ? "thin" : "none";
  // The best first: how good it looks, weighted by how long it runs (a strong second beats a weak six, but of two
  // as strong the longer one makes the steadier ad).
  const worth = (r: Run) => r.score * Math.sqrt(r.to - r.from);
  const byScore = (a: Run, b: Run) => worth(b) - worth(a) || a.from - b.from;
  const spray = runsOf(labels, every, shaky, ["S"], durationSec).sort(byScore);
  const finish = runsOf(labels, every, shaky, ["F"], durationSec).sort(byScore);
  let opener = spray[0] ?? finish[0];
  let closer: Run | undefined = spray[0] ? finish[0] : finish[1];
  let rest = (spray[0] ? spray.slice(1) : []).slice(0, 3);
  if (!opener) {
    const work = runsOf(labels, every, shaky, ["W"], durationSec).sort(byScore);
    opener = work[0];
    rest = work.slice(1, 3);
    closer = undefined;
  }
  if (!opener) return { cuts: [], rating, spraySec, finishSec };
  // The opener first, then the rest as they happened, then the finish; never over the longest an edit may run.
  const picked: Run[] = [opener];
  let total = opener.to - opener.from;
  const room = (r: Run) => total + (r.to - r.from) <= SMART_EDIT_MAX_SEC;
  const closing = closer && room(closer) ? closer : undefined;
  if (closing) total += closing.to - closing.from;
  const middle: Run[] = [];
  for (const r of rest) {
    if (!room(r)) continue;
    middle.push(r);
    total += r.to - r.from;
  }
  picked.push(...middle.sort((a, b) => a.from - b.from));
  if (closing) picked.push(closing);
  return { cuts: cleanCuts(apart(picked), durationSec), rating, spraySec, finishSec };
}
