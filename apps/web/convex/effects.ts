// AI effects ads: "AI effects" in Ops → Ads → Create ads. The app picks real photos of the chosen work, asks
// Higgsfield's developer API for one effect scene per pair of photos (lib/effects.ts), waits for them, keeps the
// clips, writes the words as an AI showcase (lib/footage.ts), and the ad is drawn in two sizes and waits under This
// week for Approve like every other ad. Billed by Higgsfield to the owner's API balance, per second of video.

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, type ActionCtx, type MutationCtx } from "./_generated/server";
import { fail, nowIso, requireStaff, requireSuperAdmin } from "./lib/access";
import { ANY_SCOPE, adServiceOf, creativeName, parseJson, tradeOf, weekOf } from "./lib/ads";
import { callClaude } from "./lib/claude";
import { EFFECT_ENDPOINT, MAGI_ENDPOINT, EFFECT_POLL_SEC, EFFECT_POLL_TRIES, EFFECT_SCENE_SEC, HIGGSFIELD_API, MACRO_SEEN, OPENERS, asKind, effectRequest, keyParts, magiRequest, pickScenes, readStatus } from "./lib/effects";
import type { EffectKind } from "./lib/effects";
import { fitPrimary, fitTitle, firstSentence, sceneLines, showcaseProblems, showcasePrompt, type ShowcaseCopy } from "./lib/footage";
import { open as openSealed, seal } from "./lib/secretBox";
import { consumerBrand } from "./lib/support";

/** The model the ad maker writes with. */
const AD_MODEL = "claude-sonnet-5-5";

const settingsRow = async (ctx: { db: { query: (t: "adSettings") => { take: (n: number) => Promise<Doc<"adSettings">[]> } } }) => (await ctx.db.query("adSettings").take(1))[0];

/** The Higgsfield key: HIGGSFIELD_API_KEY on the deployment, else the one pasted in Settings (sealed). */
async function higgsfieldKey(ctx: ActionCtx): Promise<string | undefined> {
  if (process.env.HIGGSFIELD_API_KEY) return process.env.HIGGSFIELD_API_KEY;
  const enc: string | null = await ctx.runQuery(internal.effects.keySealed, {});
  return enc ? await openSealed(enc) : undefined;
}

export const keySealed = internalQuery({ args: {}, handler: async (ctx) => (await settingsRow(ctx))?.higgsfieldKeyEnc ?? null });

const auth = (key: string) => ({ Authorization: `Key ${key}`, "Content-Type": "application/json" });

/** Higgsfield's answer as JSON, or a plain reason when it says no. */
async function higgsfield(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  const body = (parseJson<Record<string, unknown>>(text) ?? {}) as Record<string, unknown>;
  if (!res.ok) {
    const detail = typeof body.detail === "string" ? body.detail : typeof body.error === "string" ? body.error : text.slice(0, 200);
    throw new Error(res.status === 401 ? "Higgsfield didn't accept the key" : res.status === 402 ? "The Higgsfield balance is empty: top it up" : `Higgsfield said ${res.status}: ${detail}`);
  }
  return body;
}

/**
 * The owner pastes the Higgsfield developer API key ("KEY_ID:KEY_SECRET") in Settings. Higgsfield is asked for an
 * upload address with it first, which costs nothing and fails on a wrong key; then it is sealed and stored.
 */
export const saveKey = action({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    await ctx.runQuery(internal.ads.ownerOnly, {});
    const parts = keyParts(key);
    if (!parts) fail("INVALID", 'A Higgsfield key looks like "KEY_ID:KEY_SECRET": both parts, with the colon between them.');
    const clean = `${parts.id}:${parts.secret}`;
    await higgsfield(await fetch(`${HIGGSFIELD_API}/files/generate-upload-url`, { method: "POST", headers: auth(clean), body: JSON.stringify({ content_type: "image/jpeg" }) })).catch((e) =>
      fail("INVALID", `Higgsfield didn't accept that key. ${e instanceof Error ? e.message : ""}`.trim()),
    );
    await ctx.runMutation(internal.effects.storeKey, { enc: await seal(clean), hint: parts.secret.slice(-4) });
    return null;
  },
});

