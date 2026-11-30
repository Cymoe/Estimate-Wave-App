// Keeps a tall (9x16) video's words and logo clear of what Meta lays over it.
//
// In Reels and Stories, Meta puts the Page's picture and name over the top of the video and its own Get quote
// button, caption and buttons over about the bottom third. Twice an ad reached Meta with our words under those
// (the logo under the Page name, captions under the button; the owner, Nov 2026). So every tall video is checked
// before it is handed in: a few frames are drawn again with the photos and clip swapped for plain black, which
// leaves only what we draw on top, and the two zones Meta covers are measured for sharp detail (words, a logo).
// Any found, and the ad is refused with the reason. The feed size isn't checked: Meta's buttons sit outside it.

import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { renderStill, selectComposition } from "@remotion/renderer";

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG || "ffmpeg";

/** The band of a 1920-tall frame Meta leaves clear (ads-video/src/theme.ts SAFE_TALL holds the same numbers). */
export const SAFE_TALL = { top: 250, bottom: 1250, height: 1920 };
/** Our own thin progress line runs along the very top edge; it isn't words. */
const PROGRESS_LINE = 14;
/** How much sharp detail a covered zone may hold (the mean of its edge picture, 0 to 255) before it counts as words. */
export const DETAIL_MAX = 0.6;
const BLACK = "brand/black.png";

/** The ad's props with every photo, clip and person swapped for black, so only what is drawn on top is left. */
export function probeProps(props, blackClip) {
  const dark = (p) => ({ ...p, src: BLACK, crop: undefined });
  const out = {
    ...props,
    photos: (props.photos ?? []).map(dark),
    lines: (props.lines ?? []).map((l) => (l.photos ? { ...l, photos: l.photos.map(dark) } : l)),
    ...(props.spare ? { spare: props.spare.map(dark) } : {}),
    ...(props.footage ? { footage: { ...props.footage, src: blackClip } } : {}),
  };
  delete out.presenter;
  return out;
}

/** The frames to look at: the title, the middle of each spoken line, and the end card. */
export function probeFrames(props, fps, durationInFrames) {
  const last = durationInFrames - 1;
  const at = [{ frame: Math.min(last, Math.round(0.7 * fps)), what: "the opening" }];
  (props.lines ?? []).forEach((l, i) => {
    if (typeof l.start === "number" && typeof l.end === "number") at.push({ frame: Math.min(last, Math.round(((l.start + l.end) / 2) * fps)), what: `line ${i + 1}` });
  });
  at.push({ frame: Math.max(0, last - Math.round(0.4 * fps)), what: "the end card" });
  // A long ad is sampled, the opening and the end card always kept.
  const middle = at.slice(1, -1);
  const step = Math.max(1, Math.ceil(middle.length / 8));
  return [at[0], ...middle.filter((_, i) => i % step === 0), at[at.length - 1]].filter((x, i, all) => all.findIndex((y) => y.frame === x.frame) === i);
}

/** How much sharp detail a strip of a picture holds, from `from` to `to` of a 1920-tall frame. */
export async function zoneDetail(png, from, to) {
  const crop = `crop=iw:ih*${(to - from) / SAFE_TALL.height}:0:ih*${from / SAFE_TALL.height}`;
  const { stdout, stderr } = await run(ffmpeg, ["-hide_banner", "-loglevel", "info", "-i", png, "-vf", `${crop},edgedetect=low=0.08:high=0.2,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`, "-f", "null", "-"], { maxBuffer: 8 * 1024 * 1024 });
  const m = `${stdout}\n${stderr}`.match(/lavfi\.signalstats\.YAVG=([0-9.]+)/);
  if (!m) throw new Error("the safe-zone check couldn't measure a frame");
  return Number(m[1]);
}

/**
 * Checks one tall video. Gives back nothing when it is clear, or the reason it isn't. `dir` is the ad's own folder
 * inside the bundle's public folder (the black clip is made there); `folder` is that folder's path as the page sees it.
 */
export async function checkTall({ props, serveUrl, dir, folder, browserExecutable, report }) {
  if (props.ratio !== "9x16") return null;
  let blackClip;
  if (props.footage) {
    blackClip = `${folder}/black.mp4`;
    const seconds = Math.ceil((props.audioSec ?? 10) + 4);
    await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=black:s=540x960:r=30:d=${seconds}`, "-f", "lavfi", "-i", `anullsrc=r=44100:cl=stereo`, "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "black.mp4")]);
  }
  const probe = probeProps(props, blackClip);
  const composition = await selectComposition({ serveUrl, id: "Ad", inputProps: probe, browserExecutable, logLevel: "error" });
  const shots = path.join(dir, "probe");
  await mkdir(shots, { recursive: true });
  const top = [];
  const bottom = [];
  for (const { frame, what } of probeFrames(probe, composition.fps, composition.durationInFrames)) {
    const png = path.join(shots, `f${frame}.png`);
    await renderStill({ composition, serveUrl, output: png, inputProps: probe, frame, scale: 0.5, imageFormat: "png", browserExecutable, logLevel: "error" });
    const up = await zoneDetail(png, PROGRESS_LINE, SAFE_TALL.top);
    const down = await zoneDetail(png, SAFE_TALL.bottom, SAFE_TALL.height);
    report?.({ frame, what, top: up, bottom: down });
    if (up > DETAIL_MAX) top.push(what);
    if (down > DETAIL_MAX) bottom.push(what);
  }
  const why = [
    top.length ? `under the Page's name Meta shows at the top (at ${top[0]})` : "",
    bottom.length ? `under Meta's Get quote button and caption at the bottom (at ${bottom[0]})` : "",
  ].filter(Boolean);
  return why.length ? `On the tall size, words or a logo sit ${why.join(" and ")}, so this video wasn't handed in` : null;
}
