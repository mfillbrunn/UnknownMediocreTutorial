// Wordsnake (public/client/wordsnake-engine.js): the snake check, and that
// generated puzzles are covered exactly by their known answer, deterministic
// per seed (the daily puzzle), within the 3-8 letter rules, and quick to make.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Engine = require("../../public/client/wordsnake-engine.js");

const WORDS = path.join(__dirname, "..", "..", "public", "wordlists", "wordsnake-words.txt");

exports.run = function run() {
  const dict = Engine.buildDict(fs.readFileSync(WORDS, "utf8"));
  assert.ok(dict.size > 5000, "word list has a few thousand words");
  for (const w of ["SUNK", "DISK", "COLOR", "HOUSE"]) assert.ok(dict.has(w), `${w} is a word`);
  assert.ok(!dict.has("COLOUR"), "American spelling");

  // 2x2: C A / T S. Walking C-A-S-T is a word; C-T-S-A isn't; too short fails.
  const letters = "CATS";
  assert.ok(Engine.checkSnake(dict, letters, 2, [0, 1, 3, 2]), "CAST");
  assert.ok(!Engine.checkSnake(dict, letters, 2, [0, 2, 3, 1]), "CTSA is not a word");
  assert.ok(!Engine.checkSnake(dict, letters, 2, [0, 1]), "2 letters is too short");
  assert.ok(!Engine.isPath([0, 3], 2), "diagonals don't count");
  assert.ok(!Engine.isPath([0, 1, 0], 2), "no revisiting");
  assert.ok(Engine.isPath([0, 1, 3, 2], 2));

  // A 3x3 hand board: SUN / ... (3 words of 3).
  const board = "SUNTOPHAT";
  assert.ok(Engine.isSolved(dict, board, 3, [[0, 1, 2], [3, 4, 5], [6, 7, 8]]), "SUN TOP HAT covers it");
  assert.ok(!Engine.isSolved(dict, board, 3, [[0, 1, 2], [3, 4, 5]]), "not every cell covered");
  assert.ok(!Engine.isSolved(dict, board, 3, [[2, 1, 0], [3, 4, 5], [6, 7, 8]]), "NUS reads backwards: not a word");
  assert.ok(!Engine.isSolved(dict, board, 3, [[0, 1, 2], [0, 3, 6]]), "overlap");

  // Generated puzzles: the answer covers the board; same seed, same puzzle.
  for (const n of [5, 6, 7]) {
    const t0 = Date.now();
    for (let s = 0; s < 15; s++) {
      const p = Engine.generate(dict, `test-${s}`, n, { candidates: 12 });
      assert.ok(p, "a puzzle is made");
      assert.strictEqual(p.letters.length, n * n);
      const snakes = p.words.map(w => w.cells);
      assert.ok(Engine.isSolved(dict, p.letters, n, snakes), "known answer solves it");
      p.words.forEach(w => {
        assert.ok(w.word.length >= 3 && w.word.length <= 8);
        assert.strictEqual(Engine.spell(p.letters, w.cells), w.word);
      });
      assert.strictEqual(new Set(p.words.map(w => w.word)).size, p.words.length, "no repeated words");
    }
    const avg = (Date.now() - t0) / 15;
    assert.ok(avg < 150, `generation is quick (${avg} ms for ${n}x${n})`);
  }
  const a = Engine.generate(dict, "2026-11-28", 6, { candidates: 12 });
  const b = Engine.generate(dict, "2026-11-28", 6, { candidates: 12 });
  assert.strictEqual(a.letters, b.letters, "daily seed is deterministic");
  assert.notStrictEqual(a.letters, Engine.generate(dict, "2026-11-29", 6, { candidates: 12 }).letters);
};