export const storeKey = internalMutation({
  args: { enc: v.optional(v.string()), hint: v.optional(v.string()) },
  handler: async (ctx, { enc, hint }) => {
    const row = await settingsRow(ctx);
    const fields = { higgsfieldKeyEnc: enc, higgsfieldKeyHint: enc ? hint : undefined, higgsfieldKeySetAt: enc ? nowIso() : undefined, updatedAt: nowIso() };
    if (row) await ctx.db.patch(row._id, fields);
    else fail("INVALID", "Save the ad settings once before adding the Higgsfield key");
  },
});

export const removeKey = mutation({
  args: {},
  handler: async (ctx) => {
    await requireSuperAdmin(ctx);
    const row = await settingsRow(ctx);
    if (row) await ctx.db.patch(row._id, { higgsfieldKeyEnc: undefined, higgsfieldKeyHint: undefined, higgsfieldKeySetAt: undefined, updatedAt: nowIso() });
    return null;
  },
});

/** "AI effects" in Create ads: picks the photos and starts the scenes. */
export const create = mutation({
  args: { service: v.string(), trade: v.optional(v.string()) },
  handler: async (ctx, { service, trade }) => await startEffects(ctx, service, trade, (await requireStaff(ctx))._id),
});

/** The same from a cloud session (the deploy workflow), when the owner asks for one to be made for him. */
export const createOutside = internalMutation({
  args: { service: v.string(), trade: v.optional(v.string()) },
  handler: async (ctx, { service, trade }) => await startEffects(ctx, service, trade),
});

/**
 * Keeps an opening close-up ready for a service's effects ads, from a cloud session: the clip at `url` (one the owner
 * has seen and said yes to) is copied into the app. Media never goes in the repository.
 */
export const addOpener = internalAction({
  args: { service: v.string(), url: v.string(), note: v.optional(v.string()), exampleOnly: v.optional(v.boolean()) },
  handler: async (ctx, { service, url, note, exampleOnly }): Promise<{ openers: number }> => {
    if (!adServiceOf(tradeOf(undefined).slug, service)) throw new Error("No such service");
    const clip = await fetch(url);
    if (!clip.ok) throw new Error(`The clip couldn't be fetched (${clip.status})`);
    const bytes = await clip.arrayBuffer();
    if (bytes.byteLength < 50_000) throw new Error("That isn't a video clip");
    const storageId = await ctx.storage.store(new Blob([bytes], { type: "video/mp4" }));
    return await ctx.runMutation(internal.effects.saveOpener, { service, storageId, note, exampleOnly });
  },
});

export const saveOpener = internalMutation({
  args: { service: v.string(), storageId: v.id("_storage"), note: v.optional(v.string()), exampleOnly: v.optional(v.boolean()) },
  handler: async (ctx, { service, storageId, note, exampleOnly }) => {
    await ctx.db.insert("adEffectOpeners", { service, storageId, note, ...(exampleOnly ? { exampleOnly } : {}), createdAt: nowIso() });
    return { openers: (await ctx.db.query("adEffectOpeners").take(100)).filter((o) => o.service === service).length };
  },
});

/**
 * An effects ad put together from clips already made at Higgsfield (the owner's own account), from a cloud session:
 * nothing is asked of Higgsfield and nothing is spent. Each clip is one scene, named with the Library photo it was
 * made from (the opening close-up: the photo the next scene shows). The words are written and the ad drawn as usual,
 * and it waits in To review. Only clips whose every frame was looked at first, ending on the real photo.
 */
