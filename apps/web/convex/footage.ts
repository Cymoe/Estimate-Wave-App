// Job site videos: a clip from the Library runs as the ad, as it was shot (lib/footage.ts says what is added to it).
//
// "Make a job site ad" on a video in Ops → Ads → Library starts it. ElevenLabs writes down what is said in the
// clip and when, which becomes the captions; Claude writes the title, headline and text around it, following the
// trade's best competitor ad on file; and the ad goes to be drawn in two sizes with the clip's own sound, like any
// other ad. It is approved in Ops → Ads → This week like the rest.

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { fail, nowIso, requireStaff } from "./lib/access";
import { ANY_SCOPE, creativeName, parseJson, tradeOf, weekOf } from "./lib/ads";
import { callClaude } from "./lib/claude";
import { SHOWCASE_SCENE_SEC, sceneLines, scenesIn, showcaseProblems, showcasePrompt, type ShowcaseCopy } from "./lib/footage";
import { WHAT_IT_IS_MAX, firstSentence,
  CLIP_MAX_SEC,
  FOOTAGE_MAX_SEC,
  cleanCuts,
  cutTotal,
  fitPrimary,
  fitTitle,
  footageProblems,
  footagePrompt,
  linesFromHeard,
  buildCuts,
  labelsPrompt,
  packLabels,
  readLabels,
  readUpright,
  scanEvery,
  uprightPrompt,
  wordsInCuts,
  type FootageCopy,
} from "./lib/footage";
import { consumerBrand } from "./lib/support";
import { heardWords } from "./voiceActors";

/** The model the ad maker writes with. */
const AD_MODEL = "claude-sonnet-5-5";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Starts a job site ad from a video in the Library: its own batch, built on the trade's best competitor ad. */
export const make = mutation({
  args: { assetId: v.id("adAssets") },
  handler: async (ctx, { assetId }) => await startFootage(ctx, assetId, (await requireStaff(ctx))._id),
});

/** The same from a cloud session (the deploy workflow), to check an edit on the live library. */
export const makeOutside = internalMutation({
  args: { assetId: v.id("adAssets") },
  handler: async (ctx, { assetId }) => await startFootage(ctx, assetId),
});

async function startFootage(ctx: MutationCtx, assetId: Id<"adAssets">, startedBy?: Id<"users">) {
  {
    const asset = await ctx.db.get(assetId);
    if (!asset) fail("NOT_FOUND", "That video isn't in the library");
    if (asset.kind !== "video") fail("INVALID", "A job site ad is made from a video");
    // Cut to its good parts, it is as long as those; uncut, it runs whole.
    const cuts = cleanCuts(asset.cuts, asset.durationSec ?? 0);
    const runs = cuts.length ? cutTotal(cuts) : asset.durationSec;
    if (runs && runs > FOOTAGE_MAX_SEC)
      fail("INVALID", cuts.length ? `The parts you kept run ${Math.round(runs)} seconds. Keep ${FOOTAGE_MAX_SEC} seconds or less` : `That clip runs ${Math.round(runs)} seconds. Choose the parts to keep first (Create ads → Video → Job site clip)`);
    const trade = tradeOf(asset.trade);
    const scope = asset.tags.find((t) => trade.scopes.includes(t)) ?? ANY_SCOPE;
    // No competitor ad is followed (the owner, Nov 2026): the words are written from the clip alone.
    const hookId = await ctx.db.insert("adHooks", {
      family: "proof",
      scope,
      trade: trade.slug,
      textEn: `Job site video: ${asset.fileName}`.slice(0, 220),
      // Never drafted on its own by the weekly run: it belongs to this clip.
      active: false,
      uses: 0,
      wins: 0,
      losses: 0,
      createdAt: nowIso(),
      photoId: assetId,
    });
    const batchId = await ctx.db.insert("adBatches", { trade: trade.slug, weekOf: weekOf(new Date()), status: "drafting", startedBy, createdAt: nowIso() });
    await ctx.scheduler.runAfter(0, internal.footage.write, { batchId, hookId, assetId });
    return { batchId };
  }
}

/** Everything the words are written from: the clip, what Claude saw in it, and the competitor ad to follow. */
export const writeInput = internalQuery({
  args: { hookId: v.id("adHooks"), assetId: v.id("adAssets") },
  handler: async (ctx, { hookId, assetId }) => {
    const asset = await ctx.db.get(assetId);
    const hook = await ctx.db.get(hookId);
    if (!asset || !hook) return null;
    const settings = (await ctx.db.query("adSettings").take(1))[0];
    // What the job site ads made before this one say, so this one opens another way (three remakes came back with one
    // headline between them, Nov 2026).
    const earlier = (await ctx.db.query("adCreatives").order("desc").take(300)).filter((c) => c.design?.style === "footage" && c.status !== "failed");
    const usedHeadlines = [...new Set(earlier.map((c) => c.script.headline.trim()).filter(Boolean))].slice(0, 12);
    const usedOpenings = [...new Set(earlier.map((c) => firstSentence(c.script.primaryText)).filter(Boolean))].slice(0, 12);
    return {
      usedHeadlines,
      usedOpenings,
      storageId: asset.storageId,
      durationSec: asset.durationSec,
      cuts: cleanCuts(asset.cuts, asset.durationSec ?? 0),
      turn: asset.turn,
      whatItIs: asset.whatItIs,
      // Made with AI from one of our photos: written about as that, never as the crew at work.
      animated: Boolean(asset.animatedFrom),
      // What the kept parts show, in the app's own words when it chose them, and the clip's frames to look at.
      cutsNote: asset.cutsBy === "app" ? asset.cutsNote : undefined,
      sheets: await Promise.all((asset.scan?.sheets ?? []).map(async (id) => (await ctx.storage.getUrl(id)) ?? "")),
      scanEvery: asset.scan?.every,
      scanPer: asset.scan?.per,
      seen: asset.description,
      posterUrl: asset.posterStorageId ? ((await ctx.storage.getUrl(asset.posterStorageId)) ?? undefined) : undefined,
      trade: tradeOf(asset.trade).label,
      town: settings?.researchMarkets?.[0] ?? "",
      brand: consumerBrand(),
    };
  },
});

