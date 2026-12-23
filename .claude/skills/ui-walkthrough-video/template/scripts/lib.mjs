import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

export const run = (cmd, args, opt = {}) => execFileSync(cmd, args, { maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "inherit"], ...opt });
export const size = (f) => run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", f]).toString().trim().split(",").slice(0, 2).map(Number);
export const ocr = (files) => {
  const bin = ".cache/ocr";
  fs.mkdirSync(".cache", { recursive: true });
  if (!fs.existsSync(bin) || fs.statSync(bin).mtimeMs < fs.statSync("scripts/ocr.swift").mtimeMs) run("swiftc", ["-O", "scripts/ocr.swift", "-o", bin]);
  return files.length ? JSON.parse(run(bin, files).toString()) : {};
};
// Pixels of a region given in 0..1, as rgb rows.
export const pixels = (f, [iw, ih], [x, y, w, h]) => {
  const px = Math.max(0, Math.round(x * iw)), py = Math.max(0, Math.round(y * ih));
  const pw = Math.max(1, Math.min(iw - px, Math.round(w * iw))), ph = Math.max(1, Math.min(ih - py, Math.round(h * ih)));
  const d = run("ffmpeg", ["-v", "error", "-i", f, "-vf", `format=rgb24,crop=${pw}:${ph}:${px}:${py}`, "-f", "rawvideo", "-"]);
  return { w: pw, h: ph, at: (i, j) => [d[(j * pw + i) * 3], d[(j * pw + i) * 3 + 1], d[(j * pw + i) * 3 + 2]] };
};
export const hex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
// The words that must never be readable: the machine's owner, plus private-words.txt (one per line).
export const privateWords = () => {
  const git = (k) => { try { return run("git", ["config", "--global", k], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return ""; } };
  const mail = git("user.email");
  const own = [git("user.name"), mail, mail.split("@")[0], os.userInfo().username];
  const file = fs.existsSync("private-words.txt") ? fs.readFileSync("private-words.txt", "utf8").split("\n") : [];
  return [...new Set([...own, ...file].map((s) => s.trim().toLowerCase()).filter((s) => s.length > 2 && !s.startsWith("#")))];
};
const flat = (s) => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9@.]/g, "");
// Emails and long codes are flagged even when nobody listed them.
export const leaks = (rows, words, allow = []) =>
  rows.filter(({ t }) => {
    if (allow.some((a) => t.includes(a))) return false;
    return words.some((w) => flat(t).includes(flat(w))) || /[\w.+-]+@[\w-]+\.\w+/.test(t) || /(?=\S*\d)(?=\S*[a-z])[A-Za-z0-9_-]{24,}/.test(t);
  });
