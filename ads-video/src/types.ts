/** What one ad is rendered from. Everything on screen comes from here: the renderer writes no words of its own. */
export type Ratio = "9x16" | "4x5";

export interface Photo {
  /** A link, or a file under public/. */
  src: string;
  width: number;
  height: number;
  /** What to move in on, each 0 to 100 across and down the photo. Without any, a little above the middle. */
  focus?: Array<{ x: number; y: number }>;
  /** A few seconds of this same photo with the camera moving, when one has been made and checked. */
  motion?: { src: string };
  /**
   * The part of the photo to show, 0 to 100, when it is two pictures in one (a before and its after in one image):
   * of its width when they are side by side, of its height (`down`) when one is above the other. The queue script
   * cuts the file to it before anything is drawn, so the page never sees the rest.
   */
  crop?: { from: number; to: number; down?: boolean };
  /** The unfinished state of a job. A reel never opens or closes on one. */
  before?: boolean;
}

/** One spoken line, and when ElevenLabs says it. */
export interface Line {
  voice: string;
  start: number;
  end: number;
  /** A few words pinned to the photo while this line is said ("Floors covered"). */
  label?: string;
  /** When the voice says each word of the line, when it is known. */
  words?: Array<{ text: string; start: number; end: number }>;
  /** In a reel, the photos shown while this line is said, the line's own first. Without any, the line has the one in `photos`. */
  photos?: Photo[];
  /** In an explainer, how this line's point is marked once it has been said: a tick for what to look for, a cross for what's left out. */
  mark?: "check" | "cross";
  /** In an explainer, the corner a no-prep quote cuts on this point ("Paint over the trim"): shown crossed out first, in words only. */
  skip?: string;
}

export interface Brand {
  name: string;
  primaryColor: string;
  accentColor: string;
  markets: string[];
}

/** A video clip. It sets a scene; it is never shown as the brand's own finished work. */
export interface Clip {
  src: string;
  width: number;
  height: number;
  /** Seconds into the clip to start from. */
  from?: number;
  /** Where its subject sits across the clip, 0 (left) to 100 (right), so a wide clip is cut to a tall frame around it. */
  focusX?: number;
}

export interface Message {
  from: "them" | "us";
  text: string;
  /** When it arrives, in seconds. */
  at: number;
}

export interface Stat {
  /** The number that counts up to its value and stops. */
  value: number;
  label: string;
}

export type Style =
  /** A real before photo; the after wipes across behind a moving divider. photos[0] is the before, photos[1] the after. */
  | {
      kind: "beforeAfter";
      /** The word the divider crosses on. */
      crossOn?: string;
      /** Otherwise the second it crosses at: where the first line on the after photo starts. */
      crossAt?: number;
    }
  /** A finished room starts dim and grey; light and colour sweep across it. */
  | { kind: "lightUp" }
  /** Numbers that count and snap into place, one per spoken line after the first. */
  | { kind: "counter"; stats: Stat[] }
  /** No photos: each spoken line arrives as large moving words, and the points collect underneath. */
  | { kind: "kineticText" }
  /** No photos and no voice: a homeowner's questions and the brand's answers arrive as message bubbles. */
  | { kind: "chat"; messages: Message[]; /** When the ask takes over, in seconds. */ askAt: number }
  /** A moving clip from outside the Library fills the frame for the first line; the job's own photos carry the rest. */
  | { kind: "stockMix"; clip: Clip }
  /** The photos fill the frame and never sit still: each line is cut into a few shots, close and wide, and a new line arrives with a move. */
  | { kind: "reel" }
  /** A job site video run as it was shot (`footage`), its own sound the voice, with its title, captions and the ask. */
  | { kind: "footage"; showcase?: boolean; /** The clip fills the frame, trimmed, instead of being shown whole over a soft copy of itself. */ fill?: boolean }
  /** The plain looks: the photos and the voice, no title, labels or effects. cuts: hard cuts; drift: slow move and fades; line: one line of text per photo, no subtitles. */
  | { kind: "plain"; look: "cuts" | "drift" | "line" }
  /**
   * No photos: a short lesson drawn as graphics. The first line's words slam in as the title under a small tag;
   * each line after it adds a numbered point (its label) that is ticked, or crossed, once it has been said.
   */
  | { kind: "explainer"; /** A few words above the title naming the subject ("Painting quotes"). */ tag?: string; /** Drawn as printed photo cards piled on a board, with rings and stickers, instead of a list over a full-frame photo. */ look?: "collage" | "swiss" | "kinetic" | "markup" | "slices" | "versus"; /** Sharper moves in the dark-box look: hard cuts with a flash, entrances keyed to the words, a jolt when things land. */ snappy?: boolean };

