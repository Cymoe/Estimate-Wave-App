import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { adServiceOf } from "./lib/ads";
import jpeg from "jpeg-js";
import { EFFECT_ENDPOINT, MAGI_ENDPOINT, OPENERS, TALL_HEIGHT, effectPrompt, TALL_WIDTH, cropToTall, effectRequest, keyParts, pickScenes, readStatus, tallCrop } from "./lib/effects";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const cabinets = adServiceOf("painting", "cabinets")!;
const photo = (id: string, tags: string[], extra: { pairKey?: string; uses?: number; description?: string } = {}) => ({
  id,
  tags,
  description: extra.description ?? "A finished kitchen with painted shaker cabinets and no people.",
  ...extra,
});

describe("the rules", () => {
  test("each ad's paint splash comes in different colours, taken in turn, always ending on our photo", () => {
    const finished = ["f1", "f2", "f3"].map((id) => photo(id, ["cabinets", "cabinets-painted", "after"]));
    expect([0, 1, 2, 3, 4].map((turn) => pickScenes(cabinets, finished, turn)![0].kind)).toEqual(["splash", "splash", "splash", "splash", "splash"]);
    // The calm scenes after it don't change.
    expect(pickScenes(cabinets, finished, 2)!.slice(1).map((s) => s.kind)).toEqual(["glide", "glide"]);
    for (const kind of OPENERS) {
      const p = effectPrompt(kind, "cabinets");
      expect(p).toContain("End exactly on the photo");
      expect(p).toContain("exactly the colour in the photo");
      expect(p).toMatch(/No people, no hands/);
    }
    expect(effectPrompt("splash", "cabinets", 0)).toContain("wave of deep navy blue liquid paint");
    expect(effectPrompt("splash", "cabinets", 1)).toContain("wave of matte black liquid paint");
    expect(effectPrompt("wave", "cabinets", 2)).toContain("charcoal grey");
  });

  test("each photo is trimmed to its tall middle before it goes to Higgsfield: nothing added, only the sides (or top and bottom) left out", () => {
    // A wide photo (or a portrait one less tall than a phone screen) keeps its whole height and its middle; a taller one its whole width.
    expect(tallCrop(4000, 3000)).toEqual({ left: 1156, top: 0, width: 1688, height: 3000 });
    expect(tallCrop(1116, 1600)).toEqual({ left: 108, top: 0, width: 900, height: 1600 });
    expect(tallCrop(900, 2000)).toEqual({ left: 0, top: 200, width: 900, height: 1600 });
    // A photo red on the left, green in the middle, blue on the right comes out green: the middle, at 720 by 1280.
    const width = 300, height = 100, data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set(i % width < 100 ? [255, 0, 0, 255] : i % width < 200 ? [0, 255, 0, 255] : [0, 0, 255, 255], i * 4);
    const out = cropToTall({ width, height, data });
    expect([out.width, out.height]).toEqual([TALL_WIDTH, TALL_HEIGHT]);
    expect(Array.from(out.data.slice(0, 4))).toEqual([0, 255, 0, 255]);
    // And it round-trips through the JPEG reader the deployment uses.
    const back = jpeg.decode(jpeg.encode(out, 92).data, { useTArray: true });
    expect([back.width, back.height]).toEqual([TALL_WIDTH, TALL_HEIGHT]);
  });

  test("the scenes: a splash on a finished photo, a before washed into its own after when there is a pair, a push-in last; too few is none", () => {
    const pair = [photo("b1", ["cabinets", "cabinets-painted", "before"], { pairKey: "p1", description: "Dated oak cabinets before painting." }), photo("a1", ["cabinets", "cabinets-painted", "after"], { pairKey: "p1" })];
    const finished = [photo("f1", ["cabinets", "cabinets-painted", "after"], { uses: 5 }), photo("f2", ["cabinets", "cabinets-painted", "after"], { uses: 1 }), photo("f3", ["cabinets", "cabinets-painted", "after"], { uses: 3 })];
    // Never opens on a before: the splash on the least used finished photo comes first.
    expect(pickScenes(cabinets, [...pair, ...finished])).toEqual([
      { kind: "splash", from: "f2", to: "f2" },
      { kind: "reveal", from: "b1", to: "a1" },
      { kind: "glide", from: "f3", to: "f3" },
    ]);
    // A pair whose after also shows new floors isn't used: the wave would credit us with the floors.
    const floors = [pair[0], photo("a1", ["cabinets", "cabinets-painted", "flooring-lvp", "after"], { pairKey: "p1" })];
    expect(pickScenes(cabinets, [...floors, ...finished])!.map((s) => s.kind)).toEqual(["splash", "glide", "glide"]);
    // A starred best shot comes first, however often it has been used.
    expect(pickScenes(cabinets, [...finished, photo("star", ["cabinets", "cabinets-painted", "after"], { uses: 9, best: true } as never)])![0].from).toBe("star");
    // No pair: three finished photos, each starting and ending on itself.
    expect(pickScenes(cabinets, finished)!.map((s) => [s.kind, s.from, s.to])).toEqual([["splash", "f2", "f2"], ["glide", "f3", "f3"], ["glide", "f1", "f1"]]);
    // A person in the picture (even in a mirror), a bathroom vanity or a pantry shelf, or a photo not tagged after, never.
    const vanity = photo("v", ["cabinets", "cabinets-painted", "after"], { description: "A finished bathroom vanity with white painted cabinets and a mirror reflecting a person." });
    const pantry = photo("p", ["cabinets", "cabinets-painted", "after"], { description: "Pantry with white painted shelves over a microwave; no people." });
    const untagged = photo("u", ["cabinets", "cabinets-painted"]);
    const person = photo("m", ["cabinets", "cabinets-painted", "after"], { description: "A man stands in a finished kitchen with painted cabinets." });
    expect(pickScenes(cabinets, [finished[0], finished[1], vanity, pantry, untagged, person])).toBeNull();
    // "No people" in the description is fine.
    expect(pickScenes(cabinets, [...finished.slice(0, 2), photo("n", ["cabinets", "cabinets-painted", "after"], { description: "A finished kitchen with painted cabinets; no people or tools." })])).not.toBeNull();
    // Collages, close details and other work don't count; two usable photos are too few.
    const collage = photo("c", ["cabinets", "cabinets-painted", "after"], { description: "Collage of three kitchens" });
    const exterior = photo("x", ["exterior", "exterior-repaint", "after"]);
    expect(pickScenes(cabinets, [finished[0], finished[1], collage, exterior])).toBeNull();
  });

  test("with an opening close-up kept ready, the ad opens on it and real photos follow: the paint splash, then a before washed into its after or a push-in", () => {
    const pair = [photo("b1", ["cabinets", "cabinets-painted", "before"], { pairKey: "p1", description: "Dated oak cabinets before painting." }), photo("a1", ["cabinets", "cabinets-painted", "after"], { pairKey: "p1" })];
    const finished = [photo("f1", ["cabinets", "cabinets-painted", "after"], { uses: 5 }), photo("f2", ["cabinets", "cabinets-painted", "after"], { uses: 1 })];
    expect(pickScenes(cabinets, [...pair, ...finished], 0, true)!.map((s) => [s.kind, s.from, s.to])).toEqual([["macro", "f2", "f2"], ["splash", "f2", "f2"], ["reveal", "b1", "a1"]]);
    expect(pickScenes(cabinets, finished, 1, true)!.map((s) => [s.kind, s.from, s.to])).toEqual([["macro", "f2", "f2"], ["splash", "f2", "f2"], ["glide", "f1", "f1"]]);
    // One finished photo and no pair is still too few.
    expect(pickScenes(cabinets, [finished[0]], 0, true)).toBeNull();
  });

  test("a scene's request starts and ends on real photos, silent, five seconds; the key and Higgsfield's answers read plainly", () => {
    expect(effectRequest({ kind: "reveal" }, "https://x/b.jpg", "https://x/a.jpg")).toMatchObject({ image_url: "https://x/b.jpg", end_image_url: "https://x/a.jpg", duration: 5, resolution: "720p", generate_audio: false });
    expect(effectRequest({ kind: "splash" }, "u", "u").prompt).toContain("End exactly on the photo");
    // A push-in starts on our photo and is free to move: pinned to end on the same photo, the first live ad's two
    // push-ins came out as still pictures (Dec 2026).
    const glide = effectRequest({ kind: "glide" }, "u", "u");
    expect(glide).not.toHaveProperty("end_image_url");
    expect(glide.prompt).toMatch(/clearly moving the whole time/);
    expect(glide.prompt).not.toMatch(/End exactly on the photo|only slightly/);
    // The owner's own Higgsfield prompts (Dec 2026): the splash changes only the colour of the work and ends on our
    // real photo; nobody in it; the thing painted is named for the kind of work.
    const splash = effectRequest({ kind: "splash" }, "u", "u", "cabinets").prompt;
    expect(splash).toMatch(/one thick, glossy wave of .* liquid paint sweeps from left to right across the cabinet doors and drawer fronts only/);
    // A first sample (Dec 2026) splashed the counters and wall too: the paint lands on the work alone.
    expect(splash).toContain("The paint touches only the cabinet doors and drawer fronts: the counters, wall, backsplash");
    expect(splash).toContain("leaves them exactly the colour in the photo");
    expect(splash).toContain("no drips or puddles");
    expect(splash).toContain("End exactly on the photo");
    expect(effectRequest({ kind: "splash" }, "u", "u", "exterior").prompt).toContain("house siding and trim");
    for (const kind of ["reveal", "daylight", "glide", "dusk", "splash"] as const) expect(effectRequest({ kind }, "u", "u", "cabinets").prompt).toMatch(/No people, no hands/);
    // Only the splash throws paint; the camera moves change nothing.
    for (const kind of ["reveal", "glide"] as const) expect(effectRequest({ kind }, "u", "u", "cabinets").prompt).not.toMatch(/\b(splash|pour|wave)/i);
    expect(keyParts(" abcd1234:secretsecret ")).toEqual({ id: "abcd1234", secret: "secretsecret" });
    expect(keyParts("no-colon-here")).toBeNull();
    expect(keyParts("ab:cd")).toBeNull();
    expect(readStatus({ status: "in_progress" })).toEqual({ state: "waiting" });
    expect(readStatus({ status: "completed", video: { url: "https://v/1.mp4" } })).toEqual({ state: "done", url: "https://v/1.mp4" });
    expect(readStatus({ status: "nsfw" })).toMatchObject({ state: "failed" });
    expect(readStatus({ status: "failed", error: "bad image" })).toEqual({ state: "failed", why: "Higgsfield couldn't make a scene: bad image" });
  });
});

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

