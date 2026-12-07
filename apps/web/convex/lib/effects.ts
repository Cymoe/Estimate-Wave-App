// AI effects ads (convex/effects.ts): scroll-stopping paint effects made by Higgsfield from our own real job
// photos, the whole ad long (the owner, Dec 2026: "the effects should be utilized the entire time"). Kept apart from
// the database so the choices and the requests can be tested on their own.
//
// The trust rule: every scene starts and ends on a real photo of our own work; the effect in between is plainly an
// effect (paint doing what paint can't), never passed off as footage of a job. The words follow the showcase rules.
// One exception the owner allowed (Dec 2026): the opening close-up ("macro"), paint rolling over one cabinet door,
// made from words alone. It is a paint shot, never shown or spoken of as a job of ours; real photos follow it.

import type { AdService } from "./ads";
import { isCollage, isDetailShot, photoOfService } from "./ads";

/** Higgsfield's developer API (docs.higgsfield.ai): one image-to-video request per scene. */
export const HIGGSFIELD_API = "https://api.higgsfield.ai";
// Seedance 2.5, the model the owner's own Higgsfield videos were made with, at 720p: $0.2647 a second
// (open.higgsfield.ai, Dec 2026), so a 15-second ad is about $4. The owner asked for the cheap setting, not 1080p
// ($0.6518 a second). The image-to-video takes no aspect ratio and follows the photo, so each photo is trimmed to a
// tall 720 by 1280 first (effectsPhoto.ts): the video comes out phone-shaped and is never blown up. Seedance 2.0 is
// cheaper at 480p but ranked well below 2.5 on Higgsfield's blind comparison; MAGI-2 answers "403 model_unavailable".
export const EFFECT_ENDPOINT = `${HIGGSFIELD_API}/bytedance/seedance-2.5/image-to-video`;
/**
 * MAGI-2 (Sand AI) is asked first: $0.08 a second at 1080p, about $1.20 an ad, second only to Seedance 2.5 on
 * Higgsfield's blind comparison, and it takes a tall aspect ratio itself. On the API it is "Contact sales": it
 * answered "403 model_unavailable" on the owner's developer account (Dec 2026), so when it says no, the scene is asked
 * of Seedance instead and nothing breaks. The day Higgsfield turns it on, the ads get cheaper with no change here.
 * Its request fields aren't in Higgsfield's published docs; these follow their image-to-video models' common names.
 */
export const MAGI_ENDPOINT = `${HIGGSFIELD_API}/sand/magi-2/image-to-video`;

/** Each scene's length and size. Billed per second of output on the owner's Higgsfield balance. */
export const EFFECT_SCENE_SEC = 5;
export const EFFECT_RESOLUTION = "720p";
/** How many scenes an effects ad is made of. */
export const EFFECT_SCENES = 3;
/** How often the app asks Higgsfield whether the scenes are done, and for how long before it gives up. */
export const EFFECT_POLL_SEC = 20;
export const EFFECT_POLL_TRIES = 60;

export type EffectKind = "reveal" | "daylight" | "glide" | "dusk" | "splash" | "wave" | "ribbons" | "sheen" | "macro";

/**
 * The eye-catcher each ad opens on, taken in turn so no two ads in a row open alike (the owner, Dec 2026: "a surprise,
 * but it has to be something catchy that will catch attention"). Each is a bold effect on a finished photo of ours that
 * ends exactly on that photo; the calm scenes after it show the real result plainly.
 */
// The pour ("wave") and the sheen are no longer opened on (Dec 2026): in the first live ad the pour ran down the island
// like mud, and the sheen, tried on its own, left the cabinets a glittery olive instead of their real colour.
// The ribbons are out too: the owner picked the splash as a decent one (Dec 2026); a ribbons test ended on black.
export const OPENERS: readonly EffectKind[] = ["splash"];
/** The colours the paint passes through before it settles back on the real one, also taken in turn. */
export const PALETTES: ReadonlyArray<readonly [string, string]> = [
  ["deep navy blue", "crisp bright white"],
  ["matte black", "soft sage green"],
  ["charcoal grey", "warm cream"],
  ["forest green", "bright white"],
];
const asKind = (k: string): EffectKind => ((["reveal", "daylight", "glide", "dusk", "splash", "wave", "ribbons", "sheen", "macro"] as string[]).includes(k) ? (k as EffectKind) : "glide");
export { asKind };

/**
 * What each effect does, in the owner's own words from the Higgsfield videos he made by hand and called "so perfect"
 * (Dec 2026; this replaces his earlier "don't throw paint on it, that is cheesy"). One clear, specific action per
 * scene, the room named as it is, what must stay the same said plainly. Every scene starts and ends on our real photo.
 */
