import React, { useEffect, useState } from "react";
import { AbsoluteFill, Img, continueRender, delayRender, staticFile } from "remotion";
import { ART, CURSOR_SCALE } from "./Cursor";

const LEFT = 850, WIDTH = 970;

export const Poster: React.FC<{ name: string; c: any }> = ({ name, c }) => {
  const [handle] = useState(() => delayRender("poster font"));
  useEffect(() => {
    new FontFace("Poster Inter", `url(${staticFile("brand/InterVariable.ttf")})`, { weight: "100 900" }).load().then((f) => {
      document.fonts.add(f);
      continueRender(handle);
    });
  }, [handle]);
  const p = c.board.poster, [x, y, w, h] = p.crop, [iw, ih] = c.sizes[p.screen];
  const height = Math.min(1500, (WIDTH * (h * ih)) / (w * iw)), top = Math.max(120, (1080 - height) / 2);
  const cur = p.cursor ? ART[{ hand: "h", arrow: "a", text: "i" }[p.cursor.shape as "hand"] ?? "h"] : null;
  const k = (CURSOR_SCALE * 1.1) / 6;
  return (
    <AbsoluteFill style={{ overflow: "hidden", background: "radial-gradient(ellipse 85% 110% at 76% 46%, #333d1e 0%, #0d0f0a 100%)" }}>
      <div style={{ position: "absolute", left: 120, top: 0, bottom: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
        {p.icon ? <Img src={staticFile(`brand/${p.icon}`)} style={{ width: 148, height: 148, marginBottom: 52 }} /> : null}
        <div style={{ fontFamily: "Poster Inter", fontWeight: 700, fontSize: 122, lineHeight: 1.04, letterSpacing: "-0.045em", color: "#f7f6f0" }}>
          {p.title.map((l: string) => <div key={l} style={{ whiteSpace: "nowrap" }}>{l}</div>)}
        </div>
      </div>
      <div style={{ position: "absolute", left: LEFT, top, width: WIDTH, height }}>
        <div style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: p.radius ?? 26, boxShadow: "0 40px 110px rgba(0,0,0,0.6)" }}>
          <Img src={staticFile(`screens/${name}/${p.screen}.png`)} style={{ position: "absolute", maxWidth: "none", width: WIDTH / w, height: height / h, left: (-x * WIDTH) / w, top: (-y * height) / h }} />
        </div>
        {cur ? (
          <Img src={staticFile(`cursors/${cur.file}.png`)} style={{ position: "absolute", maxWidth: "none", width: cur.w * k, height: cur.h * k, left: ((p.cursor.at[0] - x) / w) * WIDTH - cur.tip[0] * k, top: ((p.cursor.at[1] - y) / h) * height - cur.tip[1] * k }} />
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
