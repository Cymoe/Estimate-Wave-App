import { AbsoluteFill, Img, OffthreadVideo, staticFile } from "remotion";
import { source } from "../Ad";
import { poster } from "../theme";

/**
 * A job site video, as it was shot. It is shown whole: a clip that doesn't fill the frame (shot sideways for a tall
 * ad) sits in the middle over a soft, dark copy of itself, the same way a steady reel shows a photo. Nothing moves
 * it or cuts it. Its sound is the ad's voice (played by the Ad as its audio), so the picture here plays muted.
 * The brand's mark and name sit faded in the middle, as a watermark.
 */
/** How strongly the watermark shows over the clip: faint enough that the work stays the subject. */
const WATERMARK = 0.2;

export const Footage: React.FC<{ src: string; name?: string; fill?: boolean }> = ({ src, name, fill }) => (
  <AbsoluteFill style={{ overflow: "hidden" }}>
    {/* With `fill` (an AI effects ad on the feed size) the clip covers the frame and needs no soft copy behind it. */}
    {fill ? null : (
      <OffthreadVideo
        src={source(src)}
        muted
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", filter: "blur(36px) brightness(0.45)", transform: "scale(1.15)" }}
      />
    )}
    <OffthreadVideo src={source(src)} muted style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: fill ? "cover" : "contain" }} />
    {/* A faded watermark in the middle of every job site clip (the owner, Nov 2026): the mark and the name, in white. */}
    {name ? (
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", opacity: WATERMARK, pointerEvents: "none" }}>
        <Img src={staticFile("brand/mark-gold.png")} style={{ width: 300, height: 300, objectFit: "contain", filter: "brightness(0) invert(1)" }} />
        <div style={{ fontFamily: poster, fontSize: 74, letterSpacing: 3, color: "#fff", textTransform: "uppercase", marginTop: -18, whiteSpace: "nowrap" }}>{name}</div>
      </AbsoluteFill>
    ) : null}
  </AbsoluteFill>
);