/** What the paint is on, and what stays put around it, for each kind of work. */
const SUBJECT: Record<string, { thing: string; around: string }> = {
  cabinets: { thing: "cabinet doors and drawer fronts", around: "the counters, wall, backsplash, window, floor, appliances, hardware and objects" },
  exterior: { thing: "house siding and trim", around: "the roof, windows, yard, driveway, sky and everything else" },
  interior: { thing: "painted walls", around: "the floor, furniture, windows, doors and objects" },
};
const subjectOf = (service?: string) => SUBJECT[service ?? ""] ?? { thing: "painted surfaces", around: "everything else in the picture" };
const SAME = (around: string) => `Everything stays exactly as in the photo: ${around}, and the lighting.`;
const NOBODY = "No people, no hands, no brushes, no text.";
export const MACRO_PROMPT =
  "Macro close-up, slow motion: a smooth wave of thick, glossy, satin white paint rolls down across a dated honey-oak shaker kitchen cabinet door, covering the wood grain completely and leaving a flawless, smooth painted finish with a soft sheen. A brass handle stays in place. Clean studio lighting, shallow depth of field, high-end product commercial look. No people, no hands, no brushes, no text.";
/** What the writer is told the opening close-up shows, so its line stops the scroll and claims no job. */
export const MACRO_SEEN = "a close-up of fresh paint rolling over one cabinet door: a paint effect, not a job of ours, so its line never calls it our work or a customer's kitchen";
export function effectPrompt(kind: EffectKind, service?: string, variant = 0): string {
  const { thing, around } = subjectOf(service);
  const [first, second] = PALETTES[((variant % PALETTES.length) + PALETTES.length) % PALETTES.length];
  const prompts: Record<EffectKind, string> = {
  // Not asked of Higgsfield by the app: the opening close-up is a clip kept ready (effects.ts addOpener). These are
  // the words the owner's first one was made with, kept so another can be made the same way.
  macro: MACRO_PROMPT,
  // One wave over and one wave back (Dec 2026): the owner's "pretty sexy" sweep on the white shaker kitchen. The
  // earlier bursts in three colours left paint on counters and backsplash; less asked, and everything that stays
  // clean named, came out smooth.
  splash: `Locked-off camera on this exact room, which never changes. In slow motion, one thick, glossy wave of ${first} liquid paint sweeps from left to right across the ${thing} only, coating them for a moment; then a second wave of glossy paint sweeps back across them and leaves them exactly the colour in the photo, smooth and flawless. The paint touches only the ${thing}: ${around} stay perfectly clean and exactly the same the whole time, with no drips or puddles. The first frame and the last frame are exactly the photo. End exactly on the photo. Stylised, satisfying, high-end commercial look. ${NOBODY}`,
  wave: `Locked-off camera on this exact room. In slow motion, a thick, glossy wave of ${first} paint pours down from the top and flows over the ${thing}, coating them completely; then a second wave of ${second} paint follows; then the last wave settles into exactly the colour in the photo, with a smooth, flawless finish. The paint flows only over the ${thing}: ${around} stay clean and exactly the same. End exactly on the photo. Stylised, satisfying, high-end commercial look. ${NOBODY}`,
  ribbons: `Locked-off camera on this exact room. Long, silky ribbons of liquid paint in ${first} and ${second} swirl through the air in slow motion and wrap around the ${thing}, then melt away into a smooth finish in exactly the colour in the photo. The ribbons touch only the ${thing}: ${around} stay clean and exactly the same. End exactly on the photo. Stylised, satisfying, high-end commercial look. ${NOBODY}`,
  sheen: `Locked-off camera on this exact room. The ${thing} start dull and flat, then a bright, glossy sheen of light sweeps slowly across them from one side to the other, and behind it they gleam with a fresh, smooth, freshly painted finish in exactly the colour in the photo, with small sparkles of light on the edges. ${around} stay exactly the same. End exactly on the photo. Satisfying, high-end commercial look. ${NOBODY}`,
  reveal: `A smooth before-and-after reveal in one room: the camera holds steady and the dated room transforms into the finished room, as a clean soft wipe of light passes across it. Start exactly on the first photo and end exactly on the second photo. ${NOBODY} Realistic, photographic, natural light.`,
  glide: `A smooth, slow cinematic dolly-in toward the ${thing}, steady and clearly moving the whole time, like a high-end home showcase video; the ${thing} stay centred and slowly fill more of the frame. ${SAME(around)} Nothing added, removed or changed, nothing moving except the camera. ${NOBODY} Realistic, photographic, natural light.`,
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
 * and the starred and least used finished photos: an eye-catcher first (taken in turn), a push-in last. Null when there are too few photos.
 */
export function pickScenes(service: AdService, photos: EffectPhoto[], turn = 0, macro = false): EffectScene[] | null {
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
  // An eye-catcher on a finished photo opens (never a before: the ad rules), the before washed into its after
  // comes next, and a calm push-in on a finished photo closes. With no pair, a second finished photo takes its place.
  const [first, second, third] = finished;
  if (!first) return null;
  const opener = OPENERS[((turn % OPENERS.length) + OPENERS.length) % OPENERS.length];
  if (macro) {
    // The close-up opens (it stands on no photo: `from` and `to` name the photo the next real scene shows, only so
    // the scene has one). Then real work for the rest: the paint splash on a finished photo (the owner's other pick),
    // and last a before washed into its after when there is a pair, else a push-in on a second finished photo.
    scenes.push({ kind: "macro", from: first.id, to: first.id }, { kind: opener, from: first.id, to: first.id });
    if (pair) scenes.push({ kind: "reveal", from: pair.before.id, to: pair.after.id });
    else if (second) scenes.push({ kind: "glide", from: second.id, to: second.id });
    return scenes.length === EFFECT_SCENES ? scenes : null;
  }
  scenes.push({ kind: opener, from: first.id, to: first.id });
  if (pair) scenes.push({ kind: "reveal", from: pair.before.id, to: pair.after.id });
  else if (second) scenes.push({ kind: "glide", from: second.id, to: second.id });
  const last = pair ? second : third;
  if (last) scenes.push({ kind: "glide", from: last.id, to: last.id });
  return scenes.length === EFFECT_SCENES ? scenes : null;
}

/** The body of one scene's request: start and end on the real photos, silent, five seconds, full HD. */
/**
 * Whether a scene is pinned to an end photo. A push-in is not: asked to end on the very photo it starts on, the
 * camera has nowhere to go, and the first live ad's two push-ins came out as ten seconds of still photo (Dec 2026).
 * It starts on our real photo and only moves closer to it, so nothing in it is made up.
 */
export const pinsEnd = (kind: EffectKind) => kind !== "glide";

export function effectRequest(scene: { kind: EffectKind }, fromUrl: string, toUrl: string, service?: string, variant = 0) {
  return {
    image_url: fromUrl,
    ...(pinsEnd(scene.kind) ? { end_image_url: toUrl } : {}),
    prompt: effectPrompt(scene.kind, service, variant),
    duration: EFFECT_SCENE_SEC,
    resolution: EFFECT_RESOLUTION,
    generate_audio: false,
  };
}

/** The same scene asked of MAGI-2: phone-shaped, silent, five seconds. */
export function magiRequest(scene: { kind: EffectKind }, fromUrl: string, toUrl: string, service?: string, variant = 0) {
  return {
    image_url: fromUrl,
    ...(pinsEnd(scene.kind) ? { end_image_url: toUrl } : {}),
    prompt: effectPrompt(scene.kind, service, variant),
    duration: EFFECT_SCENE_SEC,
    aspect_ratio: "9:16",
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

/** The size of the tall photo a scene is made from: the frame Seedance's video follows, at the size it is made in. */
export const TALL_WIDTH = 720;
export const TALL_HEIGHT = 1280;

/**
 * The middle 9:16 part of a photo: the whole height of a wide photo, the whole width of a tall one. Higgsfield's
 * image-to-video takes no aspect ratio and follows the photo, so a wide photo made a wide video, and the renderer
 * then blew its middle strip up to fill the phone screen (soft and cut off). Cropping first keeps every pixel sharp.
 */
export function tallCrop(width: number, height: number): { left: number; top: number; width: number; height: number } {
  const want = TALL_WIDTH / TALL_HEIGHT;
  if (width / height > want) {
    const w = Math.round(height * want);
    return { left: Math.floor((width - w) / 2), top: 0, width: w, height };
  }
  const h = Math.round(width / want);
  return { left: 0, top: Math.floor((height - h) / 2), width, height: h };
}

/** The crop of RGBA pixels, scaled to the tall size by averaging (bilinear), as RGBA pixels. */
export function cropToTall(src: { width: number; height: number; data: Uint8Array }): { width: number; height: number; data: Uint8Array } {
  const c = tallCrop(src.width, src.height);
  const out = new Uint8Array(TALL_WIDTH * TALL_HEIGHT * 4);
  const sx = c.width / TALL_WIDTH;
  const sy = c.height / TALL_HEIGHT;
  for (let y = 0; y < TALL_HEIGHT; y++) {
    const fy = Math.min(c.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(c.height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < TALL_WIDTH; x++) {
      const fx = Math.min(c.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(c.width - 1, x0 + 1);
      const wx = fx - x0;
      const at = (xx: number, yy: number) => ((c.top + yy) * src.width + c.left + xx) * 4;
      const a = at(x0, y0), b = at(x1, y0), d = at(x0, y1), e = at(x1, y1);
      const o = (y * TALL_WIDTH + x) * 4;
      for (let k = 0; k < 3; k++) {
        const top = src.data[a + k] * (1 - wx) + src.data[b + k] * wx;
        const bottom = src.data[d + k] * (1 - wx) + src.data[e + k] * wx;
        out[o + k] = Math.round(top * (1 - wy) + bottom * wy);
      }
      out[o + 3] = 255;
    }
  }
  return { width: TALL_WIDTH, height: TALL_HEIGHT, data: out };
}
