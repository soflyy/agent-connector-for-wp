import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { BrowserBar } from "./BrowserBar";
import { Cursor } from "./Cursor";
// @ts-ignore plain JS module shared with the scripts
import { DISSOLVE, H, W, cameraAt } from "./timeline.mjs";

export const GLOW =
  "radial-gradient(ellipse 22% 60% at 3% 38%, #2b3319 0%, transparent 100%), radial-gradient(ellipse 22% 60% at 97% 38%, #2b3319 0%, transparent 100%), #0a0b08";
const fill: React.CSSProperties = { position: "absolute", left: 0, top: 0, width: "100%", height: "100%", maxWidth: "none", display: "block" };
const pct = (v: number) => `${v * 100}%`;

const Typing: React.FC<{ t: any; frame: number }> = ({ t, frame }) => {
  if (frame < t.f || frame >= t.f + t.n) return null; // afterwards the capture shows its own caret
  const done = Math.min(t.stops.length, Math.floor(((frame - t.f) / t.n) * t.stops.length));
  const p = done ? t.stops[done - 1] : 0;
  const [x, y, w, h] = t.region;
  return (
    <div style={{ position: "absolute", left: pct(x), top: pct(y), width: pct(w), height: pct(h) }}>
      <div style={{ position: "absolute", left: pct(p), right: -1, top: 0, bottom: 0, background: p < 1 ? t.fill : "transparent" }} />
      <div style={{ position: "absolute", left: pct(p), top: "4%", bottom: "4%", width: 1, background: t.caret }} />
    </div>
  );
};

// The highlighted button, cut out of its own capture, so nothing else on the page changes with it.
const Hover: React.FC<{ h: any; src: string; frame: number }> = ({ h, src, frame }) => {
  const [x, y, w, hh] = h.region;
  const opacity = h.swap ? interpolate(frame, [h.f - 1, h.f + 3], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    : interpolate(frame, [h.f - 1, h.f + 3, Math.max(h.f + 4, h.end), Math.max(h.f + 4, h.end) + 4], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <div style={{ position: "absolute", overflow: "hidden", left: pct(x), top: pct(y), width: pct(w), height: pct(hh), opacity }}>
      <Img src={src} style={{ position: "absolute", maxWidth: "none", width: pct(1 / w), height: pct(1 / hh), left: pct(-x / w), top: pct(-y / hh) }} />
    </div>
  );
};

export const Video: React.FC<{ name: string; c: any }> = ({ name, c }) => {
  const frame = useCurrentFrame(), g = c.geometry;
  const src = (s: string) => staticFile(`screens/${name}/${s}.png`);
  const cam = cameraAt(g, c.keys, frame), prev = cameraAt(g, c.keys, Math.max(0, frame - 1));
  const speed = Math.hypot((cam.px - prev.px) * cam.s, (cam.py - prev.py) * cam.s) + Math.abs(cam.s - prev.s) * 900;
  const blur = interpolate(speed, [6, 90], [0, 9], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  let at = 0;
  c.layers.forEach((l: any, i: number) => { if (frame >= l.f) at = i; });
  const now = c.layers[at], before = c.layers[at - 1];
  const fade = before && !now.cut ? interpolate(frame, [now.f, now.f + DISSOLVE], [0.2, 1], { extrapolateRight: "clamp" }) : 1;
  const scroll = c.scrolls.find((s: any) => frame >= s.f && frame < s.f + s.n);
  const p = scroll ? interpolate(frame, [scroll.f, scroll.f + scroll.n], [0, 1], { easing: (x) => x * x * (3 - 2 * x) }) : 0;
  // Until the click changes the page the highlight is on top; during the dissolve it belongs to the old page.
  const lit = (old: boolean) => c.hovers.filter((h: any) => frame >= h.f && (old ? h.swap && frame >= h.end && frame < h.end + DISSOLVE : frame < (h.swap ? h.end : h.end + 4)))
    .map((h: any) => <Hover key={h.f} h={h} src={src(h.screen)} frame={frame} />);
  const bar = (s: string) => c.board.browser?.[s] ?? c.board.browser?.default ?? {};

  return (
    <AbsoluteFill style={{ background: "#0a0b08", overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          transformOrigin: "0 0",
          transform: `translate(${W / 2}px, ${H / 2}px) scale(${cam.s}) translate(${-cam.px}px, ${-cam.py}px)`,
          filter: blur > 0.2 ? `blur(${blur / cam.s}px)` : undefined,
        }}
      >
        <AbsoluteFill style={{ background: GLOW }} />
        <div style={{ position: "absolute", left: g.x, top: g.y, width: g.w, height: g.h, borderRadius: 18, overflow: "hidden", background: "#0a0b08", boxShadow: "0 30px 80px rgba(0,0,0,0.55)" }}>
          {g.bar > 0 ? <BrowserBar width={g.w} height={g.bar} {...bar(now.screen)} /> : null}
          <div style={{ position: "absolute", left: 0, top: g.bar, width: g.w, height: g.h - g.bar, overflow: "hidden" }}>
            {before ? <Img src={src(before.screen)} style={fill} /> : null}
            {lit(true)}
            <Img src={src(now.screen)} style={{ ...fill, opacity: fade }} />
            {lit(false)}
            {scroll ? (
              <div style={{ position: "absolute", left: pct(scroll.region[0]), top: pct(scroll.region[1]), width: pct(scroll.region[2]), height: pct(scroll.region[3]), overflow: "hidden", borderTopLeftRadius: scroll.radius * g.w, borderTopRightRadius: scroll.radius * g.w }}>
                {[[scroll.from, -scroll.by * p], [scroll.to, scroll.by * (1 - p)]].map(([s, dy]: any, i) => (
                  <div key={i} style={{ position: "absolute", overflow: "hidden", left: 0, width: "100%", height: "100%", top: pct(dy / scroll.region[3]), clipPath: i ? `inset(${pct(scroll.inset / scroll.region[3])} 0 0 0)` : undefined }}>
                    <Img src={src(s)} style={{ position: "absolute", maxWidth: "none", width: pct(1 / scroll.region[2]), height: pct(1 / scroll.region[3]), left: pct(-scroll.region[0] / scroll.region[2]), top: pct(-scroll.region[1] / scroll.region[3]) }} />
                  </div>
                ))}
              </div>
            ) : null}
            {c.types.map((t: any, i: number) => <Typing key={i} t={t} frame={frame} />)}
          </div>
        </div>
        <Cursor track={c.track} presses={c.presses} scale={g.w} />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
