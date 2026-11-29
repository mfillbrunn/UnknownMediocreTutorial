// client/wordsnake-engine.js — Wordsnake's rules and puzzle generator, no DOM.
//
// Shared by the game screen (client/wordsnake.js) and the Node tests
// (server/tests/wordsnakeEngine.test.js), so it is a plain UMD module.
//
// Rules: a square grid of letters. The player draws snakes through cells
// that touch up, down, left or right. Each snake must spell a word (3+
// letters) read from where it starts; snakes can't overlap. Solved when
// every cell is in a snake. Any full cover of real words counts.
//
// Generation: a random Hamiltonian path through the grid (the "backbite"
// shuffle of a zigzag), cut into pieces of 3-8 cells, then a word of the
// right length laid along each piece, in a random direction. So every
// puzzle has a known answer by construction. A few candidates are made and
// the one with the fewest stray words hiding in it is kept. Everything runs
// off a seeded random generator, so a seed gives the same puzzle everywhere.

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WordsnakeEngine = factory();
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MIN_LEN = 3;
  const MAX_LEN = 8;

  // Real words the player may still draw, but the generator never lays down.
  const NO_PLACE = new Set([
    "kill", "killed", "killer", "killing", "kills", "slave", "slaves", "slavery",
    "gun", "guns", "dead", "die", "died", "dies", "death", "deaths", "murder",
    "corpse", "suicide", "drug", "drugs", "bomb", "bombs", "weapon", "weapons",
    "war", "wars", "hate", "hated", "hates", "blood", "bloody", "victim",
    "victims", "prison", "rape", "crap", "damn", "hell", "sexy", "sex", "naked",
    "abuse", "abused", "beat", "beaten", "stab", "shoot", "shot", "fat", "ugly",
    "stupid", "idiot", "fool", "dumb", "god", "gods", "devil", "sin", "sins"
  ]);

  // ---- Seeded random (mulberry32 over a string hash) ----------------------
  function hashString(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  }

  function makeRng(seed) {
    let a = typeof seed === "number" ? seed >>> 0 : hashString(String(seed));
    return function rng() {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---- Dictionary ----------------------------------------------------------
  // Accepts the raw text of a word-list file (one word per line, # comments)
  // or an array of words. Words are kept uppercase.
  function buildDict(source) {
    const lines = Array.isArray(source) ? source : String(source).split(/\r?\n/);
    const set = new Set();
    for (const line of lines) {
      const w = String(line).trim();
      if (!w || w[0] === "#") continue;
      if (!/^[a-zA-Z]+$/.test(w) || w.length < MIN_LEN || w.length > MAX_LEN) continue;
      set.add(w.toUpperCase());
    }
    const trie = { c: Object.create(null), end: false };
    for (const w of set) {
      let node = trie;
      for (const ch of w) node = node.c[ch] || (node.c[ch] = { c: Object.create(null), end: false });
      node.end = true;
    }
    // Words to lay down: sorted, so the pool is the same everywhere. "clean"
    // ones have no shorter word at their start (CARPET has CAR), which would
    // tempt the player into a dead end.
    const pool = {};
    const clean = {};
    for (let n = MIN_LEN; n <= MAX_LEN; n++) { pool[n] = []; clean[n] = []; }
    [...set].sort().forEach(w => {
      if (NO_PLACE.has(w.toLowerCase())) return;
      pool[w.length].push(w);
      let hasPrefix = false;
      for (let k = MIN_LEN; k < w.length; k++) if (set.has(w.slice(0, k))) { hasPrefix = true; break; }
      if (!hasPrefix) clean[w.length].push(w);
    });
    return { set, trie, pool, clean, size: set.size, has: w => set.has(String(w).toUpperCase()) };
  }

  // ---- Grid helpers --------------------------------------------------------
  function neighbors(cell, n) {
    const r = Math.floor(cell / n), c = cell % n;
    const out = [];
    if (r > 0) out.push(cell - n);
    if (r < n - 1) out.push(cell + n);
    if (c > 0) out.push(cell - 1);
    if (c < n - 1) out.push(cell + 1);
    return out;
  }

  function adjacent(a, b, n) {
    const ra = Math.floor(a / n), rb = Math.floor(b / n);
    const ca = a % n, cb = b % n;
    return Math.abs(ra - rb) + Math.abs(ca - cb) === 1;
  }

  // A path of distinct, side-by-side cells inside the grid.
  function isPath(cells, n) {
    if (!Array.isArray(cells) || !cells.length) return false;
    const seen = new Set();
    for (let i = 0; i < cells.length; i++) {
      const x = cells[i];
      if (!Number.isInteger(x) || x < 0 || x >= n * n || seen.has(x)) return false;
      if (i && !adjacent(cells[i - 1], x, n)) return false;
      seen.add(x);
    }
    return true;
  }

  function spell(letters, cells) {
    return cells.map(i => letters[i]).join("");
  }

  // Is this drawn snake a valid word? (path shape, length, dictionary)
  function checkSnake(dict, letters, n, cells) {
    if (!isPath(cells, n) || cells.length < MIN_LEN) return false;
    return dict.set.has(spell(letters, cells));
  }

  // Solved when the snakes are valid, don't overlap and cover every cell.
  function isSolved(dict, letters, n, snakes) {
    const covered = new Set();
    for (const s of snakes) {
      if (!checkSnake(dict, letters, n, s)) return false;
      for (const x of s) {
        if (covered.has(x)) return false;
        covered.add(x);
      }
    }
    return covered.size === n * n;
  }

  // ---- Generation ----------------------------------------------------------
  // A random Hamiltonian path: start from a zigzag and apply backbite moves.
  function hamiltonianPath(n, rng) {
    const path = [];
    for (let r = 0; r < n; r++) {
      for (let k = 0; k < n; k++) path.push(r * n + (r % 2 ? n - 1 - k : k));
    }
    const pos = new Array(n * n);
    const index = () => { path.forEach((x, i) => { pos[x] = i; }); };
    index();
    const last = n * n - 1;
    const moves = n * n * 40;
    for (let m = 0; m < moves; m++) {
      if (rng() < 0.5) { path.reverse(); index(); }
      const end = path[last];
      const options = neighbors(end, n).filter(x => x !== path[last - 1]);
      if (!options.length) continue;
      const x = options[Math.floor(rng() * options.length)];
      let i = pos[x] + 1, j = last;
      while (i < j) {
        const t = path[i]; path[i] = path[j]; path[j] = t;
        pos[path[i]] = i; pos[path[j]] = j;
        i++; j--;
      }
    }
    return path;
  }

  // Cut a total into pieces of 3-8, mostly 4-6, at most two 3s.
  const LEN_WEIGHTS = { 3: 1, 4: 3, 5: 4, 6: 4, 7: 3, 8: 2 };

  function pieceLengths(total, rng) {
    const out = [];
    let left = total;
    let threes = 0;
    while (left > 0) {
      const options = [];
      for (let L = MIN_LEN; L <= MAX_LEN; L++) {
        const rest = left - L;
        if (rest < 0 || rest === 1 || rest === 2) continue;
        if (L === 3 && threes >= 2 && left !== 3) continue;
        options.push(L);
      }
      let sum = 0;
      options.forEach(L => { sum += LEN_WEIGHTS[L]; });
      let pick = rng() * sum;
      let L = options[options.length - 1];
      for (const o of options) { pick -= LEN_WEIGHTS[o]; if (pick < 0) { L = o; break; } }
      if (L === 3) threes++;
      out.push(L);
      left -= L;
    }
    return out;
  }

  function pickWord(dict, L, used, rng) {
    const preferClean = dict.clean[L].length > 20 && rng() < 0.85;
    const list = preferClean ? dict.clean[L] : dict.pool[L];
    for (let t = 0; t < 30; t++) {
      const w = list[Math.floor(rng() * list.length)];
      if (!used.has(w)) return w;
    }
    return null;
  }

  // Every word you could draw in the grid: [{ word, cells }].
  function findAllWords(dict, letters, n) {
    const found = [];
    const cells = [];
    const inPath = new Array(n * n).fill(false);
    function walk(cell, node) {
      const next = node.c[letters[cell]];
      if (!next) return;
      cells.push(cell);
      inPath[cell] = true;
      if (next.end && cells.length >= MIN_LEN) found.push(cells.slice());
      if (cells.length < MAX_LEN) {
        for (const x of neighbors(cell, n)) if (!inPath[x]) walk(x, next);
      }
      cells.pop();
      inPath[cell] = false;
    }
    for (let i = 0; i < n * n; i++) walk(i, dict.trie);
    return found.map(c => ({ word: spell(letters, c), cells: c }));
  }

  function makeCandidate(dict, n, rng) {
    const path = hamiltonianPath(n, rng);
    const lengths = pieceLengths(n * n, rng);
    const letters = new Array(n * n);
    const words = [];
    const used = new Set();
    let at = 0;
    for (const L of lengths) {
      let cells = path.slice(at, at + L);
      at += L;
      if (rng() < 0.5) cells = cells.reverse();
      const word = pickWord(dict, L, used, rng);
      if (!word) return null;
      used.add(word);
      cells.forEach((x, k) => { letters[x] = word[k]; });
      words.push({ word, cells });
    }
    return { letters: letters.join(""), words };
  }

  // Stray words: ones you could draw that aren't part of the answer. Each
  // one is a possible dead end, so fewer is fairer.
  function strayCount(dict, cand, n) {
    const answer = new Set(cand.words.map(w => w.cells.join(",")));
    let count = 0;
    for (const f of findAllWords(dict, cand.letters, n)) if (!answer.has(f.cells.join(","))) count++;
    return count;
  }

  function generate(dict, seed, size, options) {
    const n = size || 6;
    const rng = makeRng(`wordsnake:${n}:${seed}`);
    const tries = (options && options.candidates) || 6;
    let best = null;
    let bestScore = Infinity;
    let made = 0;
    for (let t = 0; t < 40 && made < tries; t++) {
      const cand = makeCandidate(dict, n, rng);
      if (!cand) continue;
      made++;
      const score = strayCount(dict, cand, n);
      if (score < bestScore) { best = cand; bestScore = score; }
    }
    if (!best) return null;
    return { size: n, letters: best.letters, words: best.words, strays: bestScore, seed: String(seed) };
  }

  return {
    MIN_LEN, MAX_LEN, makeRng, hashString, buildDict, neighbors, adjacent, isPath,
    spell, checkSnake, isSolved, hamiltonianPath, pieceLengths, findAllWords, generate
  };
}));