/** What plays under the voice. Every part is optional; an ad without any is the voice alone. */
export interface Sound {
  /** The music, kept low under the voice and let up on the ask. */
  music?: string;
  /** Seconds into the track to start from. */
  musicFrom?: number;
  /** Where the track's beats fall, in seconds from where it starts playing here, so a cut inside a line can land on one. */
  beats?: number[];
  /** Short effects: a new line arriving, a label landing, the ask. */
  move?: string;
  land?: string;
  ask?: string;
}

// A type, not an interface: Remotion reads a composition's props as a plain record.
export type AdProps = {
  ratio: Ratio;
  style: Style;
  brand: Brand;
  /** The words at the top for the whole ad. */
  headline: string;
  /** The spoken lines in order. The end card comes up as the last sentence of the last line starts. */
  lines: Line[];
  /** The voice track, and how long it runs. */
  audio: string;
  audioSec: number;
  /** How long the end card holds after the last line, when not the usual HOLD_SEC (a showcase holds longer, to give time to tap). */
  holdSec?: number;
  /** One photo per spoken line; a photo used for lines in a row stays up. */
  photos: Photo[];
  /** In a reel, photos that fit the ad and that no line uses: the opening and the closing look-back show these before showing one again. */
  spare?: Photo[];
  sound?: Sound;
  /** Sharper moves, for a sample until the owner says yes: photos ramp in fast then drift, kick on the beat, the music drops out just before the ask, and the ask lands hard. */
  punch?: boolean;
  /**
   * The steady reel, the look of every reel (the owner chose it, Nov 2026): each photo up once while its line is
   * said, shown whole over a soft copy of itself instead of cropped, drifting in slowly; photos change with a soft
   * fade; no flashes. `false` draws the old cut-and-zoom reel, for comparison only.
   */
  steady?: boolean;
  /**
   * An on-camera creator's take, filmed in front of a green screen: keyed and stood in front of the photos
   * (parts/Presenter.tsx). Its sound is the voice, so `audio` is the same file.
   */
  presenter?: { src: string };
  /** A job site video, for the footage style: the whole picture, and (as `audio`) the sound. */
  footage?: { src: string; clips?: string[] };
};

export const FPS = 30;
export const SIZES: Record<Ratio, { width: number; height: number }> = {
  "9x16": { width: 1080, height: 1920 },
  "4x5": { width: 1080, height: 1350 },
};
/** How long the end card holds after the voice has finished. */
export const HOLD_SEC = 1.6;

/** A still image ad: one frame, a line, what backs it up and the button. */
export type StillProps = {
  ratio: Ratio;
  brand: Brand;
  headline: string;
  sub: string;
  /** Fills the frame behind the words; without one the brand's colours do. */
  photo?: Photo;
  /** A before and its after from the same job: shown one above the other, the before on top, each marked. */
  pair?: [Photo, Photo];
  /** Three or four finished jobs, each from a different home, shown together under the headline. */
  grid?: Photo[];
  /** Where the words sit, so ads don't all look alike: 0 top, 1 a band across the middle, 2 low, 3 a card in the middle. */
  variant?: number;
  /** Nothing printed on the picture: the photo (or the before and its after) and the small mark only. */
  clean?: boolean;
};