/** The clip's two sizes, ready to be drawn: the clip is the picture and the voice, what is said in it the captions. */
export const addFootage = internalMutation({
  args: {
    batchId: v.id("adBatches"),
    hookId: v.id("adHooks"),
    assetId: v.id("adAssets"),
    copy: v.object({ title: v.string(), headline: v.string(), primaryText: v.string() }),
    lines: v.array(v.object({ voice: v.string(), start: v.number(), end: v.number(), words: v.array(v.object({ text: v.string(), start: v.number(), end: v.number() })) })),
    durationSec: v.number(),
    muteClip: v.optional(v.boolean()),
    cuts: v.optional(v.array(v.object({ from: v.number(), to: v.number() }))),
    turn: v.optional(v.union(v.literal(90), v.literal(180), v.literal(270))),
    showcase: v.optional(v.boolean()),
  },
  handler: async (ctx, { batchId, hookId, assetId, copy, lines, durationSec, muteClip, cuts, turn, showcase }) => {
    const asset = await ctx.db.get(assetId);
    if (!asset) throw new Error("The video left the library");
    const script = {
      voice: lines.map((l) => l.voice).join(" "),
      onScreen: [copy.title],
      headline: copy.headline,
      primaryText: copy.primaryText,
      shots: lines.map((l) => ({ assetId, voice: l.voice, onScreen: "", start: l.start, end: l.end, words: l.words })),
    };
    const now = new Date();
    const ids: Id<"adCreatives">[] = [];
    // The test: each size also drawn with Tesseract, same clip and words, to compare (Settings → Tesseract).
    const settings = (await ctx.db.query("adSettings").take(1))[0];
    // A showcase is drawn by Remotion only: its lines and music are Remotion's.
    const engines = showcase || settings?.tesseractFootage === false ? [undefined] : [undefined, "tesseract" as const];
    for (const engine of engines)
    for (const ratio of ["9x16", "4x5"] as const) {
      const base = `${creativeName(hookId, ratio, now)}${engine ? "_tx" : ""}`;
      let name = base;
      for (let n = 2; (await ctx.db.query("adCreatives").withIndex("by_name", (q) => q.eq("name", name)).first()) !== null; n++) name = `${base}_${n}`;
      ids.push(
        await ctx.db.insert("adCreatives", {
          batchId,
          hookId,
          ratio,
          name,
          script,
          design: { style: "footage", title: copy.title, ...(engine ? { engine } : {}), ...(muteClip ? { muteClip: true } : {}), ...(cuts?.length ? { cuts } : {}), ...(turn ? { turn } : {}), ...(showcase ? { showcase: true } : {}) },
          assetIds: [assetId],
          // The clip's own sound is the voice.
          audioStorageId: asset.storageId,
          audioDurationSec: durationSec,
          status: "voiced",
          createdAt: nowIso(),
        }),
      );
    }
    await ctx.db.patch(assetId, { uses: (asset.uses ?? 0) + 1, lastUsedAt: nowIso() });
    const hook = await ctx.db.get(hookId);
    if (hook) await ctx.db.patch(hookId, { uses: hook.uses + 1, lastUsedAt: nowIso() });
    return ids;
  },
});