export const fromClips = internalAction({
  args: {
    service: v.string(),
    scenes: v.array(v.object({ kind: v.union(v.literal("macro"), v.literal("splash"), v.literal("reveal"), v.literal("glide")), url: v.string(), from: v.id("adAssets"), to: v.id("adAssets") })),
  },
  handler: async (ctx, { service, scenes }): Promise<{ batchId: Id<"adBatches">; scenes: number }> => {
    if (scenes.length < 2) throw new Error("An effects ad needs at least two scenes");
    const stored: Array<{ kind: "macro" | "splash" | "reveal" | "glide"; from: Id<"adAssets">; to: Id<"adAssets">; clipStorageId: Id<"_storage"> }> = [];
    for (const s of scenes) {
      const clip = await fetch(s.url);
      if (!clip.ok) throw new Error(`A clip couldn't be fetched (${clip.status})`);
      const bytes = await clip.arrayBuffer();
      if (bytes.byteLength < 50_000) throw new Error("That isn't a video clip");
      stored.push({ kind: s.kind, from: s.from, to: s.to, clipStorageId: await ctx.storage.store(new Blob([bytes], { type: "video/mp4" })) });
    }
    const made = await ctx.runMutation(internal.effects.startFromClips, { service, scenes: stored });
    await ctx.scheduler.runAfter(0, internal.effects.write, { runId: made.runId });
    return { batchId: made.batchId, scenes: stored.length };
  },
});

export const startFromClips = internalMutation({
  args: {
    service: v.string(),
    scenes: v.array(v.object({ kind: v.union(v.literal("macro"), v.literal("splash"), v.literal("reveal"), v.literal("glide")), from: v.id("adAssets"), to: v.id("adAssets"), clipStorageId: v.id("_storage") })),
  },
  handler: async (ctx, { service: key, scenes }) => {
    const trade = tradeOf(undefined);
    const service = adServiceOf(trade.slug, key);
    if (!service) throw new Error("No such service");
    for (const s of scenes) if (!(await ctx.db.get(s.from)) || !(await ctx.db.get(s.to))) throw new Error("A scene's photo isn't in the Library");
    const hookId = await ctx.db.insert("adHooks", { family: "proof", scope: service.scope ?? ANY_SCOPE, trade: trade.slug, textEn: `AI effects: ${service.label}`.slice(0, 220), active: false, uses: 0, wins: 0, losses: 0, createdAt: nowIso() });
    const batchId = await ctx.db.insert("adBatches", { trade: trade.slug, weekOf: weekOf(new Date()), status: "drafting", createdAt: nowIso() });
    const runId = await ctx.db.insert("adEffectRuns", { batchId, hookId, service: service.key, trade: trade.slug, scenes, status: "writing", tries: 0, createdAt: nowIso() });
    return { batchId, runId };
  },
});

async function startEffects(ctx: MutationCtx, key: string, slug: string | undefined, startedBy?: Id<"users">) {
  {
    const trade = tradeOf(slug);
    const service = adServiceOf(trade.slug, key);
    if (!service) fail("INVALID", "Choose what the ad is about");
    const row = await settingsRow(ctx);
    if (!process.env.HIGGSFIELD_API_KEY && !row?.higgsfieldKeyEnc) fail("INVALID", "Add the Higgsfield key in Ads → Settings first");
    const photos = (await ctx.db.query("adAssets").take(1000)).filter((a) => a.kind === "photo" && tradeOf(a.trade).slug === trade.slug);
    // How many effects ads came before: the opener and its colours are taken in turn from it, so each ad surprises.
    const turn = (await ctx.db.query("adEffectRuns").take(1000)).length;
    // With an opening close-up kept ready for this service, the ad opens on it and needs one photo fewer.
    const macro = (await ctx.db.query("adEffectOpeners").take(100)).some((o) => o.service === service!.key && !o.exampleOnly);
    const scenes = pickScenes(
      service!,
      photos.map((a) => ({ id: a._id, tags: a.tags, description: a.description, pairKey: a.pairKey, uses: a.uses, best: a.best })),
      turn,
      macro,
    );
    if (!scenes)
      fail(
        "INVALID",
        `Not enough clean finished ${service!.label.toLowerCase()} photos in the Library for an effects ad: it needs ${macro ? "two (or a before and after pair and one more)" : "three (or a before and after pair and two more)"}.`,
      );
    const hookId = await ctx.db.insert("adHooks", {
      family: "proof",
      scope: service!.scope ?? ANY_SCOPE,
      trade: trade.slug,
      textEn: `AI effects: ${service!.label}`.slice(0, 220),
      active: false,
      uses: 0,
      wins: 0,
      losses: 0,
      createdAt: nowIso(),
    });
    const batchId = await ctx.db.insert("adBatches", { trade: trade.slug, weekOf: weekOf(new Date()), status: "drafting", startedBy, createdAt: nowIso() });
    const runId = await ctx.db.insert("adEffectRuns", {
      batchId,
      hookId,
      service: service!.key,
      trade: trade.slug,
      scenes: scenes!.map((s) => ({ kind: s.kind, from: s.from as Id<"adAssets">, to: s.to as Id<"adAssets"> })),
      status: "making",
      tries: 0,
      // With one effect to open on, the colours simply go round; with several, they shift so a pairing isn't repeated.
      variant: OPENERS.length > 1 ? turn + Math.floor(turn / OPENERS.length) : turn,
      createdAt: nowIso(),
    });
    await ctx.scheduler.runAfter(0, internal.effects.submit, { runId });
    return { batchId, scenes: scenes!.length };
  }
}

