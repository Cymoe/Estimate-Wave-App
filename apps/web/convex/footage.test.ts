import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { designLabel, forbiddenIn } from "./lib/ads";
import { narrates, workWords, firstSentence, fitPrimary, buildCuts, labelsPrompt, packLabels, readLabels, shakyFrames, unpackLabels, cleanCuts, cutTotal, readUpright, readCuts, scanEvery, wordsInCuts, FOOTAGE_MARK, footageProblems, footagePrompt, sceneLines, scenesIn, showcaseProblems, FOOTAGE_PRIMARY_MAX, isWorkFootage, linesFromHeard, pickFootageSwipe, fitTitle } from "./lib/footage";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const SWIPE = { company: "Rodgers Painting", hook: "Process + minimal disruption", offer: "Free estimate", adCopy: "We take your doors to our shop and spray them. Get a free estimate.", daysRunning: 160 };
const at = (text: string, start: number) => ({ text, start, end: start + 0.3 });

describe("the pure parts", () => {
  test("a job site video's title that runs over is cut at a whole word, not refused", () => {
    expect(fitTitle("Cabinet doors sprayed")).toBe("Cabinet doors sprayed");
    const long = fitTitle("Spraying cabinet doors in the shop this week");
    expect(long.length).toBeLessThanOrEqual(30);
    expect(long).toBe("Spraying cabinet doors");
    expect(fitTitle("Supercalifragilisticexpialidociousness")).toHaveLength(30);
    // A cut never ends mid-thought: a dangling last word goes too. A title that fits is left alone.
    expect(fitTitle("Spray Finish Cabinets, Not Replaced")).toBe("Spray Finish Cabinets");
    expect(fitTitle("Paint them, do not")).toBe("Paint them, do not");
    // The text above the video, a little over: cut at the end of a sentence that fits; never mid-sentence.
    const wordy = "We spray every cabinet door for a smooth, even coat. " + "Our crew masks the room and sprays the boxes in place too. ".repeat(3) + "Get a free quote from GoodFit Painting.";
    expect(wordy.length).toBeGreaterThan(220);
    // The offer at the end is what is kept: a middle sentence goes instead.
    expect(fitPrimary(wordy)).toBe("We spray every cabinet door for a smooth, even coat. Our crew masks the room and sprays the boxes in place too. Our crew masks the room and sprays the boxes in place too. Get a free quote from GoodFit Painting.");
    expect(fitPrimary("Short. Free quote.")).toBe("Short. Free quote.");
  });

  test("what is said becomes caption lines: a sentence's end, a pause or a dozen words closes one", () => {
    const heard = [
      at("We", 0.5),
      at("take", 0.9),
      at("every", 1.3),
      at("door.", 1.7),
      at("Then", 2.2),
      at("we", 2.6),
      // A long pause before "spray".
      at("spray", 4.0),
      ...Array.from({ length: 13 }, (_, i) => at(`w${i}`, 4.5 + i * 0.4)),
    ];
    const lines = linesFromHeard(heard);
    expect(lines.map((l) => l.voice)).toEqual([
      "We take every door.",
      "Then we",
      "spray w0 w1 w2 w3 w4 w5 w6 w7 w8 w9 w10",
      "w11 w12",
    ]);
    expect(lines[0]).toMatchObject({ start: 0.5, end: 2 });
    expect(lines[0].words).toHaveLength(4);
    expect(linesFromHeard([])).toEqual([]);
  });

  test("the prompt: what is heard and seen, no competitor ad to follow, and the rules; silence is said as such", () => {
    const prompt = footagePrompt({ brand: "GoodFit Pros", trade: "Painting", town: "Midland", heard: "We take every door.", seen: "A crew member sprays a cabinet door." });
    expect(prompt.startsWith(FOOTAGE_MARK)).toBe(true);
    expect(prompt).toContain('"We take every door."');
    expect(prompt).toContain("A crew member sprays a cabinet door.");
    // A job site clip speaks for itself: no competitor ad is followed (the owner, Nov 2026).
    expect(prompt).not.toMatch(/competitor|Rodgers Painting/);
    expect(prompt).toContain("from the clip alone");
    // The words sell the work to the homeowner; they never narrate what the video already shows.
    expect(prompt).toContain("NEVER describe or narrate it");
    // With no word from the owner on what the work is, no finish or product is named; with one, the text names it.
    expect(prompt).toContain("Never name a product or finish");
    const named = footagePrompt({ brand: "GoodFit Painting", trade: "Painting", town: "Midland", heard: "", what: "lacquer finish, kitchen cabinets" });
    expect(named).toContain('say what this is, by name, from the owner\'s own words for this work: "lacquer finish, kitchen cabinets"');
    expect(named).not.toContain("Never name a product or finish");
    expect(named).toContain("End on the offer: a free quote.");
    expect(narrates("Our crew sprays a tall cabinet side, and the wet finish catches the light. Midland homeowners, ask GoodFit Painting for a free quote.")).toBe(true);
    expect(narrates("Watch us spray these doors smooth. Get a free quote.")).toBe(true);
    expect(narrates("Tired of dated oak cabinets? We spray them for a smooth finish and keep the ones you have. Midland homeowners, get a free quote from GoodFit Painting.")).toBe(false);
    expect(footageProblems({ speech: "none", title: "Cabinet spray", headline: "Tired of brown cabinets?", primaryText: "Our crew sprays a tall cabinet side, and the wet finish catches the light. Get a free quote." })).toEqual([
      expect.stringContaining("describes the video"),
    ]);
    expect(prompt).toContain('Lyrics of a song or a radio');
    expect(prompt).toContain("never as a homeowner or customer");
    expect(footagePrompt({ brand: "B", trade: "Painting", town: "", heard: "" })).toContain("(nothing: it is the work and the job site's sound)");
  });

  test("a showcase: one short line per scene, never passed off as live work, no promises; each line up for its own scene", () => {
    const good = { title: "Kitchens, repainted", headline: "Painted, not replaced", primaryText: "Tired of dated cabinets? We paint the ones you have. Free quote.", lines: ["Same kitchen.", "Painted, not replaced."] };
    expect(scenesIn(20)).toBe(4);
    expect(scenesIn(9)).toBe(2);
    expect(scenesIn(2)).toBe(1);
    expect(showcaseProblems(good, { scenes: 2 })).toEqual([]);
    expect(showcaseProblems({ ...good, lines: ["Same kitchen."] }, { scenes: 2 })).toEqual(["2 on-screen lines, one per scene (there were 1)"]);
    expect(showcaseProblems({ ...good, lines: ["Same kitchen.", "Watch us paint it live today"] }, { scenes: 2 })).toEqual(["line 2 is over 5 words", "an on-screen line passes the clip off as footage of the work happening"]);
    expect(showcaseProblems({ ...good, lines: ["Same kitchen.", "Only $999"] }, { scenes: 2 })).toEqual(["on screen: mentions a price or discount"]);
    // No before in the ad: "Same kitchen." means nothing over finished photos.
    expect(showcaseProblems(good, { scenes: 2, beforeAfter: false })).toEqual(["a before-and-after line, but no scene shows a before"]);
    expect(showcaseProblems(good, { scenes: 2, beforeAfter: true })).toEqual([]);
    const timed = sceneLines(["Same kitchen.", "Painted, not replaced."], 10);
    expect(timed.map((l) => [l.start, l.end])).toEqual([[0.3, 4.4], [5.3, 9.4]]);
    // Whole, never split at its comma.
    expect(timed[1].words).toEqual([{ text: "Painted, not replaced.", start: 5.3, end: 9.4 }]);
  });

  test("the words are checked: lengths, and the same banned claims as every ad", () => {
    const good = { speech: "crew" as const, title: "Doors off, sprayed", headline: "Cabinets sprayed smooth", primaryText: "We take every door to the shop. Free quote." };
    expect(footageProblems(good)).toEqual([]);
    expect(footageProblems(null)).toEqual(["the reply wasn't JSON"]);
    expect(footageProblems({ ...good, title: "x".repeat(31) })).toEqual(["title over 30 characters"]);
    expect(footageProblems({ ...good, primaryText: "Only $999, guaranteed. Free quote." })).toEqual(["mentions a price or discount", "mentions a warranty or guarantee"]);
    expect(footageProblems({ ...good, headline: "" })).toEqual(["no headline"]);
    // A clip animated from a photo may not pass itself off as the work happening; real footage may say so.
    const live = { ...good, primaryText: "Watch us spray every door in action. Free quote." };
    expect(footageProblems(live, { animated: true })).toContain("the words pass the clip off as footage of the work happening; it is a finished job's photo with camera movement: speak to the homeowner about their home instead");
    expect(footageProblems(good, { animated: true })).toEqual([]);
    expect(footagePrompt({ brand: "GoodFit Painting", trade: "Painting", town: "Midland", heard: "", animated: true })).toContain("only the camera movement was added");
    expect(footagePrompt({ brand: "GoodFit Painting", trade: "Painting", town: "Midland", heard: "" })).toContain("crew shot on a painting job");
    // Short, whatever the competitor's length: one or two plain sentences, no emoji or check-mark lists.
    expect(FOOTAGE_PRIMARY_MAX).toBe(220);
    expect(footageProblems({ ...good, primaryText: "x".repeat(221) })).toEqual(["primary text over 220 characters"]);
    // One job site ad never reads like a copy of another, and it names the work in the owner's word for it.
    const lacquer = "Skip the tear-out. This is a sprayed lacquer finish on the cabinets you have. Ask for a free quote.";
    expect(workWords("sprayed lacquer finish on cabinets")).toEqual(["lacquer"]);
    expect(firstSentence(lacquer)).toBe("Skip the tear-out.");
    expect(footageProblems({ ...good, primaryText: lacquer }, { what: "sprayed lacquer finish on cabinets", usedHeadlines: ["Something else"], usedOpenings: ["Tired of them?"] })).toEqual([]);
    expect(footageProblems({ ...good, primaryText: lacquer.replace("lacquer ", "") }, { what: "sprayed lacquer finish on cabinets" })).toEqual(['the primary text doesn\'t name the work as the owner does: say "lacquer"']);
    expect(footageProblems({ ...good, primaryText: lacquer }, { usedHeadlines: ["cabinets sprayed smooth!"] })).toEqual([expect.stringContaining("already another job site ad's")]);
    expect(footageProblems({ ...good, primaryText: lacquer }, { usedOpenings: ["Skip the tear-out"] })).toEqual([expect.stringContaining("already opens another job site ad")]);
    const told = footagePrompt({ brand: "B", trade: "Painting", town: "", heard: "", usedHeadlines: ["Tired of dated wood cabinets?"], usedOpenings: ["Skip the tear-out."] });
    expect(told).toContain("- Headline already used: Tired of dated wood cabinets?");
    expect(told).toContain("- Opening already used: Skip the tear-out.");
    // The offer is always there.
    expect(footageProblems({ ...good, primaryText: "This is a sprayed lacquer finish on the cabinets you already have." })).toEqual(["the primary text doesn't end on the offer: a free quote"]);
    expect(footageProblems({ ...good, primaryText: "Midland homeowners! 🏠 ✅ Floors covered. Free quote." })).toEqual(["emoji or check marks in the text"]);
    // What was heard has to be named: the crew, a song, or nothing.
    expect(footageProblems({ ...good, speech: undefined })).toEqual(['no "speech" (crew, song or none)']);
    expect(forbiddenIn("Top-rated painters")).toEqual(["mentions a claim about how the pros are checked (vetted, screened, top-rated)"]);
    expect(designLabel({ style: "footage" })).toBe("Job site video");
  });
});