async function ready(opts: { key?: boolean } = {}) {
  const t = setup();
  const owner = await signUp(t, "owner@goodfit.example", { role: "super_admin" });
  vi.stubEnv("ANTHROPIC_API_KEY", "a");
  vi.stubEnv("CONSUMER_BRAND", "GoodFit Painting");
  await owner.as.mutation(api.ads.saveSettings, { voiceId: "ven", weeklyEnabled: false, hooksPerWeek: 1, liveTarget: 6, researchMarkets: ["Midland"] });
  const ids = await t.run(async (ctx) => {
    const add = async (fileName: string, tags: string[], extra: { pairKey?: string; description?: string } = {}) =>
      ctx.db.insert("adAssets", {
        storageId: await ctx.storage.store(new Blob(["jpg"], { type: "image/jpeg" })),
        kind: "photo",
        fileName,
        contentType: "image/jpeg",
        size: 3,
        tags,
        description: extra.description ?? "A finished kitchen with painted shaker cabinets and no people.",
        ...(extra.pairKey ? { pairKey: extra.pairKey } : {}),
        uploadedBy: owner.userId,
        createdAt: new Date().toISOString(),
      });
    return [
      await add("before.jpg", ["cabinets", "cabinets-painted", "before"], { pairKey: "p1", description: "Dated oak cabinets." }),
      await add("after.jpg", ["cabinets", "cabinets-painted", "after"], { pairKey: "p1" }),
      await add("sage.jpg", ["cabinets", "cabinets-painted", "after"]),
      await add("white.jpg", ["cabinets", "cabinets-painted", "after"]),
    ];
  });
  if (opts.key !== false) vi.stubEnv("HIGGSFIELD_API_KEY", "keyid1234:keysecret5678");
  return { t, owner, ids };
}