export const runInput = internalQuery({
  args: { runId: v.id("adEffectRuns") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run) return null;
    const file = async (id: Id<"adAssets">) => {
      const a = await ctx.db.get(id);
      if (!a) return undefined;
      const storageId = a.posterStorageId ?? a.storageId;
      const url = await ctx.storage.getUrl(storageId);
      return url ? { storageId, url } : undefined;
    };
    // The opening close-up for this ad: the service's kept clips, taken in turn.
    const openers = (await ctx.db.query("adEffectOpeners").take(100)).filter((o) => o.service === run.service && !o.exampleOnly);
    const opener = openers.length ? await ctx.storage.getUrl(openers[(run.variant ?? 0) % openers.length].storageId) : null;
    return { ...run, opener, urls: await Promise.all(run.scenes.map(async (s) => ({ from: await file(s.from), to: await file(s.to) }))) };
  },
});

export const saveRun = internalMutation({
  args: {
    runId: v.id("adEffectRuns"),
    scenes: v.optional(v.array(v.object({ index: v.number(), requestId: v.optional(v.string()), statusUrl: v.optional(v.string()), clipStorageId: v.optional(v.id("_storage")) }))),
    status: v.optional(v.union(v.literal("making"), v.literal("writing"), v.literal("done"), v.literal("failed"))),
    tries: v.optional(v.number()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { runId, scenes, status, tries, error }) => {
    const run = await ctx.db.get(runId);
    if (!run) return;
    const next = run.scenes.map((s, i) => {
      const got = scenes?.find((x) => x.index === i);
      return got ? { ...s, ...(got.requestId ? { requestId: got.requestId } : {}), ...(got.statusUrl ? { statusUrl: got.statusUrl } : {}), ...(got.clipStorageId ? { clipStorageId: got.clipStorageId } : {}) } : s;
    });
    await ctx.db.patch(runId, { scenes: next, ...(status ? { status } : {}), ...(tries !== undefined ? { tries } : {}), ...(error ? { error: error.slice(0, 500) } : {}) });
    if (status === "failed") await ctx.runMutation(internal.ads.failBatch, { batchId: run.batchId, error: `The effects ad couldn't be made: ${error ?? "no reason given"}` });
  },
});

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Asks Higgsfield for every scene, once each (an idempotency key keeps a retried request from being made twice). */
export const submit = internalAction({
  args: { runId: v.id("adEffectRuns") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.runQuery(internal.effects.runInput, { runId });
    if (!run || run.status !== "making") return;
    try {
      const key = await higgsfieldKey(ctx);
      if (!key) throw new Error("No Higgsfield key: add it in Ads → Settings");
      const started: Array<{ index: number; requestId?: string; statusUrl?: string; clipStorageId?: Id<"_storage"> }> = [];
      // Each photo trimmed to the tall phone shape first (the same photo once, however many scenes use it), so
      // Higgsfield makes a tall video; a photo that can't be read is sent whole.
      const tall = new Map<string, string>();
      const tallOf = async (photo: { storageId: Id<"_storage">; url: string }) => {
        if (!tall.has(photo.storageId)) tall.set(photo.storageId, (await ctx.runAction(internal.effectsPhoto.tall, { storageId: photo.storageId })) ?? photo.url);
        return tall.get(photo.storageId)!;
      };
      // MAGI-2 first (cheaper); once it says no, the rest of the run goes to Seedance without asking it again.
      let magiOff = false;
      const tryMagi = async (index: number, kind: EffectKind, from: string, to: string) => {
        if (magiOff) return null;
        try {
          const res = await fetch(MAGI_ENDPOINT, { method: "POST", headers: { ...auth(key), "Idempotency-Key": `${runId}-${index}-magi` }, body: JSON.stringify(magiRequest({ kind }, from, to, run.service, run.variant ?? 0)) });
          const body = (parseJson<Record<string, unknown>>(await res.text()) ?? {}) as Record<string, unknown>;
          if (res.ok && typeof body.request_id === "string" && typeof body.status_url === "string") return { requestId: body.request_id, statusUrl: body.status_url };
          console.log(`MAGI-2 said ${res.status}: ${JSON.stringify(body).slice(0, 200)}; asking Seedance instead`);
        } catch (e) {
          console.log(`MAGI-2 couldn't be reached (${reason(e)}); asking Seedance instead`);
        }
        magiOff = true;
        return null;
      };
      for (const [index, scene] of run.scenes.entries()) {
        if (scene.requestId || scene.clipStorageId) continue;
        const kind: EffectKind = asKind(scene.kind);
        if (kind === "macro") {
          // The opening close-up isn't asked of Higgsfield: a copy of the kept clip is this ad's own scene (its own
          // file, so removing the ad never takes the kept clip with it).
          if (!run.opener) throw new Error("The opening close-up for this ad is gone");
          const clip = await fetch(run.opener);
          if (!clip.ok) throw new Error(`The opening close-up couldn't be fetched (${clip.status})`);
          started.push({ index, clipStorageId: await ctx.storage.store(new Blob([await clip.arrayBuffer()], { type: "video/mp4" })) });
          continue;
        }
        const photos = run.urls[index];
        if (!photos.from || !photos.to) throw new Error("A photo a scene starts or ends on is gone from the library");
        const from = await tallOf(photos.from);
        const to = await tallOf(photos.to);
        const magi = await tryMagi(index, kind, from, to);
        if (magi) {
          started.push({ index, ...magi });
          continue;
        }
        const body = await higgsfield(
          await fetch(EFFECT_ENDPOINT, { method: "POST", headers: { ...auth(key), "Idempotency-Key": `${runId}-${index}` }, body: JSON.stringify(effectRequest({ kind }, from, to, run.service, run.variant ?? 0)) }),
        );
        if (typeof body.request_id !== "string" || typeof body.status_url !== "string") throw new Error("Higgsfield took a scene but gave no way to follow it");
        started.push({ index, requestId: body.request_id, statusUrl: body.status_url });
      }
      await ctx.runMutation(internal.effects.saveRun, { runId, scenes: started });
      await ctx.scheduler.runAfter(EFFECT_POLL_SEC * 1000, internal.effects.poll, { runId });
    } catch (e) {
      await ctx.runMutation(internal.effects.saveRun, { runId, status: "failed", error: reason(e) });
    }
  },
});

/** Asks how the scenes are doing; keeps each finished clip; when all are in, the words are written. */
export const poll = internalAction({
  args: { runId: v.id("adEffectRuns") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.runQuery(internal.effects.runInput, { runId });
    if (!run || run.status !== "making") return;
    try {
      const key = await higgsfieldKey(ctx);
      if (!key) throw new Error("No Higgsfield key: add it in Ads → Settings");
      const kept: Array<{ index: number; clipStorageId: Id<"_storage"> }> = [];
      for (const [index, scene] of run.scenes.entries()) {
        if (scene.clipStorageId || !scene.statusUrl) continue;
        const said = readStatus(await higgsfield(await fetch(scene.statusUrl, { headers: auth(key) })));
        if (said.state === "failed") throw new Error(said.why);
        if (said.state === "done") {
          const video = await fetch(said.url);
          if (!video.ok) throw new Error(`A finished scene couldn't be fetched (${video.status})`);
          const clipStorageId = await ctx.storage.store(new Blob([await video.arrayBuffer()], { type: "video/mp4" }));
          kept.push({ index, clipStorageId });
        }
      }
      const done = run.scenes.every((s, i) => s.clipStorageId || kept.some((k) => k.index === i));
      const tries = run.tries + 1;
      if (!done && tries >= EFFECT_POLL_TRIES) throw new Error(`Higgsfield hadn't finished the scenes after ${Math.round((EFFECT_POLL_TRIES * EFFECT_POLL_SEC) / 60)} minutes`);
      await ctx.runMutation(internal.effects.saveRun, { runId, scenes: kept, tries, ...(done ? { status: "writing" as const } : {}) });
      if (done) await ctx.scheduler.runAfter(0, internal.effects.write, { runId });
      else await ctx.scheduler.runAfter(EFFECT_POLL_SEC * 1000, internal.effects.poll, { runId });
    } catch (e) {
      await ctx.runMutation(internal.effects.saveRun, { runId, status: "failed", error: reason(e) });
    }
  },
});

export const writeInput = internalQuery({
  args: { runId: v.id("adEffectRuns") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run) return null;
    const trade = tradeOf(run.trade);
    const service = adServiceOf(trade.slug, run.service);
    const earlier = (await ctx.db.query("adCreatives").order("desc").take(300)).filter((c) => c.design?.style === "footage" && c.status !== "failed");
    const photos = await Promise.all(run.scenes.map((s) => ctx.db.get(s.to)));
    const poster = photos[0] ? ((await ctx.storage.getUrl(photos[0].posterStorageId ?? photos[0].storageId)) ?? undefined) : undefined;
    return {
      run,
      brand: consumerBrand(),
      trade: trade.label,
      what: service?.label.toLowerCase(),
      seen: photos.map((p, i) => (run.scenes[i].kind === "macro" ? `Scene ${i + 1} is ${MACRO_SEEN}.` : `Scene ${i + 1} ends on: ${p?.description ?? "a finished job of ours"}`)).join(" "),
      poster,
      usedHeadlines: [...new Set(earlier.map((c) => c.script.headline.trim()).filter(Boolean))].slice(0, 12),
      usedOpenings: [...new Set(earlier.map((c) => firstSentence(c.script.primaryText)).filter(Boolean))].slice(0, 12),
    };
  },
});

