import { TOURNEY_WEEKS } from "./events.js";
// worker/tourney.js: the weekly Tournament.
//
// One week, Monday to Sunday. Monday's draw takes everyone who finished
// Sunday's Daily and at least one other Daily in the week before, and gives
// each of them 3 matches against 3 other players. Friday's draw gives 3 more
// to everyone who has played their first 3. A match is one set of 3 grids
// (new ones, the same for both players), with 5 minutes to play them;
// fewer guesses wins (2 points), the same is a draw (1), more loses (0).
// The standings (points, then wins, then fewer guesses a match) update as
// matches come in, and the top of them on Sunday night wins the week.
//
// Nobody waits on a no-show: a player who opts out, or hasn't played a
// match by the end of Wednesday, gives up their seats in the matches they
// haven't played. Each goes to a stand-in (someone who has played this
// week), who sees it as a free grid: their result only counts for the
// player who's still in. On Sunday the same happens to a Friday match whose
// player hasn't played any of their Friday matches. A match still one-sided
// when the week ends is a win for the player who played it.
//
// Live and the test site run the same real week. Only the test site fills a small
// field with bots (they play at once), and has a practice tournament per player
// (lab-<device>) whose days can be skipped.
//
// Everything here works on the Durable Object's SQLite (sql.exec), so it can
// be tested on its own (see scripts in the scratchpad / server tests).

// Week (its Monday) -> tournament number.
export { TOURNEY_WEEKS };
// A week's winner set by the owner (by name on the board), instead of whoever tops the table.
const TOURNEY_WINNER_NAMES = { "2026-12-14": "dane" };
export const MATCH_MS = 5 * 60 * 1000;
const CAPS = [5, 5, 9], PENALTY = 2; // per grid, like the Daily; a lost grid counts its limit + 2
const MAX_SCORE = CAPS.reduce((a, c) => a + c + PENALTY, 0);
const LAB_MONDAY = "2026-12-14"; // a practice week's days are counted from a Monday
const BOT_NAMES = ["Ana", "Ben", "Cleo", "Dev", "Eli", "Faye", "Gus", "Hana", "Ivo", "Juno"];
const TEST_FIELD = 8; // the test site fills its field with bots up to this many

