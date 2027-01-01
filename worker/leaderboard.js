// worker/leaderboard.js: today's global leaderboard for the Daily.
//
// No accounts. Each browser makes up a random device id (kept in its own
// storage) and sends its first finish of the day: the guesses per grid and
// the time. A name is optional; without one the score shows without a name.
// Everything lives in one Durable Object with its own small SQLite database
// (created by the deploy itself: see "migrations" in wrangler.jsonc).
//
// The game runs in the browser, so a determined player could send a made-up
// score. The checks here keep that honest-ish: scores must add up, times
// must be humanly possible, one score per device per day (the first one),
// and only so many new scores per network address per day.

import { ROTATION_FROM, TOURNEY_WEEKS, rotationOf } from "./events.js";
import { DurableObject } from "cloudflare:workers";
import { makeVapid, endpointOk, sendPush } from "./push.js";
import { Tourney } from "./tourney.js";
import { LabChat, labChatApi } from "./lab-chat.js";
import { REMIND_PAUSE_AFTER, emailOk, tzOk, remindDue, remindFirst, sendEmail, confirmEmail, reminderEmail, remindPage } from "./reminders.js";

const MAX_PER_IP_PER_DAY = 8;
const SAME_NETWORK_GAP_MS = 30 * 60 * 1000;
// Networks that skip the "another browser on this network within 30 minutes"
// rule (the network column on the admin page: its first 6 characters).
const EXEMPT_NETS = ["697daa"];
const netExempt = tag => EXEMPT_NETS.some(n => String(tag || "").startsWith(n));
const TOP = 20;
const SPECIAL_DAYS = { "2026-12-25": 3, "2027-01-01": 1 }; // the specials (Christmas, New Year's), with how many grids count
const MIN_MS_PER_GRID = 4000; // nobody reads 16 words, guesses and confirms in under 4s
const MAX_MS = 6 * 60 * 60 * 1000;