/** Hears the clip, writes the words around it, checks them, and sends the ad to be drawn. One retry with the problems named. */
export const write = internalAction({
  args: { batchId: v.id("adBatches"), hookId: v.id("adHooks"), assetId: v.id("adAssets") },
  handler: async (ctx, { batchId, hookId, assetId }) => {
    try {
      const input = await ctx.runQuery(internal.footage.writeInput, { hookId, assetId });
      if (!input) throw new Error("The video is gone from the library");
      const clip = await ctx.storage.get(input.storageId);
      if (!clip) throw new Error("The video's file is gone");
      // Made with AI from our own photos: not a job site clip, an AI showcase (silent, music, a line per scene).
      if (input.animated) {
        const durationSec = Math.round((input.durationSec ?? SHOWCASE_SCENE_SEC) * 100) / 100;
        if (durationSec > 60.5) throw new Error(`The clip runs ${Math.round(durationSec)} seconds. A showcase runs a minute or less`);
        const scenes = scenesIn(durationSec);
        const prompt = showcasePrompt({ brand: input.brand, trade: input.trade, scenes, seen: input.seen, what: input.whatItIs, usedHeadlines: input.usedHeadlines, usedOpenings: input.usedOpenings });
        const content: unknown[] = [{ type: "text", text: prompt }, ...(input.posterUrl ? [{ type: "image", source: { type: "url", url: input.posterUrl } }] : [])];
        let problems: string[] = [];
        let copy: ShowcaseCopy | null = null;
        for (let attempt = 0; attempt < 2 && !copy; attempt++) {
          const ask = attempt === 0 ? content : [...content, { type: "text", text: `Your last answer had these problems: ${problems.join("; ")}. Fix them and answer again with JSON only.` }];
          const reply = await callClaude({ model: AD_MODEL, max_tokens: 2000, messages: [{ role: "user", content: ask }] });
          const plan = parseJson<ShowcaseCopy>(reply.content.map((b) => (typeof b.text === "string" ? b.text : "")).join(""));
          if (plan && typeof plan.title === "string") plan.title = fitTitle(plan.title);
          if (plan && typeof plan.primaryText === "string") plan.primaryText = fitPrimary(plan.primaryText);
          problems = showcaseProblems(plan, { scenes, what: input.whatItIs, usedHeadlines: input.usedHeadlines, usedOpenings: input.usedOpenings });
          if (problems.length === 0) copy = { title: plan!.title.trim(), headline: plan!.headline.trim(), primaryText: plan!.primaryText.trim(), lines: plan!.lines.map((l) => l.trim()) };
        }
        if (!copy) throw new Error(`The words for the showcase still broke the rules: ${problems.join("; ")}`);
        const { lines, ...words } = copy;
        await ctx.runMutation(internal.footage.addFootage, { batchId, hookId, assetId, copy: words, lines: sceneLines(lines, durationSec), durationSec, muteClip: true, showcase: true, ...(input.turn ? { turn: input.turn } : {}) });
        await ctx.scheduler.runAfter(0, internal.ads.startRenders, {});
        return;
      }
      const all = await heardWords(clip);
      // Cut to its good parts: only what is said in them is captioned, timed on the cut clip, and the ad is as long as they are.
      const cut = input.cuts.length > 0;
      const heard = cut ? wordsInCuts(all, input.cuts) : all;
      const lines = linesFromHeard(heard);
      const lastWord = lines.length ? lines[lines.length - 1].end : 0;
      const durationSec = cut ? cutTotal(input.cuts) : Math.round(Math.max(input.durationSec ?? 0, lastWord + 0.5, 3) * 100) / 100;
      if (durationSec > 90.5) throw new Error(`The clip runs ${Math.round(durationSec)} seconds. Trim it to 90 seconds or less`);
      // Cut, the ad shows only the kept parts: the words are written about those (the first headline written for a cut
      // clip was about the messy room it no longer showed), from the frames of the kept parts, not the clip's poster.
      const keptCuts: Array<{ from: number; to: number }> = input.cuts;
      const parts = keptCuts.map((c) => `${c.from} to ${c.to}`).join(", ");
      const seen = cut
        ? `The ad shows ONLY these seconds of the clip, in this order: ${parts}.${input.cutsNote ? ` ${input.cutsNote}` : ""} Write about what those parts show and nothing else in the clip.${input.seen ? ` (The whole clip, most of which is cut: ${input.seen})` : ""}`
        : input.seen;
      const prompt = footagePrompt({ brand: input.brand, trade: input.trade, town: input.town, heard: lines.map((l) => l.voice).join(" "), seen, what: input.whatItIs, usedHeadlines: input.usedHeadlines, usedOpenings: input.usedOpenings, animated: input.animated });
      // The sheets that hold the kept parts' frames (each frame is stamped with its second), two at most.
      const kept = cut && input.scanEvery && input.scanPer ? [...new Set(keptCuts.map((c) => Math.floor(Math.round(c.from / input.scanEvery!) / input.scanPer!)))].slice(0, 2).map((i) => input.sheets[i] as string).filter(Boolean) : [];
      const pictures = kept.length
        ? [{ type: "text", text: `Frames from the clip, each stamped with its second. Look only at the ones within ${parts}:` }, ...kept.map((url: string) => ({ type: "image", source: { type: "url", url } }))]
        : input.posterUrl
          ? [{ type: "image", source: { type: "url", url: input.posterUrl } }]
          : [];
      const content: unknown[] = [{ type: "text", text: prompt }, ...pictures];
      let problems: string[] = [];
      let copy: FootageCopy | null = null;
      for (let attempt = 0; attempt < 2 && !copy; attempt++) {
        const ask = attempt === 0 ? content : [...content, { type: "text", text: `Your last answer had these problems: ${problems.join("; ")}. Fix them and answer again with JSON only.` }];
        const reply = await callClaude({ model: AD_MODEL, max_tokens: 2000, messages: [{ role: "user", content: ask }] });
        const text = reply.content.map((b) => (typeof b.text === "string" ? b.text : "")).join("");
        const plan = parseJson<FootageCopy>(text);
        // The title only names the ad: one that runs over is cut to fit, not sent back.
        if (plan && typeof plan.title === "string") plan.title = fitTitle(plan.title);
        // The text above it, a little over: cut at the end of a sentence that fits.
        if (plan && typeof plan.primaryText === "string") plan.primaryText = fitPrimary(plan.primaryText);
        problems = footageProblems(plan, { what: input.whatItIs, usedHeadlines: input.usedHeadlines, usedOpenings: input.usedOpenings, animated: input.animated });
        if (problems.length === 0) copy = { title: plan!.title.trim(), headline: plan!.headline.trim(), primaryText: plan!.primaryText.trim(), speech: plan!.speech };
      }
      if (!copy) throw new Error(`The words for the video still broke the rules: ${problems.join("; ")}`);
      // No captions on a job site clip, ever (the owner, Nov 2026: one ad captioned the crew's background chatter).
      // What is heard is still read, only to tell a song from talk: a clip with a song in it plays silent (a
      // copyrighted song gets an ad muted or blocked). No music of ours is added.
      const { speech, ...words } = copy;
      await ctx.runMutation(internal.footage.addFootage, { batchId, hookId, assetId, copy: words, lines: [], durationSec, muteClip: speech === "song", ...(cut ? { cuts: input.cuts } : {}), ...(input.turn ? { turn: input.turn } : {}) });
      await ctx.scheduler.runAfter(0, internal.ads.startRenders, {});
    } catch (e) {
      await ctx.runMutation(internal.ads.failBatch, { batchId, error: `The job site ad couldn't be made: ${errText(e)}` });
    }
  },
});


