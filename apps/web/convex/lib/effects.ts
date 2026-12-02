// AI effects ads (convex/effects.ts): scroll-stopping paint effects made by Higgsfield from our own real job
// photos, the whole ad long (the owner, Dec 2026: "the effects should be utilized the entire time"). Kept apart from
// the database so the choices and the requests can be tested on their own.
//
// The trust rule: every scene starts and ends on a real photo of our own work; the effect in between is plainly an
// effect (paint doing what paint can't), never passed off as footage of a job. The words follow the showcase rules.

import type { AdService } from "./ads";
import { isCollage, isDetailShot, photoOfService } from "./ads";

/** Higgsfield's developer API (docs.higgsfield.ai): one image-to-video request per scene. */
export const HIGGSFIELD_API = "https://api.higgsfield.ai";
export const EFFECT_ENDPOINT = `${HIGGSFIELD_API}/bytedance/seedance-2.5/image-to-video`;
/** Each scene's length and size. Billed per second of output on the owner's Higgsfield balance. */
export const EFFECT_SCENE_SEC = 5;
export const EFFECT_RESOLUTION = "1080p";
/** How many scenes an effects ad is made of. */
export const EFFECT_SCENES = 3;
/** How often the app asks Higgsfield whether the scenes are done, and for how long before it gives up. */
export const EFFECT_POLL_SEC = 20;
export const EFFECT_POLL_TRIES = 60;

export type EffectKind = "wave" | "splash" | "ribbons";

/** What each effect does: the prompt, and whether it runs from a before to its after or starts and ends on one photo. */
export const EFFECT_PROMPTS: Record<EffectKind, string> = {
  wave: "Locked-off camera. A huge, glossy wave of thick paint sweeps across the room in slow motion; wherever it passes, the room becomes exactly the final photo. Start exactly on the first photo and end exactly on the final photo. Satisfying, high-end commercial look. No people, no hands, no brushes, no text.",
  splash: "Locked-off camera on this exact room. Bursts of thick liquid paint splash across the cabinets in slow motion, and each splash leaves them a new solid colour: first deep navy, then crisp white, then back to exactly their colour in the photo, glossy and clean. Only the cabinet colour changes; the room, counters, window, appliances and objects stay exactly as in the photo. End exactly on the photo. No people, no hands, no brushes, no text.",
  ribbons: "Slow, smooth camera push-in. Ribbons of liquid paint in the cabinets' own colour swirl through the air and settle onto the cabinets, leaving them exactly as in the photo, smooth and freshly finished. Everything else in the room stays exactly as in the photo. End exactly on the photo. Satisfying, high-end commercial look. No people, no hands, no brushes, no text.",
};

export interface EffectPhoto {
  id: string;
  tags: readonly string[];
  description?: string;
  pairKey?: string;
  uses?: number;
}

export interface EffectScene {
  kind: EffectKind;
  /** The real photo it starts on, and the real photo it ends on (the same photo, except a before's wave to its after). */
  from: string;
  to: string;
}

const isBefore = (p: EffectPhoto) => p.tags.includes("before") && !p.tags.includes("after");
const isAfter = (p: EffectPhoto) => p.tags.includes("after") && !p.tags.includes("before");
/** A finished photo a scene can stand on: of the service, not a before, not a collage or a close detail. */
const usable = (service: AdService, p: EffectPhoto) =>
  photoOfService(service, p) && !p.tags.includes("before") && !p.tags.includes("process") && Boolean(p.description) && !isCollage(p.description!) && !isDetailShot(p.description!);

/**
 * The scenes of one effects ad, from the library: a before washed into its own after when the service has a pair,
 * then the least used finished photos with the colour splash and the paint ribbons. Null when there are too few photos.
 */
export function pickScenes(service: AdService, photos: EffectPhoto[]): EffectScene[] | null {
  const byUse = (a: EffectPhoto, b: EffectPhoto) => (a.uses ?? 0) - (b.uses ?? 0);
  const scenes: EffectScene[] = [];
  const used = new Set<string>();
  // A before and its after of one job: the wave runs from one to the other.
  const pairs = new Map<string, EffectPhoto[]>();
  for (const p of photos) if (p.pairKey) pairs.set(p.pairKey, [...(pairs.get(p.pairKey) ?? []), p]);
  const pair = [...pairs.values()]
    .map((halves) => ({ before: halves.find(isBefore), after: halves.find((h) => isAfter(h) && usable(service, h)) }))
    .filter((x): x is { before: EffectPhoto; after: EffectPhoto } => Boolean(x.before && x.after))
    .sort((a, b) => byUse(a.after, b.after))[0];
  if (pair) {
    scenes.push({ kind: "wave", from: pair.before.id, to: pair.after.id });
    used.add(pair.before.id).add(pair.after.id);
  }
  const finished = photos.filter((p) => usable(service, p) && !used.has(p.id)).sort(byUse);
  const kinds: EffectKind[] = ["splash", "ribbons", "splash"];
  for (const p of finished) {
    if (scenes.length >= EFFECT_SCENES) break;
    scenes.push({ kind: kinds[scenes.length - (pair ? 1 : 0)] ?? "ribbons", from: p.id, to: p.id });
  }
  return scenes.length === EFFECT_SCENES ? scenes : null;
}

/** The body of one scene's request: start and end on the real photos, silent, five seconds. */
export function effectRequest(scene: { kind: EffectKind }, fromUrl: string, toUrl: string) {
  return {
    image_url: fromUrl,
    end_image_url: toUrl,
    prompt: EFFECT_PROMPTS[scene.kind],
    duration: EFFECT_SCENE_SEC,
    resolution: EFFECT_RESOLUTION,
    generate_audio: false,
  };
}

/** The key as the owner pastes it: "KEY_ID:KEY_SECRET", both parts present, no spaces. */
export function keyParts(key: string): { id: string; secret: string } | null {
  const clean = key.trim();
  const at = clean.indexOf(":");
  if (at < 4 || at > clean.length - 9 || /\s/.test(clean)) return null;
  return { id: clean.slice(0, at), secret: clean.slice(at + 1) };
}

/** What Higgsfield said a request is: still going, done with its video, or ended without one (and why). */
export function readStatus(body: unknown): { state: "waiting" } | { state: "done"; url: string } | { state: "failed"; why: string } {
  const b = (body ?? {}) as { status?: string; error?: unknown; video?: { url?: string } };
  if (b.status === "completed" && typeof b.video?.url === "string") return { state: "done", url: b.video.url };
  if (b.status === "failed") return { state: "failed", why: `Higgsfield couldn't make a scene${b.error ? `: ${String(b.error).slice(0, 200)}` : ""}` };
  if (b.status === "nsfw") return { state: "failed", why: "Higgsfield refused a scene as unsafe content" };
  if (b.status === "canceled") return { state: "failed", why: "A scene was canceled at Higgsfield" };
  return { state: "waiting" };
}