type T = ReturnType<typeof setup>;
type Call = { url: string; body?: string };

async function ready(opts: { swipe?: boolean; durationSec?: number } = {}) {
  const t = setup();
  const owner = await signUp(t, "owner@goodfit.example", { role: "super_admin" });
  vi.stubEnv("ELEVENLABS_API_KEY", "e");
  vi.stubEnv("ANTHROPIC_API_KEY", "a");
  vi.stubEnv("CONSUMER_BRAND", "GoodFit Pros");
  await owner.as.mutation(api.ads.saveSettings, { voiceId: "ven", weeklyEnabled: false, hooksPerWeek: 1, liveTarget: 6, researchMarkets: ["Midland"] });
  const assetId = await t.run(async (ctx) => {
    const now = new Date().toISOString();
    if (opts.swipe !== false)
      await ctx.db.insert("adSwipes", {
        ...SWIPE,
        paintingType: "Cabinets",
        scope: "cabinets",
        creative: "Owner to camera",
        area: "",
        cta: "Get quote",
        adaptation: "",
        starred: true,
        source: "test",
        importedAt: now,
      });
    const storageId = await ctx.storage.store(new Blob(["mp4"], { type: "video/mp4" }));
    const posterStorageId = await ctx.storage.store(new Blob(["jpg"], { type: "image/jpeg" }));
    return await ctx.db.insert("adAssets", {
      storageId,
      posterStorageId,
      kind: "video",
      fileName: "spraying.mp4",
      contentType: "video/mp4",
      size: 3,
      durationSec: opts.durationSec ?? 9,
      tags: ["cabinets", "process"],
      description: "A crew member sprays a cabinet door in a booth.",
      uploadedBy: owner.userId,
      createdAt: now,
    });
  });
  return { t, owner, assetId };
}

