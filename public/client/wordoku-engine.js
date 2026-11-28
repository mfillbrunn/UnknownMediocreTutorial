// client/wordoku-engine.js — Wordoku's rules and puzzle generator, with no DOM.
//
// Shared by the game screen (client/wordoku.js) and the Node tests
// (server/tests/wordokuEngine.test.js), so it is a plain UMD module.
//
// Rules: a 9x9 grid of letters; the player crosses some out. In every row
// and column, each maximal run of 2+ uncrossed letters must be a word, and
// every uncrossed letter must be part of at least one such run (a letter
// alone in both directions is not allowed). Score = letters crossed out.
//
// Generation: a random symmetric block pattern (like a crossword) is filled
// with words by backtracking; the blocks then get decoy letters. The blocks
// are the known answer, so their count is "par". Everything runs off a seeded
// random generator with a step budget (never a clock), so a seed gives the
// same puzzle on every device; that is how the daily puzzle works.

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WordokuEngine = factory();
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const N = 9;
  const SIZE = N * N;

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

  function shuffle(list, rng) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    }
    return list;
  }

  // ---- Dictionary ----------------------------------------------------------
  // Accepts the raw text of a word-list file (one word per line, # comments)
  // or an array of words.
  function buildDict(source) {
    const lines = Array.isArray(source) ? source : String(source).split(/\r?\n/);
    const set = new Set();
    for (const line of lines) {
      const w = String(line).trim().toUpperCase();
      if (!w || w.startsWith("#")) continue;
      if (/^[A-Z]{2,9}$/.test(w)) set.add(w);
    }
    const byLen = [];
    for (let len = 0; len <= N; len++) byLen.push([]);
    for (const w of set) byLen[w.length].push(w);
    for (const list of byLen) list.sort();
    // index[len][pos][letter] -> ids (into byLen[len]) with that letter there
    const index = byLen.map((list, len) => {
      const perPos = [];
      for (let p = 0; p < len; p++) perPos.push(new Map());
      list.forEach((w, id) => {
        for (let p = 0; p < len; p++) {
          const m = perPos[p];
          const ch = w[p];
          if (!m.has(ch)) m.set(ch, []);
          m.get(ch).push(id);
        }
      });
      return perPos;
    });
    return { set, byLen, index, has: w => set.has(w), size: set.size };
  }

  // ---- Runs ----------------------------------------------------------------
  // open[i] = true when cell i holds a letter that counts (not crossed/blocked).
  // Returns every maximal run of 2+ open cells: { dir: "across"|"down", cells }.
  function findRuns(open) {
    const runs = [];
    for (let r = 0; r < N; r++) {
      let start = -1;
      for (let c = 0; c <= N; c++) {
        const isOpen = c < N && open[r * N + c];
        if (isOpen && start < 0) start = c;
        if (!isOpen && start >= 0) {
          if (c - start >= 2) {
            const cells = [];
            for (let k = start; k < c; k++) cells.push(r * N + k);
            runs.push({ dir: "across", cells });
          }
          start = -1;
        }
      }
    }
    for (let c = 0; c < N; c++) {
      let start = -1;
      for (let r = 0; r <= N; r++) {
        const isOpen = r < N && open[r * N + c];
        if (isOpen && start < 0) start = r;
        if (!isOpen && start >= 0) {
          if (r - start >= 2) {
            const cells = [];
            for (let k = start; k < r; k++) cells.push(k * N + c);
            runs.push({ dir: "down", cells });
          }
          start = -1;
        }
      }
    }
    return runs;
  }

  // letters: 81-char string (or array); crossed: 81 booleans.
  // Returns { runs: [{dir, cells, word, valid}], lonely: [cell ids], solved,
  //           crossedCount, bad: Set of cells in an invalid run or lonely }.
  function evaluate(letters, crossed, dict) {
    const open = [];
    for (let i = 0; i < SIZE; i++) open.push(!crossed[i]);
    const runs = findRuns(open).map(run => {
      const word = run.cells.map(i => letters[i]).join("");
      return { dir: run.dir, cells: run.cells, word, valid: dict.has(word) };
    });
    const covered = new Array(SIZE).fill(false);
    for (const run of runs) for (const i of run.cells) covered[i] = true;
    const lonely = [];
    for (let i = 0; i < SIZE; i++) if (open[i] && !covered[i]) lonely.push(i);
    const bad = new Set(lonely);
    for (const run of runs) if (!run.valid) for (const i of run.cells) bad.add(i);
    let crossedCount = 0;
    for (let i = 0; i < SIZE; i++) if (crossed[i]) crossedCount++;
    const words = runs.filter(r => r.valid).length;
    // At least one word is required: crossing out everything isn't a finish.
    const solved = words > 0 && lonely.length === 0 && runs.every(r => r.valid);
    return { runs, lonely, bad, solved, crossedCount, words };
  }

  // ---- Block pattern -------------------------------------------------------
  const MAX_RUN = 7;

  function patternOk(blocked) {
    const open = blocked.map(b => !b);
    const runs = findRuns(open);
    const covered = new Array(SIZE).fill(false);
    for (const run of runs) {
      if (run.cells.length > MAX_RUN) return false;
      for (const i of run.cells) covered[i] = true;
    }
    for (let i = 0; i < SIZE; i++) if (open[i] && !covered[i]) return false;
    return true;
  }

  function longestRunOver(blocked) {
    const runs = findRuns(blocked.map(b => !b));
    return runs.filter(r => r.cells.length > MAX_RUN);
  }

  // Symmetric (180-degree) pattern with about `target` blocks.
  function makePattern(rng, target) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const blocked = new Array(SIZE).fill(false);
      let count = 0;
      const place = i => {
        const j = SIZE - 1 - i;
        if (blocked[i]) return 0;
        blocked[i] = true; blocked[j] = true;
        return i === j ? 1 : 2;
      };
      const undo = i => { blocked[i] = false; blocked[SIZE - 1 - i] = false; };
      // First break every overlong run, then sprinkle to the target.
      let guard = 0;
      while (guard++ < 200) {
        const long = longestRunOver(blocked);
        if (!long.length) break;
        const run = long[Math.floor(rng() * long.length)];
        // Somewhere in the middle part of the run, so both halves stay usable.
        const k = 2 + Math.floor(rng() * (run.cells.length - 4));
        count += place(run.cells[k]);
      }
      const order = shuffle(Array.from({ length: Math.ceil(SIZE / 2) }, (_, i) => i), rng);
      for (const i of order) {
        if (count >= target) break;
        if (blocked[i]) continue;
        // Avoid two blocks side by side most of the time (keeps it crossword-like).
        const r = Math.floor(i / N), c = i % N;
        const near = [[0, 1], [0, -1], [1, 0], [-1, 0]].some(([dr, dc]) => {
          const rr = r + dr, cc = c + dc;
          return rr >= 0 && rr < N && cc >= 0 && cc < N && blocked[rr * N + cc];
        });
        if (near && rng() < 0.8) continue;
        const added = place(i);
        if (!patternOk(blocked)) { undo(i); continue; }
        count += added;
      }
      if (patternOk(blocked) && Math.abs(count - target) <= 2) return blocked;
    }
    return null;
  }

  // ---- Fill ----------------------------------------------------------------
  function candidates(dict, slot, grid) {
    const len = slot.cells.length;
    const perPos = dict.index[len];
    let best = null;
    const fixed = [];
    for (let p = 0; p < len; p++) {
      const ch = grid[slot.cells[p]];
      if (!ch) continue;
      fixed.push(p);
      const ids = perPos[p].get(ch);
      if (!ids) return [];
      if (!best || ids.length < best.length) best = ids;
    }
    const words = dict.byLen[len];
    if (!best) return words.map((_, id) => id);
    if (fixed.length === 1) return best;
    return best.filter(id => {
      const w = words[id];
      for (const p of fixed) if (w[p] !== grid[slot.cells[p]]) return false;
      return true;
    });
  }

  function fill(dict, blocked, rng, budget) {
    const slots = findRuns(blocked.map(b => !b));
    for (const s of slots) if (!dict.byLen[s.cells.length].length) return null;
    const cellSlots = Array.from({ length: SIZE }, () => []);
    slots.forEach((s, si) => s.cells.forEach(i => cellSlots[i].push(si)));
    const grid = new Array(SIZE).fill("");
    const filled = new Array(slots.length).fill(null);
    const used = new Set();
    let steps = 0;

    function solve(remaining) {
      if (remaining === 0) return true;
      if (++steps > budget) return false;
      // Most constrained slot first.
      let pick = -1, pickCands = null;
      for (let si = 0; si < slots.length; si++) {
        if (filled[si]) continue;
        const cands = candidates(dict, slots[si], grid);
        if (!cands.length) return false;
        if (!pickCands || cands.length < pickCands.length) { pick = si; pickCands = cands; }
        if (pickCands.length === 1) break;
      }
      const slot = slots[pick];
      const words = dict.byLen[slot.cells.length];
      const order = pickCands.length > 40
        ? shuffle(pickCands.slice(), rng).slice(0, 40)
        : shuffle(pickCands.slice(), rng);
      for (const id of order) {
        const w = words[id];
        if (used.has(w)) continue;
        const setCells = [];
        slot.cells.forEach((cell, p) => {
          if (!grid[cell]) { grid[cell] = w[p]; setCells.push(cell); }
        });
        // Forward check the crossing slots.
        let ok = true;
        for (const cell of setCells) {
          for (const other of cellSlots[cell]) {
            if (other === pick || filled[other]) continue;
            if (!candidates(dict, slots[other], grid).length) { ok = false; break; }
          }
          if (!ok) break;
        }
        if (ok) {
          filled[pick] = w; used.add(w);
          if (solve(remaining - 1)) return true;
          filled[pick] = null; used.delete(w);
        }
        for (const cell of setCells) grid[cell] = "";
        if (steps > budget) return false;
      }
      return false;
    }

    if (!solve(slots.length)) return null;
    return { grid, words: filled };
  }

  // Decoy letters for the blocks, weighted toward common letters so they look
  // plausible. A decoy that happens to make a word is fine: beating par is
  // allowed.
  const DECOY = "EEEEAAAIIIOOONNRRSSTTLLDUCMPHGBYFKW";

  // Returns { letters (81-char string), answer (81 booleans: true = cross out),
  //           par, words, seed } or null when the budget ran out.
  function generate(dict, seed, opts) {
    const options = opts || {};
    const rng = makeRng(seed);
    const tries = options.tries || 40;
    for (let t = 0; t < tries; t++) {
      const target = options.blocks || (18 + Math.floor(rng() * 7)); // 18..24
      const blocked = makePattern(rng, target);
      if (!blocked) continue;
      const result = fill(dict, blocked, rng, options.budget || 4000);
      if (!result) continue;
      const letters = result.grid.map((ch, i) => blocked[i] ? DECOY[Math.floor(rng() * DECOY.length)] : ch).join("");
      const par = blocked.filter(Boolean).length;
      return { letters, answer: blocked.slice(), par, words: result.words, seed: String(seed) };
    }
    return null;
  }

  return { N, SIZE, makeRng, hashString, buildDict, findRuns, evaluate, generate, makePattern, fill };
}));
