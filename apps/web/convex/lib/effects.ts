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
// MAGI-2 (Sand AI), the owner's pick (Dec 2026): $0.08 a second at 1080p, vertical on its own (aspect_ratio), so a
// 15-second ad is about $1.20. Its fields, from open.higgsfield.ai/models/sand/magi-2/image-to-video: image_url
// (required), end_image_url, prompt, duration 4–30, resolution "1080p" only, aspect_ratio, generate_audio, seed; no
// others accepted. Seedance 2.5 was first ($0.2647 a second at 720p, $0.6518 at 1080p; no aspect_ratio):
//   `${HIGGSFIELD_API}/bytedance/seedance-2.5/image-to-video` with resolution "720p" and no aspect_ratio.
export const EFFECT_ENDPOINT = `${HIGGSFIELD_API}/sand/magi-2/image-to-video`;
/** Each scene's length and size. Billed per second of output on the owner's Higgsfield balance. */
export const EFFECT_SCENE_SEC = 5;
export const EFFECT_RESOLUTION = "1080p";
/** Made tall, for Reels and Stories; the renderer fills the feed size from it. */
export const EFFECT_ASPECT = "9:16";
/** How many scenes an effects ad is made of. */
export const EFFECT_SCENES = 3;
/** How often the app asks Higgsfield whether the scenes are done, and for how long before it gives up. */
export const EFFECT_POLL_SEC = 20;
export const EFFECT_POLL_TRIES = 60;

export type EffectKind = "reveal" | "daylight" | "glide" | "dusk";

/**
 * What each effect does. Light and camera only: the owner, Dec 2026, of paint splashes and waves: "don't throw
 * paint on it. That is cheesy." Every scene starts and ends on our real photo; nothing in the room moves or changes.
 */
const STILL = "Nothing in the room moves, warps or changes shape: same cabinets, counters, appliances and objects as in the photo. No people, no hands, no text. Photographic, natural, high-end real-estate film look.";
export const EFFECT_PROMPTS: Record<EffectKind, string> = {
  reveal: `Locked-off camera. A soft wipe of warm light passes slowly across the room, and where it passes the room becomes exactly the final photo. Start exactly on the first photo and end exactly on the final photo. No people, no hands, no text. Photographic, natural.`,
  daylight: `Locked-off camera, time-lapse of daylight: soft morning sunlight drifts slowly across the room, shadows sliding gently over the cabinets and counters, and settles into the light of the photo. End exactly on the photo. ${STILL}`,
  glide: `A slow, smooth cinematic dolly glide along the cabinets, as if on a slider, with gentle parallax. End exactly on the photo. ${STILL}`,
  dusk: `Locked-off camera at dusk: the room starts in soft evening shade, then the ceiling lights and under-cabinet lights come on one by one and the room settles into the warm, bright light of the photo. End exactly on the photo. ${STILL}`,
};

export interface EffectPhoto {
  id: string;
  tags: readonly string[];
  description?: string;
  pairKey?: string;
  uses?: number;
  /** Starred in the Library as one of the owner's best shots: used first. */
  best?: boolean;
}

export interface EffectScene {
  kind: EffectKind;
  /** The real photo it starts on, and the real photo it ends on (the same photo, except a before's wave to its after). */
  from: string;
  to: string;
}

const isBefore = (p: EffectPhoto) => p.tags.includes("before") && !p.tags.includes("after");
const isAfter = (p: EffectPhoto) => p.tags.includes("after") && !p.tags.includes("before");
/** A person in the picture (a reflection in a mirror counts): the first live ad showed one (Dec 2026). */
const PERSON = /\b(person|people|man|woman|someone|reflect\w*|selfie|homeowner|worker|painter)\b/i;
const NO_PEOPLE = /\bno (people|person|one)\b/i;
/** A room the work is the whole picture of: for cabinets, a kitchen, not a pantry shelf or a bathroom vanity. */
const ROOM_FOR: Record<string, RegExp> = { cabinets: /\bkitchen\b/i };

/** Work in a photo besides the service's own (its tags name kinds of work with a dash: "flooring-lvp", "interior-walls"). */
const otherWork = (service: AdService, p: EffectPhoto) => p.tags.some((t) => t.includes("-") && !service.works.includes(t));

/** A finished photo a scene can stand on: tagged after, of the service, the right room, nobody in it, not a collage or a close detail. */
const usable = (service: AdService, p: EffectPhoto) => {
  const d = p.description ?? "";
  if (!d || !photoOfService(service, p) || !isAfter(p) || p.tags.includes("process")) return false;
  if (isCollage(d) || isDetailShot(d)) return false;
  if (PERSON.test(d.replace(NO_PEOPLE, ""))) return false;
  const room = ROOM_FOR[service.key];
  return !room || room.test(d);
};

/**
 * The scenes of one effects ad, from the library: a before washed into its own after when the service has a pair,
 * then the starred and least used finished photos with a camera glide, daylight and dusk. Null when there are too few photos.
 */
export function pickScenes(service: AdService, photos: EffectPhoto[]): EffectScene[] | null {
  // The owner's starred best shots first, then the least used.
  const byUse = (a: EffectPhoto, b: EffectPhoto) => Number(Boolean(b.best)) - Number(Boolean(a.best)) || (a.uses ?? 0) - (b.uses ?? 0);
  const scenes: EffectScene[] = [];
  const used = new Set<string>();
  // A before and its after of one job: a wipe of light runs from one to the other.
  const pairs = new Map<string, EffectPhoto[]>();
  for (const p of photos) if (p.pairKey) pairs.set(p.pairKey, [...(pairs.get(p.pairKey) ?? []), p]);
  const pair = [...pairs.values()]
    .map((halves) => ({ before: halves.find(isBefore), after: halves.find((h) => isAfter(h) && usable(service, h)) }))
    .filter((x): x is { before: EffectPhoto; after: EffectPhoto } => Boolean(x.before && x.after))
    // An after that also shows other work (new floors, brick) would credit us with it from a before: the owner isn't
    // sure every such job was ours (Dec 2026), so those pairs aren't used. Finished photos alone claim nothing extra.
    .filter((x) => !otherWork(service, x.after))
    .sort((a, b) => byUse(a.after, b.after))[0];
  if (pair) {
    scenes.push({ kind: "reveal", from: pair.before.id, to: pair.after.id });
    used.add(pair.before.id).add(pair.after.id);
  }
  const finished = photos.filter((p) => usable(service, p) && !used.has(p.id)).sort(byUse);
  const kinds: EffectKind[] = ["glide", "daylight", "dusk"];
  for (const p of finished) {
    if (scenes.length >= EFFECT_SCENES) break;
    scenes.push({ kind: kinds[scenes.length - (pair ? 1 : 0)] ?? "glide", from: p.id, to: p.id });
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
    aspect_ratio: EFFECT_ASPECT,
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
