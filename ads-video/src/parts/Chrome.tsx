import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { display, ZONES } from "../theme";
import type { Brand, Ratio } from "../types";

/** The brand's name, top left, for the whole ad. */
export const BrandChip: React.FC<{ brand: Brand; ratio: Ratio }> = ({ brand, ratio }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 16 } });
  return (
    <div
      style={{
        position: "absolute",
        left: 60,
        top: ZONES[ratio].chip,
        display: "flex",
        alignItems: "center",
        gap: 14,
        opacity: enter,
        transform: `translateX(${interpolate(enter, [0, 1], [-30, 0])}px)`,
      }}
    >
      {/* The spray gun mark and the name as the logo sets it: the first word in the accent colour, in capitals. */}
      <div style={{ width: 54, height: 54, borderRadius: 27, overflow: "hidden", border: "3px solid #fff", boxSizing: "border-box", backgroundColor: brand.primaryColor, flex: "none" }}>
        <Img src={staticFile("brand/mark-navy.png")} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </div>
      <div style={{ fontFamily: display, fontWeight: 400, fontSize: 40, letterSpacing: 1.5, textTransform: "uppercase", textShadow: "0 2px 12px rgba(0,0,0,0.55)", whiteSpace: "nowrap" }}>
        <span style={{ color: brand.accentColor }}>{brand.name.split(" ")[0]}</span>
        <span style={{ color: "#fff" }}> {brand.name.split(" ").slice(1).join(" ")}</span>
      </div>
    </div>
  );
};

/** A thin line across the top that fills as the ad plays. */
export const ProgressBar: React.FC<{ color: string }> = ({ color }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: 0, top: 0, height: 8, width: `${(frame / durationInFrames) * 100}%`, backgroundColor: color, opacity: 0.9 }} />
  );
};