/** ElevenLabs hears the crew; Claude writes the words, badly first when asked to. */
function stub(calls: Call[], opts: { badFirst?: boolean; alwaysBad?: boolean; silent?: boolean; song?: boolean } = {}) {
  let asked = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
      // An AI showcase: its words and one line per scene.
      if (url.includes("api.anthropic.com") && String(init?.body).includes("This ad is an AI showcase"))
        return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ title: "Kitchens, repainted", headline: "Painted, not replaced", primaryText: "Tired of dated cabinets? We paint the ones you already have. Get a free quote.", lines: ["Same kitchen.", "Painted, not replaced."] }) }], stop_reason: "end_turn" }));
      if (url.includes("speech-to-text"))
        return new Response(JSON.stringify({ words: opts.silent ? [] : [at("We", 0.5), at("spray", 0.9), at("every", 1.3), at("door.", 1.7), at("Smooth.", 2.4)] }));
      // The frames, labelled: two of spraying, two of the finish, the rest left out.
      if (url.includes("api.anthropic.com") && String(init?.body).includes("You are editing a clip filmed on a job site"))
        return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ frames: [[0, "O", 0], [3, "S", 3], [6, "S", 2], [9, "O", 0], [12, "F", 3], [15, "F", 2], [18, "W", 2]], note: "Spraying the doors, then the wet finish." }) }], stop_reason: "end_turn" }));
      if (url.includes("api.anthropic.com")) {
        asked++;
        const bad = opts.alwaysBad || (opts.badFirst && asked === 1);
        const copy = bad
          ? { speech: "crew", title: "Doors sprayed", headline: "Only $99 a door", primaryText: "Guaranteed finish. Free quote." }
          : { speech: opts.song ? "song" : opts.silent ? "none" : "crew", title: "Doors off, sprayed", headline: String(init?.body).includes("Headline already used: Cabinets sprayed smooth") ? "Paint them, keep them" : "Cabinets sprayed smooth", primaryText: String(init?.body).includes("Opening already used") ? "Keep the cabinets you have. We spray them. Free quote." : "We take every door to the shop and spray it. Free quote." };
        return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(copy) }], stop_reason: "end_turn" }));
      }
      if (url.includes("api.github.com")) return new Response(null, { status: 204 });
      return new Response("not stubbed " + url, { status: 500 });
    }),
  );
}

const run = async <R>(t: T, step: () => Promise<R>) => {
  const out = await step();
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  return out;
};

