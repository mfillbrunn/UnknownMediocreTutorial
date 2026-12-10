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

import { DurableObject } from "cloudflare:workers";
import { makeVapid, endpointOk, sendPush } from "./push.js";
import { REMIND_HOUR, REMIND_PAUSE_AFTER, emailOk, tzOk, localNow, sendEmail, confirmEmail, reminderEmail, remindPage } from "./reminders.js";

const MAX_PER_IP_PER_DAY = 8;
const SAME_NETWORK_GAP_MS = 30 * 60 * 1000;
// Networks that skip the "another browser on this network within 30 minutes"
// rule (the network column on the admin page: its first 6 characters).
const EXEMPT_NETS = ["697daa", "09afb0"];
const netExempt = tag => EXEMPT_NETS.some(n => String(tag || "").startsWith(n));
const TOP = 20;
const MIN_MS_PER_GRID = 4000; // nobody reads 16 words, guesses and confirms in under 4s
const MAX_MS = 6 * 60 * 60 * 1000;

// Today in US Eastern time, like the game.
export function easternDate(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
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
const BADGES = [0, 1, 2, 5, 10, 20, 30, 50, 75, 100, 1005, 1010, 1020, 1030, 1050, 1075, 1100, 1200, 1365, 2001]; // 1000 + n: days played; 2001: Lucky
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
    this.sql.exec(`INSERT OR IGNORE INTO people (device, first_day, first_at) SELECT device, MIN(day), MIN(at) FROM scores GROUP BY device`);
    // Speed: one run per device per week; most grids solved, then fewest guesses.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS speed (
      week TEXT NOT NULL, device TEXT NOT NULL, solved INTEGER NOT NULL, guesses INTEGER NOT NULL, time_ms INTEGER NOT NULL,
      ip TEXT NOT NULL, at INTEGER NOT NULL, ranked INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (week, device))`);
    // Week #1 was first keyed by its Monday; the week now starts on Sunday.
    this.sql.exec(`UPDATE OR IGNORE speed SET week = '2026-11-29' WHERE week = '2026-11-30'`);
  }

  submitSpeed({ week, device, solved, guesses, timeMs }, ip, testSite = false) {
    if (week !== easternWeek() && week !== easternWeek(-1)) return { error: "That week isn't open." };
    // From SURVIVAL_FROM the weekly is Survival: up to 25 grids, 3 guesses each, 3 lives, no clock.
    const surv = week >= SURVIVAL_FROM || testSite, grids = surv ? SURVIVAL_GRIDS : SPEED_GRIDS;
    if (!Number.isInteger(solved) || solved < 0 || solved > grids) return { error: "Bad score." };
    if (!Number.isInteger(guesses) || guesses < solved || guesses > (surv ? SURVIVAL_GRIDS * 3 : SPEED_GRIDS * 16)) return { error: "Bad score." };
    if (!Number.isInteger(timeMs) || timeMs < solved * 3000 || timeMs > (surv ? 2 * 60 * 60 * 1000 : SPEED_MAX_MS)) return { error: "Bad time." };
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
    const surv = week >= SURVIVAL_FROM || testSite;
    const order = surv ? `s.solved DESC, s.at` : `s.solved DESC, s.guesses, s.time_ms, s.at`;
    const rows = this.sql.exec(`SELECT s.device, s.solved, s.guesses, s.time_ms AS timeMs, n.name, n.badge FROM speed s
      LEFT JOIN names n ON n.device = s.device WHERE s.week = ? AND s.ranked = 1 ORDER BY ${order} LIMIT ?`, week, TOP).toArray();
    const total = this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ranked = 1`, week).one().n;
    const strip = (r, rank) => ({ rank, name: r.name || "", badge: r.badge || 0, solved: r.solved, guesses: r.guesses, timeMs: r.timeMs, me: r.device === device });
    const top = rows.map((r, i) => strip(r, surv ? rows.findIndex(x => x.solved === r.solved) + 1 : i + 1));
    let me = top.find(r => r.me) || null;
    if (!me && device) {
      const mine = this.sql.exec(`SELECT s.device, s.solved, s.guesses, s.time_ms AS timeMs, s.at, n.name, n.badge FROM speed s
        LEFT JOIN names n ON n.device = s.device WHERE s.week = ? AND s.device = ?`, week, device).toArray()[0];
      if (mine) {
        const ahead = surv ? this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ranked = 1 AND solved > ?`, week, mine.solved).one().n
          : this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week = ? AND ranked = 1 AND (solved > ? OR (solved = ? AND (guesses < ? OR (guesses = ? AND (time_ms < ? OR (time_ms = ? AND at < ?))))))`,
          week, mine.solved, mine.solved, mine.guesses, mine.guesses, mine.timeMs, mine.timeMs, mine.at).one().n;
        me = strip(mine, ahead + 1);
      }
    }
    const nameRow = device ? this.sql.exec(`SELECT name FROM names WHERE device = ?`, device).toArray()[0] : null;
    return { week, total, top, me, name: nameRow?.name || "" };
  }

  submit({ day, device, grids, timeMs, untimed }, ip) {
    // Timer turned off in Settings: no time kept, and never on the board
    // (the player still sees where they'd be, by guesses).
    untimed = untimed === true;
    if (untimed) timeMs = 0;
    // A grid over its guess limit was lost: kept for the stats, never ranked.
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
      day, device, guesses, timeMs, grids.join(","), ip, Date.now(), untimed || soon || (lostGrid(day, grids) && !newToday) ? 0 : 1);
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
    const row = this.sql.exec(`SELECT email, site, status FROM reminders WHERE token = ?`, token).toArray()[0];
    if (!row) return null;
    if (status === "active") this.sql.exec(`UPDATE reminders SET status = 'active', confirmed_at = ?, misses = 0 WHERE token = ?`, Date.now(), token);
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
    if (this.sql.exec(`SELECT COUNT(*) AS n FROM pushes WHERE ip = ? AND created_at > ?`, ip, Date.now() - 3600000).one().n >= 10) return { error: "Too many tries. Try again later." };
    this.sql.exec(`INSERT INTO pushes (endpoint, device, tz, status, ip, created_at) VALUES (?, ?, ?, 'active', ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET device = excluded.device, tz = excluded.tz, status = 'active', misses = 0`, endpoint, device, tz, ip, Date.now());
    return { ok: true };
  }
  // Test site: one push right now, to a phone that has notifications on.
  async pushTest({ device, endpoint }) {
    this.pushTable();
    const row = this.sql.exec(`SELECT endpoint FROM pushes WHERE endpoint = ? AND device = ?`, String(endpoint || ""), device).toArray()[0];
    if (!row) return { error: "Turn on notifications first." };
    const res = await sendPush(row.endpoint, await this.pushVapid()).catch(e => ({ error: e.message }));
    if (res.gone) { this.sql.exec(`DELETE FROM pushes WHERE endpoint = ?`, row.endpoint); return { error: "This phone turned notifications off. Turn them on again." }; }
    return res.error ? { error: "Couldn't send it. Try again in a bit." } : { ok: true };
  }
  pushStop({ endpoint }) {
    this.pushTable();
    this.sql.exec(`DELETE FROM pushes WHERE endpoint = ?`, String(endpoint || ""));
    return { ok: true };
  }

  // Every hour: whoever it's REMIND_HOUR for, and hasn't played today's puzzle yet.
  async remindTick() {
    this.remindTable();
    const day = easternDate();
    const number = Math.round((Date.parse(day) - Date.parse("2026-11-07")) / 86400000) + 1;
    const rows = this.sql.exec(`SELECT * FROM reminders WHERE status = 'active'`).toArray();
    let sent = 0;
    for (const r of rows) {
      const { hour, date } = localNow(r.tz);
      if (hour !== REMIND_HOUR || r.last_sent === date) continue;
      if (this.sql.exec(`SELECT 1 FROM scores WHERE device = ? AND day = ?`, r.device, day).toArray().length) {
        this.sql.exec(`UPDATE reminders SET last_sent = ?, misses = 0 WHERE email = ?`, date, r.email); // played already: no email today
        continue;
      }
      // Played since the last reminder? Otherwise it's one more in a row without a game.
      const played = !r.last_sent_at || this.sql.exec(`SELECT 1 FROM scores WHERE device = ? AND at > ?`, r.device, r.last_sent_at).toArray().length > 0;
      const misses = played ? 0 : r.misses + 1;
      if (misses >= REMIND_PAUSE_AFTER) { this.sql.exec(`UPDATE reminders SET status = 'paused', misses = ? WHERE email = ?`, misses, r.email); continue; }
      const days = this.sql.exec(`SELECT day FROM scores WHERE device = ? ORDER BY day DESC LIMIT 60`, r.device).toArray().map(x => x.day);
      let streak = 0;
      for (let d = easternDate(-1); days.includes(d); d = new Date(Date.parse(d) - 86400000).toISOString().slice(0, 10)) streak++;
      const res = await sendEmail(this.env, { to: r.email, ...reminderEmail(r.site, r.token, { number, streak }) });
      if (res.error) { console.log("reminder failed:", res.error); continue; }
      this.sql.exec(`UPDATE reminders SET last_sent = ?, last_sent_at = ?, misses = ?, sent = sent + 1 WHERE email = ?`, date, Date.now(), misses, r.email);
      sent++;
    }
    // The same for phone notifications.
    this.pushTable();
    const subs = this.sql.exec(`SELECT * FROM pushes WHERE status = 'active'`).toArray();
    let pushed = 0, vapid = null;
    for (const r of subs) {
      const { hour, date } = localNow(r.tz);
      if (hour !== REMIND_HOUR || r.last_sent === date) continue;
      if (this.sql.exec(`SELECT 1 FROM scores WHERE device = ? AND day = ?`, r.device, day).toArray().length) {
        this.sql.exec(`UPDATE pushes SET last_sent = ?, misses = 0 WHERE endpoint = ?`, date, r.endpoint);
        continue;
      }
      const played = !r.last_sent_at || this.sql.exec(`SELECT 1 FROM scores WHERE device = ? AND at > ?`, r.device, r.last_sent_at).toArray().length > 0;
      const misses = played ? 0 : r.misses + 1;
      if (misses >= REMIND_PAUSE_AFTER) { this.sql.exec(`UPDATE pushes SET status = 'paused', misses = ? WHERE endpoint = ?`, misses, r.endpoint); continue; }
      vapid = vapid || await this.pushVapid();
      const res = await sendPush(r.endpoint, vapid).catch(e => ({ error: e.message }));
      if (res.gone) { this.sql.exec(`DELETE FROM pushes WHERE endpoint = ?`, r.endpoint); continue; }
      if (res.error) { console.log("push failed:", res.error); continue; }
      this.sql.exec(`UPDATE pushes SET last_sent = ?, last_sent_at = ?, misses = ?, sent = sent + 1 WHERE endpoint = ?`, date, Date.now(), misses, r.endpoint);
      pushed++;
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
    const first = Object.fromEntries(this.sql.exec(`SELECT device, MIN(day) AS d FROM scores GROUP BY device`).toArray().map(r => [r.device, r.d]));
    const plat = {};
    for (const r of this.sql.exec(`SELECT device, endpoint FROM pushes`).toArray()) plat[r.device] = /apple\.com/.test(r.endpoint) ? "iphone" : /googleapis\.com/.test(r.endpoint) ? "android" : "other";
    for (const r of this.sql.exec(`SELECT device FROM events WHERE name = 'pushpop-shown-steps'`).toArray()) plat[r.device] ||= "iphone";
    const answers = []; // [device, answer, day, phone (if noted)]
    const legacy = { "push-on": "yes", "push-denied": "no", "pushpop-hide": "no", "remind-no": "no", "remind-signup": "email" };
    for (const r of this.sql.exec(`SELECT day, name, device FROM events WHERE name LIKE 'nt-%' OR name IN ('push-on', 'push-denied', 'pushpop-hide', 'remind-no', 'remind-signup')`).toArray()) {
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
      WHERE name LIKE 'push-%' OR name LIKE 'pushpop-%' OR name LIKE 'via-%' OR name LIKE 'remind-%' OR name LIKE 'nt-%' GROUP BY name`).toArray();
    return Object.fromEntries(rows.map(r => [r.name, { people: r.people, days: r.days }]));
  }
  adminSurveyCounts() {
    const rows = this.sql.exec(`SELECT name, COUNT(DISTINCT device) AS n FROM events WHERE name LIKE '%survey-%' GROUP BY name`).toArray();
    const out = {};
    for (const r of rows) { const m = r.name.match(/survey-(shown|enjoyyes|enjoyno|tapyes|tapmaybe|tapno|why|whyskip|accept|decline|skip|sent)-(new|regular|survival)$/); if (m) (out[m[2]] ||= {})[m[1]] = (out[m[2]]?.[m[1]] || 0) + r.n; }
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
  adminBugs() {
    this.bugTable();
    const played = Object.fromEntries(this.sql.exec(`SELECT device, COUNT(*) AS n FROM scores GROUP BY device`).toArray().map(r => [r.device, r.n]));
    return this.sql.exec(`SELECT id, device, at, kind, text, contact, info, done FROM bugs ORDER BY at DESC LIMIT 300`).toArray().map(r => ({ ...r, played: played[r.device] || 0, device: r.device.slice(0, 6) }));
  }
  bugDone(id, done) {
    this.bugTable();
    this.sql.exec(`UPDATE bugs SET done = ? WHERE id = ?`, done ? 1 : 0, id);
    return { ok: true };
  }
  adminSurveys() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS surveys (device TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (device, kind))`);
    // With how many Dailies each has finished by now (they may have kept playing).
    const played = Object.fromEntries(this.sql.exec(`SELECT device, COUNT(*) AS n FROM scores GROUP BY device`).toArray().map(r => [r.device, r.n]));
    return this.sql.exec(`SELECT device, kind, day, at, data FROM surveys ORDER BY at DESC LIMIT 500`).toArray().map(r => ({ ...r, played: played[r.device] || 0, device: r.device.slice(0, 6), data: JSON.parse(r.data) }));
  }

  event(device, name) {
    const day = easternDate();
    const known = this.sql.exec(`SELECT 1 FROM events WHERE day = ? AND name = ? LIMIT 1`, day, name).toArray().length;
    if (!known && this.sql.exec(`SELECT COUNT(DISTINCT name) AS n FROM events WHERE day = ?`, day).one().n >= 300) return { ok: true };
    this.sql.exec(`INSERT OR IGNORE INTO events (day, name, device) VALUES (?, ?, ?)`, day, name, device);
    this.sql.exec(`DELETE FROM events WHERE day < ?`, easternDate(-400));
    return { ok: true };
  }

  // The admin stats for a range of days (owner only).
  adminStats(from, to) {
    const days = [];
    for (let d = from; d <= to && days.length < 120; ) { days.push(d); const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); d = t.toISOString().slice(0, 10); }
    const scores = this.sql.exec(`SELECT day, device, guesses, time_ms AS timeMs, at FROM scores WHERE day >= ? AND day <= ?`, from, to).toArray();
    const visits = this.sql.exec(`SELECT day, device, played, ad FROM visits WHERE day >= ? AND day <= ?`, from, to).toArray();
    const first = Object.fromEntries(this.sql.exec(`SELECT device, first_day FROM people`).toArray().map(r => [r.device, r.first_day]));
    const allPeople = Object.keys(first).length;
    const allFinishers = this.sql.exec(`SELECT COUNT(DISTINCT device) AS n FROM scores`).one().n;
    const speedRuns = this.sql.exec(`SELECT COUNT(*) AS n FROM speed WHERE week >= ? AND week <= ?`, easternWeekOf(from), to).one().n;
    // Minutes past midnight, New York time, of each finish.
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23" });
    const etMinutes = ms => { const p = fmt.formatToParts(new Date(ms)); return (+p.find(x => x.type === "hour").value % 24) * 60 + +p.find(x => x.type === "minute").value; };
    const perDay = days.map(day => {
      const s = scores.filter(r => r.day === day), v = visits.filter(r => r.day === day);
      const bins = new Array(96).fill(0);
      for (const r of s) bins[Math.min(95, Math.floor(etMinutes(r.at) / 15))]++;
      const devices = new Set([...s.map(r => r.device), ...v.map(r => r.device)]);
      return {
        day, finished: s.length, visitors: v.length, played: v.filter(r => r.played).length,
        newPeople: [...devices].filter(d => first[d] === day).length,
        newFinishers: s.filter(r => first[r.device] === day).length,
        avgGuesses: s.length ? s.reduce((a, r) => a + r.guesses, 0) / s.length : null,
        avgTime: s.length ? s.reduce((a, r) => a + r.timeMs, 0) / s.length : null,
        bins
      };
    });
    const finishers = new Set(scores.map(r => r.device));
    const daysPlayed = {};
    for (const r of scores) (daysPlayed[r.device] ||= new Set()).add(r.day);
    const times = scores.map(r => r.timeMs).sort((a, b) => a - b);
    const visitorsInRange = new Set(visits.map(r => r.device));
    // Visitors who didn't come from an ad (filled in with the ads below).
    const noAd = { ad: "", visitors: 0, played: 0, finished: 0, newPeople: 0 };
    // The key moments per day (the same ones GoatCounter gets).
    const keyNames = ["splash-play", "started", "finished", "tutorial-start", "tutorial-done", "shared", "arrive-friend"];
    const keyEvents = this.sql.exec(`SELECT day, name, COUNT(*) AS n FROM events WHERE day >= ? AND day <= ? AND name IN (${keyNames.map(() => "?").join(",")}) GROUP BY day, name`, from, to, ...keyNames).toArray();
    const events = this.sql.exec(`SELECT name, COUNT(DISTINCT device) AS players, COUNT(*) AS playerDays FROM events WHERE day >= ? AND day <= ? GROUP BY name ORDER BY players DESC, name`, from, to).toArray();
    const eventsStart = this.sql.exec(`SELECT MIN(day) AS d FROM events`).one().d;
    // Where new players stop: each browser first seen in the range (from when
    // the events began), on that first day, and the furthest step it reached.
    const funnel = (() => {
      if (!eventsStart) return null;
      const lo = from > eventsStart ? from : eventsStart;
      if (lo > to) return null;
      // New players get tips on the real grid 1 (since Dec 4): pick, guess, cross one out.
      const STEPS = ["arrived", "splash-play", "tutorial-start", "welcome-closed", "tutorial-at-guess", "started", "tutorial-at-free", "solved-grid-1", "solved-grid-2", "finished"];
      // Ad visitors may first get the ad's own puzzle (since Dec 4): its steps come before the Daily's.
      const AD_STEPS = ["arrived", "splash-play", "adpuzzle-start", "adpuzzle-picked", "adpuzzle-guessed", "adpuzzle-solved", "adpuzzle-next", ...STEPS.slice(2)];
      const firstDay = `JOIN people p ON p.device = x.device AND x.day = p.first_day WHERE p.first_day >= ? AND p.first_day <= ?`;
      const people = this.sql.exec(`SELECT x.device, x.played, x.ad FROM visits x ${firstDay}`, lo, to).toArray();
      const did = {};
      for (const e of this.sql.exec(`SELECT x.device, x.name FROM events x ${firstDay}`, lo, to).toArray()) (did[e.device] ||= new Set()).add(e.name);
      const finished = new Set(this.sql.exec(`SELECT x.device FROM scores x ${firstDay}`, lo, to).toArray().map(r => r.device));
      const groups = {};
      const add = (key, has, played, done, skipped) => {
        const steps = key === "all" || key === "noad" || key.startsWith("ab:") ? STEPS : AD_STEPS;
        const g = groups[key] ||= { name: key, steps, n: 0, reached: steps.map(() => 0), stopped: steps.map(() => 0), skipped: 0 };
        const flags = steps.map(step => step === "arrived" ? true : step === "splash-play" ? played || has.has(step) : step === "finished" ? done
          : step === "adpuzzle-start" ? [...has].some(n => n.startsWith("adpuzzle-")) : has.has(step));
        const furthest = flags.lastIndexOf(true);
        g.n++; g.stopped[furthest]++; if (skipped) g.skipped++;
        flags.forEach((f, i) => { if (f) g.reached[i]++; });
      };
      for (const p of people) {
        const has = did[p.device] || new Set();
        const skipped = [...has].some(n => n.startsWith("tutorial-skip"));
        const args = [has, !!p.played, finished.has(p.device), skipped];
        add("all", ...args);
        add(p.ad ? "ads" : "noad", ...args);
        if (p.ad) add("ad:" + p.ad, ...args);
        if ([...has].some(n => n.startsWith("adpuzzle-"))) add("adpuzzle", ...args);
        // The welcome card A/B test: long how-to card vs a short one.
        if (has.has("ab-welcome-long")) add("ab:long", ...args);
        if (has.has("ab-welcome-short")) add("ab:short", ...args);
      }
      return { from: lo, steps: STEPS, groups: Object.values(groups) };
    })();
    return {
      from, to, days: perDay, allPeople, allFinishers, speedRuns, events, eventsStart, keyEvents, noAd, funnel,
      finishes: scores.length, uniqueFinishers: finishers.size, uniqueVisitors: new Set([...visitorsInRange, ...finishers]).size,
      newInRange: Object.values(first).filter(d => d >= from && d <= to).length,
      returning: [...finishers].filter(d => first[d] && first[d] < from).length,
      multiDay: Object.values(daysPlayed).filter(set => set.size >= 2).length,
      avgGuesses: scores.length ? scores.reduce((a, r) => a + r.guesses, 0) / scores.length : null,
      medianTime: times.length ? times[Math.floor(times.length / 2)] : null,
      visitsStart: this.sql.exec(`SELECT MIN(day) AS d FROM visits`).one().d,
      // Retention: of the players first seen on a day, how many came back
      // (opened the game or finished) the next day, within 7 and within 14 days.
      retention: (() => {
        const addDays = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
        const until = addDays(to, 14), today = easternDate();
        const active = new Set([
          ...this.sql.exec(`SELECT day, device FROM scores WHERE day >= ? AND day <= ?`, from, until).toArray(),
          ...this.sql.exec(`SELECT day, device FROM visits WHERE day >= ? AND day <= ?`, from, until).toArray()
        ].map(r => r.day + "|" + r.device));
        const cohorts = {};
        for (const [device, day] of Object.entries(first)) if (day >= from && day <= to) (cohorts[day] ||= []).push(device);
        const back = (devs, d0, a, b) => devs.filter(dev => { for (let k = a; k <= b; k++) if (active.has(addDays(d0, k) + "|" + dev)) return true; return false; }).length;
        // Who finished on their first day (the warmer half of a cohort).
        const firstFin = new Set(this.sql.exec(`SELECT s.device, s.day FROM scores s JOIN people p ON p.device = s.device AND s.day = p.first_day WHERE p.first_day >= ? AND p.first_day <= ?`, from, to).toArray().map(r => r.day + "|" + r.device));
        return days.map(day => {
          const devs = cohorts[day] || [];
          const fins = devs.filter(dev => firstFin.has(day + "|" + dev));
          const ready = n => addDays(day, n) <= today; // that window has started
          const done = n => addDays(day, n) < today;   // and is over
          return { day, size: devs.length,
            d1: devs.length && ready(1) ? back(devs, day, 1, 1) : null, d1Done: done(1),
            d7: devs.length && ready(1) ? back(devs, day, 1, 7) : null, d7Done: done(7),
            d14: devs.length && ready(1) ? back(devs, day, 1, 14) : null, d14Done: done(14),
            fin: fins.length, f1: fins.length && ready(1) ? back(fins, day, 1, 1) : null, f7: fins.length && ready(1) ? back(fins, day, 1, 7) : null };
        });
      })(),
      // Guesses needed on each grid, over everyone who finished in the range.
      gridDist: (() => {
        const rows = this.sql.exec(`SELECT grids FROM scores WHERE day >= ? AND day <= ? AND grids IS NOT NULL`, from, to).toArray()
          .map(r => String(r.grids).split(",").map(Number)).filter(g => g.length === 3 && g.every(n => n >= 1));
        return { players: rows.length, grids: [0, 1, 2].map(i => rows.map(g => g[i])), rows };
      })(),
      // Each ad: its visitors that day, how many pressed Play, how many finished.
      ads: (() => {
        const done = new Set(scores.map(r => r.day + "|" + r.device)), out = {};
        for (const v of visits) {
          if (!v.ad) { const a = noAd; a.visitors++; if (v.played) a.played++; if (done.has(v.day + "|" + v.device)) a.finished++; if (first[v.device] === v.day) a.newPeople++; continue; }
          const a = out[v.ad] ||= { ad: v.ad, visitors: 0, played: 0, finished: 0, newPeople: 0 };
          a.visitors++; if (v.played) a.played++; if (done.has(v.day + "|" + v.device)) a.finished++; if (first[v.device] === v.day) a.newPeople++;
        }
        return Object.values(out).sort((a, b) => b.visitors - a.visitors);
      })()
    };
  }

  // For the owner's admin page only (never sent to players).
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
        LEFT JOIN names n ON n.device = s.device WHERE s.week = ? ORDER BY s.solved DESC, s.guesses, s.time_ms, s.at`, week).toArray();
    }
    return out;
  }
  adminRemoveSpeed(week, device) {
    this.sql.exec(`DELETE FROM speed WHERE week = ? AND device = ?`, week, device);
    return { ok: true };
  }
  adminRemove(day, device) {
    this.sql.exec(`DELETE FROM scores WHERE day = ? AND device = ?`, day, device);
    return { ok: true };
  }

  setName(device, raw) {
    const { name, error } = cleanName(raw);
    if (error) return { error };
    this.sql.exec(`INSERT INTO names (device, name) VALUES (?, ?) ON CONFLICT(device) DO UPDATE SET name = excluded.name`, device, name);
    this.sql.exec(`DELETE FROM names WHERE device = ? AND name = '' AND badge = 0`, device);
    return { ok: true, name };
  }

  // A badge to show next to the name: one of the achievements, and only for
  // a browser that has finished a Daily (badges are earned by playing).
  setBadge(device, badge) {
    if (!BADGES.includes(badge)) return { error: "Bad badge." };
    if (badge && !this.sql.exec(`SELECT 1 FROM scores WHERE device = ? LIMIT 1`, device).toArray().length) return { error: "Finish a Daily first." };
    this.sql.exec(`INSERT INTO names (device, name, badge) VALUES (?, '', ?) ON CONFLICT(device) DO UPDATE SET badge = excluded.badge`, device, badge);
    this.sql.exec(`DELETE FROM names WHERE device = ? AND name = '' AND badge = 0`, device);
    return { ok: true, badge };
  }

  board(day, device) {
    const rows = this.sql.exec(`SELECT s.device, s.guesses, s.time_ms AS timeMs, s.grids, n.name, n.badge FROM scores s
      LEFT JOIN names n ON n.device = s.device WHERE s.day = ? AND s.ranked = 1 ORDER BY s.guesses, s.time_ms, s.at LIMIT ?`, day, TOP).toArray();
    const total = this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE day = ? AND ranked = 1`, day).one().n;
    const strip = (r, rank) => ({ rank, name: r.name || "", badge: r.badge || 0, guesses: r.guesses, timeMs: r.timeMs, grids: r.grids.split(",").map(Number), me: r.device === device,
      ...(r.ranked === 0 && lostGrid(day, r.grids.split(",").map(Number)) ? { lost: true } : {}) });
    const top = rows.map((r, i) => strip(r, i + 1));
    let me = top.find(r => r.me) || null;
    if (!me && device) {
      const mine = this.sql.exec(`SELECT s.device, s.guesses, s.time_ms AS timeMs, s.grids, s.at, s.ranked, n.name, n.badge FROM scores s
        LEFT JOIN names n ON n.device = s.device WHERE s.day = ? AND s.device = ?`, day, device).toArray()[0];
      if (mine) {
        // No time (timer off): the place by guesses alone.
        const untimed = mine.timeMs === 0;
        const ahead = untimed ? this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE day = ? AND ranked = 1 AND guesses < ?`, day, mine.guesses).one().n
          : this.sql.exec(`SELECT COUNT(*) AS n FROM scores WHERE day = ? AND ranked = 1 AND (guesses < ? OR (guesses = ? AND (time_ms < ? OR (time_ms = ? AND at < ?))))`,
          day, mine.guesses, mine.guesses, mine.timeMs, mine.timeMs, mine.at).one().n;
        // An unranked score still shows its place, to its own player only.
        me = { ...strip(mine, ahead + 1), ...(untimed ? { untimed: true } : {}) };
      }
    }
    const nameRow = device ? this.sql.exec(`SELECT name FROM names WHERE device = ?`, device).toArray()[0] : null;
    // Everyone's average today (ranked scores), per grid and in total.
    const all = this.sql.exec(`SELECT grids FROM scores WHERE day = ? AND ranked = 1`, day).toArray().map(r => r.grids.split(",").map(Number));
    const sum = all.reduce((acc, g) => acc.map((v, i) => v + (g[i] || 0)), [0, 0, 0]);
    const avg = all.length ? { n: all.length, grids: sum.map(v => v / all.length), total: sum.reduce((a, b) => a + b, 0) / all.length } : { n: 0 };
    return { day, total, top, me, name: nameRow?.name || "", avg };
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
      return json(await (speed ? stub.speedBoard(day, who, /staging/.test(url.hostname)) : stub.board(day, who)));
    }
    // Reminder emails' links: confirm, and stop (also one-click POST from mail apps).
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
    if (url.pathname === "/api/push/test" && /staging/.test(url.hostname)) return json(await stub.pushTest(body));
    if (url.pathname === "/api/remind") {
      const res = await stub.remindSignup(body, url.origin, ip);
      return json(res, res.error ? 400 : 200);
    }
    if (url.pathname === "/api/score") {
      const res = await (body.game === "speed" ? stub.submitSpeed(body, ip, /staging/.test(url.hostname)) : stub.submit(body, ip));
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
      const kind = ["new", "regular", "survival"].includes(body.kind) ? body.kind : "";
      const answers = body.answers && typeof body.answers === "object" ? body.answers : null;
      if (!kind || !answers) return json({ error: "Bad request." }, 400);
      return json(await stub.survey(body.device, kind, answers));
    }
    if (url.pathname === "/api/event") {
      const name = typeof body.name === "string" ? body.name : "";
      if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(name)) return json({ error: "Bad request." }, 400);
      return json(await stub.event(body.device, name));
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