// Today in US Eastern time, like the game.
export function easternDate(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// A new player's first day, step by step (Evaluation). A later step always counts the ones before it,
// so one that never arrived (a lost connection, a reload during the tutorial) doesn't leave a hole.
// The first minute (welcome, tap, guess) is only known from Dec 27, 2026 on: "timed" is how many
// players it was recorded for, and those three count only them.
const FIRST_STEPS = ["timed", "welcome", "tap", "guess", "tutDone", "tutSkip", "g1", "g2", "finished"];
function firstSteps(has, done) {
  const finished = !!done, g2 = finished || has("solved-grid-2"), g1 = g2 || has("solved-grid-1");
  const own = g1 || has("own-guess"); // (their own guess on the day's puzzle: the tutorial is behind them)
  const tutSkip = !has("tutorial-done") && has("tutorial-skip"), tutDone = has("tutorial-done") || (own && !tutSkip);
  const timed = has("first-open"), guess = own || tutDone || has("first-guess"), tap = guess || has("first-tap"), welcome = tap || tutSkip || has("first-start");
  return { timed, welcome: timed && welcome, tap: timed && tap, guess: timed && guess, tutDone, tutSkip, g1, g2, finished };
}

// Inside each tutorial, step by step (Evaluation): [what, key], a heading (no key), or [what, key, "opt"]
// for something they can do but don't have to. "at" is where the day's own grids begin.
const gameSteps = (at, more = []) => [["Tapped a word", `${at}-tap`], ["Picked a word (tapped it twice)", `${at}-pick`], ["Pressed Guess", `${at}-guess`], ...more, ["Solved it", `${at}-solved`]];
const crossStep = at => ["Crossed a word out", `${at}-cross`, "opt"];
const dayGrids = [["Grid 2"], ["Made a guess", "g2-guess"], ["Solved it", "g2-solved"], ["Grid 3"], ["Made a guess", "g3-guess"], ["Solved it: finished the day", "g3-solved"]];
const oldSteps = [["Welcome card"], ["Opened the game", "on"], ["Watched the example", "demo", "opt"], ["Tapped Let's go", "start"],
  ["Grid 1, with the tips"], ...gameSteps("g1", [crossStep("g1"), ["Guessed again (or already had it)", "g1-again"]]), ...dayGrids];
const TUT_PATHS = {
  solve: [["Welcome card"], ["Opened the game", "on"], ["Tapped Get started", "start"],
    ["The explanation (Next, 5 times)"], ["“We'll start in the middle”", "t1-next1"], ["“Use it to find the secret word”", "t1-next2"], ["“Green: right spot”", "t1-next3"], ["“Yellow: wrong spot”", "t1-next4"], ["“Gray: not in the word”", "t1-next5"],
    ["Practice game 1 (half played)"], ...gameSteps("t1"),
    ["Practice game 2 (with help)"], ["Started it", "t2-start"], ...gameSteps("t2", [crossStep("t2")]),
    ["Practice game 3 (on their own)"], ["Started it", "t3-start"], ...gameSteps("t3", [crossStep("t3")]),
    ["Today's grid 1"], ["Got to it (tutorial finished or skipped)", "day"], ["Made a guess", "g1-guess"], crossStep("g1"), ["Solved it", "g1-solved"], ...dayGrids],
  old: oldSteps, easy: oldSteps,
  card: oldSteps.filter(x => x[1] !== "demo").map(x => (x[1] === "start" ? ["Tapped Play", "start"] : x)),
  direct: [["Grid 1, with the tips"], ["Opened the game", "on"], ...oldSteps.slice(oldSteps.findIndex(x => x[1] === "g1-tap"))]
};
const TUT_SKIPS = {
  solve: [["On the welcome card", ["hello"]], ["During practice game 1", ["part1"]], ["After practice game 1", ["after1"]], ["During practice game 2", ["part2"]], ["After practice game 2", ["after2"]], ["During practice game 3", ["part3", "after3"]]],
  old: [["Before picking a word", ["pick"]], ["With a word picked", ["guess"]], ["After the first guess", ["wait", "cross"]], ["Later in grid 1", ["free"]]]
};
TUT_PATHS.four = TUT_PATHS.card; // (the same steps, another card)
TUT_SKIPS.four = TUT_SKIPS.card = TUT_SKIPS.easy = TUT_SKIPS.direct = TUT_SKIPS.old;
// Which of its steps one player reached (a later step counts the ones before it; the day's grids
// count Tutorial 2's only if it wasn't skipped), and the last one they got to.
function tutSteps(kind, names, r) {
  const has = new Set(names), path = TUT_PATHS[kind].filter(x => x[1]), main = path.filter(x => !x[2]).map(x => x[1]);
  if (r.solved_grid_1) has.add("g1-solved");
  if (r.solved_grid_2) has.add("g2-solved");
  if (r.finished) has.add("g3-solved");
  if (r.own_guess) has.add("g1-guess");
  const day = main.indexOf("day"), skipped = names.some(n => n.startsWith("skip-"));
  if (day >= 0 && (r.tutorial_done || skipped || main.slice(day).some(k => has.has(k)))) has.add("day");
  let on = false;
  for (let i = main.length - 1; i >= 0; i--) {
    if (i === day - 1 && skipped) on = false;
    on = on || has.has(main[i]);
    if (on) has.add(main[i]);
  }
  return { has, last: main.findLast(k => has.has(k)) };
}

// The Sunday that starts the Speed week a day falls in.
// The weekly event's week: Sunday to Saturday at first (Speed); Sunday Dec 6 on its own (no event)
// then Monday to Sunday from Dec 7 (Survival). Same as the game.
export function easternWeekOf(day) {
  const d = new Date(`${day}T12:00:00Z`);
  if (day >= "2026-12-07") d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  else if (day === "2026-12-06") return "2026-12-06";
  else d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}
// Sunday of the week, in US Eastern time (Speed runs Sunday to Saturday).
export function easternWeek(offsetWeeks = 0) {
  return easternWeekOf(easternDate(offsetWeeks * 7));
}
const SPEED_GRIDS = 10;
const SURVIVAL_FROM = "2026-12-07";
const SURVIVAL_GRIDS = 25;
// From CLIMB_FROM the weekly is Climb: 8 growing grids (2 to 30 words), no clock; fewest total guesses wins.
const CLIMB_FROM = "2026-12-21";
const isClimbWeek = week => week >= CLIMB_FROM && (week < ROTATION_FROM || rotationOf(week) === "climb");
// Negative: a practice grid and 3 that count, picking words without giving the secret away; most picks wins.
const isNegWeek = week => rotationOf(week) === "neg";
const NEG_MOST = 3 * 16;
const CLIMB_SIZES = [2, 6, 10, 14, 18, 22, 26, 30];
const BADGES = [0, 1, 2, 5, 10, 20, 30, 50, 75, 100, 1005, 1010, 1020, 1030, 1050, 1075, 1100, 1200, 1365, 2001, 2101, 2102, 2103, 2104, 2105, 2106, 2107, 2108, 2109, ...Object.values(TOURNEY_WEEKS).map(n => 3000 + n)]; // 1000 + n: days played; 2001: Lucky; 2101-2109: skill; 3000 + n: won Tournament #n
const TRANSFER_MS = 15 * 60 * 1000;
const SPEED_MAX_MS = 3 * 60 * 1000 + 15000; // the 3 minutes, plus a little slack

// ---- Names: short, plain, and nothing rude ---------------------------------
// Matched anywhere in the name (no innocent word contains these)...
const ANYWHERE = [
  "fuck", "fuk", "fck", "shit", "cunt", "bitch", "nigg", "niga", "fagot", "fagg", "whore", "slut", "porn", "dildo",
  "blowjob", "handjob", "asshole", "pussy", "penis", "vagina", "retard", "kike", "wetback", "tranny", "hitler",
  "molest", "pedo", "jizz", "orgasm", "fellat", "wank", "twat", "killyourself", "bollock", "sexy"
];
// ...and these only as a whole word (they hide inside ordinary names:
// Marseille, Analise, Cumberland, Dickens, Hancock, Scunthorpe).
const WHOLE = [
  "sex", "sexy", "cum", "tit", "tits", "boob", "boobs", "dick", "cock", "fag", "spic", "chink", "gook", "dyke", "nazi",
  "rape", "kys", "nonce", "coon", "paki", "beaner", "anal", "horny", "milf", "nude", "naked", "clit", "shag", "arse",
  "ass", "bastard", "kkk", "isis", "hoe", "thot", "nig"
];
const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b", "@": "a", "$": "s", "!": "i", "|": "i" };
const unleet = text => text.toLowerCase().replace(/[0-9@$!|]/g, c => LEET[c] || c);
const squash = text => unleet(text).replace(/[^a-z]/g, "").replace(/(.)\1+/g, "$1");
const SQ_ANYWHERE = ANYWHERE.map(squash);
const SQ_WHOLE = new Set(WHOLE.map(squash));
export function cleanName(raw) {
  const name = String(raw || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!name) return { name: "" };
  if (name.length > 16) return { error: "Keep it to 16 characters." };
  if (!/^[\p{L}\p{N} ._'-]+$/u.test(name)) return { error: "Letters, numbers and spaces only." };
  if (/https?|www|\.(com|net|org|io|gg)\b/i.test(name)) return { error: "No links, please." };
  const flat = squash(name);
  const words = unleet(name).split(/[^a-z]+/).filter(Boolean).map(w => w.replace(/(.)\1+/g, "$1"));
  const rude = SQ_ANYWHERE.some(w => flat.includes(w)) || words.some(w => SQ_WHOLE.has(w)) || SQ_WHOLE.has(flat);
  return rude ? { error: "Please pick a different name." } : { name };
}

// ---- The board --------------------------------------------------------------
export class Leaderboard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // One-time clean-ups, each run once: Dec 6's grids changed to all Winter,
    // so that day's early scores are cleared.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`);
    if (!this.sql.exec(`SELECT 1 FROM meta WHERE k = 'reset-2026-12-06'`).toArray().length) {
      try { this.sql.exec(`DELETE FROM scores WHERE day = '2026-12-06'`); } catch (e) { /* no scores table yet */ }
      this.sql.exec(`INSERT INTO meta (k, v) VALUES ('reset-2026-12-06', '1')`);
    }
    // First-day players over a limit now rank: fix up Dec 6's scores sent before that.
    if (!this.sql.exec(`SELECT 1 FROM meta WHERE k = 'rerank-firstday-2026-12-06'`).toArray().length) {
      try {
        const rows = this.sql.exec(`SELECT s.device, s.ip, s.at, s.grids FROM scores s JOIN people p ON p.device = s.device
          WHERE s.day = '2026-12-06' AND s.ranked = 0 AND p.first_day = '2026-12-06'`).toArray();
        for (const r of rows) {
          const soon = this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE day = '2026-12-06' AND ip = ? AND device != ? AND at < ? AND at > ?`,
            r.ip, r.device, r.at, r.at - SAME_NETWORK_GAP_MS).one().n;
          if (!soon) this.sql.exec(`UPDATE scores SET ranked = 1 WHERE day = '2026-12-06' AND device = ?`, r.device);
        }
      } catch (e) { /* tables not there yet */ }
      this.sql.exec(`INSERT INTO meta (k, v) VALUES ('rerank-firstday-2026-12-06', '1')`);
    }
    // Dec 7: scores from an exempt network held back by the 30-minute rule now rank
    // (unless a grid went over its limit after the player's first 3 days).
    if (!this.sql.exec(`SELECT 1 FROM meta WHERE k = 'exempt-nets-2026-12-07'`).toArray().length) {
      try {
        const rows = this.sql.exec(`SELECT device, ip, grids FROM scores WHERE day = '2026-12-07' AND ranked = 0`).toArray();
        for (const r of rows) {
          if (!netExempt(r.ip)) continue;
          const early = this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE device = ? AND day < '2026-12-07'`, r.device).one().n < 3;
          if (lostGrid("2026-12-07", r.grids.split(",").map(Number)) && !early) continue;
          this.sql.exec(`UPDATE scores SET ranked = 1 WHERE day = '2026-12-07' AND device = ?`, r.device);
        }
      } catch (e) { /* tables not there yet */ }
      this.sql.exec(`INSERT INTO meta (k, v) VALUES ('exempt-nets-2026-12-07', '1')`);
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS scores (
      day TEXT NOT NULL, device TEXT NOT NULL, guesses INTEGER NOT NULL, time_ms INTEGER NOT NULL,
      grids TEXT NOT NULL, ip TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (day, device))`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS scores_rank ON scores (day, guesses, time_ms)`);
    // ranked = 0: saved (the player sees it) but kept off the public board.
    try { this.sql.exec(`ALTER TABLE scores ADD COLUMN ranked INTEGER NOT NULL DEFAULT 1`); } catch (e) { /* already there */ }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS names (device TEXT PRIMARY KEY, name TEXT NOT NULL)`);
    // The achievement badge a player shows next to their name (0: none).
    try { this.sql.exec(`ALTER TABLE names ADD COLUMN badge INTEGER NOT NULL DEFAULT 0`); } catch (e) { /* already there */ }
    // For the owner's stats: who came each day (and pressed Play), and the day
    // each browser was first seen. Anonymous: the same random browser id as the board.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS visits (day TEXT NOT NULL, device TEXT NOT NULL, played INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY (day, device))`);
    try { this.sql.exec(`ALTER TABLE visits ADD COLUMN ad TEXT NOT NULL DEFAULT ''`); } catch (e) { /* already there */ }
    // Moving progress between browsers: a short code holds one browser's saved
    // games for 15 minutes, and is gone once used.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS transfers (code TEXT PRIMARY KEY, data TEXT NOT NULL, ip TEXT NOT NULL, at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS people (device TEXT PRIMARY KEY, first_day TEXT NOT NULL, first_at INTEGER NOT NULL)`);
    // The smaller moments (opened the leaderboard, a setting changed...), kept
    // here instead of on GoatCounter: one row per browser, event and day.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (day TEXT NOT NULL, name TEXT NOT NULL, device TEXT NOT NULL, PRIMARY KEY (day, name, device))`);
    // Everyone with a score before this table existed counts from their first score.
    // (Once: it reads every score, and the object starts up many times a day.)
    if (!this.sql.exec(`SELECT 1 FROM meta WHERE k = 'people-backfill'`).toArray().length) {
      this.sql.exec(`INSERT OR IGNORE INTO people (device, first_day, first_at) SELECT device, MIN(day), MIN(at) FROM scores GROUP BY device`);
      this.sql.exec(`INSERT INTO meta (k, v) VALUES ('people-backfill', '1')`);
    }
    // Indexes so a player's own rows, a network's scores today, a day's new
    // players and one event's rows are found directly, not by reading everything.
    this.sql.exec(`CREATE INDEX IF NOT EXISTS scores_device ON scores (device, day)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS scores_ip ON scores (day, ip)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS people_first ON people (first_day)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS events_name ON events (name, day)`);
    this.bc = null; // today's leaderboard, kept in memory (see board())
    // Speed: one run per device per week; most grids solved, then fewest guesses.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS speed (
      week TEXT NOT NULL, device TEXT NOT NULL, solved INTEGER NOT NULL, guesses INTEGER NOT NULL, time_ms INTEGER NOT NULL,
      ip TEXT NOT NULL, at INTEGER NOT NULL, ranked INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (week, device))`);
    // Week #1 was first keyed by its Monday; the week now starts on Sunday.
    this.sql.exec(`UPDATE OR IGNORE speed SET week = '2026-11-29' WHERE week = '2026-11-30'`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS speed_ip ON speed (week, ip)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS specials (
      day TEXT NOT NULL, device TEXT NOT NULL, points INTEGER NOT NULL, grids TEXT NOT NULL,
      ip TEXT NOT NULL, at INTEGER NOT NULL, ranked INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (day, device))`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS specials_rank ON specials (day, ranked, points, at)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS specials_ip ON specials (day, ip)`);
  }

  // The test lab's feedback chat (worker/lab-chat.js).
  labChat() { return this.lc || (this.lc = new LabChat(this.sql)); }
  labChatAdd(who, text, ctx) { return this.labChat().add(who, text, ctx); }
  labChatList(after, claude) { return this.labChat().list(after, claude); }
  labChatCtx(id) { return this.labChat().ctx(id); }

  // A special: one run per device, its grids, ranked on points
  // alone (fewer is better); equal scores share a place.
  submitSpecial({ day, device, grids }, ip, testSite = false) {
    const count = SPECIAL_DAYS[day] || (testSite ? 3 : 0);
    if (!count) return { error: "No special that day." };
    if (day !== easternDate() && day !== easternDate(-1)) return { error: "That day isn't open." };
    if (!Array.isArray(grids) || grids.length !== count || !grids.every(n => Number.isInteger(n) && n >= 1 && n <= (count === 1 ? 40 : 20))) return { error: "Bad score." };
    const have = this.sql.exec(`SELECT 1 FROM specials WHERE day = ? AND device = ?`, day, device).toArray();
    if (have.length) return { ok: true, already: true };
    const fromIp = this.sql.exec(`SELECT COUNT(*) AS n FROM specials WHERE day = ? AND ip = ?`, day, ip).one().n;
    if (fromIp >= MAX_PER_IP_PER_DAY) return { error: "Too many scores from here today." };
    const soon = netExempt(ip) ? 0 : this.sql.exec(`SELECT COUNT(*) AS n FROM specials WHERE day = ? AND ip = ? AND device != ? AND at > ?`,
      day, ip, device, Date.now() - SAME_NETWORK_GAP_MS).one().n;
    this.sql.exec(`INSERT INTO specials (day, device, points, grids, ip, at, ranked) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      day, device, grids.reduce((a, b) => a + b, 0), grids.join(","), ip, Date.now(), soon ? 0 : 1);
    return { ok: true };
  }

  specialBoard(day, device) {
    const rows = this.sql.exec(`SELECT s.device, s.points, n.name, n.badge FROM specials s
      LEFT JOIN names n ON n.device = s.device WHERE s.day = ? AND s.ranked = 1 ORDER BY s.points, s.at LIMIT ?`, day, TOP).toArray();
    const strip = (r, rank) => ({ rank, name: r.name || "", badge: r.badge || 0, guesses: r.points, me: r.device === device });
    const top = rows.map(r => strip(r, rows.findIndex(x => x.points === r.points) + 1));
    let me = top.find(r => r.me) || null;
    if (!me && device) {
      const mine = this.sql.exec(`SELECT s.device, s.points, n.name, n.badge FROM specials s
        LEFT JOIN names n ON n.device = s.device WHERE s.day = ? AND s.device = ?`, day, device).toArray()[0];
      if (mine) me = strip(mine, this.sql.exec(`SELECT COUNT(*) AS n FROM specials WHERE day = ? AND ranked = 1 AND points < ?`, day, mine.points).one().n + 1);
    }
    const name = device ? this.sql.exec(`SELECT name FROM names WHERE device = ?`, device).toArray()[0]?.name || "" : "";
    return { day, top, me, name };
  }

  submitSpeed({ week, device, solved, guesses, timeMs }, ip, testSite = false) {
    if (week !== easternWeek() && week !== easternWeek(-1)) return { error: "That week isn't open." };
    // From SURVIVAL_FROM the weekly is Survival: up to 25 grids, 3 guesses each, 3 lives, no clock.
    const climb = isClimbWeek(week);
    const neg = isNegWeek(week); // (solved and guesses are both its picks)
    const surv = !climb && !neg && (week >= SURVIVAL_FROM || testSite), grids = neg ? NEG_MOST : climb ? CLIMB_SIZES.length : surv ? SURVIVAL_GRIDS : SPEED_GRIDS;
    if (!Number.isInteger(solved) || solved < 0 || solved > grids || (climb && solved !== grids) || (neg && (solved < 3 || guesses !== solved))) return { error: "Bad score." };
    const most = neg ? NEG_MOST : climb ? CLIMB_SIZES.slice(1).reduce((a, b) => a + b, 0) : surv ? SURVIVAL_GRIDS * 3 : SPEED_GRIDS * 16;
    // (Climb's first grid is a warm-up and isn't counted.)
    if (!Number.isInteger(guesses) || guesses < solved - (climb ? 1 : 0) || guesses > most) return { error: "Bad score." };
    if (!Number.isInteger(timeMs) || timeMs < solved * (neg ? 400 : 3000) || timeMs > (surv || climb || neg ? 2 * 60 * 60 * 1000 : SPEED_MAX_MS)) return { error: "Bad time." };
    const have = this.sql.exec(`SELECT 1 FROM speed WHERE week = ? AND device = ?`, week, device).toArray();
    if (have.length) return { ok: true, already: true };
    const fromIp = this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ip = ?`, week, ip).one().n;
    if (fromIp >= MAX_PER_IP_PER_DAY) return { error: "Too many scores from here this week." };
    const soon = netExempt(ip) ? 0 : this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ip = ? AND device != ? AND at > ?`,
      week, ip, device, Date.now() - SAME_NETWORK_GAP_MS).one().n;
    this.sql.exec(`INSERT INTO speed (week, device, solved, guesses, time_ms, ip, at, ranked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      week, device, solved, guesses, timeMs, ip, Date.now(), soon ? 0 : 1);
    this.sql.exec(`DELETE FROM speed WHERE week < ?`, easternWeek(-8));
    return { ok: true };
  }

  speedBoard(week, device, testSite = false) {
    // Survival: ranked on grids survived alone; equal scores share a place.
    // Climb: ranked on total guesses alone (fewer is better); equal scores share a place.
    // Negative: ranked on picks alone (more is better), so it's ordered like Survival.
    const climb = isClimbWeek(week);
    const surv = !climb && (week >= SURVIVAL_FROM || testSite);
    const order = climb ? `s.guesses, s.at` : surv ? `s.solved DESC, s.at` : `s.solved DESC, s.guesses, s.time_ms, s.at`;
    const rows = this.sql.exec(`SELECT s.device, s.solved, s.guesses, s.time_ms AS timeMs, n.name, n.badge FROM speed s
      LEFT JOIN names n ON n.device = s.device WHERE s.week = ? AND s.ranked = 1 ORDER BY ${order} LIMIT ?`, week, TOP).toArray();
    const total = this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ranked = 1`, week).one().n;
    const strip = (r, rank) => ({ rank, name: r.name || "", badge: r.badge || 0, solved: r.solved, guesses: r.guesses, timeMs: r.timeMs, me: r.device === device });
    const top = rows.map((r, i) => strip(r, climb ? rows.findIndex(x => x.guesses === r.guesses) + 1 : surv ? rows.findIndex(x => x.solved === r.solved) + 1 : i + 1));
    let me = top.find(r => r.me) || null;
    if (!me && device) {
      const mine = this.sql.exec(`SELECT s.device, s.solved, s.guesses, s.time_ms AS timeMs, s.at, n.name, n.badge FROM speed s
        LEFT JOIN names n ON n.device = s.device WHERE s.week = ? AND s.device = ?`, week, device).toArray()[0];
      if (mine) {
        const ahead = climb ? this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ranked = 1 AND guesses < ?`, week, mine.guesses).one().n
          : surv ? this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ranked = 1 AND solved > ?`, week, mine.solved).one().n
          : this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ranked = 1 AND (solved > ? OR (solved = ? AND (guesses < ? OR (guesses = ? AND (time_ms < ? OR (time_ms = ? AND at < ?))))))`,
          week, mine.solved, mine.solved, mine.guesses, mine.guesses, mine.timeMs, mine.timeMs, mine.at).one().n;
        me = strip(mine, ahead + 1);
      }
    }
    const nameRow = device ? this.sql.exec(`SELECT name FROM names WHERE device = ?`, device).toArray()[0] : null;
    return { week, total, top, me, name: nameRow?.name || "" };
  }

  submit({ day, device, grids, timeMs, untimed, easy }, ip) {
    // Timer turned off in Settings: no time kept, and never on the board
    // (the player still sees where they'd be, by guesses).
    untimed = untimed === true;
    if (untimed) timeMs = 0;
    // A grid over its guess limit was lost: kept for the stats, never ranked. So is an easy first
    // day (grid 1's feedback on all three grids): not on the board or in the day's average.
    if (day !== easternDate() && day !== easternDate(-1)) return { error: "That day isn't open." };
    if (!Array.isArray(grids) || grids.length !== 3 || !grids.every(n => Number.isInteger(n) && n >= 1 && n <= 16)) return { error: "Bad score." };
    if (!untimed && (!Number.isInteger(timeMs) || timeMs < MIN_MS_PER_GRID * 3 || timeMs > MAX_MS)) return { error: "Bad time." };
    const have = this.sql.exec(`SELECT 1 FROM scores WHERE day = ? AND device = ?`, day, device).toArray();
    if (have.length) return { ok: true, already: true };
    const fromIp = this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE day = ? AND ip = ?`, day, ip).one().n;
    if (fromIp >= MAX_PER_IP_PER_DAY) return { error: "Too many scores from here today." };
    const guesses = grids.reduce((a, b) => a + b, 0);
    // A new browser on a network that sent a score in the last 30 minutes:
    // that's how a replay with the answers already known looks, so it doesn't
    // rank. (People sharing a home's network who play at other times do.)
    const soon = netExempt(ip) ? 0 : this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE day = ? AND ip = ? AND device != ? AND at > ?`,
      day, ip, device, Date.now() - SAME_NETWORK_GAP_MS).one().n;
    // A player's first days play on past the guess limits (the game lets
    // them), so over-limit grids still rank then.
    // (now a player's first 3 days played)
    const newToday = this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE device = ? AND day < ?`, device, day).one().n < 3;
    this.sql.exec(`INSERT INTO scores (day, device, guesses, time_ms, grids, ip, at, ranked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      day, device, guesses, timeMs, grids.join(","), ip, Date.now(), untimed || soon || easy === true || (lostGrid(day, grids) && !newToday) ? 0 : 1);
    if (this.bc?.day === day) this.boardAdd(this.sql.exec(`SELECT s.device, s.guesses, s.time_ms AS timeMs, s.grids, s.at, s.ranked, n.name, n.badge FROM scores s
      LEFT JOIN names n ON n.device = s.device WHERE s.day = ? AND s.device = ?`, day, device).toArray()[0]);
    // Old days go after a while; the board is about today.
    this.sql.exec(`DELETE FROM scores WHERE day < ?`, easternDate(-400)); // kept for the admin stats
    this.sql.exec(`INSERT OR IGNORE INTO people (device, first_day, first_at) VALUES (?, ?, ?)`, device, day, Date.now());
    return { ok: true };
  }

  // ---- Daily email reminders (see reminders.js) ----
  remindTable() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS reminders (email TEXT PRIMARY KEY, device TEXT NOT NULL, tz TEXT NOT NULL, site TEXT NOT NULL,
      status TEXT NOT NULL, token TEXT NOT NULL, ip TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, confirmed_at INTEGER,
      last_sent TEXT NOT NULL DEFAULT '', last_sent_at INTEGER NOT NULL DEFAULT 0, misses INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0)`);
  }
  async remindSignup({ device, email, tz }, site, ip) {
    this.remindTable();
    email = String(email || "").trim().toLowerCase();
    if (!emailOk(email)) return { error: "That doesn't look like an email address." };
    if (!tzOk(tz)) tz = "America/New_York";
    if (this.sql.exec(`SELECT COUNT(*) AS n FROM reminders WHERE ip = ? AND created_at > ?`, ip, Date.now() - 3600000).one().n >= 5) return { error: "Too many tries. Try again later." };
    const have = this.sql.exec(`SELECT status FROM reminders WHERE email = ?`, email).toArray()[0];
    if (have?.status === "active") {
      this.sql.exec(`UPDATE reminders SET device = ?, tz = ?, misses = 0 WHERE email = ?`, device, tz, email);
      return { ok: true, already: true };
    }
    const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
    this.sql.exec(`INSERT INTO reminders (email, device, tz, site, status, token, ip, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET device = excluded.device, tz = excluded.tz, site = excluded.site, status = 'pending', token = excluded.token, ip = excluded.ip, created_at = excluded.created_at, misses = 0`,
      email, device, tz, site, token, ip, Date.now());
    const res = await sendEmail(this.env, { to: email, ...confirmEmail(site, token) });
    if (res.error) { console.log("confirm email failed:", res.error); return { error: "Couldn't send the email right now. Try again later." }; }
    return { ok: true };
  }
  remindSet(token, status) {
    this.remindTable();
    if (!/^[a-z0-9]{24}$/.test(token || "")) return null;
    const row = this.sql.exec(`SELECT email, site, status, tz FROM reminders WHERE token = ?`, token).toArray()[0];
    if (!row) return null;
    if (status === "active") {
      this.sql.exec(`UPDATE reminders SET status = 'active', confirmed_at = ?, misses = 0, last_sent = ? WHERE token = ?`, Date.now(), remindFirst(row.tz, easternDate()), token);
    }
    else this.sql.exec(`UPDATE reminders SET status = ? WHERE token = ?`, status, token);
    return { site: row.site };
  }
  // ---- Phone notifications (Web Push, see push.js) ----
  async pushVapid() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`);
    let row = this.sql.exec(`SELECT v FROM meta WHERE k = 'vapid'`).toArray()[0];
    if (!row) {
      this.sql.exec(`INSERT OR IGNORE INTO meta (k, v) VALUES ('vapid', ?)`, JSON.stringify(await makeVapid()));
      row = this.sql.exec(`SELECT v FROM meta WHERE k = 'vapid'`).one();
    }
    return JSON.parse(row.v);
  }
  async pushKey() { return { key: (await this.pushVapid()).pub }; }
  pushTable() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pushes (endpoint TEXT PRIMARY KEY, device TEXT NOT NULL, tz TEXT NOT NULL, status TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, last_sent TEXT NOT NULL DEFAULT '', last_sent_at INTEGER NOT NULL DEFAULT 0,
      misses INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0)`);
  }
  pushSubscribe({ device, endpoint, tz }, ip) {
    this.pushTable();
    if (!endpointOk(endpoint)) return { error: "This browser's notifications aren't supported." };
    if (!tzOk(tz)) tz = "America/New_York";
    const have = this.sql.exec(`SELECT status FROM pushes WHERE endpoint = ?`, endpoint).toArray()[0];
    // The push service said this one is gone: the phone makes a new one (the
    // error is for older pages, which can't).
    if (have?.status === "gone") return { gone: true, error: "Notifications on this phone expired. Turn them off and on again in Settings." };
    // Known already (the page checks in once a day): this browser's device id
    // and time zone now, and back on if it was paused.
    if (have) {
      this.sql.exec(`UPDATE pushes SET device = ?, tz = ?, status = 'active', misses = 0 WHERE endpoint = ?`, device, tz, endpoint);
      return { ok: true };
    }
    if (this.sql.exec(`SELECT COUNT(*) AS n FROM pushes WHERE ip = ? AND created_at > ?`, ip, Date.now() - 3600000).one().n >= 10) return { error: "Too many tries. Try again later." };
    this.sql.exec(`INSERT INTO pushes (endpoint, device, tz, status, ip, created_at, last_sent) VALUES (?, ?, ?, 'active', ?, ?, ?)`,
      endpoint, device, tz, ip, Date.now(), remindFirst(tz, easternDate()));
    return { ok: true };
  }
  // Settings, "Send a test notification": one push right now, to a phone that has notifications on.
  async pushTest({ device, endpoint }) {
    this.pushTable();
    const row = this.sql.exec(`SELECT endpoint FROM pushes WHERE endpoint = ? AND device = ?`, String(endpoint || ""), device).toArray()[0];
    if (!row) return { error: "Turn on notifications first." };
    this.pushTests = this.pushTests || new Map(); // one a minute per phone
    if (Date.now() - (this.pushTests.get(row.endpoint) || 0) < 60000) return { error: "Just sent one. Give it a minute." };
    if (this.pushTests.size > 500) this.pushTests.clear();
    this.pushTests.set(row.endpoint, Date.now());
    const res = await sendPush(row.endpoint, await this.pushVapid()).catch(e => ({ error: e.message }));
    if (res.gone) { this.sql.exec(`UPDATE pushes SET status = 'gone' WHERE endpoint = ?`, row.endpoint); return { gone: true, error: "This phone turned notifications off. Turn them on again." }; }
    return res.error ? { error: "Couldn't send it. Try again in a bit." } : { ok: true };
  }
  pushStop({ endpoint }) {
    this.pushTable();
    this.sql.exec(`DELETE FROM pushes WHERE endpoint = ?`, String(endpoint || ""));
    return { ok: true };
  }

  // Every 15 minutes: whoever a reminder is due for (remindDue: 9 AM their
  // time, or once the puzzle is out), and hasn't played today's puzzle yet.
  // Phones first, then emails. Each one is claimed (last_sent) before it's
  // sent, so two runs at once never send it twice, and one failing send (or
  // a bad row) never stops the others; a failed one goes again next run.
  async remindTick() {
    this.remindTable();
    this.pushTable();
    const day = easternDate();
    const number = Math.round((Date.parse(day) - Date.parse("2026-11-07")) / 86400000) + 1;
    const playedToday = device => this.sql.exec(`SELECT 1 FROM scores WHERE device = ? AND day = ?`, device, day).toArray().length > 0;
    // Played since the last reminder? Otherwise it's one more in a row without a game.
    const missesNow = r => (!r.last_sent_at || this.sql.exec(`SELECT 1 FROM scores WHERE device = ? AND at > ?`, r.device, r.last_sent_at).toArray().length > 0) ? 0 : r.misses + 1;
    let pushed = 0, vapid = null;
    for (const r of this.sql.exec(`SELECT * FROM pushes WHERE status = 'active'`).toArray()) {
      try {
        if (!remindDue(r, day)) continue;
        // Still due right now (another run may have just taken it)? Then it's this run's.
        const now = this.sql.exec(`SELECT last_sent, status FROM pushes WHERE endpoint = ?`, r.endpoint).toArray()[0];
        if (!now || now.status !== "active" || now.last_sent === day) continue;
        this.sql.exec(`UPDATE pushes SET last_sent = ? WHERE endpoint = ?`, day, r.endpoint);
        if (playedToday(r.device)) { this.sql.exec(`UPDATE pushes SET misses = 0 WHERE endpoint = ?`, r.endpoint); continue; } // played: none today
        const misses = missesNow(r);
        if (misses >= REMIND_PAUSE_AFTER) { this.sql.exec(`UPDATE pushes SET status = 'paused', misses = ? WHERE endpoint = ?`, misses, r.endpoint); continue; }
        vapid = vapid || await this.pushVapid();
        const res = await sendPush(r.endpoint, vapid).catch(e => ({ error: e && e.message }));
        // Gone (the phone turned them off, or the browser renewed it): kept as
        // "gone", so the page knows to make a new one when it checks in.
        if (res.gone) { this.sql.exec(`UPDATE pushes SET status = 'gone' WHERE endpoint = ?`, r.endpoint); continue; }
        if (res.error) { this.sql.exec(`UPDATE pushes SET last_sent = ? WHERE endpoint = ? AND last_sent = ?`, r.last_sent, r.endpoint, day); console.log("push failed:", res.error); continue; }
        this.sql.exec(`UPDATE pushes SET last_sent_at = ?, misses = ?, sent = sent + 1 WHERE endpoint = ?`, Date.now(), misses, r.endpoint);
        pushed++;
      } catch (e) { console.log("push failed:", e && e.message); }
    }
    let sent = 0;
    for (const r of this.sql.exec(`SELECT * FROM reminders WHERE status = 'active'`).toArray()) {
      try {
        if (!remindDue(r, day)) continue;
        const now = this.sql.exec(`SELECT last_sent, status FROM reminders WHERE email = ?`, r.email).toArray()[0];
        if (!now || now.status !== "active" || now.last_sent === day) continue;
        this.sql.exec(`UPDATE reminders SET last_sent = ? WHERE email = ?`, day, r.email);
        if (playedToday(r.device)) { this.sql.exec(`UPDATE reminders SET misses = 0 WHERE email = ?`, r.email); continue; } // played: no email today
        const misses = missesNow(r);
        if (misses >= REMIND_PAUSE_AFTER) { this.sql.exec(`UPDATE reminders SET status = 'paused', misses = ? WHERE email = ?`, misses, r.email); continue; }
        const days = this.sql.exec(`SELECT day FROM scores WHERE device = ? ORDER BY day DESC LIMIT 60`, r.device).toArray().map(x => x.day);
        let streak = 0;
        for (let d = easternDate(-1); days.includes(d); d = new Date(Date.parse(d) - 86400000).toISOString().slice(0, 10)) streak++;
        const res = await sendEmail(this.env, { to: r.email, ...reminderEmail(r.site, r.token, { number, streak }) }).catch(e => ({ error: e && e.message }));
        if (res.error) { this.sql.exec(`UPDATE reminders SET last_sent = ? WHERE email = ? AND last_sent = ?`, r.last_sent, r.email, day); console.log("reminder failed:", res.error); continue; }
        this.sql.exec(`UPDATE reminders SET last_sent_at = ?, misses = ?, sent = sent + 1 WHERE email = ?`, Date.now(), misses, r.email);
        sent++;
      } catch (e) { console.log("reminder failed:", e && e.message); }
    }
    return { sent, pushed };
  }
  remindStats() {
    this.remindTable();
    const by = Object.fromEntries(this.sql.exec(`SELECT status, COUNT(*) AS n FROM reminders GROUP BY status`).toArray().map(r => [r.status, r.n]));
    const sent = this.sql.exec(`SELECT COALESCE(SUM(sent), 0) AS n FROM reminders`).one().n;
    const week = this.sql.exec(`SELECT COUNT(*) AS n FROM reminders WHERE created_at > ?`, Date.now() - 7 * 86400000).one().n;
    const today = this.sql.exec(`SELECT COUNT(*) AS n FROM reminders WHERE created_at > ?`, Date.now() - 86400000).one().n;
    this.pushTable();
    const push = this.sql.exec(`SELECT COUNT(*) AS n FROM pushes WHERE status = 'active'`).one().n;
    const pushSent = this.sql.exec(`SELECT COALESCE(SUM(sent), 0) AS n FROM pushes`).one().n;
    // Notification sign-ups (a phone that turns them off again leaves the table).
    const pushWeek = this.sql.exec(`SELECT COUNT(*) AS n FROM pushes WHERE created_at > ?`, Date.now() - 7 * 86400000).one().n;
    const pushToday = this.sql.exec(`SELECT COUNT(*) AS n FROM pushes WHERE created_at > ?`, Date.now() - 86400000).one().n;
    const pushDays = this.sql.exec(`SELECT date(created_at / 1000 - 5 * 3600, 'unixepoch') AS day, COUNT(*) AS n FROM pushes
      WHERE created_at > ? GROUP BY day ORDER BY day DESC`, Date.now() - 15 * 86400000).toArray();
    return { ...by, sent, week, today, push, pushSent, pushWeek, pushToday, pushDays };
  }

  transferMake(data, ip) {
    const now = Date.now();
    this.sql.exec(`DELETE FROM transfers WHERE at < ?`, now - TRANSFER_MS);
    if (this.sql.exec(`SELECT COUNT(*) AS n FROM transfers WHERE ip = ?`, ip).one().n >= 10) return { error: "Too many codes right now. Try again in a few minutes." };
    const ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    for (let tries = 0; tries < 5; tries++) {
      const bytes = crypto.getRandomValues(new Uint8Array(6));
      const code = Array.from(bytes, b => ABC[b % ABC.length]).join("");
      if (this.sql.exec(`SELECT 1 FROM transfers WHERE code = ?`, code).toArray().length) continue;
      this.sql.exec(`INSERT INTO transfers (code, data, ip, at) VALUES (?, ?, ?, ?)`, code, data, ip, now);
      return { ok: true, code, minutes: TRANSFER_MS / 60000 };
    }
    return { error: "Something went wrong. Try again." };
  }
  transferClaim(code) {
    this.sql.exec(`DELETE FROM transfers WHERE at < ?`, Date.now() - TRANSFER_MS);
    const row = this.sql.exec(`SELECT data FROM transfers WHERE code = ?`, code).toArray()[0];
    if (!row) return { error: "That code isn't valid (codes work once, for 15 minutes)." };
    this.sql.exec(`DELETE FROM transfers WHERE code = ?`, code);
    return { ok: true, data: row.data };
  }

  // A visit (once a day per browser) and pressing Play, for the stats.
  seen(device, step, ad = "") {
    const day = easternDate();
    // ad: the ad this visit came from (utm_content), kept from the first ping that has one.
    this.sql.exec(`INSERT INTO visits (day, device, played, at, ad) VALUES (?, ?, ?, ?, ?) ON CONFLICT(day, device) DO UPDATE SET played = MAX(played, excluded.played), ad = CASE WHEN ad = '' THEN excluded.ad ELSE ad END`,
      day, device, step === "play" ? 1 : 0, Date.now(), ad);
    this.sql.exec(`INSERT OR IGNORE INTO people (device, first_day, first_at) VALUES (?, ?, ?)`, device, day, Date.now());
    this.sql.exec(`DELETE FROM visits WHERE day < ?`, easternDate(-400));
    return { ok: true };
  }

  // One of the smaller moments (see the events table), once per browser a day.
  // The in-game survey: one answer set per browser per kind (new / regular).
  survey(device, kind, answers) {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS surveys (device TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (device, kind))`);
    const clean = {};
    for (const [k, v] of Object.entries(answers).slice(0, 30)) {
      if (!/^[a-z0-9_]{1,24}$/.test(k)) continue;
      if (typeof v === "number" && Number.isFinite(v)) clean[k] = Math.max(0, Math.min(10, Math.round(v)));
      else if (typeof v === "string") clean[k] = v.slice(0, 500);
      else if (Array.isArray(v)) clean[k] = v.filter(x => typeof x === "string").slice(0, 10).map(x => x.slice(0, 40));
    }
    const first = this.sql.exec(`SELECT first_day FROM people WHERE device = ?`, device).toArray()[0]?.first_day || "";
    clean.days = this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE device = ?`, device).one().n;
    clean.first = first;
    this.sql.exec(`INSERT OR REPLACE INTO surveys (device, kind, day, at, data) VALUES (?, ?, ?, ?, ?)`, device, kind, easternDate(), Date.now(), JSON.stringify(clean));
    return { ok: true };
  }

  // For the admin page: how many browsers saw, accepted, skipped or sent each survey.
  // The admin Notifications table, from every answer on record: yes
  // (notifications on), email or no, by phone and new or regular player.
  // Older answers didn't note the phone: it's worked out where it can be
  // (an Apple or Google push address; the iPhone-only Home Screen steps),
  // else "unknown". New = it happened on or before the player's first day.
  adminNotifyTable() {
    this.pushTable(); this.remindTable();
    const day0 = d => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) : "");
    const firstOf = {};
    const first = new Proxy({}, { get: (_, d) => (d in firstOf ? firstOf[d] : (firstOf[d] = this.sql.exec(`SELECT first_day FROM people WHERE device = ?`, d).toArray()[0]?.first_day || "")) });
    const plat = {};
    for (const r of this.sql.exec(`SELECT device, endpoint FROM pushes`).toArray()) plat[r.device] = /apple\.com/.test(r.endpoint) ? "iphone" : /googleapis\.com/.test(r.endpoint) ? "android" : "other";
    for (const r of this.sql.exec(`SELECT device FROM events WHERE name = 'pushpop-shown-steps'`).toArray()) plat[r.device] ||= "iphone";
    const answers = []; // [device, answer, day, phone (if noted)]
    const legacy = { "push-on": "yes", "push-denied": "no", "pushpop-hide": "no", "remind-no": "no", "remind-signup": "email" };
    for (const r of this.sql.exec(`SELECT day, name, device FROM events WHERE (name >= 'nt-' AND name < 'nt.') OR name IN ('push-on', 'push-denied', 'pushpop-hide', 'remind-no', 'remind-signup')`).toArray()) {
      const m = r.name.match(/^nt-(yes|email|no)-(android|iphone|other)-(new|regular)$/);
      if (m) { answers.push([r.device, m[1], r.day, m[2]]); plat[r.device] ||= m[2]; }
      else if (legacy[r.name]) answers.push([r.device, legacy[r.name], r.day, ""]);
    }
    for (const r of this.sql.exec(`SELECT device, created_at FROM reminders`).toArray()) answers.push([r.device, "email", day0(r.created_at), ""]);
    for (const r of this.sql.exec(`SELECT device, created_at FROM pushes`).toArray()) answers.push([r.device, "yes", day0(r.created_at), ""]);
    // Each player once per answer (their earliest).
    const seen = new Map();
    for (const [dev, ans, day, ph] of answers) { const k = `${dev}|${ans}`; const had = seen.get(k); if (!had || day < had.day) seen.set(k, { dev, ans, day }); }
    const out = {};
    for (const { dev, ans, day } of seen.values()) {
      const who = !first[dev] || day <= first[dev] ? "new" : "regular";
      const k = `${ans}-${plat[dev] || "unknown"}-${who}`;
      out[k] = (out[k] || 0) + 1;
    }
    return out;
  }
  // The daily notification (admin Notifications tab): people and device-days per event.
  adminAbCounts() {
    const rows = this.sql.exec(`SELECT name, COUNT(DISTINCT device) AS people, COUNT(*) AS days FROM events
      WHERE (name >= 'push-' AND name < 'push.') OR (name >= 'pushpop-' AND name < 'pushpop.') OR (name >= 'via-' AND name < 'via.') OR (name >= 'remind-' AND name < 'remind.') OR (name >= 'nt-' AND name < 'nt.') GROUP BY name`).toArray();
    return Object.fromEntries(rows.map(r => [r.name, { people: r.people, days: r.days }]));
  }
  adminSurveyCounts() {
    // Only the survey's own names (found by the name index, not a full read).
    const names = [];
    for (const step of ["shown", "enjoyyes", "enjoyno", "tapyes", "tapmaybe", "tapno", "why", "whyskip", "accept", "decline", "skip", "sent"]) for (const k of ["new", "regular", "survival", "survival2"]) names.push(`survey-${step}-${k}`);
    const rows = this.sql.exec(`SELECT name, COUNT(DISTINCT device) AS n FROM events WHERE name IN (${names.map(() => "?").join(",")}) GROUP BY name`, ...names).toArray();
    const out = {};
    for (const r of rows) { const m = r.name.match(/survey-(shown|enjoyyes|enjoyno|tapyes|tapmaybe|tapno|why|whyskip|accept|decline|skip|sent)-(new|regular|survival2?)$/); if (m) (out[m[2]] ||= {})[m[1]] = (out[m[2]]?.[m[1]] || 0) + r.n; }
    // Survival's one tap: from the saved answers (its taps weren't counted as events before Dec 28).
    try {
      // "survival2": the new Survival (one life), and the first answers of its week.
      for (const k of ["survival", "survival2"]) Object.assign(out[k] ||= {}, { tapyes: 0, tapmaybe: 0, tapno: 0 });
      for (const r of this.sql.exec(`SELECT CASE WHEN kind = 'survival' AND day < '2026-12-28' THEN 'survival' ELSE 'survival2' END AS k, json_extract(data, '$.next') AS tap, COUNT(DISTINCT device) AS n FROM surveys WHERE kind IN ('survival', 'survival2') GROUP BY k, tap`).toArray()) if (["yes", "maybe", "no"].includes(r.tap)) out[r.k][`tap${r.tap}`] = r.n;
    } catch (e) { /* no answers yet */ }
    return out;
  }

  // For the admin page: every survey answer, newest first.
  // ---- Bug reports (the "Report a bug" link at the bottom of the game) ----
  bugTable() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS bugs (id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL,
      text TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', info TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '', done INTEGER NOT NULL DEFAULT 0)`);
  }
  bug({ device, kind, text, contact, info }, ip) {
    this.bugTable();
    if (this.sql.exec(`SELECT COUNT(*) AS n FROM bugs WHERE ip = ? AND at > ?`, ip, Date.now() - 3600000).one().n >= 10) return { error: "Thanks! That's a lot of reports for now. Try again later." };
    this.sql.exec(`INSERT INTO bugs (device, at, kind, text, contact, info, ip) VALUES (?, ?, ?, ?, ?, ?, ?)`, device, Date.now(), kind, text, contact, info, ip);
    this.sql.exec(`DELETE FROM bugs WHERE at < ?`, Date.now() - 365 * 86400000);
    return { ok: true };
  }
  adminBugCounts() {
    this.bugTable();
    return this.sql.exec(`SELECT COUNT(*) AS n, COALESCE(SUM(done = 0), 0) AS open FROM bugs`).one();
  }
  adminSurveyTotal() {
    try { return this.sql.exec(`SELECT COUNT(*) AS n FROM surveys`).one().n; } catch (e) { return 0; }
  }
  adminBugs() {
    this.bugTable();
    const played = d => this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE device = ?`, d).one().n;
    return this.sql.exec(`SELECT id, device, at, kind, text, contact, info, done FROM bugs ORDER BY at DESC LIMIT 300`).toArray().map(r => ({ ...r, played: played(r.device), device: r.device.slice(0, 6) }));
  }
  bugDone(id, done) {
    this.bugTable();
    this.sql.exec(`UPDATE bugs SET done = ? WHERE id = ?`, done ? 1 : 0, id);
    return { ok: true };
  }
  adminSurveys() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS surveys (device TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (device, kind))`);
    // With how many Dailies each has finished by now (they may have kept playing).
    const played = d => this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE device = ?`, d).one().n;
    return this.sql.exec(`SELECT device, kind, day, at, data FROM surveys ORDER BY at DESC LIMIT 500`).toArray().map(r => ({ ...r, played: played(r.device), device: r.device.slice(0, 6), data: JSON.parse(r.data) }));
  }

  // Bonus grids: players' "like / don't like" after each, by kind (read by name, off the index).
  bonusVotes() {
    try {
      const out = {};
      for (const vote of ["like", "nolike"]) {
        const pre = `bonus-${vote}-`;
        for (const r of this.sql.exec(`SELECT name, COUNT(*) AS n FROM events WHERE name >= ? AND name < ? GROUP BY name`, pre, `bonus-${vote}.`).toArray())
          (out[r.name.slice(pre.length)] ||= { like: 0, nolike: 0 })[vote] = r.n;
      }
      return out;
    } catch (e) { return {}; }
  }
  event(device, name, puzzleDay) {
    const now = easternDate();
    const day = puzzleDay === easternDate(-1) ? puzzleDay : now; // (a game that ran past midnight stays on its day)
    // At most 300 different names a day (against junk), counted in memory.
    if (this.evDay !== now) { this.evDay = now; this.evNames = new Set(); this.sql.exec(`DELETE FROM events WHERE day < ?`, easternDate(-400)); }
    if (!this.evNames.has(name)) { if (this.evNames.size >= 300) return { ok: true }; this.evNames.add(name); }
    this.sql.exec(`INSERT OR IGNORE INTO events (day, name, device) VALUES (?, ?, ?)`, day, name, device);
    return { ok: true };
  }

  // The admin Key stats (and the weekly email): the last 7 days, worked out
  // from a week of visits and scores, kept for 10 minutes.
  // New players' first day, step by step, by where they came from (the ad link of their first
  // visit). Opened, pressed Play and finished go back to the start; the tutorial, a guess of their
  // own and grids 1 and 2 are saved from FUNNEL_FROM. Kept for 30 minutes.
  funnelStats() {
    if (this.fn && Date.now() - this.fn.at < 30 * 60 * 1000) return this.fn.data;
    const FUNNEL_FROM = "2026-12-20";
    const today = easternDate();
    const people = this.sql.exec(`SELECT p.device, p.first_day AS day, COALESCE(v.played, 0) AS played, COALESCE(v.ad, '') AS ad,
        EXISTS (SELECT 1 FROM scores s WHERE s.day = p.first_day AND s.device = p.device) AS done
      FROM people p LEFT JOIN visits v ON v.day = p.first_day AND v.device = p.device WHERE p.first_day < ?`, today).toArray(); // (today's still going)
    const ev = new Set();
    try {
      for (const r of this.sql.exec(`SELECT day, name, device FROM events WHERE day >= ? AND day < ? AND (name IN ('splash-play', 'tutorial-done', 'own-guess', 'solved-grid-1', 'solved-grid-2', 'first-open', 'first-start', 'first-tap', 'first-guess') OR name LIKE 'tutorial-skip-%')`, FUNNEL_FROM, today).toArray())
        ev.add(`${r.day}|${r.device}|${r.name.startsWith("tutorial-skip-") ? "tutorial-skip" : r.name}`);
    } catch (e) { /* no events yet */ }
    const has = (p, name) => ev.has(`${p.day}|${p.device}|${name}`);
    const steps = (list, full) => {
      const out = { opened: list.length, play: list.filter(p => p.played || has(p, "splash-play") || p.done).length, finished: list.filter(p => p.done).length };
      if (full) {
        Object.assign(out, Object.fromEntries(FIRST_STEPS.map(k => [k, 0])));
        for (const p of list) {
          const s = firstSteps(name => has(p, name), p.done);
          for (const k of FIRST_STEPS) out[k] += s[k];
        }
      }
      return out;
    };
    const bySource = (list, full) => {
      const groups = {};
      for (const p of list) (groups[p.ad] ||= []).push(p);
      return [{ source: "*", ...steps(list, full) }, ...Object.entries(groups).sort((a, b) => b[1].length - a[1].length).map(([k, v]) => ({ source: k, ...steps(v, full) }))];
    };
    const data = { from: FUNNEL_FROM, first: people.reduce((m, p) => (p.day < m ? p.day : m), today), to: today,
      allTime: bySource(people, false), recent: bySource(people.filter(p => p.day >= FUNNEL_FROM), true) };
    this.fn = { at: Date.now(), data };
    return data;
  }
  // The tutorial test: visitors from a Reddit ad get a tutorial (at random until Dec 30, then all the same: "direct", "easy", "card", now "four") when they
  // first open the game (events tut-...). Each step of that day, as in the funnel, and whether they
  // came back the next (only days whose next day is over): for all ads together ("*") and for each
  // ad (the utm_content of that visit). Kept for 10 minutes.
  tutorialTest() {
    if (this.tt && Date.now() - this.tt.at < 10 * 60 * 1000) return this.tt.data;
    const over = easternDate(-1);
    const STEPS = FIRST_STEPS;
    const empty = source => ({ source, stay: { n: 0, tapped: 0, four: [0, 0, 0, 0], fresh: [0, 0, 0, 0], card: [0, 0, 0, 0], grid: [0, 0, 0, 0] }, ...Object.fromEntries(["solve", "old", "easy", "direct", "card", "four"].map(k => [k, { started: 0, ...Object.fromEntries(STEPS.map(x => [x, 0])), backOf: 0, back: 0, finOf: 0, finBack: 0, remind: 0, remindOn: 0 }])) });
    const all = empty("*"), ads = {};
    const inside = Object.fromEntries(Object.keys(TUT_PATHS).map(k => [k, { n: 0, steps: TUT_PATHS[k].map(([label, key = "", opt = ""]) => ({ label, key, opt, n: 0, left: 0 })), skips: TUT_SKIPS[k].map(([label, at]) => ({ label, at, n: 0 })) }]));
    try {
      const did = (name, as) => `EXISTS (SELECT 1 FROM events x WHERE x.day = e.day AND x.name = '${name}' AND x.device = e.device) AS ${as}`;
      const rows = this.sql.exec(`SELECT e.day, e.name, e.device,
          COALESCE((SELECT v.ad FROM visits v WHERE v.day = e.day AND v.device = e.device), '') AS ad,
          ${["first-open", "first-start", "first-tap", "first-guess", "tutorial-done", "own-guess", "solved-grid-1", "solved-grid-2", "remind-signup", "push-on"].map(n => did(n, n.replaceAll("-", "_"))).join(", ")},
          EXISTS (SELECT 1 FROM events x WHERE x.day = e.day AND x.name >= 'tutorial-skip-' AND x.name < 'tutorial-skip.' AND x.device = e.device) AS tutorial_skip,
          EXISTS (SELECT 1 FROM scores s WHERE s.day = e.day AND s.device = e.device) AS finished,
          (EXISTS (SELECT 1 FROM visits v WHERE v.day = date(e.day, '+1 day') AND v.device = e.device)
            OR EXISTS (SELECT 1 FROM scores s WHERE s.day = date(e.day, '+1 day') AND s.device = e.device)) AS back
        FROM events e WHERE e.day >= '2026-12-26' AND e.name IN ('tut-solve', 'tut-old', 'tut-easy', 'tut-direct', 'tut-card', 'tut-four')`).toArray();
      // Reminders asked for that day: an email (on once its link is tapped) or notifications.
      let mailOn = new Set();
      try { mailOn = new Set(this.sql.exec(`SELECT device FROM reminders WHERE confirmed_at > 0`).toArray().map(x => x.device)); } catch (e) { /* none yet */ }
      for (const r of rows) for (const group of [all, ads[r.ad] ||= empty(r.ad)]) {
        const t = group[r.name.slice(4)];
        t.started++;
        const s = firstSteps(name => !!r[name.replaceAll("-", "_")], r.finished);
        for (const k of STEPS) t[k] += s[k];
        if (r.day < over) { t.backOf++; t.back += r.back; if (r.finished) { t.finOf++; t.finBack += r.back; } }
        if (r.finished && (r.remind_signup || r.push_on)) { t.remind++; t.remindOn += !!r.push_on || mailOn.has(r.device); }
      }
      // The steps inside each tutorial (from Dec 27 on), read by day and name (the table's own order).
      const days = [...new Set(rows.map(r => r.day))].sort().slice(-60), marks = days.map(() => "?").join(", ");
      const mine = {};
      if (days.length) for (const [from, cut] of [["step-", 5], ["tutorial-skip-", 9]]) {
        for (const x of this.sql.exec(`SELECT day, device, name FROM events WHERE day IN (${marks}) AND name >= '${from}' AND name < '${from.slice(0, -1)}.'`, ...days)) (mine[`${x.day} ${x.device}`] ||= []).push(x.name.slice(cut));
      }
      for (const r of rows) {
        const names = mine[`${r.day} ${r.device}`] || [], kind = r.name.slice(4), t = inside[kind];
        // How long those who never tapped a word looked (stay0: measured; then 3, 10, 30 seconds in view),
        // by where they left: the welcome card (four: the one since Jan 1, fresh: Dec 31's, card: the animated one), or the grid.
        if (names.includes("stay0")) for (const g of [all, ads[r.ad]]) {
          const s = firstSteps(name => !!r[name.replaceAll("-", "_")], r.finished);
          g.stay.n++;
          if (s.tap || s.guess || s.tutDone) g.stay.tapped++;
          else g.stay[s.welcome || kind === "direct" ? "grid" : kind === "four" ? "four" : kind === "card" ? "fresh" : "card"][names.includes("stay30") ? 3 : names.includes("stay10") ? 2 : names.includes("stay3") ? 1 : 0]++;
        }
        if (!names.includes("on")) continue; // (their steps weren't recorded)
        const { has, last } = tutSteps(kind, names, r);
        t.n++;
        for (const x of t.steps) if (x.key) { x.n += has.has(x.key); x.left += last === x.key; }
        for (const x of t.skips) x.n += x.at.some(k => names.includes(`skip-${k}`));
      }
    } catch (e) { /* no events yet */ }
    const size = g => g.solve.started + g.old.started + g.easy.started + g.direct.started + g.card.started + g.four.started;
    all.inside = inside;
    const data = [all, ...Object.values(ads).sort((a, b) => size(b) - size(a))];
    this.tt = { at: Date.now(), data };
    return data;
  }
  // Retention, the last 30 days (New York days): who comes back, and how often players play.
  // One read of ~5 weeks of rows, kept for 30 minutes (the admin shares the game's database).
  retentionStats() {
    if (this.rs && Date.now() - this.rs.at < 30 * 60 * 1000) return this.rs.data;
    const today = easternDate();
    const add = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
    const from = add(today, -38), start = add(today, -30);
    const visits = this.sql.exec(`SELECT day, device, ad FROM visits WHERE day >= ?`, from).toArray();
    const scores = this.sql.exec(`SELECT day, device FROM scores WHERE day >= ?`, from).toArray();
    const active = new Map(); // device -> the days they opened the game or finished
    for (const r of [...visits, ...scores]) { if (!active.has(r.device)) active.set(r.device, new Set()); active.get(r.device).add(r.day); }
    const on = (dev, day) => !!active.get(dev)?.has(day);
    const finished = new Set(scores.map(r => `${r.day}|${r.device}`));
    const adOn = new Map(visits.map(r => [`${r.day}|${r.device}`, r.ad || ""]));
    // New players whose first day is in the window and over (a day only counts once the day after it has ended).
    const people = this.sql.exec(`SELECT device, first_day AS day FROM people WHERE first_day >= ? AND first_day < ?`, start, today).toArray();
    const ended = (day, n) => add(day, n) < today;
    const rate = (list, test) => ({ n: list.length, yes: list.filter(test).length });
    const d1 = p => on(p.device, add(p.day, 1)), d7 = p => on(p.device, add(p.day, 7));
    const pool1 = people.filter(p => ended(p.day, 1)), pool7 = people.filter(p => ended(p.day, 7));
    const fin1 = pool1.filter(p => finished.has(`${p.day}|${p.device}`));
    // The survey's first question (a face tap): enjoyed it or not, and back the next day?
    let enj = [];
    try {
      enj = this.sql.exec(`SELECT day, name, device FROM events WHERE day >= ? AND day < ? AND name IN ('survey-enjoyyes-new', 'survey-enjoyno-new', 'survey-enjoyyes-regular', 'survey-enjoyno-regular')`, start, today).toArray()
        .filter(r => ended(r.day, 1));
    } catch (e) { /* no events yet */ }
    const enjYes = enj.filter(r => r.name.includes("enjoyyes")), enjNo = enj.filter(r => r.name.includes("enjoyno"));
    // By source: the ad link of their first visit (none: shares, search, typed in).
    const src = {};
    for (const p of pool1) {
      const k = adOn.get(`${p.day}|${p.device}`) || "";
      const t = src[k] ||= { source: k, n1: 0, d1: 0, n7: 0, d7: 0 };
      t.n1++; if (d1(p)) t.d1++;
      if (ended(p.day, 7)) { t.n7++; if (d7(p)) t.d7++; }
    }
    // Players who finished at least once in the 30 days: reminders on, and days played.
    const recent = scores.filter(r => r.day >= add(today, -29));
    const daysPer = {};
    for (const r of recent) daysPer[r.device] = (daysPer[r.device] || 0) + 1;
    const devs = Object.keys(daysPer);
    const remind = new Set();
    try { for (const r of this.sql.exec(`SELECT device FROM pushes WHERE status = 'active' UNION SELECT device FROM reminders WHERE status = 'active'`).toArray()) remind.add(r.device); } catch (e) { /* no tables yet */ }
    const counts = Object.values(daysPer).sort((a, b) => a - b);
    const buckets = [[1, 1], [2, 3], [4, 7], [8, 14], [15, 29], [30, 30]].map(([lo, hi]) => ({ lo, hi, n: counts.filter(c => c >= lo && c <= hi).length }));
    const data = {
      from: start, to: add(today, -1),
      d1Finishers: rate(fin1, d1),
      d1NonFinishers: rate(pool1.filter(p => !finished.has(`${p.day}|${p.device}`)), d1),
      d1Enjoyed: rate(enjYes, r => on(r.device, add(r.day, 1))),
      d1NotEnjoyed: rate(enjNo, r => on(r.device, add(r.day, 1))),
      week: rate(pool7, p => [1, 2, 3, 4, 5, 6, 7].some(k => on(p.device, add(p.day, k)))),
      d1All: rate(pool1, d1), d7All: rate(pool7, d7),
      sources: Object.values(src).sort((a, b) => b.n1 - a.n1),
      reminders: { n: devs.length, yes: devs.filter(d => remind.has(d)).length },
      days: { players: devs.length, buckets, avg: counts.length ? counts.reduce((a, b) => a + b, 0) / counts.length : 0, median: counts.length ? counts[Math.floor((counts.length - 1) / 2)] : 0 }
    };
    this.rs = { at: Date.now(), data };
    return data;
  }
  // The 7 days ending today (or, with end = -1, ending yesterday: the weekly email's Monday to Sunday).
  keyStats(end = 0) {
    this.ksBy ||= {};
    const hit = this.ksBy[end];
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
    const days = [];
    for (let i = 6; i >= 0; i--) days.push(easternDate(end - i));
    const today = easternDate();
    const from = days[0], to = days[6];
    const visits = this.sql.exec(`SELECT day, device, played, ad FROM visits WHERE day >= ? AND day <= ?`, from, to).toArray();
    const scores = this.sql.exec(`SELECT day, device FROM scores WHERE day >= ? AND day <= ?`, from, to).toArray();
    const here = new Set([...visits, ...scores].map(r => `${r.day}|${r.device}`));
    const done = new Set(scores.map(r => `${r.day}|${r.device}`));
    const next = d => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
    const perDay = days.map(day => {
      const devs = new Set([...visits.filter(r => r.day === day), ...scores.filter(r => r.day === day)].map(r => r.device));
      const fresh = this.sql.exec(`SELECT device FROM people WHERE first_day = ?`, day).toArray().map(r => r.device);
      // (Only once the next day is over: until then they haven't had all of it to come back.)
      const back = next(day) < today && next(day) <= to ? fresh.filter(d => here.has(`${next(day)}|${d}`)).length : null;
      return { day, players: devs.size, newPlayers: fresh.length, played: visits.filter(r => r.day === day && r.played).length,
        finished: scores.filter(r => r.day === day).length, backNextDay: back };
    });
    const daysPer = {};
    for (const r of scores) daysPer[r.device] = (daysPer[r.device] || 0) + 1;
    const ads = {};
    for (const v of visits) {
      const a = ads[v.ad || ""] ||= { ad: v.ad || "", visitors: 0, played: 0, finished: 0 };
      a.visitors++; if (v.played) a.played++; if (done.has(`${v.day}|${v.device}`)) a.finished++;
    }
    const sv = { new: { n: 0, enjoyYes: 0, enjoyNo: 0, yes: 0, maybe: 0, no: 0 }, regular: { n: 0, enjoyYes: 0, enjoyNo: 0, yes: 0, maybe: 0, no: 0 } };
    try {
      for (const r of this.sql.exec(`SELECT kind, data FROM surveys WHERE kind IN ('new', 'regular')`).toArray()) {
        const d = JSON.parse(r.data), t = sv[r.kind];
        if (!Object.keys(d).some(k => k !== "days" && k !== "first")) continue; // (empty, as on the Survey tab)
        t.n++;
        if (d.enjoyed === "yes") t.enjoyYes++; else if (d.enjoyed === "no") t.enjoyNo++;
        if (d.next && d.next in t) t[d.next]++;
      }
    } catch (e) { /* no surveys yet */ }
    // "Enjoyed it" from every face tap (a "Yes" is only saved above once the
    // next question is answered, so the saved answers undercount it).
    for (const k of ["new", "regular"]) {
      const c = Object.fromEntries(this.sql.exec(`SELECT name, COUNT(DISTINCT device) AS n FROM events WHERE name IN (?, ?) GROUP BY name`, `survey-enjoyyes-${k}`, `survey-enjoyno-${k}`).toArray().map(r => [r.name, r.n]));
      sv[k].enjoyYes = c[`survey-enjoyyes-${k}`] || 0;
      sv[k].enjoyNo = c[`survey-enjoyno-${k}`] || 0;
    }
    this.pushTable(); this.remindTable();
    const data = {
      from, to, perDay,
      everyone: this.sql.exec(`SELECT MAX(rowid) AS n FROM people`).one().n || 0,
      weekPlayers: new Set([...visits, ...scores].map(r => r.device)).size,
      weekFinishers: Object.keys(daysPer).length,
      multiDay: Object.values(daysPer).filter(n => n >= 2).length,
      ads: Object.values(ads).sort((a, b) => b.visitors - a.visitors),
      survey: sv,
      pushOn: this.sql.exec(`SELECT COUNT(*) AS n FROM pushes WHERE status = 'active'`).one().n,
      emailOn: this.sql.exec(`SELECT COUNT(*) AS n FROM reminders WHERE status = 'active'`).one().n
    };
    this.ksBy[end] = { at: Date.now(), data };
    return data;
  }

  adminList(days) {
    const out = {};
    for (const day of days) {
      out[day] = this.sql.exec(`SELECT s.device, s.guesses, s.time_ms AS timeMs, s.grids, s.ip, s.at, s.ranked, n.name FROM scores s
        LEFT JOIN names n ON n.device = s.device WHERE s.day = ? ORDER BY s.guesses, s.time_ms, s.at`, day).toArray();
    }
    return out;
  }
  adminSpeed(weeks) {
    const out = {};
    for (const week of weeks) {
      out[week] = this.sql.exec(`SELECT s.device, s.solved, s.guesses, s.time_ms AS timeMs, s.ip, s.at, s.ranked, n.name FROM speed s
        LEFT JOIN names n ON n.device = s.device WHERE s.week = ? ORDER BY ${isClimbWeek(week) ? "s.guesses, s.at" : week >= SURVIVAL_FROM ? "s.solved DESC, s.at" : "s.solved DESC, s.guesses, s.time_ms, s.at"}`, week).toArray();
    }
    return out;
  }
  adminRemoveSpeed(week, device) {
    this.sql.exec(`DELETE FROM speed WHERE week = ? AND device = ?`, week, device);
    return { ok: true };
  }
  adminRemove(day, device) {
    this.sql.exec(`DELETE FROM scores WHERE day = ? AND device = ?`, day, device);
    this.bc = null;
    return { ok: true };
  }

  setName(device, raw) {
    const { name, error } = cleanName(raw);
    if (error) return { error };
    this.sql.exec(`INSERT INTO names (device, name) VALUES (?, ?) ON CONFLICT(device) DO UPDATE SET name = excluded.name`, device, name);
    this.boardName(device, { name });
    this.sql.exec(`DELETE FROM names WHERE device = ? AND name = '' AND badge = 0`, device);
    return { ok: true, name };
  }

  // A badge to show next to the name: one of the achievements, and only for
  // a browser that has finished a Daily (badges are earned by playing).
  setBadge(device, badge) {
    if (!BADGES.includes(badge)) return { error: "Bad badge." };
    if (badge && !this.sql.exec(`SELECT 1 FROM scores WHERE device = ? LIMIT 1`, device).toArray().length) return { error: "Finish a Daily first." };
    // A Tournament winner's badge: only for its winner(s).
    if (badge > 3000 && !this.tourney(true).wins(device).some(w => w.number === badge - 3000)) return { error: "Win the tournament first." };
    this.sql.exec(`INSERT INTO names (device, name, badge) VALUES (?, '', ?) ON CONFLICT(device) DO UPDATE SET badge = excluded.badge`, device, badge);
    this.boardName(device, { badge });
    this.sql.exec(`DELETE FROM names WHERE device = ? AND name = '' AND badge = 0`, device);
    return { ok: true, badge };
  }

  // ---- The weekly Tournament (worker/tourney.js) ----
  tourney(testSite) { return new Tourney(this.sql, { testSite, today: easternDate() }); }
  tourneyView(device, week, testSite) {
    const t = this.tourney(testSite);
    return t.view(week || t.current(), device);
  }
  tourneyAdminDo(action, testSite) {
    const t = this.tourney(testSite), week = t.current();
    if (!week || !t.weekOk(week)) return { error: "No tournament this week." };
    t.step(week);
    return action === "assign" ? t.skAssign(week) : action === "undo" ? t.skUndo(week)
      : action === "ff-assign" ? t.ffApply(week) : action === "ff-undo" ? t.ffUndo(week) : { error: "Bad request." };
  }
  tourneyPlan(testSite) {
    const t = this.tourney(testSite), week = t.current();
    if (!week || !t.weekOk(week)) return null;
    const { _seats, _off, ...ff } = t.ffPlan(week);
    return { ...t.skPlan(week), ff };
  }
  tourneyAdmin(testSite) {
    const t = this.tourney(testSite);
    return t.adminStats(t.current());
  }
  tourneyAct({ device, action, week, id, grids }, testSite) {
    const t = this.tourney(testSite);
    week = typeof week === "string" && /^(\d{4}-\d{2}-\d{2}|lab-[a-z0-9]{16,40})$/.test(week) ? week : t.current();
    if (week?.startsWith("lab-") && week !== `lab-${device}`) return { error: "Not yours." };
    if (action === "start") return t.start(week, Number(id), device);
    if (action === "score") return t.score(week, Number(id), device, grids);
    if (action === "out") return t.optOut(week, device);
    if (action === "join") return t.join(week, device);
    if (action === "lab-new" || action === "lab-next") return t.lab(device, action.slice(4));
    return { error: "Bad request." };
  }

  // Today's leaderboard, kept in memory: every score of the day read once
  // (then each new score added as it comes in), instead of reading them all
  // on every look. Rebuilt every 10 minutes, or when names change a lot.
  boardRows(day) {
    if (this.bc?.day === day && Date.now() - this.bc.at < 10 * 60 * 1000) return this.bc;
    const rows = this.sql.exec(`SELECT s.device, s.guesses, s.time_ms AS timeMs, s.grids, s.at, s.ranked, n.name, n.badge FROM scores s
      LEFT JOIN names n ON n.device = s.device WHERE s.day = ?`, day).toArray();
    this.bc = { day, at: Date.now(), rows: [] };
    for (const r of rows) this.boardAdd(r);
    return this.bc;
  }
  boardAdd(r) {
    if (!r || !this.bc) return;
    const list = this.bc.rows;
    const i = list.findIndex(x => x.device === r.device);
    if (i >= 0) list.splice(i, 1);
    const before = (a, b) => a.guesses - b.guesses || a.timeMs - b.timeMs || a.at - b.at;
    let k = list.length;
    while (k > 0 && before(r, list[k - 1]) < 0) k--;
    list.splice(k, 0, r);
  }
  boardName(device, change) {
    const r = this.bc?.rows.find(x => x.device === device);
    if (r) Object.assign(r, change);
  }
  board(day, device) {
    const { rows } = this.boardRows(day);
    const ranked = rows.filter(r => r.ranked === 1);
    const total = ranked.length;
    const strip = (r, rank) => ({ rank, name: r.name || "", badge: r.badge || 0, guesses: r.guesses, timeMs: r.timeMs, grids: r.grids.split(",").map(Number), me: r.device === device,
      ...(r.ranked === 0 && lostGrid(day, r.grids.split(",").map(Number)) ? { lost: true } : {}) });
    const top = ranked.slice(0, TOP).map((r, i) => strip(r, i + 1));
    let me = top.find(r => r.me) || null;
    if (!me && device) {
      const mine = rows.find(r => r.device === device);
      if (mine) {
        // No time (timer off): the place by guesses alone.
        const untimed = mine.timeMs === 0;
        const ahead = ranked.filter(r => r.device !== device && (r.guesses < mine.guesses || (!untimed && r.guesses === mine.guesses && (r.timeMs < mine.timeMs || (r.timeMs === mine.timeMs && r.at < mine.at))))).length;
        // An unranked score still shows its place, to its own player only.
        me = { ...strip(mine, ahead + 1), ...(untimed ? { untimed: true } : {}) };
      }
    }
    const name = device ? rows.find(r => r.device === device)?.name || this.sql.exec(`SELECT name FROM names WHERE device = ?`, device).toArray()[0]?.name || "" : "";
    // Everyone's average today (ranked scores), per grid and in total.
    const sum = ranked.reduce((acc, r) => { const g = r.grids.split(",").map(Number); return acc.map((v, i) => v + (g[i] || 0)); }, [0, 0, 0]);
    const avg = total ? { n: total, grids: sum.map(v => v / total), total: sum.reduce((a, b) => a + b, 0) / total } : { n: 0 };
    return { day, total, top, me, name, avg };
  }

}

// Daily guess limits (same as the game): from CAPS_FROM, a grid scored above
// its limit was lost, and only days with every grid solved make the board.
const GRID_CAPS = [5, 5, 9];
const CAPS_FROM = "2026-12-06";
const lostGrid = (day, grids) => day >= CAPS_FROM && grids.some((n, i) => i < GRID_CAPS.length && n > GRID_CAPS[i]);

// A network address is kept only as a short one-way tag (enough to limit
// scores per network and to spot one network posting several scores).
export async function netTag(ip) {
  if (/^[0-9a-f]{16}$/.test(ip)) return ip;
  const data = new TextEncoder().encode(`unstruck:${ip}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(hash.slice(0, 8), b => b.toString(16).padStart(2, "0")).join("");
}

