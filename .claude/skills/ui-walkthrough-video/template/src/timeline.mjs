// Turns a storyboard into camera keys, a cursor track and screen layers.
// Shared by the renderer and the checks, so both agree on what is in frame.
export const FPS = 30, W = 1920, H = 1080;
export const MOVE = 17;       // frames per camera move
export const DISSOLVE = 5;    // frames per screen change
const MARGIN = 60;            // background visible past the window edge when zoomed
const ZOOM = 1.85;            // default close-up
const PRESS = 3;              // frames between the click and the screen reacting
const REST = 6;               // cursor sits on the target this long before the click
const HOLD = 18;              // result stays up this long before the next move
const SAFE = 0.12;            // keep the camera still while targets stay this far from the frame edge
const BAR = 0.0582;           // browser bar height / window width

const bezier = (x1, y1, x2, y2) => (x) => {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const c = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (c(x1, x2, m) < x) lo = m; else hi = m; }
  return c(y1, y2, lo);
};
const camEase = bezier(0.6, 0, 0.2, 1);
const mouseEase = bezier(0.45, 0, 0.15, 1);
const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

// Window placement for a screenshot of w x h pixels.
export const geometry = ([w, h], browser) => {
  const ratio = h / w + (browser ? BAR : 0);
  const ww = Math.min(1760, 1030 / ratio);
  const wh = ww * ratio, bar = browser ? BAR * ww : 0;
  return { x: (W - ww) / 2, y: (H - wh) / 2, w: ww, h: wh, bar };
};
// Screenshot fraction -> canvas pixels.
const toCanvas = (g, [x, y]) => [g.x + x * g.w, g.y + g.bar + y * (g.h - g.bar)];

const resolve = (g, k) => {
  if (k.s <= 1) return { px: W / 2, py: H / 2, s: 1 };
  const hw = (W / 2 - MARGIN) / k.s, hh = (H / 2 - MARGIN) / k.s;
  const [cx, cy] = toCanvas(g, [k.x, k.y]);
  return { px: clamp(cx, g.x + hw, g.x + g.w - hw), py: clamp(cy, g.y + hh, g.y + g.h - hh), s: k.s };
};
export const cameraAt = (g, keys, frame) => {
  let c = resolve(g, keys[0]);
  for (let i = 1; i < keys.length && frame >= keys[i].f; i++) {
    const p = camEase((frame - keys[i].f) / MOVE), n = resolve(g, keys[i]);
    c = { px: c.px + (n.px - c.px) * p, py: c.py + (n.py - c.py) * p, s: c.s + (n.s - c.s) * p };
  }
  return c;
};
// Where a canvas point lands in the final picture, 0..1.
const onScreen = (c, [x, y]) => [((x - c.px) * c.s + W / 2) / W, ((y - c.py) * c.s + H / 2) / H];
const inside = (p, m) => p.every((v) => v >= m && v <= 1 - m);

