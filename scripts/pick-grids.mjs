// Picks the Daily's grids 1 and 2 ahead of time, and writes GRID_PICKS in
// public/client/daily-pick.js (see there). Run: node scripts/pick-grids.mjs [days]
//   grid 2: hiding the letter's spot leaves more words than full colors would in at least
//           half of all secret and first guess pairs (and for the day's own secret), with
//           2.4 to 3.3 words left on average: a real step up, but not a hard one.
//   grid 1: at most 3.2 words left on average (skips the hardest 5%).
import fs from "node:fs";
import os from "node:os";
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";

const FILE = new URL("../public/client/daily-pick.js", import.meta.url), text = fs.readFileSync(FILE, "utf8"), lines = text.split("\n");
const at = re => { const i = lines.findIndex(l => re.test(l)); if (i < 0) throw new Error(`Not found: ${re}`); return i; };
const feedbackAt = at(/^  function feedback\(guess/), feedbackEnd = lines.findIndex((l, i) => i > feedbackAt && l === "  }");
const start = /GRID_PICKS_START = "([\d-]+)"/.exec(text)[1];
const game = new Function(`const DEMO = false, TEST_SITE = true, location = { search: "" }, store = { get() {}, set() {} }, WORD_COUNT = 16, PUZZLE_COUNT = 3, BIG_GRID_FROM = "9999-12-31", BIG_GRID = 25;
  ${lines.slice(at(/^  const dayIndex = /), at(/^  const dayIndex = /) + 2).join("\n")}
  ${lines.slice(at(/^  function hash\(/), at(/^  function buildMini\(/)).join("\n")}
  ${lines.slice(feedbackAt, feedbackEnd + 1).join("\n")}
  return { buildDay, dayThemes, addDays, feedback, wordsOnly: d => !!THEME_WORDS_ONLY[d] };`)();
const words = [...new Set(fs.readFileSync(new URL("../public/wordlists/daily-pick-words.txt", import.meta.url), "utf8").split(/\s+/).map(w => w.toLowerCase()).filter(w => /^[a-z]{5}$/.test(w)))].sort();

// Words left after a first guess, with full colors and with the spot hidden, over every pair;
// and how often hiding it leaves more (over every pair, and with this secret).
export function measure({ words: W, answer }) {
  const n = W.length, code = (g, a) => { let full = 0, split = 0; for (const f of game.feedback(g, a)) { full = full * 3 + (f === "correct" ? 2 : f === "present" ? 1 : 0); split = split * 2 + (f === "absent" ? 0 : 1); } return [full, split]; };
  const C = W.map(g => W.map(a => code(g, a)));
  let full = 0, split = 0, more = 0, own = 0;
  for (let g = 0; g < n; g++) for (let a = 0; a < n; a++) {
    if (g === a) continue;
    let x = 0, y = 0;
    for (let w = 0; w < n; w++) if (w !== g) { x += C[g][w][0] === C[g][a][0]; y += C[g][w][1] === C[g][a][1]; }
    full += x; split += y; more += y > x; if (W[a] === answer) own += y > x;
  }
  const pairs = n * (n - 1);
  return { full: full / pairs, split: split / pairs, more: more / pairs, own: own / (n - 1) };
}
export { game, words, start };

if (process.argv[1] === new URL(import.meta.url).pathname && isMainThread) {
  const days = +process.argv[2] || 400, cores = Math.max(1, os.cpus().length), out = [];
  await Promise.all(Array.from({ length: cores }, (_, k) => new Promise((ok, no) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { days, k, cores } });
    w.on("message", ([d, a, b]) => { out[d] = [a, b]; }); w.on("error", no); w.on("exit", ok);
  })));
  const one = out.map(x => x[0].toString(36)).join(""), two = out.map(x => x[1].toString(36).padStart(2, "0")).join("");
  fs.writeFileSync(FILE, fs.readFileSync(FILE, "utf8").replace(/const GRID_PICKS = \[.*?\];/, `const GRID_PICKS = ["${one}", "${two}"];`));
  console.log(`${days} days from ${start}, to ${game.addDays(start, days - 1)}`);
} else if (!isMainThread) {
  for (let d = workerData.k; d < workerData.days; d += workerData.cores) {
    const date = game.addDays(start, d);
    let pick = [0, 0];
    if (!game.dayThemes(date) && !game.wordsOnly(date)) {
      const day = () => game.buildDay(words, date, (_, i) => pick[i] ?? -1);
      while (pick[0] < 35 && measure(day()[0]).full > 3.2) pick[0]++;
      for (; pick[1] < 1295; pick[1]++) { const m = measure(day()[1]); if (m.more >= 0.5 && m.own >= 0.46 && m.split >= 2.4 && m.split <= 3.3) break; }
    }
    parentPort.postMessage([d, ...pick]);
  }
}
