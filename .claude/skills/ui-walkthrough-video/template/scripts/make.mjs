// node scripts/make.mjs <name> [--check] [--allow "text"]...
//   storyboards/<name>.json + captures/<name>/*.png -> output/<name>.mp4, output/<name>-poster.webp, output/<name>-sheet.jpg
//   --check stops after the layout and privacy checks (a few seconds)
import { spawn } from "node:child_process";
import fs from "node:fs";
import { cameraAt, compile } from "../src/timeline.mjs";
import { hex, leaks, ocr, pixels, privateWords, run, size } from "./lib.mjs";

const args = process.argv.slice(2), name = args[0], allow = args.flatMap((a, i) => (args[i - 1] === "--allow" ? [a] : []));
if (!name || name.startsWith("--")) { console.error("usage: node scripts/make.mjs <name> [--check] [--allow text]"); process.exit(1); }
const stop = (title, list) => { console.error(`\n${title}\n` + list.map((l) => `  - ${l}`).join("\n")); process.exit(1); };
const board = JSON.parse(fs.readFileSync(`storyboards/${name}.json`, "utf8"));
const raw = `captures/${name}`, out = `public/screens/${name}`;

// 1. Copy only the screens in use, painting over masked areas for good.
const used = [...new Set([board.start, board.poster?.screen, ...board.steps.flatMap((s) => [s.to, s.hover])].filter(Boolean))];
const missing = used.filter((s) => !fs.existsSync(`${raw}/${s}.png`));
if (missing.length) stop("Missing captures:", missing.map((m) => `${raw}/${m}.png`));
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
const sizes = Object.fromEntries(used.map((s) => [s, size(`${raw}/${s}.png`)]));
for (const s of used) {
  const [iw, ih] = sizes[s];
  const boxes = (board.masks ?? []).filter((m) => !m.screens || m.screens.includes(s)).map((m) => {
    const [x, y, w, h] = m.region;
    const c = m.fill ?? hex(pixels(`${raw}/${s}.png`, sizes[s], [Math.max(0, x - 3 / iw), y + h / 2, 1 / iw, 1 / ih]).at(0, 0));
    return `drawbox=x=${Math.round(x * iw)}:y=${Math.round(y * ih)}:w=${Math.round(w * iw)}:h=${Math.round(h * ih)}:color=${c.replace("#", "0x")}:t=fill`;
  });
  run("ffmpeg", ["-v", "error", "-y", "-i", `${raw}/${s}.png`, "-vf", ["format=rgb24", ...boxes].join(","), "-map_metadata", "-1", `${out}/${s}.png`]);
}

// 2. For typed text, find the gaps between letters so none is ever cut in half.
const typing = {};
board.steps.forEach((s, i) => {
  if (s.do !== "type" || s.paste || !s.region || !s.to) return;
  const px = pixels(`${out}/${s.to}.png`, sizes[s.to], s.region), bg = px.at(px.w - 1, 0);
  const ink = (x) => { for (let y = 0; y < px.h; y++) if (px.at(x, y).some((v, k) => Math.abs(v - bg[k]) > 40)) return true; return false; };
  const gaps = [];
  for (let x = 1; x < px.w; x++) if (ink(x - 1) && !ink(x)) gaps.push(x / px.w);
  const n = s.text.length;
  typing[i] = { fill: hex(bg), stops: Array.from({ length: n }, (_, j) => { const want = (j + 1) / n; return j === n - 1 || !gaps.length ? want : gaps.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a)); }) };
});

// 2b. Find each highlighted button: the changed area around the click, so other changes on the page are ignored.
const buttons = {}, flat = [], bare = [];
let shown = board.start;
board.steps.forEach((s, i) => {
  if (s.do === "click" && s.at && (s.cursor ?? "hand") === "hand") {
    if (!s.hover) bare.push(s.label ?? `step ${i + 1}`);
    else {
      const [iw, ih] = sizes[s.hover], x0 = Math.max(0, s.at[0] - 0.3), y0 = Math.max(0, s.at[1] - 0.12);
      const area = [x0, y0, Math.min(1, s.at[0] + 0.3) - x0, Math.min(1, s.at[1] + 0.12) - y0], B = 8;
      const a = pixels(`${out}/${shown}.png`, sizes[shown], area), b = pixels(`${out}/${s.hover}.png`, sizes[s.hover], area);
      const nx = Math.ceil(a.w / B), ny = Math.ceil(a.h / B), hit = new Set();
      for (let y = 0; y < a.h; y += 2) for (let x = 0; x < a.w; x += 2) { const p = a.at(x, y), q = b.at(x, y); if (p.some((v, k) => Math.abs(v - q[k]) > 8)) hit.add(Math.floor(y / B) * nx + Math.floor(x / B)); }
      const cx = Math.floor(((s.at[0] - x0) * iw) / B), cy = Math.floor(((s.at[1] - y0) * ih) / B), seen = new Set(), todo = [];
      const near = (X, Y, r) => { for (let y = Y - r; y <= Y + r; y++) for (let x = X - r; x <= X + r; x++) { const k = y * nx + x; if (x >= 0 && y >= 0 && x < nx && y < ny && hit.has(k) && !seen.has(k)) { seen.add(k); todo.push([x, y]); } } };
      near(cx, cy, 5);
      while (todo.length) near(...todo.pop(), 2);
      if (seen.size < 4) flat.push(`${s.label ?? `step ${i + 1}`}: "${s.hover}" and "${shown}" look the same at the click. "${shown}" was probably captured with the mouse on the button`);
      else {
        const xs = [...seen].map((k) => k % nx), ys = [...seen].map((k) => Math.floor(k / nx)), l = Math.min(...xs) * B, t = Math.min(...ys) * B;
        buttons[i] = [x0 + l / iw, y0 + t / ih, ((Math.max(...xs) + 1) * B - l) / iw, ((Math.max(...ys) + 1) * B - t) / ih];
      }
    }
  }
  shown = s.to ?? shown;
});
if (flat.length) stop("Highlighted buttons:", flat);
if (bare.length) console.log(`No "hover" capture, so these buttons will not light up: ${bare.join(", ")}`);