const addDays = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
export const mondayOf = day => addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export class Tourney {
  // sql: the Durable Object's ctx.storage.sql. today: YYYY-MM-DD (Eastern).
  constructor(sql, { testSite = false, today, now = () => Date.now(), rand = Math.random } = {}) {
    this.sql = sql; this.test = testSite; this.today = today; this.now = now; this.rand = rand;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS t_players (week TEXT NOT NULL, device TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'in',
      bot INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT '', PRIMARY KEY (week, device))`);
    // Seats a and b: who sits there now (a, b), who was drawn there (a0, b0),
    // and whether that seat earns points (0: a stand-in playing a free grid).
    this.sql.exec(`CREATE TABLE IF NOT EXISTS t_matches (week TEXT NOT NULL, id INTEGER NOT NULL, round INTEGER NOT NULL,
      a TEXT NOT NULL, b TEXT NOT NULL, a0 TEXT NOT NULL, b0 TEXT NOT NULL, a_pts INTEGER NOT NULL DEFAULT 1, b_pts INTEGER NOT NULL DEFAULT 1,
      a_score INTEGER, b_score INTEGER, a_grids TEXT, b_grids TEXT, a_at INTEGER, b_at INTEGER, a_start INTEGER, b_start INTEGER,
      void INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (week, id))`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS t_matches_a ON t_matches (week, a)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS t_matches_b ON t_matches (week, b)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS t_meta (week TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (week, k))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS t_winners (week TEXT NOT NULL, device TEXT NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (week, device))`);
  }
  q(query, ...p) { return this.sql.exec(query, ...p).toArray(); }
  run(query, ...p) { this.sql.exec(query, ...p); }
  meta(week) { return Object.fromEntries(this.q(`SELECT k, v FROM t_meta WHERE week = ?`, week).map(r => [r.k, r.v])); }
  setMeta(week, k, v) { this.run(`INSERT INTO t_meta (week, k, v) VALUES (?, ?, ?) ON CONFLICT(week, k) DO UPDATE SET v = excluded.v`, week, k, String(v)); }

  // ---- Which week, and which day of it ----------------------------------------
  isLab(week) { return week.startsWith("lab-"); }
  number(week) { return this.isLab(week) ? 0 : TOURNEY_WEEKS[week] || 0; }
  weekOk(week) { return this.isLab(week) ? this.test : !!TOURNEY_WEEKS[week]; } // (practice weeks: the test site only)
  // The week to show today: this week's, else the last one (its results).
  current() {
    const mon = mondayOf(this.today);
    if (TOURNEY_WEEKS[mon]) return mon;
    const past = Object.keys(TOURNEY_WEEKS).filter(w => w < mon).sort();
    const next = Object.keys(TOURNEY_WEEKS).filter(w => w > mon).sort();
    // The day before one starts, that one (it says "starts tomorrow").
    if (next[0] && daysBetween(this.today, next[0]) <= 1) return next[0];
    return past[past.length - 1] || next[0] || null;
  }
  // Days since the week's Monday (0 Monday ... 6 Sunday, 7+ over).
  dayNo(week) {
    if (this.isLab(week)) return Number(this.meta(week).day || 0);
    return daysBetween(week, this.today);
  }

  // ---- Players -----------------------------------------------------------------
  // Monday's field: finished Sunday's Daily and at least one other in the week before.
  poolFromScores(week) {
    const sun = addDays(week, -1);
    try {
      return this.q(`SELECT s.device FROM scores s WHERE s.day = ? AND EXISTS (SELECT 1 FROM scores t WHERE t.device = s.device AND t.day >= ? AND t.day < ?)`,
        sun, addDays(sun, -7), sun).map(r => r.device);
    } catch (e) { return []; } // no scores table (a fresh test)
  }
  addBots(week, upTo) {
    const have = this.q(`SELECT device FROM t_players WHERE week = ?`, week).length;
    const taken = new Set(this.q(`SELECT name FROM t_players WHERE week = ? AND bot = 1`, week).map(r => r.name));
    let k = 0;
    for (let i = have; i < upTo; i++) {
      while (taken.has(BOT_NAMES[k % BOT_NAMES.length]) && k < 50) k++;
      const name = BOT_NAMES[k % BOT_NAMES.length]; taken.add(name);
      const device = `zbot${String(k).padStart(2, "0")}${week.replace(/[^a-z0-9]/g, "").slice(-12)}`;
      this.run(`INSERT OR IGNORE INTO t_players (week, device, status, bot, name) VALUES (?, ?, 'in', 1, ?)`, week, device, name);
      k++;
    }
  }
  players(week) { return this.q(`SELECT device, status, bot, name FROM t_players WHERE week = ?`, week); }
  player(week, device) { return this.q(`SELECT device, status, bot, name FROM t_players WHERE week = ? AND device = ?`, week, device)[0] || null; }
  isBot(week, device) { return !!this.player(week, device)?.bot; }

  // ---- Matches -----------------------------------------------------------------
  matches(week, where = "1", ...p) { return this.q(`SELECT * FROM t_matches WHERE week = ? AND void = 0 AND (${where}) ORDER BY id`, week, ...p); }
  match(week, id) { return this.q(`SELECT * FROM t_matches WHERE week = ? AND id = ?`, week, id)[0] || null; }
  nextId(week) { return (this.q(`SELECT MAX(id) AS n FROM t_matches WHERE week = ?`, week)[0]?.n || 0) + 1; }
  addMatch(week, round, a, b, bPts = 1) {
    const id = this.nextId(week);
    this.run(`INSERT INTO t_matches (week, id, round, a, b, a0, b0, a_pts, b_pts) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`, week, id, round, a, b, a, b, bPts);
    for (const s of ["a", "b"]) { const dev = s === "a" ? a : b; if (dev && this.isBot(week, dev)) this.botPlay(week, id, s); }
    return id;
  }
  shuffle(list) {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  // Three opponents each: a ring (2 each) plus the ring's long chords (1 each).
  // With an odd number, the one left over gets a stand-in for its third match.
  pairings(devs, avoid = new Set()) {
    const n = devs.length;
    if (n < 2) return { pairs: [], spare: [] };
    if (n === 2) return { pairs: [[devs[0], devs[1]]], spare: [] };
    let best = null;
    for (let t = 0; t < 40; t++) {
      // The ring: everyone plays both neighbors (3 players: a triangle, 2 each).
      const o = this.shuffle(devs), pairs = [], spare = [];
      for (let i = 0; i < n; i++) pairs.push([o[i], o[(i + 1) % n]]);
      // The chords: i <-> i + n/2 (even), or i <-> i + (n-1)/2 for i < (n-1)/2
      // (odd), which leaves the last one with a stand-in for its third match.
      if (n >= 4) {
        const half = Math.floor(n / 2);
        for (let i = 0; i < half; i++) pairs.push([o[i], o[i + half]]);
        if (n % 2) spare.push(o[n - 1]);
      }
      const repeats = pairs.filter(([x, y]) => avoid.has(`${x}|${y}`) || avoid.has(`${y}|${x}`)).length;
      if (!best || repeats < best.repeats) best = { pairs, spare, repeats };
      if (!repeats) break;
    }
    return best;
  }
  draw(week, round, devs) {
    const avoid = new Set(this.matches(week).map(m => `${m.a0}|${m.b0}`));
    const { pairs, spare } = this.pairings(devs, avoid);
    for (const [a, b] of pairs) this.addMatch(week, round, a, b);
    for (const a of spare) this.addMatch(week, round, a, "", 0);
    this.fill(week);
  }
  // Round 1's field: Monday's pool (the test site tops it up with bots).
  drawRound1(week) {
    if (!this.isLab(week)) {
      for (const d of this.poolFromScores(week)) this.run(`INSERT OR IGNORE INTO t_players (week, device) VALUES (?, ?)`, week, d);
      if (this.test) this.addBots(week, TEST_FIELD);
    }
    this.draw(week, 1, this.players(week).filter(p => p.status === "in").map(p => p.device));
  }
  // Friday's field: still in, with at least 2 of their own Monday matches played (late replacements too).
  r1Played(week, device, r1 = this.matches(week, "round = 1")) {
    return r1.filter(m => (m.a === device && m.a_pts && m.a_score != null) || (m.b === device && m.b_pts && m.b_score != null)).length;
  }
  r2Field(week) {
    const r1 = this.matches(week, "round = 1");
    return this.players(week).filter(p => p.status === "in" && (p.bot || this.r1Full(week, p.device, r1))).map(p => p.device);
  }
  r1Full(week, device, r1 = this.matches(week, "round = 1")) {
    const own = r1.filter(m => (m.a === device && m.a_pts) || (m.b === device && m.b_pts)).length;
    return own > 0 && this.r1Played(week, device, r1) >= 2;
  }
  // Friday: players with fewer than 2 Monday matches played are out, and their Friday matches go
  // again. Nothing on Friday started yet: a fresh draw. Otherwise a Friday match they've played
  // stands; one their opponent has played or started gets a stand-in (it counts for the opponent);
  // one nobody has touched is off, and the opponents who lost one are paired up again.
  r2Strict(week) {
    const r1 = this.matches(week, "round = 1"), meta = this.meta(week), out = [];
    for (const p of this.players(week).filter(p => p.status === "in" && !p.bot)) {
      if (this.r1Full(week, p.device, r1)) continue;
      out.push(p.device);
      this.setMeta(week, `kick2:${p.device}`, "1");
      this.setMeta(week, `rep:${p.device}`, meta[`rep:${p.device}`] || "kicked"); // (no newcomer takes the spot)
      this.run(`UPDATE t_players SET status = 'idle' WHERE week = ? AND device = ?`, week, p.device);
    }
    if (!meta.r2) return out.length;
    const r2 = this.matches(week, "round = 2");
    const touched = m => m.a_score != null || m.b_score != null || m.a_start || m.b_start;
    if (!r2.some(touched)) {
      this.run(`DELETE FROM t_matches WHERE week = ? AND round = 2`, week);
      this.drawRound2(week);
      return out.length;
    }
    const gone = new Set(out), need = [];
    for (const m0 of r2) for (const s of ["a", "b"]) {
      const m = this.match(week, m0.id);
      if (m.void || !gone.has(m[s]) || m[`${s}_score`] != null) continue;
      const o = this.other(s), keep = m[`${o}_pts`] ? m[o] : null;
      if (keep && !gone.has(keep) && m[`${o}_score`] == null && !m[`${o}_start`]) {
        this.run(`UPDATE t_matches SET void = 1 WHERE week = ? AND id = ?`, week, m.id);
        need.push(keep);
      } else this.release(week, m, s);
    }
    const faced = new Set(this.matches(week).flatMap(m => [`${m.a0}|${m.b0}`, `${m.b0}|${m.a0}`]));
    const pool = this.shuffle(need);
    while (pool.length) {
      const x = pool.shift();
      let j = pool.findIndex(y => y !== x && !faced.has(`${x}|${y}`));
      if (j < 0) j = pool.findIndex(y => y !== x);
      if (j < 0) { this.addMatch(week, 2, x, "", 0); continue; } // (a stand-in plays it; it counts for them)
      const y = pool.splice(j, 1)[0];
      faced.add(`${x}|${y}`); faced.add(`${y}|${x}`);
      this.addMatch(week, 2, x, y);
    }
    this.fill(week);
    return out.length;
  }
  drawRound2(week) { this.draw(week, 2, this.r2Field(week)); }
  // Friday's matches were drawn before the field rule changed: players now in it without Friday
  // matches get them. Nothing started yet: a fresh draw. Otherwise: matches among the new ones
  // (or, for just one, against the Friday players with the fewest matches).
  r2Fix(week) {
    const field = this.r2Field(week);
    const r2 = this.matches(week, "round = 2");
    const has = new Set(r2.flatMap(m => [m.a_pts ? m.a : null, m.b_pts ? m.b : null]).filter(Boolean));
    const fresh = field.filter(d => !has.has(d));
    if (!fresh.length) return 0;
    if (!r2.some(m => m.a_score != null || m.b_score != null || m.a_start || m.b_start)) {
      this.run(`DELETE FROM t_matches WHERE week = ? AND round = 2`, week);
      this.drawRound2(week);
      return fresh.length;
    }
    if (fresh.length >= 2) { this.draw(week, 2, fresh); return fresh.length; }
    const d = fresh[0], load = x => r2.filter(m => m.a === x || m.b === x).length;
    const faced = new Set(this.q(`SELECT a0, b0 FROM t_matches WHERE week = ? AND (a0 = ? OR b0 = ?)`, week, d, d).flatMap(m => [m.a0, m.b0]));
    const opps = this.shuffle([...has].filter(x => x !== d && !faced.has(x))).sort((x, y) => load(x) - load(y)).slice(0, 3);
    for (const o of opps) this.addMatch(week, 2, d, o);
    return 1;
  }
  seatOf(m, device) { return m.a === device ? "a" : m.b === device ? "b" : null; }
  other(s) { return s === "a" ? "b" : "a"; }

  // A bot plays its seat at once: a believable score, grid by grid.
  botPlay(week, id, seat) {
    const grids = CAPS.map(cap => {
      if (this.rand() < 0.12) return cap + PENALTY;
      const lo = cap === 9 ? 3 : 2;
      return Math.min(cap, lo + Math.floor(this.rand() * (cap - lo + 1) * 0.85));
    });
    const at = this.now();
    this.run(`UPDATE t_matches SET ${seat}_score = ?, ${seat}_grids = ?, ${seat}_at = ?, ${seat}_start = ? WHERE week = ? AND id = ?`,
      grids.reduce((x, y) => x + y, 0), grids.join(","), at, at, week, id);
  }

  // ---- Stand-ins ---------------------------------------------------------------
  // Someone still in who has played this week, not in this match, not already
  // facing its player, with the fewest free grids waiting.
  pickStandin(week, m, keep) {
    const all = this.q(`SELECT * FROM t_matches WHERE week = ?`, week);
    const played = new Set(all.flatMap(x => [x.a_score != null ? x.a : null, x.b_score != null ? x.b : null]).filter(Boolean));
    const facing = new Set(all.filter(x => !x.void && (x.a === keep || x.b === keep)).flatMap(x => [x.a, x.b, x.a0, x.b0]));
    const skip = new Set([m.a, m.b, m.a0, m.b0, keep, ...facing]);
    const cands = this.players(week).filter(p => p.status === "in" && played.has(p.device) && !skip.has(p.device));
    if (!cands.length) return null;
    const load = d => all.filter(x => !x.void && ((x.a === d && x.a_score == null) || (x.b === d && x.b_score == null))).length;
    const min = Math.min(...cands.map(p => load(p.device)));
    const best = this.shuffle(cands.filter(p => load(p.device) === min));
    return best[0].device;
  }
  // A seat gives way (its player opted out or went idle) before it was played.
  release(week, m, seat) {
    if (m[`${seat}_score`] != null) return;
    const o = this.other(seat);
    // No one left in the match who earns points: it's off.
    const keep = m[`${o}_pts`] ? m[o] : null;
    const keepIn = keep && (m[`${o}_score`] != null || this.player(week, keep)?.status === "in");
    if (!keepIn) { this.run(`UPDATE t_matches SET void = 1 WHERE week = ? AND id = ?`, week, m.id); return; }
    const sub = this.pickStandin(week, m, keep) || "";
    this.run(`UPDATE t_matches SET ${seat} = ?, ${seat}_pts = 0, ${seat}_start = NULL WHERE week = ? AND id = ?`, sub, week, m.id);
    if (sub && this.isBot(week, sub)) this.botPlay(week, m.id, seat);
  }
  // A removed player's spot goes to someone new who isn't in the field, in this order:
  // finished the Daily yesterday and the day before but not today yet (they're due back);
  // then yesterday and the day before (today too); then anyone who finished today.
  // They take over the removed player's own matches not played yet, for points.
  pickReplacement(week) {
    if (this.isLab(week)) return null;
    const t = this.today, y = addDays(t, -1), b = addDays(t, -2);
    try {
      return this.q(`SELECT s.device,
          MAX(s.day = ?) AS y, MAX(s.day = ?) AS b, MAX(s.day = ?) AS t, COUNT(*) AS n, MIN(s.at) AS first
        FROM scores s WHERE s.day >= ? AND s.day <= ?
        AND NOT EXISTS (SELECT 1 FROM t_players p WHERE p.week = ? AND p.device = s.device)
        GROUP BY s.device HAVING (y AND b) OR t
        ORDER BY (y AND b AND NOT t) DESC, (y AND b) DESC, t DESC, n DESC, first LIMIT 1`, y, b, t, b, t, week)[0]?.device || null;
    } catch (e) { return null; } // no scores table (a fresh test)
  }
  replace(week, device) {
    if (this.meta(week)[`rep:${device}`]) return false;
    // From Friday on, Monday's round is closed: a newcomer couldn't play 2 Monday matches, so nobody new comes in.
    if (this.dayNo(week) >= 4) return false;
    const sub = this.pickReplacement(week);
    if (!sub) return false;
    this.run(`INSERT OR IGNORE INTO t_players (week, device, status) VALUES (?, ?, 'in')`, week, sub);
    this.setMeta(week, `rep:${device}`, sub);
    this.setMeta(week, `late:${sub}`, device);
    // Their own seats not played yet, wherever they are now (still theirs, with a stand-in, or empty).
    for (const m of this.q(`SELECT * FROM t_matches WHERE week = ? AND void = 0 AND ((a0 = ? AND a_score IS NULL) OR (b0 = ? AND b_score IS NULL))`, week, device, device)) {
      const s = m.a0 === device && m.a_score == null ? "a" : "b";
      this.run(`UPDATE t_matches SET ${s} = ?, ${s}_pts = 1, ${s}_start = NULL WHERE week = ? AND id = ?`, sub, week, m.id);
    }
    return true;
  }
  // A player leaves (opted out, or no match by Wednesday): a replacement if there is one;
  // anything still in their name (stand-in grids, or every seat when nobody's free) goes to stand-ins.
  remove(week, device) {
    this.replace(week, device);
    for (const m of this.matches(week, "a = ? OR b = ?", device, device)) this.release(week, m, this.seatOf(m, device));
  }
  // Empty seats (no stand-in was free yet) get one when someone is.
  fill(week) {
    for (const m of this.matches(week, "a = '' OR b = ''")) {
      const seat = m.a === "" ? "a" : "b", keep = m[this.other(seat)];
      const sub = keep && this.pickStandin(week, m, keep);
      if (!sub) continue;
      this.run(`UPDATE t_matches SET ${seat} = ? WHERE week = ? AND id = ?`, sub, week, m.id);
      if (this.isBot(week, sub)) this.botPlay(week, m.id, seat);
    }
  }
  // Everything due by today: draws, the Wednesday and Saturday no-show rules,
  // stand-ins for empty seats, and (once the week is over) the final result.
  step(week) {
    if (!this.weekOk(week)) return;
    const d = this.dayNo(week), meta = this.meta(week);
    if (d >= 0 && !meta.r1) { this.setMeta(week, "r1", "1"); this.drawRound1(week); }
    if (d >= 3 && !meta.idle1) {
      // Not one match played by the end of Wednesday: out, and their seats go.
      this.setMeta(week, "idle1", "1");
      const all = this.q(`SELECT * FROM t_matches WHERE week = ?`, week);
      for (const p of this.players(week).filter(p => p.status === "in" && !p.bot)) {
        if (all.some(m => (m.a === p.device && m.a_score != null) || (m.b === p.device && m.b_score != null))) continue;
        this.run(`UPDATE t_players SET status = 'idle' WHERE week = ? AND device = ?`, week, p.device);
        this.remove(week, p.device);
      }
      // Players who opted out earlier (their seats went to stand-ins then): replaced too, if they can be.
      for (const p of this.players(week).filter(p => p.status === "out" && !p.bot)) this.remove(week, p.device);
    }
    if (d >= 3 && d < 7 && meta.idle1 && meta[`sweep:${this.today}`] == null) {
      // Once a day: a removed player whose spot hasn't moved yet (nobody was free, or they
      // were removed before spots moved to new players) gets replaced if someone is free now.
      this.setMeta(week, `sweep:${this.today}`, "1");
      for (const p of this.players(week).filter(p => (p.status === "idle" || p.status === "out") && !p.bot)) {
        if (!meta[`rep:${p.device}`]) this.remove(week, p.device);
      }
    }
    if (d >= 4 && !meta.r1close) {
      // Monday's round is over: every match still open is decided (whoever played wins; nobody
      // played: a loss for both), and players with 0 or 1 played are out.
      this.setMeta(week, "r1close", "1");
      if (!meta.ffDone) this.ffApply(week);
      if (meta.r2) this.r2Fix(week);
    }
    // (r2strict3: run again, for newcomers the daily sweep brought in on Friday or Saturday.)
    if (d >= 4 && !meta.r2strict3) { this.setMeta(week, "r2strict3", "1"); this.r2Strict(week); }
    if (d >= 4 && !meta.r2) { this.setMeta(week, "r2", "1"); this.drawRound2(week); }
    if (d >= 6 && !meta.idle2) {
      // Friday's matches: a player with none of them played by the end of Saturday gives them up.
      this.setMeta(week, "idle2", "1");
      const r2 = this.matches(week, "round = 2");
      const devs = new Set(r2.flatMap(m => [m.a_pts ? m.a : null, m.b_pts ? m.b : null]).filter(Boolean));
      for (const dev of devs) {
        if (this.isBot(week, dev) || r2.some(m => (m.a === dev && m.a_score != null) || (m.b === dev && m.b_score != null))) continue;
        for (const m of this.matches(week, "round = 2 AND (a = ? OR b = ?)", dev, dev)) this.release(week, m, this.seatOf(m, dev));
      }
    }
    this.fill(week);
    if (d >= 7 && !meta.final) { this.setMeta(week, "final", "1"); this.finish(week); }
  }

  // ---- Results -----------------------------------------------------------------
  result(mine, theirs) { return mine < theirs ? "win" : mine === theirs ? "draw" : "loss"; }
  standings(week, final = this.dayNo(week) >= 7) {
    const players = this.players(week).filter(p => p.status === "in");
    const names = this.names(players.map(p => p.device), week);
    const rows = new Map(players.map(p => [p.device, { device: p.device, name: names[p.device].name, badge: names[p.device].badge, bot: !!p.bot,
      points: 0, wins: 0, draws: 0, losses: 0, played: 0, guesses: 0, diff: 0, compared: 0 }]));
    const meta = this.meta(week), ff = (m, s) => !!meta[`ff:${m.id}:${s}`];
    // A round that's over: whoever played a match wins it; a side that didn't play loses it.
    const dn = this.dayNo(week), over = m => (m.round === 1 ? dn >= 4 : final);
    for (const m of this.matches(week)) {
      for (const s of ["a", "b"]) {
        const r = rows.get(m[s]);
        if (!r || !m[`${s}_pts`]) continue;
        const o = this.other(s);
        // A match closed out by the owner: the side that didn't play loses, the other wins.
        if (m[`${s}_score`] == null) {
          if (ff(m, s)) r.losses++;
          else if (ff(m, o)) { r.wins++; r.points += 2; }
          else if (over(m)) r.losses++; // (played or not on the other side: not playing it is a loss)
          continue;
        }
        const theirs = m[`${o}_score`];
        r.played++; r.guesses += m[`${s}_score`];
        if (theirs == null) { if (final || ff(m, o) || over(m)) { r.wins++; r.points += 2; } continue; }
        // The guess difference: your guesses minus your opponent's, over matches you've both played (lower is better).
        r.diff += m[`${s}_score`] - theirs; r.compared++;
        const res = this.result(m[`${s}_score`], theirs);
        if (res === "win") { r.wins++; r.points += 2; } else if (res === "draw") { r.draws++; r.points += 1; } else r.losses++;
      }
    }
    const list = [...rows.values()].map(r => ({ ...r, avg: r.played ? r.guesses / r.played : null, diff: r.compared ? r.diff : null }));
    // Points first. A tie goes to the better guess difference (guesses minus the opponents', not the
    // total guesses), then to more wins. Still level after that: they share the place.
    const cmp = (x, y) => y.points - x.points || (x.diff ?? 0) - (y.diff ?? 0) || y.wins - x.wins;
    list.sort((x, y) => cmp(x, y) || x.name.localeCompare(y.name));
    list.forEach((r, i) => { r.rank = i && !cmp(list[i - 1], r) ? list[i - 1].rank : i + 1; });
    return list;
  }
  finish(week) {
    // (A practice win on the test site gives badge #1 too, so it can be seen there.)
    const n = this.number(week) || (this.isLab(week) ? 1 : 0);
    const table = this.standings(week, true), pick = TOURNEY_WINNER_NAMES[week];
    const named = pick ? table.filter(r => !r.bot && r.name.trim().toLowerCase() === pick) : [];
    const top = named.length ? named : table.filter(r => r.rank === 1 && r.played > 0 && !r.bot);
    for (const r of top) this.run(`INSERT OR IGNORE INTO t_winners (week, device, number) VALUES (?, ?, ?)`, week, r.device, n);
  }
  // The week's winners as given out (finish), else whoever tops the table.
  winnerNames(week, table = this.standings(week, true)) {
    const devs = this.q(`SELECT device FROM t_winners WHERE week = ?`, week).map(r => r.device);
    return devs.length ? Object.values(this.names(devs, week)).map(n => n.name) : table.filter(r => r.rank === 1 && r.played > 0 && !r.bot).map(r => r.name);
  }
  wins(device) { return this.q(`SELECT week, number FROM t_winners WHERE device = ?`, device); }
  // Names for the table: the leaderboard name, a bot's own, or "Player AB12".
  names(devices, week) {
    const out = {};
    // In small batches: the database takes at most 100 values in one query, and a big
    // field would otherwise lose every name (all "Player XXXX", even your own).
    let named = [];
    try {
      for (let i = 0; i < devices.length; i += 40) {
        const part = devices.slice(i, i + 40);
        named = named.concat(this.q(`SELECT device, name, badge FROM names WHERE device IN (${part.map(() => "?").join(",")})`, ...part));
      }
    } catch (e) { /* no names table */ }
    const by = Object.fromEntries(named.map(r => [r.device, r]));
    for (const d of devices) {
      const p = this.player(week, d);
      out[d] = p?.bot ? { name: `${p.name} (bot)`, badge: 0 } : { name: by[d]?.name || `Player ${d.slice(0, 4).toUpperCase()}`, badge: by[d]?.badge || 0, unnamed: !by[d]?.name };
    }
    return out;
  }

  // ---- What one player sees ------------------------------------------------------
  view(week, device) {
    if (!week || !this.weekOk(week)) return { on: false };
    this.step(week);
    const d = this.dayNo(week), me = device ? this.player(week, device) : null;
    const mine = device ? this.q(`SELECT * FROM t_matches WHERE week = ? AND (a = ? OR b = ?) ORDER BY round, id`, week, device, device) : [];
    const devs = [...new Set(mine.flatMap(m => [m.a, m.b, m.a0, m.b0]).filter(Boolean))];
    const names = this.names(devs, week);
    const final = d >= 7;
    // St Klause plays free grids for players who didn't play: one opponent shows his name, any
    // other match of yours against him shows a made-up name, so it doesn't look like one player.
    const meta0 = this.meta(week), skDev = meta0.sk || "";
    const fakeFor = new Set();
    if (skDev && device) {
      const vs = mine.filter(m => !m.void && (m.a === skDev || m.b === skDev));
      vs.sort((x, y) => (x.a === skDev ? x.a_pts : x.b_pts) - (y.a === skDev ? y.a_pts : y.b_pts) || x.id - y.id).slice(1).forEach(m => fakeFor.add(m.id));
    }
    const fakeName = id => { let h = 2166136261; for (const c of `${week}:${id}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619); const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let out = ""; for (let i = 0; i < 4; i++) { out += A[(h >>> (i * 5)) & 31]; } return `Player ${out}`; };
    const matches = mine.map(m => {
      const s = this.seatOf(m, device), o = this.other(s);
      if (m.void && m[`${s}_score`] == null) return null;
      const myScore = m[`${s}_score`], theirs = m[`${o}_score`], opp = m[o];
      const standin = !m[`${s}_pts`];
      // A stand-in plays for the player still in (the other seat).
      const forf = !!meta0[`ff:${m.id}:${s}`], oForf = !!meta0[`ff:${m.id}:${o}`];
      const over = m.round === 1 ? d >= 4 : final;
      const res = m.void ? "off" : forf && !standin ? "loss" : oForf && !standin ? "win" : myScore != null && theirs != null ? this.result(myScore, theirs)
        : myScore != null && over && !standin ? "win" : myScore == null && over && !standin ? "loss" : null;
      return {
        id: m.id, round: m.round, seed: `${week}:${m.id}`, standin, off: !!m.void, forfeit: (forf || (myScore == null && (m.round === 1 ? d >= 4 : final))) && !standin, closed: m.round === 1 && d >= 4,
        opp: opp ? (fakeFor.has(m.id) && opp === skDev ? { name: fakeName(m.id), badge: 0 } : names[opp]) : null, oppPlayed: theirs != null,
        // (Replaced: the player drawn against you stepped out; a stand-in plays instead.)
        replaced: !standin && !m[`${o}_pts`] && !!m[`${o}0`] && m[`${o}0`] !== opp, waiting: !opp,
        score: myScore, grids: m[`${s}_grids`] ? m[`${s}_grids`].split(",").map(Number) : null,
        oppScore: myScore != null ? theirs : null, oppGrids: myScore != null && m[`${o}_grids`] ? m[`${o}_grids`].split(",").map(Number) : null,
        result: res, points: standin || !res ? 0 : res === "win" ? 2 : res === "draw" ? 1 : 0, walkover: res === "win" && theirs == null,
        startedAt: m[`${s}_start`] || null
      };
    }).filter(Boolean);
    const table = this.standings(week, final);
    return {
      on: true, week, number: this.number(week), lab: this.isLab(week), dayNo: d, dayName: d >= 0 && d < 7 ? DAY_NAMES[d] : "", final,
      status: me ? me.status : null, round2: d >= 4, matchMs: MATCH_MS, maxScore: MAX_SCORE,
      matches, standings: table.slice(0, 50).map(r => ({ rank: r.rank, name: r.name, badge: r.badge, bot: r.bot, points: r.points, wins: r.wins, draws: r.draws,
        losses: r.losses, played: r.played, avg: r.avg, diff: r.diff, me: r.device === device })),
      winners: final ? this.winnerNames(week, table) : [],
      won: device ? this.wins(device).map(w => w.number).filter(Boolean) : [],
      unnamed: device && me ? !!this.names([device], week)[device].unnamed : false,
      lateJoin: !!(device && me && meta0[`late:${device}`]),
      // Out because not all of their Monday matches were played.
      outMonday: !!(device && me && me.status === "idle" && (meta0[`kick2:${device}`] || meta0[`ffst:${device}`]))
    };
  }

  // ---- Closing out round 1 (admin button) ------------------------------------------
  // Players with 0 or 1 matches played are out. A player with 2 loses the match they haven't
  // played. Whoever played the other side of a match nobody played wins it (also when the
  // opponent hasn't played it yet). A match nobody played (both sides owe it) is a loss for both.
  ffPlan(week) {
    const meta = this.meta(week);
    const ms = this.q(`SELECT * FROM t_matches WHERE week = ? AND void = 0 AND round = 1`, week);
    const seatsOf = new Map(), kick = [], lose = [];
    for (const p of this.players(week).filter(p => p.status === "in" && !p.bot)) {
      const own = ms.filter(m => (m.a === p.device && m.a_pts) || (m.b === p.device && m.b_pts)).map(m => ({ m, s: m.a === p.device ? "a" : "b" }));
      const open = own.filter(x => x.m[`${x.s}_score`] == null);
      if (!open.length) continue;
      (own.length - open.length <= 1 ? kick : lose).push(p.device);
      seatsOf.set(p.device, open);
    }
    const seats = [], both = new Set();
    const held = new Set([...seatsOf.values()].flat().map(x => `${x.m.id}:${x.s}`));
    for (const [dev, open] of seatsOf) for (const { m, s } of open) {
      seats.push({ id: m.id, seat: s, dev });
      if (held.has(`${m.id}:${this.other(s)}`)) both.add(m.id);
    }
    return { done: !!meta.ffDone, kick, lose: lose.length, seats: seats.length, off: both.size, _seats: seats, _off: [] };
  }
  ffApply(week) {
    const plan = this.ffPlan(week);
    if (plan.done) return { error: "Already done. Undo it first." };
    for (const x of plan._seats) this.setMeta(week, `ff:${x.id}:${x.seat}`, x.dev);
    for (const id of plan._off) { this.setMeta(week, `ffv:${id}`, "1"); this.run(`UPDATE t_matches SET void = 1 WHERE week = ? AND id = ?`, week, id); }
    for (const d of plan.kick) { this.setMeta(week, `ffst:${d}`, "in"); this.setMeta(week, `rep:${d}`, this.meta(week)[`rep:${d}`] || "kicked"); this.run(`UPDATE t_players SET status = 'idle' WHERE week = ? AND device = ?`, week, d); }
    this.setMeta(week, "ffDone", `${plan.seats}`);
    return { ok: true, kicked: plan.kick.length, lost: plan.lose, decided: plan.seats, bothLose: plan.off };
  }
  ffUndo(week) {
    const meta = this.meta(week);
    if (!meta.ffDone) return { error: "Nothing to undo." };
    for (const [k, v] of Object.entries(meta)) {
      if (/^ff:\d+:[ab]$/.test(k)) this.run(`DELETE FROM t_meta WHERE week = ? AND k = ?`, week, k);
      const vv = /^ffv:(\d+)$/.exec(k);
      if (vv) { this.run(`UPDATE t_matches SET void = 0 WHERE week = ? AND id = ?`, week, Number(vv[1])); this.run(`DELETE FROM t_meta WHERE week = ? AND k = ?`, week, k); }
      const z = /^ffst:(.+)$/.exec(k);
      if (z) { this.run(`UPDATE t_players SET status = ? WHERE week = ? AND device = ?`, v, week, z[1]); this.run(`DELETE FROM t_meta WHERE week = ? AND k IN (?, ?)`, week, k, `rep:${z[1]}`); }
    }
    this.run(`DELETE FROM t_meta WHERE week = ? AND k = 'ffDone'`, week);
    return { ok: true };
  }

  // ---- The owner plays for the laggards (admin button) ---------------------------------
  // Players still in with 0 or 1 matches played hand their unplayed matches to one player
  // (St Klause): he plays them as free grids (no points for him), so their opponents get
  // a result. A match where both sides are such players is called off. Undo puts it all back.
  skFind(week, name = "St Klause") {
    try {
      const rows = this.q(`SELECT n.device FROM names n JOIN t_players p ON p.device = n.device AND p.week = ? WHERE lower(n.name) = lower(?)`, week, name);
      return rows.length === 1 ? rows[0].device : null;
    } catch (e) { return null; }
  }
  skPlan(week, name = "St Klause") {
    const sk = this.skFind(week, name);
    const meta = this.meta(week);
    const ms = this.q(`SELECT * FROM t_matches WHERE week = ? AND void = 0`, week);
    const lag = new Set(), zero = new Set();
    for (const p of this.players(week).filter(p => p.status === "in" && !p.bot && p.device !== sk)) {
      const own = ms.filter(m => (m.a === p.device && m.a_pts) || (m.b === p.device && m.b_pts));
      const played = own.filter(m => (m.a === p.device ? m.a_score : m.b_score) != null).length;
      if (played <= 1 && own.some(m => (m.a === p.device ? m.a_score : m.b_score) == null)) { lag.add(p.device); if (!played) zero.add(p.device); }
    }
    const moves = [], off = [];
    for (const m of ms) {
      const open = s => m[s] && m[`${s}_pts`] && m[`${s}_score`] == null && lag.has(m[s]);
      const [oa, ob] = [open("a"), open("b")];
      if (oa && ob) off.push(m.id);
      else if (oa && m.b !== sk) moves.push({ id: m.id, seat: "a", from: m.a }); // (a match against him stays: he can't play both sides)
      else if (ob && m.a !== sk) moves.push({ id: m.id, seat: "b", from: m.b });
    }
    return { sk, name, done: !!meta.skDone, players: lag.size, zero: [...zero], moves, off };
  }
  skAssign(week, name = "St Klause") {
    const plan = this.skPlan(week, name);
    if (!plan.sk) return { error: `Couldn't find exactly one player named "${name}" in the tournament.` };
    if (plan.done) return { error: "Already done. Undo it first." };
    this.setMeta(week, "sk", plan.sk);
    for (const mv of plan.moves) {
      this.setMeta(week, `skm:${mv.id}:${mv.seat}`, mv.from);
      this.run(`UPDATE t_matches SET ${mv.seat} = ?, ${mv.seat}_pts = 0, ${mv.seat}_start = NULL WHERE week = ? AND id = ?`, plan.sk, week, mv.id);
    }
    for (const id of plan.off) { this.setMeta(week, `skv:${id}`, "1"); this.run(`UPDATE t_matches SET void = 1 WHERE week = ? AND id = ?`, week, id); }
    // Their spots can't be handed to new players later: the matches are St Klause's now.
    const lagList = [...new Set([...plan.moves.map(m => m.from)])];
    for (const d of lagList) if (!this.meta(week)[`rep:${d}`]) this.setMeta(week, `rep:${d}`, "stklause");
    // Players who played nothing are out (their matches are St Klause's); those with one played stay in.
    for (const d of plan.zero) { this.setMeta(week, `skst:${d}`, "in"); this.run(`UPDATE t_players SET status = 'idle' WHERE week = ? AND device = ?`, week, d); }
    this.setMeta(week, "skDone", `${plan.moves.length}`);
    return { ok: true, moved: plan.moves.length, off: plan.off.length, players: plan.players };
  }
  skUndo(week) {
    const meta = this.meta(week);
    if (!meta.skDone) return { error: "Nothing to undo." };
    for (const [k, from] of Object.entries(meta)) {
      const mm = /^skm:(\d+):([ab])$/.exec(k);
      if (mm) { this.run(`UPDATE t_matches SET ${mm[2]} = ?, ${mm[2]}_pts = 1 WHERE week = ? AND id = ?`, from, week, Number(mm[1])); this.run(`DELETE FROM t_meta WHERE week = ? AND k = ?`, week, k); if (meta[`rep:${from}`] === "stklause") this.run(`DELETE FROM t_meta WHERE week = ? AND k = ?`, week, `rep:${from}`); }
      const vv = /^skv:(\d+)$/.exec(k);
      if (vv) { this.run(`UPDATE t_matches SET void = 0 WHERE week = ? AND id = ?`, week, Number(vv[1])); this.run(`DELETE FROM t_meta WHERE week = ? AND k = ?`, week, k); }
    }
    for (const [k, v] of Object.entries(meta)) { const z = /^skst:(.+)$/.exec(k); if (z) { this.run(`UPDATE t_players SET status = ? WHERE week = ? AND device = ?`, v, week, z[1]); this.run(`DELETE FROM t_meta WHERE week = ? AND k = ?`, week, k); } }
    for (const k of ["skDone", "sk"]) this.run(`DELETE FROM t_meta WHERE week = ? AND k = ?`, week, k);
    return { ok: true };
  }

  // ---- The owner's numbers (admin: Tournament tab) ---------------------------------
  // Read only: who's in the field, who has played, matches done, opt-outs, plays per day.
  adminStats(week) {
    if (!week || !this.weekOk(week)) return null;
    const people = this.players(week).filter(p => !p.bot);
    const humans = new Set(people.map(p => p.device));
    const ms = this.q(`SELECT * FROM t_matches WHERE week = ?`, week);
    const dayOf = at => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
    const plays = [];
    for (const m of ms) for (const s of ["a", "b"]) {
      if (!m[s] || m[`${s}_score`] == null || !humans.has(m[s])) continue;
      plays.push({ device: m[s], day: dayOf(m[`${s}_at`]), round: m.round, counts: !!m[`${s}_pts`] });
    }
    // Played a match of their own (free grids as a stand-in don't count).
    const played = new Set(plays.filter(x => x.counts).map(x => x.device));
    // Played 3 matches of their own in a round (a player who left keeps only the ones they played,
    // so "every match they still hold" would count them too: count the matches played instead).
    const allIn = round => people.filter(p => ms.filter(m => m.round === round && !m.void
      && ((m.a === p.device && m.a_pts && m.a_score != null) || (m.b === p.device && m.b_pts && m.b_score != null))).length >= 3).length;
    const meta = this.meta(week);
    const late = people.filter(p => meta[`late:${p.device}`]).length;
    // Out: no match by Wednesday, or taken out later (fewer than 2 Monday matches, the close-out, St Klause).
    const idle = people.filter(p => p.status === "idle");
    const removedLater = idle.filter(p => meta[`kick2:${p.device}`] || meta[`ffst:${p.device}`] || meta[`skst:${p.device}`]).length;
    const days = [...new Set(plays.map(x => x.day))].sort();
    return {
      week, number: this.number(week), dayNo: this.dayNo(week), drawn: ms.length > 0,
      field: people.length - late, late, idleLater: removedLater, stillIn: people.filter(p => p.status === "in").length,
      optedOut: people.filter(p => p.status === "out").length, idle: people.filter(p => p.status === "idle").length,
      playedAny: played.size, playedAll1: allIn(1), playedAll2: allIn(2),
      matches: ms.filter(m => !m.void).length, matchesDone: ms.filter(m => !m.void && m.a_score != null && m.b_score != null).length,
      round2Matches: ms.filter(m => !m.void && m.round === 2).length,
      plays: plays.filter(x => x.counts).length, freeGrids: plays.filter(x => !x.counts).length,
      // How far each player still in has got: matches played of their own (for points), by how many are left.
      progress: (() => {
        const mine = dev => ms.filter(m => !m.void && ((m.a === dev && m.a_pts) || (m.b === dev && m.b_pts)));
        const list = people.filter(p => p.status === "in").map(p => { const own = mine(p.device); return { device: p.device, total: own.length, played: own.filter(m => (m.a === p.device ? m.a_score : m.b_score) != null).length }; }).filter(x => x.total);
        const names = this.names(list.map(x => x.device), week), groups = {};
        for (const x of list) (groups[`${x.played}/${x.total}`] ||= { played: x.played, total: x.total, names: [] }).names.push(names[x.device].name);
        return Object.values(groups).map(g => ({ ...g, names: g.names.sort((u, v) => u.localeCompare(v)) })).sort((u, v) => (u.total - u.played) - (v.total - v.played) || v.total - u.total);
      })(),
      perDay: days.map(day => { const own = plays.filter(x => x.day === day && x.counts); return { day, plays: own.length, free: plays.filter(x => x.day === day && !x.counts).length, players: new Set(own.map(x => x.device)).size }; })
    };
  }

  // ---- What a player does ----------------------------------------------------------
  start(week, id, device) {
    if (!this.weekOk(week)) return { error: "No tournament this week." };
    const m = this.match(week, id), s = m && !m.void && this.seatOf(m, device);
    if (!s) return { error: "That isn't your match." };
    if (m[`${s}_start`]) return { ok: true, startedAt: m[`${s}_start`] };
    const at = this.now();
    this.run(`UPDATE t_matches SET ${s}_start = ? WHERE week = ? AND id = ?`, at, week, id);
    return { ok: true, startedAt: at };
  }
  score(week, id, device, grids) {
    if (!this.weekOk(week)) return { error: "No tournament this week." };
    if (this.dayNo(week) >= 7) return { error: "This tournament is over." };
    const m = this.match(week, id), s = m && !m.void && this.seatOf(m, device);
    if (!s) return { error: "That isn't your match." };
    if (m[`${s}_score`] != null) return { ok: true, already: true };
    const mm = this.meta(week);
    if (mm[`ff:${id}:${s}`] || mm[`ff:${id}:${this.other(s)}`]) return { error: "This match is already decided." };
    if (m.round === 1 && this.dayNo(week) >= 4) return { error: "Monday's round is over." };
    if (!Array.isArray(grids) || grids.length !== CAPS.length || !grids.every((n, i) => Number.isInteger(n) && n >= 1 && n <= CAPS[i] + PENALTY)) return { error: "Bad score." };
    const total = grids.reduce((x, y) => x + y, 0);
    this.run(`UPDATE t_matches SET ${s}_score = ?, ${s}_grids = ?, ${s}_at = ?, ${s}_start = COALESCE(${s}_start, ?) WHERE week = ? AND id = ?`,
      total, grids.join(","), this.now(), this.now(), week, id);
    this.fill(week); // a first match played: they can stand in now
    return { ok: true };
  }
  optOut(week, device) {
    const p = this.player(week, device);
    if (!p) return { error: "You're not in this tournament." };
    if (p.status === "out") return { ok: true };
    this.run(`UPDATE t_players SET status = 'out' WHERE week = ? AND device = ?`, week, device);
    this.remove(week, device);
    return { ok: true };
  }
  // Test site: someone not in the field joins anyway, with 3 matches now.
  join(week, device) {
    if (!this.test || !this.weekOk(week)) return { error: "Not here." };
    if (this.dayNo(week) < 0 || this.dayNo(week) >= 7) return { error: "The tournament isn't on right now." };
    this.step(week);
    const p = this.player(week, device);
    if (p && p.status === "in") return { ok: true };
    this.run(`INSERT INTO t_players (week, device, status) VALUES (?, ?, 'in') ON CONFLICT(week, device) DO UPDATE SET status = 'in'`, week, device);
    const round = this.dayNo(week) >= 4 ? 2 : 1;
    const others = this.shuffle(this.players(week).filter(x => x.status === "in" && x.device !== device)).slice(0, 3);
    for (const o of others) this.addMatch(week, round, device, o.device);
    return { ok: true };
  }
  // Test site: a practice tournament against bots, whose days can be skipped.
  lab(device, action) {
    if (!this.test) return { error: "Not here." };
    const week = `lab-${device}`;
    if (action === "new") {
      for (const t of ["t_players", "t_matches", "t_meta", "t_winners"]) this.run(`DELETE FROM ${t} WHERE week = ?`, week);
      this.run(`INSERT INTO t_players (week, device) VALUES (?, ?)`, week, device);
      this.addBots(week, TEST_FIELD);
      this.setMeta(week, "day", 0);
    } else if (action === "next") {
      if (!this.player(week, device)) return { error: "Start one first." };
      this.setMeta(week, "day", Math.min(7, this.dayNo(week) + 1));
    } else return { error: "Bad request." };
    return { ok: true, week };
  }
}