describe("a job site video", () => {
  test("made from a Library clip: heard, written around, and waiting to be drawn in two sizes with its own sound, by each engine", async () => {
    vi.useFakeTimers();
    const { t, owner, assetId } = await ready();
    const calls: Call[] = [];
    stub(calls, { badFirst: true });
    const made = await run(t, () => owner.as.mutation(api.footage.make, { assetId }));
    const batch = (await owner.as.query(api.ads.batches, {}))[0];
    expect(batch.id).toBe(made.batchId);
    expect(batch.creatives.map((c: { ratio: string; status: string; style: { label: string } }) => `${c.ratio} ${c.status} ${c.style.label}`)).toEqual([
      "9x16 voiced Job site video",
      "4x5 voiced Job site video",
      // The test: the same two sizes drawn with Tesseract, to compare.
      "9x16 voiced Job site video (Tesseract)",
      "4x5 voiced Job site video (Tesseract)",
    ]);
    expect(batch.creatives.map((c: { name: string }) => c.name).slice(2).every((n: string) => /_tx$/.test(n))).toBe(true);
    const card = batch.creatives[0] as { style: { label: string }; script: { headline: string; primaryText: string; onScreen: string[] }; hook: { basedOn?: { company: string } } };
    expect(card.style.label).toBe("Job site video");
    expect(card.script.headline).toBe("Cabinets sprayed smooth");
    expect(card.script.onScreen).toEqual(["Doors off, sprayed"]);
    // It is built on no competitor ad.
    expect(card.hook.basedOn).toBeUndefined();
    // The first words broke the rules and were asked for again, with the problems named.
    const asks = calls.filter((c) => c.url.includes("anthropic"));
    expect(asks).toHaveLength(2);
    expect(asks[1].body).toContain("mentions a price or discount");
    expect(JSON.parse(asks[0].body!).model).toBe("claude-sonnet-5-5");

    const rows = await t.run(async (ctx) => (await ctx.db.query("adCreatives").collect()).filter((c) => c.batchId === made.batchId));
    const asset = await t.run((ctx) => ctx.db.get(assetId));
    expect(rows.every((c) => c.audioStorageId === asset!.storageId && c.audioDurationSec === 9 && c.design?.style === "footage")).toBe(true);
    // The crew talks in it, and none of it is captioned: a job site clip never carries captions (the owner, Nov 2026).
    expect(rows[0].script.shots).toEqual([]);
    expect(asset!.uses).toBe(1);
    // The weekly run never drafts the clip's idea on its own.
    expect((await t.run((ctx) => ctx.db.get(rows[0].hookId)))!.active).toBe(false);

    // The renderer is handed the clip as the picture and the sound, with no captions.
    const jobs = await t.mutation(internal.ads.claimRenders, {});
    const url = await t.run((ctx) => ctx.storage.getUrl(asset!.storageId));
    const props = jobs[0].props as Record<string, any>;
    expect(props).toMatchObject({ style: { kind: "footage" }, headline: "Doors off, sprayed", footage: { src: url }, audio: url, audioSec: 9, photos: [] });
    expect(props.lines).toEqual([]);
    expect(props.engine).toBeUndefined();
    // The Tesseract copies are handed out the same, marked for Tesseract.
    const tx = jobs.find((j: { name: string }) => j.name.endsWith("_tx"))!.props as Record<string, any>;
    expect(tx).toMatchObject({ engine: "tesseract", style: { kind: "footage" }, footage: { src: url }, headline: "Doors off, sprayed" });
  });

  test("with the Tesseract test switched off in Settings, only the Remotion pair is made", async () => {
    vi.useFakeTimers();
    const { t, owner, assetId } = await ready();
    await owner.as.mutation(api.ads.saveSettings, { voiceId: "ven", weeklyEnabled: false, hooksPerWeek: 1, liveTarget: 6, tesseractFootage: false });
    expect((await owner.as.query(api.ads.settings, {})).tesseractFootage).toBe(false);
    stub([]);
    await run(t, () => owner.as.mutation(api.footage.make, { assetId }));
    const rows = await t.run((ctx) => ctx.db.query("adCreatives").collect());
    expect(rows.map((c) => c.design?.engine)).toEqual([undefined, undefined]);
  });

  test("a clip with nothing said runs with no captions; words that keep breaking the rules fail the batch with why", async () => {
    vi.useFakeTimers();
    const silent = await ready();
    stub([], { silent: true });
    await run(silent.t, () => silent.owner.as.mutation(api.footage.make, { assetId: silent.assetId }));
    const rows = await silent.t.run((ctx) => ctx.db.query("adCreatives").collect());
    expect(rows.map((c) => c.status)).toEqual(["voiced", "voiced", "voiced", "voiced"]);
    expect(rows[0].script.shots).toEqual([]);

    const bad = await ready();
    stub([], { alwaysBad: true });
    await run(bad.t, () => bad.owner.as.mutation(api.footage.make, { assetId: bad.assetId }));
    const batch = (await bad.owner.as.query(api.ads.batches, {}))[0];
    expect(batch.status).toBe("failed");
    expect(batch.error).toBe("The job site ad couldn't be made: The words for the video still broke the rules: mentions a price or discount; mentions a warranty or guarantee");
  });

  test("a clip is cut to its good parts: kept within the clip, a second or more each, and the words said in them move to the cut clip's time", () => {
    expect(cleanCuts([{ from: 12.04, to: 15.5 }, { from: 3, to: 3.5 }, { from: -2, to: 4 }, { from: 58, to: 99 }], 60)).toEqual([{ from: 12, to: 15.5 }, { from: 0, to: 4 }, { from: 58, to: 60 }]);
    expect(cutTotal([{ from: 12, to: 15.5 }, { from: 0, to: 4 }])).toBe(7.5);
    const words = [{ text: "We", start: 0.5, end: 0.8 }, { text: "spray", start: 0.9, end: 1.2 }, { text: "Smooth.", start: 12.4, end: 12.9 }, { text: "Later", start: 30, end: 30.4 }];
    // The opener (12 to 15.5) now plays first, so "Smooth." is at 0.4; the part from 0 follows it, 3.5 seconds on.
    expect(wordsInCuts(words, [{ from: 12, to: 15.5 }, { from: 0, to: 4 }])).toEqual([
      { text: "Smooth.", start: 0.4, end: 0.9 },
      { text: "We", start: 4, end: 4.3 },
      { text: "spray", start: 4.4, end: 4.7 },
    ]);
    expect(readCuts('{"parts":[{"from":5,"to":9,"why":"x"},{"from":1,"to":1.2}],"note":" Spraying. "}', 20)).toEqual({ cuts: [{ from: 5, to: 9 }], note: "Spraying." });
    expect(readCuts('{"parts":[]}', 20)).toBeNull();
    // The frames were upside down: the app says how far to turn the clip. Anything but a quarter or half turn is ignored.
    expect(readCuts('{"parts":[{"from":1,"to":4}],"turn":180}', 20)).toEqual({ cuts: [{ from: 1, to: 4 }], turn: 180 });
    expect(readCuts('{"parts":[{"from":1,"to":4}],"turn":45}', 20)).toEqual({ cuts: [{ from: 1, to: 4 }] });
    expect(readCuts("no", 20)).toBeNull();
    // Which way up: a turn only counts when the app is sure, and only a quarter or half turn.
    expect(readUpright('{"turn":180,"sure":true,"why":"The ceiling is along the bottom."}')).toEqual({ turn: 180, sure: true, why: "The ceiling is along the bottom." });
    expect(readUpright('{"turn":180,"sure":false}')).toEqual({ turn: 180, sure: false });
    expect(readUpright('{"turn":45,"sure":true}')).toEqual({ turn: 0, sure: true });
    expect(readUpright("no")).toBeNull();
    // A frame a second for a short clip; fewer for a long one, so it still fits on four sheets.
    expect([scanEvery(30), scanEvery(128), scanEvery(140), scanEvery(600)]).toEqual([1, 1, 2, 5]);
  });

  test("the edit is built from what each frame shows: spraying opens it, more spraying follows in order, the finish closes it, and shaky seconds are left out", () => {
    const L = (text: string) => unpackLabels(text);
    // 20 frames, one a second: a weak spray, dead time, a strong spray, a door opened, the finish, more dead time.
    const labels = L("O0S1S1O0O0S3S3S3O0O0W2O0F3F3F2O0O0S2S2O0");
    const built = buildCuts(labels, 1, 20);
    // The best spraying (5 to 7) opens; the other spraying follows as it happened; the finish (12 to 14) closes.
    expect(built.cuts).toEqual([{ from: 5, to: 7.6 }, { from: 1, to: 2.9 }, { from: 17, to: 18.9 }, { from: 12, to: 14.6 }]);
    expect(built).toMatchObject({ rating: "good", spraySec: 7, finishSec: 3 });
    // A blurry or lurching second is left out whatever it shows: the strong spray loses its last second.
    const blur = labels.map((_, i) => (i === 7 ? 30 : 8));
    expect(buildCuts(labels, 1, 20, blur).cuts[0]).toEqual({ from: 5, to: 6.9 });
    expect(shakyFrames(3, [8, 8, 30], [10, 200, 10])).toEqual([false, true, true]);
    // A long run keeps its best six seconds; nothing is padded.
    expect(buildCuts(L("S1S1S1S3S3S3S3S3S3S1"), 1, 10).cuts).toEqual([{ from: 3, to: 9 }]);
    // Little of either: a short edit and a thin rating. None: the other work is offered, rated as nothing to use.
    expect(buildCuts(L("O0O0S2S2S2O0O0O0"), 1, 8)).toMatchObject({ cuts: [{ from: 2, to: 4.6 }], rating: "thin" });
    expect(buildCuts(L("O0W2W2W2O0O0"), 1, 6)).toMatchObject({ cuts: [{ from: 1, to: 3.6 }], rating: "none", spraySec: 0, finishSec: 0 });
    expect(buildCuts(L("O0O0O0"), 1, 3)).toMatchObject({ cuts: [], rating: "none" });
    // One frame of other work between two of spraying doesn't break the run, and no second is ever shown twice.
    expect(buildCuts(L("O0S2S2W1S2S2O0O0"), 1, 8).cuts).toEqual([{ from: 1, to: 5.6 }]);
    const tight = buildCuts(L("O0O0S3F3O0O0"), 1, 6).cuts;
    expect(tight[0]).toEqual({ from: 2, to: 3.9 });
    expect(tight[1].from).toBeGreaterThanOrEqual(tight[0].to);
    // Only the finish: the best of it opens.
    expect(buildCuts(L("O0F2F2O0F3F3F3O0"), 1, 8).cuts).toEqual([{ from: 4, to: 6.6 }, { from: 1, to: 2.9 }]);
    // The labels as Claude gives them, by the second stamped on each frame; and as they are stored.
    const read = readLabels('{"frames":[[0,"o",0],[6,"S",9],[3,"F",2],[99,"S",3],["x"]],"note":" Spray. "}', 4, 3)!;
    expect(packLabels(read.labels)).toBe("O0F2S3O0");
    expect(read.note).toBe("Spray.");
    expect(readLabels('{"frames":[]}', 4, 3)).toBeNull();
    expect(labelsPrompt({ trade: "Painting", durationSec: 20, every: 1, frames: 20 })).toContain("A gun in someone's hand that isn't spraying is W");
  });

  test("a long clip is looked through, the app proposes its parts, the owner's own parts stick, and the ad is made from those parts only", async () => {
    vi.useFakeTimers();
    const { t, owner, assetId } = await ready({ durationSec: 140 });
    const calls: Call[] = [];
    stub(calls);
    // Uncut, a clip this long can't be an ad.
    await expect(owner.as.mutation(api.footage.make, { assetId })).rejects.toThrow("Choose the parts to keep first");
    // Opening it for editing asks for it to be looked through, and starts the runner.
    vi.stubEnv("ADS_RENDER_TOKEN", "ghs");
    expect(await run(t, () => owner.as.mutation(api.footage.prepareClip, { assetId }))).toEqual({ looking: true });
    expect(calls.some((c) => c.url.includes("workflows/ads-clips.yml/dispatches"))).toBe(true);
    expect(await owner.as.query(api.footage.clipForEdit, { assetId })).toMatchObject({ looking: true, cuts: [], durationSec: 140 });
    const [job] = await t.mutation(internal.footage.scanClaim, { limit: 5 });
    expect(job).toMatchObject({ id: assetId, durationSec: 140, every: 2 });
    // The runner hands in the frames; the app then proposes the parts (the opener first), dropping one under a second.
    const sheets = await t.run(async (ctx) => [await ctx.storage.store(new Blob(["s1"], { type: "image/jpeg" })), await ctx.storage.store(new Blob(["s2"], { type: "image/jpeg" }))]);
    await run(t, () => t.mutation(internal.footage.scanDone, { id: assetId, sheets, every: 3, frames: 47, cols: 4, per: 16, tileW: 360, tileH: 640 }));
    const proposed = await owner.as.query(api.footage.clipForEdit, { assetId });
    // The edit is built from the labels: the spraying first, then the finish. The clip is rated by how much was found.
    expect(proposed).toMatchObject({ looking: false, cuts: [{ from: 3, to: 7.8 }, { from: 12, to: 16.8 }], total: 9.6, cutsBy: "app", note: "Spraying the doors, then the wet finish.", rating: "good", spraySec: 6, finishSec: 6 });
    expect(proposed!.labels!.startsWith("O0S3S2O0F3F2W2O0")).toBe(true);
    expect(proposed!.scan).toMatchObject({ every: 3, frames: 47, cols: 4, per: 16 });
    expect(proposed!.scan!.sheets).toHaveLength(2);
    const brief = JSON.parse(calls.find((c) => c.body?.includes("You are editing a clip filmed on a job site"))!.body!).messages[0].content;
    expect(brief.filter((c: { type: string }) => c.type === "image")).toHaveLength(2);
    expect(brief[0].text).toContain('"S" spraying');
    expect(brief[0].text).toContain("There are 47 frames.");
    // The owner changes them: theirs are kept, and a new proposal doesn't replace them unless asked for.
    await expect(owner.as.mutation(api.footage.setCuts, { assetId, cuts: [{ from: 5, to: 5.4 }] })).rejects.toThrow("Keep at least one part");
    expect(await owner.as.mutation(api.footage.setCuts, { assetId, cuts: [{ from: 2.2, to: 3.4 }, { from: 0.4, to: 2 }] })).toEqual({ parts: 2, total: 2.8 });
    await run(t, () => t.action(internal.footage.proposeCuts, { assetId }));
    expect(await owner.as.query(api.footage.clipForEdit, { assetId })).toMatchObject({ cutsBy: "person", cuts: [{ from: 2.2, to: 3.4 }, { from: 0.4, to: 2 }] });
    await expect(t.mutation(api.footage.setCuts, { assetId, cuts: [{ from: 0, to: 2 }] })).rejects.toThrow();
    // Made from those parts: as long as they are, with only the words said in them, timed on the cut clip.
    await run(t, () => owner.as.mutation(api.footage.make, { assetId }));
    const rows = await t.run((ctx) => ctx.db.query("adCreatives").collect());
    expect(rows[0].design!.cuts).toEqual([{ from: 2.2, to: 3.4 }, { from: 0.4, to: 2 }]);
    expect(rows[0].audioDurationSec).toBe(2.8);
    expect(rows[0].script.shots).toEqual([]);
    // The words are written about the kept parts, from the clip's frames, not its poster.
    const wrote = JSON.parse(calls.filter((c) => c.body?.includes("a clip") && c.url.includes("anthropic") && !c.body.includes("You are editing a clip")).at(-1)!.body!).messages[0].content;
    expect(wrote[0].text).toContain("The ad shows ONLY these seconds of the clip, in this order: 2.2 to 3.4, 0.4 to 2.");
    expect(wrote.filter((c: { type: string }) => c.type === "image")).toHaveLength(1);
    expect(wrote[1].text).toContain("Look only at the ones within 2.2 to 3.4, 0.4 to 2");
    // A clip stored upside down is turned by the owner: it is looked through again turned, its parts stay, and an ad
    // made from it is drawn turned.
    expect(await run(t, () => owner.as.mutation(api.footage.turnBy, { assetId, by: 180 }))).toEqual({ turn: 180 });
    expect(await owner.as.query(api.footage.clipForEdit, { assetId })).toMatchObject({ turn: 180, turnedBy: "person", looking: true, cuts: [{ from: 2.2, to: 3.4 }, { from: 0.4, to: 2 }] });
    expect((await t.mutation(internal.footage.scanClaim, { limit: 5 }))[0]).toMatchObject({ id: assetId, turn: 180 });
    await run(t, () => owner.as.mutation(api.footage.make, { assetId }));
    const turned = (await t.run((ctx) => ctx.db.query("adCreatives").order("desc").take(1)))[0];
    expect(turned.design).toMatchObject({ turn: 180, cuts: [{ from: 2.2, to: 3.4 }, { from: 0.4, to: 2 }] });
    const jobs = await t.mutation(internal.ads.claimRenders, {});
    expect((jobs.at(-1)!.props as Record<string, any>).footage).toMatchObject({ turn: 180 });
    expect((jobs[0].props as Record<string, any>).footage.cuts).toEqual([{ from: 2.2, to: 3.4 }, { from: 0.4, to: 2 }]);
    expect((jobs[0].props as Record<string, any>).audioSec).toBe(2.8);
  });

  test("a clip made with AI from one of our photos: marked with its photo, written as that and never as the crew at work, and tagged on Live", async () => {
    vi.useFakeTimers();
    const { t, owner, assetId } = await ready();
    const photoId = await t.run(async (ctx) =>
      ctx.db.insert("adAssets", { storageId: await ctx.storage.store(new Blob(["jpg"], { type: "image/jpeg" })), kind: "photo", fileName: "cabinets-after.jpg", contentType: "image/jpeg", size: 3, tags: ["cabinets", "after"], uploadedBy: owner.userId, createdAt: new Date().toISOString() }),
    );
    // Only a photo of ours can be what it came from; a company can't mark it.
    await expect(owner.as.mutation(api.footage.setAnimatedFrom, { assetId, photoId: assetId })).rejects.toThrow("real photo");
    const company = await signUp(t, "painter@elsewhere.example");
    await expect(company.as.mutation(api.footage.setAnimatedFrom, { assetId, photoId })).rejects.toThrow();
    await owner.as.mutation(api.footage.setAnimatedFrom, { assetId, photoId });
    const editing = await owner.as.query(api.footage.clipForEdit, { assetId });
    expect(editing).toMatchObject({ animatedFrom: photoId, photos: [{ id: photoId, fileName: "cabinets-after.jpg" }] });

    const calls: Call[] = [];
    stub(calls);
    await run(t, () => owner.as.mutation(api.footage.make, { assetId }));
    // It is an AI showcase, not a job site ad: written as one, nothing heard, in Remotion's two sizes only.
    const asked = calls.filter((c) => c.url.includes("anthropic") && !String(c.body).includes("You are editing a clip"));
    expect(asked).toHaveLength(1);
    expect(asked[0].body).toContain("This ad is an AI showcase");
    expect(asked[0].body).toContain("never say or hint it is footage of the crew at work");
    expect(calls.some((c) => c.url.includes("speech-to-text"))).toBe(false);
    const made = await t.run((ctx) => ctx.db.query("adCreatives").collect());
    expect(made.map((c) => c.ratio)).toEqual(["9x16", "4x5"]);
    expect(made[0].design).toMatchObject({ style: "footage", showcase: true, muteClip: true, title: "Kitchens, repainted" });
    // One line per scene (9 seconds is two), each up for its own scene.
    expect(made[0].script.shots.map((x) => x.voice)).toEqual(["Same kitchen.", "Painted, not replaced."]);
    expect(made[0].script.shots[0].start).toBeLessThan(made[0].script.shots[1].start);
    expect(made[0].script.shots[1].start).toBeGreaterThanOrEqual(4.5);
    expect((await owner.as.query(api.ads.batches, {}))[0].creatives[0].style.label).toBe("AI showcase");
    // Drawn silent, its lines on screen, with music when a track is on (none here).
    const jobs = await t.mutation(internal.ads.claimRenders, {});
    expect(jobs[0].props).toMatchObject({ style: { kind: "footage", showcase: true }, audio: "", holdSec: 3, lines: [{ voice: "Same kitchen." }, { voice: "Painted, not replaced." }] });
    // On Live it carries the tag.
    const creative = made[0];
    await t.run((ctx) => ctx.db.patch(creative._id, { status: "live" }));
    expect((await owner.as.query(api.ads.live, {})).find((r) => r.id === creative._id)).toMatchObject({ aiAnimated: true });

    // Unmarked, it is real footage again.
    await owner.as.mutation(api.footage.setAnimatedFrom, { assetId, photoId: null });
    expect((await owner.as.query(api.footage.clipForEdit, { assetId }))!.animatedFrom).toBeNull();
    expect((await owner.as.query(api.ads.live, {})).find((r) => r.id === creative._id)).toMatchObject({ aiAnimated: false });
  });

  test("refused: a photo, a clip over 90 seconds, no competitor ad on file, or someone who isn't staff", async () => {
    const { t, owner, assetId } = await ready({ durationSec: 140 });
    await expect(owner.as.mutation(api.footage.make, { assetId })).rejects.toThrow("Choose the parts to keep first");
    await t.run((ctx) => ctx.db.patch(assetId, { durationSec: 30, kind: "photo" }));
    await expect(owner.as.mutation(api.footage.make, { assetId })).rejects.toThrow("A job site ad is made from a video");
    await t.run((ctx) => ctx.db.patch(assetId, { kind: "video" }));
    await expect(t.mutation(api.footage.make, { assetId })).rejects.toThrow();

    // With no competitor ad on file at all, a job site ad is still made: it needs none.
    const none = await ready({ swipe: false });
    expect(await none.owner.as.mutation(api.footage.make, { assetId: none.assetId as Id<"adAssets"> })).toHaveProperty("batchId");
  });
});

