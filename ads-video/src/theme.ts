import { loadFont } from "@remotion/fonts";
import { staticFile } from "remotion";

/** The fonts are files in public/fonts (both under the Open Font License), so a render needs no font server. */
/**
 * The lettering of every ad, after Goodyear's (the owner, Nov 2026: the videos now match the stills): heavy condensed
 * capitals for anything said loud, an italic serif for the small line, a plain sans for reading text. `display` used
 * to be Montserrat; the same name now gives the condensed face, so every title, label and caption follows.
 */
export const display = "Anton";
export const body = "Inter";
export const poster = "Anton";
export const kicker = "Playfair Display";
// One weight on file, offered at the weights the ads ask for, so the browser never fakes a bold of its own.
for (const weight of ["400", "700", "800"]) void loadFont({ family: display, weight, url: staticFile("fonts/anton-latin-400-normal.woff2") });
void loadFont({ family: kicker, weight: "600", style: "italic", url: staticFile("fonts/playfair-display-latin-600-italic.woff2") });
for (const [family, weight, file] of [
  [body, "500", "inter-latin-500-normal.woff2"],
  [body, "600", "inter-latin-600-normal.woff2"],
] as const)
  void loadFont({ family, weight, url: staticFile(`fonts/${file}`) });

export const INK = "#0b121c";
export const PAPER = "#ffffff";

/** Where each part of the frame sits, top and height in pixels. The tall size keeps clear of the app's own buttons. */
export const ZONES = {
  // The tall size is shown in Reels and Stories, where Meta lays its own Get quote button, caption and buttons over
  // roughly the bottom third and the Page's name over the top (the owner, Nov 2026: our captions sat under the
  // button). Everything worth reading stays between about 250 and 1250 of the 1920.
  "9x16": { chip: 84, head: { top: 250, height: 250 }, card: { top: 520, height: 500 }, captions: { top: 1040, height: 200 } },
  "4x5": { chip: 40, head: { top: 104, height: 190 }, card: { top: 312, height: 640 }, captions: { top: 972, height: 230 } },
} as const;

/** The band of the tall frame Meta leaves clear in Reels and Stories; scripts/safe-zones.mjs refuses a video with words outside it. */
export const SAFE_TALL = { top: 250, bottom: 1250 } as const;

/** The widest a photo card or a block of words may be. */
export const WIDE = 960;