/** Writes the words and a line per scene as an AI showcase, checked the same way, then sends the ad to be drawn. */
export const write = internalAction({
  args: { runId: v.id("adEffectRuns") },
  handler: async (ctx, { runId }) => {
    const input = await ctx.runQuery(internal.effects.writeInput, { runId });
    if (!input) return;
    try {
      const scenes = input.run.scenes.length;
      const prompt = showcasePrompt({ brand: input.brand, trade: input.trade, scenes, seen: input.seen, what: input.what, usedHeadlines: input.usedHeadlines, usedOpenings: input.usedOpenings });
      const content: unknown[] = [{ type: "text", text: prompt }, ...(input.poster ? [{ type: "image", source: { type: "url", url: input.poster } }] : [])];
      let problems: string[] = [];
      let copy: ShowcaseCopy | null = null;
      for (let attempt = 0; attempt < 2 && !copy; attempt++) {
        const ask = attempt === 0 ? content : [...content, { type: "text", text: `Your last answer had these problems: ${problems.join("; ")}. Fix them and answer again with JSON only.` }];
        const reply = await callClaude({ model: AD_MODEL, max_tokens: 2000, messages: [{ role: "user", content: ask }] });
        const plan = parseJson<ShowcaseCopy>(reply.content.map((b) => (typeof b.text === "string" ? b.text : "")).join(""));
        if (plan && typeof plan.title === "string") plan.title = fitTitle(plan.title);
        if (plan && typeof plan.primaryText === "string") plan.primaryText = fitPrimary(plan.primaryText);
        problems = showcaseProblems(plan, { scenes, what: input.what, usedHeadlines: input.usedHeadlines, usedOpenings: input.usedOpenings, beforeAfter: input.run.scenes.some((s) => s.kind === "reveal") });
        if (problems.length === 0) copy = { title: plan!.title.trim(), headline: plan!.headline.trim(), primaryText: plan!.primaryText.trim(), lines: plan!.lines.map((l) => l.trim()) };
      }
      if (!copy) throw new Error(`the words still broke the rules: ${problems.join("; ")}`);
      await ctx.runMutation(internal.effects.addAd, { runId, copy: { title: copy.title, headline: copy.headline, primaryText: copy.primaryText }, lines: copy.lines });
      await ctx.scheduler.runAfter(0, internal.ads.startRenders, {});
    } catch (e) {
      await ctx.runMutation(internal.effects.saveRun, { runId, status: "failed", error: reason(e) });
    }
  },
});