describe("a clip's still, made after its upload", () => {
  test("a clip with no still gets one, its length, and Claude's look; only staff, only a clip", async () => {
    vi.useFakeTimers();
    const { t, owner, assetId } = await ready();
    await t.run((ctx) => ctx.db.patch(assetId, { posterStorageId: undefined, durationSec: undefined, description: undefined }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ content: [{ type: "text", text: '{"description":"A crew member sprays a door.","tags":["cabinets","process"]}' }] }))),
    );
    const jpg = await t.run((ctx) => ctx.storage.store(new Blob(["jpg"], { type: "image/jpeg" })));
    await run(t, () => owner.as.mutation(api.ads.setPoster, { id: assetId, posterStorageId: jpg, durationSec: 12.34 }));
    const a = await t.run((ctx) => ctx.db.get(assetId));
    expect(a).toMatchObject({ posterStorageId: jpg, durationSec: 12.3, description: "A crew member sprays a door." });
    // The library shows it from the still now.
    const listed = (await owner.as.query(api.ads.listAssets, {})).find((x: { id: string }) => x.id === assetId)!;
    expect(listed.posterUrl).toBeTruthy();

    await expect(t.mutation(api.ads.setPoster, { id: assetId, posterStorageId: jpg })).rejects.toThrow();
    await t.run((ctx) => ctx.db.patch(assetId, { kind: "photo" }));
    await expect(owner.as.mutation(api.ads.setPoster, { id: assetId, posterStorageId: jpg })).rejects.toThrow("Only a clip takes a still");
  });
});