/** Higgsfield and Claude, played: each scene is queued, then in progress, then done; Claude writes the words. */
function stub(calls: Call[], opts: { failScene?: boolean; magi?: boolean } = {}) {
  let submitted = 0;
  const polls = new Map<string, number>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === "string" ? init.body : undefined });
      if (url === MAGI_ENDPOINT && !opts.magi) return new Response(JSON.stringify({ detail: "model_unavailable" }), { status: 403 });
      if (url === EFFECT_ENDPOINT || url === MAGI_ENDPOINT) {
        const id = `req${++submitted}`;
        return new Response(JSON.stringify({ status: "queued", request_id: id, status_url: `https://api.higgsfield.ai/requests/${id}/status` }));
      }
      const m = /requests\/(req\d)\/status/.exec(url);
      if (m) {
        const n = (polls.get(m[1]) ?? 0) + 1;
        polls.set(m[1], n);
        if (opts.failScene && m[1] === "req2") return new Response(JSON.stringify({ status: "failed", error: "bad image" }));
        return new Response(JSON.stringify(n < 2 ? { status: "in_progress" } : { status: "completed", video: { url: `https://cdn.higgsfield.ai/${m[1]}.mp4` } }));
      }
      if (url.startsWith("https://cdn.higgsfield.ai/")) return new Response(new Blob(["mp4"], { type: "video/mp4" }));
      if (url.includes("api.anthropic.com"))
        return new Response(
          JSON.stringify({
            content: [{ type: "text", text: JSON.stringify({ title: "Cabinets, repainted", headline: "Painted, not replaced", primaryText: "Tired of dated cabinets? We paint the ones you already have. Get a free quote.", lines: ["Tired of oak?", "Painted, not replaced.", "Any colour you want."] }) }],
            stop_reason: "end_turn",
          }),
        );
      if (url.includes("api.github.com")) return new Response(null, { status: 204 });
      return new Response("not stubbed " + url, { status: 500 });
    }),
  );
}

