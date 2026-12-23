// Where is this text? node scripts/find.mjs <image> [text]   Prints centre and box, 0..1, ready for a storyboard.
import { ocr } from "./lib.mjs";
const [img, q = ""] = process.argv.slice(2);
const rows = Object.values(ocr([img]))[0].filter((r) => r.t.toLowerCase().includes(q.toLowerCase()));
for (const r of rows) console.log(`at [${(r.x + r.w / 2).toFixed(3)}, ${(r.y + r.h / 2).toFixed(3)}]  region [${r.x}, ${r.y}, ${r.w}, ${r.h}]  ${r.t}`);
if (!rows.length) { console.error("not found"); process.exit(1); }