describe("job site videos follow ads that are work on camera", () => {
  test("Spray Tex's process videos count as work footage; graphics, carousels and owner selfies don't", async () => {
    const { SWIPE_SEEDS } = await import("./catalog/swipes");
    const sprayTex = SWIPE_SEEDS.filter((x) => x.company === "Spray Tex Painting");
    expect(sprayTex.length).toBeGreaterThanOrEqual(2);
    expect(sprayTex.every((x) => isWorkFootage(x))).toBe(true);
    expect(isWorkFootage({ creative: "Owner selfie video poster" })).toBe(false);
    expect(isWorkFootage({ creative: "Branded service collage, crew and review logos" })).toBe(false);
    expect(isWorkFootage({ creative: "Painter working high on exterior siding" })).toBe(true);
    // Once tagged, the tag decides.
    expect(isWorkFootage({ footage: ["process", "finished"], creative: "Owner selfie" })).toBe(true);
    expect(isWorkFootage({ footage: ["owner_to_camera"], creative: "Door-painting process video poster" })).toBe(false);
  });

  test("the best work-footage ad is chosen over a better-ranked ad of another kind; with none, the best of any", () => {
    const now = new Date().toISOString();
    const base = { hook: "x", offer: "Free estimate", importedAt: now, scope: "cabinets" };
    const starred = { ...base, company: "Selfie Co", creative: "Owner selfie video poster", starred: true, quality: 60 };
    const spraying = { ...base, company: "Spray Tex Painting", creative: "Door-painting process video poster", starred: false, quality: 30 };
    expect(pickFootageSwipe([starred, spraying], "cabinets")!.company).toBe("Spray Tex Painting");
    expect(pickFootageSwipe([starred], "cabinets")!.company).toBe("Selfie Co");
    expect(pickFootageSwipe([], "cabinets")).toBeUndefined();
  });

  test("made from a clip: no competitor ad is followed, and no music is added, even to a clip nobody talks in", async () => {
    vi.useFakeTimers();
    const { t, owner, assetId } = await ready();
    await t.run(async (ctx) => {
      const now = new Date().toISOString();
      // A starred, higher-quality ad that is someone talking to camera: not what a job site video follows.
      await ctx.db.insert("adSwipes", {
        company: "Selfie Co", paintingType: "Cabinets", scope: "cabinets", hook: "Owner story", offer: "Free estimate",
        creative: "Owner selfie video poster", area: "", cta: "Get quote", adaptation: "", starred: true, quality: 60, source: "test", importedAt: now,
      });
      await ctx.db.patch((await ctx.db.query("adSwipes").collect()).find((x) => x.company === "Rodgers Painting")!._id, { starred: false, creative: "Door-painting process video poster" });
      const storageId = await ctx.storage.store(new Blob(["mp3"], { type: "audio/mpeg" }));
      await ctx.db.insert("adMusic", { name: "Track", storageId, from: 4, active: true, createdAt: now });
    });
    const calls: Call[] = [];
    stub(calls, { silent: true });
    await run(t, () => owner.as.mutation(api.footage.make, { assetId }));
    const props = (await t.mutation(internal.ads.claimRenders, {}))[0].props as Record<string, any>;
    expect(props.lines).toEqual([]);
    // A music track is switched on in the app, and the clip still gets none: only its own sound.
    expect(props.sound).toBeUndefined();
    expect(props.audio).toMatch(/^https?:/);
    const brief = JSON.parse(calls.find((c) => c.url.includes("anthropic"))!.body!).messages[0].content[0].text as string;
    expect(brief).not.toMatch(/Rodgers Painting|Selfie Co|competitor/);
  });

  test("a song playing in the clip: no captions of its lyrics, and the clip plays silent, with no music of ours", async () => {
    vi.useFakeTimers();
    const { t, owner, assetId } = await ready();
    await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["mp3"], { type: "audio/mpeg" }));
      await ctx.db.insert("adMusic", { name: "Track", storageId, active: true, createdAt: new Date().toISOString() });
    });
    // What speech-to-text heard was a song's lyrics; Claude names it a song.
    stub([], { song: true });
    await run(t, () => owner.as.mutation(api.footage.make, { assetId }));
    const rows = await t.run((ctx) => ctx.db.query("adCreatives").collect());
    expect(rows.every((c) => c.design?.muteClip === true && (c.script.shots ?? []).length === 0)).toBe(true);
    const props = (await t.mutation(internal.ads.claimRenders, {}))[0].props as Record<string, any>;
    expect(props.audio).toBe("");
    expect(props.lines).toEqual([]);
    expect(props.footage.src).toMatch(/^https?:/);
    expect(props.sound).toBeUndefined();
  });
});