const settle = async (t: Awaited<ReturnType<typeof ready>>["t"]) => t.finishAllScheduledFunctions(vi.runAllTimers);

describe("an AI effects ad", () => {
  test("MAGI-2 is used when Higgsfield allows it: phone-shaped, silent, five seconds, and Seedance isn't asked", async () => {
    vi.useFakeTimers();
    const { t, owner } = await ready();
    const calls: Call[] = [];
    stub(calls, { magi: true });
    await owner.as.mutation(api.effects.create, { service: "cabinets" });
    await settle(t);
    const asks = calls.filter((c) => c.url === MAGI_ENDPOINT);
    expect(asks).toHaveLength(3);
    expect(calls.filter((c) => c.url === EFFECT_ENDPOINT)).toHaveLength(0);
    expect(JSON.parse(asks[0].body!)).toMatchObject({ aspect_ratio: "9:16", duration: 5, generate_audio: false });
    expect(asks[0].headers["Idempotency-Key"]).toMatch(/-0-magi$/);
    expect((await t.run((ctx) => ctx.db.query("adCreatives").collect())).map((c) => c.ratio)).toEqual(["9x16", "4x5"]);
  });

  test("made from the Library's photos: three Higgsfield scenes from real photos, followed until done, written as a showcase, two sizes joined from the scenes", async () => {
    vi.useFakeTimers();
    const { t, owner, ids } = await ready();
    const calls: Call[] = [];
    stub(calls);
    const made = await owner.as.mutation(api.effects.create, { service: "cabinets" });
    expect(made.scenes).toBe(3);
    await settle(t);
    // MAGI-2 is asked once; it says no (not on the owner's account), so every scene goes to Seedance.
    expect(calls.filter((c) => c.url === MAGI_ENDPOINT)).toHaveLength(1);
    // One request per scene, each starting and ending on a real photo, with the key and an idempotency key.
    const asks = calls.filter((c) => c.url === EFFECT_ENDPOINT);
    expect(asks).toHaveLength(3);
    expect(asks[0].headers.Authorization).toBe("Key keyid1234:keysecret5678");
    expect(asks[0].headers["Idempotency-Key"]).toMatch(/-0$/);
    const first = JSON.parse(asks[0].body!);
    expect(first).toMatchObject({ duration: 5, generate_audio: false });
    const url = async (id: Id<"adAssets">) => t.run(async (ctx) => ctx.storage.getUrl((await ctx.db.get(id))!.storageId));
    expect(first.image_url).toBe(await url(ids[0]));
    expect(first.end_image_url).toBe(await url(ids[1]));
    // The words: an AI showcase with a line per scene.
    const claude = calls.find((c) => c.url.includes("anthropic"))!;
    expect(claude.body).toContain("This ad is an AI showcase");
    const rows = await t.run((ctx) => ctx.db.query("adCreatives").collect());
    expect(rows.map((c) => c.ratio)).toEqual(["9x16", "4x5"]);
    expect(rows[0].design).toMatchObject({ style: "footage", showcase: true, effects: true, muteClip: true });
    expect(rows[0].design!.clips).toHaveLength(3);
    expect(rows[0].audioDurationSec).toBe(15);
    expect(rows[0].script.shots.map((s) => s.voice)).toEqual(["Tired of oak?", "Painted, not replaced.", "Any colour you want."]);
    expect((await owner.as.query(api.ads.batches, {}))[0].creatives[0].style.label).toBe("AI effects");
    // Drawn: the scenes handed over in order to be joined, silent, with the longer end card.
    const jobs = await t.mutation(internal.ads.claimRenders, {});
    const props = jobs[0].props as Record<string, any>;
    // Silent, with no music, and filling the frame on both sizes (the owner, Dec 2026).
    expect(props).toMatchObject({ style: { kind: "footage", showcase: true, fill: true }, audio: "", holdSec: 3 });
    expect((props as { sound?: unknown }).sound).toBeUndefined();
    expect(props.footage.clips).toHaveLength(3);
    // Tagged on Live once it runs.
    await t.run((ctx) => ctx.db.patch(rows[0]._id, { status: "live" }));
    expect((await owner.as.query(api.ads.live, {})).find((r) => r.id === rows[0]._id)).toMatchObject({ aiAnimated: true });
  });

  test("an opening close-up kept for the service: the ad opens on a copy of it, Higgsfield is asked for the two real scenes only, and the writer is told it is no job of ours", async () => {
    vi.useFakeTimers();
    const { t, owner } = await ready();
    const calls: Call[] = [];
    stub(calls);
    const kept = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["opener".repeat(10)], { type: "video/mp4" }));
      await ctx.db.insert("adEffectOpeners", { service: "cabinets", storageId, createdAt: new Date().toISOString() });
      return { storageId, url: (await ctx.storage.getUrl(storageId))! };
    });
    const real = fetch as unknown as (input: string, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => (String(input) === kept.url ? new Response(new Blob(["opener".repeat(10)], { type: "video/mp4" })) : real(String(input), init))));
    // Create ads plays the kept close-up on the AI effects card.
    expect((await owner.as.query(api.ads.settings, {})).effectOpeners).toMatchObject([{ service: "cabinets", url: kept.url }]);
    // A clip kept as an example only shows on the card too, but no ad opens on it.
    await t.run(async (ctx) => {
      await ctx.db.insert("adEffectOpeners", { service: "cabinets", storageId: await ctx.storage.store(new Blob(["x"])), exampleOnly: true, createdAt: new Date().toISOString() });
    });
    expect((await owner.as.query(api.ads.settings, {})).effectOpeners).toHaveLength(2);
    expect((await owner.as.mutation(api.effects.create, { service: "cabinets" })).scenes).toBe(3);
    await settle(t);
    expect(calls.filter((c) => c.url === EFFECT_ENDPOINT)).toHaveLength(2);
    const run = (await t.run((ctx) => ctx.db.query("adEffectRuns").collect()))[0];
    expect(run.scenes.map((s) => s.kind)).toEqual(["macro", "splash", "reveal"]);
    // Its own copy of the clip: removing the ad never takes the kept one.
    expect(run.scenes[0].clipStorageId).toBeTruthy();
    expect(run.scenes[0].clipStorageId).not.toBe(kept.storageId);
    expect(calls.find((c) => c.url.includes("anthropic"))!.body).toContain("a paint effect, not a job of ours");
    const rows = await t.run((ctx) => ctx.db.query("adCreatives").collect());
    expect(rows[0].design!.clips).toHaveLength(3);
    expect(rows[0].design!.clips![0]).toBe(run.scenes[0].clipStorageId);
  });

  test("put together from clips already made: nothing is asked of Higgsfield, the words are written, and it waits to be drawn in two sizes", async () => {
    vi.useFakeTimers();
    const { t, ids } = await ready({ key: false });
    const calls: Call[] = [];
    stub(calls);
    const real = fetch as unknown as (input: string, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => (String(input).startsWith("https://clips.example/") ? new Response(new Blob(["x".repeat(60_000)], { type: "video/mp4" })) : real(String(input), init))));
    const scenes = [
      { kind: "macro" as const, url: "https://clips.example/1.mp4", from: ids[2], to: ids[2] },
      { kind: "splash" as const, url: "https://clips.example/2.mp4", from: ids[2], to: ids[2] },
      { kind: "glide" as const, url: "https://clips.example/3.mp4", from: ids[3], to: ids[3] },
    ];
    expect((await t.action(internal.effects.fromClips, { service: "cabinets", scenes })).scenes).toBe(3);
    await settle(t);
    expect(calls.filter((c) => c.url.includes("higgsfield"))).toHaveLength(0);
    expect(calls.find((c) => c.url.includes("anthropic"))!.body).toContain("a paint effect, not a job of ours");
    const rows = await t.run((ctx) => ctx.db.query("adCreatives").collect());
    expect(rows.map((c) => [c.ratio, c.status])).toEqual([["9x16", "voiced"], ["4x5", "voiced"]]);
    expect(rows[0].design).toMatchObject({ style: "footage", effects: true });
    expect(rows[0].design!.clips).toHaveLength(3);
    // A photo that isn't in the Library, or something that isn't a clip, makes nothing.
    await t.run((ctx) => ctx.db.delete(ids[3]));
    await expect(t.action(internal.effects.fromClips, { service: "cabinets", scenes })).rejects.toThrow("isn't in the Library");
  });

  test("refused without a key or with too few photos; a scene Higgsfield can't make fails the batch with why; a company can't start one", async () => {
    vi.useFakeTimers();
    const none = await ready({ key: false });
    await expect(none.owner.as.mutation(api.effects.create, { service: "cabinets" })).rejects.toThrow("Higgsfield key");
    const company = await signUp(none.t, "painter@elsewhere.example");
    await expect(company.as.mutation(api.effects.create, { service: "cabinets" })).rejects.toThrow();

    const { t, owner } = await ready();
    await expect(owner.as.mutation(api.effects.create, { service: "exterior" })).rejects.toThrow("Not enough clean finished");
    const calls: Call[] = [];
    stub(calls, { failScene: true });
    const made = await owner.as.mutation(api.effects.create, { service: "cabinets" });
    await settle(t);
    expect((await t.run((ctx) => ctx.db.get(made.batchId as Id<"adBatches">)))!).toMatchObject({ status: "failed", error: "The effects ad couldn't be made: Higgsfield couldn't make a scene: bad image" });
    expect(await t.run((ctx) => ctx.db.query("adCreatives").collect())).toEqual([]);
  });

  test("the key: checked with Higgsfield before it is kept, sealed, shown by its last four only; only the owner sets it", async () => {
    const { t, owner } = await ready({ key: false });
    vi.stubEnv("MAILBOX_KEY", btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))));
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string> });
        const ok = ((init?.headers ?? {}) as Record<string, string>).Authorization === "Key goodid99:goodsecret77";
        return ok ? new Response(JSON.stringify({ upload_url: "https://s3/x", public_url: "https://cdn/x" })) : new Response(JSON.stringify({ detail: "Invalid credentials" }), { status: 401 });
      }),
    );
    await expect(owner.as.action(api.effects.saveKey, { key: "nonsense" })).rejects.toThrow("KEY_ID:KEY_SECRET");
    await expect(owner.as.action(api.effects.saveKey, { key: "wrongid99:wrongsecret77" })).rejects.toThrow("Higgsfield didn't accept that key");
    await owner.as.action(api.effects.saveKey, { key: "goodid99:goodsecret77" });
    expect(calls.at(-1)!.url).toBe("https://api.higgsfield.ai/files/generate-upload-url");
    const shown = (await owner.as.query(api.ads.settings, {})).higgsfieldKey;
    expect(shown).toMatchObject({ hint: "et77", fromServer: false });
    expect(JSON.stringify(await owner.as.query(api.ads.settings, {}))).not.toContain("goodsecret77");
    const staff = await signUp(t, "staff@webbleads.example", { role: "staff" });
    await expect(staff.as.action(api.effects.saveKey, { key: "goodid99:goodsecret77" })).rejects.toThrow();
    await owner.as.mutation(api.effects.removeKey, {});
    expect((await owner.as.query(api.ads.settings, {})).higgsfieldKey).toBeNull();
  });
});
