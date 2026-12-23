import React from "react";
import { Img, interpolate, staticFile, useCurrentFrame } from "remotion";

// Artwork is 6x recording pixels, where a window is 3024 pixels wide.
export const ART: Record<string, { file: string; w: number; h: number; tip: [number, number] }> = {
  a: { file: "arrow", w: 336, h: 480, tip: [60, 60] },
  h: { file: "hand", w: 384, h: 384, tip: [166, 90] },
  i: { file: "ibeam", w: 276, h: 264, tip: [137, 132] },
};
export const CURSOR_SCALE = 2.1; // about twice the real size

export const Cursor: React.FC<{ track: [string, number, number][]; presses: number[]; scale: number }> = ({ track, presses, scale }) => {
  const frame = useCurrentFrame();
  const [type, x, y] = track[Math.min(frame, track.length - 1)];
  const S = ((scale / 3024) * CURSOR_SCALE) / 6;
  const press = Math.max(0, ...presses.map((f) => interpolate(frame, [f - 2, f + 1, f + 6], [0, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })));
  return (
    <>
      {Object.entries(ART).map(([key, a]) => (
        <Img
          key={key}
          src={staticFile(`cursors/${a.file}.png`)}
          style={{
            position: "absolute", left: 0, top: 0, maxWidth: "none", width: a.w * S, height: a.h * S,
            transformOrigin: `${a.tip[0] * S}px ${a.tip[1] * S}px`,
            transform: `translate(${x - a.tip[0] * S}px, ${y - a.tip[1] * S}px) scale(${key === "i" ? 1 : 1 - 0.1 * press})`,
            filter: key === "h" ? "drop-shadow(0 1px 2px rgba(0,0,0,0.4))" : undefined,
            opacity: key === type ? 1 : 0,
          }}
        />
      ))}
    </>
  );
};
