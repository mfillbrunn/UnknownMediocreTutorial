// Wordoku (public/client/wordoku-engine.js): the rules check, and that
// generated puzzles are solvable with their known answer, deterministic per
// seed (the daily puzzle), fair in density, and quick to make.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Engine = require("../../public/client/wordoku-engine.js");

const WORDS = path.join(__dirname, "..", "..", "public", "wordlists", "wordoku-words.txt");

function cross(letters, ids) {
  const crossed = new Array(81).fill(false);
  ids.forEach(i => { crossed[i] = true; });
  return crossed;
}

exports.run = function run() {
  const dict = Engine.buildDict(fs.readFileSync(WORDS, "utf8"));
  assert.ok(dict.size > 2000, "word list has a few thousand words");
  for (const w of ["LETTER", "WORD", "AT", "HOUSE"]) assert.ok(dict.has(w), `${w} is a word`);
  assert.ok(!dict.has("COLOUR"), "American spelling");

  // LETTERXYZ in row 0, everything else crossed out.
  const row = "LETTERXYZ" + "Q".repeat(72);
  const rest = Array.from({ length: 72 }, (_, k) => 9 + k);
  let ev = Engine.evaluate(row, cross(row, rest), dict);
  assert.strictEqual(ev.solved, false, "LETTERXYZ is not a word");
  ev = Engine.evaluate(row, cross(row, [6, 7, 8, ...rest]), dict);
  assert.strictEqual(ev.solved, true, "LETTER alone solves it");
  assert.strictEqual(ev.crossedCount, 75);

  // A lonely letter (in no word either way) is not allowed.
  ev = Engine.evaluate(row, cross(row, [6, 8, ...rest]), dict);
  assert.strictEqual(ev.solved, false);
  assert.deepStrictEqual(ev.lonely, [7]);

  // Crossing out everything is not a finish.
  ev = Engine.evaluate(row, new Array(81).fill(true), dict);
  assert.strictEqual(ev.solved, false);

  // Generated puzzles: the known answer solves them, par = its crosses.
  const started = Date.now();
  let worst = 0;
  for (let s = 0; s < 40; s++) {
    const t = Date.now();
    const p = Engine.generate(dict, `test-${s}`);
    worst = Math.max(worst, Date.now() - t);
    assert.ok(p, `seed ${s} generated`);
    assert.strictEqual(p.letters.length, 81);
    assert.ok(/^[A-Z]{81}$/.test(p.letters));
    const res = Engine.evaluate(p.letters, p.answer, dict);
    assert.ok(res.solved, `seed ${s} answer solves it`);
    assert.strictEqual(res.crossedCount, p.par);
    assert.ok(p.par >= 14 && p.par <= 28, `seed ${s} par ${p.par} is a fair density`);
    // With nothing crossed it is not already solved.
    assert.ok(!Engine.evaluate(p.letters, new Array(81).fill(false), dict).solved);
  }
  assert.ok(Date.now() - started < 8000, "40 puzzles in well under 8s");

  // Same seed, same puzzle (the daily one is the same for everyone).
  const a = Engine.generate(dict, "daily-2026-11-28");
  const b = Engine.generate(dict, "daily-2026-11-28");
  assert.strictEqual(a.letters, b.letters);
  assert.notStrictEqual(a.letters, Engine.generate(dict, "daily-2026-11-29").letters);
  void worst;
};
