import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { BigTextProps, WithDuration } from "../catalog";
import { fontFace, serif } from "../fonts";
import { typeface } from "../typefaces";
import { blurIn, blurOut, fadeOut, ramp, unit } from "../ui/anim";
import { behindLayout } from "../ui/placement";

/** Average advance of Newsreader semibold at -0.035em, in em: enough to fit a word to the width. */
const ADVANCE = 0.62;

/** Giant word(s) across the frame; behind the person when the clip says so. */
export const BigText: React.FC<WithDuration<BigTextProps>> = (p) => {
  const frame = useCurrentFrame();
  const { width: W, height: H } = useVideoConfig();
  const k = unit(W, H);
  const lines = p.text.split("\n").map((l) => l.trim()).filter(Boolean);
  const longest = Math.max(...lines.map((l) => l.length), 1);
  const face = fontFace(p.font, p.weight);
  const advance = (face && typeface(p.font)?.advance) || ADVANCE;
  const wanted = p.size ? p.size * k : Math.min(460 * k, (W * 0.92) / (longest * advance));
  const layout = behindLayout(p.subject, (lines.length * wanted * 0.88) / H, p.position);
  // Placed from the head, an auto-sized block fits between the top tabs and the top of the head; a
  // size or a y given is kept as is (a title touching the top, its foot behind the hair).
  const size = p.size || p.y !== undefined ? wanted : Math.min(wanted, (layout.maxH * H) / (lines.length * 0.88));
  const cy = p.y ?? layout.y;
  const out = fadeOut(frame, p.duration, 8);
  let wi = 0;
  return (
    <AbsoluteFill style={blurOut(out, size * 0.3)}>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: `${cy * 100}%`,
          transform: "translateY(-50%)",
          textAlign: "center",
          ...(face ?? serif(p.weight ?? 700)),
          fontSize: size,
          lineHeight: 0.88,
          letterSpacing: face ? "-0.01em" : "-0.035em",
          color: p.color,
          textShadow: `0 ${size * 0.02}px ${size * 0.12}px rgba(0,0,0,0.18)`,
        }}
      >
        {lines.map((l, li) => (
          <div key={li} style={{ display: "flex", justifyContent: "center", columnGap: "0.18em", whiteSpace: "nowrap" }}>
            {l.split(" ").map((w) => {
              const t = ramp(frame, 2 + wi++ * 3, 14);
              return (
                <span key={wi} style={{ ...blurIn(t, size * 0.3), transform: `${blurIn(t, size * 0.3).transform ?? ""} scale(${1.04 - 0.04 * t})` }}>
                  {w}
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