// ------------------------------------------------------------------ Looking through a clip and choosing its good parts
//
// 1. The clip is looked through: the clips runner (.github/workflows/ads-clips.yml, ads-video/scripts/scan-clips.mjs)
//    takes a frame every second or two with ffmpeg and stores them as contact sheets (scanClaim, scanDone).
// 2. The app proposes the parts to keep (proposeCuts): Claude is shown the sheets and what is said when.
// 3. The owner sees them over the clip and changes them (clipForEdit, setCuts), or asks for a new proposal.
// 4. The ad is made from those parts only (make, write above).

/** Asks GitHub to run the clips runner, which also looks through clips. Nothing without ADS_RENDER_TOKEN. */
export const startScan = internalAction({
  args: {},
  handler: async () => {
    const token = process.env.ADS_RENDER_TOKEN;
    if (!token) return { started: false };
    const repo = process.env.ADS_RENDER_REPO ?? "Cymoe/Estimate-Wave-App";
    const ref = process.env.ADS_RENDER_REF ?? "fieldquote-convex";
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/ads-clips.yml/dispatches`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "ad-maker" },
      body: JSON.stringify({ ref }),
    });
    if (!res.ok) console.error("start clip scan", res.status, (await res.text()).slice(0, 200));
    return { started: res.ok };
  },
});

/** How many clips wait to be looked through: what the watcher counts as work, with the ads to draw (ads:waitingCount). */
export const scanWaitingCount = internalQuery({
  args: {},
  handler: async (ctx) =>
    (await ctx.db.query("adAssets").withIndex("by_kind", (q) => q.eq("kind", "video")).take(1000)).filter((a) => a.scanAskedAt && !a.scan && (a.durationSec ?? 0) <= CLIP_MAX_SEC).length,
});

/** The runner asks for clips to look through: ones asked for, not yet looked through and short enough. */
export const scanClaim = internalMutation({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => {
    const waiting = (await ctx.db.query("adAssets").withIndex("by_kind", (q) => q.eq("kind", "video")).take(1000)).filter(
      (a) => a.scanAskedAt && !a.scan && (a.durationSec ?? 0) <= CLIP_MAX_SEC,
    );
    const out: Array<{ id: Id<"adAssets">; url: string; durationSec: number; every: number; turn?: number }> = [];
    for (const a of waiting.slice(0, Math.max(1, Math.min(10, limit)))) {
      const url = await ctx.storage.getUrl(a.storageId);
      if (!url) continue;
      out.push({ id: a._id, url, durationSec: a.durationSec ?? 0, every: scanEvery(a.durationSec ?? 0), ...(a.turn ? { turn: a.turn } : {}) });
    }
    return out;
  },
});

/** The runner hands in a clip's contact sheets (or says why it couldn't); the app then proposes the parts to keep. */
export const scanDone = internalMutation({
  args: {
    id: v.id("adAssets"),
    sheets: v.optional(v.array(v.id("_storage"))),
    every: v.optional(v.number()),
    frames: v.optional(v.number()),
    cols: v.optional(v.number()),
    per: v.optional(v.number()),
    tileW: v.optional(v.number()),
    tileH: v.optional(v.number()),
    durationSec: v.optional(v.number()),
    blur: v.optional(v.array(v.number())),
    motion: v.optional(v.array(v.number())),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { id, sheets, every, frames, cols, per, tileW, tileH, durationSec, blur, motion, error }) => {
    const a = await ctx.db.get(id);
    if (!a) {
      for (const s of sheets ?? []) await ctx.storage.delete(s);
      return;
    }
    if (!sheets?.length || !every || !frames || !cols || !per || !tileW || !tileH) {
      await ctx.db.patch(id, { scanAskedAt: undefined, cutsError: (error ?? "The clip couldn't be looked through").slice(0, 300) });
      return;
    }
    for (const old of a.scan?.sheets ?? []) await ctx.storage.delete(old);
    await ctx.db.patch(id, { scan: { every, frames, cols, per, tileW, tileH, sheets, at: nowIso(), ...(blur?.length ? { blur } : {}), ...(motion?.length ? { motion } : {}) }, cutsError: undefined, ...(durationSec && !a.durationSec ? { durationSec } : {}) });
    // First, which way up it is (once): a clip found upside down is turned and looked through again before its
    // parts are chosen, so they are chosen from upright frames.
    if (!a.turnCheckedAt && !a.turn && a.turnBy !== "person") {
      await ctx.scheduler.runAfter(0, internal.footage.checkUpright, { assetId: id });
      return;
    }
    // The owner's own parts are never replaced by a proposal; nor are parts already chosen, when the clip was only
    // looked through again after being turned upright (the times are the same either way up).
    if (a.cutsBy !== "person" && !(a.cuts && a.turn)) await ctx.scheduler.runAfter(0, internal.footage.proposeCuts, { assetId: id });
  },
});

export const cutsInput = internalQuery({
  args: { assetId: v.id("adAssets") },
  handler: async (ctx, { assetId }) => {
    const a = await ctx.db.get(assetId);
    if (!a || a.kind !== "video" || !a.scan) return null;
    const sheets: string[] = [];
    for (const s of a.scan.sheets) {
      const url = await ctx.storage.getUrl(s);
      if (url) sheets.push(url);
    }
    return {
      storageId: a.storageId,
      durationSec: a.durationSec ?? a.scan.frames * a.scan.every,
      every: a.scan.every,
      frames: a.scan.frames,
      seen: a.description,
      trade: tradeOf(a.trade).label,
      sheets,
      cutsBy: a.cutsBy,
      blur: a.scan.blur,
      motion: a.scan.motion,
    };
  },
});

/**
 * The app's own edit. Claude is shown the clip's frames and labels each one (spraying, the finish, other work, leave
 * out); the parts are then built from those labels in code (lib/footage.ts buildCuts): spraying first, the finish
 * last, shaky seconds left out. The clip is also rated by how much spraying and finish was found.
 */
export const proposeCuts = internalAction({
  args: { assetId: v.id("adAssets"), force: v.optional(v.boolean()) },
  handler: async (ctx, { assetId, force }) => {
    const input: {
      durationSec: number;
      every: number;
      frames: number;
      seen?: string;
      trade: string;
      sheets: string[];
      cutsBy?: "app" | "person";
      blur?: number[];
      motion?: number[];
    } | null = await ctx.runQuery(internal.footage.cutsInput, { assetId });
    if (!input || (input.cutsBy === "person" && !force)) return;
    try {
      const content: unknown[] = [
        { type: "text", text: labelsPrompt({ trade: input.trade, durationSec: input.durationSec, every: input.every, frames: input.frames, seen: input.seen }) },
        ...input.sheets.flatMap((url, i) => [
          { type: "text", text: `Sheet ${i + 1} of ${input.sheets.length}:` },
          { type: "image", source: { type: "url", url } },
        ]),
      ];
      let found: ReturnType<typeof readLabels> = null;
      for (let attempt = 0; attempt < 2 && !found; attempt++) {
        const reply = await callClaude({ model: AD_MODEL, max_tokens: 8000, messages: [{ role: "user", content }] });
        found = readLabels(reply.content.map((b) => (typeof b.text === "string" ? b.text : "")).join(""), input.frames, input.every);
      }
      if (!found) throw new Error("The clip's frames couldn't be read. Choose the parts yourself, or ask again.");
      const built = buildCuts(found.labels, input.every, input.durationSec, input.blur, input.motion);
      await ctx.runMutation(internal.footage.saveCuts, {
        assetId,
        cuts: built.cuts,
        note: found.note,
        labels: packLabels(found.labels),
        rating: built.rating,
        spraySec: built.spraySec,
        finishSec: built.finishSec,
      });
    } catch (e) {
      await ctx.runMutation(internal.footage.saveCuts, { assetId, error: errText(e) });
    }
  },
});

export const saveCuts = internalMutation({
  args: {
    assetId: v.id("adAssets"),
    cuts: v.optional(v.array(v.object({ from: v.number(), to: v.number() }))),
    note: v.optional(v.string()),
    error: v.optional(v.string()),
    labels: v.optional(v.string()),
    rating: v.optional(v.union(v.literal("good"), v.literal("thin"), v.literal("none"))),
    spraySec: v.optional(v.number()),
    finishSec: v.optional(v.number()),
  },
  handler: async (ctx, { assetId, cuts, note, error, labels, rating, spraySec, finishSec }) => {
    const a = await ctx.db.get(assetId);
    if (!a) return;
    if (!cuts) {
      await ctx.db.patch(assetId, { cutsError: (error ?? "No edit could be proposed").slice(0, 300) });
      return;
    }
    const clean = cleanCuts(cuts, a.durationSec ?? Infinity);
    await ctx.db.patch(assetId, {
      cuts: clean,
      cutsBy: "app",
      cutsNote: note,
      // Nothing worth keeping was found: said plainly, with nothing proposed.
      cutsError: clean.length === 0 ? "No spraying or finish was found in this clip. Choose the parts yourself if there is something worth showing." : undefined,
      labels,
      rating,
      spraySec,
      finishSec,
    });
  },
});

/**
 * A clip opened for editing: the clip, its frames, and the parts kept so far. Opening one that hasn't been looked
 * through is what asks for it (prepareClip).
 */
export const clipForEdit = query({
  args: { assetId: v.id("adAssets") },
  handler: async (ctx, { assetId }) => {
    await requireStaff(ctx);
    const a = await ctx.db.get(assetId);
    if (!a || a.kind !== "video") return null;
    const sheets: string[] = [];
    for (const s of a.scan?.sheets ?? []) sheets.push((await ctx.storage.getUrl(s)) ?? "");
    const durationSec = a.durationSec ?? (a.scan ? a.scan.frames * a.scan.every : 0);
    const cuts = cleanCuts(a.cuts, durationSec || Infinity);
    return {
      id: a._id,
      fileName: a.fileName,
      videoUrl: (await ctx.storage.getUrl(a.storageId)) ?? undefined,
      durationSec,
      scan: a.scan ? { every: a.scan.every, frames: a.scan.frames, cols: a.scan.cols, per: a.scan.per, tileW: a.scan.tileW, tileH: a.scan.tileH, sheets } : undefined,
      // Being looked through, or its parts being chosen, right now.
      looking: Boolean(a.scanAskedAt && !a.scan),
      choosing: Boolean(a.scan && !a.cuts && !a.cutsError),
      tooLong: durationSec > CLIP_MAX_SEC,
      cuts,
      // What the app made of each frame, and of the clip: for the marks under the frames and the rating.
      labels: a.labels,
      rating: a.rating,
      spraySec: a.spraySec,
      finishSec: a.finishSec,
      turn: a.turn ?? 0,
      turnedBy: a.turnBy,
      whatItIs: a.whatItIs ?? "",
      // Made with AI from one of our photos: which one, and the photos to choose it from (newest first).
      animatedFrom: a.animatedFrom ?? null,
      photos: (await ctx.db.query("adAssets").order("desc").take(400)).filter((p) => p.kind === "photo").map((p) => ({ id: p._id, fileName: p.fileName })),
      total: cutTotal(cuts),
      cutsBy: a.cutsBy,
      note: a.cutsNote,
      error: a.cutsError,
      canLook: Boolean(process.env.ADS_RENDER_TOKEN),
    };
  },
});

/** Has a clip looked through and its parts proposed, if that hasn't been done; `again` asks for a fresh proposal. */
export const prepareClip = mutation({
  args: { assetId: v.id("adAssets"), again: v.optional(v.boolean()) },
  handler: async (ctx, { assetId, again }) => {
    await requireStaff(ctx);
    const a = await ctx.db.get(assetId);
    if (!a || a.kind !== "video") fail("NOT_FOUND", "That video isn't in the library");
    if ((a.durationSec ?? 0) > CLIP_MAX_SEC) fail("INVALID", `That clip runs ${Math.round((a.durationSec ?? 0) / 60)} minutes. Upload one of ${CLIP_MAX_SEC / 60} minutes or less`);
    if (!a.scan) {
      // Asked again after a while (the runner missed it): the ask is renewed.
      const stale = !a.scanAskedAt || Date.now() - Date.parse(a.scanAskedAt) > 10 * 60_000;
      if (stale) {
        await ctx.db.patch(assetId, { scanAskedAt: nowIso(), cutsError: undefined });
        await ctx.scheduler.runAfter(0, internal.footage.startScan, {});
      }
      return { looking: true };
    }
    if (again || (!a.cuts && a.cutsError)) {
      await ctx.db.patch(assetId, { cuts: undefined, cutsBy: undefined, cutsNote: undefined, cutsError: undefined });
      await ctx.scheduler.runAfter(0, internal.footage.proposeCuts, { assetId, force: true });
    }
    return { looking: false };
  },
});

/** Turns a clip so it plays upright, and has it looked through again so its frames match. Its parts stay as they are. */
async function turnClip(ctx: MutationCtx, assetId: Id<"adAssets">, turn: 0 | 90 | 180 | 270, by: "app" | "person") {
  const a = await ctx.db.get(assetId);
  if (!a) return;
  for (const s of a.scan?.sheets ?? []) await ctx.storage.delete(s);
  await ctx.db.patch(assetId, { turn: turn === 0 ? undefined : turn, turnBy: by, scan: undefined, scanAskedAt: nowIso() });
  await ctx.scheduler.runAfter(0, internal.footage.startScan, {});
}

/** The owner turns a clip a quarter or a half turn further, clockwise, when it plays sideways or upside down. */
export const turnBy = mutation({
  args: { assetId: v.id("adAssets"), by: v.union(v.literal(90), v.literal(180)) },
  handler: async (ctx, { assetId, by }) => {
    await requireStaff(ctx);
    const a = await ctx.db.get(assetId);
    if (!a || a.kind !== "video") fail("NOT_FOUND", "That video isn't in the library");
    const turn = (((a.turn ?? 0) + by) % 360) as 0 | 90 | 180 | 270;
    await turnClip(ctx, assetId, turn, "person");
    return { turn };
  },
});

/** What a clip's work is, in the owner's words ("lacquer finish, kitchen cabinets"): ads made from it name the work from this. */
async function saveWhatItIs(ctx: MutationCtx, assetId: Id<"adAssets">, text: string) {
  const a = await ctx.db.get(assetId);
  if (!a || a.kind !== "video") fail("NOT_FOUND", "That video isn't in the library");
  const whatItIs = text.replace(/\s+/g, " ").trim().slice(0, WHAT_IT_IS_MAX);
  await ctx.db.patch(assetId, { whatItIs: whatItIs || undefined });
  return { whatItIs };
}

/**
 * Marks a Library video as made with AI from one of our own photos (the owner makes it in Higgsfield or the like from
 * a real job photo: a camera move, nothing invented), naming the photo; null takes the mark off.
 */
export const setAnimatedFrom = mutation({
  args: { assetId: v.id("adAssets"), photoId: v.union(v.id("adAssets"), v.null()) },
  handler: async (ctx, { assetId, photoId }) => {
    await requireStaff(ctx);
    const clip = await ctx.db.get(assetId);
    if (!clip || clip.kind !== "video") fail("NOT_FOUND", "That video is gone from the library");
    if (photoId) {
      const photo = await ctx.db.get(photoId);
      if (!photo || photo.kind !== "photo") fail("INVALID", "Choose the real photo of ours it was made from");
    }
    await ctx.db.patch(assetId, { animatedFrom: photoId ?? undefined });
    return null;
  },
});

export const setWhatItIs = mutation({
  args: { assetId: v.id("adAssets"), text: v.string() },
  handler: async (ctx, { assetId, text }) => {
    await requireStaff(ctx);
    return await saveWhatItIs(ctx, assetId, text);
  },
});

/** The same from the deployment, for several clips at once. */
export const setWhatItIsOutside = internalMutation({
  args: { assetIds: v.array(v.id("adAssets")), text: v.string() },
  handler: async (ctx, { assetIds, text }) => {
    for (const id of assetIds) await saveWhatItIs(ctx, id, text);
    return { set: assetIds.length };
  },
});

/** The owner's own parts: saved as given (within the clip, each at least a second), and never replaced by a proposal. */
export const setCuts = mutation({
  args: { assetId: v.id("adAssets"), cuts: v.array(v.object({ from: v.number(), to: v.number() })) },
  handler: async (ctx, { assetId, cuts }) => {
    await requireStaff(ctx);
    const a = await ctx.db.get(assetId);
    if (!a || a.kind !== "video") fail("NOT_FOUND", "That video isn't in the library");
    const clean = cleanCuts(cuts, a.durationSec ?? Infinity);
    if (clean.length === 0) fail("INVALID", "Keep at least one part of a second or more");
    if (cutTotal(clean) > FOOTAGE_MAX_SEC) fail("INVALID", `Those parts run ${Math.round(cutTotal(clean))} seconds. Keep ${FOOTAGE_MAX_SEC} seconds or less`);
    await ctx.db.patch(assetId, { cuts: clean, cutsBy: "person", cutsError: undefined });
    return { parts: clean.length, total: cutTotal(clean) };
  },
});

/** From the deployment: asks for every clip not yet looked through to be, and starts the runner. */
export const scanAll = internalMutation({
  args: {},
  handler: async (ctx) => {
    let asked = 0;
    for (const a of await ctx.db.query("adAssets").withIndex("by_kind", (q) => q.eq("kind", "video")).take(1000)) {
      if (a.scan || (a.durationSec ?? 0) > CLIP_MAX_SEC) continue;
      await ctx.db.patch(a._id, { scanAskedAt: nowIso(), cutsError: undefined });
      asked++;
    }
    if (asked) await ctx.scheduler.runAfter(0, internal.footage.startScan, {});
    return { asked };
  },
});

/** From the deployment: what every clip's edit looks like now, to check proposals. */
export const cutsReport = internalQuery({
  args: {},
  handler: async (ctx) =>
    await Promise.all((await ctx.db.query("adAssets").withIndex("by_kind", (q) => q.eq("kind", "video")).take(1000)).map(async (a) => ({
      id: a._id,
      url: await ctx.storage.getUrl(a.storageId),
      sheet: a.scan?.sheets[0] ? await ctx.storage.getUrl(a.scan.sheets[0]) : undefined,
      fileName: a.fileName,
      trade: a.trade,
      tags: a.tags,
      durationSec: a.durationSec,
      scanned: Boolean(a.scan),
      frames: a.scan?.frames,
      cuts: a.cuts,
      rating: a.rating,
      spraySec: a.spraySec,
      finishSec: a.finishSec,
      labels: a.labels,
      turn: a.turn,
      turnBy: a.turnBy,
      turnNote: a.turnNote,
      cutsBy: a.cutsBy,
      note: a.cutsNote,
      error: a.cutsError,
      description: (a.description ?? "").slice(0, 120),
    }))),
});


/** From the deployment: switches the old side-by-side drawing test for job site videos on or off (off: a clip makes two ads, not four). */
export const setCompareTest = internalMutation({
  args: { on: v.boolean() },
  handler: async (ctx, { on }) => {
    const row = (await ctx.db.query("adSettings").take(1))[0];
    if (!row) return { set: false };
    const was = row.tesseractFootage;
    await ctx.db.patch(row._id, { tesseractFootage: on });
    return { set: true, was };
  },
});


/** From the deployment: has the app propose its edit again for every looked-through clip the owner hasn't edited (after a change to how it edits). */
export const proposeAll = internalMutation({
  args: {},
  handler: async (ctx) => {
    let asked = 0;
    for (const a of await ctx.db.query("adAssets").withIndex("by_kind", (q) => q.eq("kind", "video")).take(1000)) {
      if (!a.scan || a.cutsBy === "person") continue;
      await ctx.scheduler.runAfter(asked * 4000, internal.footage.proposeCuts, { assetId: a._id });
      asked++;
    }
    return { asked };
  },
});


/**
 * Which way up a clip is, asked on its own from its frames. One the app is sure is upside down or on its side is
 * turned and looked through again (its parts are then chosen from upright frames); otherwise its parts are chosen.
 */
export const checkUpright = internalAction({
  args: { assetId: v.id("adAssets"), thenPropose: v.optional(v.boolean()) },
  handler: async (ctx, { assetId, thenPropose }) => {
    const input: { sheets: string[] } | null = await ctx.runQuery(internal.footage.cutsInput, { assetId });
    if (!input) return;
    let found: ReturnType<typeof readUpright> = null;
    try {
      const content: unknown[] = [{ type: "text", text: uprightPrompt() }, ...input.sheets.slice(0, 2).map((url) => ({ type: "image", source: { type: "url", url } }))];
      const reply = await callClaude({ model: AD_MODEL, max_tokens: 1000, messages: [{ role: "user", content }] });
      found = readUpright(reply.content.map((b) => (typeof b.text === "string" ? b.text : "")).join(""));
    } catch (e) {
      console.error("check which way up", errText(e));
    }
    await ctx.runMutation(internal.footage.saveUpright, { assetId, turn: found?.sure ? found.turn : 0, note: found ? `${found.sure ? "" : "Not sure. "}${found.why ?? ""}`.trim() : "Couldn't be checked", propose: thenPropose !== false });
  },
});

export const saveUpright = internalMutation({
  args: { assetId: v.id("adAssets"), turn: v.union(v.literal(0), v.literal(90), v.literal(180), v.literal(270)), note: v.optional(v.string()), propose: v.boolean() },
  handler: async (ctx, { assetId, turn, note, propose }) => {
    const a = await ctx.db.get(assetId);
    if (!a) return;
    await ctx.db.patch(assetId, { turnCheckedAt: nowIso(), turnNote: note });
    if (a.turnBy === "person" || a.turn) return;
    // Turned: it is looked through again, and scanDone then chooses its parts from the upright frames.
    if (turn) return await turnClip(ctx, assetId, turn, "app");
    if (propose && a.cutsBy !== "person" && !a.cuts) await ctx.scheduler.runAfter(0, internal.footage.proposeCuts, { assetId });
  },
});

/** From the deployment: checks which way up every looked-through clip is (ones the owner hasn't turned). */
export const checkAllUpright = internalMutation({
  args: {},
  handler: async (ctx) => {
    let asked = 0;
    for (const a of await ctx.db.query("adAssets").withIndex("by_kind", (q) => q.eq("kind", "video")).take(1000)) {
      if (!a.scan || a.turnBy === "person" || a.turn) continue;
      await ctx.scheduler.runAfter(asked * 3000, internal.footage.checkUpright, { assetId: a._id, thenPropose: false });
      asked++;
    }
    return { asked };
  },
});

/** From the deployment: turns one clip (as the owner's button does), to set right one the check got wrong. */
export const turnOutside = internalMutation({
  args: { assetId: v.id("adAssets"), turn: v.union(v.literal(0), v.literal(90), v.literal(180), v.literal(270)) },
  handler: async (ctx, { assetId, turn }) => {
    await turnClip(ctx, assetId, turn, "person");
    return { turn };
  },
});


/**
 * From the deployment, after a change to how clips are looked through: every clip is looked through again (its
 * frames taken afresh), and the app's own edits are made again from them. A clip's turn and the owner's own edits stay.
 */
export const rescanAll = internalMutation({
  args: {},
  handler: async (ctx) => {
    let asked = 0;
    for (const a of await ctx.db.query("adAssets").withIndex("by_kind", (q) => q.eq("kind", "video")).take(1000)) {
      if ((a.durationSec ?? 0) > CLIP_MAX_SEC) continue;
      for (const s of a.scan?.sheets ?? []) await ctx.storage.delete(s);
      await ctx.db.patch(a._id, {
        scan: undefined,
        scanAskedAt: nowIso(),
        cutsError: undefined,
        // Checked already (or turned): not asked again which way up it is.
        turnCheckedAt: a.turnCheckedAt ?? nowIso(),
        ...(a.cutsBy === "person" ? {} : { cuts: undefined, cutsBy: undefined, cutsNote: undefined, labels: undefined, rating: undefined }),
      });
      asked++;
    }
    return { asked };
  },
});