/** The ad in two sizes, waiting to be drawn: the scenes joined in order, silent, a line per scene, under music. */
export const addAd = internalMutation({
  args: { runId: v.id("adEffectRuns"), copy: v.object({ title: v.string(), headline: v.string(), primaryText: v.string() }), lines: v.array(v.string()) },
  handler: async (ctx, { runId, copy, lines }) => {
    const run = await ctx.db.get(runId);
    if (!run) return [];
    const clips = run.scenes.map((s) => s.clipStorageId).filter((x): x is Id<"_storage"> => Boolean(x));
    if (clips.length !== run.scenes.length) throw new Error("A scene's clip is missing");
    const durationSec = clips.length * EFFECT_SCENE_SEC;
    const timed = sceneLines(lines, durationSec);
    const assetIds = [...new Set(run.scenes.flatMap((s) => [s.from, s.to]))];
    const script = {
      voice: lines.join(" "),
      onScreen: [copy.title],
      headline: copy.headline,
      primaryText: copy.primaryText,
      shots: timed.map((l, i) => ({ assetId: run.scenes[i]?.to ?? assetIds[0], voice: l.voice, onScreen: "", start: l.start, end: l.end, words: l.words })),
    };
    const now = new Date();
    const ids: Id<"adCreatives">[] = [];
    for (const ratio of ["9x16", "4x5"] as const) {
      const base = creativeName(run.hookId, ratio, now);
      let name = base;
      for (let n = 2; (await ctx.db.query("adCreatives").withIndex("by_name", (q) => q.eq("name", name)).first()) !== null; n++) name = `${base}_${n}`;
      ids.push(
        await ctx.db.insert("adCreatives", {
          batchId: run.batchId,
          hookId: run.hookId,
          ratio,
          name,
          script,
          design: { style: "footage", title: copy.title, muteClip: true, showcase: true, effects: true, clips },
          assetIds,
          audioStorageId: clips[0],
          audioDurationSec: durationSec,
          status: "voiced",
          createdAt: nowIso(),
        }),
      );
    }
    for (const id of assetIds) {
      const a = await ctx.db.get(id);
      if (a) await ctx.db.patch(id, { uses: (a.uses ?? 0) + 1, lastUsedAt: nowIso() });
    }
    await ctx.db.patch(runId, { status: "done" });
    return ids;
  },
});