export const compile = (board, sizes, typing = {}, buttons = {}) => {
  const errors = [], size = sizes[board.start];
  if (!size) throw new Error(`"start" screen "${board.start}" has no image`);
  const browser = !!board.browser, g = geometry(size, browser);
  for (const [n, s] of Object.entries(sizes))
    if (Math.abs(s[1] / s[0] - size[1] / size[0]) > 0.002) errors.push(`screen "${n}" is ${s.join("x")}, "${board.start}" is ${size.join("x")}: capture all at one window size`);

  let t = Math.round((board.lead ?? 0.6) * FPS), screen = board.start;
  const keys = [{ f: 0, x: 0.5, y: 0.5, s: 1 }], layers = [{ f: 0, screen }], types = [], scrolls = [], marks = [], presses = [], hovers = [];
  const track = [];
  let pos = toCanvas(g, board.cursor ?? [0.35, 0.3]), shape = "a", bend = 1;
  const pad = (f) => { while (track.length < f) track.push([shape, pos[0], pos[1]]); };
  const show = (f, name) => {
    if (!name || name === screen) return;
    if (!sizes[name]) { errors.push(`no image for screen "${name}"`); return; }
    layers.push({ f, screen: name }); screen = name;
  };
  const aim = (step, targets) => {
    const last = keys.at(-1), want = step.focus || step.zoom;
    const cam = resolve(g, last);
    if (!want && last.s > 1 && targets.every((p) => inside(onScreen(cam, toCanvas(g, p)), SAFE))) return;
    const [x, y] = step.focus ?? targets[0] ?? [last.x, last.y], s = step.zoom ?? (last.s > 1 && !step.focus ? last.s : ZOOM);
    if (last.x === x && last.y === y && last.s === s) return;
    if (keys.length > 1) t = Math.max(t, last.f + MOVE);
    keys.push({ f: t, x, y, s });
  };
  const glide = (to, kind) => {
    const from = pos, dx = to[0] - from[0], dy = to[1] - from[1], d = Math.hypot(dx, dy);
    if (d < 1) { pad(t); shape = kind; return; }
    const n = Math.round(clamp(11 + d / 55, 13, 28)), arc = Math.min(40, d * 0.07) * bend;
    bend = -bend; pad(t);
    for (let i = 1; i <= n; i++) {
      const p = mouseEase(i / n), a = Math.sin(Math.PI * p) * arc;
      if (d * (1 - p) < 16) shape = kind; // the shape changes only once it is over the target
      else shape = "a";
      track.push([shape, from[0] + dx * p - (dy / d) * a, from[1] + dy * p + (dx / d) * a]);
    }
    pos = to; t += n;
  };
  // After a click the camera leaves for the next target at once, so a new dialog or page is framed as it opens.
  const follow = (next, hold) => {
    const targets = next.do === "click" && next.at ? [next.at] : next.do === "type" && next.region ? [next.region.slice(0, 2)] : [];
    const before = keys.length, t0 = t;
    if (next.focus || next.zoom || targets.length) aim(next, targets);
    if (keys.length === before) { t = t0 + hold; return; }
    pad(t + 4); shape = "a"; // the hand must not linger over a page that has gone
    t += Math.max(hold, MOVE - 1);
  };
  const arrive = (f) => (keys.length > 1 ? Math.max(f, keys.at(-1).f + MOVE - 2) : f);

  board.steps.forEach((step, i) => {
    const name = step.label ?? `step ${i + 1} (${step.do})`, hold = step.hold != null ? Math.round(step.hold * FPS) : HOLD;
    const frames = Math.round((step.seconds ?? 0.6) * FPS);
    if (step.do === "click") {
      if (!step.at) { errors.push(`${name}: "at" is missing`); return; }
      aim(step, [step.at]);
      const to = toCanvas(g, step.at), glideStart = t;
      glide(to, { hand: "h", text: "i", arrow: "a" }[step.cursor ?? "hand"]);
      t = arrive(t) + REST; pad(t);
      if (step.hover && buttons[i]) hovers.push({ screen: step.hover, region: buttons[i], press: t, from: glideStart, to: step.to ? t + PRESS : Infinity });
      presses.push(t);
      marks.push({ f: t, label: name, p: onScreen(cameraAt(g, keys, t), to) });
      t += PRESS; show(t, step.to);
      if (step.to) follow(board.steps[i + 1] ?? board.end ?? {}, hold); else t += hold;
    } else if (step.do === "type") {
      if (!step.region || !step.text) { errors.push(`${name}: needs "region" and "text"`); return; }
      const [x, y, w, h] = step.region;
      aim(step, [[x, y]]);
      if (keys.at(-1).f === t) t += MOVE;
      show(t, step.to);
      const per = step.paste ? 0 : clamp(Math.round(40 / step.text.length), 1, 4), n = Math.max(1, per * step.text.length);
      const info = typing[i] ?? {};
      if (!step.paste) types.push({ f: t, n, region: step.region, stops: info.stops ?? step.text.split("").map((_, j) => (j + 1) / step.text.length), fill: info.fill ?? "#fff", caret: step.caret ?? "#111" });
      t += step.paste ? 6 : n;
      marks.push({ f: t, label: name, p: onScreen(cameraAt(g, keys, t), toCanvas(g, [x, y])) });
      t += hold;
    } else if (step.do === "scroll") {
      if (!step.region || step.by == null || !step.to) { errors.push(`${name}: needs "region", "by" and "to"`); return; }
      const n = Math.max(10, frames);
      aim(step, []);
      if (keys.at(-1).f === t) t += MOVE;
      scrolls.push({ f: t, n, region: step.region, by: step.by, inset: step.inset ?? 0, radius: step.radius ?? 0, from: screen, to: step.to });
      t += n; layers.push({ f: t, screen: step.to, cut: true }); screen = step.to; t += Math.min(hold, 10);
    } else if (step.do === "wait" || step.do === "look") {
      aim(step, []); if (keys.at(-1).f === t && keys.length > 1) t += MOVE;
      t += frames; show(t, step.to); if (step.to) t += hold;
    } else errors.push(`${name}: unknown "do"`);
  });

  // The mouse slides out so the last shot is clear, and the camera stays zoomed on the result.
  const end = board.end ?? {};
  if (end.focus || end.zoom) aim(end, []);
  const cam = resolve(g, keys.at(-1));
  const start = pos, exit = [pos[0] + 90, cam.py + H / 2 / cam.s + 80];
  pad(t);
  for (let i = 1; i <= 20; i++) { const p = mouseEase(i / 20); shape = "a"; track.push(["a", start[0] + (exit[0] - start[0]) * p, start[1] + (exit[1] - start[1]) * p]); }
  pos = exit;
  const total = t + Math.round((end.seconds ?? 2) * FPS);
  pad(total);
  // A button lights up only while the drawn mouse is on it.
  const over = (h, f) => { const [, x, y] = track[f], [a, b] = toCanvas(g, h.region), [c, d] = toCanvas(g, [h.region[0] + h.region[2], h.region[1] + h.region[3]]); return x >= a && x <= c && y >= b && y <= d; };
  for (const h of hovers) {
    h.f = h.press; while (h.f > h.from && over(h, h.f - 1)) h.f--;
    let e = h.press; while (e < Math.min(h.to, total) && over(h, e)) e++;
    h.end = e; h.swap = e === h.to; delete h.to; delete h.from;
  }
  for (const m of marks) if (!inside(m.p, 0.04)) errors.push(`"${m.label}" is outside the frame (${m.p.map((v) => v.toFixed(2)).join(", ")})`);
  return { board, geometry: g, keys, layers, types, scrolls, presses, hovers, marks, track, total, errors };
};