// ---- The API: /api/board, /api/score, /api/name ---------------------------
// The Vowel Play site (on Railway) and local testing call this from another origin.
const corsOk = origin => /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.up\.railway\.app$/.test(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin)
  || /^https:\/\/(www\.)?playunstruck\.com$/.test(origin) || origin === "https://play.unstruck.workers.dev";
let corsOrigin = "";
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store",
    ...(corsOrigin ? { "Access-Control-Allow-Origin": corsOrigin, "Vary": "Origin" } : {}) }
});
const deviceOk = d => typeof d === "string" && /^[a-z0-9]{16,40}$/.test(d);

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin") || "";
  corsOrigin = corsOk(origin) ? origin : "";
  if (request.method === "OPTIONS") {
    return new Response(null, { status: corsOrigin ? 204 : 403, headers: corsOrigin ? {
      "Access-Control-Allow-Origin": corsOrigin, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", "Vary": "Origin" } : {} });
  }
  // The old address asks this before sending players here (see unstruck/index.html).
  if (url.pathname === "/api/live") return json({ live: true });
  const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
  const ip = await netTag(request.headers.get("CF-Connecting-IP") || "local");
  try {
    if (url.pathname === "/api/board" && request.method === "GET") {
      const speed = url.searchParams.get("game") === "speed";
      const day = url.searchParams.get("day") || (speed ? easternWeek() : easternDate());
      const device = url.searchParams.get("device") || "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json({ error: "Bad day." }, 400);
      const who = deviceOk(device) ? device : "";
      if (url.searchParams.get("game") === "special") return json(await stub.specialBoard(day, who));
      return json(await (speed ? stub.speedBoard(day, who, /staging/.test(url.hostname)) : stub.board(day, who)));
    }
    // Reminder emails' links: confirm, and stop (also one-click POST from mail apps).
    if (url.pathname === "/api/tourney" && request.method === "GET") {
      const device = url.searchParams.get("device") || "", week = url.searchParams.get("week") || "";
      if (week && !/^(\d{4}-\d{2}-\d{2}|lab-[a-z0-9]{16,40})$/.test(week)) return json({ error: "Bad week." }, 400);
      if (week.startsWith("lab-") && week !== `lab-${device}`) return json({ error: "Not yours." }, 400);
      return json(await stub.tourneyView(deviceOk(device) ? device : "", week, /staging/.test(url.hostname)));
    }
    if (url.pathname === "/api/remind/confirm" || url.pathname === "/api/remind/stop") {
      const on = url.pathname.endsWith("confirm");
      const token = url.searchParams.get("t") || "";
      // Opening the stop link only asks (mail scanners open links on their own);
      // the button, or a mail app's one-click unsubscribe (a POST), stops them.
      if (!on && request.method === "GET") {
        return remindPage("Stop the reminders?", `You'll no longer get the daily email.</p><form method="post" action="/api/remind/stop?t=${encodeURIComponent(token).replace(/[^a-z0-9]/gi, "")}"><input type="hidden" name="confirm" value="1"><button style="font:inherit;font-weight:800;padding:12px 22px;border-radius:12px;border:0;background:#e5484d;color:#fff;margin-bottom:14px">Stop reminders</button></form><p style="margin:0 0 14px">Changed your mind? Just close this page.`, url.origin);
      }
      const r = await stub.remindSet(token, on ? "active" : "unsub");
      if (request.method === "POST" && !/confirm=1/.test(await request.text().catch(() => ""))) return json({ ok: !!r });
      if (!r) return remindPage("Link not found", "This link doesn't work anymore. You can sign up again from the results after a game.", url.origin);
      return on ? remindPage("You're all set!", "You'll get a short email each morning when a new puzzle is ready (not on days you've already played).", r.site)
        : remindPage("Reminders stopped", "You won't get any more reminder emails. You can turn them back on any time after a game.", r.site);
    }
    if (url.pathname === "/api/labchat") return labChatApi(request, url, stub, json);
    if (url.pathname === "/api/push/key") return json(await stub.pushKey());
    if (request.method !== "POST") return json({ error: "Not found." }, 404);
    const limit = url.pathname === "/api/transfer" ? 150000 : url.pathname === "/api/survey" || url.pathname === "/api/bug" ? 8000 : 2000;
    if ((request.headers.get("Content-Length") || 0) > limit) return json({ error: "Too big." }, 413);
    const body = await request.json().catch(() => null);
    if (!body || !deviceOk(body.device)) return json({ error: "Bad request." }, 400);
    if (url.pathname === "/api/push") {
      const res = await stub.pushSubscribe(body, ip);
      return json(res, res.error ? 400 : 200);
    }
    if (url.pathname === "/api/push/stop") return json(await stub.pushStop(body));
    if (url.pathname === "/api/push/test") return json(await stub.pushTest(body));
    if (url.pathname === "/api/remind") {
      const res = await stub.remindSignup(body, url.origin, ip);
      return json(res, res.error ? 400 : 200);
    }
    if (url.pathname === "/api/score") {
      const res = await (body.game === "special" ? stub.submitSpecial(body, ip, /staging/.test(url.hostname)) : body.game === "speed" ? stub.submitSpeed(body, ip, /staging/.test(url.hostname)) : stub.submit(body, ip));
      return json(res, res.error ? 400 : 200);
    }
    if (url.pathname === "/api/transfer") {
      if (typeof body.data !== "string" || body.data.length > 140000) return json({ error: "Too much to move." }, 400);
      try { if (typeof JSON.parse(body.data) !== "object") throw 0; } catch (e) { return json({ error: "Bad request." }, 400); }
      const res = await stub.transferMake(body.data, ip);
      return json(res, res.error ? 400 : 200);
    }
    if (url.pathname === "/api/claim") {
      const code = String(body.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (code.length !== 6) return json({ error: "Codes have 6 letters and numbers." }, 400);
      const res = await stub.transferClaim(code);
      return json(res, res.error ? 400 : 200);
    }
    if (url.pathname === "/api/seen") {
      if (!["visit", "play"].includes(body.step)) return json({ error: "Bad request." }, 400);
      const ad = typeof body.ad === "string" ? body.ad.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32) : "";
      return json(await stub.seen(body.device, body.step, ad));
    }
    if (url.pathname === "/api/bug") {
      const s = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
      const kind = ["broken", "wrong", "looks", "other"].includes(body.kind) ? body.kind : "other";
      const text = s(body.text, 2000);
      if (!text) return json({ error: "Say what happened first." }, 400);
      const res = await stub.bug({ device: body.device, kind, text, contact: s(body.contact, 200), info: s(body.info, 1500) }, ip);
      return json(res, res.error ? 429 : 200);
    }
    if (url.pathname === "/api/survey") {
      const kind = ["new", "regular", "survival", "survival2"].includes(body.kind) ? body.kind : "";
      const answers = body.answers && typeof body.answers === "object" ? body.answers : null;
      if (!kind || !answers) return json({ error: "Bad request." }, 400);
      return json(await stub.survey(body.device, kind, answers));
    }
    if (url.pathname === "/api/event") {
      const name = typeof body.name === "string" ? body.name : "";
      if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(name)) return json({ error: "Bad request." }, 400);
      return json(await stub.event(body.device, name, body.day));
    }
    if (url.pathname === "/api/tourney") {
      const res = await stub.tourneyAct(body, /staging/.test(url.hostname));
      return json(res, res.error ? 400 : 200);
    }
    if (url.pathname === "/api/badge") {
      const res = await stub.setBadge(body.device, Number(body.badge));
      return json(res, res.error ? 400 : 200);
    }
    if (url.pathname === "/api/name") {
      const res = await stub.setName(body.device, body.name);
      return json(res, res.error ? 400 : 200);
    }
    return json({ error: "Not found." }, 404);
  } catch (e) {
    return json({ error: "Something went wrong." }, 500);
  }
}
