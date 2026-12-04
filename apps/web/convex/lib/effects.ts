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
// Seedance 2.5 at 1080p: $0.6518 a second (open.higgsfield.ai, Dec 2026), so a 15-second ad is about $10. The owner's
// own Higgsfield videos, which he called "so perfect" (Dec 2026), were 1080p; the app's 720p ones were blown up about
// 2.7 times to fill the tall frame and came out soft. MAGI-2 answers "403 model_unavailable" on his API account.
// Seedance's image-to-video takes no aspect_ratio: the frame follows the photo, and the renderer fills the tall frame.
export const EFFECT_ENDPOINT = `${HIGGSFIELD_API}/bytedance/seedance-2.5/image-to-video`;
/** Each scene's length and size. Billed per second of output on the owner's Higgsfield balance. */
export const EFFECT_SCENE_SEC = 5;
export const EFFECT_RESOLUTION = "1080p";
/** How many scenes an effects ad is made of. */
export const EFFECT_SCENES = 3;
/** How often the app asks Higgsfield whether the scenes are done, and for how long before it gives up. */
export const EFFECT_POLL_SEC = 20;
export const EFFECT_POLL_TRIES = 60;

export type EffectKind = "reveal" | "daylight" | "glide" | "dusk" | "splash";

/**
 * What each effect does, in the owner's own words from the Higgsfield videos he made by hand and called "so perfect"
 * (Dec 2026; this replaces his earlier "don't throw paint on it, that is cheesy"). One clear, specific action per
 * scene, the room named as it is, what must stay the same said plainly. Every scene starts and ends on our real photo.
 */
/** What the paint is on, and what stays put around it, for each kind of work. */
const SUBJECT: Record<string, { thing: string; around: string }> = {
  cabinets: { thing: "cabinet doors", around: "the room, counters, window, appliances, hardware and objects" },
  exterior: { thing: "house siding and trim", around: "the roof, windows, yard, driveway, sky and everything else" },
  interior: { thing: "painted walls", around: "the floor, furniture, windows, doors and objects" },
};
const subjectOf = (service?: string) => SUBJECT[service ?? ""] ?? { thing: "painted surfaces", around: "everything else in the picture" };
const SAME = (around: string) => `Everything stays exactly as in the photo: ${around}, and the lighting.`;
const NOBODY = "No people, no hands, no brushes, no text.";
export function effectPrompt(kind: EffectKind, service?: string): string {
  const { thing, around } = subjectOf(service);
  const prompts: Record<EffectKind, string> = {
  splash: `Locked-off camera on this exact room. Bursts of thick liquid paint splash across the ${thing} in slow motion, and each splash leaves them a new solid colour: first deep navy blue, then crisp bright white, then back to exactly the colour in the photo, glossy and clean. Only their colour changes; ${around} stay exactly the same. End exactly on the photo. Stylised, satisfying, high-end commercial look. ${NOBODY}`,
  reveal: `A smooth before-and-after reveal in one room: the camera holds steady and the dated room transforms into the finished room, as a clean soft wipe of light passes across it. Start exactly on the first photo and end exactly on the second photo. ${NOBODY} Realistic, photographic, natural light.`,
  glide: `A slow, smooth, steady camera push-in toward the ${thing}, as if on a gimbal. ${SAME(around)} Nothing added, removed or changed, nothing moving except the camera. End exactly on the photo. ${NOBODY} Realistic, photographic, natural light.`,
  daylight: `Locked-off camera, time-lapse of daylight: soft morning sunlight drifts slowly across the room and settles into the light of the photo. ${SAME(around)} End exactly on the photo. ${NOBODY} Realistic, photographic.`,
  dusk: `Locked-off camera at dusk: the room starts in soft evening shade, then the lights come on one by one and the room settles into the warm, bright light of the photo. ${SAME(around)} End exactly on the photo. ${NOBODY} Realistic, photographic.`,
  };
  return prompts[kind];
}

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
 * and the starred and least used finished photos: a splash of colour first, a push-in last. Null when there are too few photos.
 */
export function pickScenes(service: AdService, photos: EffectPhoto[]): EffectScene[] | null {
  // The owner's starred best shots first, then the least used.
  const byUse = (a: EffectPhoto, b: EffectPhoto) => Number(Boolean(b.best)) - Number(Boolean(a.best)) || (a.uses ?? 0) - (b.uses ?? 0);
  const scenes: EffectScene[] = [];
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
  const finished = photos.filter((p) => usable(service, p) && !(pair && (p.id === pair.before.id || p.id === pair.after.id))).sort(byUse);
  // A splash of colour on a finished photo opens (never a before: the ad rules), the before washed into its after
  // comes next, and a calm push-in on a finished photo closes. With no pair, a second finished photo takes its place.
  const [first, second, third] = finished;
  if (!first) return null;
  scenes.push({ kind: "splash", from: first.id, to: first.id });
  if (pair) scenes.push({ kind: "reveal", from: pair.before.id, to: pair.after.id });
  else if (second) scenes.push({ kind: "glide", from: second.id, to: second.id });
  const last = pair ? second : third;
  if (last) scenes.push({ kind: "glide", from: last.id, to: last.id });
  return scenes.length === EFFECT_SCENES ? scenes : null;
}

/** The body of one scene's request: start and end on the real photos, silent, five seconds, full HD. */
export function effectRequest(scene: { kind: EffectKind }, fromUrl: string, toUrl: string, service?: string) {
  return {
    image_url: fromUrl,
    end_image_url: toUrl,
    prompt: effectPrompt(scene.kind, service),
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