// 3. Compile, and refuse a video where a click is out of frame.
const c = compile(board, sizes, typing, buttons);
if (c.errors.length) stop("Fix the storyboard:", c.errors);
fs.writeFileSync("src/compiled.json", JSON.stringify({ ...JSON.parse(fs.readFileSync("src/compiled.json", "utf8")), [name]: { ...c, sizes } }));
console.log(`${name}: ${(c.total / 30).toFixed(1)}s\n` + c.marks.map((m) => `  ${(m.f / 30).toFixed(1).padStart(5)}s  ${m.label}`).join("\n"));

// 4. Read every screen. A blank reading is reported, never treated as clean.
const words = privateWords();
const scan = (files, what) => {
  const text = ocr(files), bad = [], empty = [];
  for (const [f, rows] of Object.entries(text)) {
    const id = f.split("/").pop();
    if (!rows.length) empty.push(id);
    for (const r of leaks(rows, words, allow)) bad.push(`${id}: "${r.t}"  region [${r.x}, ${r.y}, ${r.w}, ${r.h}]`);
  }
  if (empty.length) console.log(`No text found in ${what}, look at these yourself: ${empty.join(", ")}`);
  if (bad.length) stop(`Private text in ${what} (mask it, recapture, or --allow it):`, [...new Set(bad)]);
  console.log(`Privacy scan of ${what}: ${files.length} images, nothing found`);
};
const barText = Object.values(board.browser ?? {}).flatMap((b) => [b.title, b.url]).filter(Boolean).map((t) => ({ t }));
const barLeaks = leaks(barText, words, allow);
if (barLeaks.length) stop("Private text in the browser bar:", barLeaks.map((r) => r.t));
scan(used.map((s) => `${out}/${s}.png`), "the screens");
if (args.includes("--check")) process.exit(0);

// 5. Render, compress, and check the finished file too.
fs.mkdirSync("output", { recursive: true }); fs.mkdirSync(".cache", { recursive: true });
const go = (cmd, a) => new Promise((ok, no) => spawn(cmd, a, { stdio: ["ignore", "ignore", "inherit"] }).on("exit", (x) => (x ? no(new Error(`${cmd} failed`)) : ok())));
const big = `.cache/${name}.mp4`, still = `.cache/${name}.png`;
run("npx", ["remotion", "bundle", "src/index.ts", "--out-dir", `.cache/bundle-${name}`, "--log=error"]);
const bundle = `.cache/bundle-${name}`;
await Promise.all([
  go("npx", ["remotion", "render", bundle, name, big, "--log=error", "--concurrency=6", "--crf=12"]),
  board.poster ? go("npx", ["remotion", "still", bundle, `${name}-poster`, still, "--log=error"]) : null,
]);
const mp4 = `output/${name}.mp4`;
await Promise.all([
  go("ffmpeg", ["-v", "error", "-y", "-i", big, "-an", "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-tune", "animation", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-map_metadata", "-1", mp4]),
  board.poster ? go("cwebp", ["-quiet", "-q", "82", "-m", "6", "-resize", "1440", "0", "-metadata", "none", still, "-o", `output/${name}-poster.webp`]) : null,
]);
const fdir = `.cache/frames-${name}`;
fs.rmSync(fdir, { recursive: true, force: true }); fs.mkdirSync(fdir, { recursive: true });
// Only frames where the camera is still: blurred ones cannot be read, and their screens were scanned above.
const steady = Array.from({ length: Math.floor(c.total / 12) }, (_, i) => i * 12).filter((f) => { const a = cameraAt(c.geometry, c.keys, f), b = cameraAt(c.geometry, c.keys, Math.max(0, f - 1)); return a.px === b.px && a.py === b.py && a.s === b.s; });
const clicks = c.marks.map((m) => `eq(n\\,${m.f})`).join("+");
await Promise.all([
  go("ffmpeg", ["-v", "error", "-y", "-i", mp4, "-vf", `select='${steady.map((f) => `eq(n\\,${f})`).join("+")}'`, "-fps_mode", "vfr", `${fdir}/%03d.png`]),
  go("ffmpeg", ["-v", "error", "-y", "-i", mp4, "-vf", `select='${clicks}+eq(n\\,${c.total - 5})',scale=960:-1,tile=3x${Math.ceil((c.marks.length + 1) / 3)}:padding=8`, "-fps_mode", "vfr", "-frames:v", "1", "-update", "1", `output/${name}-sheet.jpg`]),
]);
scan(fs.readdirSync(fdir).map((f) => `${fdir}/${f}`), "the finished video");
if (board.poster) scan([still], "the poster");
console.log(`\noutput/${name}.mp4  ${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB\noutput/${name}-sheet.jpg  one picture per click, look at it before delivering`);
