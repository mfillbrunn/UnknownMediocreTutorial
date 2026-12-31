// client/daily-pick.js — Unstruck: three shared puzzles a day, played once.
//
// Each puzzle is sixteen five-letter words in a 4x4 grid, one of them the
// secret. Select a word and confirm it, and the panel below shows Wordle
// feedback for it; exclude the words that feedback rules out, then pick again,
// until the secret is picked. Solving one moves on to the next; the score is
// the total number of guesses across all three. The puzzles come from the
// date in US Eastern time alone (no server state), and progress is kept in
// localStorage under that date, so it resets daily at midnight Eastern and
// can't be replayed.
// It needs no server API, account or Supabase: the word list is a static file.
//
// The same script runs inside the main site (opened from the game choice
// screen) and on its own page, unstruck/index.html, which marks its <body> with
// data-unstruck-standalone and starts the game straight away. The game's markup
// is built here so both pages share it; a <script data-words="..."> attribute
// says where the word list lives relative to the page, and data-media where
// the weekly game's pictures live (unstruck-media/, built by
// scripts/build-unstruck-media.js).
//
// Two games share all of this: the Daily (three word grids, new every day)
// and the Weekly (three picture grids: flags, animals, food, new every
// Monday). In the Weekly each picture is reduced to a small grid of colors,
// and those color cells play the part of letters: same color in the same
// cell is green, a color found elsewhere in the secret picture is yellow.

(function () {
  const WORD_COUNT = 16;
  // From this day on, a Daily grid would have 18 words (a full 4 x 5 block
  // around the middle spot). Switched off: every grid has 16, in four
  // straight columns with empty space either side of the middle spot.
  const BIG_GRID_FROM = "9999-12-31";
  const BIG_GRID = 25; // the Big grid (test lab): 5 x 5 words, the guess spot underneath
  // The practice grid, the same for everyone.
  const PRACTICE_WORDS = 16;
  const PUZZLE_COUNT = 3;
  // Par for the whole day's three grids, for the golf verdict at the end.
  const DAY_PAR = 8; // the typical score (median of real players)
  // How long a solved grid stays up (the feedback flip and the little
  // celebration) before the next grid or the scorecard.
  // ?video: for screen recordings (TikTok, Reels). Fresh grids like ?demo
  // (nothing counted), each tap drawn as a circle, no clock or header
  // buttons, and a solved grid holds a little longer before the next.
  const VIDEO = (() => { try { return new URLSearchParams(location.search).has("video"); } catch (e) { return false; } })();
  const ADVANCE_MS = VIDEO ? 3800 : 2600;
  const STORE_KEY = "umt.dailyPick.v10";
  // Finished days, kept for good (not reset with STORE_KEY): streaks and stats.
  const HISTORY_KEY = "umt.winnow.history"; // named from an earlier name of the game; kept so stats carry over
  // Puzzle #1 is the first Unstruck day; the number counts days from there.
  const LAUNCH_DATE = "2026-11-07";
  const WORDS_URL = document.currentScript?.dataset.words || "wordlists/daily-pick-words.txt";
  const MEDIA_URL = document.currentScript?.dataset.media || "unstruck-media/";
  // /lab on the test site: its own page for the test lab (see openLab).
  const LAB_PAGE = "lab" in (document.currentScript?.dataset || {});
  // Accounts (test site): the Supabase project, and its public "anon" key. That
  // key is made to sit in the page; row-level security keeps each save private.
  const SB_URL = "";
  const SB_KEY = "";
  const SB_AUTH_KEY = "umt-auth"; // (not umt.*: never copied between devices)
  const SB_LIB = (() => { try { return new URL("supabase-2.45.4.js", document.currentScript.src).href; } catch (e) { return ""; } })();
  // The words a typed guess may be (Grid 4 "Type a word"): next to the word list.
  const GUESSES_URL = WORDS_URL.split("?")[0].replace(/[^/]*$/, "guesses.txt");
  // Weekly puzzle #1 is the week starting Monday 9 November 2026.
  const WEEKLY_LAUNCH = "2026-11-09";
  // The Weekly's three grids: flag pictures, rows of five paint colors, and
  // words with alphabet arrows.
  const WEEKLY_KINDS = ["flags", "colors", "arrows"];
  // The kinds drawn from the picture catalog (unstruck-media/weekly.json).
  const PIC_KINDS = ["flags", "animals", "food"];
  // Switches the Weekly (its button on the Daily's results, its rules and
  // credits) on or off; keep it in step with WEEKLY in scripts/build-unstruck.js.
  const WEEKLY_ENABLED = true;
  // Speed: as many of the day's ten grids (all with full feedback) as you can
  // solve in three minutes; every guess, right or wrong, costs two seconds.
  // Switches Speed (its button on the Daily's results and its rules) on or off.
  const SPEED_ENABLED = true;
  // The archive page (/archive, behind a password on the server) sets
  // data-archive on this script: past days' Dailies, played from a list.
  const ARCHIVE = "archive" in (document.currentScript?.dataset || {});
  let archiveDate = null; // the past day being played
  // Arrived from a friend's shared result: their score and the day it was for.
  const FRIEND = (() => {
    try {
      const q = new URLSearchParams(location.search);
      const g = +q.get("g"), n = +q.get("n");
      // n (the puzzle number) was in older links; newer ones leave it out.
      return g >= 3 && g <= 48 ? { score: g, day: n > 0 ? n : null } : null;
    } catch (e) { return null; }
  })();
  // Shows the Experimental button (Speed, Flags / Colors / Arrows) on the
  // Daily's results, and its paragraphs in How to play. Hidden for now.
  const EXPERIMENTAL_BUTTON = false;
  // "Past games" on the Daily's results: replay any of the last few days
  // (they count apart, like the archive: no streak, no stats).
  // The last ten days, for everyone.
  const PAST_DAYS = 10;
  // Experimental's third set: the Daily's three rules on smaller grids of 12 words.
  const MINI_ENABLED = false;
  const MINI_WORDS = 12;
  // Experimental's second set: One letter, Autopilot, Pick two.
  const TWISTS_ENABLED = true;
  const TWIST_KINDS = ["oneletter", "auto", "choice"];
  // Grids won by striking out everything but the secret (the game, not the
  // player, chooses which words get guessed, and never the secret).
  const ELIM_KINDS = ["auto", "choice"];
  // Autopilot's gap between its guesses: 10 seconds each.
  const autoGap = () => 10000;
  // A grid lost (the secret struck out, nothing left to guess) counts as this many guesses.
  const LOST_SCORE = 16;
  // Daily grids 1-3 have a guess limit (from CAPS_FROM). Run out and the grid
  // is lost; it then counts as its limit + CAP_PENALTY.
  const GRID_CAPS = [5, 5, 9];
  const CAPS_FROM = "2026-12-06";
  const CAP_PENALTY = 2;
  // The Experimental sets (each grid has a kind, and its own rule card).
  const SET_GAMES = ["weekly", "twists", "sunday"];
  // The test copy of the site (play-staging…, or a local copy): new things show there first.
  const TEST_SITE = /(^|[.-])staging[.-]|^localhost$|^127\.0\.0\.1$/.test(location.hostname);
  // Test site: ?new shows the game as a brand-new player sees it on the live site
  // (?new=2: tutorial 2, "solve"; ?new=3: tutorial 3, "short": one short game, then today's; ?new=4: tutorial 4, "easy": the old tips, and grid 1's feedback on all three grids on the first day; ?new or ?new=live: what new players get on the live site; ?new=1: the old one, with the usual three grids; ?new=day2, ?new=day3: the same player on their second or third day; ?new=5: "direct", the same without the welcome card; ?new=card, tips or new: the older ones being tested). This browser's game
  // data is put aside first (same browser id), before anything here reads it;
  // "Back to my own game" puts it back (testRestore).
  const TEST_BACKUP_KEY = "unstruck-test.backup"; // (not umt.*: never synced)
  const GAME_PAGE = TEST_SITE && !LAB_PAGE && !("archive" in (document.currentScript?.dataset || {})) && !!document.body?.hasAttribute("data-unstruck-standalone");
  if (GAME_PAGE) try {
    const as = new URLSearchParams(location.search).get("new");
    if (as !== null) {
      const keys = Object.keys(localStorage).filter(k => k.startsWith("umt.") && k !== "umt.unstruck.device"); // (settings too go back to the defaults a new player has)
      if (!localStorage.getItem(TEST_BACKUP_KEY)) localStorage.setItem(TEST_BACKUP_KEY, JSON.stringify(Object.fromEntries(keys.map(k => [k, localStorage.getItem(k)]))));
      keys.forEach(k => localStorage.removeItem(k));
      localStorage.removeItem("unstruck-lab.speed");
      if (/^([a-d]|b[1-4])$/i.test(as)) localStorage.setItem("umt.unstruck.still", as.toLowerCase()); // (the welcome cards without animation)
      if (as === "day2" || as === "day3") {
        const ago = n => new Date(Date.now() - n * 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
        const day = easy => ({ score: 7, time: 200, grids: [3, 2, 2], gridTimes: [80, 60, 60], easy });
        localStorage.setItem("umt.unstruck.onboard", "easy");
        localStorage.setItem("umt.unstruck.tutorialSeen", "1");
        localStorage.setItem("umt.unstruck.rulesSeen", as === "day2" ? `{"full":1}` : `{"full":1,"split":1}`);
        localStorage.setItem("umt.winnow.history", JSON.stringify(as === "day2" ? { [ago(1)]: day(true) } : { [ago(2)]: day(true), [ago(1)]: day(2) }));
      }
      history.replaceState(null, "", `${location.pathname}?onboard=${as === "2" ? "solve" : as === "3" ? "short" : as === "4" ? "easy" : as === "5" ? "direct" : as === "1" ? "live" : ["card", "tips", "new", "solve", "short", "easy", "direct"].includes(as) ? as : "easy"}${location.hash}`); // (the hash can carry the feedback chat's code)
    }
  } catch (e) { /* storage blocked */ }
  const SPEED_GRIDS = 10;
  // From SURVIVAL_FROM the weekly event is Survival: the same 25 grids for
  // everyone (feedback cycles grid 1, 2, 1, 2, 3), at most 3 guesses each;
  // miss the 3rd and the run is over. Score: grids survived.
  const SURVIVAL_FROM = "2026-12-07";
  const SURVIVAL_GRIDS = 25;
  const SURVIVAL_CAP = 3;
  const SURVIVAL_LEVELS = [0, 1, 2]; // feedback cycles grid 1, 2, 3
  // A missed grid costs a life; the run ends with the last one. From SURVIVAL_V2_FROM
  // (and always on the test site): one life, and fewer guesses as the run goes on
  // (grids 1-3 get 5, 4-6 get 4, 7-9 get 3, every grid after that 2). The week
  // before keeps 3 lives and 3 guesses, so a run in progress isn't changed.
  const SURVIVAL_V2_FROM = "2026-12-14";
  const survLives = () => (TEST_SITE || (state?.date || speedWeek(today())) >= SURVIVAL_V2_FROM ? 1 : 3);
  const survivalCap = i => (survLives() === 1 ? (i < 3 ? 5 : i < 6 ? 4 : i < 9 ? 3 : 2) : SURVIVAL_CAP);
  // The Tournament (test site first): a week of 1-on-1 matches, each 3 new
  // grids in 5 minutes, fewest guesses wins (the server side: worker/tourney.js).
  // The weekly event from ROTATION_FROM: these take turns, a new one every Monday, each with
  // its own count (the same list is in worker/events.js; change both).
  const ROTATION_FROM = "2026-12-28";
  const ROTATION = ["survival", "tourney", "climb", "neg"];
  const rotationOf = week => (week >= ROTATION_FROM ? ROTATION[Math.round((Date.parse(week) - Date.parse(ROTATION_FROM)) / 604800000) % ROTATION.length] : "");
  // A tournament week (its Monday) -> its number: the first was the week of Dec 14.
  const TOURNEY_WEEKS = { "2026-12-14": 1 };
  for (let k = 0, n = 2; k < 260; k++) {
    const week = new Date(Date.parse(ROTATION_FROM) + k * 604800000).toISOString().slice(0, 10);
    if (rotationOf(week) === "tourney") TOURNEY_WEEKS[week] = n++;
  }
  // From CLIMB_FROM the weekly event is Climb: 8 grids that grow (2, 6, 10, ... 30 words). The 2-word
  // grid has full colors; from the 6-word one the feedback cycles grid 1, 2, 3 (full colors, split,
  // counts), so the 30-word grid is full colors too. No clock, no guess limit;
  // the score is the total guesses (fewer is better).
  const CLIMB_FROM = "2026-12-21";
  const climbName = () => "TINY";
  const CLIMB_SIZES = [2, 6, 10, 14, 18, 22, 26, 30];
  const climbLevel = i => (i === 0 ? 0 : (i - 1) % 3);
  const MATCH_MS = 5 * 60 * 1000;
  const TOURNEY_WINS_KEY = "umt.unstruck.tourneyWins";
  const LAB_MONDAY = "2026-12-14"; // a practice tournament's grids count from this Monday
  let matchRun = null; // the match being played: { week, id, seed, day0, number, lab, opp, standin, startedAt }
  // Test lab (test site): a fresh Survival or Speed run, apart from the real week's.
  let labRun = null; // { event: "survival" | "speed", seed }
  let labNext = false;
  const isClimb = week => (labRun ? labRun.event === "climb" : !!week && week >= CLIMB_FROM && (week < ROTATION_FROM || rotationOf(week) === "climb"));
  const isNeg = week => !labRun && !!week && rotationOf(week) === "neg";
  const isSurvival = week => (labRun ? labRun.event === "survival" : !!week && !isClimb(week) && !isNeg(week) && (week >= SURVIVAL_FROM || TEST_SITE)); // the test site has Survival already
  // The weekly event's name this week (or for a given week).
  const weekName = (week = speedWeek(today())) => (labRun ? ({ survival: "Survival", climb: climbName(week) }[labRun.event] || "Speed") : TOURNEY_WEEKS[week] ? "Tournament"
    : isClimb(week) ? climbName(week) : isNeg(week) ? "Negative" : isSurvival(week) || eventPaused(week) ? "Survival" : "Speed");
  const tourneyNow = () => !!TOURNEY_WEEKS[speedWeek(today())];
  // Sunday Dec 6: no weekly event ("preparing"); Survival #1 starts Monday Dec 7.
  // (The test site keeps Survival playable.)
  const EVENT_PAUSE = "2026-12-06";
  const eventPaused = (week = speedWeek(today())) => !TEST_SITE && week === EVENT_PAUSE;
  const SPEED_MS = 180000;
  const SPEED_PENALTY_MS = 2000;
  const SPEED_ADVANCE_MS = 1100;

  let puzzles = null; // [{ answer, words }]
  let state = null; // { date, rounds: [{ guesses: [], struck: [], solved }] }
  let current = 0; // index of the puzzle on screen
  let advanceTimer = null;
  // The clock runs from the moment Unstruck opens until the last grid is
  // solved, only while Unstruck is on screen. state.elapsed holds the time
  // banked so far; runningSince is when the current stretch began.
  let runningSince = null;
  let ticker = null;
  // Each tap moves a word one step round: normal -> struck out -> selected
  // -> normal. One word at a time can be selected; the Guess button submits it.
  let selected = "";
  // The word just tapped, so only it plays its little animation.
  let toggled = null; // { word, kind: "struck" | "selected" | "freed" }
  // Set for the one render right after a guess, so only then the feedback
  // tiles flip in (and celebrate, when it was the secret).
  let revealing = false;

  // Which game is on screen; the other one's puzzles and state wait in slots.
  let game = "daily";
  const slots = { daily: { puzzles: null, state: null }, weekly: { puzzles: null, state: null }, speed: { puzzles: null, state: null }, twists: { puzzles: null, state: null }, mini: { puzzles: null, state: null }, archive: { puzzles: null, state: null }, sunday: { puzzles: null, state: null }, bonus: { puzzles: null, state: null }, match: { puzzles: null, state: null } };
  let catalog = null; // the Weekly's pictures, loaded the first time it's opened

  // Daily play or the practice grid. Practice swaps its own one-grid puzzle
  // and state in; the day's are parked in dailyPuzzles / dailyState meanwhile.
  let playMode = "daily";
  let wordList = null;
  let dailyPuzzles = null;
  let dailyState = null;
  // The practice grid is the same for everyone, always: a fixed seed.
  const PRACTICE_SEED = "whittle-practice-1"; // keep: changing it changes the practice grid

  // Player settings, kept on the device.
  const SETTINGS_KEY = "umt.whittle.settings"; // named from when the game was Whittle; kept so settings carry over
  // Dark is the default look; the switch in ? turns on the paper (light) look.
  // layout: where the feedback / guessing spot is ("middle" of the board or
  // "bottom", under it). input: how a guess is picked ("drag" a word to that
  // spot, or "tap": once crosses out, twice picks, three times clears, then
  // the Guess button in that spot).
  // firstPick (Tap mode): a grid's first guess picked with "double" taps like
  // every other pick (once crosses out, twice picks), or a "single" tap.
  let settings = { colorblind: false, light: false, layout: "bottom", input: "tap", firstPick: "double", boardGrids: false, boardAvg: false, autoX: false, haptic: true, swipe: true, timer: "on" };
  try { settings = { ...settings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY)) }; } catch (e) { /* defaults */ }
  const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* private mode */ } };
  // Color-blind mode swaps green/yellow for orange/blue (as Wordle's high
  // contrast mode does); the words for the colors follow.
  const colorName = which => (settings.colorblind ? { hit: "orange", near: "blue" } : { hit: "green", near: "yellow" })[which];
  const SPLIT_FILL = "linear-gradient(135deg, var(--dp-hit) 0 49%, rgba(0,0,0,.2) 49% 51%, var(--dp-near) 51% 100%)";

  const $ = id => document.getElementById(id);
  // The day turns over at midnight US Eastern time (daylight saving
  // included), for everyone wherever they are. "en-CA" formats as YYYY-MM-DD.
  const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
  const today = () => dayFormat.format(new Date());

  // Whole days between two YYYY-MM-DD dates.
  const dayIndex = date => Math.round(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400000);
  const addDays = (date, n) => new Date((dayIndex(date) + n) * 86400000).toISOString().slice(0, 10);
  const DEMO = VIDEO || (() => { try { return new URLSearchParams(location.search).has("demo"); } catch (e) { return false; } })();
  // (Never a Sunday: those are themed specials.)
  const DEMO_DATE = (d => (new Date(`${d}T12:00:00Z`).getUTCDay() === 0 ? addDays(d, 1) : d))(addDays("2090-01-01", Math.floor(Math.random() * 3650)));
  const puzzleNumber = date => dayIndex(date) - dayIndex(LAUNCH_DATE) + 1;
  // The Monday that starts the week a date is in (Eastern time, like the day).
  // ---- The Speed pass: sharing your Daily score unlocks Speed (a fresh
  // set every day) until the week turns over on Monday; a friend who comes
  // in from a shared link gets that day's Speed free, as a taste.
  const SPEED_PASS_KEY = "umt.unstruck.speedPass";
  const SPEED_GIFT_KEY = "umt.unstruck.speedGift";
  const ARRIVED_SHARED = (() => { try { return new URLSearchParams(location.search).get("ref") === "share"; } catch (e) { return false; } })();
  const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };
  // (Since Dec 4 there's no lock: Speed is open to everyone, no share needed.)
  const speedPassOwn = () => true;
  const speedGift = () => store.get(SPEED_GIFT_KEY) === today();
  // On everywhere (it was tried on the Vowel Play site first).
  const passOn = () => true;
  const speedUnlocked = () => passOn() && (speedPassOwn() || speedGift());
  // Speed's week runs Sunday to Saturday (it turns over at midnight New
  // York time going into Sunday). Its first week, Speed #1, began Nov 29.
  const SPEED_LAUNCH_WEEK = "2026-11-29";
  // From WEEK_MONDAYS the weekly event runs Monday to Sunday (Survival); Speed #2
  // (from Dec 6) runs on until then.
  const WEEK_MONDAYS = "2026-12-07";
  const speedWeek = date => (date >= WEEK_MONDAYS ? weekStart(date) : date === "2026-12-06" ? "2026-12-06"
    : addDays(date, -new Date(dayIndex(date) * 86400000).getUTCDay()));
  const msUntilNextSpeed = () => { const w = speedWeek(today()); let k = 1; while (k < 14 && speedWeek(addDays(today(), k)) === w) k++; return msUntilNextDay() + (k - 1) * 86400000; };
  // Speed, Survival and Climb each count their own weeks from #1.
  const speedNumber = week => {
    const count = is => { let n = 0; for (let w = SURVIVAL_FROM; w <= week; w = addDays(w, 7)) if (is(w)) n++; return Math.max(1, n); };
    if (TOURNEY_WEEKS[week]) return TOURNEY_WEEKS[week];
    if (isClimb(week)) return count(isClimb);
    if (isNeg(week)) return count(isNeg);
    if (week >= SURVIVAL_FROM) return count(w => isSurvival(w) && !TOURNEY_WEEKS[w]);
    return Math.max(1, Math.floor((dayIndex(week) - dayIndex(SPEED_LAUNCH_WEEK)) / 7) + 1);
  };
  const weekStart = date => addDays(date, -((new Date(dayIndex(date) * 86400000).getUTCDay() + 6) % 7));
  const weekNumber = date => Math.round((dayIndex(date) - dayIndex(WEEKLY_LAUNCH)) / 7) + 1;

  // Milliseconds until the next midnight in New York. Most days that's 24h
  // after the last one; on a daylight-saving change day it's an hour off, so
  // the guess is nudged until the date flips exactly there.
  function msUntilNextDay() {
    const now = Date.now();
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23"
    }).formatToParts(new Date(now)).map(part => [part.type, part.value]));
    const intoDay = (+parts.hour * 3600 + +parts.minute * 60 + +parts.second) * 1000;
    let next = now + 86400000 - intoDay;
    const dateAt = t => dayFormat.format(new Date(t));
    const todayNow = dateAt(now);
    if (dateAt(next) === todayNow) next += 3600000;
    else if (dateAt(next - 3600000) !== todayNow) next -= 3600000;
    return Math.max(0, next - now);
  }

  // Until next Monday's midnight in New York.
  function msUntilNextWeek() {
    const daysLeft = (7 - (new Date(dayIndex(today()) * 86400000).getUTCDay() + 6) % 7) % 7 || 7;
    return msUntilNextDay() + (daysLeft - 1) * 86400000;
  }

  // What changes between the two games. period() is the key the saved
  // progress belongs to (today, or this week's Monday); step is how far
  // apart two periods in a streak are.
  const GAMES = {
    daily: {
      storeKey: STORE_KEY, historyKey: HISTORY_KEY, par: DAY_PAR, step: 1,
      period: () => today(), number: puzzleNumber, title: "Unstruck", unit: "day", scoreLabel: "guesses today",
      next: () => msUntilNextDay(), nextLabel: "Next puzzle in"
    },
    weekly: {
      storeKey: "umt.unstruck.weekly.v4", historyKey: "umt.unstruck.weeklyHistory", par: DAY_PAR, step: 7,
      period: () => weekStart(today()), number: weekNumber, title: "Unstruck Experimental", unit: "week", scoreLabel: "guesses this week",
      next: () => msUntilNextWeek(), nextLabel: "Next Experimental in"
    },
    twists: {
      storeKey: "umt.unstruck.twists.v2", historyKey: "umt.unstruck.twistsHistory2", par: 12, step: 7,
      period: () => weekStart(today()), number: weekNumber, title: "Unstruck Twists", unit: "week", scoreLabel: "guesses this week",
      next: () => msUntilNextWeek(), nextLabel: "Next Twists in"
    },
    mini: {
      storeKey: "umt.unstruck.mini.v1", historyKey: "umt.unstruck.miniHistory", par: 6, step: 1,
      period: () => today(), number: puzzleNumber, title: "Unstruck 12", unit: "day", scoreLabel: "guesses today",
      next: () => msUntilNextDay(), nextLabel: "Next Unstruck 12 in"
    },
    // A past day's Daily, from the archive: its own progress per day and its
    // own history, so the real Daily's streak and stats aren't touched.
    archive: {
      get storeKey() { return `umt.unstruck.archive.${archiveDate}`; },
      historyKey: "umt.unstruck.archiveHistory", par: DAY_PAR, step: 1,
      period: () => archiveDate, number: puzzleNumber, title: "Unstruck", unit: "day", scoreLabel: "guesses",
      next: () => 0, nextLabel: ""
    },
    // The Friday special (every Friday): one bonus grid with a twist. (Its
    // key is still "sunday": it began as a monthly Sunday special.)
    sunday: {
      storeKey: "umt.unstruck.sunday.v1", historyKey: "umt.unstruck.sundayHistory", step: 7,
      get par() { return fridaySpecial(today())?.par || 3; },
      period: () => today(), number: date => fridaySpecial(date)?.number || 1, title: "Unstruck Friday special", unit: "week", scoreLabel: "guesses",
      next: () => msUntilNextFriday(), nextLabel: "Next Friday special in"
    },
    // The surprise bonus grid 4 (test site): one typed grid a day, no clock,
    // after the Daily's grid 3. The Daily's score and streak stay as they are.
    bonus: {
      storeKey: "umt.unstruck.bonus.v2", historyKey: "umt.unstruck.bonusHistory", par: 3, step: 1,
      period: () => today(), number: puzzleNumber, title: "Unstruck bonus grid", unit: "day", scoreLabel: "words typed",
      next: () => msUntilNextDay(), nextLabel: "Next Unstruck in"
    },
    speed: {
      // Weekly: one set of grids from Monday to Sunday, numbered from #1.
      get storeKey() { return labRun ? "unstruck-lab.speed" : "umt.unstruck.speed.w1"; }, get historyKey() { return labRun ? "unstruck-lab.speedHistory" : "umt.unstruck.speedHistoryW"; }, par: 0, step: 7,
      period: () => speedWeek(today()), number: speedNumber, get title() { return `Unstruck ${weekName() !== "Tournament" ? weekName() : "Speed"}`; }, unit: "week", scoreLabel: "grids solved",
      next: () => msUntilNextSpeed(), get nextLabel() { return `Next ${weekName(addDays(speedWeek(today()), 7))} in`; }
    },
    // A Tournament match: 3 grids, 5 minutes, saved per match (and played once).
    match: {
      get storeKey() { return `umt.unstruck.match.${matchRun?.seed || "none"}`; }, historyKey: "umt.unstruck.matchHistory", par: DAY_PAR, step: 7,
      period: () => matchRun?.day0 || today(), number: () => matchRun?.number || 1, title: "Unstruck Tournament", unit: "week", scoreLabel: "guesses",
      next: () => 0, nextLabel: ""
    }
  };
  // ?demo in the address: a throwaway Daily for recording videos. Fresh
  // grids on every load (a made-up far-future day, never a real one), its own
  // storage, and nothing sent to the leaderboard or the analytics.
  if (DEMO) {
    Object.assign(GAMES.daily, { storeKey: "umt.unstruck.demo", historyKey: "umt.unstruck.demoHistory",
      period: () => DEMO_DATE, number: () => puzzleNumber(today()) });
    try { localStorage.removeItem("umt.unstruck.demo"); } catch (e) { /* none */ }
  }
  const G = () => GAMES[game];
  const dailyLike = () => game === "daily" || game === "archive" || game === "mini";

  function hash(text) {
    let h = 1779033703 ^ text.length;
    for (let i = 0; i < text.length; i++) {
      h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    return () => {
      seed = (seed + 0x6D2B79F5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const shuffle = (list, rand) => {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  // How many tiles two words have in common, green or yellow: that's always
  // the number of letters they share, counting repeats (no feedback needed).
  // Letter counts are cached per word: a day's grids compare each word
  // against the whole list dozens of times.
  const letterCounts = new Map();
  function countsOf(word) {
    let counts = letterCounts.get(word);
    if (!counts) {
      // a-z, then 0-9 (the Numbers special).
      counts = new Uint8Array(36);
      for (let i = 0; i < word.length; i++) { const c = word.charCodeAt(i); counts[c >= 97 ? c - 97 : c - 22]++; }
      letterCounts.set(word, counts);
    }
    return counts;
  }

  function sharedTiles(a, b) {
    const x = countsOf(a);
    const y = countsOf(b);
    let shared = 0;
    for (let i = 0; i < 36; i++) shared += Math.min(x[i], y[i]);
    return shared;
  }

  // How many letters two words have in the same spot (greens).
  function sameSpots(a, b) {
    let greens = 0;
    for (let i = 0; i < 5; i++) if (a[i] === b[i]) greens++;
    return greens;
  }

  // How a grid's words link up: each new word must share `shared` letters
  // (green or yellow, a [min, max] range) and `greens` letters in the same
  // spot with the word before it; null means anything goes. Each grid draws
  // one recipe at random, by weight.
  const RECIPES = [
    { name: "related", weight: 30, shared: [3, 4], greens: null }, // 3-4 letters in common
    { name: "aligned", weight: 25, shared: null, greens: [1, 2] }, // 1-2 letters in the same spot
    { name: "family", weight: 20, shared: null, greens: [3, 3] }, //  exactly 3 in the same spot (-ATCH, -ILLY...)
    { name: "random", weight: 25, shared: null, greens: null } //    any words at all
  ];
  const within = (value, range) => !range || (value >= range[0] && value <= range[1]);
  const linked = (a, b, recipe) => within(sharedTiles(a, b), recipe.shared) && within(sameSpots(a, b), recipe.greens);

  function pickRecipe(rand) {
    const total = RECIPES.reduce((sum, r) => sum + r.weight, 0);
    let roll = rand() * total;
    for (const recipe of RECIPES) {
      roll -= recipe.weight;
      if (roll < 0) return recipe;
    }
    return RECIPES[RECIPES.length - 1];
  }

  // Each grid sets how much the feedback gives away:
  //   "full"   - Wordle tiles: green right spot, yellow wrong spot, gray not in it
  //   "split"  - half green, half yellow if the letter is in the word at all
  //              (right or wrong spot, not saying which), gray if not
  //   "counts" - only how many greens and how many yellows, no positions
  const LEVELS = [
    { mode: "full" },
    { mode: "split" },
    { mode: "counts" }
  ];

  // A grid is a chain of words rather than a cluster around the answer: start
  // anywhere, then each new word is linked to the one before it by the grid's
  // recipe. Words a few links apart can have little in common, so there's no
  // obvious hub word that splits the grid, and the answer is any link. At a
  // dead end the chain branches off an earlier word instead.
  function buildPuzzle(list, seed, taken, recipe, count = WORD_COUNT) {
    const rand = mulberry32(hash(seed));
    const key = w => countsOf(w).join("");
    const free = list.filter(w => !taken.has(w));
    for (let attempt = 0; attempt < 50; attempt++) {
      const start = free[Math.floor(rand() * free.length)];
      const chain = [start];
      const used = new Set([key(start)]);
      let tip = start;
      let stuck = 0;
      while (chain.length < count && stuck < count) {
        const options = free.filter(w => !used.has(key(w)) && linked(w, tip, recipe));
        const next = options[Math.floor(rand() * options.length)];
        if (next) {
          chain.push(next);
          used.add(key(next));
          tip = next;
          stuck = 0;
        } else {
          tip = chain[Math.floor(rand() * chain.length)];
          stuck++;
        }
      }
      if (chain.length === count) {
        const answer = chain[Math.floor(rand() * chain.length)];
        return { answer, words: shuffle(chain, rand), recipe: recipe.name };
      }
    }
    // Never seen in testing, but a recipe that can't fill a grid falls back
    // to random words rather than leaving the day unplayable.
    if (recipe !== RECIPES[RECIPES.length - 1]) return buildPuzzle(list, `${seed}:fallback`, taken, RECIPES[RECIPES.length - 1], count);
    throw new Error("Unstruck: couldn't build a grid");
  }

  // The Letters grid, the hardest: draw 10 letters (common ones more often)
  // and use only words spelled from them, repeats allowed. Too few words?
  // Add the letter that brings in the most, until there are enough. Of
  // those, pick the 16 that look most alike under the grid's feedback: start
  // anywhere, then keep adding the word that the most guesses can't tell
  // apart from the rest. (A random 16 from 10 letters is easier than a
  // normal grid; this pick adds about half a guess to a day.)
  // From LETTERS_FROM, grids 1 and 2 are each a Letters grid 15% of the
  // time (never grid 3, never a themed Sunday). ?demo&letters forces it.
  const LETTERS_DRAWN = 10;
  const LETTERS_FROM = "2026-12-06";
  const LETTERS_ODDS = 0.15;
  const LETTERS_PREVIEW = DEMO && (() => { try { return new URLSearchParams(location.search).has("letters"); } catch (e) { return false; } })();
  function buildLetterGrid(list, seed, taken, mode, count = WORD_COUNT) {
    const rand = mulberry32(hash(seed));
    const free = list.filter(w => !taken.has(w) && /^[a-z]{5}$/.test(w));
    const weight = {};
    for (const w of free) for (const c of new Set(w)) weight[c] = (weight[c] || 0) + 1;
    const letters = new Set();
    while (letters.size < LETTERS_DRAWN) {
      const left = Object.keys(weight).filter(c => !letters.has(c));
      let roll = rand() * left.reduce((sum, c) => sum + weight[c], 0);
      letters.add(left.find(c => (roll -= weight[c]) < 0) || left[left.length - 1]);
    }
    // One word per set of letters: anagrams look the same under split and counts.
    const spelled = set => [...new Map(shuffle(free.filter(w => [...w].every(c => set.has(c))), rand).map(w => [countsOf(w).join(""), w])).values()];
    let words = spelled(letters);
    while (words.length < count) {
      const left = Object.keys(weight).filter(c => !letters.has(c));
      if (!left.length) break;
      letters.add(left.map(c => [c, spelled(new Set([...letters, c])).length]).sort((a, b) => b[1] - a[1])[0][0]);
      words = spelled(letters);
    }
    if (words.length < count) return buildPuzzle(list, seed, taken, RECIPES[RECIPES.length - 1], count);
    // What a guess shows under this grid's rule, as a number.
    const shows = (g, a) => {
      const f = feedback(g, a);
      if (mode === "counts") return f.filter(x => x === "correct").length * 6 + f.filter(x => x === "present").length;
      return f.reduce((k, x) => k * 3 + (x === "correct" ? (mode === "split" ? 1 : 2) : x === "present" ? 1 : 0), 0);
    };
    // Each pair's worked out once (words by index).
    const n = words.length;
    const memo = new Int16Array(n * n).fill(-1);
    const shown = (g, a) => (memo[g * n + a] >= 0 ? memo[g * n + a] : (memo[g * n + a] = shows(words[g], words[a])));
    const chosen = [Math.floor(rand() * n)];
    const inGrid = new Uint8Array(n);
    inGrid[chosen[0]] = 1;
    while (chosen.length < count) {
      let best = -1;
      let bestScore = -1;
      for (let w = 0; w < n; w++) {
        if (inGrid[w]) continue;
        let score = 0;
        // As a secret: old guesses that show the same for it as for another.
        for (const g of chosen) { const k = shown(g, w); for (const a of chosen) if (a !== g && shown(g, a) === k) score++; }
        // As a guess: pairs of old words it shows the same for.
        const seen = {};
        for (const a of chosen) { const k = shown(w, a); score += seen[k] || 0; seen[k] = (seen[k] || 0) + 1; }
        if (score > bestScore) { bestScore = score; best = w; }
      }
      chosen.push(best);
      inGrid[best] = 1;
    }
    const picked = chosen.map(i => words[i]);
    return { answer: picked[Math.floor(rand() * count)], words: shuffle(picked, rand), recipe: "letters", letters: [...letters].sort().join("") };
  }

  // Days whose grids use a different feedback rule: { date: { gridIndex: mode } }.
  // "oneletter": full colors, but each guess shows just one letter, in turn.
  const DAY_RULE_SWAPS = {};
  // From this day on (until changed), grid 3 is the Arrows grid: each letter
  // shows whether the secret's letter there comes earlier or later in the
  // alphabet, or is right.
  const GRID3_ARROWS_FROM = "2026-11-15";
  // ...and back to the counts grid from today (Nov 17 on).
  const GRID3_ARROWS_UNTIL = "2026-11-16";

  // Days given fresh grids after the fact: { date: n } (bump n to reroll again).
  // Anyone who'd started that day's old grids starts the new ones over.
  const DAY_RESEEDS = { "2026-11-23": 1 };
  // Days whose leaderboard was cleared after a change: scores are sent again.
  const BOARD_RESETS = { "2026-12-06": 1 };

  // ---- Sunday specials: theme grids ----------------------------------------------
  // Every Sunday from THEME_FROM, all three of the Daily's grids use one
  // theme's words instead of the usual list. THEME_PLAN sets the theme for
  // listed Sundays (the seasonal ones); other Sundays from THEME_TURNS_FROM
  // take the next theme in THEME_TURNS, in turn (a planned Sunday doesn't
  // use up a turn).
  // To add a theme: a key below with 55+ five-letter words (a-z only, no
  // accents), then put it in the plan. Words in other languages only need
  // to be words: the colors do the work.
  const THEME_FROM = "2026-12-06";
  const THEMES = {
    numbers: { label: "Numbers", short: "Numbers", digits: true, words: "" },
    birthday: { label: "Birthday", short: "Birthday",
      words: `album award baker bakes beats bells berry bikes bliss bloom blown boxes buddy cakes candy cards cheer chips clown cocoa count cream crepe crowd crown
      dance disco dolls donut dozen dream drums eight event feast fifty first flame forty frost fruit fudge funny games gifts glory grins guest happy hopes
      hosts icing jelly jokes jolly juice kites kitty laugh light lucky magic mates medal merry mints music older paper party photo pizza prize punch puppy
      scone seven shout silly sings sixty smile snack sodas songs sugar sweet tarts tasty three tiara toast torte treat video visit voice wafer wraps years
      young yummy` },
    spanish: { label: "Spanish words", short: "Spanish", lang: "Spanish",
      words: `abeja abril abrir acero actor adios aguja ahora album almas altar amiga amigo ancho angel animo antes apoyo arbol arena arroz asado atras avion ayuda
      bahia baile bajar balon banco barco barro beber besos bolsa botas bravo brazo brisa broma buena bueno burro cable cabra cacao cajas calle calor campo
      canal canto carne carro carta casas causa cerca cerdo cielo cinco cisne claro clase clavo cobre coche color comer corto coser costa crema cuero cueva
      curso danza datos deber decir dedos dejar diosa disco doble dolor duelo dulce enero error etapa falda fecha feliz firma fondo forma frase fresa fruta
      fuego fuera gafas gallo ganar gatos gente globo golpe gordo gorra gotas grado grano grupo guapo gusto habla hacer hielo hijos hogar hojas horno hotel
      huevo humor igual jabon jamon jefes joven joyas juego jugar julio junio junto labio lapiz largo lavar leche lejos lento letra libro lider limon lindo
      linea listo llama llave lleno lobos local luces lucha lugar madre mando manos marco marzo mayor medio mejor menos mente mesas metal metro miedo mirar
      mismo mitad monte mosca mover mucho mujer mundo museo nacer nadar nariz negro nieto nieve noche norte notas novia novio nubes nueve nuevo obras oeste
      olivo ollas opera orden oreja oveja padre pagar palma palos panes papel parar pared parte pasar paseo pasta patio patos peces pecho pedir peine perla
      perro pesca piano pieza plata plato playa plaza pluma pobre poder pollo polvo poner prado prima primo prisa punto queso quien radio rampa rayos razon
      regla reina reloj resto rocas rodar rosas rubio rueda ruido rumbo saber sabor sacar salir salsa salud santo selva siete siglo silla sitio sobre solar
      sopas suave subir suelo tabla tarde tarea techo tecla temas tener tenis texto tigre tinta tirar tocar todos tomar toros torre total traje trigo tubos
      unico union usted vacas valle vapor vasos velas venir venta verde viaje vidas viejo vinos visto vivir volar vuelo zorro` },
    winter: { label: "Winter", short: "Winter", seasonal: true,
      words: `aspen bears birch blaze boots brisk broth cabin cedar chill cider cloak coals coats cocoa crisp drift duvet ember fires fjord flake flame frost furry
      gales geese glaze glove glows gusts hikes hoods icier icily icing igloo lodge mitts moose nests night north parka peaks pines polar pucks quilt ridge
      rinks scarf seals shawl skate skier sleds sleet slope slush smoke snows snowy socks soups steam stews storm stove toast toddy trail white winds windy
      yetis` },
    food: { label: "Food", short: "Food",
      words: `apple bacon bagel basil beans beets berry bread broth cakes candy chard chili chips chive cider clams cocoa crabs cream crepe crumb cumin curds curry
      dates donut dough feast flour fries fruit fudge gouda grain grape gravy guava gumbo herbs honey icing jelly juice kebab kiwis latte leeks lemon limes
      lunch maize mango maple meats melon mints mocha mochi nacho olive onion pasta peach pears pecan penne pesto pilaf pizza plums prawn punch ramen rolls
      salad salsa salty sauce scone seeds shake snack soups spice spicy squid steak stews sugar sushi sweet syrup tacos tapas tarts tasty thyme toast torte
      trout wafer wheat yeast yolks zesty` },
    christmas: { label: "Christmas", short: "Christmas", seasonal: true,
      words: `angel baker bakes bells berry bless bliss boxes camel candy canes cards carol cheer chime choir cider clove cocoa comet cupid dolls dream drums elfin
      elves faith feast frost fudge games gifts giver glory glows gnome goose gravy happy holly hymns icing jolly kings light magic merry mince myrrh night
      noels north organ paper peace pecan pines polar reins roast santa sheep shine sleds smile snowy spice stars sweet toast train treat trees vixen wraps` },
    animals: { label: "Animals", short: "Animals",
      words: `adder bears birds bison boars bongo bunny burro camel chick chimp cobra crane crows dingo doves ducks eagle egret eland finch foxes frogs gecko geese
      goats goose gulls hares hawks heron hippo horse hound hyena hyrax kitty koala krill lambs lemur lions llama loons loris macaw mamba manta minks moose
      moths mouse mules newts okapi orcas otter owlet panda prawn pumas puppy quail raven rhino robin sable seals shark sheep shrew skunk sloth snail snake
      squid stoat stork swans swift tapir tiger toads trout viper voles wasps whale wrens zebra` },
    french: { label: "French words", short: "French", lang: "French",
      words: `amour annee arbre avion avril belle blanc boire boite bonne bruit brune cadre carte chant chats chaud chefs chien chose coeur corps cours court crepe
      dames danse droit ecole faire femme fleur foret froid fruit glace grand heure hiver homme image jaune jeudi jouer jours juste lapin livre lourd lundi
      mains maman mardi matin merci monde musee neige noire nuage nuits oncle opera ordre plage plein pluie plume poire pomme porte poste reine rouge sable
      salle seule soupe sucre table tante tarte temps terre tigre train trois vache verre verte ville vivre voile votre` },
    music: { label: "Music", short: "Music",
      words: `album audio bands banjo bards beats blues bongo bugle carol cello chant choir chord dance disco ditty drums duets fifes flats flute funky gongs harps
      horns hymns indie intro jazzy keyed lutes lyres lyric metal mixes notes oboes opera organ outro piano polka psalm radio reeds remix rhyme riffs rocks
      salsa samba scale sharp sings snare solos songs sound stage synth tango tempo tenor track tuned tunes verse vinyl viola voice waltz` },
    ocean: { label: "The ocean", short: "Ocean",
      words: `algae barge bayou beach boats brine buoys canoe clams cliff coast coral crabs deeps delta depth diver docks dunes ferry fishy float foamy gales gulls
      inlet jetty kayak krill lures manta marsh ocean orcas pearl perch piers polyp prawn rafts reefs reels sails salty sands sandy scuba seals shark shell
      ships shore sloop spray squid surfs surge swell swims terns tidal tides trout waves whale wharf yacht` },
    sports: { label: "Sports", short: "Sports",
      words: `arena balls bases bench bikes block bogey boxer bunts caddy catch champ cheer chess climb coach court crown cycle diver drive dunks eagle field glove
      goals hikes irons judge kicks lanes match medal mitts pitch pucks punch putts races rally relay rinks round rugby score serve skate skier slope smash
      spike squad stand stats swims swing teams throw timer title tours track vault wedge yards` },
    italian: { label: "Italian words", short: "Italian", lang: "Italian",
      words: `acqua amica amico amore bacio bella bello borsa bosco caffe campo canto carne carta cielo corpo cuore dolce donna festa fiore fiume forno fuoco gatto
      gente gioco isola lampo latte lento letto libro lungo luogo madre mezzo mondo notte nuovo opera padre parco pasta pesce piano piede pieno pizza pollo
      ponte porta posto prato prego primo punto quale radio regno rosso santo scala sedia serie sette sogno sopra stato stile tempo terra tigre torre torta
      treno vacca valle vento verde vespa vetro viale video viola vista volta` },
    love: { label: "Love", short: "Love", seasonal: true,
      words: `adore amour angel berry bliss bloom bonds bride candy cards charm cocoa cream crush cupid daisy dance dears dream faith fancy flame flirt fudge gifts
      groom happy heart honey jewel laugh lilac lover loves match mates music notes pairs peach pearl petal poems poets rings roses share sighs smile songs
      spark sweet swoon toast treat truly trust tulip unity waltz` }
  };
  const THEME_PLAN = { "2026-12-06": "winter", "2026-12-20": "christmas", "2027-02-14": "love" };
  // Themes are Sunday's (words and background). A theme week: the days around it get the
  // theme's background on the end screen and the results only (not on the grids or words).
  const THEME_RESULTS = [{ from: "2026-12-21", to: "2026-12-26", key: "christmas" }];
  const resultsTheme = date => (date && THEME_RESULTS.find(x => date >= x.from && date <= x.to)?.key) || null;
  // Days that keep a theme's words with no theme shown (Dec 21 was played with the Christmas words).
  const THEME_WORDS_ONLY = { "2026-12-21": "christmas" };
  const isSunday = date => new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
  // What a themed day is called: a Sunday special, or (a weekday in a theme week) a holiday special.
  const themeDayName = date => (date && !isSunday(date) ? "Holiday special" : "Sunday special");
  const THEME_TURNS_FROM = "2026-12-13";
  const THEME_TURNS = ["spanish", "food", "french", "animals", "music", "italian", "ocean", "sports", "birthday"];
  // Grid by grid ([grid 1, grid 2, grid 3]): a Sunday's themes, else null.
  function dayThemes(date) {
    if (!date || date < THEME_FROM || !isSunday(date)) return null;
    let key = THEME_PLAN[date];
    if (!key) {
      if (date < THEME_TURNS_FROM) return null;
      let turn = 0;
      for (let d = THEME_TURNS_FROM; d < date; d = addDays(d, 7)) if (!THEME_PLAN[d]) turn++;
      key = THEME_TURNS[turn % THEME_TURNS.length];
    }
    const theme = themeOf(key, date);
    return theme ? [theme, theme, theme] : null;
  }
  // "Spanish + Winter"
  const themesLine = grids => [...new Set(grids.filter(Boolean).map(t => t.short))].join(" + ");
  // Themes with their own background behind the grid (daily-pick.css).
  const THEME_BACKGROUNDS = ["spanish", "winter", "tournament", ...(TEST_SITE ? ["christmas", "food", "french", "animals", "music", "italian", "ocean", "sports", "birthday", "love"] : [])];
  const themeWords = new Map();
  function themeOf(key, date) {
    const t = THEMES[key];
    if (!t) return null;
    // Numbers: 5-digit "words" (no leading 0), a fresh set each time it comes up.
    const cacheKey = t.digits ? `${key}:${date}` : key;
    if (!themeWords.has(cacheKey)) {
      if (t.digits) {
        const rand = mulberry32(hash(`numbers:${date}`)), set = new Set();
        while (set.size < 400) set.add(String(10000 + Math.floor(rand() * 90000)));
        themeWords.set(cacheKey, [...set]);
      } else themeWords.set(cacheKey, t.words.split(/\s+/).filter(w => /^[a-z]{5}$/.test(w)));
    }
    return { key, ...t, list: themeWords.get(cacheKey) };
  }

  // ---- Friday specials: a bonus grid 4 ------------------------------------------
  // Every Friday from BONUS_FROM, the Daily's results offer a fourth grid
  // with a twist, a different one each week in this order. It's its own
  // little game ("sunday", its old name): its own score and results, and
  // the Daily's score, streak and leaderboard stay as they are.
  const BONUS_ON = false; // turned off: felt like too much on top of the themes and Speed
  const BONUS_FROM = "2026-12-11";
  const BONUS_KINDS = ["typed", "arrows", "big", "flags", "oneletter", "colors", "small", "auto", "choice"];
  // Par for each twist (one grid).
  const BONUS_PAR = { typed: 3, arrows: 4, big: 4, flags: 3, oneletter: 5, colors: 3, small: 3, auto: 5, choice: 4 };
  function fridaySpecial(date) {
    if (!BONUS_ON || !date || date < BONUS_FROM || new Date(`${date}T12:00:00Z`).getUTCDay() !== 5) return null;
    const weeks = Math.round((dayIndex(date) - dayIndex(BONUS_FROM)) / 7); // Dec 11 is #1
    const kind = BONUS_KINDS[weeks % BONUS_KINDS.length];
    return { kind, number: weeks + 1, label: KIND_INFO[kind].label, par: BONUS_PAR[kind] };
  }
  // Until the next Friday special (midnight New York time).
  function msUntilNextFriday() {
    for (let k = 1; k <= 8; k++) if (fridaySpecial(addDays(today(), k))) return msUntilNextDay() + (k - 1) * 86400000;
    return msUntilNextDay();
  }

  // Common everyday plurals the word list leaves out (cards, shoes, games...),
  // on the grids from EXTRA_FROM (earlier days keep their exact grids).
  const EXTRA_FROM = "2026-12-06";
  const EXTRA_WORDS = "bands banks beads bears beers bells belts bikes bills birds blogs boats bones books boots boxes bucks bulbs buses cakes camps cards carts cases cells chats chefs chips clubs coats coins cooks cords crabs crops cubes dates decks desks diets docks dolls doors drums ducks dunes edges exams facts farms feeds films fires flags flats flies foods forks forms frogs fuels games gates gears gifts girls goals goats goods hands heads heels herbs hikes hills holes homes hooks hopes horns hours icons ideas items jeans jokes jumps kings kites knees lakes lamps lanes lines lions lists loads loans locks loops lungs malls masks meals meats menus miles minds mines moods moons nails names necks nests notes pages pains pairs pants parks parts pears pills pipes plans poems pools posts pumps rails rains rides rings roads rocks roles roofs rooms roots ropes roses ruins rules sails sales salts sands scars seats seeds shoes shops shots signs sinks sites sizes skies slots socks songs soups spots stars suits tales tanks tapes tasks taxes teams tents tests texts tiles tires toads tools trees trips tubes twins units views vines votes wages walks walls waves wells winds wines wings wives woods words yards years zones".split(" ");
  // Hand-checked grids: from GRID_PICKS_FROM, grid 2 is one where hiding the spot really
  // leaves more words (at least half the time), and grid 1 is never one of the few too hard
  // ones. Trying boards takes too long on a phone, so scripts/pick-grids.mjs does it ahead
  // of time: these say which try to use, day by day from GRID_PICKS_START (grid 1: one
  // character a day, grid 2: two, base 36; Sundays with a theme: 0). After the last one,
  // grids are as before: run the script again before then, or when the word list changes.
  const GRID_PICKS_START = "2026-12-26";
  const GRID_PICKS_FROM = TEST_SITE ? GRID_PICKS_START : "2027-01-04";
  const GRID_PICKS = ["1000000000001100001001002000100000100000000000000000010000000000000000000002000000000000100000000000000000000000000000000000000000000000000000010000000000000000000000000000001000010000000000000001000001000001000000110000000000010000000000000000000000000000001000000000000001000000000010000010100000000000000000000000000000000000000100000000000000000000000000000000100000000000000000010000000000000001", "1u000i0220090e0t000116020z061b000l01040i0g06000n070y1a121u000t1k2c0g0a03000b0o0s0m0e1m000j080i1m2d1j000m0a0b0m0014001800230g2j0v00042f0j0x050n002b4f161n1u0a000s0a1205010b00040z0f030k0g00330y0t040000002s1n2k090l0k000804080n1b0300130f0c0u1y0c000y160b26070f00050k0h1g190h000n01000e0p0e00041o1g2h0a0o0008061j0c080n003a1t1n16080m00080103051y0b001o0n4j2i0p0e001q1q2r170d0k000h0q1t2t2r0r0000070m1p1h12002x050o0s0p0p002d1k0m000n0a000l040q232z08001g15091a0i2e002b040p025s0f001j110i0b0r0d001k0e14080q01000m0i1s0r0u1l0035010g2g0h12000d1m072n1909001k3r1904070j000y1r150o220s0001012c0k0e02001c1a090k0026000f0919090i1p000b091417202d00182c0u062j0i000x111h4y0g06000b0f1u1u0x0e001e0i290y0k0j001v010m00080v00051a0u040z16000k1n0x1s0j1x0003010m2z181o00011i140k0f0c00080n0p0s0908004d0g0t080t2m000k1218070e1j002h1s0l16170d"]; // (made by scripts/pick-grids.mjs)
  function gridPick(date, i) {
    const at = date >= GRID_PICKS_FROM && i < 2 ? dayIndex(date) - dayIndex(GRID_PICKS_START) : -1;
    const text = at < 0 ? "" : GRID_PICKS[i].slice(at * (i + 1), (at + 1) * (i + 1));
    return text ? parseInt(text, 36) : -1;
  }
  function buildDay(pool, date, pickOf = gridPick) {
    const themes = dayThemes(date);
    const wordsOnly = THEME_WORDS_ONLY[date] ? themeOf(THEME_WORDS_ONLY[date], date) : null;
    const clean = words => [...new Set(words.filter(w => /^[a-z0-9]{5}$/.test(w)))].sort();
    const normal = clean(date >= EXTRA_FROM ? [...pool, ...EXTRA_WORDS] : pool);
    // Every word on the day's three grids is different, not just the answers.
    const taken = new Set();
    return Array.from({ length: PUZZLE_COUNT }, (_, i) => {
      const theme = themes?.[i];
      const list = theme ? clean(theme.list) : wordsOnly ? clean(wordsOnly.list) : normal;
      const level = Math.min(i, LEVELS.length - 1);
      const pick = themes || wordsOnly ? -1 : pickOf(date, i); // -1: not picked
      const seed = `griddle-4:${date}${DAY_RESEEDS[date] ? `:r${DAY_RESEEDS[date]}` : ""}:${i + 1}${pick > 0 ? `:p${pick}` : ""}`;
      const recipe = pickRecipe(mulberry32(hash(`${seed}:recipe`)));
      const letters = i < (pick >= 0 ? 1 : 2) && !themes && !wordsOnly && (LETTERS_PREVIEW || (date >= LETTERS_FROM && mulberry32(hash(`${seed}:letters`))() < LETTERS_ODDS));
      const puzzle = letters ? buildLetterGrid(list, seed, taken, LEVELS[level].mode)
        : buildPuzzle(list, seed, taken, recipe, date >= BIG_GRID_FROM ? BIG_GRID : WORD_COUNT);
      puzzle.words.forEach(w => taken.add(w));
      // Some days swap a grid's feedback rule for a different one.
      const swap = DAY_RULE_SWAPS[date]?.[i] || (i === 2 && date >= GRID3_ARROWS_FROM && date <= GRID3_ARROWS_UNTIL ? "arrows" : null);
      return { ...puzzle, ...LEVELS[level], ...(swap ? { mode: swap } : {}), ...(theme ? { theme: { key: theme.key, label: theme.label, short: theme.short } } : {}) };
    });
  }

  // Unstruck 12: the Daily's three rules (full, split, counts), 12 words each.
  function buildMini(pool, date) {
    const taken = new Set();
    return Array.from({ length: PUZZLE_COUNT }, (_, i) => {
      const seed = `unstruck-mini-1:${date}:${i + 1}`;
      const puzzle = buildPuzzle(pool, seed, taken, pickRecipe(mulberry32(hash(`${seed}:recipe`))), MINI_WORDS);
      puzzle.words.forEach(w => taken.add(w));
      return { ...puzzle, ...LEVELS[Math.min(i, LEVELS.length - 1)] };
    });
  }

  // Twists: three word grids, each with its own twist.
  function buildTwists(pool, date) {
    const taken = new Set();
    return TWIST_KINDS.map(kind => {
      const seed = `unstruck-twists-2:${date}:${kind}`;
      const puzzle = buildPuzzle(pool, seed, taken, pickRecipe(mulberry32(hash(`${seed}:recipe`))));
      puzzle.words.forEach(w => taken.add(w));
      return { kind, answer: puzzle.answer, words: puzzle.words, mode: "full" };
    });
  }

  // Speed's ten grids: the same for everyone on a day, in the same order, all
  // with full feedback, and no word twice.
  function buildSpeed(pool, date) {
    const taken = new Set();
    if (isClimb(date)) return CLIMB_SIZES.map((n, i) => {
      const seed = `unstruck-climb-1:${date}${labRun ? `:lab-${labRun.seed}` : ""}:${i + 1}`;
      const puzzle = buildPuzzle(pool, seed, taken, pickRecipe(mulberry32(hash(`${seed}:recipe`))), n);
      puzzle.words.forEach(w => taken.add(w));
      return { ...puzzle, ...LEVELS[climbLevel(i)] };
    });
    // Negative: a practice grid, then one with each feedback.
    if (isNeg(date)) return [0, 0, 1, 2].map((lv, i) => {
      const puzzle = buildNegative(pool, `unstruck-negative-1:${date}:${i + 1}`, LEVELS[lv].mode, taken);
      puzzle.words.forEach(w => taken.add(w));
      return puzzle;
    });
    if (isSurvival(date)) return Array.from({ length: SURVIVAL_GRIDS }, (_, i) => {
      const seed = `unstruck-survival-1:${date}${labRun ? `:lab-${labRun.seed}` : ""}:${i + 1}`;
      const puzzle = buildPuzzle(pool, seed, taken, pickRecipe(mulberry32(hash(`${seed}:recipe`))));
      puzzle.words.forEach(w => taken.add(w));
      return { ...puzzle, ...LEVELS[SURVIVAL_LEVELS[i % SURVIVAL_LEVELS.length]] };
    });
    return Array.from({ length: SPEED_GRIDS }, (_, i) => {
      const seed = `unstruck-speed-1:${date}${labRun ? `:lab-${labRun.seed}` : ""}:${i + 1}`;
      const puzzle = buildPuzzle(pool, seed, taken, pickRecipe(mulberry32(hash(`${seed}:recipe`))));
      puzzle.words.forEach(w => taken.add(w));
      return { ...puzzle, ...LEVELS[0] };
    });
  }

  // A Tournament match's three grids: like a Daily's (full colors, split,
  // counts), new for every match, and the same for both players in it.
  function buildMatch(pool, matchSeed) {
    const list = [...new Set([...pool, ...EXTRA_WORDS].filter(w => /^[a-z]{5}$/.test(w)))].sort();
    const taken = new Set();
    return Array.from({ length: PUZZLE_COUNT }, (_, i) => {
      const seed = `unstruck-match-1:${matchSeed}:${i + 1}`;
      const puzzle = buildPuzzle(list, seed, taken, pickRecipe(mulberry32(hash(`${seed}:recipe`))));
      puzzle.words.forEach(w => taken.add(w));
      return { ...puzzle, ...LEVELS[Math.min(i, LEVELS.length - 1)] };
    });
  }

  // The Weekly: flags, colors and arrows, one grid each.
  const TRY_KINDS = { typed: "Typing" }; // Friday twists with a test round (This week box)
  const KIND_INFO = {
    flags: { label: "Flags", noun: "flag" },
    animals: { label: "Animals", noun: "animal" },
    food: { label: "Food", noun: "food" },
    colors: { label: "Colors", noun: "row" },
    arrows: { label: "Arrows", noun: "word" },
    oneletter: { label: "One letter", noun: "word" },
    auto: { label: "Autopilot", noun: "word" },
    choice: { label: "Pick two", noun: "word" },
    big: { label: "Big grid", noun: "word" },
    typed: { label: "Type a word", noun: "word" },
    small: { label: "Small grid", noun: "word" }
  };

  // The Colors grid's paints: the three primaries, white and black, and every
  // mix of two of them except with black. A paint is its parts.
  const PAINTS = {
    R: { name: "red", hex: "#e03b3b", parts: "R" },
    Y: { name: "yellow", hex: "#f7d038", parts: "Y" },
    B: { name: "blue", hex: "#2f66d6", parts: "B" },
    W: { name: "white", hex: "#f5f5f2", parts: "W" },
    K: { name: "black", hex: "#16171a", parts: "K" },
    O: { name: "orange", hex: "#f18a22", parts: "RY" },
    P: { name: "purple", hex: "#8b45b5", parts: "RB" },
    G: { name: "green", hex: "#169e86", parts: "YB" },
    N: { name: "pink", hex: "#f59bbd", parts: "RW" },
    C: { name: "light yellow", hex: "#fbf0a4", parts: "YW" },
    L: { name: "light blue", hex: "#92c8f5", parts: "BW" }
  };
  const PAINT_CODES = Object.keys(PAINTS);
  const shareAPaint = (x, y) => [...PAINTS[x].parts].some(part => PAINTS[y].parts.includes(part));

  // Colors feedback, paint by paint. Green: it has a color in common with
  // the secret's paint in that spot (a base color that is that paint or part
  // of its mix; a mix that is the same or shares one of its two colors).
  // Yellow: it has one in common with a paint in another spot. Gray: none.
  function paintFeedback(guess, answer) {
    return [...guess].map((c, i) => (shareAPaint(c, answer[i]) ? "correct"
      : [...answer].some((d, j) => j !== i && shareAPaint(c, d)) ? "present" : "absent"));
  }

  // Arrows feedback, letter by letter: where the secret's letter sits in the
  // alphabet compared with the guess's ("left" = earlier), or "same".
  function arrowFeedback(guess, answer) {
    return [...guess].map((c, i) => (c === answer[i] ? "same" : answer[i] < c ? "left" : "right"));
  }
  const ARROWS = { left: "←", right: "→", same: "–", le: "←=", ge: "=→" };
  // Arrows grid 2: each letter shows only "earlier or the same" (⇐) or
  // "later or the same" (=→); a right letter gets one of the two by a coin
  // toss (fixed for that guess, so it never changes on screen).
  const arrowSplit = (fb, guess, answer) => fb.map((f, i) => (f === "left" ? "le" : f === "right" ? "ge" : hash(`${answer}:${guess}:${i}`) % 2 ? "le" : "ge"));

  // Sixteen rows of five paints, built like the word grids: each new row
  // changes one to three paints of an earlier one, so rows share a lot. No
  // row may come out all green against another (it would look solved).
  function buildColors(seed) {
    const rand = mulberry32(hash(seed));
    const paint = () => PAINT_CODES[Math.floor(rand() * PAINT_CODES.length)];
    // Rows sharing a color in every spot are kept apart (this also rules out
    // any row looking solved against another).
    const allGreen = (a, b) => [...a].every((c, i) => shareAPaint(c, b[i]));
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = [Array.from({ length: 5 }, paint).join("")];
      for (let tries = 0; rows.length < WORD_COUNT && tries < 3000; tries++) {
        const row = [...rows[Math.floor(rand() * rows.length)]];
        const changes = 1 + Math.floor(rand() * 3);
        for (let k = 0; k < changes; k++) row[Math.floor(rand() * 5)] = paint();
        const next = row.join("");
        if (!rows.some(other => allGreen(other, next))) rows.push(next);
      }
      if (rows.length === WORD_COUNT) return { answer: rows[Math.floor(rand() * rows.length)], words: shuffle(rows, rand) };
    }
    throw new Error("Unstruck: couldn't build the Colors grid");
  }

  // Raising a kind's number deals it a fresh grid (same for everyone).
  const SEED_VERSIONS = { flags: 2 };

  function buildWeek(cat, date, list) {
    return WEEKLY_KINDS.map(kind => {
      const seed = `unstruck-weekly-${SEED_VERSIONS[kind] || 1}:${date}:${kind}`;
      if (kind === "colors") return { kind, ...buildColors(seed), mode: "full" };
      if (kind === "arrows") {
        const { answer, words } = buildPuzzle(list, seed, new Set(), pickRecipe(mulberry32(hash(`${seed}:recipe`))));
        return { kind, answer, words, mode: "full" };
      }
      return picPuzzle(cat, kind, seed);
    }).filter(Boolean);
  }
  // A grid of pictures (flags...), or null while the kind has too few.
  function picPuzzle(cat, kind, seed) {
    if (new Set((cat[kind]?.items || []).map(item => item.cells)).size < WORD_COUNT) return null;
    const rand = mulberry32(hash(seed));
    const seen = new Set();
    const picks = [];
    for (const item of shuffle(cat[kind].items, rand)) {
      if (picks.length === WORD_COUNT) break;
      if (seen.has(item.cells)) continue;
      seen.add(item.cells);
      picks.push(item.id);
    }
    const answer = picks[Math.floor(rand() * picks.length)];
    return { kind, answer, words: picks, mode: "full" };
  }

  // ---- The surprise bonus grid 4 (test site) ---------------------------------
  // After grid 3: a siren, then one more grid where you type words instead of
  // picking (never a word on the board). Cross off the cards that don't fit, by
  // hand or with the "Auto cross off" button; it's
  // solved once only the secret is left. Every grid is picked so that exactly
  // one everyday word (not on the board) leaves only the secret: that word is
  // shown the next day.
  const BONUS4_ON = TEST_SITE;
  const BONUS_SEEN_KEY = "umt.unstruck.bonusSeen2"; // the days it came up (JSON list)
  // Set days have a set grid (Christmas: numbers, hints, arrows). Otherwise (the test
  // site) it takes turns, a day each: Arrows (with the alphabet), then Typing.
  const BONUS_SCHEDULE = { "2026-12-24": "numbers", "2026-12-25": "hints", "2026-12-26": "arrows" };
  // The Christmas special: Hints, with a practice grid and then 3 grids that
  // count, and its own leaderboard. (The test site can try it on Dec 23 and 24.)
  const SPECIAL_GRIDS = 3;
  const isSpecial = date => date === "2026-12-25" || (TEST_SITE && (date === "2026-12-23" || date === "2026-12-24"));
  const bonusKindOf = date => (isSpecial(date) ? "hints" : 0) || BONUS_SCHEDULE[date] || (Math.abs(dayIndex(date) - dayIndex("2026-12-10")) % 2 === 0 ? "arrows" : "typed");
  const BONUS_SOLVERS = ("about above actor acute adult after again agent agree ahead alarm album alert alive allow alone along alter angel anger angle angry apart apple apply arena argue arise array aside asset audio avoid award aware badly baker basic beach began begin being below bench birth black blade blame blank blast blend blind block blood board boost brain brand brave bread break brick brief bring broad brown brush build built bunch burst buyer cabin cable candy cargo carry catch cause chain chair chalk charm chart chase cheap check chest chief child china chose civil claim class clean clear climb clock close cloud coach coast could count court cover craft crane crash crazy cream crime crisp crowd crown crust curve cycle daily dance death delay depth dirty doubt dough dozen draft drain drama drawn dream dress drink drive drove early earth eight empty enjoy enter entry equal error event every exact exist extra faith false fancy fault feast field fifth fifty fight final first flame flash fleet float floor flour fluid focus force forth forty forum found frame frank fraud fresh front frost fruit fully funny ghost giant given glass globe glory grace grade grain grand grant grape grass great green gross group grown guard guess guest guide habit happy heart heavy hello honey horse hotel house human humor ideal image index inner input issue joint judge juice knife knock known label large laser later laugh layer learn least leave legal lemon level light limit local lodge logic loose lucky lunch magic major maker march match maybe mayor medal metal meter might minor minus mixed model money month moral motor mount mouse mouth movie music nerve never night noise north novel nurse ocean offer often olive onion order other ought outer owner paint panel paper party pasta patch pause peace pearl phase phone photo piano piece pilot pitch pizza place plain plane plant plate plaza point pound power press price pride prime print prior prize proof proud prove punch pupil queen quick quiet quite quote radio raise range rapid ratio reach ready realm relax reply rider ridge right river roast robot rough round route royal rural salad sauce scale scare scene scope score sense serve seven shade shake shall shape share sharp sheep sheet shelf shell shift shine shirt shock shore short shout sight silly since sixty skill sleep slice slide small smart smell smile smoke snake solar solid solve sorry sound south space spare speak speed spend spice spine split spoon sport staff stage stair stake stand start state steam steel stick still stock stone stood store storm story stove strip stuck study stuff style sugar suite sunny super sweet swing table taste teach teeth thank theme there thick thing think third those three threw throw thumb tiger tight timer title toast today topic total touch tough tower toxic trace track trade trail train treat trend trial tribe trick truck truly trust truth twice under union unite until upper upset urban usual valid value video visit vital vocal voice waste watch water wheel where which while white whole whose woman world worry worth would write wrong yield young youth").split(" ");
  const bonusCache = {};
  // Feedback as one number (fast to compare).
  const fbCode = (g, w) => { let c = 0; for (const f of feedback(g, w)) c = c * 3 + (f === "correct" ? 2 : f === "present" ? 1 : 0); return c; };
  // The common words (not on the board) that leave only the secret.
  const bonusSolvers = (words, answer) => BONUS_SOLVERS.filter(g => !words.includes(g) && words.every(w => w === answer || fbCode(g, w) !== fbCode(g, answer)));
  // An everyday secret, then 15 look-alike words, each one picked to rule out
  // as many of the everyday one-word solutions as it can, until exactly one is
  // left (it's kept from then on). Kept per day on this device: it's slowish.
  // A hard Arrows grid: an everyday secret and the 15 words most like it
  // (the most letters in the same places), so each guess's arrows only
  // narrow it down a little.
  function buildArrowsHard(list, seed) {
    const rand = mulberry32(hash(seed));
    const secrets = BONUS_SOLVERS.filter(w => list.includes(w));
    let best = null;
    for (let a = 0; a < 12; a++) {
      const answer = secrets[Math.floor(rand() * secrets.length)];
      const alike = w => [...w].filter((ch, i) => ch === answer[i]).length;
      const near = shuffle(list.filter(w => w !== answer && alike(w) >= 2), rand).sort((x, y) => alike(y) - alike(x)).slice(0, WORD_COUNT - 1);
      if (near.length < WORD_COUNT - 1) continue;
      // How hard: after the best first guess, the most words still possible
      // (then, among equals, the most look-alike).
      const board = [answer, ...near];
      const stuck = Math.min(...board.map(g => { const b = {}; for (const w of board) if (w !== g) { const k = arrowFeedback(g, w).join(); b[k] = (b[k] || 0) + 1; } return Math.max(0, ...Object.values(b)); }));
      const score = stuck * 100 + near.reduce((t, w) => t + alike(w), 0);
      if (!best || score > best.score) best = { answer, words: shuffle([answer, ...near], rand), score };
    }
    return best || buildPuzzle(list, seed, new Set(), pickRecipe(mulberry32(hash(`${seed}:recipe`))), WORD_COUNT);
  }
  function buildBonus(list, date) {
    if (bonusCache[date]) return bonusCache[date];
    if (bonusKindOf(date) === "numbers") {
      const seed = `unstruck-bonus-numbers:${date}`;
      const { answer, words } = buildPuzzle(themeOf("numbers", date).list, seed, new Set(), pickRecipe(mulberry32(hash(`${seed}:recipe`))), WORD_COUNT);
      return (bonusCache[date] = [{ bonus: true, mode: "full", answer, words, solver: "" }]);
    }
    if (bonusKindOf(date) === "hints") throw new Error("hints: built by loadHintsBonus");
    if (bonusKindOf(date) === "arrows") {
      const { answer, words } = buildArrowsHard(list, `unstruck-bonus-arrows-2:${date}`);
      return (bonusCache[date] = [{ kind: "arrows", bonus: true, abc: true, mode: "full", arrowMode: "full", answer, words, solver: "" }]);
    }
    const keep = `umt.unstruck.bonusGrid.${date}`;
    try {
      const c = JSON.parse(store.get(keep) || "null");
      if (c && c.v === 2 && c.words.length === WORD_COUNT && c.words.every(w => list.includes(w))) return (bonusCache[date] = [{ kind: "typed", bonus: true, mode: "full", answer: c.answer, words: c.words, solver: c.solver }]);
    } catch (e) { /* build it */ }
    const rand = mulberry32(hash(`unstruck-bonus-2:${date}`));
    const secrets = BONUS_SOLVERS.filter(w => list.includes(w));
    let made = null;
    for (let attempt = 0; attempt < 10 && made?.left !== 1; attempt++) {
      const answer = secrets[Math.floor(rand() * secrets.length)];
      const alike = w => [...w].filter((ch, i) => ch === answer[i]).length;
      const cands = shuffle(list.filter(w => w !== answer && alike(w) >= 2), rand).slice(0, 400);
      if (cands.length < 40) continue;
      const mine = new Map(BONUS_SOLVERS.filter(g => g !== answer).map(g => [g, fbCode(g, answer)]));
      let left = [...mine.keys()];
      const words = [answer];
      while (words.length < WORD_COUNT) {
        let best = "", bestN = Infinity;
        for (const w of cands) {
          if (words.includes(w)) continue;
          let n = 0;
          for (const g of left) if (g !== w && fbCode(g, w) !== mine.get(g)) n++;
          if (n >= 1 && n < bestN) { best = w; bestN = n; if (n === 1 && left.length === 1) break; }
        }
        if (!best) break;
        words.push(best);
        left = left.filter(g => g !== best && fbCode(g, best) !== mine.get(g));
      }
      if (words.length === WORD_COUNT && left.length && (!made || left.length < made.left)) made = { answer, words: shuffle(words, rand), solver: left[0], left: left.length };
    }
    if (!made) { const { answer, words } = buildPuzzle(list, `unstruck-bonus-1:${date}`, new Set(), RECIPES[RECIPES.length - 1], WORD_COUNT); made = { answer, words, solver: bonusSolvers(words, answer)[0] || "" }; }
    delete made.left;
    store.set(keep, JSON.stringify({ v: 2, ...made }));
    return (bonusCache[date] = [{ kind: "typed", bonus: true, mode: "full", ...made }]);
  }
  // The Hints bonus loads its theme lists first (kept in bonusCache like the others).
  async function loadHintsBonus(date) {
    if (bonusCache[date]) return;
    if (!isSpecial(date)) {
      const grid = await themeGrid(`unstruck-bonus-hints:${date}`);
      if (grid) bonusCache[date] = [{ ...grid, bonus: true }];
      return;
    }
    // Practice, then the 3 that count, hand-picked: a Christmas one to practice, then everyday ones (the test site gets others: no spoilers).
    const grids = [];
    for (const k of date === "2026-12-25" ? [2378, 6035, 6037, 6109] : [798, 6044, 6052, 6062]) {
      const grid = await themeGrid(`unstruck-special:2026-12-25:${k}`);
      if (!grid) return;
      grids.push({ ...grid, bonus: true });
    }
    bonusCache[date] = grids;
  }
  // A bonus score: guesses (or words typed), plus wrong "Solve!" presses, plus extra hints.
  const bonusScore = r => r.guesses.length + (r.misses || 0) + Math.max(0, (r.themesShown || 1) - 1);
  // The whole bonus game: finished or not, and its score (the special's practice grid doesn't count).
  const bonusFinished = b => !!b?.rounds?.length && b.rounds.length === (isSpecial(b.date) ? SPECIAL_GRIDS + 1 : 1) && b.rounds.every(r => r.solved);
  const bonusRounds = b => (isSpecial(b.date) ? b.rounds.slice(1) : b.rounds);
  const bonusTotal = b => bonusRounds(b).reduce((sum, r) => sum + bonusScore(r), 0);
  const bonusSeen = () => { try { return JSON.parse(store.get(BONUS_SEEN_KEY) || "[]"); } catch (e) { return []; } };
  // Live: only on the days listed here (a surprise, not every day); the test site every day.
  const BONUS_DAYS = ["2026-12-10", ...Object.keys(BONUS_SCHEDULE)];
  const bonusDue = () => BONUS4_ON && game === "daily" && playMode === "daily" && !DEMO && !rookie() && !bonusSeen().includes(state.date) && ((TEST_SITE && !asLive()) || BONUS_DAYS.includes(state.date));
  // Yesterday's word that solved it all, for those who saw yesterday's bonus.
  const bonusYesterday = () => ""; // (the perfect word now shows right after solving)
  let endAfterBonus = false;
  // "Beep boop": two quick tones (quiet; skipped where sound can't play).
  function beepBoop() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [[880, 0], [587, 0.22]].forEach(([f, t]) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "square"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
        g.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.18);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.2);
      });
      setTimeout(() => ctx.close?.(), 800);
    } catch (e) { /* no sound here */ }
  }
  const SIREN_SVG = `<svg class="dp-siren" viewBox="0 0 120 110" aria-hidden="true">
    <g class="dp-siren-rays"><path d="M60 8 L54 -14 L66 -14 Z"/><path d="M22 30 L2 18 L8 8 Z"/><path d="M98 30 L118 18 L112 8 Z"/><path d="M14 62 L-8 62 L-6 50 Z"/><path d="M106 62 L128 62 L126 50 Z"/></g>
    <path class="dp-siren-dome" d="M28 82 V58 a32 32 0 0 1 64 0 V82 Z"/>
    <path class="dp-siren-shine" d="M40 60 a20 20 0 0 1 14 -18" fill="none" stroke-width="6" stroke-linecap="round"/>
    <rect class="dp-siren-base" x="16" y="82" width="88" height="16" rx="5"/></svg>`;
  function bonusIntro(fromRow = false) {
    const seen = bonusSeen().filter(d => d >= addDays(today(), -9));
    store.set(BONUS_SEEN_KEY, JSON.stringify([...seen, state.date]));
    popTook();
    track("bonus-intro");
    if (bonusKindOf(state.date) === "hints") loadHintsBonus(state.date);
    else setTimeout(() => { try { buildBonus(wordList, state.date); } catch (e) { /* built on Play */ } }, 600);
    const y = bonusYesterday();
    const el = document.createElement("div");
    el.id = "dpBonusIntro";
    el.className = "dp-survey dp-bonus-intro";
    el.innerHTML = `<div class="dp-sv-card dp-bonus-card" role="dialog" aria-label="${isSpecial(state.date) ? "Christmas special" : "Surprise bonus grid"}">
      ${SIREN_SVG}<div class="dp-beep"><span>BEEP</span> <span>BOOP</span></div>
      <div class="dp-sv-h">${isSpecial(state.date) ? "Christmas special!" : "Surprise bonus grid!"}</div>
      ${isSpecial(state.date) ? `<ul class="dp-bonus-rules"><li><b>This grid is very different.</b> Instead of getting feedback on your letters, you get hints about the theme of the word.</li><li>Guess, or ask for the next hint. Each one adds a point.</li><li>First a <b>practice grid</b>, then <b>3 grids that count</b>.</li><li>No timer.</li></ul>`
        : bonusKindOf(state.date) === "numbers" ? `<ul class="dp-bonus-rules"><li>Guess like always, but with <b>5-digit numbers</b>.</li><li>Green: right digit, right spot. Yellow: in the number, another spot.</li><li>No timer.</li></ul>`
        : bonusKindOf(state.date) === "hints" ? `<ul class="dp-bonus-rules"><li><b>No colors.</b> You get a hint about the secret word.</li><li>Guess, or ask for the next hint. Each one adds a point.</li><li>Fewer points is better.</li><li>No timer.</li></ul>`
        : bonusKindOf(state.date) === "arrows" ? `<ul class="dp-bonus-rules"><li>Guess like always, but each letter shows an <b>arrow</b>.</li><li><b>&larr;</b> the secret's letter comes earlier in the alphabet, <b>&rarr;</b> later, <b>&ndash;</b> it's the same.</li><li>The alphabet is right under the cards.</li><li>No timer.</li></ul>`
        : `<ul class="dp-bonus-rules"><li>Instead of picking, <b>type a word</b> (not one on the board).</li><li>Cross off the cards that don't fit: tap them, or press <b>Auto cross off</b>.</li><li>When one card is left, press the green <b>Solve!</b> button. A wrong one costs +1.</li><li>No timer.</li></ul>`}
      ${y ? `<p class="dp-bonus-yday">Yesterday's word that solved it all: <b>${y.toUpperCase()}</b></p>` : ""}
      <div class="dp-sv-pick"><button type="button" data-bonus="skip">Skip</button><button type="button" class="is-on" data-bonus="play">Play it</button></div></div>`;
    el.addEventListener("click", event => {
      const b = event.target.closest("[data-bonus]");
      if (!b) return;
      el.remove();
      if (b.dataset.bonus === "skip") { track("bonus-skip"); if (!fromRow) endScreen(); return; }
      track("bonus-play");
      endAfterBonus = !fromRow;
      open("bonus");
    });
    ($("dailyPickScreen") || document.body).appendChild(el);
    setTimeout(beepBoop, 250);
  }
  // Today's bonus grid, once solved: { n (guesses or words), kind }, else null.
  function bonusResult(date) {
    if (!BONUS4_ON) return null;
    let b = slots.bonus.state;
    try { if (!b || b.date !== date) b = JSON.parse(store.get(GAMES.bonus.storeKey) || "null"); } catch (e) { return null; }
    return b && b.date === date && bonusFinished(b) ? { n: bonusTotal(b), kind: bonusKindOf(date), special: isSpecial(date), grids: bonusRounds(b).map(bonusScore) } : null;
  }
  const BONUS_LABELS = { arrows: "Arrows", typed: "Typing", numbers: "Numbers", flags: "Flags", hints: "Hints" };
  const bonusLabel = kind => BONUS_LABELS[kind] || "Typing";
  // After a bonus grid: did they like it? (One tap, kept for the admin's Key stats.)
  const likeKey = kind => `umt.unstruck.bonusLike.${today()}.${kind}`;
  const bonusLikeHtml = kind => `<div class="dp-bonus-like" data-like-kind="${kind}">${store.get(likeKey(kind)) ? "<b>Thanks!</b>"
    : `<b>Did you like this grid?</b><div><button type="button" data-like="like">Like</button><button type="button" data-like="nolike">Don't like</button></div>`}</div>`;
  function bonusLikeSend(button) {
    const box = button.closest("[data-like-kind]"), kind = box.dataset.likeKind, vote = button.dataset.like;
    store.set(likeKey(kind), vote);
    box.innerHTML = "<b>Thanks!</b>";
    const device = boardDevice();
    if (device && !DEMO) boardPost("event", { device, name: `bonus-${vote}-${kind}` }).catch(() => { /* offline: skip */ });
  }
  // The Christmas special's row in the results' events table: Play, or its points.
  function specialRow(row) {
    if (!BONUS4_ON || !isSpecial(state.date)) return "";
    const done = bonusResult(state.date);
    return row("", "Christmas special:", `<button type="button" class="${done ? "dp-evt-done" : "dp-evt-go"}" data-bonus-open>${done ? `${done.n} ${done.n === 1 ? "point" : "points"}` : "Play"}</button>`);
  }
  // On the Daily's results: back into today's bonus if it's not finished, and
  // yesterday's word that solved it all.
  function bonusResultsLine() {
    if (!BONUS4_ON || game !== "daily" || playMode !== "daily" || DEMO) return "";
    const y = bonusYesterday();
    let b = slots.bonus.state;
    try { b = b || JSON.parse(store.get(GAMES.bonus.storeKey) || "null"); } catch (e) { /* none */ }
    const open_ = !isSpecial(state.date) && bonusSeen().includes(state.date) && !(b && b.date === state.date && bonusFinished(b));
    return `${open_ ? `<button type="button" class="dp-next dp-side-btn dp-bonus-again" data-bonus-open>${isSpecial(state.date) ? "Christmas special" : "Bonus grid 4"}</button>` : ""}${y ? `<div class="dp-next-theme">Yesterday's bonus: <b>${y.toUpperCase()}</b> solved it in one word.</div>` : ""}`;
  }
  // The one everyday word that leaves only the secret, in its colors.
  function bonusSolverHtml(r) {
    const { solver, answer } = puzzles[0];
    if (!solver) return "";
    const found = r.guesses.includes(solver);
    const boxes = feedback(solver, answer).map((f, i) => `<span class="dp-solver-tile is-${f}" style="animation-delay:${200 + i * 110}ms">${solver[i].toUpperCase()}</span>`).join("");
    return `<div class="dp-bonus-solver"><div class="dp-bonus-solver-h">${found ? "You found the perfect word!" : "The perfect word"}</div>
      <div class="dp-solver-row">${boxes}</div>
      <p>Typing <b>${solver.toUpperCase()}</b> first rules out every card except the secret: solved in one go.</p></div>`;
  }
  // The Christmas special's results: points in all, each grid's, and its leaderboard.
  function renderSpecialSummary(root) {
    const n = bonusTotal(state);
    track("special-done", `${n} points`);
    setTitle(0);
    root.innerHTML = `<div class="dp-summary dp-bonus-done">
      <div class="dp-bonus-badge">Christmas special</div>
      <div class="dp-score"><div class="dp-score-main"><div><div class="dp-score-num">${n}</div><div class="dp-score-label">points</div></div></div></div>
      <div class="dp-end-cards">${bonusRounds(state).map((r, i) => `<div class="dp-end-card"><span class="dp-end-cname">GRID ${i + 1}</span><b>${bonusScore(r)}</b><span class="dp-end-cnote">${labelOf(puzzles[i + 1], puzzles[i + 1].answer)}</span></div>`).join("")}</div>
      <div class="dp-speed-note">The practice grid doesn't count.</div>
      ${boardOn() ? `<div class="dp-pane dp-pane-board dp-speed-board" data-pane="board"></div>` : ""}
      ${bonusLikeHtml(bonusKindOf(state.date))}
      <div class="dp-brag-row"><button type="button" class="dp-next dp-brag" data-bonus-back>See today's results</button></div>
      <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${CONTACT_HTML}</div></div>`;
    if (boardOn()) { boardRender(); boardLoad(); }
  }
  function renderBonusSummary(root) {
    if (isSpecial(state.date)) return renderSpecialSummary(root);
    const r = state.rounds[0];
    const n = bonusScore(r), hints = puzzles[0].kind === "themes";
    track("bonus-done", `${n} words`);
    root.innerHTML = `<div class="dp-summary dp-bonus-done">
      <div class="dp-bonus-badge">Bonus grid 4</div>
      <div class="dp-score"><div class="dp-score-main"><div><div class="dp-score-num">${n}</div><div class="dp-score-label">${hints ? (n === 1 ? "point" : "points") : puzzles[0].kind === "typed" ? (n === 1 ? "word typed" : "words typed") : n === 1 ? "guess" : "guesses"}</div></div></div>
        <div class="dp-score-verdict is-good">${n === 1 ? (puzzles[0].kind === "typed" ? "One word. Wow!" : "Hole in one!") : "Solved!"} The secret was <b>${labelOf(puzzles[0], puzzles[0].answer)}</b>.${r.misses ? ` <span class="dp-bonus-miss">Includes ${r.misses} for wrong guesses.</span>` : ""}</div></div>
      ${bonusSolverHtml(r)}
      ${bonusLikeHtml(bonusKindOf(state.date))}
      <div class="dp-brag-row"><button type="button" class="dp-next dp-brag" data-bonus-back>See today's results</button></div>
      <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${CONTACT_HTML}</div></div>`;
  }

  // The Friday special's one grid: the week's twist.
  function buildSunday(cat, date, list) {
    const s = fridaySpecial(date);
    if (!s) return [];
    const seed = `unstruck-sunday-1:${date}:${s.kind}`;
    const recipe = pickRecipe(mulberry32(hash(`${seed}:recipe`)));
    if (s.kind === "colors") return [{ kind: "colors", ...buildColors(seed), mode: "full" }];
    if (PIC_KINDS.includes(s.kind)) return [picPuzzle(cat, s.kind, seed)].filter(Boolean);
    // Big: 18 words, full colors. Small: 12 words, counts only (like grid 3).
    const size = s.kind === "big" ? BIG_GRID : s.kind === "small" ? MINI_WORDS : WORD_COUNT;
    const { answer, words } = buildPuzzle(list, seed, new Set(), recipe, size);
    return [{ kind: s.kind, answer, words, mode: s.kind === "small" ? "counts" : "full" }];
  }

  const itemOf = (kind, id) => catalog[kind].byId[id];
  // The thing a puzzle's tile shows by name: the word, or the picture's name.
  const labelOf = (puzzle, id) => (PIC_KINDS.includes(puzzle.kind) ? itemOf(puzzle.kind, id).name
    : puzzle.kind === "colors" ? [...id].map(c => PAINTS[c].name).join(", ") : id.toUpperCase());
  // A row of paints as little swatches.
  const paintRow = (id, cls = "dp-paints") => `<span class="${cls}">${[...id].map(c => `<i style="background:${PAINTS[c].hex}"></i>`).join("")}</span>`;

  // Golf names for a score relative to par.
  function golfTerm(diff) {
    const names = { "-3": "Albatross", "-2": "Eagle", "-1": "Birdie", 0: "Par", 1: "Bogey", 2: "Double bogey", 3: "Triple bogey", 4: "Quadruple bogey" };
    return names[diff] || (diff < 0 ? "Albatross" : "Over par");
  }
  const relToPar = diff => (diff === 0 ? "even" : `${diff > 0 ? "+" : "−"}${Math.abs(diff)}`);

  // Wordle feedback for two words: a letter is only yellow as many times as
  // the answer still has it.
  function feedback(guess, answer) {
    const n = guess.length;
    const result = Array(n).fill("absent");
    const left = {};
    for (let i = 0; i < n; i++) {
      if (guess[i] === answer[i]) result[i] = "correct";
      else left[answer[i]] = (left[answer[i]] || 0) + 1;
    }
    for (let i = 0; i < n; i++) {
      if (result[i] === "correct") continue;
      if (left[guess[i]] > 0) { result[i] = "present"; left[guess[i]]--; }
    }
    return result;
  }

  // Feedback for a picture's color cells (one character per cell): green
  // where the secret has the same color in the same cell; yellow wherever the
  // secret has that color anywhere else, however many cells that is; gray
  // where the secret has none of that color. An emoji's empty background
  // (".") isn't a color: those cells stay blank.
  function colorFeedback(guess, answer) {
    return [...guess].map((color, i) => (color === "." ? "none" : color === answer[i] ? "correct" : answer.includes(color) ? "present" : "absent"));
  }

  // ---- Analytics -----------------------------------------------------------------
  // Anonymous moments (no personal data). Only the key ones go to GoatCounter
  // (when its script is on the page, see unstruck/index.html), so its dashboard
  // stays short. All of them also go to the owner's own stats (/admin: the key
  // ones per day under "Key stats", the rest under "Other events"), once per
  // page load each, with the leaderboard's random browser id.
  // GoatCounter gets only a few key moments now.
  const KEY_EVENTS = new Set(["splash-play", "finished", "shared", "arrive-friend"]);
  // Our own database (it has a daily limit) keeps only what the admin pages
  // show: the survey and the daily reminder's yes / no.
  // (The first-day steps too, for the admin's funnel by source: Play, the tutorial, the first
  // guess of their own, grids 1 and 2. Once per browser a day.)
  const DB_EVENTS = /^(survey-|nt-|push-|pushpop-|remind-|splash-play$|tutorial-(start|done|skip-)|own-guess$|first-(open|start|tap|guess)$|solved-grid-[12]$|onb-|clue-|simple-|tut-(solve|short|old|easy|direct)$|step-)/;
  const eventsSent = new Set();
  function track(name, title) {
    if (DEMO) return;
    const path = `${game === "daily" || name.startsWith("survey-") ? "" : `${game}-`}${name}`;
    try {
      if (KEY_EVENTS.has(name)) window.goatcounter?.count?.({ path: `unstruck-${path}`, title: title || name, event: true });
      const ev = path.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 48);
      const device = boardDevice();
      if (!ev || !device || eventsSent.has(ev) || !DB_EVENTS.test(ev)) return;
      eventsSent.add(ev);
      // (The puzzle's day, so a game that runs past midnight stays one day. Offline: sent with the next visit.)
      const day = slots.daily?.state?.date || today();
      eventPost({ device, name: ev, day }).catch(() => eventsLater([...eventsWaiting(), { name: ev, day }]));
    } catch (e) { /* never break the game */ }
  }

  // (keepalive: still sent when the player leaves right after)
  const eventPost = body => fetch(`${API()}/api/event`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true });
  const EVENTS_KEY = "unstruck.eventsLater"; // steps that couldn't be sent (not umt.*: never synced)
  const eventsWaiting = () => { try { return JSON.parse(localStorage.getItem(EVENTS_KEY)) || []; } catch (e) { return []; } };
  const eventsLater = list => { try { if (list.length) localStorage.setItem(EVENTS_KEY, JSON.stringify(list.slice(-60))); else localStorage.removeItem(EVENTS_KEY); } catch (e) { /* storage blocked */ } };
  function eventsRetry() {
    const list = eventsWaiting(), device = boardDevice();
    if (!list.length || !device || DEMO) return;
    eventsLater([]);
    list.filter(x => dayIndex(today()) - dayIndex(x.day) <= 1).forEach(x => eventPost({ device, name: x.name, day: x.day }).catch(() => eventsLater([...eventsWaiting(), x])));
  }
  window.addEventListener("online", eventsRetry);
  // A new player's first minute, for the admin's Evaluation tab: opened the game, went past the
  // welcome card, tapped a word, made a guess (the tutorial's games count too). Only on their first day.
  const FIRST_KEY = "unstruck.firstDay";
  function firstOpen() { try { localStorage.setItem(FIRST_KEY, today()); } catch (e) { return; } track("first-open"); }
  function firstStep(step) { try { if (localStorage.getItem(FIRST_KEY) === (slots.daily?.state?.date || today())) track(`first-${step}`); } catch (e) { /* storage blocked */ } }

  // The tutorial test (ad visitors), step by step inside each tutorial (admin, Evaluation): only on
  // the day they got their tutorial. t1-t3: Tutorial 2's games; g1-g3: the day's grids.
  const STEPS_KEY = "unstruck.stepsDay";
  function logStep(name) { try { if (localStorage.getItem(STEPS_KEY) === (slots.daily?.state?.date || today())) track(`step-${name}`); } catch (e) { /* storage blocked */ } }
  const stepAt = () => (state?.solveTut ? `t${state.solvePart}` : playMode === "daily" && game === "daily" ? `g${current + 1}` : "");
  // Crossed a word out, after a guess (not the first tap of a double tap: that's looked at a moment later).
  function stepCross(r, at) {
    if (at && r.guesses.length && r.struck.some(w => !r.guesses.includes(w) && !(at === "t1" && SOLVE_START.struck.includes(w)))) logStep(`${at}-cross`);
  }

  // Visitors from an ad (a link with ?utm_source=...): their arrival, then
  // each step of their first day (Play, tutorial, finishing), counted apart
  // as unstruck-ad-..., so an ad's clicks can be followed to real plays.
  const AD_KEY = "umt.unstruck.adVisit";
  const AD_SOURCE = (() => { try { const q = new URLSearchParams(location.search); return (q.get("utm_source") || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 24); } catch (e) { return ""; } })();
  function adTrack(step) {
    try {
      const ad = JSON.parse(localStorage.getItem(AD_KEY) || "null");
      if (!ad || ad.day !== today()) return;
      const done = ad.steps || (ad.steps = {});
      if (done[step]) return; // once per step
      done[step] = 1;
      localStorage.setItem(AD_KEY, JSON.stringify(ad));
      const label = `${ad.src}${ad.campaign ? ` / ${ad.campaign}` : ""}${ad.content ? ` / ${ad.content}` : ""}: ${step}`;
      track(`ad-${step}`, label); // all ads together
      if (ad.content || ad.campaign) track(`ad-${ad.content || ad.campaign}-${step}`, label); // this ad on its own
    } catch (e) { /* storage blocked */ }
  }
  // The ad a visitor came from today (utm_content, else utm_campaign), for the stats ping.
  function adTag() {
    try { const ad = JSON.parse(localStorage.getItem(AD_KEY) || "null"); return ad && ad.day === today() ? (ad.content || ad.campaign || ad.src || "") : ""; } catch (e) { return ""; }
  }


  function load(count = PUZZLE_COUNT) {
    const date = G().period();
    try {
      const saved = JSON.parse(localStorage.getItem(G().storeKey));
      if (saved && saved.date === date && saved.rounds.length === count) return saved;
    } catch (e) { /* fall through */ }
    const rounds = Array.from({ length: count }, () => ({ guesses: [], struck: [], solved: false }));
    return { date, rounds };
  }

  function save() {
    if (playMode === "practice") return;
    try { localStorage.setItem(G().storeKey, JSON.stringify(state)); } catch (e) { /* private mode */ }
  }

  // ---- Streaks and stats -------------------------------------------------
  // HISTORY_KEY holds { "YYYY-MM-DD": { score, time, grids: [n, n, n] } } for
  // every finished day on this device.
  function loadHistory() {
    try { return JSON.parse(localStorage.getItem(G().historyKey)) || {}; } catch (e) { return {}; }
  }

  function recordDay() {
    const history = loadHistory();
    if (history[state.date]) return;
    history[state.date] = {
      score: totalGuesses(), time: timerOff() ? null : Math.round(elapsed()), grids: state.rounds.map(gridScore), ...(state.easy ? { easy: state.easy } : {}),
      gridTimes: timerOff() ? state.rounds.map(() => null) : gridTimes(), ...(timerOff() ? { untimed: true } : {})
    };
    track("finished", golfTerm(totalGuesses() - G().par));
    setTimeout(badgeButtonUpdate, 0);
    if (game === "daily" && playMode === "daily") adTrack("finished");
    try { localStorage.setItem(G().historyKey, JSON.stringify(history)); } catch (e) { /* private mode */ }
    // The first finished Daily earns First Star: opened right away, on the name.
    if (game === "daily" && playMode === "daily" && Object.keys(history).length === 1) {
      const b = badgeStore();
      if (!b.open.includes(1)) { b.open.push(1); if (!b.pick) b.pick = 1; badgeSave(b); store.set(FIRST_STAR_KEY, "1"); track("badge-auto-1"); }
    }
    if (game === "daily" && playMode === "daily") boardSubmit();
    acctSoon();
  }

  // ---- BADGE ART (made by scripts/gen-badges.py: edit that, then run it) ----
  const BADGE_DEFS = "<linearGradient id=\"ub-bz\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ff7a2a\"></stop><stop offset=\"1\" stop-color=\"#ff3d1f\"></stop></linearGradient><linearGradient id=\"ub-fo\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffb347\"></stop><stop offset=\"1\" stop-color=\"#ff4a1c\"></stop></linearGradient><linearGradient id=\"ub-fi\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffd25a\"></stop><stop offset=\"1\" stop-color=\"#fff6c8\"></stop></linearGradient><linearGradient id=\"ub-fm\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffc04a\"></stop><stop offset=\"1\" stop-color=\"#ff7a22\"></stop></linearGradient><linearGradient id=\"ub-bo\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop offset=\"0\" stop-color=\"#fff6b0\"></stop><stop offset=\".55\" stop-color=\"#ffd23a\"></stop><stop offset=\"1\" stop-color=\"#f0a010\"></stop></linearGradient><linearGradient id=\"ub-go\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffec8a\"></stop><stop offset=\"1\" stop-color=\"#f0a818\"></stop></linearGradient><linearGradient id=\"ub-wh\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffffff\"></stop><stop offset=\"1\" stop-color=\"#d6deea\"></stop></linearGradient><linearGradient id=\"ub-ctl\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#FFFFFF\"></stop><stop offset=\"1\" stop-color=\"#A6BED1\"></stop></linearGradient><linearGradient id=\"ub-fur\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#506C82\"></stop><stop offset=\"1\" stop-color=\"#111F2D\"></stop></linearGradient><linearGradient id=\"ub-skin\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#E0C6A3\"></stop><stop offset=\"1\" stop-color=\"#9B785B\"></stop></linearGradient><linearGradient id=\"ub-fr\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ff9a30\"></stop><stop offset=\"1\" stop-color=\"#e0280e\"></stop></linearGradient><radialGradient id=\"ub-gh\" cx=\".5\" cy=\".2\" r=\".8\"><stop offset=\"0\" stop-color=\"#55555e\"></stop><stop offset=\"1\" stop-color=\"#1e1e22\"></stop></radialGradient><radialGradient id=\"ub-sk\" cx=\".5\" cy=\".45\" r=\".6\"><stop offset=\"0\" stop-color=\"#8a7e74\"></stop><stop offset=\"1\" stop-color=\"#4c4540\"></stop></radialGradient><radialGradient id=\"ub-ey\" cx=\".55\" cy=\".5\" r=\".6\"><stop offset=\"0\" stop-color=\"#ffd24a\"></stop><stop offset=\"1\" stop-color=\"#e8561a\"></stop></radialGradient><radialGradient id=\"ub-cl\" cx=\".42\" cy=\".3\" r=\".85\"><stop offset=\"0\" stop-color=\"#b6ff8a\"></stop><stop offset=\".45\" stop-color=\"#4fd65c\"></stop><stop offset=\"1\" stop-color=\"#17883a\"></stop></radialGradient><linearGradient id=\"ub-cs\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop offset=\"0\" stop-color=\"#6fe07a\"></stop><stop offset=\"1\" stop-color=\"#238a3a\"></stop></linearGradient><linearGradient id=\"ub-gf\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#2b3a2e\"></stop><stop offset=\"1\" stop-color=\"#0b150c\"></stop></linearGradient><linearGradient id=\"ub-1-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffe27a\"></stop><stop offset=\"1\" stop-color=\"#e08a10\"></stop></linearGradient><radialGradient id=\"ub-1-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#2c3a8c\"></stop><stop offset=\"1\" stop-color=\"#0c1238\"></stop></radialGradient><radialGradient id=\"ub-1-g\"><stop offset=\"0\" stop-color=\"#fff0a0\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#fff0a0\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#8af4e6\"></stop><stop offset=\"1\" stop-color=\"#0e9494\"></stop></linearGradient><radialGradient id=\"ub-2-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#13808c\"></stop><stop offset=\"1\" stop-color=\"#05303a\"></stop></radialGradient><radialGradient id=\"ub-2-g\"><stop offset=\"0\" stop-color=\"#7ef0ff\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#7ef0ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-5-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#f0a060\"></stop><stop offset=\"1\" stop-color=\"#8a4416\"></stop></linearGradient><radialGradient id=\"ub-5-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#7a3a18\"></stop><stop offset=\"1\" stop-color=\"#381606\"></stop></radialGradient><radialGradient id=\"ub-5-g\"><stop offset=\"0\" stop-color=\"#ff9a3c\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#ff9a3c\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-10-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffb050\"></stop><stop offset=\"1\" stop-color=\"#c85a10\"></stop></linearGradient><radialGradient id=\"ub-10-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#3a1a46\"></stop><stop offset=\"1\" stop-color=\"#10061a\"></stop></radialGradient><radialGradient id=\"ub-10-g\"><stop offset=\"0\" stop-color=\"#ff8a3c\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#ff8a3c\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-20-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ff7a5a\"></stop><stop offset=\"1\" stop-color=\"#b81c10\"></stop></linearGradient><radialGradient id=\"ub-20-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#8a1e0c\"></stop><stop offset=\"1\" stop-color=\"#2e0603\"></stop></radialGradient><radialGradient id=\"ub-20-g\"><stop offset=\"0\" stop-color=\"#ff7a30\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#ff7a30\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-30-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#7cc4ff\"></stop><stop offset=\"1\" stop-color=\"#1a5ad0\"></stop></linearGradient><radialGradient id=\"ub-30-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#1d47a6\"></stop><stop offset=\"1\" stop-color=\"#0b1a4c\"></stop></radialGradient><radialGradient id=\"ub-30-g\"><stop offset=\"0\" stop-color=\"#5aa0ff\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#5aa0ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-50-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#D9E8F5\"></stop><stop offset=\"1\" stop-color=\"#45627C\"></stop></linearGradient><radialGradient id=\"ub-50-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#254B69\"></stop><stop offset=\"1\" stop-color=\"#081A2B\"></stop></radialGradient><radialGradient id=\"ub-50-g\"><stop offset=\"0\" stop-color=\"#9ab8ff\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#9ab8ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-75-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#8BF67A\"></stop><stop offset=\"1\" stop-color=\"#087B32\"></stop></linearGradient><radialGradient id=\"ub-75-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#145B39\"></stop><stop offset=\"1\" stop-color=\"#05291C\"></stop></radialGradient><radialGradient id=\"ub-75-g\"><stop offset=\"0\" stop-color=\"#7ad86a\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#7ad86a\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-100-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#e09cff\"></stop><stop offset=\"1\" stop-color=\"#7a2ad0\"></stop></linearGradient><radialGradient id=\"ub-100-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#7424c0\"></stop><stop offset=\"1\" stop-color=\"#33085e\"></stop></radialGradient><radialGradient id=\"ub-100-g\"><stop offset=\"0\" stop-color=\"#c878ff\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#c878ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1005-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#b6f29a\"></stop><stop offset=\"1\" stop-color=\"#3a8a2a\"></stop></linearGradient><radialGradient id=\"ub-1005-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#4a8c34\"></stop><stop offset=\"1\" stop-color=\"#173a12\"></stop></radialGradient><radialGradient id=\"ub-1005-g\"><stop offset=\"0\" stop-color=\"#a8f080\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#a8f080\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1010-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#f0c79a\"></stop><stop offset=\"1\" stop-color=\"#8a5a2e\"></stop></linearGradient><radialGradient id=\"ub-1010-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#7a4e2a\"></stop><stop offset=\"1\" stop-color=\"#2e1a0c\"></stop></radialGradient><radialGradient id=\"ub-1010-g\"><stop offset=\"0\" stop-color=\"#ffcf90\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#ffcf90\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1020-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#8fe6d8\"></stop><stop offset=\"1\" stop-color=\"#1b7f74\"></stop></linearGradient><radialGradient id=\"ub-1020-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#1d6f6a\"></stop><stop offset=\"1\" stop-color=\"#08302e\"></stop></radialGradient><radialGradient id=\"ub-1020-g\"><stop offset=\"0\" stop-color=\"#7fe8de\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#7fe8de\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1030-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#b0b8ff\"></stop><stop offset=\"1\" stop-color=\"#3a44b0\"></stop></linearGradient><radialGradient id=\"ub-1030-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#3a3f9c\"></stop><stop offset=\"1\" stop-color=\"#12143e\"></stop></radialGradient><radialGradient id=\"ub-1030-g\"><stop offset=\"0\" stop-color=\"#9aa4ff\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#9aa4ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1050-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ff9a9a\"></stop><stop offset=\"1\" stop-color=\"#a8242a\"></stop></linearGradient><radialGradient id=\"ub-1050-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#8c2228\"></stop><stop offset=\"1\" stop-color=\"#350a0d\"></stop></radialGradient><radialGradient id=\"ub-1050-g\"><stop offset=\"0\" stop-color=\"#ff8a8a\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#ff8a8a\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1075-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffe08a\"></stop><stop offset=\"1\" stop-color=\"#c98a10\"></stop></linearGradient><radialGradient id=\"ub-1075-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#b0700c\"></stop><stop offset=\"1\" stop-color=\"#3e2604\"></stop></radialGradient><radialGradient id=\"ub-1075-g\"><stop offset=\"0\" stop-color=\"#ffe070\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#ffe070\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1100-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#9ec4ff\"></stop><stop offset=\"1\" stop-color=\"#1f4f9c\"></stop></linearGradient><radialGradient id=\"ub-1100-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#1d3f7c\"></stop><stop offset=\"1\" stop-color=\"#08142e\"></stop></radialGradient><radialGradient id=\"ub-1100-g\"><stop offset=\"0\" stop-color=\"#8ab8ff\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#8ab8ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1200-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#d6c29a\"></stop><stop offset=\"1\" stop-color=\"#6e5630\"></stop></linearGradient><radialGradient id=\"ub-1200-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#5e4a2a\"></stop><stop offset=\"1\" stop-color=\"#221a0c\"></stop></radialGradient><radialGradient id=\"ub-1200-g\"><stop offset=\"0\" stop-color=\"#e8d29a\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#e8d29a\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2001-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#fff1b0\"></stop><stop offset=\"1\" stop-color=\"#c9900f\"></stop></linearGradient><radialGradient id=\"ub-2001-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#2f7a3c\"></stop><stop offset=\"1\" stop-color=\"#06260f\"></stop></radialGradient><radialGradient id=\"ub-2001-g\"><stop offset=\"0\" stop-color=\"#9dff8a\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#9dff8a\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2101-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#a6f0b4\"></stop><stop offset=\"1\" stop-color=\"#2f7a3c\"></stop></linearGradient><radialGradient id=\"ub-2101-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#2f6a46\"></stop><stop offset=\"1\" stop-color=\"#0c2216\"></stop></radialGradient><radialGradient id=\"ub-2101-g\"><stop offset=\"0\" stop-color=\"#9dff8a\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#9dff8a\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2102-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#9ec4ff\"></stop><stop offset=\"1\" stop-color=\"#1f4f9c\"></stop></linearGradient><radialGradient id=\"ub-2102-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#1d3f7c\"></stop><stop offset=\"1\" stop-color=\"#08142e\"></stop></radialGradient><radialGradient id=\"ub-2102-g\"><stop offset=\"0\" stop-color=\"#8ab8ff\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#8ab8ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2103-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#d2b8ff\"></stop><stop offset=\"1\" stop-color=\"#6a3ac0\"></stop></linearGradient><radialGradient id=\"ub-2103-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#5630a4\"></stop><stop offset=\"1\" stop-color=\"#1b0c3c\"></stop></radialGradient><radialGradient id=\"ub-2103-g\"><stop offset=\"0\" stop-color=\"#c8a4ff\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#c8a4ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2104-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffc98a\"></stop><stop offset=\"1\" stop-color=\"#b8601a\"></stop></linearGradient><radialGradient id=\"ub-2104-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#8a3a1a\"></stop><stop offset=\"1\" stop-color=\"#320f06\"></stop></radialGradient><radialGradient id=\"ub-2104-g\"><stop offset=\"0\" stop-color=\"#ffb060\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#ffb060\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2105-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#c8d6e4\"></stop><stop offset=\"1\" stop-color=\"#5a7088\"></stop></linearGradient><radialGradient id=\"ub-2105-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#34485c\"></stop><stop offset=\"1\" stop-color=\"#101a24\"></stop></radialGradient><radialGradient id=\"ub-2105-g\"><stop offset=\"0\" stop-color=\"#a8c8e8\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#a8c8e8\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2106-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffe9a8\"></stop><stop offset=\"1\" stop-color=\"#b98a1a\"></stop></linearGradient><radialGradient id=\"ub-2106-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#34312d\"></stop><stop offset=\"1\" stop-color=\"#0e0d0c\"></stop></radialGradient><radialGradient id=\"ub-2106-g\"><stop offset=\"0\" stop-color=\"#ffd870\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#ffd870\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2107-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ff9a9a\"></stop><stop offset=\"1\" stop-color=\"#a8242a\"></stop></linearGradient><radialGradient id=\"ub-2107-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#8c2228\"></stop><stop offset=\"1\" stop-color=\"#350a0d\"></stop></radialGradient><radialGradient id=\"ub-2107-g\"><stop offset=\"0\" stop-color=\"#ff8a8a\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#ff8a8a\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2108-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#7cc4ff\"></stop><stop offset=\"1\" stop-color=\"#1a5ad0\"></stop></linearGradient><radialGradient id=\"ub-2108-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#1d47a6\"></stop><stop offset=\"1\" stop-color=\"#0b1a4c\"></stop></radialGradient><radialGradient id=\"ub-2108-g\"><stop offset=\"0\" stop-color=\"#5aa0ff\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#5aa0ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-2109-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#8af4e6\"></stop><stop offset=\"1\" stop-color=\"#0e9494\"></stop></linearGradient><radialGradient id=\"ub-2109-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#0f5a72\"></stop><stop offset=\"1\" stop-color=\"#05202e\"></stop></radialGradient><radialGradient id=\"ub-2109-g\"><stop offset=\"0\" stop-color=\"#7ef0ff\" stop-opacity=\"0.3\"></stop><stop offset=\"1\" stop-color=\"#7ef0ff\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-1365-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffe9a8\"></stop><stop offset=\"1\" stop-color=\"#b98a1a\"></stop></linearGradient><radialGradient id=\"ub-1365-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#6a2a9c\"></stop><stop offset=\"1\" stop-color=\"#26083e\"></stop></radialGradient><radialGradient id=\"ub-1365-g\"><stop offset=\"0\" stop-color=\"#ffd870\" stop-opacity=\"0.5\"></stop><stop offset=\"1\" stop-color=\"#ffd870\" stop-opacity=\"0\"></stop></radialGradient><linearGradient id=\"ub-3001-r\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffe9a8\"></stop><stop offset=\"1\" stop-color=\"#b98a1a\"></stop></linearGradient><radialGradient id=\"ub-3001-d\" cx=\".5\" cy=\".35\" r=\".65\"><stop offset=\"0\" stop-color=\"#34312d\"></stop><stop offset=\"1\" stop-color=\"#0e0d0c\"></stop></radialGradient><radialGradient id=\"ub-3001-g\"><stop offset=\"0\" stop-color=\"#ffd870\" stop-opacity=\"0.14\"></stop><stop offset=\"1\" stop-color=\"#ffd870\" stop-opacity=\"0\"></stop></radialGradient>";
  const BADGE_ART = {"1": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-1-g)\"></circle><g transform=\"translate(32 27) scale(0.78) translate(-32 -32)\"><polygon points=\"32.0,14.0 36.8,26.4 50.1,27.1 39.8,35.5 43.2,48.4 32.0,41.2 20.8,48.4 24.2,35.5 13.9,27.1 27.2,26.4\" fill=\"#b86a00\" transform=\"translate(0 1.6)\"></polygon><polygon points=\"32.0,14.0 36.8,26.4 50.1,27.1 39.8,35.5 43.2,48.4 32.0,41.2 20.8,48.4 24.2,35.5 13.9,27.1 27.2,26.4\" fill=\"url(#ub-go)\" stroke=\"#fff3b0\" stroke-width=\"1\" stroke-linejoin=\"round\"></polygon><polygon points=\"32.0,24.0 34.4,29.8 40.6,30.2 35.8,34.2 37.3,40.3 32.0,37.0 26.7,40.3 28.2,34.2 23.4,30.2 29.6,29.8\" fill=\"#fff6c8\" opacity=\".45\"></polygon></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#0c1238\" stroke=\"url(#ub-1-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">1</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1-g)\"></circle><g transform=\"translate(32 32) scale(1.0) translate(-32 -32)\"><polygon points=\"32.0,14.0 36.8,26.4 50.1,27.1 39.8,35.5 43.2,48.4 32.0,41.2 20.8,48.4 24.2,35.5 13.9,27.1 27.2,26.4\" fill=\"#b86a00\" transform=\"translate(0 1.6)\"></polygon><polygon points=\"32.0,14.0 36.8,26.4 50.1,27.1 39.8,35.5 43.2,48.4 32.0,41.2 20.8,48.4 24.2,35.5 13.9,27.1 27.2,26.4\" fill=\"url(#ub-go)\" stroke=\"#fff3b0\" stroke-width=\"1\" stroke-linejoin=\"round\"></polygon><polygon points=\"32.0,24.0 34.4,29.8 40.6,30.2 35.8,34.2 37.3,40.3 32.0,37.0 26.7,40.3 28.2,34.2 23.4,30.2 29.6,29.8\" fill=\"#fff6c8\" opacity=\".45\"></polygon></g>"}, "2": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-2-g)\"></circle><g transform=\"translate(32 25.5) scale(0.74) translate(-32 -32)\"><circle cx=\"12\" cy=\"18\" r=\"1.3\" fill=\"#ffffff\"></circle><circle cx=\"50\" cy=\"12\" r=\"1\" fill=\"#ffffff\"></circle><circle cx=\"53\" cy=\"46\" r=\"1.2\" fill=\"#ffffff\"></circle><path d=\"M16 50 l1 2.2 2.2 1 -2.2 1 -1 2.2 -1 -2.2 -2.2 -1 2.2 -1 Z\" fill=\"#fff6c8\"></path><g transform=\"rotate(38 32 32) translate(0 1)\"><path d=\"M26.5 41 C26.5 48.5 29.5 53 32 58 C34.5 53 37.5 48.5 37.5 41 Z\" fill=\"url(#ub-fo)\"></path><path d=\"M29.3 41 C29.3 46.5 30.8 49.5 32 52.5 C33.2 49.5 34.7 46.5 34.7 41 Z\" fill=\"url(#ub-fi)\"></path><path d=\"M23 29 L14.5 39.5 L16.5 44.5 L24 39.5 Z M41 29 L49.5 39.5 L47.5 44.5 L40 39.5 Z\" fill=\"#d8323a\"></path><path d=\"M32 6 C40.5 12 43 23 41.5 39 H22.5 C21 23 23.5 12 32 6 Z\" fill=\"url(#ub-wh)\"></path><path d=\"M32 6 C40.5 12 43 23 41.5 39 H36 C37 24 35.5 13 32 6 Z\" fill=\"#c3cddb\" opacity=\".6\"></path><path d=\"M32 6 C36.2 9 38.6 12.6 39.8 16.5 H24.2 C25.4 12.6 27.8 9 32 6 Z\" fill=\"#e8413a\"></path><circle cx=\"32\" cy=\"24.5\" r=\"5\" fill=\"#2a3346\"></circle><circle cx=\"32\" cy=\"24.5\" r=\"3.3\" fill=\"#5ec8ff\"></circle><circle cx=\"30.8\" cy=\"23.3\" r=\"1.1\" fill=\"#ffffff\"></circle><rect x=\"25.5\" y=\"38.5\" width=\"13\" height=\"3.4\" rx=\"1.2\" fill=\"#8e9aae\"></rect><path d=\"M32 30 V37\" stroke=\"#d8323a\" stroke-width=\"2.4\" stroke-linecap=\"round\"></path></g></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#05303a\" stroke=\"url(#ub-2-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">2</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2-g)\"></circle><g transform=\"translate(32 32) scale(0.95) translate(-32 -32)\"><circle cx=\"12\" cy=\"18\" r=\"1.3\" fill=\"#ffffff\"></circle><circle cx=\"50\" cy=\"12\" r=\"1\" fill=\"#ffffff\"></circle><circle cx=\"53\" cy=\"46\" r=\"1.2\" fill=\"#ffffff\"></circle><path d=\"M16 50 l1 2.2 2.2 1 -2.2 1 -1 2.2 -1 -2.2 -2.2 -1 2.2 -1 Z\" fill=\"#fff6c8\"></path><g transform=\"rotate(38 32 32) translate(0 1)\"><path d=\"M26.5 41 C26.5 48.5 29.5 53 32 58 C34.5 53 37.5 48.5 37.5 41 Z\" fill=\"url(#ub-fo)\"></path><path d=\"M29.3 41 C29.3 46.5 30.8 49.5 32 52.5 C33.2 49.5 34.7 46.5 34.7 41 Z\" fill=\"url(#ub-fi)\"></path><path d=\"M23 29 L14.5 39.5 L16.5 44.5 L24 39.5 Z M41 29 L49.5 39.5 L47.5 44.5 L40 39.5 Z\" fill=\"#d8323a\"></path><path d=\"M32 6 C40.5 12 43 23 41.5 39 H22.5 C21 23 23.5 12 32 6 Z\" fill=\"url(#ub-wh)\"></path><path d=\"M32 6 C40.5 12 43 23 41.5 39 H36 C37 24 35.5 13 32 6 Z\" fill=\"#c3cddb\" opacity=\".6\"></path><path d=\"M32 6 C36.2 9 38.6 12.6 39.8 16.5 H24.2 C25.4 12.6 27.8 9 32 6 Z\" fill=\"#e8413a\"></path><circle cx=\"32\" cy=\"24.5\" r=\"5\" fill=\"#2a3346\"></circle><circle cx=\"32\" cy=\"24.5\" r=\"3.3\" fill=\"#5ec8ff\"></circle><circle cx=\"30.8\" cy=\"23.3\" r=\"1.1\" fill=\"#ffffff\"></circle><rect x=\"25.5\" y=\"38.5\" width=\"13\" height=\"3.4\" rx=\"1.2\" fill=\"#8e9aae\"></rect><path d=\"M32 30 V37\" stroke=\"#d8323a\" stroke-width=\"2.4\" stroke-linecap=\"round\"></path></g></g>"}, "5": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-5-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-5-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-5-g)\"></circle><g transform=\"translate(32 27) scale(0.8) translate(-32 -32)\"><g transform=\"translate(17.00 17.00) scale(1.25)\"><path d=\"M12 1 C14 6 19 9 19 15 C19 19.5 15.9 23 12 23 C8.1 23 5 19.5 5 15 C5 11 7.5 8.5 9 6 C9.5 9 10.5 10.5 11.5 11 C11 7.5 11 4 12 1 Z\" fill=\"url(#ub-fo)\"></path><path d=\"M12 11 C14 14 16 15.5 16 18 C16 20.5 14.2 22 12 22 C9.8 22 8 20.5 8 18 C8 15.5 10 14 12 11 Z\" fill=\"url(#ub-fi)\"></path></g></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#381606\" stroke=\"url(#ub-5-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">5</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-5-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-5-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-5-g)\"></circle><g transform=\"translate(32 32) scale(1.0) translate(-32 -32)\"><g transform=\"translate(17.00 17.00) scale(1.25)\"><path d=\"M12 1 C14 6 19 9 19 15 C19 19.5 15.9 23 12 23 C8.1 23 5 19.5 5 15 C5 11 7.5 8.5 9 6 C9.5 9 10.5 10.5 11.5 11 C11 7.5 11 4 12 1 Z\" fill=\"url(#ub-fo)\"></path><path d=\"M12 11 C14 14 16 15.5 16 18 C16 20.5 14.2 22 12 22 C9.8 22 8 20.5 8 18 C8 15.5 10 14 12 11 Z\" fill=\"url(#ub-fi)\"></path></g></g>"}, "10": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-10-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-10-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-10-g)\"></circle><g transform=\"translate(32 27) scale(0.86) translate(-32 -32)\"><g transform=\"translate(13.40 13.40) scale(1.55)\"><path d=\"M12 0 C13.2 4.2 16.8 6.6 16.6 11.6 C18.2 10.3 18.9 8.4 18.8 6.4 C21.9 9.6 23.4 13.3 23.4 16.6 C23.4 21 19.3 24 12 24 C4.7 24 0.6 21 0.6 16.6 C0.6 13.4 2.1 10.4 4.5 8.3 C4.3 10.3 4.9 11.9 6.3 12.9 C6 7.7 8.4 3.7 12 0 Z\" fill=\"#a81e10\" transform=\"translate(0 .7)\"></path><path d=\"M12 0 C13.2 4.2 16.8 6.6 16.6 11.6 C18.2 10.3 18.9 8.4 18.8 6.4 C21.9 9.6 23.4 13.3 23.4 16.6 C23.4 21 19.3 24 12 24 C4.7 24 0.6 21 0.6 16.6 C0.6 13.4 2.1 10.4 4.5 8.3 C4.3 10.3 4.9 11.9 6.3 12.9 C6 7.7 8.4 3.7 12 0 Z\" fill=\"url(#ub-bz)\"></path><path d=\"M12 7.5 C14.3 11 17.2 12.6 17.2 16.8 C17.2 20.3 15 22.6 12 22.6 C9 22.6 6.8 20.3 6.8 16.8 C6.8 13.8 8.8 11.4 10.3 9.8 C10.6 11.8 11.2 12.8 12.1 13.3 C11.6 11.3 11.4 9.4 12 7.5 Z\" fill=\"#ffd23a\"></path><path d=\"M12 14.6 C13.6 16.6 14.6 17.7 14.6 19.5 C14.6 21.1 13.5 22.1 12 22.1 C10.5 22.1 9.4 21.1 9.4 19.5 C9.4 17.7 10.4 16.6 12 14.6 Z\" fill=\"#fff7d6\"></path></g></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#10061a\" stroke=\"url(#ub-10-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">10</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-10-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-10-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-10-g)\"></circle><g transform=\"translate(32 32) scale(1.0) translate(-32 -32)\"><g transform=\"translate(13.40 13.40) scale(1.55)\"><path d=\"M12 0 C13.2 4.2 16.8 6.6 16.6 11.6 C18.2 10.3 18.9 8.4 18.8 6.4 C21.9 9.6 23.4 13.3 23.4 16.6 C23.4 21 19.3 24 12 24 C4.7 24 0.6 21 0.6 16.6 C0.6 13.4 2.1 10.4 4.5 8.3 C4.3 10.3 4.9 11.9 6.3 12.9 C6 7.7 8.4 3.7 12 0 Z\" fill=\"#a81e10\" transform=\"translate(0 .7)\"></path><path d=\"M12 0 C13.2 4.2 16.8 6.6 16.6 11.6 C18.2 10.3 18.9 8.4 18.8 6.4 C21.9 9.6 23.4 13.3 23.4 16.6 C23.4 21 19.3 24 12 24 C4.7 24 0.6 21 0.6 16.6 C0.6 13.4 2.1 10.4 4.5 8.3 C4.3 10.3 4.9 11.9 6.3 12.9 C6 7.7 8.4 3.7 12 0 Z\" fill=\"url(#ub-bz)\"></path><path d=\"M12 7.5 C14.3 11 17.2 12.6 17.2 16.8 C17.2 20.3 15 22.6 12 22.6 C9 22.6 6.8 20.3 6.8 16.8 C6.8 13.8 8.8 11.4 10.3 9.8 C10.6 11.8 11.2 12.8 12.1 13.3 C11.6 11.3 11.4 9.4 12 7.5 Z\" fill=\"#ffd23a\"></path><path d=\"M12 14.6 C13.6 16.6 14.6 17.7 14.6 19.5 C14.6 21.1 13.5 22.1 12 22.1 C10.5 22.1 9.4 21.1 9.4 19.5 C9.4 17.7 10.4 16.6 12 14.6 Z\" fill=\"#fff7d6\"></path></g></g>"}, "20": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-20-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-20-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-20-g)\"></circle><g transform=\"translate(32 25.5) scale(0.8) translate(-32 -32)\"><path d=\"M32 58 C18.5 58 10 49.5 10 38.5 C10 30 14 24.5 18.5 19.5 C18.5 24.5 20.5 28 23.5 29.5 C22 19 28 8 41 -5 C38 4 40 10 45 15 C47 12 47.5 9 47 6 C53 13 55.5 23 54.5 36 C53.5 49 45.5 58 32 58 Z\" fill=\"url(#ub-fr)\"></path><path d=\"M32 56 C22 56 16 49 16 40 C16 33 19.5 28.5 23 25 C23.5 29 25 31.5 27.5 33 C26.5 24 30 15 38 7 C37.5 14 40 19 44 23 C47 27 49 32 48.5 40 C48 49 41.5 56 32 56 Z\" fill=\"url(#ub-fm)\"></path><path d=\"M32 55 C26 55 22 50.5 22 44.5 C22 39 25 35.5 28 32.5 C28.5 35 29.5 36.5 31 37.5 C30.5 32 32.5 27 36.5 22.5 C37 27 39 30 41 33 C42.5 35.5 43 39 42.5 44 C42 50.5 37.5 55 32 55 Z\" fill=\"url(#ub-fi)\"></path><path d=\"M32 54 C29 54 27 51.5 27 48.5 C27 45 29.5 42.5 32 39.5 C34.5 42.5 37 45 37 48.5 C37 51.5 35 54 32 54 Z\" fill=\"#fffbe6\"></path></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#2e0603\" stroke=\"url(#ub-20-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">20</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-20-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-20-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-20-g)\"></circle><g transform=\"translate(32 32) scale(0.86) translate(-32 -32)\"><path d=\"M32 58 C18.5 58 10 49.5 10 38.5 C10 30 14 24.5 18.5 19.5 C18.5 24.5 20.5 28 23.5 29.5 C22 19 28 8 41 -5 C38 4 40 10 45 15 C47 12 47.5 9 47 6 C53 13 55.5 23 54.5 36 C53.5 49 45.5 58 32 58 Z\" fill=\"url(#ub-fr)\"></path><path d=\"M32 56 C22 56 16 49 16 40 C16 33 19.5 28.5 23 25 C23.5 29 25 31.5 27.5 33 C26.5 24 30 15 38 7 C37.5 14 40 19 44 23 C47 27 49 32 48.5 40 C48 49 41.5 56 32 56 Z\" fill=\"url(#ub-fm)\"></path><path d=\"M32 55 C26 55 22 50.5 22 44.5 C22 39 25 35.5 28 32.5 C28.5 35 29.5 36.5 31 37.5 C30.5 32 32.5 27 36.5 22.5 C37 27 39 30 41 33 C42.5 35.5 43 39 42.5 44 C42 50.5 37.5 55 32 55 Z\" fill=\"url(#ub-fi)\"></path><path d=\"M32 54 C29 54 27 51.5 27 48.5 C27 45 29.5 42.5 32 39.5 C34.5 42.5 37 45 37 48.5 C37 51.5 35 54 32 54 Z\" fill=\"#fffbe6\"></path></g>"}, "30": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-30-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-30-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-30-g)\"></circle><g transform=\"translate(32 25.5) scale(0.8) translate(-32 -32)\"><path d=\"M44 -3 L14 37 H29 L21 67 L54 24 H38 L50 -3 Z\" fill=\"url(#ub-bo)\"></path><path d=\"M44 -3 L28 19 H33 L50 -3 Z\" fill=\"#fffbe0\"></path></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#0b1a4c\" stroke=\"url(#ub-30-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">30</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-30-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-30-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-30-g)\"></circle><g transform=\"translate(32 32) scale(1.0) translate(-32 -32)\"><path d=\"M44 -3 L14 37 H29 L21 67 L54 24 H38 L50 -3 Z\" fill=\"url(#ub-bo)\"></path><path d=\"M44 -3 L28 19 H33 L50 -3 Z\" fill=\"#fffbe0\"></path></g>"}, "50": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-50-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-50-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-50-g)\"></circle><g transform=\"translate(32 25.5) scale(1.16) translate(-32 -32)\"><g transform=\"translate(32 32) scale(.5) translate(-64 -57)\"><path d=\"M39 34 Q28 34 24 51 L20 66 Q17 79 28 80 Q35 81 46 68 H82 Q93 81 100 80 Q111 79 108 66 L104 51 Q100 34 89 34 H76 L71 39 H57 L52 34 Z\" fill=\"url(#ub-ctl)\" stroke=\"#EAF5FF\" stroke-width=\"1.5\"></path><path d=\"M37 43 H45 V51 H53 V59 H45 V67 H37 V59 H29 V51 H37 Z\" fill=\"#17364D\" stroke-linejoin=\"round\"></path><g stroke=\"#183347\" stroke-width=\"1.2\"><circle cx=\"86\" cy=\"43\" r=\"4\" fill=\"#65C84C\"></circle><circle cx=\"77\" cy=\"52\" r=\"4\" fill=\"#38A7E6\"></circle><circle cx=\"95\" cy=\"52\" r=\"4\" fill=\"#F45B39\"></circle><circle cx=\"86\" cy=\"61\" r=\"4\" fill=\"#E5C63C\"></circle></g></g></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#081A2B\" stroke=\"url(#ub-50-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">50</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-50-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-50-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-50-g)\"></circle><g transform=\"translate(32 32) scale(1.45) translate(-32 -32)\"><g transform=\"translate(32 32) scale(.5) translate(-64 -57)\"><path d=\"M39 34 Q28 34 24 51 L20 66 Q17 79 28 80 Q35 81 46 68 H82 Q93 81 100 80 Q111 79 108 66 L104 51 Q100 34 89 34 H76 L71 39 H57 L52 34 Z\" fill=\"url(#ub-ctl)\" stroke=\"#EAF5FF\" stroke-width=\"1.5\"></path><path d=\"M37 43 H45 V51 H53 V59 H45 V67 H37 V59 H29 V51 H37 Z\" fill=\"#17364D\" stroke-linejoin=\"round\"></path><g stroke=\"#183347\" stroke-width=\"1.2\"><circle cx=\"86\" cy=\"43\" r=\"4\" fill=\"#65C84C\"></circle><circle cx=\"77\" cy=\"52\" r=\"4\" fill=\"#38A7E6\"></circle><circle cx=\"95\" cy=\"52\" r=\"4\" fill=\"#F45B39\"></circle><circle cx=\"86\" cy=\"61\" r=\"4\" fill=\"#E5C63C\"></circle></g></g></g>"}, "75": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-75-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-75-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-75-g)\"></circle><g transform=\"translate(32 25.5) scale(1.26) translate(-32 -32)\"><g transform=\"translate(32 32) scale(.5) translate(-64 -56)\"><ellipse cx=\"35\" cy=\"54\" rx=\"10\" ry=\"12\" fill=\"#A4876D\"></ellipse><ellipse cx=\"93\" cy=\"54\" rx=\"10\" ry=\"12\" fill=\"#A4876D\"></ellipse><path d=\"M64 22 C45 22 35 39 35 54 L28 72 Q29 88 47 90 H81 Q99 88 100 72 L93 54 C93 39 83 22 64 22 Z\" fill=\"url(#ub-fur)\" stroke=\"#13232D\" stroke-width=\"2\"></path><path d=\"M39 48 Q43 38 54 45 L64 50 L74 45 Q85 38 89 48 Q93 58 80 64 H48 Q35 58 39 48 Z\" fill=\"url(#ub-skin)\"></path><path d=\"M43 48 Q49 45 60 54 L57 59 Q46 59 43 48 Z M85 48 Q79 45 68 54 L71 59 Q82 59 85 48 Z\" fill=\"#15212B\"></path><path d=\"M47 53 L56 55 M72 55 L81 53\" fill=\"none\" stroke=\"#E5BD7E\" stroke-width=\"2.5\" stroke-linecap=\"round\"></path><path d=\"M64 57 Q50 57 46 68 Q39 80 48 85 Q64 92 80 85 Q89 80 82 68 Q78 57 64 57 Z\" fill=\"url(#ub-skin)\" stroke=\"#80654F\" stroke-width=\"1.3\"></path><path d=\"M54 64 Q58 60 62 66 Q59 71 54 67 Z M74 64 Q70 60 66 66 Q69 71 74 67 Z\" fill=\"#292625\"></path><path d=\"M51 80 Q64 73 77 80\" fill=\"none\" stroke=\"#332A26\" stroke-width=\"3\" stroke-linecap=\"round\"></path></g></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#05291C\" stroke=\"url(#ub-75-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">75</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-75-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-75-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-75-g)\"></circle><g transform=\"translate(32 32) scale(1.55) translate(-32 -32)\"><g transform=\"translate(32 32) scale(.5) translate(-64 -56)\"><ellipse cx=\"35\" cy=\"54\" rx=\"10\" ry=\"12\" fill=\"#A4876D\"></ellipse><ellipse cx=\"93\" cy=\"54\" rx=\"10\" ry=\"12\" fill=\"#A4876D\"></ellipse><path d=\"M64 22 C45 22 35 39 35 54 L28 72 Q29 88 47 90 H81 Q99 88 100 72 L93 54 C93 39 83 22 64 22 Z\" fill=\"url(#ub-fur)\" stroke=\"#13232D\" stroke-width=\"2\"></path><path d=\"M39 48 Q43 38 54 45 L64 50 L74 45 Q85 38 89 48 Q93 58 80 64 H48 Q35 58 39 48 Z\" fill=\"url(#ub-skin)\"></path><path d=\"M43 48 Q49 45 60 54 L57 59 Q46 59 43 48 Z M85 48 Q79 45 68 54 L71 59 Q82 59 85 48 Z\" fill=\"#15212B\"></path><path d=\"M47 53 L56 55 M72 55 L81 53\" fill=\"none\" stroke=\"#E5BD7E\" stroke-width=\"2.5\" stroke-linecap=\"round\"></path><path d=\"M64 57 Q50 57 46 68 Q39 80 48 85 Q64 92 80 85 Q89 80 82 68 Q78 57 64 57 Z\" fill=\"url(#ub-skin)\" stroke=\"#80654F\" stroke-width=\"1.3\"></path><path d=\"M54 64 Q58 60 62 66 Q59 71 54 67 Z M74 64 Q70 60 66 66 Q69 71 74 67 Z\" fill=\"#292625\"></path><path d=\"M51 80 Q64 73 77 80\" fill=\"none\" stroke=\"#332A26\" stroke-width=\"3\" stroke-linecap=\"round\"></path></g></g>"}, "100": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-100-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-100-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-100-g)\"></circle><g transform=\"translate(32 25.5) scale(1.5) translate(-32 -32)\"><g transform=\"translate(32 33) scale(.66) translate(-32 -32)\"><path d=\"M9 22 L20 34 L32 13 L44 34 L55 22 L51 53 H13 Z\" fill=\"url(#ub-go)\"></path><path d=\"M32 13 L44 34 L55 22 L51 53 H32 Z\" fill=\"url(#ub-go)\"></path><circle cx=\"9\" cy=\"20\" r=\"4.4\" fill=\"url(#ub-go)\"></circle><circle cx=\"32\" cy=\"10.5\" r=\"4.4\" fill=\"url(#ub-go)\"></circle><circle cx=\"55\" cy=\"20\" r=\"4.4\" fill=\"url(#ub-go)\"></circle><rect x=\"13\" y=\"42\" width=\"38\" height=\"7\" fill=\"#c98410\"></rect><path d=\"M32 41.5 L36 45.5 L32 49.5 L28 45.5 Z\" fill=\"#d0303a\"></path><path d=\"M32 41.5 L36 45.5 H28 Z\" fill=\"#ff8a8a\"></path><circle cx=\"21\" cy=\"45.5\" r=\"2\" fill=\"#fff1b0\"></circle><circle cx=\"43\" cy=\"45.5\" r=\"2\" fill=\"#fff1b0\"></circle></g></g><rect x=\"19.0\" y=\"45.5\" width=\"26\" height=\"13\" rx=\"6.5\" fill=\"#33085e\" stroke=\"url(#ub-100-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">100</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-100-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-100-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-100-g)\"></circle><g transform=\"translate(32 32) scale(1.85) translate(-32 -32)\"><g transform=\"translate(32 33) scale(.66) translate(-32 -32)\"><path d=\"M9 22 L20 34 L32 13 L44 34 L55 22 L51 53 H13 Z\" fill=\"url(#ub-go)\"></path><path d=\"M32 13 L44 34 L55 22 L51 53 H32 Z\" fill=\"url(#ub-go)\"></path><circle cx=\"9\" cy=\"20\" r=\"4.4\" fill=\"url(#ub-go)\"></circle><circle cx=\"32\" cy=\"10.5\" r=\"4.4\" fill=\"url(#ub-go)\"></circle><circle cx=\"55\" cy=\"20\" r=\"4.4\" fill=\"url(#ub-go)\"></circle><rect x=\"13\" y=\"42\" width=\"38\" height=\"7\" fill=\"#c98410\"></rect><path d=\"M32 41.5 L36 45.5 L32 49.5 L28 45.5 Z\" fill=\"#d0303a\"></path><path d=\"M32 41.5 L36 45.5 H28 Z\" fill=\"#ff8a8a\"></path><circle cx=\"21\" cy=\"45.5\" r=\"2\" fill=\"#fff1b0\"></circle><circle cx=\"43\" cy=\"45.5\" r=\"2\" fill=\"#fff1b0\"></circle></g></g>"}, "1005": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1005-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1005-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-1005-g)\"></circle><g transform=\"translate(32 27) scale(0.84) translate(-32 -32)\"><ellipse cx=\"32\" cy=\"47.5\" rx=\"15\" ry=\"4.8\" fill=\"#6b4a2a\"></ellipse><ellipse cx=\"32\" cy=\"46.5\" rx=\"12\" ry=\"3\" fill=\"#86603a\"></ellipse><path d=\"M32 46 C32 40 31.5 35 32 29\" stroke=\"#4caf3c\" stroke-width=\"3\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M32 35 C25.5 35 19.5 31 18 23.5 C25.5 22.5 31 27 32 35 Z\" fill=\"#6fd04a\"></path><path d=\"M32 30 C33.5 21.5 40 16 48 16.5 C47.5 25 40.5 30 32 30 Z\" fill=\"#8be35e\"></path><path d=\"M31 33.5 C27 31 23.5 28 21 25 M33 29 C37 25.5 41 21.5 45.5 18.5\" stroke=\"#c9f5a8\" stroke-width=\"1.2\" stroke-linecap=\"round\" fill=\"none\"></path></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#173a12\" stroke=\"url(#ub-1005-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">5</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1005-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1005-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1005-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><ellipse cx=\"32\" cy=\"47.5\" rx=\"15\" ry=\"4.8\" fill=\"#6b4a2a\"></ellipse><ellipse cx=\"32\" cy=\"46.5\" rx=\"12\" ry=\"3\" fill=\"#86603a\"></ellipse><path d=\"M32 46 C32 40 31.5 35 32 29\" stroke=\"#4caf3c\" stroke-width=\"3\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M32 35 C25.5 35 19.5 31 18 23.5 C25.5 22.5 31 27 32 35 Z\" fill=\"#6fd04a\"></path><path d=\"M32 30 C33.5 21.5 40 16 48 16.5 C47.5 25 40.5 30 32 30 Z\" fill=\"#8be35e\"></path><path d=\"M31 33.5 C27 31 23.5 28 21 25 M33 29 C37 25.5 41 21.5 45.5 18.5\" stroke=\"#c9f5a8\" stroke-width=\"1.2\" stroke-linecap=\"round\" fill=\"none\"></path></g>"}, "1010": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1010-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1010-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-1010-g)\"></circle><g transform=\"translate(32 27) scale(0.84) translate(-32 -32)\"><path d=\"M25 19 C23 16 27 14 25 10.5 M31.5 19 C29.5 16 33.5 14 31.5 10.5 M38 19 C36 16 40 14 38 10.5\" stroke=\"#ffffff\" stroke-opacity=\".8\" stroke-width=\"2\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M43 28.5 h2.5 a6.5 6.5 0 0 1 0 13 h-2.5\" stroke=\"#c9d3e0\" stroke-width=\"3.6\" fill=\"none\"></path><rect x=\"17\" y=\"23\" width=\"27\" height=\"26\" rx=\"5\" fill=\"url(#ub-wh)\"></rect><ellipse cx=\"30.5\" cy=\"25.2\" rx=\"11.2\" ry=\"2.6\" fill=\"#6b3e1e\"></ellipse><path d=\"M30.5 41 C26 37.5 24.5 35.5 24.5 33.5 C24.5 31.6 26 30.4 27.6 30.4 C28.9 30.4 29.9 31.2 30.5 32.2 C31.1 31.2 32.1 30.4 33.4 30.4 C35 30.4 36.5 31.6 36.5 33.5 C36.5 35.5 35 37.5 30.5 41 Z\" fill=\"#e8413a\"></path></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#2e1a0c\" stroke=\"url(#ub-1010-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">10</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1010-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1010-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1010-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M25 19 C23 16 27 14 25 10.5 M31.5 19 C29.5 16 33.5 14 31.5 10.5 M38 19 C36 16 40 14 38 10.5\" stroke=\"#ffffff\" stroke-opacity=\".8\" stroke-width=\"2\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M43 28.5 h2.5 a6.5 6.5 0 0 1 0 13 h-2.5\" stroke=\"#c9d3e0\" stroke-width=\"3.6\" fill=\"none\"></path><rect x=\"17\" y=\"23\" width=\"27\" height=\"26\" rx=\"5\" fill=\"url(#ub-wh)\"></rect><ellipse cx=\"30.5\" cy=\"25.2\" rx=\"11.2\" ry=\"2.6\" fill=\"#6b3e1e\"></ellipse><path d=\"M30.5 41 C26 37.5 24.5 35.5 24.5 33.5 C24.5 31.6 26 30.4 27.6 30.4 C28.9 30.4 29.9 31.2 30.5 32.2 C31.1 31.2 32.1 30.4 33.4 30.4 C35 30.4 36.5 31.6 36.5 33.5 C36.5 35.5 35 37.5 30.5 41 Z\" fill=\"#e8413a\"></path></g>"}, "1020": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1020-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1020-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-1020-g)\"></circle><g transform=\"translate(32 27) scale(0.84) translate(-32 -32)\"><path d=\"M9 23 V48.5 C17.5 46.5 25.5 46.5 32 49.5 C38.5 46.5 46.5 46.5 55 48.5 V23 Z\" fill=\"#14608a\"></path><path d=\"M32 21.5 C26 18.5 18 18.5 11.5 20.5 V45.5 C18 43.5 26 43.5 32 46.5 Z\" fill=\"url(#ub-wh)\"></path><path d=\"M32 21.5 C38 18.5 46 18.5 52.5 20.5 V45.5 C46 43.5 38 43.5 32 46.5 Z\" fill=\"#e6ecf4\"></path><path d=\"M15.5 26 C20 25 25 25 28.5 26.5 M15.5 31 C20 30 25 30 28.5 31.5 M15.5 36 C20 35 25 35 28.5 36.5 M35.5 26.5 C39 25 44 25 48.5 26 M35.5 31.5 C39 30 44 30 48.5 31 M35.5 36.5 C39 35 44 35 48.5 36\" stroke=\"#a9b8cb\" stroke-width=\"1.3\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M44 19.8 V30 L46.5 27.8 L49 30 V20.2\" fill=\"#e8413a\"></path></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#08302e\" stroke=\"url(#ub-1020-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">20</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1020-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1020-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1020-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M9 23 V48.5 C17.5 46.5 25.5 46.5 32 49.5 C38.5 46.5 46.5 46.5 55 48.5 V23 Z\" fill=\"#14608a\"></path><path d=\"M32 21.5 C26 18.5 18 18.5 11.5 20.5 V45.5 C18 43.5 26 43.5 32 46.5 Z\" fill=\"url(#ub-wh)\"></path><path d=\"M32 21.5 C38 18.5 46 18.5 52.5 20.5 V45.5 C46 43.5 38 43.5 32 46.5 Z\" fill=\"#e6ecf4\"></path><path d=\"M15.5 26 C20 25 25 25 28.5 26.5 M15.5 31 C20 30 25 30 28.5 31.5 M15.5 36 C20 35 25 35 28.5 36.5 M35.5 26.5 C39 25 44 25 48.5 26 M35.5 31.5 C39 30 44 30 48.5 31 M35.5 36.5 C39 35 44 35 48.5 36\" stroke=\"#a9b8cb\" stroke-width=\"1.3\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M44 19.8 V30 L46.5 27.8 L49 30 V20.2\" fill=\"#e8413a\"></path></g>"}, "1030": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1030-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1030-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-1030-g)\"></circle><g transform=\"translate(32 27) scale(0.84) translate(-32 -32)\"><path d=\"M21 46 C28 32 41 16 57 4 C56 21 45 34 29 43 Z\" fill=\"url(#ub-wh)\"></path><path d=\"M21 46 C32 34 44 20 57 4\" stroke=\"#9aa6b6\" stroke-width=\"1.6\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M38 26 l5 1.8 M33 32 l5 1.8 M44 19 l4.5 1.6 M49 12.5 l4 1.4\" stroke=\"#c3cddb\" stroke-width=\"1.3\" stroke-linecap=\"round\"></path><path d=\"M19.5 47 L22.5 44 L23.5 45 L20.5 48.5 Z\" fill=\"#1b1a18\"></path><rect x=\"8\" y=\"38\" width=\"24\" height=\"19\" rx=\"5.5\" fill=\"url(#ub-wh)\"></rect><rect x=\"10.5\" y=\"45\" width=\"19\" height=\"9.5\" rx=\"3.5\" fill=\"#2c3e8c\"></rect><rect x=\"13.5\" y=\"32\" width=\"13\" height=\"7\" rx=\"1.8\" fill=\"#a8743a\"></rect><rect x=\"13.5\" y=\"32\" width=\"13\" height=\"2.4\" rx=\"1.2\" fill=\"#c99257\"></rect><rect x=\"11.5\" y=\"40.5\" width=\"4\" height=\"10\" rx=\"2\" fill=\"#ffffff\" opacity=\".55\"></rect></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#12143e\" stroke=\"url(#ub-1030-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">30</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1030-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1030-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1030-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M21 46 C28 32 41 16 57 4 C56 21 45 34 29 43 Z\" fill=\"url(#ub-wh)\"></path><path d=\"M21 46 C32 34 44 20 57 4\" stroke=\"#9aa6b6\" stroke-width=\"1.6\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M38 26 l5 1.8 M33 32 l5 1.8 M44 19 l4.5 1.6 M49 12.5 l4 1.4\" stroke=\"#c3cddb\" stroke-width=\"1.3\" stroke-linecap=\"round\"></path><path d=\"M19.5 47 L22.5 44 L23.5 45 L20.5 48.5 Z\" fill=\"#1b1a18\"></path><rect x=\"8\" y=\"38\" width=\"24\" height=\"19\" rx=\"5.5\" fill=\"url(#ub-wh)\"></rect><rect x=\"10.5\" y=\"45\" width=\"19\" height=\"9.5\" rx=\"3.5\" fill=\"#2c3e8c\"></rect><rect x=\"13.5\" y=\"32\" width=\"13\" height=\"7\" rx=\"1.8\" fill=\"#a8743a\"></rect><rect x=\"13.5\" y=\"32\" width=\"13\" height=\"2.4\" rx=\"1.2\" fill=\"#c99257\"></rect><rect x=\"11.5\" y=\"40.5\" width=\"4\" height=\"10\" rx=\"2\" fill=\"#ffffff\" opacity=\".55\"></rect></g>"}, "1050": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1050-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1050-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-1050-g)\"></circle><g transform=\"translate(32 27) scale(0.84) translate(-32 -32)\"><path d=\"M6 27 L1 24 M58 27 L63 24\" stroke=\"#1b1a18\" stroke-width=\"4\" stroke-linecap=\"round\"></path><rect x=\"6\" y=\"22\" width=\"22\" height=\"18\" rx=\"6\" fill=\"#bfe6ff\" fill-opacity=\".85\" stroke=\"#1b1a18\" stroke-width=\"4.5\"></rect><path d=\"M10 27 L15 23.5 M10 32 L19 25\" stroke=\"#ffffff\" stroke-width=\"2\" stroke-linecap=\"round\" opacity=\".85\"></path><rect x=\"36\" y=\"22\" width=\"22\" height=\"18\" rx=\"6\" fill=\"#bfe6ff\" fill-opacity=\".85\" stroke=\"#1b1a18\" stroke-width=\"4.5\"></rect><path d=\"M40 27 L45 23.5 M40 32 L49 25\" stroke=\"#ffffff\" stroke-width=\"2\" stroke-linecap=\"round\" opacity=\".85\"></path><path d=\"M28 29 C30 26.5 34 26.5 36 29\" stroke=\"#1b1a18\" stroke-width=\"4.5\" fill=\"none\"></path><rect x=\"28.5\" y=\"25\" width=\"7\" height=\"6\" rx=\"1\" fill=\"#f4efe6\" transform=\"rotate(-12 32 28)\"></rect><path d=\"M29 26.5 L35 29.5 M29.5 29.5 L34.5 26.5\" stroke=\"#c9bfae\" stroke-width=\".9\"></path></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#350a0d\" stroke=\"url(#ub-1050-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">50</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1050-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1050-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1050-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M6 27 L1 24 M58 27 L63 24\" stroke=\"#1b1a18\" stroke-width=\"4\" stroke-linecap=\"round\"></path><rect x=\"6\" y=\"22\" width=\"22\" height=\"18\" rx=\"6\" fill=\"#bfe6ff\" fill-opacity=\".85\" stroke=\"#1b1a18\" stroke-width=\"4.5\"></rect><path d=\"M10 27 L15 23.5 M10 32 L19 25\" stroke=\"#ffffff\" stroke-width=\"2\" stroke-linecap=\"round\" opacity=\".85\"></path><rect x=\"36\" y=\"22\" width=\"22\" height=\"18\" rx=\"6\" fill=\"#bfe6ff\" fill-opacity=\".85\" stroke=\"#1b1a18\" stroke-width=\"4.5\"></rect><path d=\"M40 27 L45 23.5 M40 32 L49 25\" stroke=\"#ffffff\" stroke-width=\"2\" stroke-linecap=\"round\" opacity=\".85\"></path><path d=\"M28 29 C30 26.5 34 26.5 36 29\" stroke=\"#1b1a18\" stroke-width=\"4.5\" fill=\"none\"></path><rect x=\"28.5\" y=\"25\" width=\"7\" height=\"6\" rx=\"1\" fill=\"#f4efe6\" transform=\"rotate(-12 32 28)\"></rect><path d=\"M29 26.5 L35 29.5 M29.5 29.5 L34.5 26.5\" stroke=\"#c9bfae\" stroke-width=\".9\"></path></g>"}, "1075": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1075-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1075-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-1075-g)\"></circle><g transform=\"translate(32 25.5) scale(1.12) translate(-32 -32)\"><path d=\"M17.2 24.4 L12.8 23.6\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M21.4 16.4 L18.2 13.2\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M32.0 12.0 L32.0 7.5\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M42.6 16.4 L45.8 13.2\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M46.8 24.4 L51.2 23.6\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><circle cx=\"32\" cy=\"27\" r=\"12\" fill=\"url(#ub-bo)\"></circle><path d=\"M25.5 34.5 C27 37.5 27 40 27 42 H37 C37 40 37 37.5 38.5 34.5 Z\" fill=\"url(#ub-bo)\"></path><path d=\"M28 31 L30 25.5 L32 31 L34 25.5 L36 31\" stroke=\"#c98410\" stroke-width=\"1.5\" stroke-linejoin=\"round\" fill=\"none\"></path><circle cx=\"27.5\" cy=\"22.5\" r=\"3\" fill=\"#ffffff\" opacity=\".55\"></circle><rect x=\"26.5\" y=\"42\" width=\"11\" height=\"3.4\" rx=\"1.2\" fill=\"#b4bfcd\"></rect><rect x=\"27.5\" y=\"45.8\" width=\"9\" height=\"3.4\" rx=\"1.2\" fill=\"#8e9aae\"></rect><rect x=\"29.5\" y=\"49.5\" width=\"5\" height=\"2.4\" rx=\"1.2\" fill=\"#6f7a8c\"></rect></g><rect x=\"21.5\" y=\"45.5\" width=\"21\" height=\"13\" rx=\"6.5\" fill=\"#3e2604\" stroke=\"url(#ub-1075-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">75</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1075-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1075-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1075-g)\"></circle><g transform=\"translate(32 32) scale(1.45) translate(-32 -32)\"><path d=\"M17.2 24.4 L12.8 23.6\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M21.4 16.4 L18.2 13.2\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M32.0 12.0 L32.0 7.5\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M42.6 16.4 L45.8 13.2\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><path d=\"M46.8 24.4 L51.2 23.6\" stroke=\"#fff3b0\" stroke-width=\"2\" stroke-linecap=\"round\"></path><circle cx=\"32\" cy=\"27\" r=\"12\" fill=\"url(#ub-bo)\"></circle><path d=\"M25.5 34.5 C27 37.5 27 40 27 42 H37 C37 40 37 37.5 38.5 34.5 Z\" fill=\"url(#ub-bo)\"></path><path d=\"M28 31 L30 25.5 L32 31 L34 25.5 L36 31\" stroke=\"#c98410\" stroke-width=\"1.5\" stroke-linejoin=\"round\" fill=\"none\"></path><circle cx=\"27.5\" cy=\"22.5\" r=\"3\" fill=\"#ffffff\" opacity=\".55\"></circle><rect x=\"26.5\" y=\"42\" width=\"11\" height=\"3.4\" rx=\"1.2\" fill=\"#b4bfcd\"></rect><rect x=\"27.5\" y=\"45.8\" width=\"9\" height=\"3.4\" rx=\"1.2\" fill=\"#8e9aae\"></rect><rect x=\"29.5\" y=\"49.5\" width=\"5\" height=\"2.4\" rx=\"1.2\" fill=\"#6f7a8c\"></rect></g>"}, "1100": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1100-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1100-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-1100-g)\"></circle><g transform=\"translate(32 25.5) scale(1.12) translate(-32 -32)\"><path d=\"M20 31 V39.5 C20 44 44 44 44 39.5 V31 L32 36 Z\" fill=\"#1d2433\"></path><path d=\"M32 17.5 L57 27 L32 36.5 L7 27 Z\" fill=\"#2f3a52\"></path><path d=\"M32 17.5 L57 27 L32 22.5 L7 27 Z\" fill=\"#46557a\"></path><path d=\"M32 27 L49.5 30.5 V41\" stroke=\"#ffd34d\" stroke-width=\"2\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M47.5 40 h4 l1 7 h-6 Z\" fill=\"url(#ub-go)\"></path><circle cx=\"32\" cy=\"27\" r=\"2\" fill=\"url(#ub-go)\"></circle></g><rect x=\"19.0\" y=\"45.5\" width=\"26\" height=\"13\" rx=\"6.5\" fill=\"#08142e\" stroke=\"url(#ub-1100-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">100</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1100-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1100-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1100-g)\"></circle><g transform=\"translate(32 32) scale(1.45) translate(-32 -32)\"><path d=\"M20 31 V39.5 C20 44 44 44 44 39.5 V31 L32 36 Z\" fill=\"#1d2433\"></path><path d=\"M32 17.5 L57 27 L32 36.5 L7 27 Z\" fill=\"#2f3a52\"></path><path d=\"M32 17.5 L57 27 L32 22.5 L7 27 Z\" fill=\"#46557a\"></path><path d=\"M32 27 L49.5 30.5 V41\" stroke=\"#ffd34d\" stroke-width=\"2\" stroke-linecap=\"round\" fill=\"none\"></path><path d=\"M47.5 40 h4 l1 7 h-6 Z\" fill=\"url(#ub-go)\"></path><circle cx=\"32\" cy=\"27\" r=\"2\" fill=\"url(#ub-go)\"></circle></g>"}, "1200": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1200-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1200-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-1200-g)\"></circle><g transform=\"translate(32 25.5) scale(1.12) translate(-32 -32)\"><path d=\"M20 20 L23.5 13 L27 19 Z M44 20 L40.5 13 L37 19 Z\" fill=\"#6e5230\"></path><ellipse cx=\"32\" cy=\"34\" rx=\"14.5\" ry=\"16.5\" fill=\"#8a6a44\"></ellipse><path d=\"M18 33 C14 40 16 47 22 49 C20 44 20 39 21 34 Z M46 33 C50 40 48 47 42 49 C44 44 44 39 43 34 Z\" fill=\"#6e5230\"></path><ellipse cx=\"32\" cy=\"40\" rx=\"9\" ry=\"9.5\" fill=\"#d9c29a\"></ellipse><path d=\"M28 37 l1.5 1.5 l1.5 -1.5 M33 37 l1.5 1.5 l1.5 -1.5 M30.5 42 l1.5 1.5 l1.5 -1.5\" stroke=\"#b39a6c\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><circle cx=\"26\" cy=\"28\" r=\"6.2\" fill=\"#fff6e0\"></circle><circle cx=\"38\" cy=\"28\" r=\"6.2\" fill=\"#fff6e0\"></circle><circle cx=\"26\" cy=\"28\" r=\"3.2\" fill=\"#1b1a18\"></circle><circle cx=\"38\" cy=\"28\" r=\"3.2\" fill=\"#1b1a18\"></circle><circle cx=\"27.1\" cy=\"26.9\" r=\"1.1\" fill=\"#ffffff\"></circle><circle cx=\"39.1\" cy=\"26.9\" r=\"1.1\" fill=\"#ffffff\"></circle><path d=\"M32 31 L29.6 34.2 L32 36.6 L34.4 34.2 Z\" fill=\"#f0a818\"></path><path d=\"M27 50 v2.5 M29.5 50 v2.5 M34.5 50 v2.5 M37 50 v2.5\" stroke=\"#f0a818\" stroke-width=\"1.8\" stroke-linecap=\"round\"></path></g><rect x=\"19.0\" y=\"45.5\" width=\"26\" height=\"13\" rx=\"6.5\" fill=\"#221a0c\" stroke=\"url(#ub-1200-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">200</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1200-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1200-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1200-g)\"></circle><g transform=\"translate(32 32) scale(1.45) translate(-32 -32)\"><path d=\"M20 20 L23.5 13 L27 19 Z M44 20 L40.5 13 L37 19 Z\" fill=\"#6e5230\"></path><ellipse cx=\"32\" cy=\"34\" rx=\"14.5\" ry=\"16.5\" fill=\"#8a6a44\"></ellipse><path d=\"M18 33 C14 40 16 47 22 49 C20 44 20 39 21 34 Z M46 33 C50 40 48 47 42 49 C44 44 44 39 43 34 Z\" fill=\"#6e5230\"></path><ellipse cx=\"32\" cy=\"40\" rx=\"9\" ry=\"9.5\" fill=\"#d9c29a\"></ellipse><path d=\"M28 37 l1.5 1.5 l1.5 -1.5 M33 37 l1.5 1.5 l1.5 -1.5 M30.5 42 l1.5 1.5 l1.5 -1.5\" stroke=\"#b39a6c\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><circle cx=\"26\" cy=\"28\" r=\"6.2\" fill=\"#fff6e0\"></circle><circle cx=\"38\" cy=\"28\" r=\"6.2\" fill=\"#fff6e0\"></circle><circle cx=\"26\" cy=\"28\" r=\"3.2\" fill=\"#1b1a18\"></circle><circle cx=\"38\" cy=\"28\" r=\"3.2\" fill=\"#1b1a18\"></circle><circle cx=\"27.1\" cy=\"26.9\" r=\"1.1\" fill=\"#ffffff\"></circle><circle cx=\"39.1\" cy=\"26.9\" r=\"1.1\" fill=\"#ffffff\"></circle><path d=\"M32 31 L29.6 34.2 L32 36.6 L34.4 34.2 Z\" fill=\"#f0a818\"></path><path d=\"M27 50 v2.5 M29.5 50 v2.5 M34.5 50 v2.5 M37 50 v2.5\" stroke=\"#f0a818\" stroke-width=\"1.8\" stroke-linecap=\"round\"></path></g>"}, "2001": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2001-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2001-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2001-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><path d=\"M32.5 32 C34 40 37.5 46 43.5 51\" stroke=\"#0d4a1c\" stroke-width=\"4.4\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M32.5 32 C34 40 37.5 46 43.5 51\" stroke=\"url(#ub-cs)\" stroke-width=\"3\" fill=\"none\" stroke-linecap=\"round\"></path><g transform=\"rotate(45 32 31)\"><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"#0d4a1c\" transform=\"translate(0 1.6)\"></path><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"url(#ub-cl)\" stroke=\"#c8ffb8\" stroke-opacity=\".55\" stroke-width=\".7\"></path><path d=\"M32 30 C31.6 24 31.8 18 32 13.5\" stroke=\"#d6ffc4\" stroke-opacity=\".55\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z\" fill=\"#ffffff\" opacity=\".55\"></path><path d=\"M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z\" fill=\"#ffffff\" opacity=\".3\"></path></g><g transform=\"rotate(135 32 31)\"><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"#0d4a1c\" transform=\"translate(0 1.6)\"></path><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"url(#ub-cl)\" stroke=\"#c8ffb8\" stroke-opacity=\".55\" stroke-width=\".7\"></path><path d=\"M32 30 C31.6 24 31.8 18 32 13.5\" stroke=\"#d6ffc4\" stroke-opacity=\".55\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z\" fill=\"#ffffff\" opacity=\".55\"></path><path d=\"M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z\" fill=\"#ffffff\" opacity=\".3\"></path></g><g transform=\"rotate(225 32 31)\"><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"#0d4a1c\" transform=\"translate(0 1.6)\"></path><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"url(#ub-cl)\" stroke=\"#c8ffb8\" stroke-opacity=\".55\" stroke-width=\".7\"></path><path d=\"M32 30 C31.6 24 31.8 18 32 13.5\" stroke=\"#d6ffc4\" stroke-opacity=\".55\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z\" fill=\"#ffffff\" opacity=\".55\"></path><path d=\"M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z\" fill=\"#ffffff\" opacity=\".3\"></path></g><g transform=\"rotate(315 32 31)\"><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"#0d4a1c\" transform=\"translate(0 1.6)\"></path><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"url(#ub-cl)\" stroke=\"#c8ffb8\" stroke-opacity=\".55\" stroke-width=\".7\"></path><path d=\"M32 30 C31.6 24 31.8 18 32 13.5\" stroke=\"#d6ffc4\" stroke-opacity=\".55\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z\" fill=\"#ffffff\" opacity=\".55\"></path><path d=\"M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z\" fill=\"#ffffff\" opacity=\".3\"></path></g><circle cx=\"32\" cy=\"31\" r=\"3\" fill=\"#2a9a3c\"></circle><circle cx=\"31.3\" cy=\"30.2\" r=\"1.1\" fill=\"#b8ffb0\" opacity=\".8\"></circle><circle cx=\"44\" cy=\"23\" r=\"2.4\" fill=\"#e8fff4\" opacity=\".75\"></circle><circle cx=\"43.3\" cy=\"22.2\" r=\".9\" fill=\"#ffffff\"></circle><path d=\"M13 15 l.9 2 2 .9 -2 .9 -.9 2 -.9 -2 -2 -.9 2 -.9 Z\" fill=\"#fff6c8\"></path><path d=\"M51 44 l.7 1.6 1.6 .7 -1.6 .7 -.7 1.6 -.7 -1.6 -1.6 -.7 1.6 -.7 Z\" fill=\"#fff6c8\"></path></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2001-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2001-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2001-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M32.5 32 C34 40 37.5 46 43.5 51\" stroke=\"#0d4a1c\" stroke-width=\"4.4\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M32.5 32 C34 40 37.5 46 43.5 51\" stroke=\"url(#ub-cs)\" stroke-width=\"3\" fill=\"none\" stroke-linecap=\"round\"></path><g transform=\"rotate(45 32 31)\"><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"#0d4a1c\" transform=\"translate(0 1.6)\"></path><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"url(#ub-cl)\" stroke=\"#c8ffb8\" stroke-opacity=\".55\" stroke-width=\".7\"></path><path d=\"M32 30 C31.6 24 31.8 18 32 13.5\" stroke=\"#d6ffc4\" stroke-opacity=\".55\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z\" fill=\"#ffffff\" opacity=\".55\"></path><path d=\"M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z\" fill=\"#ffffff\" opacity=\".3\"></path></g><g transform=\"rotate(135 32 31)\"><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"#0d4a1c\" transform=\"translate(0 1.6)\"></path><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"url(#ub-cl)\" stroke=\"#c8ffb8\" stroke-opacity=\".55\" stroke-width=\".7\"></path><path d=\"M32 30 C31.6 24 31.8 18 32 13.5\" stroke=\"#d6ffc4\" stroke-opacity=\".55\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z\" fill=\"#ffffff\" opacity=\".55\"></path><path d=\"M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z\" fill=\"#ffffff\" opacity=\".3\"></path></g><g transform=\"rotate(225 32 31)\"><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"#0d4a1c\" transform=\"translate(0 1.6)\"></path><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"url(#ub-cl)\" stroke=\"#c8ffb8\" stroke-opacity=\".55\" stroke-width=\".7\"></path><path d=\"M32 30 C31.6 24 31.8 18 32 13.5\" stroke=\"#d6ffc4\" stroke-opacity=\".55\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z\" fill=\"#ffffff\" opacity=\".55\"></path><path d=\"M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z\" fill=\"#ffffff\" opacity=\".3\"></path></g><g transform=\"rotate(315 32 31)\"><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"#0d4a1c\" transform=\"translate(0 1.6)\"></path><path d=\"M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z\" fill=\"url(#ub-cl)\" stroke=\"#c8ffb8\" stroke-opacity=\".55\" stroke-width=\".7\"></path><path d=\"M32 30 C31.6 24 31.8 18 32 13.5\" stroke=\"#d6ffc4\" stroke-opacity=\".55\" stroke-width=\"1.1\" fill=\"none\" stroke-linecap=\"round\"></path><path d=\"M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z\" fill=\"#ffffff\" opacity=\".55\"></path><path d=\"M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z\" fill=\"#ffffff\" opacity=\".3\"></path></g><circle cx=\"32\" cy=\"31\" r=\"3\" fill=\"#2a9a3c\"></circle><circle cx=\"31.3\" cy=\"30.2\" r=\"1.1\" fill=\"#b8ffb0\" opacity=\".8\"></circle><circle cx=\"44\" cy=\"23\" r=\"2.4\" fill=\"#e8fff4\" opacity=\".75\"></circle><circle cx=\"43.3\" cy=\"22.2\" r=\".9\" fill=\"#ffffff\"></circle><path d=\"M13 15 l.9 2 2 .9 -2 .9 -.9 2 -.9 -2 -2 -.9 2 -.9 Z\" fill=\"#fff6c8\"></path><path d=\"M51 44 l.7 1.6 1.6 .7 -1.6 .7 -.7 1.6 -.7 -1.6 -1.6 -.7 1.6 -.7 Z\" fill=\"#fff6c8\"></path></g>"}, "2101": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2101-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2101-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2101-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><ellipse cx=\"32\" cy=\"48\" rx=\"15\" ry=\"4.2\" fill=\"#2f7a3c\"></ellipse><ellipse cx=\"29\" cy=\"47.6\" rx=\"4.6\" ry=\"1.7\" fill=\"#06260f\"></ellipse><path d=\"M29 47 V17\" fill=\"none\" stroke=\"#f4efe4\" stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><path d=\"M30 17 L46 23 L30 29 Z\" fill=\"#ff5a5f\"></path></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2101-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2101-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2101-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><ellipse cx=\"32\" cy=\"48\" rx=\"15\" ry=\"4.2\" fill=\"#2f7a3c\"></ellipse><ellipse cx=\"29\" cy=\"47.6\" rx=\"4.6\" ry=\"1.7\" fill=\"#06260f\"></ellipse><path d=\"M29 47 V17\" fill=\"none\" stroke=\"#f4efe4\" stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><path d=\"M30 17 L46 23 L30 29 Z\" fill=\"#ff5a5f\"></path></g>"}, "2102": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2102-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2102-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2102-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><rect x=\"20\" y=\"14\" width=\"24\" height=\"35\" rx=\"4.5\" fill=\"#fffdf6\" transform=\"rotate(-6 32 32)\"></rect><g transform=\"rotate(-6 32 32)\"><path d=\"M27.4 26 L33 21.5 V41 M27.4 41 H38.4\" fill=\"none\" stroke=\"#2b62c4\" stroke-width=\"4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></g></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2102-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2102-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2102-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><rect x=\"20\" y=\"14\" width=\"24\" height=\"35\" rx=\"4.5\" fill=\"#fffdf6\" transform=\"rotate(-6 32 32)\"></rect><g transform=\"rotate(-6 32 32)\"><path d=\"M27.4 26 L33 21.5 V41 M27.4 41 H38.4\" fill=\"none\" stroke=\"#2b62c4\" stroke-width=\"4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></g></g>"}, "2103": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2103-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2103-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2103-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><path d=\"M14 32 Q32 13 50 32 Q32 51 14 32 Z\" fill=\"#fffdf6\"></path><circle cx=\"32\" cy=\"32\" r=\"8.6\" fill=\"#7a4fd0\"></circle><circle cx=\"32\" cy=\"32\" r=\"4.2\" fill=\"#1b0f38\"></circle><circle cx=\"35\" cy=\"28.8\" r=\"2\" fill=\"#ffffff\"></circle></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2103-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2103-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2103-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M14 32 Q32 13 50 32 Q32 51 14 32 Z\" fill=\"#fffdf6\"></path><circle cx=\"32\" cy=\"32\" r=\"8.6\" fill=\"#7a4fd0\"></circle><circle cx=\"32\" cy=\"32\" r=\"4.2\" fill=\"#1b0f38\"></circle><circle cx=\"35\" cy=\"28.8\" r=\"2\" fill=\"#ffffff\"></circle></g>"}, "2104": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2104-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2104-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2104-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><path d=\"M32 27 Q24 15 9 17 Q12 22 17 23.6 Q14 24.6 13 27.4 Q18 31 24 30.6 Q22 32.6 22.6 35 Q28 36.6 32 45 Q36 36.6 41.4 35 Q42 32.6 40 30.6 Q46 31 51 27.4 Q50 24.6 47 23.6 Q52 22 55 17 Q40 15 32 27 Z\" fill=\"url(#ub-bo)\"></path><path d=\"M32 45 L28.6 51 H35.4 Z\" fill=\"url(#ub-bo)\"></path><circle cx=\"32\" cy=\"27.5\" r=\"4.4\" fill=\"#fffdf6\"></circle><path d=\"M32 28.4 L34.6 29.4 L32 32.4 L29.4 29.4 Z\" fill=\"url(#ub-fm)\"></path></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2104-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2104-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2104-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M32 27 Q24 15 9 17 Q12 22 17 23.6 Q14 24.6 13 27.4 Q18 31 24 30.6 Q22 32.6 22.6 35 Q28 36.6 32 45 Q36 36.6 41.4 35 Q42 32.6 40 30.6 Q46 31 51 27.4 Q50 24.6 47 23.6 Q52 22 55 17 Q40 15 32 27 Z\" fill=\"url(#ub-bo)\"></path><path d=\"M32 45 L28.6 51 H35.4 Z\" fill=\"url(#ub-bo)\"></path><circle cx=\"32\" cy=\"27.5\" r=\"4.4\" fill=\"#fffdf6\"></circle><path d=\"M32 28.4 L34.6 29.4 L32 32.4 L29.4 29.4 Z\" fill=\"url(#ub-fm)\"></path></g>"}, "2105": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2105-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2105-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2105-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><rect x=\"12.5\" y=\"25.5\" width=\"12\" height=\"12\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><path d=\"M15.7 31.8 l2 2.1 l3.7 -4.3\" fill=\"none\" stroke=\"#ffffff\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><rect x=\"26.0\" y=\"25.5\" width=\"12\" height=\"12\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><path d=\"M29.2 31.8 l2 2.1 l3.7 -4.3\" fill=\"none\" stroke=\"#ffffff\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><rect x=\"39.5\" y=\"25.5\" width=\"12\" height=\"12\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><path d=\"M42.7 31.8 l2 2.1 l3.7 -4.3\" fill=\"none\" stroke=\"#ffffff\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2105-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2105-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2105-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><rect x=\"12.5\" y=\"25.5\" width=\"12\" height=\"12\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><path d=\"M15.7 31.8 l2 2.1 l3.7 -4.3\" fill=\"none\" stroke=\"#ffffff\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><rect x=\"26.0\" y=\"25.5\" width=\"12\" height=\"12\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><path d=\"M29.2 31.8 l2 2.1 l3.7 -4.3\" fill=\"none\" stroke=\"#ffffff\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><rect x=\"39.5\" y=\"25.5\" width=\"12\" height=\"12\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><path d=\"M42.7 31.8 l2 2.1 l3.7 -4.3\" fill=\"none\" stroke=\"#ffffff\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></g>"}, "2106": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2106-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2106-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2106-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><rect x=\"16.0\" y=\"16.0\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"27.2\" y=\"16.0\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><rect x=\"38.4\" y=\"16.0\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"16.0\" y=\"27.2\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><rect x=\"27.2\" y=\"27.2\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"38.4\" y=\"27.2\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"16.0\" y=\"38.4\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"27.2\" y=\"38.4\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"38.4\" y=\"38.4\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#4f9b5c\"></rect></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2106-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2106-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2106-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><rect x=\"16.0\" y=\"16.0\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"27.2\" y=\"16.0\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><rect x=\"38.4\" y=\"16.0\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"16.0\" y=\"27.2\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#4f9b5c\"></rect><rect x=\"27.2\" y=\"27.2\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"38.4\" y=\"27.2\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"16.0\" y=\"38.4\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"27.2\" y=\"38.4\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#5f5a52\"></rect><rect x=\"38.4\" y=\"38.4\" width=\"9.6\" height=\"9.6\" rx=\"3.2\" fill=\"#4f9b5c\"></rect></g>"}, "2107": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2107-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2107-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2107-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><path d=\"M13 32 H26 M38 32 H51\" fill=\"none\" stroke=\"#d9d2c4\" stroke-width=\"4.2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><path d=\"M36 11 L24 33 H31.5 L27.5 53 L41 28.5 H33.4 Z\" fill=\"url(#ub-bo)\"></path></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2107-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2107-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2107-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M13 32 H26 M38 32 H51\" fill=\"none\" stroke=\"#d9d2c4\" stroke-width=\"4.2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><path d=\"M36 11 L24 33 H31.5 L27.5 53 L41 28.5 H33.4 Z\" fill=\"url(#ub-bo)\"></path></g>"}, "2108": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2108-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2108-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2108-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><path d=\"M32 12 L49 18 V31 Q49 45 32 53 Q15 45 15 31 V18 Z\" fill=\"#e8eef6\"></path><path d=\"M32 12 L49 18 V31 Q49 45 32 53 Z\" fill=\"#b4c4d8\"></path><path d=\"M24.5 32 L30 37.6 L40 26.6\" fill=\"none\" stroke=\"#2b62c4\" stroke-width=\"4.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2108-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2108-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2108-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M32 12 L49 18 V31 Q49 45 32 53 Q15 45 15 31 V18 Z\" fill=\"#e8eef6\"></path><path d=\"M32 12 L49 18 V31 Q49 45 32 53 Z\" fill=\"#b4c4d8\"></path><path d=\"M24.5 32 L30 37.6 L40 26.6\" fill=\"none\" stroke=\"#2b62c4\" stroke-width=\"4.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></g>"}, "2109": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2109-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2109-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2109-g)\"></circle><g transform=\"translate(32 32) scale(1.05) translate(-32 -32)\"><path d=\"M20 18 H44 L53 29 L32 51 L11 29 Z\" fill=\"#7fe8f0\"></path><path d=\"M20 18 L24 29 H11 Z M44 18 L40 29 H53 Z\" fill=\"#4cc4d8\"></path><path d=\"M24 29 H40 L32 51 Z\" fill=\"#b8f6fa\"></path><path d=\"M20 18 H44 L40 29 H24 Z\" fill=\"#dffcff\"></path></g>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-2109-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-2109-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-2109-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><path d=\"M20 18 H44 L53 29 L32 51 L11 29 Z\" fill=\"#7fe8f0\"></path><path d=\"M20 18 L24 29 H11 Z M44 18 L40 29 H53 Z\" fill=\"#4cc4d8\"></path><path d=\"M24 29 H40 L32 51 Z\" fill=\"#b8f6fa\"></path><path d=\"M20 18 H44 L40 29 H24 Z\" fill=\"#dffcff\"></path></g>"}, "1365": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1365-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1365-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"25.5\" r=\"18\" fill=\"url(#ub-1365-g)\"></circle><g transform=\"translate(32 25.5) scale(1.12) translate(-32 -32)\"><path d=\"M24.5 50 C28 47.5 36 47.5 39.5 50 L37 53.5 C34 52 30 52 27 53.5 Z\" fill=\"#e8413a\"></path><ellipse cx=\"24.4\" cy=\"49.3\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(-237 24.4 49.3)\"></ellipse><ellipse cx=\"19.1\" cy=\"45.5\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-216 19.1 45.5)\"></ellipse><ellipse cx=\"15.4\" cy=\"40.0\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(-195 15.4 40.0)\"></ellipse><ellipse cx=\"14.0\" cy=\"33.6\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-174 14.0 33.6)\"></ellipse><ellipse cx=\"15.0\" cy=\"27.1\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(-153 15.0 27.1)\"></ellipse><ellipse cx=\"18.2\" cy=\"21.4\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-132 18.2 21.4)\"></ellipse><ellipse cx=\"39.6\" cy=\"49.3\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(57 39.6 49.3)\"></ellipse><ellipse cx=\"44.9\" cy=\"45.5\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(36 44.9 45.5)\"></ellipse><ellipse cx=\"48.6\" cy=\"40.0\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(15 48.6 40.0)\"></ellipse><ellipse cx=\"50.0\" cy=\"33.6\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-6 50.0 33.6)\"></ellipse><ellipse cx=\"49.0\" cy=\"27.1\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(-27 49.0 27.1)\"></ellipse><ellipse cx=\"45.8\" cy=\"21.4\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-48 45.8 21.4)\"></ellipse><polygon points=\"32.0,21.0 34.8,28.1 42.5,28.6 36.6,33.5 38.5,40.9 32.0,36.8 25.5,40.9 27.4,33.5 21.5,28.6 29.2,28.1\" fill=\"#b86a00\" transform=\"translate(0 1.4)\"></polygon><polygon points=\"32.0,21.0 34.8,28.1 42.5,28.6 36.6,33.5 38.5,40.9 32.0,36.8 25.5,40.9 27.4,33.5 21.5,28.6 29.2,28.1\" fill=\"url(#ub-go)\" stroke=\"#fff3b0\" stroke-width=\"1\" stroke-linejoin=\"round\"></polygon></g><rect x=\"19.0\" y=\"45.5\" width=\"26\" height=\"13\" rx=\"6.5\" fill=\"#26083e\" stroke=\"url(#ub-1365-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">365</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-1365-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-1365-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-1365-g)\"></circle><g transform=\"translate(32 32) scale(1.45) translate(-32 -32)\"><path d=\"M24.5 50 C28 47.5 36 47.5 39.5 50 L37 53.5 C34 52 30 52 27 53.5 Z\" fill=\"#e8413a\"></path><ellipse cx=\"24.4\" cy=\"49.3\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(-237 24.4 49.3)\"></ellipse><ellipse cx=\"19.1\" cy=\"45.5\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-216 19.1 45.5)\"></ellipse><ellipse cx=\"15.4\" cy=\"40.0\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(-195 15.4 40.0)\"></ellipse><ellipse cx=\"14.0\" cy=\"33.6\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-174 14.0 33.6)\"></ellipse><ellipse cx=\"15.0\" cy=\"27.1\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(-153 15.0 27.1)\"></ellipse><ellipse cx=\"18.2\" cy=\"21.4\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-132 18.2 21.4)\"></ellipse><ellipse cx=\"39.6\" cy=\"49.3\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(57 39.6 49.3)\"></ellipse><ellipse cx=\"44.9\" cy=\"45.5\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(36 44.9 45.5)\"></ellipse><ellipse cx=\"48.6\" cy=\"40.0\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(15 48.6 40.0)\"></ellipse><ellipse cx=\"50.0\" cy=\"33.6\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-6 50.0 33.6)\"></ellipse><ellipse cx=\"49.0\" cy=\"27.1\" rx=\"3\" ry=\"6\" fill=\"#7ccf52\" transform=\"rotate(-27 49.0 27.1)\"></ellipse><ellipse cx=\"45.8\" cy=\"21.4\" rx=\"3\" ry=\"6\" fill=\"#5aa83a\" transform=\"rotate(-48 45.8 21.4)\"></ellipse><polygon points=\"32.0,21.0 34.8,28.1 42.5,28.6 36.6,33.5 38.5,40.9 32.0,36.8 25.5,40.9 27.4,33.5 21.5,28.6 29.2,28.1\" fill=\"#b86a00\" transform=\"translate(0 1.4)\"></polygon><polygon points=\"32.0,21.0 34.8,28.1 42.5,28.6 36.6,33.5 38.5,40.9 32.0,36.8 25.5,40.9 27.4,33.5 21.5,28.6 29.2,28.1\" fill=\"url(#ub-go)\" stroke=\"#fff3b0\" stroke-width=\"1\" stroke-linejoin=\"round\"></polygon></g>"}, "3001": {"num": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-3001-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-3001-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"27\" r=\"18\" fill=\"url(#ub-3001-g)\"></circle><g transform=\"translate(32 27) scale(.84) translate(-32 -32)\"><rect x=\"15.0\" y=\"15.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"#5f5a52\"></rect><path d=\"M18.0 22.5 H27.0\" stroke=\"#ff5a5f\" stroke-width=\"2.6\" stroke-linecap=\"round\" fill=\"none\"></path><rect x=\"34.0\" y=\"15.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"#5f5a52\"></rect><path d=\"M37.0 22.5 H46.0\" stroke=\"#ff5a5f\" stroke-width=\"2.6\" stroke-linecap=\"round\" fill=\"none\"></path><rect x=\"15.0\" y=\"34.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"#5f5a52\"></rect><path d=\"M18.0 41.5 H27.0\" stroke=\"#ff5a5f\" stroke-width=\"2.6\" stroke-linecap=\"round\" fill=\"none\"></path><rect x=\"34.0\" y=\"34.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"url(#ub-go)\"></rect><rect x=\"34.0\" y=\"34.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"url(#ub-go)\"></rect><path d=\"M37.5 41.7 L40.5 44.7 L45.9 38.5\" stroke=\"#ffffff\" stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\" fill=\"none\"></path></g><rect x=\"21\" y=\"45.5\" width=\"22\" height=\"13\" rx=\"6.5\" fill=\"#0e0d0c\" stroke=\"url(#ub-3001-r)\" stroke-width=\"2\"></rect><text x=\"32\" y=\"55.6\" fill=\"#ffffff\" text-anchor=\"middle\" font-size=\"10.5\" font-weight=\"800\" font-family=\"system-ui, -apple-system, sans-serif\">#1</text>", "plain": "<circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"url(#ub-3001-r)\"></circle><circle cx=\"32\" cy=\"32\" r=\"30\" fill=\"none\" stroke=\"#ffffff\" stroke-opacity=\".35\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"url(#ub-3001-d)\"></circle><circle cx=\"32\" cy=\"32\" r=\"25\" fill=\"none\" stroke=\"#000000\" stroke-opacity=\".3\" stroke-width=\"1.2\"></circle><circle cx=\"32\" cy=\"32\" r=\"18\" fill=\"url(#ub-3001-g)\"></circle><g transform=\"translate(32 32) scale(1.14) translate(-32 -32)\"><rect x=\"15.0\" y=\"15.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"#5f5a52\"></rect><path d=\"M18.0 22.5 H27.0\" stroke=\"#ff5a5f\" stroke-width=\"2.6\" stroke-linecap=\"round\" fill=\"none\"></path><rect x=\"34.0\" y=\"15.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"#5f5a52\"></rect><path d=\"M37.0 22.5 H46.0\" stroke=\"#ff5a5f\" stroke-width=\"2.6\" stroke-linecap=\"round\" fill=\"none\"></path><rect x=\"15.0\" y=\"34.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"#5f5a52\"></rect><path d=\"M18.0 41.5 H27.0\" stroke=\"#ff5a5f\" stroke-width=\"2.6\" stroke-linecap=\"round\" fill=\"none\"></path><rect x=\"34.0\" y=\"34.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"url(#ub-go)\"></rect><rect x=\"34.0\" y=\"34.0\" width=\"15\" height=\"15\" rx=\"4\" fill=\"url(#ub-go)\"></rect><path d=\"M37.5 41.7 L40.5 44.7 L45.9 38.5\" stroke=\"#ffffff\" stroke-width=\"2.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\" fill=\"none\"></path></g>"}};
  // ---- END BADGE ART ----

  // ---- Achievements: badges for streaks --------------------------------------
  // The first finished Daily, then the best streak (days in a row, one missed
  // day forgiven, like the streak in the stats). An earned badge waits until
  // it's tapped open in the Achievements window (the trophy lights up till
  // then); one opened badge can show next to the player's leaderboard name.
  const BADGES = [
    { n: 1, name: "First Star", how: "Finish your first Daily" },
    { n: 2, name: "Liftoff", how: "2-day streak" },
    { n: 5, name: "Flame", how: "5-day streak" },
    { n: 10, name: "Blaze", how: "10-day streak" },
    { n: 20, name: "Inferno", how: "20-day streak" },
    { n: 30, name: "Lightning", how: "30-day streak" },
    { n: 50, name: "Game On", how: "50-day streak" },
    { n: 75, name: "Harambe", how: "75-day streak" },
    { n: 100, name: "Crown", how: "100-day streak" }
  ];
  // The second set: total Dailies finished, no streak needed (id 1000 + days).
  const PLAYED_BADGES = [
    { n: 1005, name: "Sprout", how: "Play 5 days" },
    { n: 1010, name: "Regular", how: "Play 10 days" },
    { n: 1020, name: "Page Turner", how: "Play 20 days" },
    { n: 1030, name: "Wordsmith", how: "Play 30 days" },
    { n: 1050, name: "Brainiac", how: "Play 50 days" },
    { n: 1075, name: "Bright Mind", how: "Play 75 days" },
    { n: 1100, name: "Scholar", how: "Play 100 days" },
    { n: 1200, name: "Sage", how: "Play 200 days" },
    { n: 1365, name: "Legend", how: "Play 365 days" }
  ];
  // The third set: how well the Dailies went, from the saved scores (ids 2101 on).
  const SKILL_BADGES = [
    { n: 2101, name: "Under Par", how: "Finish a day under par", got: k => k.under >= 1 },
    { n: 2102, name: "Ace", how: "Solve a grid in 1 guess", got: k => k.ace },
    { n: 2103, name: "Mind Reader", how: "Solve grid 3 in 3 or fewer", got: k => k.third },
    { n: 2104, name: "Eagle", how: "Finish 2 under par", got: k => k.best <= -2 },
    { n: 2105, name: "Steady Hand", how: "Par or better 3 days in a row", got: k => k.run >= 3 },
    { n: 2106, name: "Hat Trick", how: "Every grid in 3 or fewer", got: k => k.three },
    { n: 2107, name: "Par Breaker", how: "Finish 10 days under par", got: k => k.under >= 10 },
    { n: 2108, name: "Unshakable", how: "Par or better 7 days in a row", got: k => k.run >= 7 },
    { n: 2109, name: "Mastermind", how: "Finish 4 under par", got: k => k.best <= -4 }
  ];
  function skillMarks(history, dates) {
    const k = { under: 0, ace: false, third: false, best: 99, run: 0, three: false }, par = GAMES.daily.par;
    let run = 0, before = null;
    dates.forEach(d => {
      const { score, grids = [] } = history[d] || {};
      if (score == null) return;
      const diff = score - par;
      if (diff < 0) k.under++;
      k.best = Math.min(k.best, diff);
      run = diff > 0 ? 0 : before && dayIndex(d) - dayIndex(before) === 1 ? run + 1 : 1;
      k.run = Math.max(k.run, run);
      before = d;
      if (grids.includes(1)) k.ace = true;
      if (grids[2] != null && grids[2] <= 3) k.third = true;
      if (grids.length >= 3 && grids.every(n => n != null && n <= 3)) k.three = true;
    });
    return k;
  }
  const PLAY_BADGES_ON = TEST_SITE; // Play rewards: on the test site only for now
  // Special badges (test site for now): Lucky, for solving a grid on a 1-in-3 guess or luckier.
  const LUCKY = 2001, LUCKY_KEY = "umt.unstruck.lucky", LUCKY_DUE = "umt.unstruck.luckyDue";
  const SPECIAL_BADGES = [{ n: LUCKY, name: "Lucky", how: "Solve a grid with a 1-in-3 guess" }, ...Object.values(TOURNEY_WEEKS).map(k => ({ n: 3000 + k, name: `Tournament winner #${k}`, how: `Win Tournament #${k}` }))];
  for (const k of Object.values(TOURNEY_WEEKS)) if (k > 1) BADGE_ART[3000 + k] = { ...BADGE_ART[3001], num: BADGE_ART[3001].num.replace(">#1<", `>#${k}<`) };
  // Tournaments won on this device (their numbers; the server says so after the week).
  const tourneyWins = () => { try { return JSON.parse(store.get(TOURNEY_WINS_KEY) || "[]"); } catch (e) { return []; } };
  const ALL_BADGES = [...(PLAY_BADGES_ON ? [...BADGES, ...PLAYED_BADGES, ...SKILL_BADGES] : BADGES), ...SPECIAL_BADGES];
  // The tournament's badge is a surprise: on live only its winner sees it in the window (the test site always shows it).
  // (Lucky only once it's earned; the test site shows the tournament badges locked too.)
  const specialShown = () => SPECIAL_BADGES.filter(x => badgeEarned(x.n) || (TEST_SITE && x.n === 3001));
  const BADGE_KEY = "umt.unstruck.badges";
  const badgeSvg = (n, plain, cls = "") => BADGE_ART[n] ? `<svg class="dp-badge-svg ${cls}" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${BADGE_ART[n][plain ? "plain" : "num"]}</svg>` : "";
  function badgeDefs() {
    if (document.getElementById("dpBadgeDefs")) return;
    const holder = document.createElement("div");
    holder.innerHTML = `<svg id="dpBadgeDefs" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true"><defs>${BADGE_DEFS}</defs></svg>`;
    document.body.appendChild(holder.firstChild);
  }
  function badgeStore() {
    try { const b = JSON.parse(localStorage.getItem(BADGE_KEY)); if (b && Array.isArray(b.open)) return b; } catch (e) { /* none yet */ }
    return { open: [], pick: 0 };
  }
  function badgeSave(b) { try { localStorage.setItem(BADGE_KEY, JSON.stringify(b)); } catch (e) { /* private mode */ } }
  // The Daily's own history (whatever game is on screen): days played and the best streak.
  function dailyStreaks() {
    let history = {};
    try { history = JSON.parse(localStorage.getItem(HISTORY_KEY)) || {}; } catch (e) { /* none */ }
    const dates = Object.keys(history).sort();
    let best = 0, run = 0;
    dates.forEach((d, i) => { run = i && dayIndex(d) - dayIndex(dates[i - 1]) <= 2 ? run + 1 : 1; best = Math.max(best, run); });
    // The streak going now (alive while the last game is at most 2 days back).
    const last = dates[dates.length - 1];
    const current = last && dayIndex(today()) - dayIndex(last) <= 2 ? run : 0;
    return { played: dates.length, best, current, skill: skillMarks(history, dates) };
  }
  const badgeEarned = (n, st = dailyStreaks()) => (n > 3000 ? tourneyWins().includes(n - 3000) : n === LUCKY ? !!store.get(LUCKY_KEY) : n > 2100 ? !!SKILL_BADGES.find(x => x.n === n)?.got(st.skill) : n >= 1000 ? st.played >= n - 1000 : n === 1 ? st.played >= 1 : st.best >= n);
  // Earned but not opened yet.
  // (Tournament badges don't count here: they don't make the trophy button blink.)
  const badgesWaiting = () => { const st = dailyStreaks(), b = badgeStore(); return ALL_BADGES.filter(x => x.n < 3000 && badgeEarned(x.n, st) && !b.open.includes(x.n)); };
  function badgeButtonUpdate() {
    const btn = $("dpTrophyBtn");
    if (!btn) return;
    const waiting = !DEMO && badgesWaiting().length > 0;
    btn.classList.toggle("has-new", waiting);
    btn.setAttribute("aria-label", waiting ? "Achievements: a new badge to unlock" : "Achievements");
  }
  function openAchievements() {
    badgeDefs();
    let el = $("dpAch");
    if (!el) {
      el = document.createElement("div");
      el.id = "dpAch";
      el.className = "dp-ach";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");
      el.setAttribute("aria-label", "Achievements");
      document.body.appendChild(el);
      el.addEventListener("click", achClick);
    }
    el.classList.toggle("is-light", !!settings.light); // it sits outside the game screen
    // Opens on the set with a badge waiting (streaks first).
    { const st = dailyStreaks(), b = badgeStore(), waiting = list => list.some(x => badgeEarned(x.n, st) && !b.open.includes(x.n));
      achTab = waiting(BADGES) ? "streak" : PLAY_BADGES_ON && waiting(PLAYED_BADGES) ? "play" : PLAY_BADGES_ON && waiting(SKILL_BADGES) ? "skill" : PLAY_BADGES_ON ? achTab : "streak"; }
    el.hidden = false;
    achRender();
    track("achievements-open");
  }
  function closeAchievements() { const el = $("dpAch"); if (el) el.hidden = true; badgeButtonUpdate(); }
  // The first badge ever unlocked: a word on what badges are for, then (on
  // the results) a trip to the leaderboard to see it on your row.
  const FIRST_STAR_KEY = "umt.unstruck.firstStarShown";
  function firstStarPop() {
    const card = document.querySelector("#dpAch .dp-ach-card");
    if (!card) return;
    const board = document.querySelector('#dailyPickScreen [data-view="board"]');
    const pop = document.createElement("div");
    pop.className = "dp-ach-pop";
    pop.innerHTML = `<div class="dp-ach-pop-card"><span class="dp-ach-pop-art">${badgeSvg(1)}</span><b>Your first badge!</b>
      <p>Badges show next to your name on the leaderboard. Only one shows at a time, and you can change it here.</p>
      ${board ? `<p class="dp-ach-pop-go">Taking you to the leaderboard…</p>` : `<button type="button" class="dp-next" data-ach-pop-ok>Got it</button>`}</div>`;
    card.appendChild(pop);
    pop.addEventListener("click", e => { if (e.target.closest("[data-ach-pop-ok]")) pop.remove(); });
    if (!board) return;
    track("first-star-pop");
    setTimeout(() => {
      closeAchievements();
      boardNudge = true;
      board.click();
      const pane = document.querySelector('#dailyPickScreen [data-pane="board"]');
      pane?.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => document.querySelector("#dailyPickRoot .dp-lb-row.is-me")?.classList.add("is-flash"), 700);
    }, 2600);
  }
  let achTab = "streak"; // which set the Achievements window shows: streak | play | skill
  function achRender(justOpened) {
    const el = $("dpAch");
    if (!el) return;
    const st = dailyStreaks(), b = badgeStore();
    // Each set: the next badge with a progress bar, then its badges.
    const nextBox = (list, played) => {
      const next = list.find(x => !badgeEarned(x.n, st));
      if (!next) return `<div class="dp-ach-next is-done"><b>Every badge here unlocked!</b></div>`;
      const need = played ? next.n - 1000 : next.n;
      const have = played ? Math.min(st.played, need) : next.n === 1 ? 0 : Math.min(st.current, next.n);
      const line = played ? `${have} of ${need} days played · ${need - have} to go`
        : next.n === 1 ? "Finish your first Daily" : `${have} of ${need} days in a row${have && have < need ? ` · ${need - have} to go` : ""}`;
      return `<div class="dp-ach-next">
        <span class="dp-ach-next-art">${badgeSvg(next.n)}</span>
        <div class="dp-ach-next-body"><small>Next up</small><b>${next.name}</b>
          <div class="dp-ach-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${need}" aria-valuenow="${have}"><i style="width:${Math.round((have / need) * 100)}%"></i></div>
          <span>${line}</span></div></div>`;
    };
    const cells = list => list.map(x => {
      const earned = badgeEarned(x.n, st), open = b.open.includes(x.n);
      const state = open ? "is-open" : earned ? "is-ready" : "is-locked";
      const sub = open ? (b.pick === x.n ? "On your name" : "Tap to show on your name") : earned ? "Tap to unlock!" : x.how;
      return `<button type="button" class="dp-ach-badge ${state}${b.pick === x.n ? " is-picked" : ""}${justOpened === x.n ? " is-new" : ""}" data-badge="${x.n}" ${earned ? "" : "disabled"}>
        <span class="dp-ach-art">${badgeSvg(x.n)}${earned ? "" : '<span class="dp-ach-lock" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18"><rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="currentColor"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="2.4"/></svg></span>'}</span>
        <b>${earned ? x.name : "???"}</b><small>${sub}</small></button>`;
    }).join("");
    el.innerHTML = `<div class="dp-ach-card">
      <button type="button" class="dp-ach-close" data-ach-close aria-label="Close">✕</button>
      <div class="dp-ach-title">Achievements</div>
      ${PLAY_BADGES_ON ? `<div class="dp-ach-tabs" role="tablist">${[["streak", "Streak", BADGES], ["play", "Played", PLAYED_BADGES], ["skill", "Skill", SKILL_BADGES]].map(([k, l, list]) =>
        `<button type="button" role="tab" data-ach-tab="${k}" class="${achTab === k ? "is-on" : ""}">${l}${list.some(x => badgeEarned(x.n, st) && !b.open.includes(x.n)) ? '<i class="dp-ach-dot"></i>' : ""}</button>`).join("")}</div>` : ""}
      ${achTab === "skill" && PLAY_BADGES_ON ? `<div class="dp-ach-sub">Earned by your scores: <b>${SKILL_BADGES.filter(x => badgeEarned(x.n, st)).length}</b> of ${SKILL_BADGES.length}. Par is ${GAMES.daily.par}.</div>
      <div class="dp-ach-grid">${cells(SKILL_BADGES)}</div>` : achTab === "play" && PLAY_BADGES_ON ? `<div class="dp-ach-sub">Dailies finished: <b>${st.played}</b>. No streak needed.</div>
      ${nextBox(PLAYED_BADGES, true)}
      <div class="dp-ach-grid">${cells(PLAYED_BADGES)}</div>` : `<div class="dp-ach-sub">Current streak: <b>${st.current}</b> · Best: <b>${st.best}</b></div>
      ${nextBox(BADGES, false)}
      <div class="dp-ach-grid">${cells(BADGES)}</div>${specialShown().length ? `<div class="dp-ach-h is-second">Special</div><div class="dp-ach-grid">${cells(specialShown())}</div>` : ""}`}
      <p class="dp-ach-note">Open badges show next to your name on the leaderboard${b.pick ? ". Tap yours again to take it off" : ""}.</p>
    </div>`;
  }
  function achClick(event) {
    const el = $("dpAch");
    if (event.target === el || event.target.closest("[data-ach-close]")) return closeAchievements();
    const tab = event.target.closest("[data-ach-tab]");
    if (tab) { achTab = tab.dataset.achTab; return achRender(); }
    const btn = event.target.closest("[data-badge]");
    if (!btn || btn.disabled) return;
    const n = +btn.dataset.badge, b = badgeStore();
    if (!b.open.includes(n)) {
      // Unlocking: it opens, and goes on the name if it beats the one there.
      b.open.push(n);
      if (!b.pick || ((n >= 1000) === (b.pick >= 1000) && n > b.pick)) b.pick = n; // the best of the same set
      badgeSave(b);
      track(`badge-unlock-${n}`);
      buzz([10, 40, 18]);
      achRender(n);
      badgeSend(b.pick);
      badgeButtonUpdate();
      if (n === 1 && !store.get(FIRST_STAR_KEY)) { store.set(FIRST_STAR_KEY, "1"); firstStarPop(); }
      return;
    }
    b.pick = b.pick === n ? 0 : n;
    badgeSave(b);
    achRender();
    badgeSend(b.pick);
  }
  let boardNudge = false; // after the first badge: ask for a name on the board
  async function badgeSend(n) {
    if (!boardOn() || !boardDevice()) return;
    try { await boardPost("badge", { device: boardDevice(), badge: n }); } catch (e) { /* offline: sent again with the next score */ }
    for (const k of Object.keys(boardCache)) delete boardCache[k];
    if (document.querySelector('#dailyPickRoot [data-pane="board"]')) boardLoad();
  }


  // ---- Global leaderboard (today's Daily) -----------------------------------
  // No sign-up: a random id for this browser, the first finish of the day,
  // and a name if the player gives one. Only on Unstruck's own site, where
  // the server (worker/leaderboard.js) answers /api/.
  // On Unstruck's own page the server is right there; the Vowel Play site
  // reaches the same board on Unstruck's server.
  const standalonePage = () => "unstruckStandalone" in (document.body?.dataset || {});
  const boardOn = () => !DEMO;
  const API = () => (standalonePage() ? "" : "https://play.unstruck.workers.dev");
  let boardGame = "daily"; // which board the Leaderboard tab shows: daily | speed
  const BOARD_SHOWN = 10;
  // Each grid's feedback as a tiny icon (leaderboard columns and averages):
  // 1 green square, 2 green/yellow split square, 3 a count circle.
  const GRID_ICON = i => `<i class="dp-gi is-g${i + 1}" role="img" aria-label="Grid ${i + 1}" title="Grid ${i + 1}"></i>`;
  // Feedback address under each page's copyright line (forwarded by the
  // domain's email routing; players only ever see this address). It's put
  // together here rather than written out, so it's not in the page's text.
  const CONTACT_MAIL = ["hello", "playunstruck.com"].join("@");
  const CONTACT_NOBUG = `Questions or ideas? <a href="mailto:${CONTACT_MAIL}?subject=Unstruck" data-contact>${CONTACT_MAIL}</a>`; // (the Daily's results: Report a bug sits in the link row)
  const CONTACT_HTML = `Questions or ideas? <a href="mailto:${CONTACT_MAIL}?subject=Unstruck" data-contact>${CONTACT_MAIL}</a>${TEST_SITE ? `<br><button type="button" class="dp-link dp-bug-link" data-bug>Report a bug</button>` : ""}`;
  // ---- "Report a bug" (at the bottom): a short form; reports go to the admin Bugs tab ----
  const BUG_KINDS = [["broken", "Something didn't work"], ["wrong", "Wrong answer or clue"], ["looks", "Looks off"], ["other", "Other"]];
  function bugOpen() {
    if ($("dpBug")) return;
    track("bug-open");
    const el = document.createElement("div");
    el.id = "dpBug";
    el.className = "dp-survey";
    el.innerHTML = `<form class="dp-sv-card dp-bug" role="dialog" aria-label="Report a bug">
      <div class="dp-sv-h">Report a bug</div>
      <p class="dp-sv-thanks">What went wrong? Thanks for helping fix it.</p>
      <div class="dp-sv-chips dp-bug-kinds">${BUG_KINDS.map(([k, l], i) => `<button type="button" data-bug-kind="${k}"${i === 0 ? ' class="is-on"' : ""}>${l}</button>`).join("")}</div>
      <label class="dp-sv-q"><textarea rows="4" maxlength="2000" placeholder="What happened? What did you tap?" aria-label="What happened"></textarea></label>
      <label class="dp-sv-q"><input type="email" class="dp-bug-contact" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" maxlength="200" placeholder="Your email (optional, for a reply)" aria-label="Your email (optional)"></label>
      <p class="dp-sv-thanks dp-remind-msg" aria-live="polite"></p>
      <div class="dp-sv-pick"><button type="button" data-bug-x>Cancel</button><button type="submit" class="is-on">Send</button></div></form>`;
    const close = () => el.remove();
    el.addEventListener("click", event => {
      if (event.target === el || event.target.closest("[data-bug-x]")) return close();
      const k = event.target.closest("[data-bug-kind]");
      if (k) el.querySelectorAll("[data-bug-kind]").forEach(b => b.classList.toggle("is-on", b === k));
    });
    el.addEventListener("submit", async event => {
      event.preventDefault();
      const say = t => { el.querySelector(".dp-remind-msg").textContent = t; };
      const text = el.querySelector("textarea").value.trim();
      if (!text) return say("Say what happened first.");
      say("Sending…");
      const info = [`v${MY_BUILD}`, `${game}/${playMode}`, state?.date || "", `grid ${current + 1}`, `${innerWidth}x${innerHeight}`, IN_HOME_APP ? "home app" : "", navigator.userAgent].filter(Boolean).join(" · ");
      try {
        const res = await boardPost("bug", { device: boardDevice(), kind: el.querySelector("[data-bug-kind].is-on")?.dataset.bugKind || "other", text, contact: el.querySelector(".dp-bug-contact").value.trim(), info });
        if (res.error) return say(res.error);
        track("bug-sent");
        el.querySelector(".dp-sv-card").innerHTML = `<div class="dp-sv-h">Thank you!</div><p class="dp-sv-thanks">We'll look into it.</p>`;
        setTimeout(close, 1800);
      } catch (e) { say("Couldn't send it. Try again in a bit."); }
    });
    ($("dailyPickScreen") || document.body).appendChild(el);
    el.querySelector("textarea").focus({ preventScroll: true });
  }
  document.addEventListener("click", event => {
    if (event.target.closest?.("[data-goto-devices]")) { const d = $("dpOtherDevices"); if (d) { d.open = true; d.scrollIntoView({ block: "start", behavior: "smooth" }); } }
    if (event.target.closest?.("[data-bug]")) bugOpen();
    // The bonus grid's X: back to the Daily; "Bonus grid 4" on the results brings it back.
    if (event.target.closest?.("[data-bonus-x]")) { track("bonus-close"); open("daily"); }
    if (TEST_SITE && event.target.closest?.("[data-lab-back]")) openLab();
  });
  let boardData = null;
  const boardCache = {}; // daily | speed -> the last board loaded, so switching shows it at once
  function boardDevice() {
    try {
      let id = localStorage.getItem("umt.unstruck.device");
      if (!id) {
        id = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
        localStorage.setItem("umt.unstruck.device", id);
      }
      return id;
    } catch (e) { return ""; }
  }
  async function boardPost(path, body) {
    const res = await fetch(`${API()}/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return res.json().catch(() => ({ error: "Something went wrong." }));
  }
  // For the owner's stats: a visit, and pressing Play, once a day each (the
  // same anonymous browser id as the leaderboard; nothing else is sent).
  function seenPing(step) {
    if (!boardOn() || !boardDevice()) return;
    const key = `umt.unstruck.seen.${step}`;
    try { if (localStorage.getItem(key) === today()) return; localStorage.setItem(key, today()); } catch (e) { return; }
    boardPost("seen", { device: boardDevice(), step, ad: adTag() }).catch(() => { /* offline: skip */ });
  }
  // One send at a time: the trophy pop-up waits on the same one (its
  // leaderboard place needs today's score in).
  let boardSending = null;
  function boardSubmit() { return boardSending || (boardSending = boardSubmitNow().finally(() => { boardSending = null; })); }
  async function boardSubmitNow() {
    if (!boardOn() || !boardDevice() || !over()) return;
    const key = `umt.unstruck.boardSent.${state.date}${BOARD_RESETS[state.date] ? `.r${BOARD_RESETS[state.date]}` : ""}`;
    try { if (localStorage.getItem(key)) return; } catch (e) { return; }
    const day = state.date;
    try {
      const res = await boardPost("score", { day, device: boardDevice(), grids: state.rounds.map(gridScore), ...(timerOff() ? { untimed: true, timeMs: 0 } : { timeMs: Math.round(elapsed()) }), ...(state.easy ? { easy: true } : {}) });
      if (res.ok || res.error) localStorage.setItem(key, "1"); // sent, or refused for good
      if (res.ok && badgeStore().pick) boardPost("badge", { device: boardDevice(), badge: badgeStore().pick }).catch(() => {});
    } catch (e) { /* offline: tried again when the board opens */ }
  }
  // Speed's run for the week: grids solved, then guesses (fewer is better).
  async function speedSubmit() {
    if (!boardOn() || game !== "speed" || !boardDevice() || !over() || labRun) return;
    const key = `umt.unstruck.speedSent.${state.date}`;
    try { if (localStorage.getItem(key)) return; } catch (e) { return; }
    try {
      const res = await boardPost("score", { game: "speed", week: state.date, device: boardDevice(), solved: weekScore(), guesses: totalGuesses(), timeMs: Math.round(Math.min(elapsed(), survival() || climb() || negative() ? 7200000 : SPEED_MS + 10000)) });
      if (res.ok || res.error) localStorage.setItem(key, "1");
    } catch (e) { /* offline: tried again next time */ }
  }
  // The Christmas special's points, once all its grids are done.
  async function specialSubmit() {
    const done = bonusResult(state.date);
    if (!boardOn() || !boardDevice() || !done?.special) return;
    const key = `umt.unstruck.specialSent.${state.date}`;
    if (store.get(key)) return;
    try {
      const res = await boardPost("score", { game: "special", day: state.date, device: boardDevice(), grids: done.grids });
      if (res.ok || res.error) store.set(key, "1");
      if (res.ok && badgeStore().pick) boardPost("badge", { device: boardDevice(), badge: badgeStore().pick }).catch(() => {});
    } catch (e) { /* offline: tried again when the board opens */ }
  }
  const boardKind = () => (game === "speed" ? "speed" : game === "bonus" ? "special" : boardGame === "special" && !isSpecial(state.date) ? "daily" : boardGame);
  async function boardLoad() {
    const pane = document.querySelector('#dailyPickRoot [data-pane="board"]');
    if (!pane) return;
    const kind = boardKind();
    if (kind === "speed") await speedSubmit(); else if (kind === "special") await specialSubmit(); else await boardSubmit();
    await boardFetch(kind);
    if (boardKind() === kind) boardRender();
    // The Daily's results also fetch the other board, so the switch never waits.
    // (The other board loads when its tab is tapped.)
  }
  async function boardFetch(kind) {
    try {
      const day = kind === "speed" ? (game === "speed" ? state.date : speedWeek(today())) : state.date;
      // Fetched in the last 45 seconds, with this player's own score on it: no need again yet.
      const had = boardCache[kind];
      if (had?.day === day && had.me && Date.now() - (had.fetchedAt || 0) < 45000) return;
      const res = await fetch(`${API()}/api/board?${kind === "daily" ? "" : `game=${kind}&`}day=${day}&device=${boardDevice()}`);
      boardCache[kind] = { ...(await res.json()), kind, day, fetchedAt: Date.now() };
    } catch (e) { boardCache[kind] = boardCache[kind]?.top ? boardCache[kind] : { error: true, kind, day: undefined }; }
  }
  // The Daily's results can switch to Speed's board (Speed's own results show only its board).
  const boardPick = () => (game === "daily" && (isSpecial(state.date) || (!eventPaused() && !tourneyNow())) ? `<div class="dp-lb-pick" role="tablist">${[["daily", "Daily"], ...(isSpecial(state.date) ? [["special", "Christmas special"]] : []), ...(eventPaused() || tourneyNow() ? [] : [["speed", `${weekName()} (weekly)`]])].map(([k, l]) => `<button type="button" role="tab" data-board="${k}" class="${boardGame === k ? "is-on" : ""}">${l}</button>`).join("")}</div>` : "");
  function boardRender() {
    const pane = document.querySelector('#dailyPickRoot [data-pane="board"]');
    if (!pane) return;
    const want = boardKind() === "speed" ? (game === "speed" ? state.date : speedWeek(today())) : state.date;
    boardData = boardCache[boardKind()]?.day === want || boardCache[boardKind()]?.error ? boardCache[boardKind()] : null;
    // Switching boards keeps the pane at least as tall as before, so the page doesn't jump.
    const held = pane.offsetHeight;
    if (held) pane.style.minHeight = `${Math.max(held, parseFloat(pane.style.minHeight) || 0)}px`;
    if (!boardData) { pane.innerHTML = `${boardPick()}<div class="dp-board-note">Loading…</div>`; return; }
    if (boardData.error || !boardData.top) { pane.innerHTML = `${boardPick()}<div class="dp-board-note">Couldn't load the leaderboard. Try again in a bit.</div>`; return; }
    const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    const medal = rank => (rank === 1 ? " is-gold" : rank === 2 ? " is-silver" : rank === 3 ? " is-bronze" : "");
    const speed = boardKind() === "speed";
    const special = boardKind() === "special"; // ranked on points alone
    const perGrid = !speed && !special && settings.boardGrids;
    const survBoard = speed && isSurvival(game === "speed" ? state.date : speedWeek(today())); // ranked on grids alone
    const climbBoard = speed && isClimb(game === "speed" ? state.date : speedWeek(today())); // ranked on guesses alone
    const negBoard = speed && isNeg(game === "speed" ? state.date : speedWeek(today())); // ranked on picks alone
    const gridCells = r => (r.grids || []).slice(0, 3).map(n => `<span class="dp-lb-g">${n}</span>`).join("");
    const row = r => `<div class="dp-lb-row${r.me ? " is-me" : ""}${medal(r.rank)}"><span class="dp-lb-rank">${r.rank}</span>
      <span class="dp-lb-name">${r.name ? esc(r.name) : `<span class="dp-lb-anon">—</span>`}${(r.me ? badgeStore().pick : r.badge) ? badgeSvg(r.me ? badgeStore().pick : r.badge, true, "dp-lb-badge") : ""}${r.me ? ` <em>you</em>` : ""}</span>
      ${special ? `<span class="dp-lb-score">${r.guesses}</span><span class="dp-lb-time"></span>` : speed ? (climbBoard ? `<span class="dp-lb-score">${r.guesses}</span><span class="dp-lb-time"></span>` : `<span class="dp-lb-score">${r.solved}</span><span class="dp-lb-time">${survBoard || negBoard ? "" : r.guesses}</span>`) : `${perGrid ? gridCells(r) : ""}<span class="dp-lb-score">${r.guesses}</span><span class="dp-lb-time">${formatTime(r.timeMs)}</span>`}</div>`;
    // Today's averages over everyone on the board (from the server), above it.
    const avg = !speed && settings.boardAvg && boardData.avg?.n ? `<div class="dp-lb-avg"><span class="dp-lb-avg-label">Average · ${boardData.avg.n} ${boardData.avg.n === 1 ? "player" : "players"}</span>
      <div class="dp-lb-avg-cells">${boardData.avg.grids.map((g, i) => `<span><small>${GRID_ICON(i)}</small><b>${g.toFixed(1)}</b></span>`).join("")}<span class="is-total"><small>Total</small><b>${boardData.avg.total.toFixed(1)}</b></span></div></div>` : "";
    const top = boardData.top.slice(0, BOARD_SHOWN);
    const me = boardData.me?.lost ? `<div class="dp-board-note">Only players who solve all 3 grids make the board.</div>`
      : boardData.me?.untimed ? `<div class="dp-board-note">Your timer is off, so you're not on the board. By guesses you'd be <b>#${boardData.me.rank}</b>.</div>`
      : boardData.me && !top.some(r => r.me) ? `<div class="dp-lb-gap">⋯</div>${row(boardData.me)}` : "";
    // One column: a ranking reads straight down, and names fit.
    // The title sits in the column-header row, over the rank and name columns.
    const title = speed ? `${weekName(game === "speed" ? state.date : speedWeek(today()))} #${speedNumber(game === "speed" ? state.date : speedWeek(today()))} · top ${BOARD_SHOWN}` : special ? "Christmas special" : `Today's top ${BOARD_SHOWN}`;
    const lead = `<span class="dp-lb-htitle">${speed ? title.replace(/ · (top \d+)$/, '<span class="dp-lb-long"> · $1</span>') : special ? `Top ${BOARD_SHOWN}` : `<span class="dp-lb-long">Today's </span>Top ${BOARD_SHOWN}`}</span><span></span>`;
    const head = speed ? `<div class="dp-lb-head">${lead}${climbBoard ? `<span>Guesses</span><span></span>` : negBoard ? `<span>Picks</span><span></span>` : survBoard ? `<span>Grids</span><span></span>` : `<span>Grids</span><span>Guesses</span>`}</div>`
      : special ? `<div class="dp-lb-head">${lead}<span>Points</span><span></span></div>`
      : perGrid ? `<div class="dp-lb-head">${lead}<span>${GRID_ICON(0)}</span><span>${GRID_ICON(1)}</span><span>${GRID_ICON(2)}</span><span>Total</span><span>Time</span></div>`
      : `<div class="dp-lb-head">${lead}<span>Guesses</span><span>Time</span></div>`;
    const cols = [top];
    pane.innerHTML = `<div class="dp-lb${perGrid ? " is-grids" : ""}">${boardPick()}${avg}
      ${top.length ? "" : `<div class="dp-lb-title"><span>${title}</span></div>`}
      ${top.length ? `<div class="dp-lb-cols${cols.length > 1 ? " is-two" : ""}">${cols.map(c => `<div class="dp-lb-col">${head}${c.map(row).join("")}</div>`).join("")}</div>` : `<div class="dp-board-note">No scores yet ${speed ? "this week" : "today"}.</div>`}${me}
      <form class="dp-lb-form" id="dpLbForm"><input id="dpLbName" maxlength="16" autocomplete="nickname" placeholder="Your name" value="${esc(boardData.name || "")}"><button type="submit" class="dp-next dp-side-btn">Save</button></form>
      <div class="dp-lb-msg${boardNudge && !boardData.name ? " is-nudge" : ""}" id="dpLbMsg">${boardData.name ? "" : boardNudge ? "Your badge is on! Add a name so everyone can see who earned it." : "Add a name to show on the board (optional)."}</div>
    </div>`;
  }
  async function boardSaveName(event) {
    event.preventDefault();
    const name = $("dpLbName").value;
    const msg = $("dpLbMsg");
    msg.textContent = "Saving…";
    try {
      const res = await boardPost("name", { device: boardDevice(), name });
      if (res.error) { msg.textContent = res.error; return; }
      track("board-name");
      if (boardCache[boardKind()]) boardCache[boardKind()].fetchedAt = 0; // (fetch it again: the new name shows right away)
      await boardLoad();
      $("dpLbMsg").textContent = res.name ? "Saved!" : "Name removed.";
    } catch (e) { msg.textContent = "Couldn't save. Try again in a bit."; }
  }

  // Each grid's time (ms): from the grid before being solved to this one;
  // null where it wasn't recorded (days played before grid times existed).
  // Whole seconds on the running clock, the same way the results cards count
  // them, so the cards, the Details table and the total all agree.
  function gridTimes() {
    const secs = t => Math.floor(t / 1000) * 1000;
    return state.rounds.map((r, i) => {
      const before = i ? state.rounds[i - 1].solvedAt : 0;
      return r.solvedAt != null && before != null ? Math.max(0, secs(r.solvedAt) - secs(before)) : null;
    });
  }

  // Averages (trimmed) and bests per grid and overall, for the results' Details view.
  // The average, trimmed: from 5 games on, the top and bottom 10% (at least
  // one of each) are left out, so one disaster day, or a lucky one, can't
  // pull it off. Fewer than 5 games: the plain average.
  function trimmedMean(list) {
    if (!list.length) return null;
    const sorted = [...list].sort((a, b) => a - b);
    const cut = sorted.length >= 5 ? Math.max(1, Math.floor(sorted.length * 0.1)) : 0;
    const kept = sorted.slice(cut, sorted.length - cut);
    return kept.reduce((a, b) => a + b, 0) / kept.length;
  }

  function computeDetails() {
    const days = Object.values(loadHistory());
    const avg = trimmedMean;
    const count = state.rounds.length;
    const grids = Array.from({ length: count }, (_, i) => {
      const guesses = days.map(d => d.grids?.[i]).filter(n => n != null);
      const times = days.map(d => d.gridTimes?.[i]).filter(t => t != null);
      return { avg: avg(guesses), best: guesses.length ? Math.min(...guesses) : null, time: avg(times), fastest: times.length ? Math.min(...times) : null };
    });
    const totals = days.map(d => d.score).filter(n => n != null);
    const times = days.map(d => d.time).filter(t => t != null);
    return {
      grids,
      total: { avg: avg(totals), best: totals.length ? Math.min(...totals) : null, time: avg(times), fastest: times.length ? Math.min(...times) : null }
    };
  }

  function computeStats() {
    const history = loadHistory();
    const dates = Object.keys(history).sort();
    const scores = dates.map(d => history[d].score);
    // Current streak: days played in a row up to today (or up to yesterday,
    // if today isn't finished yet, so a streak doesn't look broken all
    // morning). One missed day is forgiven: the streak waits (without
    // counting the missed day); two missed in a row end it.
    let current = 0;
    const { step } = G();
    const now = G().period();
    let day = history[now] ? now : addDays(now, -step);
    if (!history[day] && history[addDays(day, -step)]) day = addDays(day, -step); // missed yesterday
    for (;;) {
      if (history[day]) { current++; day = addDays(day, -step); }
      else if (history[addDays(day, -step)]) day = addDays(day, -step); // a one-day gap
      else break;
    }
    // At risk: today isn't played and yesterday was missed, so today is the last chance.
    const atRisk = current > 0 && !history[now] && !history[addDays(now, -step)];
    let best = 0;
    let run = 0;
    dates.forEach((d, i) => {
      run = i && dayIndex(d) - dayIndex(dates[i - 1]) <= 2 * step ? run + 1 : 1;
      best = Math.max(best, run);
    });
    return {
      played: dates.length,
      current,
      atRisk,
      best,
      average: trimmedMean(scores) || 0,
      bestScore: scores.length ? Math.min(...scores) : 0
    };
  }

  const round = () => state.rounds[current];
  const firstUnsolved = () => {
    const i = state.rounds.findIndex(r => !r.solved);
    return i < 0 ? state.rounds.length - 1 : i;
  };
  const allSolved = () => state.rounds.every(r => r.solved);
  // Finished: every grid solved, or (Speed) the time ran out.
  const over = () => allSolved() || ((game === "speed" || game === "match") && !!state.timeUp);
  const solvedCount = () => state.rounds.filter(r => r.solved).length;
  // A grid's score: its guesses, or LOST_SCORE when it was lost.
  const gridScore = r => (r.lost ? (r.lostScore || LOST_SCORE) : r.guesses.length);
  // This grid's guess limit, or null: Daily and past Dailies from CAPS_FROM,
  // plain word grids 1-3 only, never practice or while the tutorial runs.
  const survival = () => game === "speed" && !!state && isSurvival(state.date);
  const climb = () => game === "speed" && !!state && isClimb(state.date);
  const negative = () => game === "speed" && !!state && isNeg(state.date);
  const survivedCount = () => state.rounds.filter(r => r.solved && !r.lost).length;
  const livesLeft = () => survLives() - state.rounds.filter(r => r.lost).length;
  const weekScore = () => (negative() ? totalGuesses() : survival() ? survivedCount() : solvedCount());
  const capOf = (i = current) => (survival() ? survivalCap(i) : (game === "daily" && playMode !== "practice" && !coach && state?.date >= CAPS_FROM || game === "match")
    && i < GRID_CAPS.length && puzzles[i] && !puzzles[i].kind && ["full", "split", "counts"].includes(puzzles[i].mode) ? GRID_CAPS[i] : null);
  // No earlier Daily on this device: today is the player's first.
  // A player's first 3 days: the guess limits don't bite yet (they play on).
  // A first-time player (no day played before today): only the Daily, no weekly events or special grids yet.
  const rookie = () => Object.keys(loadHistory()).filter(d => d !== (state?.date || today())).length < 2; // (their first two days: the Daily only)
  const firstDay = () => game === "daily" && Object.keys(loadHistory()).filter(d => d < state.date).length < 3;
  const capLine = (i = current) => (capOf(i) && !(game === "daily" && firstDay()) ? `Max guesses: ${capOf(i)}` : "");
  // (Climb's first grid, 2 words, is a warm-up: its guesses don't count.)
  const totalGuesses = () => state.rounds.reduce((sum, r, i) => sum + (i === 0 && (climb() || negative()) ? 0 : gridScore(r)), 0);
  // A grid's name: Grid 2, or its kind (Flags, Autopilot, ...).
  const gridLabel = i => (puzzles[i]?.kind && KIND_INFO[puzzles[i].kind] ? KIND_INFO[puzzles[i].kind].label : `Grid ${i + 1}`);

  const elapsed = () => (state.elapsed || 0) + (runningSince ? Date.now() - runningSince : 0);
  // Speed's time left: three minutes, less the time played and two seconds a guess.
  const speedLeft = () => Math.max(0, SPEED_MS - elapsed() - SPEED_PENALTY_MS * totalGuesses());
  // A match's time left: 5 minutes from Start, by the wall clock (it runs on while away).
  const matchLeft = () => Math.max(0, MATCH_MS - (state?.startedAt ? Date.now() - state.startedAt : 0));
  function formatTime(ms) {
    const secs = Math.floor(ms / 1000);
    const h = Math.floor(secs / 3600);
    const m = Math.floor(secs / 60) % 60;
    const ss = String(secs % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }

  // Days too, once it's more than a day away (the Weekly).
  // With units, so it can't be misread: "4d 3h", "9h 42m", "57m 13s".
  const formatCountdown = ms => {
    const t = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60), sec = t % 60;
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${sec}s`;
  };

  // The Timer setting (Daily, archive, practice; the weekly events keep theirs):
  // "hidden" keeps counting but never shows the clock; "off" keeps no time at
  // all, so the day is off the leaderboard and its time isn't shown or shared.
  const timerShown = () => settings.timer === "on" || game === "speed" || game === "match";
  const timerOff = () => settings.timer === "off" && game !== "speed" && game !== "match";
  function showClock() {
    const clock = $("dpClock");
    if (!clock) return;
    $("dailyPickScreen")?.classList.toggle("is-first-game", firstGame());
    clock.hidden = (over() && !advanceTimer) || statsPreview || !timerShown() || game === "bonus" || puzzles?.[current]?.kind === "typed" || climb() || negative(); // (these have no clock)
    // Survival has no clock: its lives show there instead, as hearts.
    if (survival()) {
      const left = Math.max(0, livesLeft());
      clock.classList.add("is-hearts");
      clock.classList.remove("is-low");
      const html = Array.from({ length: survLives() }, (_, i) => `<svg class="dp-heart${i < left ? " is-on" : ""}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21 C5 15.5 2 12.2 2 8.4 C2 5.4 4.4 3 7.3 3 C9.2 3 10.9 4 12 5.6 C13.1 4 14.8 3 16.7 3 C19.6 3 22 5.4 22 8.4 C22 12.2 19 15.5 12 21 Z"></path></svg>`).join("");
      if (clock.dataset.hearts !== String(left)) { clock.innerHTML = html; clock.dataset.hearts = String(left); clock.setAttribute("aria-label", `${left} ${left === 1 ? "life" : "lives"} left`); }
      return;
    }
    clock.classList.remove("is-hearts");
    delete clock.dataset.hearts;
    if (game === "match") {
      const left = matchLeft();
      clock.textContent = formatTime(left + 999); // counts down, so round up
      clock.classList.toggle("is-low", left < 30000);
      if (left <= 0 && !state.timeUp && state.startedAt && ticker) timeUp();
      return;
    }
    if (game !== "speed" || climb() || negative()) {
      clock.textContent = formatTime(elapsed());
      clock.classList.remove("is-low");
      return;
    }
    const left = speedLeft();
    clock.textContent = formatTime(left + 999); // counts down, so round up
    clock.classList.toggle("is-low", left < 30000);
    if (left <= 0 && !state.timeUp && runningSince) timeUp();
  }

  // Speed's clock has run out: the grid on screen stays unsolved.
  function timeUp() {
    state.timeUp = true;
    stopClock();
    clearTimeout(advanceTimer);
    advanceTimer = null;
    selected = "";
    render();
  }

  // A player's very first Daily: the clock runs but isn't shown, so there's
  // no pressure while learning; the results still show the time.
  const firstGame = () => game === "daily" && playMode === "daily" && !Object.keys(loadHistory()).length;

  function startClock() {
    if (game === "match" && !state?.startedAt) return; // a match's clock waits for Start
    if (advanceTimer === HELD) return; // a lost grid is being looked at
    if (gx) return; // grid 2's or 3's colors are being explained
    // Never in a tab nobody is looking at (it starts when they come back).
    if (runningSince || statsPreview || document.hidden || over() || !$("dailyPickScreen")?.classList.contains("active") || helpOpen() || introOpen() || ruleOpen() || splashOpen()) return;
    runningSince = Date.now();
    showClock();
    ticker = setInterval(() => { showClock(); autoTick(); }, 250);
  }

  function stopClock() {
    clearInterval(ticker);
    ticker = null;
    if (!runningSince) return;
    state.elapsed = elapsed();
    runningSince = null;
    save();
  }

  // Once all three are solved (and the last one's feedback has had its
  // moment), the grid gives way to the day's scorecard.
  function setTitle(grid) {
    // A Sunday theme grid's background, while that grid is up.
    // A themed grid shows its background; so do the results of a day themed
    // all one way (like all-Winter Dec 6).
    const dayBg = () => { const keys = [...new Set((puzzles || []).map(p => p.theme?.key))]; return keys.length === 1 ? keys[0] : null; };
    const bg = game === "match" ? "tournament" : playMode === "practice" && state?.lab ? (grid ? puzzles?.[grid - 1]?.theme?.key : state.lab.theme) || null : !dailyLike() || playMode === "practice" ? null : grid ? puzzles?.[grid - 1]?.theme?.key : game === "daily" && over() ? dayBg() || resultsTheme(state?.date) : null;
    const screen = $("dailyPickScreen");
    if (screen && THEME_BACKGROUNDS.includes(bg)) screen.dataset.bg = bg;
    else if (screen) delete screen.dataset.bg;
    const title = $("dpTitle");
    if (!title) return;
    const number = state ? ` <span class="dp-title-grid">${G().title.replace(/^Unstruck ?/, "")} #${G().number(state.date)}</span>` : "";
    const kind = SET_GAMES.includes(game) && grid ? gridLabel(grid - 1) : game === "speed" ? weekName(state?.date) : game === "match" ? "Match" : game === "mini" ? "12 ·" : game === "archive" && state ? `#${G().number(state.date)} ·` : "Grid";
    // The bonus grid: a back arrow where the clock goes (it has no clock).
    // (The test lab too: back to the lab's list.)
    const head = title.closest(".dp-head");
    const back = game === "bonus" ? "data-bonus-x" : TEST_SITE && playMode === "practice" && state?.lab ? "data-lab-back" : "";
    head?.classList.toggle("has-back", !!back);
    if (!back || !$("dpBonusBack")?.hasAttribute(back)) $("dpBonusBack")?.remove();
    if (back && head && !$("dpBonusBack")) head.insertAdjacentHTML("afterbegin", `<button type="button" id="dpBonusBack" class="dp-help-btn dp-back-btn" ${back} aria-label="${game === "bonus" ? "Leave the bonus grid (come back any time)" : "Back to the test lab"}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M19 12H5M11 5.5 4.5 12 11 18.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`);
    const clockEl = $("dpClock");
    if (clockEl) { if (back) clockEl.style.setProperty("display", "none", "important"); else clockEl.style.removeProperty("display"); }
    if (game === "bonus") title.innerHTML = `Unstruck <span class="dp-title-grid">${!isSpecial(state?.date) ? "Bonus" : !grid ? "Special" : grid === 1 ? "Practice" : `Grid ${grid - 1}/${SPECIAL_GRIDS}`}</span>`;
    else if (game === "sunday" && grid) title.innerHTML = `Unstruck <span class="dp-title-grid">Grid 4 · ${gridLabel(0)}</span>`;
    else if (playMode === "practice" && state?.showcase) title.innerHTML = `Unstruck <span class="dp-title-grid">Grid 1/3</span>`;
    else if ((negative() || playMode === "practice" && state?.lab?.id === "neg") && grid) title.innerHTML = `Unstruck <span class="dp-title-grid">${grid === 1 ? "Practice" : `Grid ${grid - 1}/3`}</span>`;
    else if (playMode === "practice" && state?.lab) title.innerHTML = `Unstruck <span class="dp-title-grid">Lab${puzzles.length > 1 && grid ? ` ${grid}/${puzzles.length}` : ""}</span>`;
    else if (playMode === "practice") title.innerHTML = `Unstruck <span class="dp-title-grid">Practice${puzzles.length > 1 && grid ? ` ${grid}/${puzzles.length}` : ""}</span>`;
    else title.innerHTML = grid ? `Unstruck <span class="dp-title-grid">${kind} ${grid}/${puzzles.length}</span>` : `Unstruck${number}`;
    document.querySelectorAll("#dailyPickScreen .dp-tab").forEach(tab => tab.classList.toggle("is-on", tab.dataset.game === game));
    // A long label (SPEED 1/10, ONE LETTER 1/3) steps down so the buttons fit.
    const label = title.querySelector(".dp-title-grid")?.textContent || "";
    title.classList.toggle("is-long", label.length > 8);
    requestAnimationFrame(() => {
      title.style.removeProperty("font-size");
      let size = parseFloat(getComputedStyle(title).fontSize);
      while (title.scrollWidth > title.clientWidth + 1 && size > 12) { size -= 0.5; title.style.setProperty("font-size", `${size}px`, "important"); }
    });
  }

  let countdownTimer = null;

  // Past results by how they went against par, for the scorecard's chart.
  const BUCKETS = [
    { label: "Eagle or better (−2)", test: d => d <= -2 },
    { label: "Birdie (−1)", test: d => d === -1 },
    { label: "Par (0)", test: d => d === 0 },
    { label: "Bogey (+1)", test: d => d === 1 },
    { label: "Double bogey (+2)", test: d => d === 2 },
    { label: "Triple bogey+ (+3)", test: d => d >= 3 }
  ];

  function distributionChart(todayDiff) {
    const history = loadHistory();
    const counts = BUCKETS.map(bucket => Object.values(history).filter(day => bucket.test(day.score - G().par)).length);
    const most = Math.max(1, ...counts);
    const rows = BUCKETS.map((bucket, i) => {
      const mine = bucket.test(todayDiff);
      const width = Math.max(8, Math.round(100 * counts[i] / most));
      return `<div class="dp-dist-row${mine ? ` is-today ${todayDiff <= 0 ? "is-good" : "is-over"}` : ""}"><span class="dp-dist-label">${bucket.label}</span>
        <span class="dp-dist-track"><span class="dp-dist-bar" style="width:${counts[i] ? width : 0}%"></span><b>${counts[i]}</b></span></div>`;
    }).join("");
    return `<div class="dp-dist"><div class="dp-dist-title">Your scores</div>${rows}</div>`;
  }

  function renderPracticeSummary(root) {
    setTitle(0);
    if (coach || state.coached) {
      state.coached = true;
      coachEnd(true);
      root.innerHTML = `<div class="dp-summary dp-coach-done">
        <div class="dp-done-badge" aria-hidden="true"><svg viewBox="0 0 24 24" width="34" height="34"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
        <div class="dp-verdict">You're ready!</div>
        <p class="dp-done-lead">Two last things:</p>
        <ol class="dp-done-steps is-notes">
          <li>You don't have to cross out <b>every</b> word, but it helps.</li>
          <li>Grids 2 and 3 work the same way, with a little <b>less help</b> from the colors.</li>
        </ol>
        <button type="button" class="dp-next dp-brag dp-done-play" data-practice="end">Play today's Unstruck</button>
        <button type="button" class="dp-link" data-coach="again">Replay the tutorial</button>
      </div>`;
      return;
    }
    const n = state.rounds[0].guesses.length;
    if (state.adPuzzle) {
      track(`adpuzzle-solved`);
      if (state.solveTut) { root.innerHTML = solveDone(); return; }
      root.innerHTML = `<div class="dp-summary dp-coach-done">
        <div class="dp-done-badge" aria-hidden="true"><svg viewBox="0 0 24 24" width="34" height="34"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
        <div class="dp-verdict">You got it: ${up(puzzles[0].answer)}!</div>
        <p class="dp-done-lead">That's Unstruck. Today's puzzle has 3 grids,<br>each a little trickier.</p>
        <button type="button" class="dp-next dp-brag dp-done-play" data-ad-done>Play today's puzzle</button>
      </div>`;
      return;
    }
    if (state.lab?.id === "neg") {
      const real = state.rounds.slice(1), total = real.reduce((a, r) => a + r.guesses.length, 0);
      root.innerHTML = `<div class="dp-summary">
      <div class="dp-verdict">You lasted ${total} ${total === 1 ? "pick" : "picks"}</div>
      <div class="dp-verdict-sub">More is better · test lab, doesn't count</div>
      <div class="dp-end-cards">${real.map((r, i) => `<div class="dp-end-card"><span class="dp-end-cname">GRID ${i + 1}</span><b>${r.guesses.length}</b><span class="dp-end-cnote">${["Full colors", "Split colors", "Counts only"][i]}</span></div>`).join("")}</div>
      <div class="dp-verdict-sub">Practice grid: ${state.rounds[0].guesses.length} (not counted)</div>
      <button type="button" class="dp-next dp-brag" data-lab-go="neg">New grids</button>
      <button type="button" class="dp-next" data-lab-open>Test lab</button>
    </div>`;
      return;
    }
    if (state.lab) {
      const extraThemes = state.rounds.reduce((a, r) => a + Math.max(0, (r.themesShown || 1) - 1), 0);
      const total = state.rounds.reduce((a, r) => a + r.guesses.length, 0) + (puzzles[0]?.kind === "themes" ? extraThemes : 0);
      root.innerHTML = `<div class="dp-summary">
      <div class="dp-verdict">Done: ${state.lab.label}</div>
      <div class="dp-verdict-sub">${puzzles[0]?.kind === "themes" ? `${total} ${total === 1 ? "point" : "points"} (guesses and extra hints)` : `${total} ${total === 1 ? "guess" : "guesses"}`} · ${formatTime(elapsed())} · test lab, doesn't count</div>
      ${(k => (k ? bonusLikeHtml(k) : ""))(puzzles[0]?.kind === "themes" ? "hints" : puzzles[0]?.kind === "typed" ? "typed" : /^Numbers/.test(state.lab.label) ? "numbers" : "")}
      <button type="button" class="dp-next dp-brag" data-lab-go="${state.lab.id}"${state.lab.theme ? ` data-lab-theme="${state.lab.theme}"` : ""}>New ${puzzles.length > 1 ? "grids" : "grid"}</button>
      <button type="button" class="dp-next" data-lab-open>Test lab</button>
    </div>`;
      return;
    }
    if (state.tryKind) {
      root.innerHTML = `<div class="dp-summary">
      <div class="dp-verdict">Test round solved!</div>
      <div class="dp-verdict-sub">${n} ${n === 1 ? "guess" : "guesses"} · ${formatTime(elapsed())} · doesn't count toward your stats</div>
      <button type="button" class="dp-next dp-brag" data-try-go="${state.tryKind}">Try another</button>
      <button type="button" class="dp-next" data-practice="end">Today's Unstruck →</button>
    </div>`;
      return;
    }
    root.innerHTML = `<div class="dp-summary">
      <div class="dp-verdict">Practice solved!</div>
      <div class="dp-verdict-sub">${n} ${n === 1 ? "guess" : "guesses"} · ${formatTime(elapsed())} · doesn't count toward your stats</div>
      <button type="button" class="dp-next dp-brag" ${state.showcase ? "data-showcase" : 'data-practice="start"'}>Play it again</button>
      <button type="button" class="dp-next" data-practice="end">Today's Unstruck →</button>
    </div>`;
  }

  // Overall (stats and score chart) or Details (averages by grid).
  let summaryView = "board";

  function detailsTable() {
    const d = computeDetails();
    const num = v => (v == null ? "–" : Number.isInteger(v) ? v : v.toFixed(1));
    // Averages rounded to the nearest second (formatTime alone would cut them down).
    const time = v => (v == null ? "–" : formatTime(Math.round(v / 1000) * 1000));
    // A real time you played: shown exactly as the results showed it.
    const fastest = v => (v == null ? "–" : formatTime(v));
    const name = gridLabel;
    const row = (label, x, cls = "") => `<tr class="${cls}"><th>${label}</th><td>${num(x.avg)}</td><td>${time(x.time)}</td><td>${fastest(x.fastest)}</td></tr>`;
    return `<div class="dp-details">
      <table>
        <thead><tr><th></th><th>Avg guesses</th><th>Avg time</th><th>Fastest</th></tr></thead>
        <tbody>${d.grids.map((g, i) => row(name(i), g)).join("")}${row("Total", d.total, "is-total")}</tbody>
      </table>
      <div class="dp-details-note">Over all the days you've played on this device.</div>
    </div>`;
  }

  // ---- Results tour (the first finished Daily) -----------------------------------
  const TOUR_KEY = "umt.unstruck.resultsTour";
  let tour = null; // { i, steps }

  function maybeStartTour() {
    return; // (Off: the first results just show the end screen, with an email reminder on it.)
    // eslint-disable-next-line no-unreachable
    if (game !== "daily" || playMode !== "daily" || tour) return;
    // Only on a player's first finished day.
    if (Object.keys(loadHistory()).length !== 1) return;
    try { if (localStorage.getItem(TOUR_KEY)) return; localStorage.setItem(TOUR_KEY, "1"); } catch (e) { return; }
    badgeDefs();
    // In order: Practice, Settings, then the First Star (thanks for playing),
    // then the daily reminder (and the Home Screen tip).
    tour = { i: 0, reward: badgeStore().open.includes(1) && Object.keys(loadHistory()).length === 1 && !store.get(REWARD_KEY), steps: [
      ...($("dpPast") ? [{ target: "#dpPast", near: "above", text: `<b>Want to practice?</b> Play the last ${pastDays().length} ${pastDays().length === 1 ? "day" : "days"} here, with no guess limits. They don't count toward your streak or stats.` }] : []),
      { target: "#dpSettingsBtn", near: "below", big: true, text: "<b>Settings:</b> want a more relaxed game? You can hide or turn off the timer here, and change other things any time." }
    ], later: [
      ...($("dpRemind") ? [{ target: $("dpRemindRow") ? "#dpRemindRow" : "#dpRemind", text: "<b>Want a nudge each morning?</b> Sign up for a daily reminder here." }] : []),
      ...homeTourStep()
    ] };
    setTimeout(tourShow, 500);
  }

  // The tour's Home Screen step (phones only, when the tip line is there).
  function homeTourStep() {
    if (DEMO || !standalonePage() || !(isIOS() || isAndroid()) || IN_HOME_APP || IN_APP) return [];
    // (iPhone in Safari: the reminder card on the results already has these steps.)
    if (pushIosSteps() && $("dpRemind")) return [];
    const { arrow, where } = shareSpot();
    const text = inAppBrowser() ? `Next time, open <b>playunstruck.com</b> in your phone's browser to keep your streak going.`
      : isIOS() ? `If you'd like an easy way back (and a little reminder), you can add Unstruck to your Home Screen: tap <b>Share</b> ${SHARE_GLYPH}${where}, then <b>Add to Home Screen</b>.`
      : `If you'd like an easy way back (and a little reminder), you can add Unstruck to your Home screen: tap <b>⋮</b>${where}, then <b>Add to Home screen</b>.`;
    return [{ text, arrow }];
  }

  // Where the browser keeps its Share (or ⋮) button, as best we can tell:
  // iPhone Safari at the bottom; Chrome on iPhone, iPad Safari and Android
  // at the top right. (A page can't see the browser's own buttons.)
  function shareSpot() {
    const ua = navigator.userAgent;
    const ipad = /iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const arrow = inAppBrowser() ? "" : isIOS() && !ipad && !/CriOS|EdgiOS/.test(ua) ? "bottom" : isIOS() && /CriOS|EdgiOS/.test(ua) ? "top-bar" : "top-right";
    const where = arrow === "bottom" ? " (at the bottom)" : arrow === "top-bar" ? " (in the address bar)" : arrow ? " (at the top right)" : "";
    return { arrow, where };
  }

  function tourEl(id, cls) {
    let el = $(id);
    if (!el) { el = document.createElement("div"); el.id = id; el.className = cls; $("dailyPickScreen").appendChild(el); }
    return el;
  }

  function tourShow() {
    if (!tour) return;
    const st = tour.steps[tour.i];
    document.querySelectorAll(".dp-coach-focus").forEach(el => el.classList.remove("dp-coach-focus"));
    document.querySelectorAll(".dp-tour-spot").forEach(el => el.classList.remove("dp-tour-spot", "is-big-spot"));
    const dim = tourEl("dpTourDim", "dp-coach-dim");
    const say = tourEl("dpTourSay", "dp-coach-say");
    const hand = tourEl("dpTourHand", "dp-coach-hand");
    hand.innerHTML = HAND_HTML;
    dim.hidden = false;
    $("dpTourArrow")?.remove();
    if (st.arrow) {
      const a = document.createElement("div");
      a.id = "dpTourArrow";
      a.className = `dp-tour-arrow is-${st.arrow}`;
      a.innerHTML = `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path d="M12 4v15M5.5 12.5 12 19l6.5-6.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      $("dailyPickScreen").appendChild(a);
    }
    const last = tour.i === tour.steps.length - 1;
    say.style.animation = "none"; void say.offsetWidth; say.style.animation = ""; // each step puffs in
    say.innerHTML = `${st.text}${st.tap ? "" : `<small>${clk(last && !tour.reward && !tour.later?.length ? "Tap to finish" : "Tap anywhere to continue")}</small>`}${last ? "" : `<button type="button" class="dp-coach-skip" id="dpTourSkip">Skip</button>`}`;
    const target = st.target ? document.querySelector(st.target) : null;
    // A highlighted piece stays bright: its own shadow dims everything else.
    dim.classList.toggle("is-clear", !!target);
    if (target) {
      if (!st.tap) target.scrollIntoView({ block: "center", behavior: "instant" });
      target.classList.add("dp-coach-focus", "dp-tour-spot");
      const b = target.getBoundingClientRect();
      say.classList.toggle("is-low", b.top + b.height / 2 < innerHeight * 0.45);
      // A small button up top: the bubble sits just under it, and the ring is bigger.
      target.classList.toggle("is-big-spot", !!st.big);
      $("dpTourPointer")?.remove();
      if (st.near) {
        // Right next to it (below, or above when asked and there's room), with an arrow between.
        say.classList.remove("is-low"); say.classList.add("is-near"); say.style.bottom = "auto";
        const above = st.near === "above" && b.top - say.offsetHeight - 48 > 8;
        say.style.top = `${Math.round(above ? b.top - say.offsetHeight - 46 : b.bottom + 46)}px`;
        const ptr = document.createElement("div");
        ptr.id = "dpTourPointer";
        ptr.className = `dp-tour-pointer${above ? " is-down" : ""}`;
        ptr.innerHTML = `<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M12 20V5M5.5 11.5 12 5l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        ptr.style.left = `${Math.round(b.left + b.width / 2 - 15)}px`;
        ptr.style.top = `${Math.round(above ? b.top - 40 : b.bottom + 10)}px`;
        $("dailyPickScreen").appendChild(ptr);
      } else { say.classList.remove("is-near"); say.style.top = ""; say.style.bottom = ""; }
      hand.hidden = !st.tap;
      if (st.tap) { hand.style.left = `${b.left + b.width / 2}px`; hand.style.top = `${b.top + b.height * 0.65}px`; }
    } else {
      hand.hidden = true;
      $("dpTourPointer")?.remove();
      say.classList.remove("is-near"); say.style.top = ""; say.style.bottom = "";
      say.classList.toggle("is-low", !/^top/.test(st.arrow || ""));
      say.classList.toggle("has-arrow", !!st.arrow);
    }
    if (st.settings) say.classList.add("is-low");
  }

  function tourNext() {
    if (!tour) return;
    const st = tour.steps[tour.i];
    if (st.tap) return; // waits for the tap on Settings
    if (st.leave) {
      // leave Settings, back to the results for the goodbye
      document.querySelectorAll(".dp-coach-focus").forEach(el => el.classList.remove("dp-coach-focus"));
      closeSettings();
    }
    tour.i++;
    if (tour.i >= tour.steps.length) return tourEnd();
    tourShow();
  }
  function tourAfterSettings() {
    if (!tour || !tour.steps[tour.i].tap) { openSettings(); return; }
    document.querySelectorAll(".dp-coach-focus").forEach(el => el.classList.remove("dp-coach-focus"));
    openSettings();
    tour.i++;
    requestAnimationFrame(tourShow);
  }
  function tourEnd() {
    const reward = tour?.reward, later = tour?.later || [];
    tour = null;
    tourLater = later;
    ["dpTourDim", "dpTourSay", "dpTourHand", "dpTourArrow", "dpTourPointer"].forEach(id => $(id)?.remove());
    document.querySelectorAll(".dp-coach-focus, .dp-tour-spot").forEach(el => el.classList.remove("dp-coach-focus", "dp-tour-spot", "is-big-spot"));
    if (settingsOpen()) closeSettings();
    const card = document.querySelector("#dailyPickScreen .dp-card.menu-center");
    if (card) card.scrollTop = 0;
    if (reward) setTimeout(rewardPop, 350);
    else setTimeout(tourLaterStart, 500);
  }
  // The tour's last steps (the reminder, Home Screen), after the First Star.
  let tourLater = [];
  function tourLaterStart() {
    const steps = tourLater.filter(st => !st.target || document.querySelector(st.target));
    tourLater = [];
    if (!steps.length || tour) return afterResults();
    tour = { i: 0, steps };
    tourShow();
  }

  // Auto cross-out (a setting, test site): after a wrong guess, every word the
  // feedback rules out is struck, one after another, with a whoosh.
  const modeKey = (p, g, w) => { const f = feedback(g, w); return p.mode === "counts" ? `${f.filter(x => x === "correct").length},${f.filter(x => x === "present").length}` : p.mode === "split" ? f.map(x => (x === "absent" ? 0 : 1)).join("") : f.join(); };
  // ---- The Negative grid: pick words and last as long as you can -----------
  // Every pick shows its feedback and crosses off the words it rules out. Down to one word
  // (or the secret picked): the grid is over. The score is the picks; more is better.
  const negStanding = (p, r) => p.words.filter(w => !r.struck.includes(w) && !r.guesses.includes(w));
  // A board where a long run exists: words are added one by one, each giving the same
  // feedback for the secret and every word added before it. Picked in reverse order,
  // none of them crosses off the others. The rest of the board is any words.
  function buildNegative(list, seed, mode, taken) {
    const rand = mulberry32(hash(seed)), any = a => a[Math.floor(rand() * a.length)], p = { mode };
    const pool = list.filter(w => /^[a-z]{5}$/.test(w) && !taken.has(w));
    let run = [];
    for (let a = 0; a < 14 && run.length < 8; a++) {
      const got = [any(pool)];
      let fits = pool.filter(w => w !== got[0]);
      while (got.length < 8) {
        fits = fits.filter(w => !got.includes(w) && got.every(x => modeKey(p, w, x) === modeKey(p, w, got[0])));
        if (!fits.length) break;
        // Of a dozen that fit, the one that leaves the most room for more.
        let best = "", most = -1;
        for (const w of new Set(Array.from({ length: 12 }, () => any(fits)))) {
          let n = 0;
          for (let k = 0; k < fits.length; k += Math.ceil(fits.length / 120)) if (modeKey(p, fits[k], w) === modeKey(p, fits[k], got[0])) n++;
          if (n > most) { most = n; best = w; }
        }
        got.push(best);
      }
      if (got.length > run.length) run = got;
    }
    const words = [...run];
    while (words.length < WORD_COUNT) { const w = any(pool); if (!words.includes(w)) words.push(w); }
    return { kind: "neg", mode, answer: run[0], words: shuffle(words, rand) };
  }
  // After a pick: cross off what it ruled out (sweeping across), and see if it's over.
  let negRevealAt = 0; // when the last word turns green: once the last line has been struck
  const negWait = () => negRevealAt - Date.now();
  function negAfterPick(r) {
    const p = puzzles[current];
    if (!r.solved) {
      const out = negStanding(p, r).filter(w => r.guesses.some(g => modeKey(p, g, w) !== modeKey(p, g, p.answer)));
      // (a quick second pick: lines still being struck carry on)
      const gone = Date.now() - sweepAt;
      sweep = new Map([...[...(sweep || [])].map(([w, at]) => [w, at - gone]).filter(x => x[1] > -800), ...out.map((w, i) => [w, 450 + i * 55])]);
      sweepAt = Date.now();
      r.struck.push(...out);
      clearTimeout(sweepTimer);
      sweepTimer = setTimeout(() => { sweep = null; }, out.length * 55 + 1400);
      if (negStanding(p, r).length > 1) return;
      r.solved = true;
      r.solvedAt = Math.round(elapsed());
      if (allSolved()) stopClock();
    }
    // Over: the last word waits for the last line (.8s for a card to be struck, and a beat).
    negRevealAt = Math.max(Date.now() + (r.guesses.includes(p.answer) ? 0 : 450), ...(sweep ? [...sweep.values()].map(at => sweepAt + at + 950) : []));
    clearTimeout(advanceTimer);
    advanceTimer = setTimeout(nextPuzzle, negWait() + ADVANCE_MS);
  }
  const NEG_RULE = `<p>Pick words and <b>last as long as you can</b>.</p>
      <p>Every pick crosses off the words it rules out. When only <b>one word is left</b>, the grid is over. Pick the secret by accident and it's over too.</p>
      <p>So look for words that tell you as <b>little</b> as possible. More picks is better. The first grid is practice.</p>`;
  function autoCross(r) {
    const p = puzzles[current];
    if (!p || round() !== r || r.solved || (p.kind && !["big", "small", "typed"].includes(p.kind))) return;
    const out = p.words.filter(w => !r.struck.includes(w) && !r.guesses.includes(w) && r.guesses.some(g => modeKey(p, g, w) !== modeKey(p, g, p.answer)));
    if (!out.length) return;
    track("auto-cross");
    // All at once, but each card starts a moment after the one before (in
    // board order), so one continuous swoosh runs across the grid.
    const order = p.words.filter(w => out.includes(w));
    sweep = new Map(order.map((w, i) => [w, i * 55]));
    sweepAt = Date.now();
    order.forEach(w => r.struck.push(w));
    if (out.includes(selected)) selected = "";
    save();
    render();
    clearTimeout(sweepTimer);
    sweepTimer = setTimeout(() => { sweep = null; }, order.length * 55 + 1000);
  }
  // Typing: the cards still standing, and whether the typed words rule any of them out.
  const typedStanding = (p, r) => p.words.filter(w => !r.struck.includes(w) && !r.guesses.includes(w));
  const typedCanCross = (p, r) => typedStanding(p, r).some(w => r.guesses.some(g => modeKey(p, g, w) !== modeKey(p, g, p.answer)));
  // The button beside the typing boxes: "Auto cross off" (wiggling green when it would cross
  // something off), and "Solve!" once a single card is left. Only that one wins.
  function typedButton(p, r) {
    if (typedStanding(p, r).length === 1) return `<button type="button" class="dp-auto-x is-guess" data-typed-guess>Solve!</button>`;
    const ready = typedCanCross(p, r);
    return `<button type="button" class="dp-auto-x${ready ? " is-ready" : ""}" data-auto-cross${ready ? "" : " disabled"}>Auto<br>cross off</button>`;
  }
  function typedGuessLast(r) {
    const p = puzzles[current];
    if (p?.kind !== "typed" || round() !== r || r.solved) return;
    const left = typedStanding(p, r);
    if (left.length !== 1) return;
    if (left[0] !== p.answer) {
      // Wrong: one more on the score (bring cards back and try again).
      r.misses = (r.misses || 0) + 1;
      typedMsg = `Not ${left[0].toUpperCase()}. +1`;
      buzz(60);
      save();
      return render();
    }
    typedMsg = "";
    r.solved = true;
    r.solvedAt = Math.round(elapsed());
    if (p.bonus) track("bonus-solved", `${bonusScore(r)} words`);
    stopClock();
    save();
    // The win, as on the daily's grids: the word turns over in green, then the lines run across the grid.
    decided = { r, at: Date.now() };
    sweep = null;
    advanceTimer = setTimeout(nextPuzzle, ADVANCE_MS + 400); // (before drawing: without it the results come up right away)
    revealing = true;
    render();
    revealing = false;
  }
  let sweep = null, sweepTimer = 0, sweepAt = 0; // word -> delay (ms) while a swoosh runs, and when it began

  // Lucky: the winning guess was one of 3 or more words still possible, given
  // the feedback this grid shows (test site for now).
  function luckyCheck(r) {
    const p = puzzles[current];
    if (playMode !== "daily" || game !== "daily" || p.kind) return;
    // (A first-guess win counts too: the luckiest of all, 1 in every word on the grid.)
    const prior = r.guesses.slice(0, -1);
    const key = (g, w) => { const f = feedback(g, w); return p.mode === "counts" ? `${f.filter(x => x === "correct").length},${f.filter(x => x === "present").length}` : p.mode === "split" ? f.map(x => (x === "absent" ? 0 : 1)).join("") : f.join(); };
    const left = p.words.filter(w => !prior.includes(w) && prior.every(g => key(g, w) === key(g, p.answer))).length;
    if (left < 2) return;
    const word = r.guesses[r.guesses.length - 1];
    setTimeout(() => luckyFloat(word), 1050); // (once the card has turned)
    if (left < 3) return;
    track("lucky", `1 in ${left}`);
    if (store.get(LUCKY_KEY)) return;
    store.set(LUCKY_KEY, today()); // (the badge's card waits for the end screen)
    store.set(LUCKY_DUE, String(left));
    badgeButtonUpdate();
  }
  // A green "Lucky!" that floats up from the winning word.
  function luckyFloat(word) {
    const card = document.querySelector(`#dailyPickRoot .dp-word[data-word="${word}"]`);
    if (!card) return;
    const b = card.getBoundingClientRect();
    const el = document.createElement("div");
    el.className = "dp-lucky-float";
    el.textContent = "Lucky!";
    el.style.left = `${b.left + b.width / 2}px`;
    el.style.top = `${b.top}px`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }
  // Its card, once, when it's the day's pop-up.
  const luckyDue = () => Number(store.get(LUCKY_DUE)) || 0;
  function luckyPop() {
    const left = luckyDue();
    store.set(LUCKY_DUE, "0");
    popTook();
    badgeDefs();
    const el = document.createElement("div");
    el.id = "dpLucky";
    el.className = "dp-survey";
    el.innerHTML = `<div class="dp-sv-card dp-sv-ask dp-lucky-card" role="dialog" aria-label="Lucky"><span class="dp-lucky-art">${badgeSvg(LUCKY)}</span>
        <div class="dp-sv-h">Lucky!</div><p class="dp-sv-thanks">${store.get(LUCKY_KEY) === today() ? `That was a 1-in-${left} guess.` : `You made a 1-in-${left} guess.`} You earned the <b>Lucky</b> badge!</p>
        <div class="dp-sv-pick"><button type="button" class="is-on" data-lucky-ok>Nice!</button></div></div>`;
    ($("dailyPickScreen") || document.body).appendChild(el);
    el.addEventListener("click", e => { if (e.target.closest("[data-lucky-ok]") || e.target === el) { el.remove(); badgeButtonUpdate(); } });
  }

  // The first time a player beats par (counted from Dec 7): a well done and
  // an offer to share. Then the survey, if it's due.
  const UNDER_PAR_KEY = "umt.unstruck.underParShown";
  function afterResults() {
    if (DEMO || game !== "daily" || playMode !== "daily" || !over() || $("dpSurvey") || $("dpReward") || $("dpUnderPar") || $("dpPushPop") || tour || !popFree() || winnerNewsDue()) return;
    if (luckyDue()) return luckyPop();
    // A great day (under par, or in the top 20% today): the trophy and a
    // nudge to share, at most once a week, from a player's second day.
    // (Usually it already came up on the end screen.)
    if (Object.keys(loadHistory()).length >= 2 && bragDue() && bragChecked !== state.date && !state.rounds.some(r => r.lost)) { bragByRank(); return; }
    afterTrophy();
  }
  // No trophy today: from a player's second day the reminder, offered once; else the survey.
  function afterTrophy() {
    if (popFree() && !(Object.keys(loadHistory()).length >= 2 && pushPop())) surveyMaybe();
  }

  // One pop-up a day at most once the Daily's done, in this order: a special event, a new badge,
  // the trophy, the reminder, the survey. The rest wait for another day.
  const POP_KEY = "umt.unstruck.popDay";
  const popFree = () => store.get(POP_KEY) !== today() && !["dpSurvey", "dpReward", "dpUnderPar", "dpPushPop", "dpWinNews", "dpTnIntro", "dpTnNudge", "dpBonusIntro", "dpCapsNews", "dpLucky"].some(id => $(id));
  const popTook = () => store.set(POP_KEY, today());
  const BRAG_KEY = "umt.unstruck.bragLast";
  const bragDue = () => { const last = store.get(BRAG_KEY) || store.get(UNDER_PAR_KEY); return !last || dayIndex(state.date) - dayIndex(last) >= 7; };
  // All three grids beaten: the trophy, with the best thing to say about the
  // day: a top-25% place today (25+ players), under par, 10 guesses or fewer,
  // or simply all three grids.
  // On the end screen (end: its element and what to do once the trophy is
  // closed) the trophy is the first thing seen: the end screen waits, paused,
  // underneath, and plays its reveal after. Otherwise (a reload after
  // finishing) it comes after the results.
  let bragChecked = "";
  async function bragByRank(end = null) {
    bragChecked = state.date;
    const n = totalGuesses(), par = G().par, isNew = Object.keys(loadHistory()).length <= BRAG_NEW_DAYS;
    const wait = ms => new Promise(ok => setTimeout(ok, ms));
    const board = (async () => {
      await boardSubmit().catch(() => {});
      const c = boardCache.daily;
      if (c?.day === state.date && c.me) return c;
      try { return await (await fetch(`${API()}/api/board?day=${state.date}&device=${boardDevice()}`)).json(); } catch (e) { return null; }
    })();
    const place = b => { const rank = b?.me && !b.me.lost ? b.me.rank : 0, total = b?.total || 0; return rank && total >= 25 && rank / total <= 0.25 ? { rank, total } : null; };
    const busy = () => $("dpSurvey") || $("dpReward") || $("dpPushPop") || $("dpUnderPar") || tour;
    if (end) {
      end.el.classList.add("is-held");
      const words = bragWords(n, par, null, isNew);
      if (words) {
        // At once. A top-25% place, if the board answers before the words
        // show, makes them even better.
        const up = bragShow(words, end.release);
        const b = await Promise.race([board, wait(320).then(() => null)]);
        const better = place(b) && bragWords(n, par, place(b), isNew);
        if (better && up.isConnected) {
          Object.assign(words, better);
          up.querySelector(".dp-sv-h").innerHTML = words.head;
          up.querySelector(".dp-sv-thanks").innerHTML = words.sub;
        }
        return;
      }
      // Only a top-25% place could earn it: a short wait for the board.
      const b = await Promise.race([board, wait(800).then(() => null)]);
      const ranked = place(b) && bragWords(n, par, place(b), isNew);
      if (ranked && !busy()) bragShow(ranked, end.release); else end.release();
      return;
    }
    const b = await board;
    if (busy()) return;
    const words = bragWords(n, par, place(b), isNew);
    if (!popFree()) return;
    if (words) bragShow(words); else afterTrophy();
  }
  // New players (their first few days) also get it at par, or for 10 guesses or fewer.
  const BRAG_NEW_DAYS = 5;
  function bragWords(n, par, place, isNew = true) {
    const under = par - n, ask = "Think your friends can beat that?";
    if (place) {
      const top = Math.max(1, Math.ceil((place.rank / place.total) * 100));
      return { kind: "rank", head: `Top ${top}% today!`, sub: `You placed #${place.rank} of ${place.total} players${under > 0 ? `, ${under} under par` : ""}. ${ask}` };
    }
    if (under > 0) return { kind: "par", head: `${golfTerm(-under)}! ${under} under par`, sub: `Only ${n} guesses today. ${ask}` };
    if (!isNew) return null;
    if (!under) return { kind: "even", head: "Par! Right on target", sub: `All three grids in ${n} guesses. ${ask}` };
    if (n <= 10) return { kind: "ten", head: `All three in ${n} guesses!`, sub: `That's a great score. ${ask}` };
    return null; // (over par: "All solved" is for day 1's end screen only)
  }
  // The gold trophy with the star: glow, slow rays, a shine, sparkles and
  // confetti bursting out of the cup (the share pop-up, and day 1's end screen).
  function trophySvg(cls = "dp-trophy") {
    const colors = ["#f2c64d", "#ffe58a", "#4f9b5c", "#e5484d", "#5b8fd6", "#c46ad8", "#f1ece2"];
    const confetti = Array.from({ length: 22 }, (_, i) => {
      const ang = (-150 + (i * 120) / 21) * Math.PI / 180, dist = 34 + (i * 13) % 22;
      const x = Math.round(Math.cos(ang) * dist), y = Math.round(Math.sin(ang) * dist) - 6, c = colors[i % colors.length], d = 260 + (i % 2) * 380 + (i * 23) % 120;
      return i % 3
        ? `<rect class="dp-cf" x="68" y="41" width="4" height="7" rx="1" fill="${c}" style="--x:${x}px;--y:${y}px;--r:${(i * 67) % 360 + 180}deg;animation-delay:${d}ms"/>`
        : `<circle class="dp-cf" cx="70" cy="44" r="2.3" fill="${c}" style="--x:${x}px;--y:${y}px;--r:0deg;animation-delay:${d}ms"/>`;
    }).join("");
    const rays = Array.from({ length: 12 }, (_, i) => `<path d="M70 64 L${70 + 62 * Math.cos((i * 30 - 4) * Math.PI / 180)} ${64 + 62 * Math.sin((i * 30 - 4) * Math.PI / 180)} L${70 + 62 * Math.cos((i * 30 + 4) * Math.PI / 180)} ${64 + 62 * Math.sin((i * 30 + 4) * Math.PI / 180)} Z"/>`).join("");
    const spark = (x, y, s, d) => `<path class="dp-spark" d="M${x} ${y - s} Q${x} ${y} ${x + s} ${y} Q${x} ${y} ${x} ${y + s} Q${x} ${y} ${x - s} ${y} Q${x} ${y} ${x} ${y - s} Z" style="animation-delay:${d}ms"/>`;
    const cup = "M18 11 H46 V24 C46 33 40 38 32 38 C24 38 18 33 18 24 Z";
    return `<svg class="${cls}" viewBox="0 0 140 112" aria-hidden="true">
        <defs><radialGradient id="dpUpGlow"><stop offset="0" stop-color="#f2c64d" stop-opacity=".55"/><stop offset="1" stop-color="#f2c64d" stop-opacity="0"/></radialGradient>
          <linearGradient id="dpUpGold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe58a"/><stop offset=".5" stop-color="#f2c64d"/><stop offset="1" stop-color="#d99a1e"/></linearGradient>
          <clipPath id="dpUpCupClip"><path d="${cup}"/></clipPath></defs>
        <g class="dp-up-rays" fill="#f2c64d">${rays}</g>
        <circle class="dp-up-glow" cx="70" cy="62" r="50" fill="url(#dpUpGlow)"/>
        ${confetti}
        <g transform="translate(30 30) scale(1.25)"><g class="dp-trophy-cup">
          <path d="M19 15 C11 15 11 28 21 29 M45 15 C53 15 53 28 43 29" fill="none" stroke="#e0a92a" stroke-width="3.5" stroke-linecap="round"/>
          <path d="${cup}" fill="url(#dpUpGold)"/>
          <g clip-path="url(#dpUpCupClip)"><rect class="dp-up-shine" x="4" y="6" width="9" height="40" fill="#fff" opacity=".55" transform="skewX(-20)"/></g>
          <path d="M32 16 l2.6 5.3 5.8 .8 -4.2 4.1 1 5.8 -5.2 -2.7 -5.2 2.7 1 -5.8 -4.2 -4.1 5.8 -.8 Z" fill="#fff6d0"/>
          <rect x="29" y="38" width="6" height="9" fill="#e0a92a"/><rect x="21" y="47" width="22" height="6" rx="2" fill="url(#dpUpGold)"/>
        </g></g>
        <g fill="#fff3c4">${spark(30, 34, 5, 500)}${spark(110, 40, 6, 900)}${spark(24, 78, 4, 1300)}${spark(116, 82, 4.5, 700)}</g>
      </svg>`;
  }
  // The trophy: a glow, slow rays, a shine across the cup, twinkling
  // sparkles, and confetti bursting out of the cup.
  function bragShow(words, onClose) {
    store.set(BRAG_KEY, state.date);
    popTook();
    surveyMaybe(); // only notes a due survey for next time (no pile-up)
    track(`brag-shown-${words.kind}`);
    const el = document.createElement("div");
    el.id = "dpUnderPar";
    el.className = "dp-survey";
    el.innerHTML = `<div class="dp-sv-card dp-sv-ask dp-up-card" role="dialog" aria-label="Great game">
      <button type="button" class="dp-up-x" data-up="no" aria-label="Close">&#10005;</button>
      ${trophySvg()}
      <div class="dp-sv-h">${words.head}</div>
      <p class="dp-sv-thanks">${words.sub}</p>
      <button type="button" class="dp-next dp-brag dp-up-share" data-up="share">Share with a friend</button></div>`;
    let closed = false;
    const close = () => { if (closed) return; closed = true; el.remove(); onClose?.(); };
    el.addEventListener("click", event => {
      const b = event.target.closest("[data-up]");
      if (!b) { if (event.target === el) close(); return; }
      if (b.dataset.up === "share") { track(`brag-share-${words.kind}`); share(b); setTimeout(close, 1200); return; }
      close();
    });
    ($("dailyPickScreen") || document.body).appendChild(el);
    return el;
  }

  // ---- A short survey: new players after their first day, regulars after
  // their 4th. Each sees it once; answers go to the owner's admin page.
  const SURVEY_KEY = "umt.unstruck.survey";
  const SURVEY_LATER_KEY = "umt.unstruck.surveyLater";
  // What might stop them coming back (they can pick several).
  const SURVEY_WANTS = ["Make it harder", "Make it easier", "More variety", "More themes", "More community", "More competition", "Less competition", "Shorter games", "Reminders to come back", "Hints"];
  function surveyMaybe() {
    if (DEMO || game !== "daily" || playMode !== "daily" || !over() || $("dpSurvey") || $("dpReward") || tour) return;
    let seen = {};
    try { seen = JSON.parse(localStorage.getItem(SURVEY_KEY) || "{}"); } catch (e) { return; }
    const days = Object.keys(loadHistory()).length;
    // Once per player, ever: a new player who saw it on day 1 isn't asked again on day 4.
    if (seen.new || seen.regular || seen.survival) return; // one survey per player, ever (any kind)
    let kind = days === 1 ? "new" : days >= 4 ? "regular" : "";
    // Put off on an earlier day (under-par pop-up): ask now, on a later day.
    let later = null;
    try { later = JSON.parse(store.get(SURVEY_LATER_KEY) || "null"); } catch (e) { /* ignore */ }
    if (later) { if (later.date === state.date) return; kind = later.kind || kind; }
    if (!kind) return;
    // They saw the trophy pop-up today: don't pile a survey on top; ask next time.
    if (store.get(BRAG_KEY) === state.date || store.get(UNDER_PAR_KEY) === state.date) { store.set(SURVEY_LATER_KEY, JSON.stringify({ kind, date: state.date })); return; }
    try { localStorage.removeItem(SURVEY_LATER_KEY); } catch (e) { /* ignore */ }
    seen[kind] = today();
    try { localStorage.setItem(SURVEY_KEY, JSON.stringify(seen)); } catch (e) { return; }
    surveyPop(kind);
  }
  // Once per player, after a finished Survival run; and once more for the new Survival (one life, from
  // Dec 28), also for those who answered about the old one. Its answers are saved apart ("survival2").
  const SURVIVAL_NEW = "2026-12-28";
  function surveySurvival() {
    if (DEMO || !survival() || !over() || !popFree()) return;
    let seen = {};
    try { seen = JSON.parse(localStorage.getItem(SURVEY_KEY) || "{}"); } catch (e) { return; }
    const kind = state.date >= SURVIVAL_NEW ? "survival2" : "survival";
    if (seen[kind] || (kind === "survival2" && seen.survival >= SURVIVAL_NEW)) return;
    seen[kind] = today();
    try { localStorage.setItem(SURVEY_KEY, JSON.stringify(seen)); } catch (e) { return; }
    surveyPop(kind);
  }
  // First one tap: did you enjoy it? (a smiling or a frowning face). Then:
  // ok to answer a few questions? A no just says thanks.
  const FACE = mood => `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28" fill="${mood === "yes" ? "#f4c64a" : "#9aa4b2"}"/><circle cx="23" cy="27" r="3.6" fill="#2b2925"/><circle cx="41" cy="27" r="3.6" fill="#2b2925"/>${mood === "yes" ? `<path d="M20 38 Q32 50 44 38" stroke="#2b2925" stroke-width="4" fill="none" stroke-linecap="round"/>` : `<path d="M21 46 Q32 36 43 46" stroke="#2b2925" stroke-width="4" fill="none" stroke-linecap="round"/>`}</svg>`;
  function surveyPop(kind) {
    popTook();
    track(`survey-shown-${kind}`);
    const el = document.createElement("div");
    el.id = "dpSurvey";
    el.className = "dp-survey";
    surveyCloses(el, kind);
    if (!kind.startsWith("survival")) {
      el.innerHTML = `<div class="dp-sv-card dp-sv-ask" role="dialog" aria-label="Quick question">${SV_X}
        <div class="dp-sv-h">Did you enjoy playing Unstruck?</div>
        <div class="dp-sv-faces"><button type="button" data-face="yes" aria-label="Yes">${FACE("yes")}<span>Yes</span></button><button type="button" data-face="no" aria-label="No">${FACE("no")}<span>Not really</span></button></div></div>`;
      el.addEventListener("click", function pickFace(event) {
        const f = event.target.closest("[data-face]");
        if (!f) return;
        el.removeEventListener("click", pickFace);
        track(`survey-enjoy${f.dataset.face}-${kind}`);
        if (f.dataset.face === "no") surveyWhy(el, kind);
        else surveyAsk(el, kind, f.dataset.face);
      });
      ($("dailyPickScreen") || document.body).appendChild(el);
      return;
    }
    ($("dailyPickScreen") || document.body).appendChild(el);
    surveyAsk(el, kind, "");
  }
  // The X and a tap outside close it, whatever step it's on.
  const SV_X = `<button type="button" class="dp-up-x" data-sv-x aria-label="Close">&#10005;</button>`;
  const surveyCloses = (el, kind) => el.addEventListener("click", event => {
    if (event.target === el || event.target.closest("[data-sv-x]")) { track(`survey-decline-${kind}`); el.remove(); }
  });
  // One tap (most players skip a longer survey): will they be back? Sent at
  // once, and that's it; the full questions are a link, for those who want.
  const SURVEY_TAP = {
    new: ["Will you play again tomorrow?", [["yes", "Yes"], ["maybe", "Maybe"], ["no", "No"]]],
    regular: ["Will you keep playing?", [["yes", "Every day"], ["maybe", "Sometimes"], ["no", "Probably not"]]],
    survival: ["Did you enjoy Survival?", [["yes", "Yes"], ["maybe", "It was OK"], ["no", "Not really"]]],
    survival2: ["Did you enjoy the new Survival?", [["yes", "Yes"], ["maybe", "It was OK"], ["no", "Not really"]]]
  };
  function surveyAsk(el, kind, enjoyed) {
    const [q, opts] = SURVEY_TAP[kind] || SURVEY_TAP.regular;
    el.innerHTML = `<div class="dp-sv-card dp-sv-ask" role="dialog" aria-label="Quick question">${SV_X}
      <div class="dp-sv-h">${q}</div>
      <div class="dp-sv-pick dp-sv-tap">${opts.map(([v, l]) => `<button type="button" data-tap="${v}">${l}</button>`).join("")}</div>
      <button type="button" class="dp-link dp-sv-later" data-tap-more>More questions (1 min)</button></div>`;
    el.addEventListener("click", event => {
      if (event.target.closest("[data-tap-more]")) { track(`survey-accept-${kind}`); el.remove(); return surveyForm(kind, enjoyed, ""); }
      const b = event.target.closest("[data-tap]");
      if (!b) return;
      track(`survey-tap${b.dataset.tap}-${kind}`);
      boardPost("survey", { device: boardDevice(), kind, answers: { ...(enjoyed ? { enjoyed } : {}), next: b.dataset.tap } }).catch(() => {});
      el.remove();
    });
  }
  // "Not really": a gentle why (free text), and that's it.
  function surveyWhy(el, kind) {
    el.innerHTML = `<div class="dp-sv-card dp-sv-ask" role="dialog" aria-label="Quick question">${SV_X}
      <div class="dp-sv-h">Sorry to hear that</div>
      <label class="dp-sv-q"><span class="dp-sv-label" style="text-align:center">Would you mind telling me why you didn't enjoy the game?</span><textarea data-why rows="3" maxlength="500" placeholder="Optional"></textarea></label>
      <div class="dp-sv-pick"><button type="button" class="is-on" data-why-go>Send</button></div></div>`;
    el.addEventListener("click", event => {
      if (!event.target.closest("[data-why-go]")) return;
      const why = (el.querySelector("[data-why]")?.value || "").trim();
      boardPost("survey", { device: boardDevice(), kind, answers: { enjoyed: "no", ...(why ? { whynot: why } : {}) } }).catch(() => {});
      track(`survey-${why ? "why" : "whyskip"}-${kind}`);
      el.remove();
    });
  }
  function surveyForm(kind, enjoyed, next, whynot) {
    const a = { want: [], ...(enjoyed ? { enjoyed } : {}), ...(next ? { next } : {}), ...(whynot ? { whynot } : {}) };
    const scale = (key, q, lo, hi) => `<div class="dp-sv-q"><div class="dp-sv-label">${q}</div><div class="dp-sv-scale" data-key="${key}">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-v="${n}">${n}</button>`).join("")}</div>${lo ? `<div class="dp-sv-ends"><span>${lo}</span><span>${hi}</span></div>` : ""}</div>`;
    const text = (key, q, cls = "") => `<label class="dp-sv-q ${cls}"><span class="dp-sv-label">${q}</span><textarea data-key="${key}" rows="2" maxlength="500" placeholder="Optional"></textarea></label>`;
    const pick = (key, q, opts) => `<div class="dp-sv-q"><div class="dp-sv-label">${q}</div><div class="dp-sv-pick" data-key="${key}">${opts.map(([v, l]) => `<button type="button" data-v="${v}">${l}</button>`).join("")}</div></div>`;
    const chips = `<div class="dp-sv-q"><div class="dp-sv-label"><span class="dp-sv-wantq">${kind === "new" ? "What would bring you back more?" : "What would make it better?"}</span> <span class="dp-sv-any">pick any</span></div><div class="dp-sv-chips">${SURVEY_WANTS.map(w => `<button type="button" data-want="${w}">${w}</button>`).join("")}</div></div>`;
    // Taps first (1 to 5), then reasons to pick and one optional box.
    const steps = kind === "new" ? [
      `${scale("fun", "Did you enjoy the game?", "Not really", "Loved it")}${scale("clear", "Was it easy to understand?", "Confusing", "Very clear")}${scale("hard", "How hard was it?", "Too easy", "Too hard")}${enjoyed === "no" ? "" : `${scale("again", "Will you come back?", "Unlikely", "Definitely")}${text("whyno", "Main reason?", "is-if-noback")}`}`,
      `${chips}${text("wish", "What do you wish it did?")}`
    ] : [
      `${pick("times", "How often have you played Unstruck?", [["1-3", "1 to 3 times"], ["4-10", "4 to 10 times"], ["10+", "More than 10"]])}${scale("fun", "How much are you enjoying it?", "Not much", "A lot")}${scale("hard", "How hard is it?", "Too easy", "Too hard")}${enjoyed === "no" ? "" : `${scale("again", "Will you keep playing?", "Unlikely", "Every day")}${text("whyno", "Main reason?", "is-if-noback")}`}`,
      `<div class="dp-sv-sub">Rate each grid, 1 to 5</div>${scale("g1", "Grid 1 · Wordle colors")}${scale("g2", "Grid 2 · split colors")}${scale("g3", "Grid 3 · counts only")}`,
      `${chips}${text("wish", "Explain more")}`
    ];
    // After a Survival run: one question and room for ideas.
    if (kind.startsWith("survival")) steps.splice(0, steps.length, `${scale("fun", "Did you enjoy Survival?", "Not really", "Loved it")}${text("wish", "Ideas to make it better?")}`);
    const el = document.createElement("div");
    el.id = "dpSurvey";
    el.className = "dp-survey";
    surveyCloses(el, kind);
    el.innerHTML = `<div class="dp-sv-card" role="dialog" aria-label="Quick survey">${SV_X}
      <div class="dp-sv-h">${kind === "new" ? "How was your first day?" : kind.startsWith("survival") ? "How was Survival?" : "Quick check-in"}</div>
      ${steps.map((h, i) => `<div class="dp-sv-step" data-step="${i}"${i ? " hidden" : ""}>${h}</div>`).join("")}
      <div class="dp-sv-foot"><button type="button" class="dp-link" data-sv="back">Not now</button><span class="dp-sv-dots">${steps.map((_, i) => `<i class="${i ? "" : "is-on"}"></i>`).join("")}</span><button type="button" class="dp-next" data-sv="next">Next</button></div>
    </div>`;
    let step = 0;
    const sync = () => {
      el.querySelectorAll(".dp-sv-step").forEach(x => { x.hidden = +x.dataset.step !== step; });
      el.querySelectorAll(".dp-sv-dots i").forEach((d, i) => d.classList.toggle("is-on", i === step));
      el.querySelector('[data-sv="back"]').textContent = step ? "Back" : "Not now";
      el.querySelector('[data-sv="next"]').textContent = step === steps.length - 1 ? "Send" : "Next";
      // Coming back for sure (5): the reasons question becomes "anything to change?".
      const wq = el.querySelector(".dp-sv-wantq");
      if (wq) wq.textContent = a.again === 5 ? "Is there anything you'd like to change?" : kind === "new" ? "What would bring you back more?" : "What would make it better?";
      // Won't come back (1 or 2): ask for the main reason.
      el.querySelector(".is-if-noback")?.toggleAttribute("hidden", !(a.again && a.again <= 2));
    };
    const send = () => {
      el.querySelectorAll("textarea[data-key]").forEach(t => { if (t.value.trim()) a[t.dataset.key] = t.value.trim(); });
      if (!a.want.length) delete a.want;
      // Sent with nothing filled in: count it as "Not now", don't save it.
      if (!Object.keys(a).length) { track(`survey-skip-${kind}`); return el.remove(); }
      boardPost("survey", { device: boardDevice(), kind, answers: a }).catch(() => {});
      track(`survey-sent-${kind}`);
      el.remove();
    };
    el.addEventListener("click", event => {
      const t = event.target;
      const sc = t.closest(".dp-sv-scale button, .dp-sv-pick button");
      if (sc) {
        const box = sc.parentElement;
        box.querySelectorAll("button").forEach(b => b.classList.toggle("is-on", b === sc));
        a[box.dataset.key] = /^\d$/.test(sc.dataset.v) ? +sc.dataset.v : sc.dataset.v;
        return sync();
      }
      const chip = t.closest("[data-want]");
      if (chip) { chip.classList.toggle("is-on"); a.want = [...el.querySelectorAll("[data-want].is-on")].map(c => c.dataset.want); return; }
      const nav = t.closest("[data-sv]");
      if (nav?.dataset.sv === "next") { if (step === steps.length - 1) return send(); step++; el.querySelector(".dp-sv-card").scrollTop = 0; return sync(); }
      if (nav?.dataset.sv === "back") { if (!step) { track(`survey-skip-${kind}`); return el.remove(); } step--; return sync(); }
    });
    ($("dailyPickScreen") || document.body).appendChild(el);
    sync();
  }

  // After the first day's tour: a thank-you and the first badge, a coin to
  // tap that spins around to show it.
  const REWARD_KEY = "umt.unstruck.firstReward";
  function rewardPop() {
    if (store.get(REWARD_KEY) || $("dpReward")) return;
    store.set(REWARD_KEY, "1");
    popTook();
    badgeDefs();
    track("reward-shown");
    const el = document.createElement("div");
    el.id = "dpReward";
    el.className = "dp-reward";
    el.innerHTML = `<div class="dp-reward-card" role="dialog" aria-label="Your reward">
      <div class="dp-reward-h">Thanks for playing today!</div>
      <p class="dp-reward-sub">Here's your reward.</p>
      <button type="button" class="dp-reward-coin" data-reward-coin aria-label="Claim your badge">
        <span class="dp-coin"><span class="dp-coin-face is-back"><svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#e0a91c"/><circle cx="32" cy="32" r="24" fill="#f4c64a" stroke="#b8860b" stroke-width="2"/><text x="32" y="42" text-anchor="middle" font-size="28" font-weight="900" fill="#8a5a00" font-family="system-ui, sans-serif">?</text></svg></span>
        <span class="dp-coin-face is-front">${badgeSvg(1)}</span></span>
      </button>
      <small class="dp-reward-tap">Tap to claim</small>
      <div class="dp-reward-after" hidden><b>First Star</b><p>Keep playing to earn more.<br>Tomorrow: <b>Liftoff</b>, a 2-day streak.</p>
        <button type="button" class="dp-next" data-reward-close>Nice!</button></div></div>`;
    el.addEventListener("click", event => {
      if (event.target.closest("[data-reward-coin]") && !el.classList.contains("is-spun")) {
        el.classList.add("is-spun");
        buzz([10, 40, 18]);
        track("reward-claimed");
        setTimeout(() => { el.querySelector(".dp-reward-tap").hidden = true; el.querySelector(".dp-reward-after").hidden = false; }, 1300);
        return;
      }
      if (event.target.closest("[data-reward-close]") || (event.target === el && el.classList.contains("is-spun"))) { el.remove(); badgeButtonUpdate(); setTimeout(tourLater.length ? tourLaterStart : afterResults, 700); }
    });
    ($("dailyPickScreen") || document.body).appendChild(el);
  }

  // Overall | Leaderboard | Details, for the results and the stats preview.
  function statsTabs(stats, diff) {
    if (summaryView === "board" && !(boardOn() && game === "daily" && !boardDay1())) summaryView = "overall";
    const stat = (value, label) => `<div class="dp-stat"><b>${value}</b><span>${label}</span></div>`;
    return `<div class="dp-views" role="tablist">
        <button type="button" class="dp-view${summaryView === "overall" ? " is-on" : ""}" data-view="overall" role="tab">Overall</button>
        ${boardOn() && game === "daily" ? (boardDay1() ? `<button type="button" class="dp-view dp-view-board is-locked" disabled>Leaderboard<small>tomorrow</small></button>`
          : `<button type="button" class="dp-view dp-view-board${summaryView === "board" ? " is-on" : ""}" data-view="board" role="tab">Leaderboard</button>`) : ""}
        <button type="button" class="dp-view${summaryView === "details" ? " is-on" : ""}" data-view="details" role="tab">Averages</button>
      </div>
      <div class="dp-panes">
      <div class="dp-pane" data-pane="details"${summaryView === "details" ? "" : " aria-hidden=\"true\""}>${detailsTable()}</div>
      ${boardOn() && game === "daily" && !boardDay1() ? `<div class="dp-pane dp-pane-board" data-pane="board"${summaryView === "board" ? "" : " aria-hidden=\"true\""}></div>` : ""}
      <div class="dp-pane" data-pane="overall"${summaryView === "overall" ? "" : " aria-hidden=\"true\""}><div class="dp-stats${stats.best > stats.current ? "" : " is-four"}">
        ${stat(stats.played, "Played")}
        ${stat(stats.current, "Streak")}
        ${stats.best > stats.current ? stat(stats.best, "Best streak") : ""}
        ${stat(stats.average ? stats.average.toFixed(1) : "–", "Average")}
        ${stat(stats.bestScore || "–", "Best score")}
      </div>
      ${boardOn() && game === "daily" && boardDay1() ? `<div class="dp-day-avg" id="dpDayAvg">The leaderboard opens tomorrow.</div>` : ""}
      ${stats.played >= 4 || game !== "daily" ? distributionChart(diff) : ""}</div>
      </div>`;
  }
  // (Was: a player's first finished day had no leaderboard yet. Since Dec 10
  // everyone sees it from day 1.)
  // (Tutorial 4's easy first day: its scores can't be compared, so the leaderboard opens the day after.)
  const boardDay1 = () => game === "daily" && !!state?.easy;
  async function dayAvgLoad() {
    const el = $("dpDayAvg");
    if (!el) return;
    try {
      const res = await (await fetch(`${API()}/api/board?day=${state.date}&device=${boardDevice()}`)).json();
      if (res.avg?.n >= 3) el.innerHTML = `Today's average: <b>${res.avg.total.toFixed(1)}</b> guesses from ${res.avg.n} players.<br>The leaderboard opens tomorrow.`;
    } catch (e) { /* keep the plain line */ }
  }

  // The score's verdict. A player's first three Dailies don't get "Over par"
  // in orange: they're still learning, and par comes from regulars. Under
  // or at par they get the golf term, cheered.
  function verdictHtml(diff) {
    const games = game === "daily" ? Object.keys(loadHistory()).length : 99;
    const par = G().par;
    const detail = `<span>${diff === 0 ? `(even with par ${par})` : `(${relToPar(diff)} vs par ${par})`}</span>`;
    if (games <= 3 && diff > 0) {
      const lost = state.rounds.filter(r => r.lost).length;
      return `<div class="dp-score-verdict ${firstSolved(diff) ? "is-good" : "is-over"}">${lost ? `${state.rounds.length - lost} of ${state.rounds.length} grids solved` : `All ${state.rounds.length} grids solved!`}</div>
        <div class="dp-score-learn">Par is ${par}. It gets easier once the clues click.</div>`;
    }
    if (games <= 3) return `<div class="dp-score-verdict ${diff ? "is-good" : "is-par"}">${golfTerm(diff)}${games === 1 ? " on your first day!" : "!"} ${detail}</div>`;
    return `<div class="dp-score-verdict ${diff < 0 ? "is-good" : diff ? "is-over" : "is-par"}">${golfTerm(diff)} ${detail}</div>`;
  }

  // ---- Daily reminder: a phone notification each morning ------------------------
  // Web Push (worker/push.js): Android browsers, and iPhones from a Home
  // Screen icon (iOS 16.4+). Never on days the player has already played.
  // (Email reminders are no longer offered; those already signed up still get them.)
  const REMIND_ON = true;
  const PUSH_ON = true;
  const PUSH_KEY = "umt.unstruck.push";
  // The offer: "no" (hid it; Settings still has it), "asked" (the pop-up was
  // answered), "steps" (saw the iPhone steps: asked again from the icon).
  const PUSH_ASK_KEY = "umt.unstruck.pushAsk";
  // Came from a reminder (its link carries ref=push, or ref=reminder from an email)?
  const REF_VIA = (() => { try { const r = new URLSearchParams(location.search).get("ref"); return r === "reminder" ? "email" : r === "push" ? "push" : ""; } catch (e) { return ""; } })();
  // ---- The Unstruck app (Android / iPhone): the same game inside an app, with
  // its own daily reminder scheduled on the phone (no browser settings involved).
  const IN_APP = (() => { try { return !!window.Capacitor?.isNativePlatform?.(); } catch (e) { return false; } })();
  if (IN_APP) document.documentElement.classList.add("dp-in-app"); // (room for the notch and the bottom bar)
  const APP_REMIND_KEY = "umt.unstruck.appRemind"; // { on, hour, minute }
  const appRemind = () => { try { return JSON.parse(store.get(APP_REMIND_KEY)) || null; } catch (e) { return null; } };
  const appNotes = () => window.Capacitor?.Plugins?.LocalNotifications;
  // The next two weeks of reminders (not today once today's Daily is done, or its time has passed).
  async function appRemindSchedule() {
    const N = appNotes(), r = appRemind();
    if (!IN_APP || !N) return;
    try {
      const ids = Array.from({ length: 14 }, (_, i) => ({ id: 100 + i }));
      await N.cancel({ notifications: ids });
      if (!r?.on) return;
      const playedToday = (() => { try { return !!(JSON.parse(localStorage.getItem(HISTORY_KEY)) || {})[today()]; } catch (e) { return false; } })();
      const list = [];
      for (let i = 0; i < 14; i++) {
        const at = new Date(); at.setDate(at.getDate() + i); at.setHours(r.hour ?? 9, r.minute ?? 0, 0, 0);
        if (at <= new Date() || (i === 0 && playedToday)) continue;
        const day = addDays(today(), i);
        list.push({ id: 100 + i, title: `Unstruck #${puzzleNumber(day)} is ready`, body: "Three new grids. Keep your streak going!", schedule: { at, allowWhileIdle: true }, smallIcon: "ic_stat_unstruck" });
      }
      if (list.length) await N.schedule({ notifications: list });
    } catch (e) { /* plugin missing or not allowed: nothing to do */ }
  }
  async function appRemindOn(say) {
    const N = appNotes();
    if (!N) return say("Reminders need the latest version of the app.");
    try {
      const perm = await N.requestPermissions();
      if (perm.display !== "granted") { track("app-remind-denied"); return say(`Notifications are off for Unstruck. Turn them on in your phone's Settings, then Apps, then Unstruck${isIOS() ? ", then Notifications" : ""}.`); }
      store.set(APP_REMIND_KEY, JSON.stringify({ on: true, hour: 9, minute: 0 }));
      await appRemindSchedule();
      track("app-remind-on");
      say("You're set! A reminder comes each morning at 9.");
      setTimeout(() => $("dpRemind")?.remove(), 2200);
    } catch (e) { say("Couldn't turn them on. Try again in a moment."); }
  }
  // First time in the app, with games on the website: the code from Settings brings them over.
  // (On the welcome card, or under the game where there's none.)
  function appBringLine() {
    if (Object.keys(loadHistory()).length || $("dpAppBring")) return;
    const card = document.querySelector(".dp-welcome-card"), under = document.querySelector("#dailyPickScreen .dp-card");
    const line = `<button type="button" class="dp-link dp-app-bring" id="dpAppBring">Played before? Bring your streak</button>`;
    if (card) card.insertAdjacentHTML("beforeend", line);
    else if (under) under.insertAdjacentHTML("afterend", line);
    $("dpAppBring")?.addEventListener("click", event => {
      event.stopPropagation();
      card?.closest(".dp-welcome")?.remove();
      $("dpAppBring")?.remove();
      openSettings();
      const box = $("dpOtherDevices");
      if (!box) return;
      box.open = true;
      box.scrollIntoView({ block: "center" });
      xferMsg("On the website, open Settings, then Other devices, and tap Get a code. Enter it here.");
    });
  }
  if (IN_APP) setTimeout(appBringLine, 1500);
  if (IN_APP) { setTimeout(appRemindSchedule, 1500); document.addEventListener("visibilitychange", () => { if (!document.hidden) appRemindSchedule(); }); }
  // On the website: the apps' store links (empty until they're published; the offer only shows with one).
  const APP_LINKS = { android: "", ios: "" };
  const appLink = () => (IN_APP ? "" : isIOS() ? APP_LINKS.ios : isAndroid() ? APP_LINKS.android : "");
  const pushCan = () => { try { return PUSH_ON && !DEMO && !IN_APP && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && (!isIOS() || IN_HOME_APP); } catch (e) { return false; } };
  const pushIsOn = () => store.get(PUSH_KEY) === "on";
  // An iPhone in Safari: notifications come from the Home Screen icon, so the steps to get it.
  const pushIosSteps = () => PUSH_ON && !DEMO && isIOS() && !IN_HOME_APP && standalonePage() && !inAppBrowser();
  const pushOffer = () => !pushIsOn() && (pushCan() || pushIosSteps());
  const iosSteps = () => `<ol class="dp-push-steps"><li>Tap <b>Share</b> ${SHARE_GLYPH}${shareSpot().where}</li><li>Tap <b>Add to Home Screen</b></li><li>Open Unstruck from the new icon (your streak comes with it)</li><li>Tap <b>Turn on notifications</b> there</li></ol>`;
  // For the admin Notifications table: yes (notifications on), email, or no
  // (hid it, not interested, or the phone's "Don't Allow"), by phone and by
  // new (first day) or regular player.
  const ntTrack = ans => track(`nt-${ans}-${isIOS() ? "iphone" : isAndroid() ? "android" : "other"}-${Object.keys(loadHistory()).length <= 1 ? "new" : "regular"}`);
  const PUSH_BLURB = "A notification on this phone each day when the new puzzle is ready.";
  // Where this phone's notifications for Unstruck are switched on or off.
  const allowSteps = () => isIOS() ? "iPhone Settings, then Notifications, then Unstruck, then Allow Notifications."
    : IN_HOME_APP ? "your phone's Settings, then Apps, then Unstruck, then Notifications."
    : isAndroid() ? "tap the icon at the left of the address bar, then Permissions, then turn on Notifications."
    : "your browser's site settings for playunstruck.com.";
  // Turned on but nothing shows: the phone's own switch for the app (the browser, or the Home Screen icon's app).
  const notSeenSteps = () => isIOS() ? "Check iPhone Settings, then Notifications, then Unstruck."
    : isAndroid() ? `Check that notifications are on for ${IN_HOME_APP ? "Unstruck" : "Chrome (or your browser)"}: your phone's Settings, then Apps, then ${IN_HOME_APP ? "Unstruck" : "Chrome"}, then Notifications.`
    : "Check that your computer allows notifications from your browser.";
  // Right after turning them on: did the sample show up? If not, where this
  // phone blocks them, and another one (through the server: the whole way)
  // to check. close: inside a pop-up (it closes after a yes).
  const SEEN_Q = `We just sent you a sample notification. <b>Did you see it?</b><br><small>(It may be at the top of the screen: swipe down to check.)</small>`;
  const seenFix = () => (isIOS() ? "Your iPhone may be holding it back. Open iPhone Settings, then Notifications, then Unstruck, and turn on Allow Notifications."
    : isAndroid() ? `Your phone may be blocking notifications from ${IN_HOME_APP ? "Unstruck" : "Chrome"}. Open your phone's Settings, then Apps, then ${IN_HOME_APP ? "Unstruck" : "Chrome (or your browser)"}, then Notifications, and turn them on.`
    : "Your computer may be blocking them. Check its notification settings for your browser.") + " Also check that Do Not Disturb is off.";
  function pushSeenAsk(box, close) {
    if (!box) return;
    track("push-seen-ask");
    const ask = (q, n) => {
      box.innerHTML = `<p class="dp-push-seen-q">${q}</p><div class="dp-sv-pick dp-push-seen-btns"><button type="button" class="is-on" data-seen="yes">Yes</button><button type="button" data-seen="no${n}">No</button></div>`;
    };
    ask(SEEN_Q, 1);
    box.addEventListener("click", async event => {
      const b = event.target.closest("[data-seen]")?.dataset.seen;
      if (!b) return;
      event.stopPropagation();
      if (b === "yes") {
        track("push-seen-yes");
        box.innerHTML = `<p class="dp-push-seen-q"><b>Great!</b> The real one comes each day when the new puzzle is ready.</p>`;
        if (close) setTimeout(close, 1800);
        return;
      }
      if (b === "no1" || b === "no2") {
        track(`push-seen-${b}`);
        box.innerHTML = `<p class="dp-push-seen-q">${b === "no2" ? "<b>Still nothing.</b> " : ""}${seenFix()}</p>
          <div class="dp-sv-pick dp-push-seen-btns">${b === "no1" ? `<button type="button" class="is-on" data-seen="again">Send another</button>` : ""}${close ? `<button type="button" data-seen="close">Close</button>` : ""}</div>
          <p class="dp-push-seen-q dp-remind-msg" aria-live="polite"></p>`;
        return;
      }
      if (b === "close") return close?.();
      if (b === "again") {
        const msg = t => { const m = box.querySelector(".dp-remind-msg"); if (m) m.textContent = t; };
        msg("Sending…");
        const res = await pushTestSend();
        if (res.error) return msg(res.error);
        ask("Sent another one. <b>Did you see it this time?</b>", 2);
      }
    });
  }
  // One notification right now, through the server (the whole way, like the daily one).
  async function pushTestSend() {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) return { error: "Turn on notifications first." };
      let res = await boardPost("push/test", { device: boardDevice(), endpoint: sub.endpoint });
      // The push service had dropped it: a new one (no prompt), then the test again.
      if (res.gone && (await pushRegister(reg)).ok) res = await boardPost("push/test", { device: boardDevice(), endpoint: (await reg.pushManager.getSubscription()).endpoint });
      return res;
    } catch (e) { return { error: "Couldn't send it. Try again in a bit." }; }
  }
  // Or an email instead (worker/reminders.js): a confirmation email first,
  // then one short email a morning. "sent" (waiting on that link) or "on".
  const REMIND_KEY = "umt.unstruck.remind";
  const emailIsOn = () => ["sent", "on"].includes(store.get(REMIND_KEY));
  const EMAIL_FORM = `<form class="dp-xfer-row dp-remind-form"><input class="dp-acct-in" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="Your email" aria-label="Email"><button type="submit" class="dp-next dp-xfer-btn">Remind me</button></form>`;
  const EMAIL_BLURB = "We only use your email for this reminder, nothing else.";
  // On the results it's one row; its steps open after a tap.
  function remindRow() {
    const card = remindCard();
    return card && `<details class="dp-remind-row" id="dpRemindRow"><summary><span>Reminder</span><b>Turn on</b></summary>${card}</details>`;
  }
  function remindCard() {
    if (!REMIND_ON || DEMO || game !== "daily" || playMode !== "daily" || !over()) return "";
    // In the app: its own reminder, one tap.
    if (IN_APP) {
      if (appRemind()?.on || store.get(PUSH_ASK_KEY) === "no") return "";
      track("app-remind-shown");
      return `<div class="dp-remind" id="dpRemind">
      <div class="dp-remind-top"><div class="dp-remind-h">Want a daily reminder?</div><button type="button" class="dp-link dp-remind-no" data-remind-no>Not interested</button></div>
      <p>A notification each morning at 9 when the new puzzle is ready. Skipped on days you've already played.</p>
      <div class="dp-xfer-row"><button type="button" class="dp-next dp-xfer-btn dp-push-big" data-app-remind>Turn on reminders</button></div>
      <p class="dp-remind-msg" id="dpRemindMsg" aria-live="polite"></p></div>`;
    }
    // On the website, with the app out for this phone: the app is the easy way to get reminders.
    if (appLink() && !pushIsOn() && store.get(PUSH_ASK_KEY) !== "no") {
      track("app-offer-shown");
      return `<div class="dp-remind" id="dpRemind">
      <div class="dp-remind-top"><div class="dp-remind-h">Get the Unstruck app</div><button type="button" class="dp-link dp-remind-no" data-remind-no>Not now</button></div>
      <p>Daily reminders that just work, with no browser settings. Your streak comes with you. You can always keep playing here too.</p>
      <div class="dp-xfer-row"><a class="dp-next dp-xfer-btn dp-push-big" href="${appLink()}" target="_blank" rel="noopener" data-app-get>Get the app</a></div></div>`;
    }
    if (pushIsOn() || emailIsOn() || store.get(PUSH_ASK_KEY) === "no") return "";
    track("remind-shown");
    const emailBtn = `<button type="button" class="dp-next dp-xfer-btn dp-remind-email" data-remind-email>Email reminder</button>`;
    return `<div class="dp-remind" id="dpRemind">
      <div class="dp-remind-top"><div class="dp-remind-h">Want a daily reminder?</div><button type="button" class="dp-link dp-remind-no" data-remind-no>Not interested</button></div>
      ${!pushOffer() ? `<p>${EMAIL_BLURB}</p>${EMAIL_FORM}`
        : `${pushCan() && pushDenied() ? `<p>${pushBlocked()}</p><div class="dp-xfer-row">${emailBtn}</div>` : pushCan() ? `<div class="dp-xfer-row"><button type="button" class="dp-next dp-xfer-btn dp-push-big" data-push-on>Turn on notifications</button>${emailBtn}</div>`
        : `<p>${EMAIL_BLURB}</p>${EMAIL_FORM}<details class="dp-remind-more"><summary>Or a notification instead (from the Home Screen icon)</summary>${iosSteps()}</details>`}`}
      <p class="dp-remind-msg" id="dpRemindMsg" aria-live="polite"></p>
    </div>`;
  }
  async function pushEnable(say) {
    say(`Tap Allow when your ${isIOS() ? "iPhone" : "phone"} asks.`);
    try {
      const before = Notification.permission, asked = Date.now();
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        // Answered at once, without the phone ever asking: on iPhone that's a
        // Home Screen icon added before Unstruck could send notifications.
        if (isIOS() && before !== "denied" && Date.now() - asked < 700) { track("push-noprompt"); return say("Your iPhone didn't ask. Delete the Unstruck icon from your Home Screen, add it again from Safari (Share, then Add to Home Screen), open it from the new icon and tap Turn on notifications again."); }
        // Closed without an answer (or Chrome only showed its small bell): not a no.
        if (perm === "default") { track("push-dismissed"); return say(isAndroid() && !IN_HOME_APP ? "Didn't see a question? Tap Turn on notifications again and choose Allow. If Chrome shows a small bell in the address bar instead, tap it, then Allow." : "Tap Turn on notifications again and choose Allow."); }
        track("push-denied"); ntTrack("no"); return say(pushBlocked());
      }
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
      await navigator.serviceWorker.ready;
      const res = await pushRegister(reg);
      if (res.error) return say(res.error);
      store.set(PUSH_KEY, "on");
      store.set(PUSH_SYNC_KEY, pushStamp());
      store.set(PUSH_ASK_KEY, "asked");
      // A sample right away: what it looks like, and proof it works on this phone.
      reg.showNotification("Notifications are on", { body: "You'll get one like this each day when the new puzzle is ready.", icon: "/icon-192.png", badge: "/badge-96.png", tag: "unstruck-daily" }).catch(() => {});
      track("push-on");
      ntTrack("yes");
      return true;
    } catch (e) { say("Couldn't turn on notifications here. Try again in a bit."); }
    return false;
  }
  const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; } }; // "": New York
  // This phone's subscription to the server, with this browser's device id and
  // time zone. If the push service had dropped it (the server marked it gone),
  // a new one: no prompt, notifications are allowed already.
  async function pushRegister(reg) {
    const fresh = async () => {
      const { key } = await (await fetch(`${API()}/api/push/key`)).json();
      return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)) });
    };
    let sub = (await reg.pushManager.getSubscription()) || await fresh();
    const post = () => boardPost("push", { device: boardDevice(), endpoint: sub.endpoint, tz: localTz() });
    let res = await post();
    if (res.gone) { await sub.unsubscribe().catch(() => {}); sub = await fresh(); res = await post(); track("push-renew"); }
    return res;
  }
  // Notifications on: once a day (and whenever the device id or the time zone
  // changes: a transfer code, a trip) the page checks in, so the server has
  // this phone's current subscription and knows its games are this device's
  // (a reminder is skipped on days already played). Turned off in the phone's
  // settings: the page shows them as off.
  const PUSH_SYNC_KEY = "umt.unstruck.pushSync";
  // This browser's own notifications: never carried to another one.
  const PER_BROWSER = /^umt\.unstruck\.push(Sync)?$/;
  const pushStamp = () => `${today()} ${boardDevice()} ${localTz()}`;
  async function pushSync() {
    if (!pushIsOn() || !pushCan() || store.get(PUSH_SYNC_KEY) === pushStamp()) return;
    try {
      if (Notification.permission !== "granted") { localStorage.removeItem(PUSH_KEY); track("push-lost"); return; }
      const reg = (await navigator.serviceWorker.getRegistration("/")) || await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
      await navigator.serviceWorker.ready;
      const res = await pushRegister(reg);
      if (res.ok) store.set(PUSH_SYNC_KEY, pushStamp());
    } catch (e) { /* next time */ }
  }
  async function pushDisable() {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) { boardPost("push/stop", { device: boardDevice(), endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    } catch (e) { /* gone already */ }
    try { localStorage.removeItem(PUSH_KEY); } catch (e) { /* storage blocked */ }
    track("push-off");
  }

  // The same in Settings (Daily reminder).
  function remindSettings() {
    const box = $("dpRemindSet");
    if (!box) return;
    const intro = `<p class="dp-setting-note">${PUSH_BLURB}</p>`;
    if (pushIsOn()) box.innerHTML = `${intro}<p class="dp-setting-note dp-push-row">Notifications are on. <button type="button" class="dp-link" data-push-off>Turn off</button> · <button type="button" class="dp-link" data-push-test>Send a test notification</button></p><p class="dp-setting-note">Not seeing them? ${notSeenSteps()}</p><p class="dp-setting-note dp-remind-msg" aria-live="polite"></p>`;
    else if (pushCan() && pushDenied()) box.innerHTML = `${intro}<p class="dp-setting-note">Notifications are off for Unstruck. To allow them: ${allowSteps()}</p>`;
    else if (pushCan()) box.innerHTML = `${intro}<div class="dp-xfer-row"><button type="button" class="dp-next dp-xfer-btn dp-push-big" data-push-on>Turn on notifications</button></div><p class="dp-setting-note dp-remind-msg" aria-live="polite"></p>`;
    else if (pushIosSteps()) box.innerHTML = `${intro}<p class="dp-setting-note">On iPhone, they come from the Home Screen icon:</p>${iosSteps()}`;
    else box.innerHTML = `${intro}<p class="dp-setting-note">${pushWhyNot()}</p>`;
    // iPhone: getting notifications can mean adding the Home Screen icon again,
    // and a deleted icon takes its saved games with it: the transfer code first.
    if (isIOS()) box.insertAdjacentHTML("beforeend", `<p class="dp-setting-note dp-push-row">Deleting or re-adding the Home Screen icon? First make a code under <button type="button" class="dp-link" data-goto-devices>Other devices</button> (below) to carry your streak and stats over.</p>`);
    const st = store.get(REMIND_KEY);
    box.insertAdjacentHTML("beforeend", st === "sent" ? `<p class="dp-setting-note dp-push-row">Email reminder: check your inbox for the link that turns it on.</p>`
      : st === "on" ? `<p class="dp-setting-note dp-push-row">You're getting the email reminder. Each email has a link to stop them.</p>`
      : `<p class="dp-setting-note dp-push-row">Or <button type="button" class="dp-link" data-remind-email>get an email reminder instead</button></p>`);
    if (!box.querySelector(".dp-remind-msg")) box.insertAdjacentHTML("beforeend", `<p class="dp-setting-note dp-remind-msg" aria-live="polite"></p>`);
  }
  // "Email reminder": the email box shows up in its place.
  function remindEmailOpen(btn) {
    const box = btn.closest(".dp-remind, #dpRemindSet");
    if (!box || box.querySelector(".dp-remind-form")) return;
    track("remind-email-open");
    // After its row (Settings' line, or the card's buttons), then the button goes.
    const row = btn.closest(".dp-push-row, .dp-xfer-row") || btn;
    row.insertAdjacentHTML("afterend", box.id === "dpRemindSet" ? `<p class="dp-setting-note">${EMAIL_BLURB}</p>${EMAIL_FORM}` : `<p>${EMAIL_BLURB}</p>${EMAIL_FORM}`);
    btn.remove();
    if (row !== btn && !row.querySelector("button")) row.remove();
    box.querySelector(".dp-remind-form input")?.focus();
  }
  async function remindSubmit(event) {
    event.preventDefault();
    const form = event.target;
    const box = form.closest(".dp-remind, #dpRemindSet");
    const email = (form.querySelector('input[type="email"]')?.value || "").trim();
    const msg = t => { const m = box?.querySelector(".dp-remind-msg"); if (m) m.textContent = t; };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return msg("That doesn't look like an email address.");
    msg("Sending…");
    let tz = "";
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { /* the server picks New York */ }
    try {
      const res = await boardPost("remind", { device: boardDevice(), email, tz });
      if (res.error) return msg(res.error);
      store.set(REMIND_KEY, res.already ? "on" : "sent");
      track("remind-signup");
      ntTrack("email");
      if (box?.id === "dpRemindSet") { remindSettings(); return; }
      if (box?.id === "dpEndRemind") { box.innerHTML = res.already ? "You're already getting reminders. See you tomorrow!" : "<b>Almost there!</b> We sent you an email: tap the link in it to turn reminders on."; }
      const card = $("dpRemind");
      if (card) card.outerHTML = res.already ? `<div class="dp-remind is-done">You're already getting reminders. See you tomorrow!</div>` : `<div class="dp-remind is-done"><b>Almost there!</b> We sent you an email: tap the link in it to turn on your reminder.</div>`;
    } catch (e) { msg("Couldn't reach the server. Try again in a bit."); }
  }
  // Said no to the phone's prompt (it won't ask again): where to undo it.
  const pushBlocked = () => `No problem! If you change your mind: ${allowSteps()}`;
  const pushDenied = () => { try { return Notification.permission === "denied"; } catch (e) { return false; } };
  // Why this browser can't get the notification.
  function pushWhyNot() {
    if (isIOS() && !IN_HOME_APP) return "On iPhone, open playunstruck.com in Safari and add it to your Home Screen (Share, then Add to Home Screen). Then turn them on from that icon.";
    if (isIOS()) return "Notifications need iOS 16.4 or newer.";
    return "This browser can't show notifications.";
  }

  // Returning players (day 2 on), once: a pop-up that offers the notification.
  // Android (and an iPhone's Home Screen icon): one button, then the phone's
  // own Allow prompt. iPhone in Safari: the steps, with an arrow at Share.
  function pushPop() {
    const ask = store.get(PUSH_ASK_KEY);
    if (!pushOffer() || pushDenied() || ask === "no" || ask === "asked" || (ask === "steps" && !pushCan())) return false;
    popTook();
    const can = pushCan();
    store.set(PUSH_ASK_KEY, can ? "asked" : "steps");
    track(`pushpop-shown-${can ? "button" : "steps"}`);
    const el = document.createElement("div");
    el.id = "dpPushPop";
    el.className = "dp-survey";
    const bell = `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    el.innerHTML = `<div class="dp-sv-card dp-sv-ask dp-push-pop" role="dialog" aria-label="Daily reminder">
      <div class="dp-push-bell">${bell}</div>
      <div class="dp-sv-h">Never miss a day</div>
      <p class="dp-sv-thanks">${PUSH_BLURB}</p>
      ${can ? "" : `<p class="dp-sv-thanks">On iPhone, they come from the Home Screen icon:</p>${iosSteps()}`}
      <p class="dp-sv-thanks dp-remind-msg" aria-live="polite"></p>
      <div class="dp-sv-pick">${can ? `<button type="button" data-pp="no">Hide</button><button type="button" class="is-on" data-pp="on">Turn on</button>`
        : `<button type="button" data-pp="no">Hide</button><button type="button" class="is-on" data-pp="ok">Got it</button>`}</div></div>`;
    const spot = can ? null : shareSpot();
    const close = () => { el.remove(); $("dpPushArrow")?.remove(); };
    el.addEventListener("click", async event => {
      const b = event.target.closest("[data-pp]");
      if (!b) return;
      const how = b.dataset.pp;
      if (how === "no") { store.set(PUSH_ASK_KEY, "no"); track("pushpop-hide"); ntTrack("no"); $("dpRemind")?.remove(); return close(); }
      if (how === "ok") { track("pushpop-gotit"); return close(); }
      const say = t => { const m = el.querySelector(".dp-remind-msg"); if (m) m.textContent = t; };
      b.disabled = true;
      if (await pushEnable(say)) {
        track("pushpop-on");
        $("dpRemind")?.remove();
        el.querySelector(".dp-sv-card").innerHTML = `<div class="dp-push-bell">${bell}</div><div class="dp-sv-h">You're all set!</div><div class="dp-push-seen"></div>`;
        pushSeenAsk(el.querySelector(".dp-push-seen"), close);
      } else if (pushDenied()) el.querySelector(".dp-sv-pick").innerHTML = `<button type="button" class="is-on" data-pp="ok">OK</button>`;
      else b.disabled = false; // not answered, or a hiccup: they can tap Turn on again
    });
    ($("dailyPickScreen") || document.body).appendChild(el);
    if (spot?.arrow) {
      const a = document.createElement("div");
      a.id = "dpPushArrow";
      a.className = `dp-tour-arrow is-${spot.arrow} is-over-pop`;
      a.innerHTML = `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path d="M12 4v15M5.5 12.5 12 19l6.5-6.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      $("dailyPickScreen").appendChild(a);
    }
    return true;
  }

  // ---- The end screen (test site): right after grid 3, the day at a glance --------
  // The golf term spelled in tiles (green under par, yellow at par, gray over),
  // the total in a ring, each grid's guesses and time; it animates in.
  const END_SCREEN_ON = true;
  const END_TOUR_KEY = "umt.unstruck.endTour";
  // A short cheer above the golf term, by how the day went.
  function endCheer(diff, lostGrids) {
    if (lostGrids) return lostGrids >= state.rounds.length ? "Tough one today" : `${state.rounds.length - lostGrids} of ${state.rounds.length} solved`;
    return diff <= -3 ? "Incredible!" : diff === -2 ? "Impressive!" : diff === -1 ? "Great job!" : diff === 0 ? "Nicely done!"
      : diff === 1 ? "Not bad!" : diff === 2 ? "Tough one!" : "Phew!";
  }
  // The end screen's weekly event button (when there's one this week, not played yet).
  function endWeekly(t0) {
    if (rookie() || tourneyNow() || eventPaused()) return "";
    let done = null;
    try { done = (JSON.parse(localStorage.getItem(GAMES.speed.historyKey)) || {})[GAMES.speed.period()]; } catch (e) { /* none */ }
    if (done) return "";
    // (The same row as on the results: "Weekly event: Climb  Rules  Play".)
    return `<div class="dp-evt dp-end-evt es-rise" style="animation-delay:${t0 + 1200}ms"><div class="dp-evt-row"><span class="dp-evt-k">Weekly event:</span><span class="dp-evt-v">${weekName()}<button type="button" class="dp-evt-go" data-end="weekly">Play</button></span></div></div>`;
  }
  // A player's first day, over par, every grid solved: that's what counts, not the par.
  const firstSolved = diff => game === "daily" && diff > 0 && !state.rounds.some(r => r.lost) && Object.keys(loadHistory()).length <= 1;
  // When the next puzzle comes (midnight in New York), in the player's own time: "midnight", "6 AM", "10:30 AM".
  function nextPuzzleAt() {
    const at = new Date(Math.round((Date.now() + msUntilNextDay()) / 60000) * 60000), min = at.getMinutes();
    return !at.getHours() && !min ? "midnight" : at.toLocaleTimeString("en-US", { hour: "numeric", ...(min ? { minute: "2-digit" } : {}) });
  }
  // A player's first two finished days: the end screen is all they get. Their results page, with the
  // stats and the leaderboard, comes with the third.
  const earlyDays = () => Object.keys(loadHistory()).length < 3;
  // How to find the game again: in an app's browser (Reddit) the address, to copy; else the Home Screen.
  function wayBack(at) {
    if (DEMO || IN_HOME_APP || !standalonePage() || IN_APP) return "";
    const app = inAppBrowser() || fromAd() || !(isIOS() || isAndroid());
    return `<div class="dp-end-back es-rise" style="animation-delay:${at}ms">${app ? `<span>Find it again: <b>playunstruck.com</b></span><button type="button" data-end="copy">Copy link</button>`
      : `<span>Find it again: tap ${isIOS() ? SHARE_GLYPH : "<b>&#8942;</b>"}, then <b>Add to Home ${isIOS() ? "Screen" : "screen"}</b></span>`}</div>`;
  }
  async function copyLink(button) {
    const text = `${location.origin}/`;
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const box = document.createElement("textarea"); // (no clipboard permission, as in some apps' browsers)
      box.value = text;
      box.readOnly = true;
      box.style.cssText = "position:fixed;top:0;opacity:0";
      document.body.appendChild(box);
      box.select();
      box.setSelectionRange(0, text.length);
      try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
      box.remove();
    }
    button.textContent = ok ? "Copied!" : "Couldn't copy";
    setTimeout(() => { if (button.isConnected) button.textContent = "Copy link"; }, 2500);
  }
  function endScreen() {
    const par = G().par, total = totalGuesses(), diff = total - par, first = firstSolved(diff);
    const term = first ? "ALL SOLVED" : golfTerm(diff).toUpperCase();
    const tone = diff < 0 || first ? "var(--dp-hit)" : diff === 0 ? "var(--dp-near)" : "var(--dp-miss)";
    const words = term.split(" ");
    const longest = Math.max(...words.map(w => w.length));
    const room = Math.min(346, window.innerWidth - 44);
    const size = Math.min(38, Math.floor((room - (longest - 1) * 6) / longest)); // (smaller tiles: the buttons stay in view)
    let k = 0;
    const tiles = words.map(w => `<div class="dp-end-row">${[...w].map(ch => `<span class="dp-end-tile es-tile${diff === 0 ? " is-par" : ""}" style="animation-delay:${150 + 90 * k++}ms;width:${size}px;height:${Math.round(size * 1.13)}px;font-size:${Math.round(size * .56)}px;background:${tone}">${ch}</span>`).join("")}</div>`).join("");
    const t0 = 150 + 90 * k + 250;
    const lost = state.rounds.map((r, i) => (r.lost ? i + 1 : 0)).filter(Boolean);
    const sub = first ? "All 3 grids on your first day" : `${diff < 0 ? `${-diff} under par ${par}` : diff === 0 ? `Even with par ${par}` : `${diff} over par ${par}`}${lost.length ? (lost.length === state.rounds.length ? " · every grid ran out of guesses" : ` · grid${lost.length > 1 ? "s" : ""} ${lost.join(" and ")} ran out of guesses`) : ""}`;
    const C = 2 * Math.PI * 66, drawn = Math.round(C * (diff <= 0 || first ? 1 : Math.max(.25, par / total)));
    // The three grids, and a bonus grid 4 (the surprise one, or Friday's) as a fourth box once played.
    let fri = null;
    try { fri = (JSON.parse(store.get(GAMES.sunday.historyKey) || "{}"))[state.date] || null; } catch (e) { /* none */ }
    const bz = bonusResult(state.date) || (fri ? { kind: fridaySpecial(state.date)?.kind || "", n: fri.score } : null);
    const cards = state.rounds.map((r, i) => `<div class="dp-end-card es-rise${r.lost ? " is-lost" : ""}" style="animation-delay:${t0 + 800 + 120 * i}ms">
        <span class="dp-end-cname">${gridLabel(i).toUpperCase()}</span><b>${gridScore(r)}</b></div>`).join("")
      + (bz ? `<div class="dp-end-card is-bonus es-rise" style="animation-delay:${t0 + 1160}ms"><span class="dp-end-cname">${bz.special ? "SPECIAL" : "BONUS"}</span><b>${bz.n}</b></div>` : "");
    // Tomorrow, and the reminder: on a player's first two days right under their score, later at the bottom.
    // Those days also say how to find the game again, and leave out the stats and the leaderboard.
    const early = earlyDays(), newKind = kindsMet() < 3;
    const ask = REMIND_ON && !IN_APP && !pushIsOn() && !emailIsOn() && store.get(PUSH_ASK_KEY) !== "no", ready = state.date !== today();
    const remind = ask || newKind ? `<div class="dp-remind dp-end-remind${early ? " is-first" : ""} es-rise" id="dpEndRemind" style="animation-delay:${early ? t0 + 500 : t0 + 1300}ms"><div class="dp-remind-h">${ready ? "Today's puzzle is ready!" : newKind ? "Tomorrow: a new type of grid!" : "Tomorrow: 3 new secret words"}</div>
      <p class="dp-remind-next">${ready ? "" : `Ready at ${nextPuzzleAt()}. `}${ask ? "<b>Want a reminder?</b>" : ""}</p>${ask ? `${EMAIL_FORM}<p class="dp-remind-fine">${EMAIL_BLURB}</p><p class="dp-remind-msg" aria-live="polite"></p>` : ""}</div>` : "";
    const late = early ? 700 : 1400; // (the first days' buttons come in with the score)
    const el = document.createElement("div");
    el.id = "dpEnd";
    el.className = `dp-end${early ? " is-early" : ""}`;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", `${first ? "All 3 grids solved" : golfTerm(diff)}: ${total} guesses`);
    el.innerHTML = `<div class="dp-end-in">
      <div class="dp-end-head"><span><b>UNSTRUCK</b> #${G().number(state.date)}</span><span>${new Date(`${state.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })}</span></div>
      ${Object.keys(loadHistory()).length === 1 && !lost.length ? `<div class="dp-end-trophy">${trophySvg("dp-trophy dp-trophy-end")}</div>` : ""}
      <div class="dp-end-cheer es-rise" style="animation-delay:40ms">${first ? "Nicely done!" : endCheer(diff, lost.length)} <span class="dp-end-streak">· ${computeStats().current}-day streak</span></div>
      <div class="dp-end-tiles">${tiles}</div>
      <div class="dp-end-sub es-rise" style="animation-delay:${t0}ms">${sub}</div>
      <div class="dp-end-ring"><svg viewBox="0 0 150 150" aria-hidden="true"><circle cx="75" cy="75" r="66" class="dp-end-track"></circle>
        <circle cx="75" cy="75" r="66" class="es-ring" style="stroke:${tone};stroke-dasharray:${drawn} ${Math.round(C)};--len:${drawn}px;animation-delay:${t0 + 100}ms" transform="rotate(-90 75 75)"></circle></svg>
        <div><b class="es-pop" style="animation-delay:${t0 + 500}ms">${total}</b><span>guesses</span></div></div>
      <div class="dp-end-cards${bz ? " is-four" : ""}">${cards}</div>
      <div id="dpEndTn"></div>
      ${early ? remind + wayBack(t0 + 600) : ""}
      ${(early && newKind ? "" : tomorrowTease()).replace('class="dp-next-theme"', `class="dp-next-theme es-rise" style="animation-delay:${t0 + 1200}ms"`)}
      <div class="dp-end-btns es-rise" style="animation-delay:${t0 + late}ms"><button type="button" class="dp-next dp-brag" data-end="share">${SHARE_LABEL}</button>${early ? "" : `<div class="dp-end-pair"><button type="button" class="dp-next dp-end-close" data-end="close">Stats &amp; leaderboard</button>${pastDays().length ? `<button type="button" class="dp-next dp-end-close" data-end="past">Past games</button>` : ""}</div>`}</div>
      ${endWeekly(t0)}
      ${early && pastDays().length ? `<div class="dp-end-btns is-past es-rise" style="animation-delay:${t0 + late + 100}ms"><button type="button" class="dp-next dp-end-close" data-end="past">Play past games</button></div>` : ""}
      ${early ? "" : remind}
    </div>`;
    el.addEventListener("submit", event => { if (event.target.classList?.contains("dp-remind-form")) { track("end-remind-submit"); remindSubmit(event); } });
    el.addEventListener("click", event => {
      // The weekly Rules: the end screen steps aside while the card is up, and comes back after.
      if (event.target.closest("[data-week-rules]")) {
        el.hidden = true;
        $("dailyPickScreen")?.classList.remove("has-end");
        const back = new MutationObserver(() => { if ($("dpRule")?.hidden) { back.disconnect(); if (el.isConnected) { el.hidden = false; $("dailyPickScreen")?.classList.add("has-end"); } } });
        setTimeout(() => $("dpRule") && back.observe($("dpRule"), { attributes: true, attributeFilter: ["hidden"] }), 0);
        return; // (the game screen's own handler opens the rules)
      }
      const b = event.target.closest("[data-end]");
      if (!b) return;
      if (b.dataset.end === "share") { track("end-share"); share(b); return; }
      if (b.dataset.end === "copy") { track("remind-copy"); copyLink(b); return; }
      // The first days: the list of past games comes over the end screen, which is back when it's closed.
      if (b.dataset.end === "past" && early) {
        track("end-past");
        openPast();
        el.hidden = true;
        const back = new MutationObserver(() => { if ($("dpChoose")?.hidden) { back.disconnect(); if (el.isConnected) el.hidden = false; } });
        back.observe($("dpChoose"), { attributes: true, attributeFilter: ["hidden"] });
        return;
      }
      if (b.dataset.end === "weekly") {
        track("end-weekly");
        el.remove();
        $("dailyPickScreen")?.classList.remove("has-end");
        return open("speed");
      }
      if (b.dataset.end === "tourney") {
        track("end-tourney");
        el.remove();
        $("dailyPickScreen")?.classList.remove("has-end");
        return openTourney(speedWeek(today()), "matches");
      }
      if (tour?.onEnd) { tour = null; ["dpTourDim", "dpTourSay", "dpTourHand", "dpTourPointer"].forEach(id => $(id)?.remove()); }
      el.remove();
      $("dailyPickScreen")?.classList.remove("has-end");
      if (b.dataset.end === "past") { track("end-past"); return openPast(); } // (over the results)
      if (game === "daily" && playMode === "daily" && !DEMO) setTimeout(maybeWinnerNews, 900); // (held while the end screen was up)
      maybeStartTour();
      if (!tour) setTimeout(afterResults, 900);
    });
    // The results stay hidden underneath (no flash of them while this comes up).
    $("dailyPickScreen")?.classList.add("has-end");
    // Tournament week: a button to the matches, for a player still in it with matches to play.
    if (tourneyNow()) tourneyFetch(speedWeek(today())).then(d => {
      const left = d?.on && d.status === "in" && !d.final ? d.matches.filter(m => m.score == null && !m.off).length : 0;
      const slot = $("dpEndTn");
      if (!slot || !left) return;
      slot.innerHTML = `<button type="button" class="dp-tn-cardbtn dp-end-tn es-rise" data-end="tourney"><span class="dp-tn-cardart">${TN_MINI}</span>
        <span class="dp-tn-cardtxt"><small>This week</small><b>Tournament #${d.number}</b><span>${left} ${left === 1 ? "match" : "matches"} to play</span></span><span class="dp-tn-cardgo">Play</span></button>`;
      track("end-tourney-shown");
    });
    ($("dailyPickScreen") || document.body).appendChild(el);
    track("end-shown");
    // From a player's second day: the daily reminder pop-up, on the end screen
    // once it's had a few seconds to be seen (only if they haven't seen it yet).
    const badge = !early && luckyDue() && popFree() && !winnerNewsDue();
    if (badge) setTimeout(() => { if ($("dpEnd") && !tour && popFree()) luckyPop(); }, t0 + 1900);
    const afterIn = () => { if (Object.keys(loadHistory()).length >= 2) setTimeout(() => { if ($("dpEnd") && !tour && popFree() && !winnerNewsDue()) pushPop(); }, t0 + 4500); };
    // A great day (day 2 on): the trophy first, before the score; the end
    // screen waits underneath and plays once it's closed.
    if (!badge && Object.keys(loadHistory()).length >= 2 && bragDue() && !state.rounds.some(r => r.lost) && !tour && popFree() && !winnerNewsDue()) {
      let released = false;
      bragByRank({ el, release: () => { if (released) return; released = true; el.classList.remove("is-held"); afterIn(); } });
    } else afterIn();
    // A player's first day: two quick bubbles here once it has played in.
    if (false && Object.keys(loadHistory()).length === 1 && !store.get(END_TOUR_KEY)) { // (off: no bubbles on the end screen)
      store.set(END_TOUR_KEY, "1");
      setTimeout(() => {
        if (!$("dpEnd") || tour) return;
        tour = { i: 0, onEnd: true, steps: [
          { target: '[data-end="share"]', near: "above", text: "<b>Here you can share</b> your score with friends." },
          { target: '[data-end="close"]', near: "above", text: "<b>Here you can see your results:</b> your stats, streak and the leaderboard. Tap it!", tap: true, tapSel: '[data-end="close"]' }
        ] };
        tourShow();
      }, t0 + 1900);
    }
  }

    function renderSummary(root) {
    $("dailyPickScreen")?.classList.add("is-results");
    if (game === "daily" && playMode === "daily" && !DEMO) setTimeout(maybeWinnerNews, 1800);
    if (playMode === "practice") return renderPracticeSummary(root);
    if (game === "speed") return renderSpeedSummary(root);
    if (game === "match") return renderMatchSummary(root);
    if (game === "archive") return renderArchiveSummary(root);
    if (game === "bonus") return renderBonusSummary(root);
    // Just finished (not a reload of a finished day): the end screen first.
    const justDone = END_SCREEN_ON && game === "daily" && playMode === "daily" && !DEMO && !loadHistory()[state.date];
    recordDay();
    setTitle(0);
    // A player's first day: practice on past days is a real button under Share.
    // (Test site: new players get the same "Play past games" link as everyone; the reminder sign-up takes this spot.)
    const practiceUp = !REMIND_ON && game === "daily" && !DEMO && pastDays().length > 0 && boardDay1();
    const stats = computeStats();
    const stat = (value, label) => `<div class="dp-stat"><b>${value}</b><span>${label}</span></div>`;
    const diff = totalGuesses() - G().par;
    const gridName = gridLabel;
    // Today's guesses lead: the total, big, then each grid as its own card.
    const grids = state.rounds.map((r, i) => {
      const n = r.guesses.length;
      const t = gridTimes()[i];
      const time = t != null ? `<span class="dp-grid-time">${CLOCK_ICON}${formatTime(t)}</span>` : "";
      if (r.lost) return `<div class="dp-grid-score is-lost"><span class="dp-grid-name">${gridName(i)}</span>
        <b>✗</b><span class="dp-grid-unit">lost (+${gridScore(r)})</span>${time}</div>`;
      return `<div class="dp-grid-score"><span class="dp-grid-name">${gridName(i)}</span>
        <b>${n}</b><span class="dp-grid-unit">${n === 1 && !ELIM_KINDS.includes(puzzles[i].kind) ? "Hole in one!" : n === 1 ? "guess" : "guesses"}</span>${time}</div>`;
    }).join("");
    // The score and Share come first, so sharing never needs a scroll.
    const themes = dayThemes_();
    root.innerHTML = `<div class="dp-summary">

      <div class="dp-score">
        <div class="dp-score-main">
          <div><div class="dp-score-num">${totalGuesses()}</div><div class="dp-score-label">${G().scoreLabel}</div></div>
          ${timerOff() ? "" : `<div><div class="dp-score-num dp-score-time">${formatTime(elapsed())}</div><div class="dp-score-label">time</div></div>`}
        </div>
        ${verdictHtml(diff)}
      </div>
      ${END_SCREEN_ON && game === "daily" ? "" : `<div class="dp-grid-scores">${grids}</div>`}
      <div class="dp-brag-row"><button type="button" class="dp-next dp-brag" id="dpBrag">${SHARE_LABEL}</button>${game === "daily" && EXPERIMENTAL_BUTTON && (WEEKLY_ENABLED || SPEED_ENABLED) ? `<button type="button" class="dp-next dp-side-btn" id="dpExperimental">Experimental</button>` : ""}</div>
      ${practiceUp ? `<button type="button" class="dp-practice-btn" id="dpPast" data-past><b>Practice</b><span>Play the last ${pastDays().length} ${pastDays().length === 1 ? "day" : "days"}, no guess limits</span></button>` : ""}
${statsTabs(stats, diff)}
      ${bonusResultsLine()}
${game === "daily" ? `<div id="dpBonusSlot">${eventsCard()}</div>` : ""}
      ${remindRow()}
      <div class="dp-countdown">${G().nextLabel} <b id="dpCountdown">${formatCountdown(G().next())}</b></div>
      ${accountsOn() && game === "daily" && !acct.user ? `<div class="dp-acct-nudge">Keep your streak on any device: <button type="button" class="dp-link" data-acct-open>make a free account</button></div>` : ""}
      ${homeHint()}
      ${game === "daily" ? "" : `<button type="button" class="dp-link" data-game="daily">Play today's Daily →</button>`}
      ${game === "daily" ? `<div class="dp-link-row">${DEMO ? `<button type="button" class="dp-link dp-past-link" data-demo-new>New game →</button>` : pastDays().length && !practiceUp ? `<button type="button" class="dp-link dp-past-link" id="dpPast" data-past>Play past games</button>` : ""}<button type="button" class="dp-link dp-past-link" data-bug>Report a bug</button></div>` : ""}
      ${TEST_SITE ? `<div class="dp-link-row">${LAB_PAGE ? `<button type="button" class="dp-link" data-lab-open>Test lab</button>` : ""}${game === "daily" ? `<button type="button" class="dp-link" data-test-survey="new">Test: new-player survey</button><button type="button" class="dp-link" data-test-survey="regular">Test: regular survey</button>` : ""}</div>
      <div class="dp-link-row dp-test-onb">Test as a new player: <button type="button" class="dp-link" data-test-onb="live">Live now</button><button type="button" class="dp-link" data-test-onb="card">A card</button><button type="button" class="dp-link" data-test-onb="tips">B tips</button><button type="button" class="dp-link" data-test-onb="new">C new</button>${testBackup() ? `<button type="button" class="dp-link" data-test-restore>Restore my data</button>` : ""}</div>` : ""}
      <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${game === "daily" ? CONTACT_NOBUG : CONTACT_HTML}</div></div>`;
    clearInterval(countdownTimer);
    countdownTimer = setInterval(tickCountdown, 1000);
    if (game === "daily") dayAvgLoad();
    // Test site: the surprise bonus grid 4 comes first (once a day), then the end screen.
    if (justDone && bonusDue()) setTimeout(bonusIntro, 350);
    else if (justDone || (endAfterBonus && game === "daily") || (END_SCREEN_ON && game === "daily" && playMode === "daily" && !DEMO && earlyDays() && !$("dpEnd"))) { endAfterBonus = false; endScreen(); } // the tour and pop-ups wait until it's closed
    else if (game === "daily" && !simpleFirst()) { maybeStartTour(); if (!tour) setTimeout(afterResults, 1800); } // (the simple start's first day: no tour, no pop-ups)
    if (game === "daily" && playMode === "daily") setMoveHash(); else clearMoveHash();
    // Finished before the leaderboard existed (or offline then): send it now.
    if (game === "daily" && playMode === "daily") boardSubmit();
    if (summaryView === "board" && document.querySelector('#dailyPickRoot [data-pane="board"]')) { boardRender(); boardLoad(); }
  }

  // From the start screen: your stats and today's leaderboard before playing,
  // with Play where Share would be. The clock doesn't run meanwhile.
  let statsPreview = false;
  function renderStatsPreview(root) {
    $("dailyPickScreen")?.classList.add("is-results");
    setTitle(0);
    const stats = computeStats();
    root.innerHTML = `<div class="dp-summary dp-preview">
      <div class="dp-preview-lead">Today's Unstruck <b>#${G().number(state.date)}</b> is waiting.</div>
      <div class="dp-brag-row"><button type="button" class="dp-next dp-brag" id="dpPreviewPlay" data-preview-play>Play</button></div>
      ${statsTabs(stats, NaN)}
      <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${CONTACT_HTML}</div></div>`;
    if (summaryView === "board" && document.querySelector('#dailyPickRoot [data-pane="board"]')) { boardRender(); boardLoad(); }
  }
  function openStatsPreview() {
    track("splash-stats");
    $("dpStart").hidden = true;
    $("dailyPickScreen").classList.remove("is-splash");
    splashFrame().style.minHeight = "";
    statsPreview = true;
    stopClock();
    render();
  }
  function closeStatsPreview() {
    statsPreview = false;
    $("dailyPickScreen")?.classList.remove("is-results");
    render();
    setTitle(current + 1);
    flapIn();
    beginPlay();
  }

  // Speed's results: how many grids, then each grid as a square.
  function recordSpeed() {
    const history = loadHistory();
    if (history[state.date]) return;
    history[state.date] = { score: weekScore(), guesses: totalGuesses(), left: Math.round(speedLeft()), grids: state.rounds.map(r => (r.solved ? r.guesses.length : null)) };
    track("finished", `${weekScore()} grids`);
    try { localStorage.setItem(G().historyKey, JSON.stringify(history)); } catch (e) { /* private mode */ }
  }

  function renderSpeedSummary(root) {
    recordSpeed();
    setTitle(0);
    if (climb() || negative()) return renderClimbSummary(root);
    const solved = weekScore();
    const stats = computeStats();
    const days = Object.values(loadHistory());
    const best = days.length ? Math.max(...days.map(d => d.score)) : 0;
    const stat = (value, label) => `<div class="dp-stat"><b>${value}</b><span>${label}</span></div>`;
    const surv = survival(), all = surv ? SURVIVAL_GRIDS : SPEED_GRIDS;
    const verdict = surv ? (solved === all ? `You survived all ${all}!` : livesLeft() <= 0 ? `${survLives() === 1 ? "Run over!" : "Out of lives!"} <span>(${solved} survived)</span>` : `Run complete! <span>(${solved} of ${all} survived)</span>`)
      : solved === SPEED_GRIDS ? `All ${SPEED_GRIDS}! <span>(${formatTime(speedLeft())} to spare)</span>` : `Time's up! <span>(${solved} of ${SPEED_GRIDS} grids)</span>`;
    const shown = surv ? state.rounds.filter(r => r.solved) : state.rounds;
    const cells = shown.map((r, i) => `<span class="dp-speed-cell${r.solved && !r.lost ? " is-solved" : r.lost ? " is-out" : ""}">${r.solved && !r.lost ? r.guesses.length : r.lost ? "✗" : ""}<small>${i + 1}</small></span>`).join("");
    root.innerHTML = `<div class="dp-summary">
      <div class="dp-score">
        <div class="dp-score-main">
          <div><div class="dp-score-num">${solved}</div><div class="dp-score-label">${surv ? "grids survived" : "grids solved"}</div></div>
          <div><div class="dp-score-num dp-score-time">${totalGuesses()}</div><div class="dp-score-label">guesses</div></div>
        </div>
        <div class="dp-score-verdict ${solved === SPEED_GRIDS ? "is-good" : "is-over"}">${verdict}</div>
      </div>
      <div class="dp-speed-cells">${cells}</div>
      <div class="dp-speed-note">The number in each solved grid is how many guesses it took.</div>
      <div class="dp-brag-row"><button type="button" class="dp-next dp-brag" id="dpBrag">${SHARE_LABEL}</button></div>
      <div class="dp-stats is-four">
        ${stat(stats.played, "Played")}
        ${stat(stats.current, "Streak")}
        ${stat(best, "Best")}
        ${stat(stats.average ? stats.average.toFixed(1) : "–", "Average")}
      </div>
      ${boardOn() ? `<div class="dp-pane dp-pane-board dp-speed-board" data-pane="board"></div>` : ""}
      <div class="dp-countdown">${G().nextLabel} <b id="dpCountdown">${formatCountdown(G().next())}</b></div>
      <button type="button" class="dp-link" data-game="daily">Back to today's Daily →</button>
      ${TEST_SITE ? `<button type="button" class="dp-link" data-test-reset>Test site: reset this week's run</button>` : ""}
      <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${CONTACT_HTML}</div></div>`;
    clearInterval(countdownTimer);
    countdownTimer = setInterval(tickCountdown, 1000);
    if (boardOn()) { boardRender(); boardLoad(); }
    if (survival()) setTimeout(surveySurvival, 1500);
  }

  // Climb's results: total guesses, and each grid's (by its size).
  function renderClimbSummary(root) {
    const neg = negative(), n = totalGuesses();
    const cells = state.rounds.map((r, i) => `<span class="dp-speed-cell${i ? " is-solved" : ""}">${r.guesses.length}<small>${neg ? i || "Practice" : CLIMB_SIZES[i]}</small></span>`).join("");
    root.innerHTML = `<div class="dp-summary">
      <div class="dp-score">
        <div class="dp-score-main is-one">
          <div><div class="dp-score-num">${n}</div><div class="dp-score-label">${neg ? (n === 1 ? "pick" : "picks") : "guesses"}</div></div>
        </div>
        <div class="dp-score-verdict is-good">${neg ? `You lasted ${n} ${n === 1 ? "pick" : "picks"}!` : `You climbed all ${CLIMB_SIZES.length}!`}</div>
      </div>
      <div class="dp-speed-cells">${cells}</div>
      <div class="dp-speed-note">${neg ? "Picks in each grid: more is better. Practice doesn't count." : "Guesses for each grid. The small number is its size in words. The 2-word warm-up doesn't count."}</div>
      <div class="dp-brag-row"><button type="button" class="dp-next dp-brag" id="dpBrag">${SHARE_LABEL}</button></div>
      ${boardOn() ? `<div class="dp-pane dp-pane-board dp-speed-board" data-pane="board"></div>` : ""}
      <div class="dp-countdown">${G().nextLabel} <b id="dpCountdown">${formatCountdown(G().next())}</b></div>
      <button type="button" class="dp-link" data-game="daily">Back to today's Daily →</button>
      ${TEST_SITE ? `<button type="button" class="dp-link" data-test-reset>Test site: reset this week's run</button>` : ""}
      <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${CONTACT_HTML}</div></div>`;
    clearInterval(countdownTimer);
    countdownTimer = setInterval(tickCountdown, 1000);
    if (boardOn()) { boardRender(); boardLoad(); }
  }

  // The tournament's rules, said once (the window's Rules tab and the first-day pop-up).
  const tnRulesHtml = () => `
        <p><b>Monday:</b> 3 matches against 3 other players.</p>
        <p><b>A match</b> is like a Daily: 3 grids, the same for you and your opponent. You have <b>5 minutes</b> for all three, and only guesses count, not time, as long as you finish. A grid you lose or don't finish in time counts its limit + 2.</p>
        <p><b>Points:</b> a win is 2, a draw 1, a loss 0. Play your matches whenever you like during the week.</p>
        <p><b>Friday:</b> 3 more matches for everyone.</p>
        <p><b>Sunday</b> is the last day of the tournament. The winner gets a special tournament badge.</p>`;
  // The tournament's logo: three tiles struck out, one gold tile left standing.
  const TN_MINI = `<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><rect x="8" y="8" width="22" height="22" rx="6" class="t"/><rect x="34" y="8" width="22" height="22" rx="6" class="t"/><rect x="8" y="34" width="22" height="22" rx="6" class="t"/><rect x="34" y="34" width="22" height="22" rx="6" class="g"/><path d="M13 19h12M39 19h12M13 45h12" class="s"/><path d="M40 45.5l4.2 4.2 8-8.6" class="c"/></svg>`;
  const ordinal = n => { const sfx = ["th", "st", "nd", "rd"], v = n % 100; return `${n}${sfx[(v - 20) % 10] || sfx[v] || sfx[0]}`; };
  // The line on the tournament's card: where the player stands.
  function tourneyLine(d) {
    if (!d || !d.on) return "See this week's matches";
    if (d.final) return d.winners.length ? `Winner: ${d.winners.join(" & ")}` : "Final standings";
    if (d.status === "out") return "You opted out. Follow the standings";
    if (!d.status) return d.dayNo < 0 ? "Starts Monday" : "Follow the standings";
    const left = d.matches.filter(m => m.score == null && !m.off).length;
    return left ? `${left} ${left === 1 ? "match" : "matches"} to play` : d.round2 ? "All played, nice" : "All played. 3 more on Friday";
  }
  // The card on the Daily's results that opens the tournament; its line fills in once the standings are in.
  let tnCard = { at: 0, data: null };
  function tourneyCard() {
    const week = speedWeek(today()), fresh = store.get(EVENT_SEEN_KEY) !== week;
    const fill = d => { const el = $("dpTnCardLine"); if (el) el.textContent = tourneyLine(d); };
    if (Date.now() - tnCard.at < 30000 && tnCard.data) setTimeout(() => fill(tnCard.data), 0);
    else tourneyFetch(week).then(d => { tnCard = { at: Date.now(), data: d }; fill(d); });
    return `<button type="button" class="dp-tn-cardbtn${fresh ? " is-fresh" : ""}" data-tourney-open><span class="dp-tn-cardart">${TN_MINI}</span>
      <span class="dp-tn-cardtxt"><small>Weekly event</small><b>Tournament #${TOURNEY_WEEKS[week]}</b><span id="dpTnCardLine">${tnCard.data ? tnEsc(tourneyLine(tnCard.data)) : "Your matches are waiting"}</span></span><span class="dp-tn-cardgo">Open</span></button>`;
  }
  // "It's tournament time!": once per tournament, the first time they open the game that week.
  const TN_INTRO_KEY = "umt.unstruck.tourneyIntro";
  function maybeTourneyIntro() {
    if (DEMO || !tourneyNow() || game !== "daily" || playMode !== "daily" || $("dpTnIntro")) return;
    const week = speedWeek(today());
    if (store.get(TN_INTRO_KEY) === week) return;
    if (rookie()) return; // a brand-new player: the Daily first
    if (ruleOpen() || helpOpen() || introOpen()) return;
    store.set(TN_INTRO_KEY, week);
    popTook();
    const el = document.createElement("div");
    el.id = "dpTnIntro";
    el.className = "dp-ach dp-tnintro";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "It's tournament time");
    el.classList.toggle("is-light", lightNow());
    const conf = [[22, 28, "#ff4f8b", 0], [172, 24, "#ffd23f", 1], [40, 70, "#2ec4b6", 2], [162, 74, "#ff9f1c", 3], [12, 52, "#8338ec", 4], [188, 52, "#3a86ff", 5], [74, 6, "#ffd23f", 6], [132, 5, "#ff4f8b", 7]]
      .map(([x, y, c, i]) => `<rect class="cf" style="--i:${i}" x="${x}" y="${y}" width="6" height="${i % 2 ? 6 : 10}" rx="1.5" fill="${c}" transform="rotate(${i * 37} ${x} ${y})"/>`).join("");
    el.innerHTML = `<div class="dp-ach-card dp-tn-card dp-tni-card">
      <svg class="dp-tni-art" viewBox="0 0 200 124" aria-hidden="true" focusable="false">${conf}
        <rect class="t" x="58" y="12" width="38" height="38" rx="10"/><rect class="t" x="104" y="12" width="38" height="38" rx="10"/><rect class="t" x="58" y="72" width="38" height="38" rx="10"/>
        <path class="s" d="M66 31h22"/><path class="s" d="M112 31h22"/><path class="s" d="M66 91h22"/>
        <rect class="w" x="104" y="72" width="38" height="38" rx="10"/><path class="c" d="M113 92l8 8 16-17"/>
        <path class="crown" d="M109 69l3-13 7 8 5-11 5 11 7-8 3 13z"/>
        <path class="spark" style="--i:0" d="M30 104l2.4-6 2.4 6 6 2.4-6 2.4-2.4 6-2.4-6-6-2.4z"/><path class="spark" style="--i:1" d="M166 104l2-5 2 5 5 2-5 2-2 5-2-5-5-2z"/></svg>
      <div class="dp-tni-h">It's tournament time!</div>
      <div class="dp-tni-sub">Tournament #${TOURNEY_WEEKS[week]} · this week</div>
      <div class="dp-tn-rules dp-tni-rules">${tnRulesHtml()}</div>
      <button type="button" class="dp-next dp-tni-go" data-tni-go>See my matches</button>
      <button type="button" class="dp-link" data-tni-later>Maybe later</button></div>`;
    el.addEventListener("click", event => {
      if (event.target.closest("[data-tni-go]")) { el.remove(); store.set(EVENT_SEEN_KEY, week); return openTourney(week, "matches"); }
      if (event.target === el || event.target.closest("[data-tni-later]")) el.remove();
    });
    document.body.appendChild(el);
    track("tourney-intro");
  }
  // The tournament's nudges (once a day at most, one request): "your matches are waiting"
  // for a player in the field who hasn't played one (Monday to Wednesday: after that the spot
  // goes to someone else), and "a spot opened up" for a player who just took one over.
  const TN_NUDGE_KEY = "umt.unstruck.tourneyNudge";
  async function maybeTourneyNudge() {
    if (DEMO || !tourneyNow() || game !== "daily" || playMode !== "daily" || $("dpTnIntro") || $("dpTnNudge")) return;
    if (store.get(TN_NUDGE_KEY) === today() || store.get(TN_INTRO_KEY) !== speedWeek(today())) return; // (the first visit has the big pop-up)
    if (ruleOpen() || helpOpen() || introOpen() || $("dpTn") && !$("dpTn").hidden) return;
    store.set(TN_NUDGE_KEY, today());
    const week = speedWeek(today()), d = await tourneyFetch(week);
    if (!d?.on || d.status !== "in" || d.final) return;
    const left = d.matches.filter(m => m.score == null && !m.off).length;
    const playedOwn = d.matches.some(m => !m.standin && m.score != null);
    const lateKey = `umt.unstruck.tourneyLate.${week}`;
    let head = "", text = "";
    if (d.lateJoin && !store.get(lateKey)) {
      store.set(lateKey, "1");
      head = "A spot opened up!";
      text = `You're in Tournament #${d.number}: you take over a player who left, with <b>${left} ${left === 1 ? "match" : "matches"}</b> to play. Win them for points.`;
    } else if (!playedOwn && left && d.dayNo <= 2) {
      head = "Your tournament matches are waiting!";
      text = `You haven't played any of your ${left} matches yet. Play one ${d.dayNo === 2 ? "<b>today</b>" : "by the end of <b>Wednesday</b>"}, or your spot goes to another player.`;
    } else return;
    if (!popFree()) return;
    popTook();
    const el = document.createElement("div");
    el.id = "dpTnNudge";
    el.className = "dp-ach dp-tnintro";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.classList.toggle("is-light", lightNow());
    el.innerHTML = `<div class="dp-ach-card dp-tn-card dp-tni-card dp-tnn-card"><span class="dp-tn-cardart dp-tnn-art">${TN_MINI}</span>
      <div class="dp-tni-h">${head}</div><p class="dp-tnn-text">${text}</p>
      <button type="button" class="dp-next dp-tni-go" data-tnn-go>Play now</button>
      <button type="button" class="dp-link" data-tnn-later>Later</button></div>`;
    el.addEventListener("click", event => {
      if (event.target.closest("[data-tnn-go]")) { el.remove(); track("tourney-nudge-go"); return openTourney(week, "matches"); }
      if (event.target === el || event.target.closest("[data-tnn-later]")) el.remove();
    });
    document.body.appendChild(el);
    track(d.lateJoin ? "tourney-late-pop" : "tourney-nudge");
  }
  // The week after a tournament: once, on the Daily's results, who won it. The fetch also
  // hands the winner their badge (the trophy lights up), so it reaches them without opening the window.
  const WINNER_NEWS = { week: "2026-12-14", from: "2026-12-21", to: "2026-12-27", name: "Dane", number: 1 };
  const WINNER_NEWS_KEY = "umt.unstruck.winnerNews";
  // (Not on a player's first day: they've no idea what the tournament was.)
  const winnerNewsDue = () => today() >= WINNER_NEWS.from && today() <= WINNER_NEWS.to && store.get(WINNER_NEWS_KEY) !== WINNER_NEWS.week && Object.keys(loadHistory()).length > 1;
  async function maybeWinnerNews() {
    if (!winnerNewsDue() || !popFree()) return;
    if (game !== "daily" || playMode !== "daily" || !over() || $("dpEnd") || $("dpWinNews") || $("dpSurvey") || $("dpTnIntro") || $("dpTnNudge") || $("dpBonusIntro") || bonusDue() || endAfterBonus || ruleOpen() || helpOpen()) return;
    const d = await tourneyFetch(WINNER_NEWS.week);
    if (game !== "daily" || playMode !== "daily" || $("dpEnd") || !popFree() || ruleOpen() || helpOpen() || ($("dpTn") && !$("dpTn").hidden)) return; // (moved on meanwhile: next time)
    popTook();
    store.set(WINNER_NEWS_KEY, WINNER_NEWS.week);
    const me = !!(d?.won || []).includes(WINNER_NEWS.number) || tourneyWins().includes(WINNER_NEWS.number);
    const el = document.createElement("div");
    el.id = "dpWinNews";
    el.className = "dp-ach dp-tnintro";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.classList.toggle("is-light", lightNow());
    el.innerHTML = `<div class="dp-ach-card dp-tn-card dp-tni-card dp-tnn-card"><span class="dp-tn-cardart dp-tnn-art">${TN_MINI}</span>
      <div class="dp-tni-h">${me ? `You won Tournament #${WINNER_NEWS.number}!` : `${tnEsc(WINNER_NEWS.name)} won Tournament #${WINNER_NEWS.number}!`}</div>
      <p class="dp-tnn-text">${me ? "Congratulations, champion! Your tournament winner badge is waiting in Achievements." : `Congratulations to <b>${tnEsc(WINNER_NEWS.name)}</b>, the first Unstruck tournament champion. Thanks to everyone who played!`}</p>
      <button type="button" class="dp-next dp-tni-go" data-wn-go>${me ? "See my badge" : "See the final standings"}</button>
      <button type="button" class="dp-link" data-wn-close>Close</button></div>`;
    el.addEventListener("click", event => {
      if (event.target.closest("[data-wn-go]")) { el.remove(); track(me ? "winner-news-badge" : "winner-news-table"); return me ? openAchievements() : openTourney(WINNER_NEWS.week, "table"); }
      if (event.target === el || event.target.closest("[data-wn-close]")) el.remove();
    });
    document.body.appendChild(el);
    track(me ? "winner-news-mine" : "winner-news");
  }
  // ---- The Tournament: matches, standings, rules (a window over the game) ----
  const tnEsc = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const tourneyPost = body => boardPost("tourney", { device: boardDevice(), ...body });
  async function tourneyFetch(week) {
    try {
      const res = await fetch(`${API()}/api/tourney?device=${encodeURIComponent(boardDevice() || "")}${week ? `&week=${encodeURIComponent(week)}` : ""}`);
      const data = await res.json();
      // A tournament won: its badge (the trophy lights up).
      if (Array.isArray(data?.won) && data.won.some(n => !tourneyWins().includes(n))) {
        store.set(TOURNEY_WINS_KEY, JSON.stringify([...new Set([...tourneyWins(), ...data.won])]));
        badgeButtonUpdate();
      }
      return data;
    } catch (e) { return null; }
  }
  let tn = { week: null, data: null, tab: "matches", loading: false, confirmOut: false, busy: false };
  async function openTourney(week = tn.week, tab) {
    badgeDefs();
    let el = $("dpTn");
    if (!el) {
      el = document.createElement("div");
      el.id = "dpTn";
      el.className = "dp-ach dp-tn";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");
      el.setAttribute("aria-label", "Tournament");
      document.body.appendChild(el);
      el.addEventListener("click", tourneyClick);
      el.addEventListener("submit", tourneyName);
    }
    el.classList.toggle("is-light", lightNow()); // it sits outside the game screen (dark on theme days)
    el.hidden = false;
    if (tab) tn.tab = tab;
    if (week !== tn.week) tn.data = null;
    tn.week = week; tn.confirmOut = false; tn.loading = true;
    tourneyRender();
    tn.data = await tourneyFetch(week);
    tn.loading = false;
    tourneyRender();
    track("tourney-open");
  }
  const closeTourney = () => { const el = $("dpTn"); if (el) el.hidden = true; };
  const tourneyRefresh = async () => { tn.data = await tourneyFetch(tn.week); tourneyRender(); };
  // One line on how a match stands (the window's list and the match's end screen).
  function matchLine(m, d = tn.data) {
    const opp = m.opp ? tnEsc(m.opp.name) : "your opponent";
    if (m.off) return "Called off: nobody is left in it to play for.";
    if (m.standin) return m.score == null ? `You stand in for a player who left. Only ${opp} can score from it.`
      : m.oppScore != null ? `You: ${m.score} guesses, ${opp}: ${m.oppScore}. It counts for ${opp} only.` : `You: ${m.score} guesses. It counts for ${opp} only.`;
    if (m.score == null) return m.waiting ? "Your opponent left. A stand-in comes as soon as one is free; you can play now."
      : `${m.replaced ? `${opp} is standing in. ` : ""}${m.oppPlayed ? `${m.replaced ? "They have" : `${opp} has`} played. Your turn!` : "Neither of you has played yet."}`;
    if (m.result == null) return `You: ${m.score} guesses. ${m.waiting ? "Waiting for a stand-in." : `Waiting for ${opp}.`}${d?.final ? "" : " Their score shows once they play."}`;
    if (m.walkover) return `You: ${m.score} guesses. ${opp} never played: a win.`;
    return `You: ${m.score} guesses, ${opp}: ${m.oppScore}.`;
  }
  const RESULT_WORD = { win: "Won", draw: "Draw", loss: "Lost" };
  const matchStarted = m => { try { return !!JSON.parse(localStorage.getItem(`umt.unstruck.match.${m.seed}`))?.startedAt; } catch (e) { return false; } };
  function tourneyRender() {
    const el = $("dpTn");
    if (!el || el.hidden) return;
    const d = tn.data;
    const shell = (title, sub, body) => `<div class="dp-ach-card dp-tn-card"><button type="button" class="dp-ach-close" data-tn-close aria-label="Close">✕</button>
      <div class="dp-ach-title">${title}</div>${sub ? `<div class="dp-ach-sub">${sub}</div>` : ""}${body}</div>`;
    if (!d || !d.on) {
      el.innerHTML = shell("Tournament", "", `<div class="dp-tn-note">${tn.loading ? "Loading…" : d ? "There's no tournament this week." : "Couldn't load the tournament. Check your connection and try again."}</div>
        ${TEST_SITE && !tn.loading ? `<button type="button" class="dp-link dp-tn-test" data-tn-lab="new">Test: a practice tournament (you + 7 bots)</button>` : ""}`);
      return;
    }
    const title = d.lab ? "Practice tournament" : `Tournament #${d.number}`;
    const sub = d.final ? "Final standings" : d.dayNo < 0 ? "Starts Monday" : "";
    // Once Friday's matches are out, Monday's move to a tab of their own.
    const split = d.matches.some(m => m.round === 2) && d.matches.some(m => m.round === 1);
    if (tn.tab === "mon" && !split) tn.tab = "matches";
    const tabs = `<div class="dp-ach-tabs dp-tn-tabs" role="tablist">${(split ? [["matches", "Friday"], ["mon", "Monday"]] : [["matches", "Matches"]]).concat([["table", "Standings"], ["rules", "Rules"]]).map(([k, l]) =>
      `<button type="button" role="tab" data-tn-tab="${k}" class="${tn.tab === k ? "is-on" : ""}">${l}</button>`).join("")}</div>`;
    let body = "";
    if (tn.tab === "table") {
      const rows = d.standings.map(r => `<div class="dp-tn-tr${r.me ? " is-me" : ""}${r.rank === 1 && d.final ? " is-top" : ""}"><span class="dp-tn-rk">${r.rank}</span>
        <span class="dp-tn-nm">${r.badge ? badgeSvg(r.badge, true, "dp-tn-bd") : ""}${tnEsc(r.name)}${r.me ? " <small>(you)</small>" : ""}</span>
        <span class="dp-tn-pt"><b>${r.points}</b></span><span class="dp-tn-wdl">${r.wins}-${r.draws}-${r.losses}</span><span class="dp-tn-pl">${r.diff == null ? "–" : r.diff > 0 ? `+${r.diff}` : r.diff < 0 ? `−${-r.diff}` : "0"}</span></div>`).join("");
      body = d.standings.length ? `${d.final && d.winners.length ? `<div class="dp-tn-win">Winner: <b>${d.winners.map(tnEsc).join(" & ")}</b></div>` : ""}
        <div class="dp-tn-table"><div class="dp-tn-tr is-head"><span>#</span><span>Player</span><span>Pts</span><span>W-D-L</span><span>Diff</span></div>${rows}</div>
        <p class="dp-tn-small">A win is 2 points, a draw 1. A tie goes to the better <b>Diff</b>: your guesses minus your opponents\', over the matches you\'ve both played (lower is better), then to more wins.${d.final ? "" : " Updates as matches are played."}</p>`
        : `<div class="dp-tn-note">${d.dayNo < 0 ? "The field is drawn on Monday." : "No one yet."}</div>`;
    } else if (tn.tab === "rules") {
      body = `<div class="dp-tn-rules">${tnRulesHtml()}</div>`;
    } else {
      const k = { 1: 0, 2: 0 };
      const list = d.matches.map(m => {
        const n = ++k[m.round];
        if (split && (m.round === 1) !== (tn.tab === "mon")) return "";
        const can = m.score == null && !m.off && !m.result && !m.forfeit && !m.closed && !d.final && d.dayNo >= 0;
        const head = `${m.round === 2 ? "Friday" : "Monday"} · ${m.standin ? "Free grid" : `Match ${n}`}`;
        const them = m.opp ? tnEsc(m.opp.name) : "your opponent";
        const oppName = m.standin ? (m.opp ? them : "A player") : m.waiting ? "Opponent left" : them;
        // The scores, big. "?" where one isn't known yet: yours before you play, theirs until you've both played.
        const mine = m.score != null ? m.score : "?", theirs = m.score != null && m.oppScore != null ? m.oppScore : "?";
        const best = m.standin || m.off ? "" : m.result === "win" ? "me" : m.result === "loss" ? "them" : "";
        const res = m.standin || m.off ? "" : m.result ? `<span class="dp-tn-res is-${m.result}">${RESULT_WORD[m.result]}<small>+${m.points}</small></span>` : "";
        const go = can ? `<button type="button" class="dp-next dp-tn-play" data-tn-play="${m.id}">${matchStarted(m) ? "Continue" : "Play"}</button>` : res;
        // One short line for anything the scores don't say.
        const note = m.off ? "Called off: nobody is left in it to play for."
          : m.standin ? (m.score == null ? `A free grid: you stand in for a player who left. It counts for ${them} only.` : `A free grid. It counts for ${them} only, not for you.`)
          : m.waiting ? "Your opponent left. A stand-in comes as soon as one is free."
          : m.forfeit ? "Not played in time: counts as a loss."
          : m.walkover ? `${them} didn't play: a win.`
          : m.score == null ? (m.replaced ? `${them} is standing in for the player you were drawn against.` : m.oppPlayed ? `${them} has played.` : "")
          : m.result == null ? `Waiting for ${them} to play.` : "";
        return `<div class="dp-tn-m dp-tn-mc${m.result && !m.standin ? ` is-${m.result}` : ""}${m.standin ? " is-free" : ""}">
          <div class="dp-tn-mh">${head}</div>
          <div class="dp-tn-sc">
            <div class="dp-tn-side${best === "them" ? " is-dim" : ""}"><span class="dp-tn-who">You</span><b class="dp-tn-n${mine === "?" ? " is-wait" : ""}${best === "me" ? " is-best" : ""}">${mine}</b></div>
            <span class="dp-tn-vs">vs</span>
            <div class="dp-tn-side${best === "me" ? " is-dim" : ""}"><span class="dp-tn-who">${oppName}</span><b class="dp-tn-n${theirs === "?" ? " is-wait" : ""}${best === "them" ? " is-best" : ""}">${theirs}</b></div>
            <div class="dp-tn-rs">${go}</div></div>
          ${note ? `<div class="dp-tn-mnote">${note}</div>` : ""}</div>`;
      }).join("");
      const me = d.standings.find(r => r.me);
      const note = d.status === "out" ? "You opted out. The matches you hadn't played went to other players."
        : d.status === "idle" && d.outMonday ? "You played fewer than 2 Monday matches, so you're out of Friday's round."
        : d.status === "idle" ? "You didn't play a match by Wednesday, so your matches went to other players."
        : !d.status ? (d.dayNo < 0 ? "The field is drawn on Monday: everyone who played Sunday's Daily and at least one other Daily the week before."
          : "You're not in this one: the field was drawn on Monday from everyone who played Sunday's Daily and at least one other Daily the week before. You can still follow the standings.") : "";
      const won = d.final && me && me.rank === 1 && d.winners.length;
      body = `${won ? `<div class="dp-tn-won">You won ${d.lab ? "the practice tournament" : `Tournament #${d.number}`}! Your badge is waiting in Achievements. <button type="button" class="dp-link" data-tn-ach>Open Achievements</button></div>` : ""}
        ${note ? `<div class="dp-tn-note">${note}</div>` : ""}
        ${list}
        ${d.status === "in" && !d.round2 && !d.final ? `<p class="dp-tn-small">Play at least 2 to get 3 more on Friday.</p>` : ""}
        ${d.unnamed && d.status === "in" && !d.final ? `<form class="dp-tn-name" data-tn-name><label for="dpTnName">Add a name so your opponents know who they're playing:</label><span><input id="dpTnName" maxlength="16" autocomplete="nickname" placeholder="Your name"><button type="submit" class="dp-next">Save</button></span><small id="dpTnNameMsg"></small></form>` : ""}
        ${d.status === "in" && !d.final ? (tn.confirmOut ? `<div class="dp-tn-sure"><p>Opt out of this tournament? The matches you haven't played go to other players, and you can't come back in this week.</p>
          <button type="button" class="dp-next dp-tn-out-yes" data-tn-out-yes>Yes, opt out</button> <button type="button" class="dp-link" data-tn-out-no>Keep playing</button></div>`
          : `<button type="button" class="dp-link dp-tn-out" data-tn-out>Opt out of this tournament</button>`) : ""}`;
    }
    const test = !TEST_SITE ? "" : d.lab ? `<div class="dp-tn-testbox">Test: <button type="button" class="dp-link" data-tn-lab="next">${d.final ? "(the week is over)" : `skip to ${["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "the end of the week"][Math.max(0, d.dayNo)]}`}</button> · <button type="button" class="dp-link" data-tn-lab="new">start over</button> · <button type="button" class="dp-link" data-tn-real>the real one</button></div>`
      : `<div class="dp-tn-testbox">Test: <button type="button" class="dp-link" data-tn-lab="new">practice tournament (you + 7 bots)</button>${!d.status && d.dayNo >= 0 && !d.final ? ` · <button type="button" class="dp-link" data-tn-join>join anyway</button>` : ""}</div>`;
    // The header and tabs stay put; only the part below them changes (and scrolls).
    el.innerHTML = shell(title, sub, `${tabs}<div class="dp-tn-body">${body}${test}</div>`);
  }
  async function tourneyClick(event) {
    const el = $("dpTn"), t = event.target;
    if (t === el || t.closest("[data-tn-close]")) return closeTourney();
    if (tn.busy) return;
    const tab = t.closest("[data-tn-tab]");
    if (tab) { tn.tab = tab.dataset.tnTab; return tourneyRender(); }
    const go = t.closest("[data-tn-play]");
    if (go) return playMatch(+go.dataset.tnPlay);
    if (t.closest("[data-tn-ach]")) { closeTourney(); return openAchievements(); }
    if (t.closest("[data-tn-out]")) { tn.confirmOut = true; return tourneyRender(); }
    if (t.closest("[data-tn-out-no]")) { tn.confirmOut = false; return tourneyRender(); }
    const act = async body => { tn.busy = true; try { const res = await tourneyPost(body); if (res?.week) tn.week = res.week; } catch (e) { /* offline */ } tn.busy = false; tn.confirmOut = false; await tourneyRefresh(); };
    if (t.closest("[data-tn-out-yes]")) { track("tourney-opt-out"); return act({ action: "out", week: tn.data?.week }); }
    if (TEST_SITE && t.closest("[data-tn-join]")) return act({ action: "join", week: tn.data?.week });
    if (TEST_SITE && t.closest("[data-tn-real]")) { tn.week = null; tn.data = null; return openTourney(null); }
    const lab = TEST_SITE && t.closest("[data-tn-lab]");
    if (lab) { tn.tab = "matches"; return act({ action: `lab-${lab.dataset.tnLab}`, week: tn.data?.lab ? tn.data.week : undefined }); }
  }
  async function tourneyName(event) {
    event.preventDefault();
    const input = $("dpTnName"), msg = $("dpTnNameMsg"), name = input?.value.trim();
    if (!name) return;
    const res = await boardPost("name", { device: boardDevice(), name }).catch(() => ({ error: "Couldn't save. Try again." }));
    if (res.error) { if (msg) msg.textContent = res.error; return; }
    for (const k of Object.keys(boardCache)) delete boardCache[k];
    await tourneyRefresh();
  }
  function playMatch(id) {
    const d = tn.data, m = d?.matches.find(x => x.id === id);
    if (!m) return;
    matchRun = { week: d.week, id: m.id, seed: m.seed, day0: d.lab ? LAB_MONDAY : d.week, number: d.number || 1, lab: !!d.lab,
      opp: m.opp?.name || "", standin: !!m.standin, startedAt: m.startedAt || null };
    closeTourney();
    // From the start screen: it just goes away (closing it the usual way would start the Daily).
    // (And the Daily gets its start screen again when they go back to it.)
    if (splashOpen()) { $("dpStart").hidden = true; splashFrame().style.minHeight = ""; $("dailyPickScreen").classList.remove("is-splash"); splashDone = false; }
    hideBanner(true);
    track(m.standin ? "match-free-open" : "match-open");
    open("match");
  }
  // The match card before grid 1 (its Start starts the 5 minutes).
  // Players know the rules by now: just a big "Are you ready?" and who it's against.
  const matchRule = () => `<span class="dp-tn-ready">Are you ready?</span></p><p class="dp-tn-ready-sub">${matchRun?.standin
    ? `A free grid for ${tnEsc(matchRun.opp)}'s match. It counts for them only.`
    : `vs <b>${tnEsc(matchRun?.opp || "your opponent")}</b> · 5 minutes`}`;
  function matchBegin() {
    state.startedAt = Date.now();
    save();
    if (matchRun) tourneyPost({ action: "start", week: matchRun.week, id: matchRun.id }).catch(() => { /* offline: the score still goes */ });
    track(matchRun?.standin ? "match-free-start" : "match-start");
  }
  // Each grid's score: its guesses, or its limit + 2 when lost or not finished.
  const matchGrids = () => state.rounds.map((r, i) => (r.solved && !r.lost ? r.guesses.length : r.lost ? (r.lostScore || GRID_CAPS[i] + CAP_PENALTY) : GRID_CAPS[i] + CAP_PENALTY));
  async function matchSubmit() {
    if (!matchRun || state.sent) return;
    const res = await tourneyPost({ action: "score", week: matchRun.week, id: matchRun.id, grids: matchGrids() }).catch(() => null);
    if (res && (res.ok || res.error)) { state.sent = true; save(); }
    if (res?.ok && !res.already) track(matchRun.standin ? "match-free-done" : "match-done", `${matchGrids().reduce((a, b) => a + b, 0)} guesses`);
  }
  // A match's three grids as little tiles: green with the guesses, red when
  // lost or not finished (it then counts its limit + 2, the number shown).
  const matchTiles = list => (list || []).map((n, i) => `<span class="dp-me-t${n > GRID_CAPS[i] ? " is-out" : ""}">${n}</span>`).join("");
  // A finished match: you against them, side by side, then how it went.
  function renderMatchSummary(root) {
    setTitle(0);
    const grids = matchGrids(), total = grids.reduce((a, b) => a + b, 0), run = matchRun;
    const late = state.timeUp && !allSolved(), lost = grids.some((n, i) => n > GRID_CAPS[i]);
    const side = (who, n, tiles, id = "") => `<div class="dp-me-side"${id ? ` id="${id}"` : ""}><span class="dp-me-who">${who}</span>
      <b class="dp-me-n${n == null ? " is-wait" : ""}">${n ?? "?"}</b><span class="dp-me-l">guesses</span><span class="dp-me-ts">${tiles}</span></div>`;
    root.innerHTML = `<div class="dp-summary dp-match-end">
      <div class="dp-me-head"><div class="dp-me-kind">${run?.standin ? "Free grid" : run?.lab ? "Practice match" : "Match"}</div>
        <div class="dp-me-verdict" id="dpMeVerdict">${late ? "Time's up!" : "Match complete!"}</div></div>
      <div class="dp-me-vs" id="dpMeVs">${side("You", total, matchTiles(grids))}<div class="dp-me-mid">vs</div>${side(tnEsc(run?.opp || "Opponent"), null, "", "dpMeOpp")}</div>
      ${lost ? `<div class="dp-me-key"><i></i>Lost or not finished: counts its limit + 2</div>` : ""}
      <div class="dp-me-note" id="dpMeNote">Sending your score…</div>
      <button type="button" class="dp-next dp-match-back" data-tourney-open="${tnEsc(run?.week || "")}">Back to the tournament</button>
      <button type="button" class="dp-link" data-game="daily">Back to today's Daily →</button>
      <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${CONTACT_HTML}</div></div>`;
    matchSubmit().then(() => tourneyFetch(run?.week)).then(d => {
      const note = $("dpMeNote"), verdict = $("dpMeVerdict"), opp = $("dpMeOpp");
      if (!note || !run) return;
      const m = d?.matches?.find(x => x.id === run.id);
      if (!m) { note.textContent = "Couldn't reach the tournament. Your score is saved here and goes in when you're back online."; return; }
      if (m.oppScore != null && opp) {
        const n = opp.querySelector(".dp-me-n");
        n.textContent = m.oppScore; n.classList.remove("is-wait");
        opp.querySelector(".dp-me-ts").innerHTML = matchTiles(m.oppGrids);
      }
      const them = tnEsc(m.opp?.name || "your opponent");
      if (m.standin) {
        verdict.textContent = "Free grid done";
        note.innerHTML = `It counts for ${them} only, not for you.`;
        return;
      }
      if (!m.result) { note.innerHTML = `Waiting for ${them} to play.<br>You'll see who won here and in the tournament.`; return; }
      verdict.textContent = { win: "You won!", draw: "It's a draw", loss: "You lost" }[m.result];
      verdict.classList.add(`is-${m.result}`);
      const sides = document.querySelectorAll("#dpMeVs .dp-me-side");
      if (m.result !== "draw") sides[m.result === "win" ? 0 : 1]?.classList.add("is-best");
      const me = d.standings?.find(r => r.me);
      note.innerHTML = `<b class="dp-me-pts is-${m.result}">+${m.points} ${m.points === 1 ? "point" : "points"}</b>${me ? ` · you're ${ordinal(me.rank)} of ${d.standings.length}` : ""}`;
    });
  }

  // Counts down on the scorecard; at midnight Eastern the new day loads.
  function tickCountdown() {
    const label = $("dpCountdown");
    if (!label || !$("dailyPickScreen")?.classList.contains("active")) {
      clearInterval(countdownTimer);
      return;
    }
    if (playMode === "daily" && state.date !== G().period()) {
      // The new day opens on its start screen: its clock waits for Play,
      // not midnight (a tab left open overnight used to start it then).
      clearInterval(countdownTimer);
      splashDone = false;
      open();
      return;
    }
    label.textContent = formatCountdown(G().next());
  }

  function render() {
    const root = $("dailyPickRoot");
    if (!root) return;
    showClock();
    if (selected && stepAt()) logStep(`${stepAt()}-pick`);
    $("dailyPickScreen")?.classList.toggle("can-sweep", canSweep() && ["tap", "xbtn"].includes(settings.input));
    $("dailyPickScreen")?.classList.toggle("is-solve-tut", !!state?.solveTut && state.solvePart < 3);
    $("dailyPickScreen")?.classList.toggle("is-solve-any", !!state?.solveTut);
    // Tutorial 2: Skip sits at the top left the whole time (on the cards in between it's a link).
    if (!state?.solveTut || over()) $("dpSolveSkip")?.remove();
    else if (!$("dpSolveSkip")) document.querySelector("#dailyPickScreen .dp-head")?.insertAdjacentHTML("beforeend", `<button type="button" id="dpSolveSkip" class="dp-solve-skip" data-solve-skip aria-label="Skip the tutorial and play today's puzzle">Skip</button>`);
    $("dailyPickScreen")?.classList.remove("has-kbd"); // (a typed grid puts it back)
    if (statsPreview && playMode === "daily" && game === "daily" && !over()) return renderStatsPreview(root);
    if ((over() || (playMode === "practice" && state.coachDone)) && !advanceTimer) return renderSummary(root);
    $("dailyPickScreen")?.classList.remove("is-results");
    clearInterval(countdownTimer);
    setTitle(current + 1);
    climbWarmup();
    const puzzle = puzzles[current];
    const { answer: secret, words, mode, kind } = puzzle;
    const pics = PIC_KINDS.includes(kind);
    const paints = kind === "colors";
    const arrows = kind === "arrows" || mode === "arrows";
    const themesKind = kind === "themes";
    const oneLetter = kind === "oneletter" || mode === "oneletter";
    const elim = ELIM_KINDS.includes(kind);
    const typed = kind === "typed";
    const info = pics ? catalog[kind] : null;
    const r = round();
    const lastGuess = r.guesses[r.guesses.length - 1];
    const done = r.solved;
    // What's compared: a word's letters, or a picture's color cells.
    const code = id => (pics ? itemOf(kind, id).cells : id);
    const name = id => labelOf(puzzle, id);
    // What a guess reveals under this grid's rule, letter (or cell) by letter.
    const compare = (g, a) => (themesKind ? [...g].map(() => (g === a ? "correct" : "hidden")) : pics ? colorFeedback(g, a) : paints ? paintFeedback(g, a) : arrows ? arrowFeedback(g, a) : feedback(g, a));
    // One letter: each guess only shows the letter in turn (1st guess letter
    // 1, 2nd letter 2, ... 6th letter 1 again); the rest stay hidden.
    const arrowMode = arrows ? puzzle.arrowMode || "full" : "";
    const shownResult = guess => (arrowMode === "split" && guess !== secret ? arrowSplit(compare(guess, secret), guess, secret) : compare(code(guess), code(secret))).map((f, i) => (
      oneLetter && guess !== secret && i !== r.guesses.indexOf(guess) % 5 ? "hidden"
        : mode === "split" && guess !== secret && f !== "absent" ? "in" : f));
    if (elim && !done) ensureOffer();
    // Arrows grid 3: how many of each, not which letter.
    const arrowCounts = guess => { const fb = compare(guess, secret); return ["left", "right", "same"].map(k => fb.filter(f => f === k).length); };
    const arrowCountsHtml = (guess, cls) => arrowCounts(guess).map((n, i) => `<i class="${cls} is-${["left", "right", "same"][i]}">${n}<small>${ARROWS[["left", "right", "same"][i]]}</small></i>`).join("");
    const counts = guess => {
      const result = compare(code(guess), code(secret));
      return [result.filter(f => f === "correct").length, result.filter(f => f === "present").length];
    };
    // A guessed word carries its own feedback in miniature, so all the
    // evidence stays on the board.
    const mini = guess => {
      if (themesKind) return "";
      if (pics) return `<span class="dp-mini dp-mini-grid" style="--cols:${info.cols}">${shownResult(guess).map(f => `<i class="is-${f}"></i>`).join("")}</span>`;
      if (arrows && arrowMode === "counts") return `<span class="dp-mini dp-mini-arrows">${arrowCounts(guess).map((n, i) => `<i class="is-${["left", "right", "same"][i]}">${n}${ARROWS[["left", "right", "same"][i]]}</i>`).join("")}</span>`;
      if (arrows) return `<span class="dp-mini dp-mini-arrows">${shownResult(guess).map(f => `<i class="is-${f}">${ARROWS[f]}</i>`).join("")}</span>`;
      if (mode === "counts") {
        const [g, y] = counts(guess);
        return `<span class="dp-mini"><i class="is-correct is-count">${g}</i><i class="is-present is-count">${y}</i></span>`;
      }
      return `<span class="dp-mini">${shownResult(guess).map(f => `<i class="is-${f}"></i>`).join("")}</span>`;
    };
    // One letter: the letter the next guess will show, marked on every card.
    const nextPos = r.guesses.length % 5;
    const face = id => (pics
      ? `<img class="dp-pic" src="${MEDIA_URL}${itemOf(kind, id).img}" alt="" draggable="false"><span class="dp-pic-name">${name(id)}</span>`
      : paints ? paintRow(id) : `<span class="dp-card-word">${oneLetter && !done ? [...id].map((ch, i) => (i === nextPos ? `<b class="dp-next-letter">${ch}</b>` : ch)).join("") : id}</span>`);
    // A guessed word shows its feedback right on its card: the letters in
    // their colors (or, on grid 3, the word and its two counts).
    const wordCards = !pics && !paints && !themesKind;
    const cardFeedback = guess => {
      if (arrows && arrowMode === "counts") return `<span class="dp-card-word">${guess}</span><span class="dp-card-counts dp-arrow-counts">${arrowCountsHtml(guess, "")}</span>`;
      if (mode === "counts") {
        const [g, y] = counts(guess);
        return `<span class="dp-card-word">${guess}</span><span class="dp-card-counts"><i class="is-correct">${g}</i><i class="is-present">${y}</i></span>`;
      }
      return `<span class="dp-card-fb">${shownResult(guess).map((f, i) => `<i class="is-${f}">${guess[i]}${arrows ? `<small>${ARROWS[f]}</small>` : ""}</i>`).join("")}</span>`;
    };

    // Where each card goes: a 4 x 5 board with the middle two spots of the
    // third row kept for guessing. 18 words fill every other spot; 16 words
    // leave the third row's ends empty.
    // 25 words (the Big grid): a 5 x 5 board, the spot underneath.
    const huge = words.length > 18; // (Climb's 22 and 26 too)
    const full = !huge && words.length >= 18;
    const cols = huge ? 5 : 4;
    // "bottom": the 4 x 4 grid, with the spot as a fifth row underneath.
    const bottom = huge || (settings.layout === "bottom" && !full);
    const boardRows = full ? 5 : Math.ceil(words.length / cols) + 1;
    const spotRow = bottom ? boardRows - 1 : Math.ceil((boardRows - 1) / 2);
    const spots = [];
    for (let r = 0; r < boardRows; r++) for (let c = 0; c < cols; c++) {
      if (r === spotRow && (c === 1 || c === 2)) continue;
      if (r === spotRow && !full) continue;
      spots.push([r, c]);
    }
    // A grid just decided: once the big letters have turned, a win strikes out every word still standing, and a lost grid strikes
    // out what its clues ruled out (the words that still fit stay bright).
    const sweeps = wordCards && (!kind || ["big", "small"].includes(kind)) && !(game === "speed" && !climb()); // (the tutorials too)
    const showy = sweeps && !coach && !state.solveTut;
    const fits = lostHeld(r) ? cluesFit(puzzle, r) : null;
    const gone = done && sweeps && decided?.r === r && (fits || !r.lost) ? words.filter(w => w !== secret && !r.guesses.includes(w) && !r.struck.includes(w) && !(fits && fits.includes(w))) : [];
    // (Typing: every other word is crossed off by then, so they light up and are struck once more.)
    const again = typed && done && !r.lost && decided?.r === r ? words.filter(w => w !== secret) : [];
    const buttons = words.map((word, wi) => {
      const [gr, gc] = spots[wi] || [0, 0];
      // (No sliding: straight rows and columns are easiest to scan.)
      const slide = 0;
      const guessed = r.guesses.includes(word);
      const going = gone.indexOf(word);
      const struck = fits && !guessed ? !fits.includes(word) : r.struck.includes(word) || going >= 0;
      // Words already guessed stay struck for good, so they can't be tapped.
      const disabled = done || guessed;
      const won = done && word === secret && !r.lost;
      const offered = kind === "choice" && !done && (r.offer || []).includes(word);
      const snap = sweep?.has(word) || going >= 0 ? " just-sweep" : again.includes(word) ? " just-again" : freed?.has(word) ? ` just-${puzzle.throws ? "landed" : "freed"}` : toggled && toggled.word === word ? ` just-${toggled.kind}` : "";
      const fresh = revealing && word === (typed && done ? secret : lastGuess) ? " just-guessed" : "";
      const later = won && kind === "neg" && negWait() > -600; // (green only after the others are struck)
      const mend = !struck && !done && puzzle.slice ? mending.get(word) : null;
      const cutMade = mend ? mend.cut : struck && !guessed && !won && r.cuts?.[word], cutAgo = Date.now() - (mend ? mend.at : cutAt.get(word) || 0);
      const classes = `dp-word${mend ? " is-cut just-mend" : cutMade ? ` is-cut${cutAgo < 700 ? " just-cut" : ""}` : ""}${won ? ` is-solved${later ? " is-later" : ""}` : struck ? " is-struck" : ""}${guessed && !won ? " is-guessed" : ""}${word === selected ? " is-selected" : ""}${offered ? " is-offered" : ""}${done && r.lost && word === secret ? " is-lost-secret" : ""}${done && r.lost && showy && revealing ? " is-lost-new" : ""}${fits?.includes(word) ? " is-fit" : ""}${snap}${fresh}`;
      const shown = guessed && !won ? (wordCards ? cardFeedback(word) : face(word) + mini(word)) : face(word);
      // Tapping a card crosses the word out (or brings it back); dragging it
      // into the middle spot guesses it.
      const xStrip = settings.input === "xbtn" && !elim && kind !== "neg" && !puzzle.slice && !puzzle.throws && !disabled ? `<span class="dp-xbtn" aria-hidden="true">${struck ? "↺" : `<svg viewBox="0 0 16 16" width="14" height="14" focusable="false"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`}</span>` : "";
      return `<div class="${classes}${disabled ? "" : " is-tappable"}${xStrip ? " has-xbtn" : ""}${slide > 0 ? " is-slid-down" : slide < 0 ? " is-slid-up" : ""}" data-word="${word}" data-slide="${slide}" style="${later ? `--rd:${negWait()}ms;` : ""}${cutMade && cutAgo < 700 ? `--cd:${-cutAgo}ms;` : ""}${going >= 0 ? `--sd:${Math.round(950 + going * Math.min(35, 560 / gone.length) - (Date.now() - decided.at))}ms;` : ""}${again.includes(word) ? `--sd:${950 + again.indexOf(word) * 35 - (Date.now() - decided.at)}ms;` : ""}${sweep?.has(word) ? `--sd:${sweep.get(word) - (Date.now() - sweepAt)}ms;` : ""}grid-row:${gr + 1};grid-column:${gc + 1}"${disabled ? " disabled" : ""} role="button" tabindex="${disabled ? -1 : 0}" aria-label="${name(word)}: ${settings.input === "xbtn" && !elim ? (struck ? "crossed out: tap the left side to bring it back" : "tap the left side to cross it out, the word to pick it") : settings.input === "tap" && !elim ? (word === selected ? "picked, tap to clear" : struck ? "crossed out, tap to pick" : "tap to cross out") : `tap to ${struck ? "bring it back" : "cross it out"}${elim ? "" : ", or drag it to the guessing spot"}`}">${xStrip}${cutMade ? cutHtml(cutMade, `<span class="dp-card-face">${shown}</span>`) : `<span class="dp-card-face">${shown}</span>`}</div>`;
    }).join("");

    const SPLIT_TILE = SPLIT_FILL;
    const swatch = (color, label, round) =>
      `<span><i class="${round ? "is-round" : ""}" style="background:${color}"></i>${label}</span>`;
    let key = oneLetter
      ? swatch("var(--dp-hit)", "Right spot") + swatch("var(--dp-near)", "Wrong spot") + swatch("var(--dp-miss)", "Not in word")
      : paints
      ? swatch("var(--dp-hit)", "Shares a color, this spot") + swatch("var(--dp-near)", "Another spot") + swatch("var(--dp-miss)", "Not in it")
      : arrows && arrowMode === "split"
      ? `<span><b>←=</b> earlier or same</span><span><b>=→</b> later or same</span>`
      : arrows && arrowMode === "counts"
      ? `<span><b>←</b> how many earlier</span><span><b>→</b> how many later</span><span><b>–</b> how many right</span>`
      : arrows
      ? `<span><b>←</b> earlier</span><span><b>→</b> later</span><span><b>–</b> right letter</span>`
      : pics
      ? swatch("var(--dp-hit)", "Same color, same spot") + swatch("var(--dp-near)", "Color is elsewhere") + swatch("var(--dp-miss)", "Color not in it")
      : {
        full: swatch("var(--dp-hit)", "Right spot") + swatch("var(--dp-near)", "Wrong spot") + swatch("var(--dp-miss)", "Not in word"),
        split: swatch(SPLIT_TILE, "In the word") + swatch("var(--dp-miss)", "Not in word"),
        counts: swatch("var(--dp-hit)", "Right spot", true) + swatch("var(--dp-near)", "Wrong spot", true)
      }[mode];

    // The latest guess, large. Right after a guess its tiles flip in one by
    // one (--i staggers them), and hop if it was the secret.
    const tiles = guess => {
      const rowClass = `dp-row${revealing ? " is-revealing" : ""}${revealing && guess === secret ? " is-win" : ""}`;
      if (pics) {
        // The picture beside its color feedback, cell by cell. Cells flip
        // in diagonally, so the reveal stays quick on a bigger grid.
        const cells = shownResult(guess).map((f, i) => `<span class="dp-cell is-${f}" style="--i:${(i % info.cols) + Math.floor(i / info.cols)}"></span>`).join("");
        return `<div class="${rowClass} dp-pic-row">
          <span class="dp-pic-guess"><img src="${MEDIA_URL}${itemOf(kind, guess).img}" alt="" style="aspect-ratio:${info.ratio}"><small>${name(guess)}</small></span>
          <span class="dp-arrow">→</span>
          <span class="dp-fb-grid" style="--cols:${info.cols};aspect-ratio:${info.ratio}">${cells}</span></div>`;
      }
      if (paints) {
        return `<div class="${rowClass}">${shownResult(guess).map((f, i) =>
          `<span class="dp-tile dp-paint-tile" style="--i:${i}"><i style="background:${PAINTS[guess[i]].hex}"></i><b class="is-${f}"></b></span>`).join("")}</div>`;
      }
      if (arrows && arrowMode === "counts" && guess !== secret) {
        return `<div class="${rowClass}"><span class="dp-plain-word" style="--i:0">${guess}</span>${arrowCounts(guess).map((n, i) => `<span class="dp-tile dp-arrow-tile dp-count-tile is-${["left", "right", "same"][i]}" style="--i:${i + 2}">${n}<small>${ARROWS[["left", "right", "same"][i]]}</small></span>`).join("")}</div>`;
      }
      if (arrows) {
        return `<div class="${rowClass}">${shownResult(guess).map((f, i) =>
          `<span class="dp-tile dp-arrow-tile is-${f}" style="--i:${i}">${guess[i]}<small>${ARROWS[f]}</small></span>`).join("")}</div>`;
      }
      if (mode === "counts" && guess !== secret) {
        const [g, y] = counts(guess);
        return `<div class="${rowClass}"><span class="dp-plain-word" style="--i:0">${guess}</span>
          <span class="dp-tile is-correct dp-count-tile" style="--i:3">${g}</span>
          <span class="dp-tile is-present dp-count-tile" style="--i:4">${y}</span></div>`;
      }
      return `<div class="${rowClass}">${shownResult(guess).map((f, i) =>
        `<span class="dp-tile is-${f}" style="--i:${i}">${guess[i]}</span>`).join("")}</div>`;
    };

    // The panel holds the same rows (tiles, hint, action) so the screen
    // doesn't shift as the game moves along.
    // Pictures show nothing until the first guess (an empty color grid
    // just looks like a broken image).
    let hint;
    let action = "";
    const xMode = settings.input === "xbtn" && !elim && kind !== "neg" && !puzzle.slice && !puzzle.throws;
    // Tap and ✕-button modes both pick a word, then press Guess.
    const neg = kind === "neg", tapping = (settings.input === "tap" || xMode || neg || puzzle.slice || puzzle.throws) && !elim;
    const wonHere = done && !r.lost && showy && tapping; // (said on the Guess button: nothing moves, nothing gives it away early)
    if (wonHere || lostHeld(r)) {
      hint = ""; // (said beside the Next button)
    } else if (done && r.capped) {
      hint = `<strong class="dp-result is-lost${revealing ? " is-new" : ""}">Out of guesses. The secret was ${secret.toUpperCase()}.</strong> ${survival() ? (livesLeft() <= 0 ? (survLives() === 1 ? "Your run is over." : "Out of lives: your run is over.") : `You lost a life. ${livesLeft()} left. Next grid…`) : allSolved() ? "" : "Next grid…"}`;
    } else if (done && r.lost) {
      hint = `<strong class="dp-result is-lost${revealing ? " is-new" : ""}">You struck out the secret, ${secret.toUpperCase()}.</strong> ${allSolved() ? "" : "Next grid…"}`;
    } else if (done && elim && !r.guesses.includes(secret)) {
      hint = typed ? "" : `<strong class="dp-result${revealing ? " is-new" : ""}">Only the secret was left: solved in ${r.guesses.length}!</strong> ${allSolved() ? "" : "Next grid…"}`;
    } else if (done) {
      hint = typed ? "" : `<strong class="dp-result${revealing ? " is-new" : ""}">Solved in ${r.guesses.length}!</strong> ${allSolved() ? "" : "Next grid…"}`;
    } else if (elim) {
      hint = kind === "auto" ? "Strike out the words you've ruled out" : "Pick one to guess, strike out the rest you've ruled out";
      if (kind === "choice") action = `<div class="dp-pick-two">${(r.offer || []).map(w => `<button type="button" class="dp-next dp-pick" data-pick="${w}">${w.toUpperCase()}</button>`).join("")}</div>`;
    } else {
      const ord = ["1st", "2nd", "3rd", "4th", "5th"][nextPos];
      hint = oneLetter ? `<span class="dp-pos-hint">Next guess shows the <b>${ord} letter</b> <span class="dp-pos">${[0, 1, 2, 3, 4].map(i => `<i class="${i === nextPos ? "is-on" : ""}"></i>`).join("")}</span></span>` : "";
    }

    const exit = playMode === "practice" && !state.showcase ? `<button type="button" class="dp-link" data-practice="end">← Back to today's Unstruck</button>`
      : game === "archive" ? (ARCHIVE ? `<button type="button" class="dp-link" data-archive-list>← Back to the archive</button>` : `<button type="button" class="dp-link" data-game="daily">← Back to today's Unstruck</button>`)
      : game !== "daily" && game !== "bonus" ? `<button type="button" class="dp-link" data-game="daily">← Back to the Daily</button>` : "";
    // The middle spot. Word grids show the latest guess there, big; before
    // the first guess it says what to do, and that goes as a word is dragged in.
    // (group C's first day: a grid's first guess is one tap, said the same way on every grid)
    const simpleStart = simpleFirst() && !r.guesses.length && !elim && settings.input === "tap" && settings.firstPick === "single";
    const dropText = puzzle.throws ? "<b>Tap</b> a word to pick it, then press <b>Guess</b><br><b>Throw</b> a word up or down to cross it off" : puzzle.slice ? "<b>Tap</b> a word to pick it, then press <b>Guess</b><br><b>Slice</b> a word to cross it off, slice it again to undo" : kind === "neg" ? "Pick a word that crosses off<br><b>as few others as possible</b>" : simpleStart ? (selected ? "Now tap <b>Guess</b>.<br>Or tap another word." : current === 0 ? "<b>One of these 16 words is the secret.</b><br>Tap any word to guess it." : "Tap any word to guess it.") : elim ? "<b>Tap</b> to cross out"
      : xMode ? "<b>Tap ✕</b> to cross a word out<br><b>Tap the word</b> to pick it, then press <b>Guess</b>"
      : tapping ? (r.guesses.length || settings.firstPick !== "single" ? "<b>Tap</b> once to cross out, <b>twice</b> to pick,<br>then press <b>Guess</b>" : "<b>Tap</b> a word to pick your first guess,<br>then press <b>Guess</b>")
        : settings.input === "hold" ? "<b>Tap</b> to cross out<br><b>Hold</b> a word to guess it"
        : "<b>Tap</b> to cross out<br><b>Drag</b> here to guess";
    const shownThemes = themesKind ? (puzzle.themeList || []).slice(0, Math.max(1, r.themesShown || 1)) : [];
    // Themes: the hints sit in four fixed slots, broad to specific, filled as
    // they come (all of them once it's solved). Each guess or new hint is +1.
    const themeKey = themesKind ? `${state.date}:${current}:${shownThemes.length}:${done}` : "";
    const themeNew = themesKind && themeKey !== themeShownKey;
    if (themesKind) themeShownKey = themeKey;
    if (themesKind && !done) {
      key = "";
      const more = shownThemes.length < puzzle.themeList.length;
      const guessBtn = settings.input === "tap" || settings.input === "xbtn"
        ? `<button type="button" class="dp-next dp-side-guess dp-theme-guess" id="dpGuess"${selected ? "" : " disabled"}>Guess <small>(+1)</small></button>` : "";
      action = `<div class="dp-theme-acts">${resetButton(r)}${guessBtn}${more ? `<button type="button" class="dp-next dp-theme-more" data-next-theme>Next hint <small>(+1)</small></button>` : `<button type="button" class="dp-next dp-theme-more" disabled>No more hints</button>`}</div>`;
    }
    // Tapping: the Guess button always sits beside the legend under the
    // grid (grayed out until a word is picked), so nothing moves.
    const guessButton = "";
    const pickName = !selected ? "" : pics ? name(selected) : paints ? paintRow(selected, "dp-paints dp-paints-inline") : selected.toUpperCase();
    // One guess left before the grid's limit: the Guess button says so.
    const lastOne = !done && !!capOf() && r.guesses.length === capOf() - 1 && !(game === "daily" && firstDay()); // (a player's first 3 days: no limit yet)
    if (!done && r.graced && !simpleFirst()) hint = `<span class="dp-grace">Normally that was your last guess (max ${capOf() || GRID_CAPS[current]}). For now, we don't count it.</span>`;
    if (lastOne && !tapping) hint = `<span class="dp-last-warn">Last guess!</span>`;
    if (neg) {
      const n = r.guesses.length, picks = `${n} ${n === 1 ? "pick" : "picks"}`;
      hint = done ? `<strong class="dp-result${negWait() > -600 ? " is-later" : revealing ? " is-new" : ""}" style="--rd:${negWait()}ms">${r.guesses[n - 1] === secret ? "That was the secret!" : "Only one word left!"} You lasted ${picks}.</strong> ${allSolved() ? "" : "Next grid…"}`
        : `<span class="dp-neg-left"><b>${negStanding(puzzle, r).length}</b> words left · ${picks}</span>`;
    }
    const sideGuess = tapping && !done
      ? `<button type="button" class="dp-next dp-side-guess${lastOne ? " is-last" : ""}${simpleStart && selected ? " is-tut" : ""}" id="dpGuess"${selected ? "" : " disabled"}>${lastOne ? "Last guess!" : simpleStart && selected ? `Guess ${pickName}` : neg ? "Pick" : "Guess"}</button>` : "";
    const typeForm = `<form class="dp-type" id="dpTypeForm" autocomplete="off"><input id="dpTypeInput" class="dp-type-input" size="5" maxlength="5" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" placeholder="Type a word" aria-label="Type a five-letter word" value="${typedDraft.toUpperCase()}"><button type="submit" class="dp-next dp-type-go">Guess</button></form>`;
    const hintSlots = themesKind ? `<div class="dp-hints">${[0, 1, 2, 3].map(i => {
      const h = (puzzle.themeList || [])[i];
      const open = h && (done || i < shownThemes.length);
      return `<span class="dp-hint-slot${open ? " is-open" : ""}${open && themeNew && i === shownThemes.length - 1 && !done ? " is-new" : ""}${h ? "" : " is-none"}"><small>Hint ${i + 1}</small><b>${open ? h : ""}</b></span>`;
    }).join("")}</div>` : "";
    // The newest hint, big, above the slots (one line, so nothing moves); once solved, the secret.
    const hintNow = themesKind ? `<div class="dp-hint-now${themeNew ? " is-new" : ""}">${done ? `<small>The secret</small><b>${secret.toUpperCase()}</b>` : `<small>Hint ${shownThemes.length}</small><b>${shownThemes[shownThemes.length - 1] || ""}</b>`}</div>` : "";
    const themePanel = `${hintNow}${hintSlots}`;
    const typedDraftHtml = `<div class="dp-type-row"><div class="dp-type-draft" id="dpTypeDraft">${typedDraftTiles()}</div>${typed ? resetButton(r) + typedButton(puzzle, r) : ""}</div>`;
    void typeForm;
    // The words typed so far with their colors, in a box of their own (always there, one
    // size, so nothing moves; past 8 words it scrolls, and opens at the newest).
    const typedLog = !typed ? "" : `<div class="dp-typed-log ${r.guesses.length > 6 ? "is-many" : `is-n${r.guesses.length}`}" id="dpTypedLog">${r.guesses.length ? r.guesses.map(w =>
      `<span class="dp-typed-word${revealing && !done && w === lastGuess ? " is-new" : ""}">${shownResult(w).map((f, i) => `<i class="is-${f}" style="--i:${i}">${w[i].toUpperCase()}</i>`).join("")}</span>`).join("") : "<small>You can't use a word in the grid</small>"}</div>`;
    if (typed) requestAnimationFrame(() => { const log = $("dpTypedLog"); if (log) log.scrollTop = log.scrollHeight; });
    const inMiddle = themesKind ? themePanel : typed ? (done ? tiles(secret).replace('class="dp-row', 'class="dp-row dp-drop-row') : typedDraftHtml)
      : guessButton || (lastGuess && wordCards ? tiles(lastGuess).replace('class="dp-row', 'class="dp-row dp-drop-row') : `<span class="dp-drop-text">${clk(dropText)}</span>`);
    // With 16 words the third row is free, so the spot takes all of it.
    const middle = `<div class="dp-drop${themesKind ? " is-hints" : ""}${lastGuess && wordCards && !guessButton ? " has-guess" : ""}${guessButton ? " has-button" : ""}${full ? "" : " is-wide"}${bottom ? " is-bottom" : ""}" id="dpDrop" style="grid-row:${spotRow + 1};grid-column:${full ? "2 / 4" : `1 / ${cols + 1}`}">${inMiddle}</div>`;
    // Autopilot's countdown to its next guess: big, red, see-through, behind play.
    const autoCount = kind === "auto" && !done ? `<div class="dp-auto-count" id="dpAutoCount" aria-hidden="true">${Math.max(1, Math.ceil(((r.autoDue ?? elapsed()) - elapsed()) / 1000)) || ""}</div>` : "";
    requestAnimationFrame(fitWords);
    if (themesKind) requestAnimationFrame(fitHints);
    requestAnimationFrame(kbdFit);
    if (coach) requestAnimationFrame(coachShow);
    if (tutMsg) requestAnimationFrame(tutShow);
    // Arrows with the alphabet: A to Z under the cards, to read the arrows by.
    const abcStrip = puzzle.abc ? `<div class="dp-abc" aria-hidden="true">${["abcdefghijklm", "nopqrstuvwxyz"].map(row => `<div class="dp-abc-row">${[...row].map(c => `<span>${c.toUpperCase()}</span>`).join("")}</div>`).join("")}</div>` : "";
    root.innerHTML = `<div class="dp-board is-diamond${puzzle.slice ? " is-slice" : puzzle.throws ? " is-throw" : ""}${puzzle.abc ? " has-abc" : ""}${full ? " is-full" : ""}${huge ? " is-huge" : ""}${boardRows === 4 ? " is-rows4" : ""}${pics ? ` is-pics is-${kind}` : kind ? ` is-${kind}` : ""}" style="${pics ? `--ratio:${info.ratio}` : ""}">${buttons}${middle}${autoCount}</div>${abcStrip}
      <div class="dp-center">${typed ? `${typedLog}<div class="dp-type-msg" id="dpTypeMsg">${typedMsg}</div>${done && !again.length ? "" : typedKeyboard(r, secret)}` : `${lastGuess && !wordCards && !themesKind ? `<div class="dp-last">Last guess</div>${tiles(lastGuess)}` : ""}${themesKind ? "" : fits ? lostRow(secret, fits, revealing) : tapping ? `<div class="dp-key-row"><div class="dp-key is-stacked">${key}</div><div class="dp-guess-pair">${neg || (state.solveTut && state.solvePart < 3) ? "" : resetButton(r)}${sideGuess || (wonHere ? `<button type="button" class="dp-next dp-side-guess is-won${revealing ? " is-new" : ""}" disabled><span>Guess</span><b role="status">Solved in ${r.guesses.length}!</b></button>` : `<button type="button" class="dp-next dp-side-guess" disabled>${neg ? "Pick" : "Guess"}</button>`)}</div></div>` : `<div class="dp-key-row is-plain"><div class="dp-key">${key}</div>${resetButton(r)}</div>`}`}${(hint && !again.length) || action ? `<div class="dp-hint">${again.length ? "" : hint}</div>${action}` : ""}</div>${exit}`;
    if (state.solveTut) solvePanel();
    gxShow();
    tickLabels();
  }

  // ---- A lost grid waits ----------------------------------------------------
  // Out of guesses in the Daily: the grid stays until "Next grid" is pressed (the clock
  // stands still), and shows which words the clues had left.
  const HELD = -1; // (advanceTimer: no timer, a button)
  const lostHeld = r => advanceTimer === HELD && !!r?.capped;
  let decided = null; // the round just won or lost, and when
  const cluesFit = (p, r) => p.words.filter(w => !r.guesses.includes(w) && r.guesses.every(g => modeKey(p, g, w) === modeKey(p, g, p.answer)));
  const lostRow = (secret, fits, isNew) => `<div class="dp-lost-row${isNew ? " is-new" : ""}"><div class="dp-lost-say" role="status"><b>It was ${secret.toUpperCase()}</b><span>${fits.length === 1 ? "The only word that still fit" : `${fits.length} words still fit your clues`}</span></div>
      <button type="button" class="dp-next dp-side-guess" data-lost-next>${allSolved() ? "See results" : "Next grid"}</button></div>`;
  function lostNext() {
    if (advanceTimer !== HELD || Date.now() - (decided?.at || 0) < 1000) return; // (a stray tap right after Guess)
    nextPuzzle();
    if (!over()) startClock();
  }

  // ---- Touch feedback --------------------------------------------------------
  // Android vibrates. An iPhone's browser can't, but its own switch ticks when a finger
  // flips it, also through a label: so each word that can be tapped, and Guess, has a
  // clear label with a hidden switch. (Only a real tap ticks, nothing by itself.)
  // In the app, the phone's own haptics: a light tap, a firmer one for longer buzzes, and a "done" for a pattern.
  const appHaptics = () => (IN_APP && window.Capacitor?.Plugins?.Haptics) || null;
  const buzz = pattern => {
    if (!settings.haptic) return;
    const H = appHaptics();
    if (!H) return navigator.vibrate?.(pattern);
    (Array.isArray(pattern) ? H.notification({ type: "SUCCESS" }) : H.impact({ style: pattern >= 30 ? "MEDIUM" : "LIGHT" })).catch(() => { /* none on this phone */ });
  };
  const canTick = () => isIOS() && !appHaptics() && "switch" in HTMLInputElement.prototype;
  // A tap redraws the grid before its click arrives: the label must still be the same one,
  // so they're kept and put back into the new cards.
  const ticks = new Map();
  function tickLabels() {
    const root = $("dailyPickRoot");
    if (!root || !canTick()) return;
    const p = puzzles[current];
    const on = settings.haptic && ["tap", "xbtn"].includes(settings.input) && !p?.slice && !p?.throws;
    const spots = on ? [...root.querySelectorAll(".dp-word.is-tappable"), ...root.querySelectorAll("#dpGuess:not(:disabled), .dp-solve-next, [data-lost-next]")] : [];
    const used = new Set();
    spots.forEach(el => {
      const key = el.dataset.word || "guess";
      used.add(key);
      let label = ticks.get(key);
      if (!label) {
        label = document.createElement("label");
        label.className = "dp-tick";
        label.setAttribute("aria-hidden", "true");
        label.innerHTML = `<input type="checkbox" switch tabindex="-1">`;
        label.firstChild.addEventListener("click", event => event.stopPropagation());
        ticks.set(key, label);
      }
      if (label.parentNode !== el) el.appendChild(label);
    });
    // (One that's no longer needed may be the one just tapped: it stays on the page, out of
    // sight, until its click is through.)
    ticks.forEach((label, key) => {
      if (used.has(key)) return;
      ticks.delete(key);
      label.classList.add("is-spent");
      $("dailyPickScreen").appendChild(label);
      setTimeout(() => label.remove(), 60);
    });
  }

  // ---- Tap to cross out, drag to the middle to guess ------------------------
  // A card's resting spot on screen: offsets ignore the flip and bounce
  // animations, and a slid card (16-word diamond) moves half a card plus
  // half the gap.
  function cardSpot(el) {
    const board = el.offsetParent.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(el.offsetParent).rowGap) || 0;
    const slide = +el.dataset.slide || 0;
    return {
      left: board.left + el.offsetParent.clientLeft + el.offsetLeft,
      top: board.top + el.offsetParent.clientTop + el.offsetTop + slide * (el.offsetHeight + gap) / 2,
      w: el.offsetWidth, h: el.offsetHeight
    };
  }
  // The card under a point, found by position rather than by what's drawn
  // there (a card mid-flip doesn't cover its spot exactly).
  function cardAt(x, y) {
    return [...document.querySelectorAll("#dailyPickRoot .dp-word:not([disabled])")].find(el => {
      const b = cardSpot(el);
      return x >= b.left && x <= b.left + b.w && y >= b.top && y <= b.top + b.h;
    }) || null;
  }
  const overDrop = (x, y) => {
    const b = $("dpDrop")?.getBoundingClientRect();
    return !!b && x >= b.left - 6 && x <= b.right + 6 && y >= b.top - 6 && y <= b.bottom + 6;
  };

  // Hold mode: how long before the ring shows (a shorter press is a tap),
  // and how long it takes to fill.
  const HOLD_DELAY = 160;
  const HOLD_FILL = 700;

  // ---- The slicing grid: tap a word to pick it, swipe through words to cross them off ----
  const slicing = () => !!puzzles?.[current]?.slice;
  // A smooth ribbon along some points, as wide at each as width(0..1) says (a blade, a slash).
  function ribbon(pts, width) {
    const n = pts.length;
    if (n < 2) return "";
    const L = [], R = [];
    pts.forEach(([x, y], k) => {
      const a = pts[Math.max(0, k - 1)], b = pts[Math.min(n - 1, k + 1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, w = width(k / (n - 1)) / 2;
      const nx = -(b[1] - a[1]) / d * w, ny = (b[0] - a[0]) / d * w;
      L.push([x + nx, y + ny]); R.unshift([x - nx, y - ny]);
    });
    const f = v => v.toFixed(1), curve = side => side.slice(1).map(([x, y], k) => { const [px, py] = side[k]; return `Q${f(px)} ${f(py)} ${f((px + x) / 2)} ${f((py + y) / 2)}`; }).join("") + `L${side[n - 1].map(f).join(" ")}`;
    return `M${L[0].map(f).join(" ")}${curve(L)}L${R[0].map(f).join(" ")}${curve(R)}Z`;
  }
  // A cut: { w, h, pts } in the card's own pixels. The card shows as two halves, a hair
  // apart along the cut, with a slash between them (thick in the middle, thin at the ends).
  function cutHtml(cut, face) {
    const { w, h, pts } = cut, n = pts.length, [x0, y0] = pts[0], [x1, y1] = pts[n - 1];
    const chord = Math.hypot(x1 - x0, y1 - y0), long = pts.slice(1).reduce((t, [x, y], k) => t + Math.hypot(x - pts[k][0], y - pts[k][1]), 0);
    const slash = `<svg class="dp-cut" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${ribbon(pts, t => 1.2 + 4 * Math.sin(Math.PI * t))}"/></svg>`;
    // A scribble has no two sides: just the line.
    if (chord < Math.min(w, h) * 0.5 || long > chord * 1.5) return `<span class="dp-half is-whole">${face}</span>${slash}`;
    const ux = (x1 - x0) / chord, uy = (y1 - y0) / chord, far = w + h;
    const line = [[x0 - ux * far, y0 - uy * far], ...pts, [x1 + ux * far, y1 + uy * far]];
    const pc = ([x, y]) => `${(x / w * 100).toFixed(1)}% ${(y / h * 100).toFixed(1)}%`;
    const half = side => { const ox = -uy * far * side, oy = ux * far * side, a = line[0], b = line[line.length - 1];
      return `<span class="dp-half" aria-hidden="true" style="clip-path:polygon(${[...line, [b[0] + ox, b[1] + oy], [a[0] + ox, a[1] + oy]].map(pc).join(",")});--hx:${(-uy * side).toFixed(3)};--hy:${(ux * side).toFixed(3)};--hr:${side}">${face}</span>`; };
    return half(1) + half(-1) + slash;
  }
  const cutAt = new Map(); // word -> when it was cut (the split plays on if the board is drawn again)
  // Bringing a word back: its halves close up again (word -> { cut, at } while they do).
  const mending = new Map(), MEND_MS = 320;
  function mendWord(r, word) {
    const at = r.struck.indexOf(word);
    if (at < 0) return;
    r.struck.splice(at, 1);
    if (r.cuts?.[word]) {
      mending.set(word, { cut: r.cuts[word], at: Date.now() });
      delete r.cuts[word];
      setTimeout(() => { mending.delete(word); if (slicing() && !mending.size && !document.querySelector(".dp-blade.is-down")) render(); }, MEND_MS + 40);
    }
    cutAt.delete(word);
  }
  // The blade behind a finger: the last moments of the swipe, widest at the finger. It
  // catches up and vanishes once the finger stops or lifts.
  function makeBlade(x, y) {
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"), glow = document.createElementNS(NS, "path"), core = document.createElementNS(NS, "path");
    let trail = [[x, y, performance.now()]], down = true, len = 0;
    svg.setAttribute("class", "dp-blade is-down");
    core.setAttribute("class", "is-core");
    svg.append(glow, core);
    document.body.appendChild(svg);
    const draw = () => {
      const now = performance.now();
      trail = trail.filter((q, k, all) => now - q[2] < 170 || (down && k === all.length - 1));
      const show = trail.length > 2 && len > 12 ? trail : [];
      const wide = t => Math.pow(t, 0.8) * (t > 0.92 ? (1 - t) / 0.08 : 1);
      glow.setAttribute("d", ribbon(show, t => 13 * wide(t)));
      core.setAttribute("d", ribbon(show, t => 6 * wide(t)));
      if (!down && !trail.length) return svg.remove();
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    return { svg,
      add(px, py) { const q = trail[trail.length - 1]; if (q) len += Math.hypot(px - q[0], py - q[1]); trail.push([px, py, performance.now()]); },
      lift() { down = false; svg.classList.remove("is-down"); } };
  }
  // A swipe's points through a card, thinned to at most 12 (plenty for its shape).
  function cutFrom(all, w, h) {
    const step = Math.max(1, (all.length - 1) / 11), pts = [];
    for (let k = 0; k < all.length - 1; k += step) pts.push(all[Math.round(k)]);
    pts.push(all[all.length - 1]);
    return { w: Math.round(w), h: Math.round(h), pts: pts.map(q => q.map(Math.round)) };
  }
  // Cut well across (not a nick on a corner).
  function cutsThrough(pts, w, h) {
    const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
    return pts.some(([x, y]) => x >= 0 && x <= w && y >= 0 && y <= h) && Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) >= Math.min(w, h) * 0.55;
  }
  function initSlice(root) {
    let cut = null;
    // One card done with (the swipe left it, or ended): crossed off if it was cut well across.
    const settle = c => {
      if (!cutsThrough(c.pts, c.b.w, c.b.h)) return;
      const r = round(), word = c.el.dataset.word;
      if (r.solved || r.guesses.includes(word)) return;
      // The first word a swipe goes through sets what it does: cross off, or (starting on a
      // crossed-off word) bring words back.
      const crossed = r.struck.includes(word);
      if (cut.mend === undefined) { cut.mend = crossed; cut.blade.svg.classList.toggle("is-mend", crossed); }
      if (crossed !== cut.mend) return;
      if (crossed) {
        mendWord(r, word);
        c.el.classList.remove("is-struck", "just-cut");
        c.el.style.removeProperty("--cd");
        c.el.classList.add(c.el.classList.contains("is-cut") ? "just-mend" : "just-freed");
        buzz(8);
        cut.any = true;
        return;
      }
      r.struck.push(word);
      const made = (r.cuts ||= {})[word] = cutFrom(c.pts, c.b.w, c.b.h);
      if (selected === word) selected = "";
      cutAt.set(word, Date.now());
      // Shown right away; the board is drawn again when the finger lifts.
      const face = c.el.querySelector(".dp-card-face")?.outerHTML || "";
      c.el.classList.remove("is-selected");
      c.el.classList.add("is-struck", "is-cut", "just-cut");
      c.el.innerHTML = cutHtml(made, face);
      buzz(8);
      cut.any = true;
    };
    const point = (x, y) => {
      // Small steps, so a fast swipe doesn't jump over a card.
      const n = Math.max(1, Math.ceil(Math.hypot(x - cut.x, y - cut.y) / 3)), x0 = cut.x, y0 = cut.y;
      for (let k = 1; k <= n; k++) {
        const px = x0 + (x - x0) * k / n, py = y0 + (y - y0) * k / n;
        const c = cut.cards.find(o => px >= o.b.left && px <= o.b.left + o.b.w && py >= o.b.top && py <= o.b.top + o.b.h) || null;
        if (cut.on && cut.on !== c) { cut.on.pts.push([px - cut.on.b.left, py - cut.on.b.top]); settle(cut.on); cut.on.pts = []; }
        if (c) { if (cut.on !== c) c.pts = [[cut.x - c.b.left, cut.y - c.b.top]]; c.pts.push([px - c.b.left, py - c.b.top]); }
        cut.on = c;
        cut.len += Math.hypot(px - cut.x, py - cut.y);
        cut.x = px; cut.y = py;
      }
      cut.blade.add(x, y);
    };
    const stop = tap => {
      if (!cut) return;
      const c = cut;
      if (!tap && c.on) settle(c.on);
      c.blade.lift();
      cut = null;
      if (c.any) { save(); render(); }
      else if (tap && c.word) onWordClick(c.word, "pick");
    };
    root.addEventListener("pointerdown", event => {
      if (cut || event.button > 0 || !slicing() || round()?.solved || !event.target.closest?.(".dp-board")) return;
      const cards = [...document.querySelectorAll("#dailyPickRoot .dp-word:not([disabled])")].map(el => ({ el, b: cardSpot(el), pts: [] }));
      const x = event.clientX, y = event.clientY;
      cut = { id: event.pointerId, x, y, len: 0, on: null, any: false, mend: undefined, blade: makeBlade(x, y), cards, word: cardAt(x, y)?.dataset.word || "" };
      root.setPointerCapture?.(event.pointerId);
    });
    root.addEventListener("pointermove", event => {
      if (!cut || event.pointerId !== cut.id) return;
      const all = event.getCoalescedEvents?.() || [];
      (all.length ? all : [event]).forEach(e => point(e.clientX, e.clientY));
    });
    root.addEventListener("pointerup", event => { if (cut && event.pointerId === cut.id) stop(cut.len < 12); });
    root.addEventListener("pointercancel", event => { if (cut && event.pointerId === cut.id) stop(false); });
  }

  // ---- The throwing grid: tap a word to pick it, fling it up or down to cross it off ----
  const throwing = () => !!puzzles?.[current]?.throws;
  function initThrow(root) {
    let hold = null;
    const place = h => `translate(${h.dx}px, ${h.dy}px) rotate(${Math.max(-14, Math.min(14, h.dx * 0.08 + h.vx * 5))}deg)`;
    // How fast it's moving (px per ms), over the last tenth of a second.
    const speed = (h, now) => {
      h.path.push([h.dx, h.dy, now]);
      while (h.path.length > 2 && now - h.path[1][2] > 100) h.path.shift();
      const [x, y, t] = h.path[0], dt = Math.max(16, now - t);
      h.vx = (h.dx - x) / dt; h.vy = (h.dy - y) / dt;
    };
    const drop = () => { if (!hold) return null; const h = hold; hold = null; return h; };
    root.addEventListener("pointerdown", event => {
      if (hold || event.button > 0 || !throwing() || round()?.solved || !event.target.closest?.(".dp-board")) return;
      const card = cardAt(event.clientX, event.clientY);
      if (!card) return;
      hold = { id: event.pointerId, card, word: card.dataset.word, x: event.clientX, y: event.clientY, path: [[0, 0, event.timeStamp]], dx: 0, dy: 0, vx: 0, vy: 0, ghost: null, gone: round().struck.includes(card.dataset.word) };
      root.setPointerCapture?.(event.pointerId);
    });
    root.addEventListener("pointermove", event => {
      const h = hold;
      if (!h || event.pointerId !== h.id || h.gone) return;
      const dx = event.clientX - h.x, dy = event.clientY - h.y;
      h.dx = dx; h.dy = dy;
      speed(h, event.timeStamp);
      if (!h.ghost) {
        if (Math.hypot(dx, dy) < 8) return;
        const b = cardSpot(h.card), g = h.card.cloneNode(true);
        g.classList.add("dp-thrown");
        g.removeAttribute("style");
        Object.assign(g.style, { left: `${b.left}px`, top: `${b.top}px`, width: `${b.w}px`, height: `${b.h}px` });
        $("dailyPickScreen").appendChild(g);
        h.ghost = g;
        h.card.classList.add("is-lifted");
      }
      h.ghost.style.transform = place(h);
      h.ghost.classList.toggle("is-going", Math.abs(dy) > 36 && Math.abs(dy) > Math.abs(dx) * 0.6);
    });
    const letGo = (cancel, now) => {
      const h = drop();
      if (!h) return;
      speed(h, now);
      if (!h.ghost) return cancel ? undefined : onWordClick(h.word, "pick");
      const { vx, vy } = h;
      // Far enough up or down, or a quick flick that way: off it goes.
      const off = !cancel && Math.abs(h.dy) > Math.abs(h.dx) * 0.6 && (Math.abs(h.dy) > 36 || (Math.abs(vy) > 0.18 && Math.abs(h.dy) > 14 && Math.sign(vy) === Math.sign(h.dy)));
      if (!off) {
        const back = h.ghost.animate([{ transform: place(h) }, { transform: "none" }], { duration: 200, easing: "cubic-bezier(.2,1.4,.4,1)" });
        back.onfinish = back.oncancel = () => { h.ghost.remove(); h.card.classList.remove("is-lifted"); };
        return;
      }
      const r = round(), way = Math.sign(h.dy), far = innerHeight + 160, ms = Math.max(240, Math.min(480, far / Math.max(1.6, Math.abs(vy) * 1.3)));
      h.ghost.animate([{ transform: place(h), opacity: 1 }, { transform: `translate(${h.dx + vx * ms * 0.9}px, ${way * far}px) rotate(${(h.dx >= 0 ? 1 : -1) * way * 40}deg)`, opacity: 1 }], { duration: ms, easing: "cubic-bezier(.35,.1,.8,.8)", fill: "forwards" }).onfinish = () => h.ghost.remove();
      buzz(10);
      if (!r.solved && !r.struck.includes(h.word) && !r.guesses.includes(h.word)) r.struck.push(h.word);
      if (selected === h.word) selected = "";
      save();
      render();
    };
    root.addEventListener("pointerup", event => { if (hold && event.pointerId === hold.id) letGo(false, event.timeStamp); });
    root.addEventListener("pointercancel", event => { if (hold && event.pointerId === hold.id) letGo(true, event.timeStamp); });
  }

  // ---- Falling: two words come down; slice the one that can still be the secret ---------
  // The sliced word adds its colors as a new clue. The other word looks much like it but
  // never fits, and they fall a little faster each time, until the secret itself comes down.
  // Slicing the word that doesn't fit, or letting them fall past, ends it.
  const FALL_WORDS = 9; // about how many slices it takes, the secret included
  // The same colors as feedback(), as one number: picking a pair compares many thousands of
  // words, and must not hold up the animation.
  function fallCode(g, a) {
    let code = 0, used = 0;
    for (let i = 0; i < 5; i++) if (g.charCodeAt(i) === a.charCodeAt(i)) { code |= 2 << (2 * i); used |= 1 << i; }
    for (let i = 0; i < 5; i++) {
      if (code >> (2 * i) & 2) continue;
      for (let j = 0; j < 5; j++) if (!(used >> j & 1) && g.charCodeAt(i) === a.charCodeAt(j)) { used |= 1 << j; code |= 1 << (2 * i); break; }
    }
    return code;
  }
  const fallFits = (w, clues, secret) => clues.every(g => fallCode(g, w) === fallCode(g, secret));
  const fallKeeps = (g, words, secret) => { const want = fallCode(g, secret); let n = 0; for (const x of words) if (x !== g && fallCode(g, x) === want) n++; return n; };
  // How badly a word misses the clues: letters whose color would be different.
  const fallOff = (w, clues, secret) => clues.reduce((t, g) => { const a = feedback(g, w), b = feedback(g, secret); return t + a.filter((f, i) => f !== b[i]).length; }, 0);
  // How different two words look: 0 for the same, up to 5 with no letter in common.
  const fallApart = (a, b) => feedback(a, b).reduce((t, f) => t + (f === "correct" ? 0 : f === "present" ? 0.6 : 1), 0);
  function fallNext(list, clues, secret, shown, single) {
    const any = a => a[Math.floor(Math.random() * a.length)];
    if (!clues.length) {
      // The first two: nothing to go by yet, so either is fine. Each shares a letter with the
      // secret, but gives little away (or the game is over in a few words).
      const ok = shuffle(list.filter(w => w !== secret && feedback(w, secret).some(f => f !== "absent")), Math.random).slice(0, 24);
      const open = ok.map(w => [fallKeeps(w, list, secret), w]).sort((x, y) => y[0] - x[0]).slice(0, 6).map(x => x[1]);
      const a = any(open); let b = a; while (b === a) b = any(open);
      return { first: true, fit: a, other: b };
    }
    const left = list.filter(w => w !== secret && !shown.has(w) && fallFits(w, clues, secret));
    const to_go = FALL_WORDS - clues.length; // slices left, this one included
    let fit = secret;
    if (left.length && to_go > 1) {
      // The one that leaves about the right number of words to get there in time.
      const goal = Math.pow(left.length, (to_go - 2) / Math.max(1, to_go - 1)), tries = shuffle(left, Math.random).slice(0, 160);
      fit = tries.map(w => [Math.abs(Math.log(fallKeeps(w, left, secret) + 1) - Math.log(goal + 1)), w]).sort((x, y) => x[0] - y[0])[0][1];
    }
    // The other word: one that looks like the first (same letters, mostly in the same spots)
    // but breaks a clue, by as little as possible. Among the closest dozen at first, then the closest few.
    const wrong = shuffle(list.filter(w => w !== secret && w !== fit && !shown.has(w)), Math.random).map(w => [fallOff(w, single ? clues.slice(-1) : clues, secret), w]).filter(x => x[0] > 0)
      .map(([off, w]) => [fallApart(w, fit) + off * 0.35, w]).sort((x, y) => x[0] - y[0]);
    const near = Math.max(3, 12 - 2 * clues.length);
    return { fit, other: wrong[Math.floor(Math.random() * Math.min(near, wrong.length))][1] };
  }
  // single: only the newest clue shows, and the wrong word always breaks that one, so there's
  // nothing to remember. (It starts with a word given, instead of a free first pair.)
  function openFalling(single = false) {
    $("dpFall")?.remove();
    const list = wordList.filter(w => /^[a-z]{5}$/.test(w)), secret = list[Math.floor(Math.random() * list.length)];
    const clues = [], shown = new Set(), given = single ? 1 : 0, right = () => clues.length - given;
    if (single) { const w = fallNext(list, [], secret, shown).fit; clues.push(w); shown.add(w); }
    const el = document.createElement("div");
    el.id = "dpFall"; el.className = `dp-fall${single ? " is-single" : ""}`;
    el.innerHTML = `<div class="dp-fall-head"><button type="button" class="dp-help-btn" data-fall="lab" aria-label="Back to the test lab"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M19 12H5M11 5.5 4.5 12 11 18.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button><b>FALLING</b><span id="dpFallN"></span></div>
      <div class="dp-fall-sky" id="dpFallSky"></div><div class="dp-fall-clues" id="dpFallClues"></div>`;
    $("dailyPickScreen").appendChild(el);
    const sky = $("dpFallSky"), box = $("dpFallClues");
    let pair = null, cards = [], swipe = null, over_ = true, last = 0;
    const panel = html => { const d = document.createElement("div"); d.className = "dp-fall-panel"; d.innerHTML = `<div class="dp-sv-card">${html}</div>`; el.appendChild(d); return d; };
    const row = (w, extra = "") => `<span class="dp-fall-row${extra}" data-clue="${w}">${feedback(w, secret).map((f, i) => `<i class="is-${f}" style="--i:${i}">${w[i].toUpperCase()}</i>`).join("")}</span>`;
    const clear = () => { cards.forEach(c => c.el.remove()); cards = []; };
    function next() {
      if (!el.isConnected) return;
      clear();
      pair = fallNext(list, clues, secret, shown, single);
      shown.add(pair.fit); shown.add(pair.other);
      const W = sky.clientWidth, w = Math.min(158, (W - 36) / 2), h = 66, words = Math.random() < 0.5 ? [pair.fit, pair.other] : [pair.other, pair.fit];
      cards = words.map((word, k) => {
        const c = document.createElement("div");
        c.className = "dp-fall-word"; c.dataset.word = word;
        c.style.width = `${w}px`; c.style.height = `${h}px`;
        c.innerHTML = `<span class="dp-card-face">${word.toUpperCase()}</span>`;
        sky.appendChild(c);
        const slot = W / 2, room = Math.max(0, slot - w - 14);
        return { el: c, word, x: k * slot + 7 + Math.random() * room, y: -h - 8 - Math.random() * 26, w, h, tilt: (Math.random() - 0.5) * 5, pts: [], cut: false };
      });
      // Seconds from top to bottom: 6 at first, 8% less each time (about 3 by the ninth).
      pair.speed = (sky.clientHeight + h) / (6000 * Math.pow(0.92, right()));
      $("dpFallN").textContent = `Word ${right() + 1}`;
      over_ = false;
      last = performance.now();
    }
    function finish(kind, word) {
      over_ = true;
      track(`falling-${kind}`, `${right()} words${single ? ", one clue" : ""}`);
      // Why the other word was out: the first clue it breaks.
      const broke = kind !== "won" && !pair.first ? (single ? clues.slice(-1) : clues).find(g => fallCode(g, pair.other) !== fallCode(g, secret)) : "";
      if (broke) box.querySelector(`[data-clue="${broke}"]`)?.classList.add("is-broke");
      const up = w => w.toUpperCase();
      setTimeout(() => {
        if (!el.isConnected) return;
        panel(kind === "won" ? `<div class="dp-sv-h">You found it!</div><p>The secret is <b>${up(secret)}</b>. It took you <b>${right()}</b> slices.</p>`
          : `<div class="dp-sv-h">${kind === "wrong" ? `${up(word)} doesn't fit` : "Too late!"}</div><p>${broke ? `${kind === "wrong" ? "Check it" : `<b>${up(pair.other)}</b> doesn't fit: check it`} against <b>${up(broke)}</b>.<br><b>${up(pair.fit)}</b> was the one to slice.<br>` : "Either one was fine to slice.<br>"}The secret was <b>${up(secret)}</b>.</p><p>You got <b>${right()}</b> right.</p>`)
          .querySelector(".dp-sv-card").insertAdjacentHTML("beforeend", `<div class="dp-sv-pick"><button type="button" data-fall="lab">Test lab</button><button type="button" class="is-on" data-fall="again">Play again</button></div>`);
      }, kind === "won" ? 1100 : 900);
    }
    function sliced(c) {
      over_ = true;
      c.cut = true;
      const good = pair.first || c.word === pair.fit, rest = cards.find(x => x !== c);
      const cut = cutFrom(c.pts, c.w, c.h);
      c.el.innerHTML = cutHtml(cut, c.el.innerHTML);
      c.el.classList.add("is-sliced", good ? "is-right" : "is-wrong");
      buzz(good ? 10 : 80);
      if (!good) { rest.el.classList.add("is-meant"); return finish("wrong", c.word); }
      rest.el.classList.add("is-leaving");
      clues.push(c.word);
      if (single) box.innerHTML = "";
      box.insertAdjacentHTML("beforeend", row(c.word, " is-new"));
      if (c.word === secret) return finish("won", c.word);
      setTimeout(next, single ? 1300 : 950); // (one clue: a moment to read it)
    }
    function frame(now) {
      if (!el.isConnected) return;
      const dt = Math.min(50, now - last); // (a hidden page doesn't lose you the game)
      last = now;
      if (!over_) {
        for (const c of cards) { c.y += pair.speed * dt; }
        if (cards.every(c => c.y > sky.clientHeight)) finish("missed", "");
      }
      cards.forEach(c => { c.el.style.transform = `translate(${c.x}px, ${c.y}px) rotate(${c.tilt}deg)`; });
      requestAnimationFrame(frame);
    }
    const point = (x, y) => {
      const n = Math.max(1, Math.ceil(Math.hypot(x - swipe.x, y - swipe.y) / 3)), x0 = swipe.x, y0 = swipe.y, top = sky.getBoundingClientRect();
      for (let k = 1; k <= n && !over_; k++) {
        const px = x0 + (x - x0) * k / n - top.left, py = y0 + (y - y0) * k / n - top.top;
        for (const c of cards) {
          // (a bit of slack above and below: the words move on under the finger)
          const q = [px - c.x, py - c.y], inside = q[0] >= 0 && q[0] <= c.w && q[1] >= -26 && q[1] <= c.h + 16;
          q[1] = Math.max(5, Math.min(c.h - 5, q[1]));
          if (inside) c.pts.push(q);
          // Through and out the other side (or most of the way across): cut.
          else if (c.pts.length) { c.pts.push(q); if (cutsThrough(c.pts, c.w, c.h)) { sliced(c); break; } c.pts = []; }
        }
      }
      swipe.x = x; swipe.y = y;
      swipe.blade.add(x, y);
    };
    el.addEventListener("pointerdown", event => {
      if (swipe || event.button > 0 || event.target.closest("button, .dp-fall-panel")) return;
      swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, blade: makeBlade(event.clientX, event.clientY) };
      cards.forEach(c => { c.pts = []; });
      el.setPointerCapture?.(event.pointerId);
    });
    el.addEventListener("pointermove", event => {
      if (!swipe || event.pointerId !== swipe.id) return;
      const all = event.getCoalescedEvents?.() || [];
      (all.length ? all : [event]).forEach(e => point(e.clientX, e.clientY));
    });
    const up_ = event => {
      if (!swipe || event.pointerId !== swipe.id) return;
      // Lifted inside a word, but well across it: that counts too.
      if (!over_) { const c = cards.find(x => x.pts.length && cutsThrough(x.pts, x.w, x.h)); if (c) sliced(c); }
      swipe.blade.lift();
      swipe = null;
    };
    el.addEventListener("pointerup", up_);
    el.addEventListener("pointercancel", up_);
    el.addEventListener("click", event => {
      const b = event.target.closest("[data-fall]");
      if (!b) return;
      event.stopPropagation();
      if (b.dataset.fall === "start") {
        b.closest(".dp-fall-panel").remove();
        if (single) box.innerHTML = row(clues[0], " is-new");
        setTimeout(next, single ? 1300 : 0);
        requestAnimationFrame(frame);
        return;
      }
      if (b.dataset.fall === "again") return openFalling(single);
      el.remove();
      openLab();
    });
    if (single) panel(`<div class="dp-sv-h">Falling: one clue</div><p>You see <b>one word with its colors</b>. Two words fall: slice the one that <b>fits those colors</b>.</p>
      <p>The word you slice is your next clue. The old one goes away, so there's nothing to remember.</p>
      <p>They get trickier and a little faster, until the secret comes down.</p><div class="dp-sv-pick"><button type="button" class="is-on" data-fall="start">Start</button></div>`);
    else panel(`<div class="dp-sv-h">Falling</div><p>There's a secret word. Two words fall at a time: <b>slice the one that can still be the secret</b>.</p>
      <p>The word you slice gives you new colors. One word always fits them, the other doesn't. They get trickier and a little faster, until the secret comes down.</p>
      <p>For the first two, slice either one.</p><div class="dp-sv-pick"><button type="button" class="is-on" data-fall="start">Start</button></div>`);
  }

  // ---- Swipe across words to cross them off (tap modes; Settings > Swipe) ----
  // It starts once the finger reaches a second word (less is still a tap). It never picks a
  // word, and never brings one back.
  const canSweep = () => TEST_SITE && settings.swipe && !coach && !solveBusy() && !gx && !(simpleFirst() && !round()?.guesses.length) && !round()?.solved
    && !puzzles[current]?.slice && !puzzles[current]?.throws && puzzles[current]?.kind !== "neg" && !ELIM_KINDS.includes(puzzles[current]?.kind);
  let sweeping = false;
  function sweepMove(d, event) {
    if (!d.sweep) {
      if (d.noSweep || (d.noSweep = !canSweep())) return;
      const over = cardAt(event.clientX, event.clientY);
      if (!over || over.dataset.word === d.word) return;
      sweeping = true;
      d.sweep = { x: d.x, y: d.y, cards: [...document.querySelectorAll("#dailyPickRoot .dp-word:not([disabled])")].map(el => ({ el, b: cardSpot(el) })) };
      if (tip && tip.stage !== "pick") tipHide();
      if (tutMsg?.drop) tutHide();
    }
    const sw = d.sweep, r = round();
    ((event.getCoalescedEvents?.() || []).concat(event)).forEach(e => {
      // Small steps, so a fast swipe doesn't jump over a word.
      const n = Math.max(1, Math.ceil(Math.hypot(e.clientX - sw.x, e.clientY - sw.y) / 6)), x0 = sw.x, y0 = sw.y;
      for (let k = 0; k <= n; k++) {
        const x = x0 + (e.clientX - x0) * k / n, y = y0 + (e.clientY - y0) * k / n;
        const c = sw.cards.find(o => !o.done && x >= o.b.left && x <= o.b.left + o.b.w && y >= o.b.top && y <= o.b.top + o.b.h);
        if (!c) continue;
        c.done = true;
        const word = c.el.dataset.word;
        if (r.guesses.includes(word) || word === selected || r.struck.includes(word)) continue;
        r.struck.push(word);
        // Shown right away; the board is drawn again when the finger lifts.
        c.el.classList.remove("just-struck", "just-freed");
        c.el.classList.add("is-struck", "just-struck");
        buzz(8);
      }
      sw.x = e.clientX; sw.y = e.clientY;
    });
  }
  function sweepDone() {
    lastTap = null;
    sweeping = false;
    save();
    if (!store.get("umt.unstruck.swiped")) { store.set("umt.unstruck.swiped", "1"); track("swiped"); }
    // (The last word's line is still being drawn: a moment before the board is.)
    const r = round();
    setTimeout(() => { if (round() === r && !r.solved && !sweeping) render(); }, 230);
    if (tip?.stage === "pick" && r.struck.length) tipClear();
  }

  function initDrag() {
    const root = $("dailyPickRoot");
    initSlice(root);
    initThrow(root);
    let drag = null;
    const end = () => {
      if (!drag) return;
      clearTimeout(drag.holdStart);
      clearTimeout(drag.holdDone);
      drag.ring?.remove();
      drag.dim?.remove();
      drag.card.classList.remove("is-holding");
      drag.ghost?.remove();
      drag.card.classList.remove("is-dragging");
      $("dpDrop")?.classList.remove("is-over", "is-target");
      document.body.classList.remove("dp-dragging");
      drag = null;
    };
    root.addEventListener("pointerdown", event => {
      if (event.button > 0 || !event.target.closest?.(".dp-board") || event.target.closest?.("#dpGuess, [data-reset-marks], [data-auto-cross]")) return;
      if (slicing() || throwing()) return; // (their own handling: initSlice, initThrow)
      const card = cardAt(event.clientX, event.clientY);
      if (!card || round().solved) return;
      drag = { card, word: card.dataset.word, x: event.clientX, y: event.clientY, moved: false, ghost: null, id: event.pointerId };
      root.setPointerCapture?.(event.pointerId);
      // Hold mode: after a moment a ring appears above the word and fills;
      // when it's full, the word is guessed.
      if (settings.input === "hold" && !ELIM_KINDS.includes(puzzles[current]?.kind)) {
        const d = drag;
        d.hold = true;
        d.holdStart = setTimeout(() => {
          if (drag !== d) return;
          const b = cardSpot(d.card);
          // A bubble above the finger: the word (the finger hides the card)
          // and the ring filling beside it. The rest of the screen dims.
          const dim = document.createElement("div");
          dim.className = "dp-hold-dim";
          $("dailyPickScreen").appendChild(dim);
          const ring = document.createElement("div");
          ring.className = "dp-hold-ring";
          ring.style.setProperty("--fill", `${HOLD_FILL}ms`);
          ring.innerHTML = `<span class="dp-hold-word">${d.word.toUpperCase()}</span><svg viewBox="0 0 36 36" aria-hidden="true"><circle class="dp-hold-track" cx="18" cy="18" r="15"/><circle class="dp-hold-fill" cx="18" cy="18" r="15"/></svg>`;
          $("dailyPickScreen").appendChild(ring);
          // Centered over the card, kept on screen.
          const half = ring.offsetWidth / 2;
          ring.style.left = `${Math.min(Math.max(b.left + b.w / 2, half + 8), innerWidth - half - 8)}px`;
          ring.style.top = `${b.top - 10}px`;
          d.ring = ring;
          d.dim = dim;
          d.card.classList.add("is-holding");
          d.holdDone = setTimeout(() => {
            if (drag !== d) return;
            d.completed = true;
            const word = d.word;
            end();
            buzz(15);
            if (!round().solved && !round().guesses.includes(word)) { selected = word; guessSelected(); }
          }, HOLD_FILL);
        }, HOLD_DELAY);
      }
    });
    root.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      if (drag.hold) {
        // Sliding off cancels the hold (nothing happens on release).
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 14) { drag.canceled = true; clearTimeout(drag.holdStart); clearTimeout(drag.holdDone); drag.ring?.remove(); drag.ring = null; drag.dim?.remove(); drag.dim = null; drag.card.classList.remove("is-holding"); }
        return;
      }
      if (!drag.moved) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 9) return;
        // Words in an elimination grid can't be guessed by hand, and in
        // tap mode nothing is dragged.
        if (settings.input === "tap" || settings.input === "xbtn") return sweepMove(drag, event);
        if (ELIM_KINDS.includes(puzzles[current]?.kind)) return;
        drag.moved = true;
        const b = drag.card.getBoundingClientRect();
        const ghost = drag.card.cloneNode(true);
        ghost.classList.add("dp-ghost");
        ghost.classList.remove("is-struck", "just-struck", "just-freed", "is-flap", "is-slid-down", "is-slid-up");
        ghost.removeAttribute("style");
        ghost.style.width = `${b.width}px`;
        ghost.style.height = `${b.height}px`;
        $("dailyPickScreen").appendChild(ghost);
        drag.ghost = ghost;
        drag.card.classList.add("is-dragging");
        document.body.classList.add("dp-dragging");
        // Light the spot up right away, so it's clear where the word goes.
        $("dpDrop")?.classList.add("is-target");
      }
      drag.ghost.style.left = `${event.clientX}px`;
      drag.ghost.style.top = `${event.clientY}px`;
      $("dpDrop")?.classList.toggle("is-over", overDrop(event.clientX, event.clientY));
    });
    const finish = event => {
      if (!drag || event.pointerId !== drag.id) return;
      const { word, moved } = drag;
      const drag0 = drag.card;
      if (drag.sweep) { end(); return sweepDone(); }
      if (drag.hold) {
        // A quick tap crosses out; a hold let go early (or slid off) does nothing.
        const tapped = !drag.ring && !drag.canceled && !drag.completed;
        end();
        if (tapped) onWordClick(word, "strike");
        return;
      }
      const dropped = moved && overDrop(event.clientX, event.clientY);
      end();
      if (!moved) {
        if (settings.input === "xbtn" && !ELIM_KINDS.includes(puzzles[current]?.kind)) {
          // The ✕ strip's tap area is generous: the left 40% of the card.
          const b = cardSpot(drag0);
          return onWordClick(word, event.clientX - b.left < b.w * 0.4 ? "strike" : "pick");
        }
        return onWordClick(word, settings.input === "tap" ? "cycle" : "strike");
      }
      if (dropped && !round().solved && !round().guesses.includes(word)) {
        selected = word;
        guessSelected();
      }
    };
    root.addEventListener("pointerup", finish);
    root.addEventListener("pointercancel", () => { const swept = drag?.sweep; end(); if (swept) sweepDone(); });
    // No long-press menu on the cards (hold mode).
    root.addEventListener("contextmenu", event => { if (event.target.closest?.(".dp-board")) event.preventDefault(); });
  }

  // Words are as big as their card allows: a wide one (MOMMY, on a small
  // phone) steps down a size or two until it fits.
  function fitWords() {
    // Grid 3's middle: a wide word steps down until it and its counts fit.
    const row = document.querySelector("#dpDrop .dp-drop-row");
    const word = row?.querySelector(".dp-plain-word");
    if (word) {
      word.style.removeProperty("font-size");
      let size = parseFloat(getComputedStyle(word).fontSize);
      while (row.scrollWidth > row.clientWidth + 1 && size > 12) {
        size -= 1;
        word.style.setProperty("font-size", `${size}px`);
      }
    }
    // One size for every word on the board: the largest at which all of
    // them fit their cards (a wide word sets it for the rest).
    const words = [...document.querySelectorAll("#dailyPickRoot .dp-card-word")];
    words.forEach(el => el.style.removeProperty("font-size"));
    if (!words.length) return;
    let size = Math.min(...words.map(el => parseFloat(getComputedStyle(el).fontSize)));
    // Measured on each card's real word, not what's drawn (letters spin
    // while a new grid flips in).
    const ctx = (fitWords.canvas ||= document.createElement("canvas")).getContext("2d");
    const tooWide = () => words.some(el => {
      const cs = getComputedStyle(el);
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const text = (el.closest(".dp-word")?.dataset.word || el.textContent).toUpperCase();
      const width = ctx.measureText(text).width + (parseFloat(cs.letterSpacing) || 0) * text.length;
      // The room is the card face's width (less its padding), not the word's own box.
      const face = el.parentElement, fs = getComputedStyle(face);
      return width > face.clientWidth - parseFloat(fs.paddingLeft) - parseFloat(fs.paddingRight) - 2;
    });
    words.forEach(el => el.style.setProperty("font-size", `${size}px`, "important"));
    while (tooWide() && size > 11) {
      size -= 0.5;
      words.forEach(el => el.style.setProperty("font-size", `${size}px`, "important"));
    }
    // Guessed words' colored letters use the same size as the other words.
    document.querySelector("#dailyPickRoot .dp-board")?.style.setProperty("--dp-word-size", `${size}px`);
  }

  // (measured again once the words' font is in)
  document.fonts?.load('800 20px "Unstruck Mono"').then(fitWords, () => {});

  // The square button beside Guess: brings back every word you crossed off and unpicks the
  // picked one. Guesses, and what they told you, stay.
  const crossedByHand = r => r.struck.filter(w => !r.guesses.includes(w));
  const canReset = r => !r.solved && !coach && !tutMsg && !!(crossedByHand(r).length || selected || typedDraft);
  // Right after a reset the same button takes it back, until something new is marked.
  let resetWas = null;
  const canUnreset = r => resetWas?.r === r && !r.solved && r.guesses.length === resetWas.guesses && !crossedByHand(r).length && !selected && !typedDraft;
  const resetButton = r => (canUnreset(r) ? `<button type="button" class="dp-reset is-undo" data-reset-marks aria-label="Undo the reset"><svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><path d="M8.5 5L4 9.5 8.5 14M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-3.5" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`
    : `<button type="button" class="dp-reset" data-reset-marks aria-label="Reset: bring back the crossed-off words"${canReset(r) ? "" : " disabled"}><svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8.1 8.1 0 0 0-15.5-2"/><path d="M4 4.5V9h4.5"/><path d="M4 13a8.1 8.1 0 0 0 15.5 2"/><path d="M20 19.5V15h-4.5"/></g></svg></button>`);
  let freed = null; // the words just brought back (they pop in together)
  function resetMarks() {
    const r = round();
    if (r && canUnreset(r)) {
      const was = resetWas;
      resetWas = null;
      r.struck = [...new Set([...r.struck, ...was.struck])];
      if (was.cuts) r.cuts = was.cuts;
      selected = was.selected;
      typedDraft = was.draft;
      buzz(8);
      save();
      return render();
    }
    if (!r || !canReset(r)) return;
    const back = crossedByHand(r);
    lastTap = null;
    resetWas = { r, guesses: r.guesses.length, struck: r.struck.slice(), cuts: r.cuts ? { ...r.cuts } : null, selected, draft: typedDraft };
    if (puzzles[current].slice) back.forEach(w => mendWord(r, w));
    r.struck = r.struck.filter(w => r.guesses.includes(w));
    selected = "";
    typedDraft = "";
    typedMsg = "";
    clearTimeout(sweepTimer);
    sweep = null;
    freed = new Set(back);
    buzz(8);
    save();
    render();
    freed = null;
    document.querySelector("[data-reset-marks]")?.classList.add("is-spun");
  }

  let lastTap = null; // the word tapped last (tap mode), and the pick it took over from
  function onWordClick(word, act = "pick") {
    const r = round();
    if (r.solved || r.guesses.includes(word)) return;
    firstStep("tap");
    if (tip && tip.stage !== "pick") tipHide();
    if (tutMsg?.drop) tutHide();
    if (coach && !coachAllows(word)) return;
    if (solveBusy() || gx) return solveNudge();
    const at = stepAt();
    if (at) { logStep(`${at}-tap`); setTimeout(stepCross, 1200, r, at); }
    if (ELIM_KINDS.includes(puzzles[current].kind) || puzzles[current].kind === "typed") {
      // No picking here: a tap strikes a word out, or brings it back.
      const at = r.struck.indexOf(word);
      if (at >= 0) { r.struck.splice(at, 1); toggled = { word, kind: "freed" }; }
      else { r.struck.push(word); toggled = { word, kind: "struck" }; buzz(8); }
      const finished = elimCheck();
      save();
      revealing = finished;
      render();
      revealing = false;
      toggled = null;
      return;
    }
    if (puzzles[current].slice || puzzles[current].throws) {
      // A tap picks (or unpicks); on a crossed-off word it brings the word back.
      const at = r.struck.indexOf(word);
      if (at >= 0) { mendWord(r, word); toggled = { word, kind: puzzles[current].throws ? "landed" : "freed" }; }
      else { selected = selected === word ? "" : word; toggled = { word, kind: selected ? "selected" : "freed" }; }
      save();
      render();
      toggled = null;
      return;
    }
    if (puzzles[current].kind === "neg") {
      // One tap picks (nothing is crossed off by hand); crossed-off words are gone.
      if (r.struck.includes(word)) return;
      selected = selected === word ? "" : word;
      toggled = { word, kind: selected ? "selected" : "freed" };
      render();
      toggled = null;
      return;
    }
    const struckAt = r.struck.indexOf(word);
    if (act === "cycle") {
      // Tap mode. Before a grid's first guess a tap just picks (or unpicks);
      // after it, each tap moves a word along: crossed out, picked, cleared.
      if (!r.guesses.length && settings.firstPick === "single") {
        selected = selected === word ? "" : word;
        toggled = { word, kind: selected ? "selected" : "freed" };
      } else {
        // One tap crosses out (or brings back), a second one in a row picks. While another
        // word is picked, only a quick second tap moves the pick; a slower one just undoes
        // the cross-out, and the pick stays.
        const again = lastTap?.r === r && lastTap.word === word ? lastTap : null, quick = !!again && Date.now() - again.at < 900;
        lastTap = null;
        if (word === selected) {
          const back = again?.prev?.trim();
          selected = back && !r.struck.includes(back) && !r.guesses.includes(back) ? back : "";
          toggled = { word, kind: "freed" };
        } else if (again && !again.prev && (quick || (struckAt >= 0 && !selected))) {
          if (struckAt >= 0) r.struck.splice(struckAt, 1);
          lastTap = { r, word, at: Date.now(), prev: selected || " " };
          selected = word;
          toggled = { word, kind: "selected" };
        } else if (struckAt >= 0) {
          r.struck.splice(struckAt, 1);
          if (!again) lastTap = { r, word, at: Date.now() };
          toggled = { word, kind: "freed" };
        } else {
          r.struck.push(word);
          lastTap = { r, word, at: Date.now() };
          toggled = { word, kind: "struck" };
          buzz(8);
        }
      }
    } else if (act === "strike") {
      // ✕: cross it out, or bring it back (↺).
      if (struckAt >= 0) { r.struck.splice(struckAt, 1); toggled = { word, kind: "freed" }; }
      else {
        r.struck.push(word);
        if (selected === word) selected = "";
        toggled = { word, kind: "struck" };
        buzz(8);
      }
    } else if (word === selected) {
      // ✓ again: unpick
      selected = "";
      toggled = { word, kind: "freed" };
    } else {
      // ✓: pick it (bringing it back if it was crossed out)
      if (struckAt >= 0) r.struck.splice(struckAt, 1);
      selected = word;
      toggled = { word, kind: "selected" };
    }
    save();
    render();
    toggled = null;
    if (coach) coachAfterTap(word);
    tutAfterTap(word);
    if (state.adPuzzle && selected) track("adpuzzle-picked");
    // Grid 3's example: gone once it's crossed out (or any other word is).
    if (tip?.stage === "pick" && round().struck.includes(word)) tipClear();
    maybePressTip();
    sweepTip(word);
  }
  // Swiping, said once: to a player who's been here before, after crossing off a few one by one.
  function sweepTip(word) {
    if (!canSweep() || settings.input !== "tap" || game !== "daily" || playMode !== "daily" || firstGame() || tip || tutMsg || gx || selected || !round().struck.includes(word)) return;
    if (store.get("umt.unstruck.swiped") || store.get("umt.unstruck.swipeTip") || crossedByHand(round()).length < 3) return;
    store.set("umt.unstruck.swipeTip", "1");
    tutSay("<b>Tip:</b> swipe sideways to cross off several.", { drop: true, small: true });
  }

  // ---- "Type a word" (a Friday special's grid 4) --------------------------------
  let guessDict = null, typingGuess = false, typedDraft = "", typedMsg = "";
  // The on-screen keyboard (no phone keyboard): each letter in its best color so far.
  const KB_ROWS = ["qwertyuiop", "asdfghjkl", "+zxcvbnm-"];
  function typedKeyboard(r, secret) {
    const rank = { correct: 3, present: 2, absent: 1 };
    const best = {};
    for (const g of r.guesses) feedback(g, secret).forEach((f, i) => { if ((rank[f] || 0) > (rank[best[g[i]]] || 0)) best[g[i]] = f; });
    const key = ch => ch === "+" ? `<button type="button" class="dp-kb-key is-wide" data-kb="enter">Enter</button>`
      : ch === "-" ? `<button type="button" class="dp-kb-key is-wide" data-kb="back" aria-label="Delete">&#9003;</button>`
      : `<button type="button" class="dp-kb-key${best[ch] ? ` is-${best[ch]}` : ""}" data-kb="${ch}">${ch.toUpperCase()}</button>`;
    // (Solved: its keys fade and the result takes their place, so the grid above doesn't move.)
    const over = r.solved ? `<strong class="dp-kbd-won" role="status">Solved in ${r.guesses.length}!</strong>` : "";
    return `<div class="dp-kbd${over ? " is-over" : ""}" id="dpKbd">${over}${KB_ROWS.map(row => `<div class="dp-kb-row">${[...row].map(key).join("")}</div>`).join("")}</div>`;
  }
  // With the keyboard on screen, shrink the cards until the grid, the words
  // typed so far and the keyboard all fit in the window.
  function kbdFit() {
    const screen = $("dailyPickScreen"), kbd = $("dpKbd");
    screen?.classList.toggle("has-kbd", !!kbd);
    if (kbd?.classList.contains("is-over")) return; // (as it was)
    if (!screen || !kbd) { screen?.style.removeProperty("--kbd-tile"); return; }
    const board = document.querySelector("#dailyPickRoot .dp-board");
    const rows = Math.ceil((board?.querySelectorAll(".dp-word").length || 16) / 4) + 1.45; // (the typing row is taller)
    // Start small, then share out the room left over (or take back any overflow).
    let tile = 40;
    for (let k = 0; k < 4; k++) {
      screen.style.setProperty("--kbd-tile", `${tile}px`);
      const gap = window.innerHeight - (kbd.getBoundingClientRect().bottom + window.scrollY + 8);
      const next = Math.max(30, Math.min(66, tile + Math.floor(gap / rows)));
      if (next === tile) break;
      tile = next;
    }
    window.scrollTo({ top: 0, behavior: "auto" });
  }
  // Only when the width changes (a phone's browser bars sliding in and out
  // change the height as you tap, and the grid shouldn't jump with them).
  let kbdW = window.innerWidth;
  window.addEventListener("resize", () => { if (Math.abs(window.innerWidth - kbdW) < 2) return; kbdW = window.innerWidth; requestAnimationFrame(kbdFit); });
  const typedDraftTiles = () => [0, 1, 2, 3, 4].map(i => `<span class="dp-type-slot${typedDraft[i] ? " is-filled" : i === typedDraft.length ? " is-next" : ""}">${(typedDraft[i] || "").toUpperCase()}</span>`).join("");
  function typedKey(k) {
    const r = round();
    if (!r || r.solved || puzzles[current]?.kind !== "typed") return;
    if (k === "enter") return typedSubmit();
    if (k === "back") typedDraft = typedDraft.slice(0, -1);
    else if (/^[a-z]$/.test(k) && typedDraft.length < 5) typedDraft += k;
    else return;
    typedMsg = "";
    const d = $("dpTypeDraft"), m = $("dpTypeMsg");
    if (d) d.innerHTML = typedDraftTiles();
    if (m) m.textContent = "";
    const reset = document.querySelector("[data-reset-marks]");
    if (reset) reset.outerHTML = resetButton(r);
  }
  function typedSubmit(event) {
    event?.preventDefault();
    const r = round();
    if (r.solved) return;
    const word = (event ? ($("dpTypeInput")?.value || "") : typedDraft).toLowerCase().replace(/[^a-z]/g, "");
    typedDraft = word;
    if (word.length !== 5) typedMsg = "Five letters, please.";
    else if (r.guesses.includes(word)) typedMsg = `You've guessed ${word.toUpperCase()} already.`;
    else if (puzzles[current].words.includes(word)) typedMsg = `${word.toUpperCase()} is on the board. Type another word.`;
    else if (!(guessDict || new Set(wordList)).has(word)) typedMsg = `${word.toUpperCase()} isn't in the word list.`;
    else {
      typedDraft = ""; typedMsg = "";
      selected = word;
      typingGuess = true;
      guessSelected();
      typingGuess = false;
      return;
    }
    // Not a word (or too short): the keyboard shakes and the note floats up
    // from the typing boxes, like "Lucky!".
    const kbd = $("dpKbd"), from = $("dpTypeDraft") || kbd;
    if (!kbd) return render();
    kbd.classList.remove("is-shake"); void kbd.offsetWidth; kbd.classList.add("is-shake");
    buzz(30);
    document.querySelectorAll(".dp-type-float").forEach(e => e.remove());
    const b = from.getBoundingClientRect();
    const el = document.createElement("div");
    el.className = "dp-lucky-float dp-type-float";
    el.textContent = typedMsg;
    el.style.left = "50%";
    el.style.top = `${b.top}px`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
    typedMsg = "";
  }

  // Climb's 2-word warm-up: both words are the secret, so whichever is picked first is right.
  // (The pick is saved as the guess, so the grid shows the same after a reload.)
  function climbWarmup(pick) {
    if (!climb() || !puzzles?.[0]) return;
    const first = state.rounds[0]?.guesses[0];
    if (first || (pick && current === 0)) puzzles[0].answer = first || pick;
  }
  function guessSelected() {
    const r = round();
    // "Type a word": only a typed word is a guess (never a picked card).
    if (puzzles[current]?.kind === "typed" && !typingGuess) { if (selected) { selected = ""; render(); } return; }
    if (!selected || r.solved) return;
    if (puzzles[current]?.kind === "neg" && r.struck.includes(selected)) return;
    if (!coachCanGuess()) return;
    coachBeforeGuess();
    if (game === "match" && !state.startedAt) matchBegin(); // (the 5 minutes can't be skipped: a first guess starts them)
    const coachGuess = !!coach;
    firstStep("guess");
    if (playMode === "daily" && game === "daily" && !coachGuess) track("own-guess"); // (a guess of their own, not one the tutorial walks them through)
    if (playMode === "daily" && totalGuesses() === 0) { track("started"); if (REF_VIA) track(`via-${REF_VIA}-play`); }
    if (state.adPuzzle) track("adpuzzle-guessed");
    climbWarmup(selected);
    const at = stepAt();
    stepCross(r, at);
    r.guesses.push(selected);
    if (at) {
      logStep(`${at}-guess`);
      if (r.guesses.length > (at === "t1" ? 2 : 1)) logStep(`${at}-again`);
      if (selected === puzzles[current].answer) logStep(`${at}-solved`);
    }
    if (selected === puzzles[current].answer) {
      luckyCheck(r);
      r.solved = true;
      if (playMode === "daily") track(`solved-grid-${current + 1}`);
      // The clock when this grid was solved: its own time is the gap since
      // the grid before.
      r.solvedAt = Math.round(elapsed());
      if (allSolved()) stopClock();
      advanceTimer = setTimeout(nextPuzzle, state.solveTut && calm() ? 1200 : game === "speed" && !climb() ? SPEED_ADVANCE_MS : ADVANCE_MS); // (Climb: the Daily's pace)
    } else {
      if (!r.struck.includes(selected) && puzzles[current].words.includes(selected)) r.struck.push(selected);
      if (puzzles[current].kind === "themes") setTimeout(wrongX, 30);
      // Out of guesses: the grid is lost, and the secret is shown.
      const cap = capOf();
      // A player's first day: hitting the limit only shows a note, and they play on.
      if (cap && r.guesses.length >= cap && survival()) {
        // Survival: out of guesses costs a life; the grid ends and the next one
        // comes up. The last life lost ends the run.
        r.solved = true;
        r.lost = true;
        r.capped = true;
        r.lostScore = r.guesses.length;
        r.solvedAt = Math.round(elapsed());
        if (livesLeft() <= 0) {
          state.timeUp = true;
          track("survival-out", `${survivedCount()} grids`);
          stopClock();
        } else track(`survival-life-${survLives() - livesLeft()}`);
        if (allSolved()) stopClock();
        advanceTimer = setTimeout(nextPuzzle, ADVANCE_MS + 1200);
      } else if (cap && r.guesses.length >= cap && firstDay()) {
        if (!r.graced) { r.graced = true; if (playMode === "daily") track(`grace-grid-${current + 1}`); }
      } else if (cap && r.guesses.length >= cap) {
        r.solved = true;
        r.lost = true;
        r.capped = true;
        r.lostScore = cap + CAP_PENALTY;
        r.solvedAt = Math.round(elapsed());
        if (playMode === "daily") track(`lost-grid-${current + 1}`);
        if (game === "daily") { stopClock(); advanceTimer = HELD; }
        else { if (allSolved()) stopClock(); advanceTimer = setTimeout(nextPuzzle, ADVANCE_MS + 900); }
      }
    }
    selected = "";
    if (r.solved) decided = { r, at: Date.now() };
    elimCheck();
    if (puzzles[current]?.kind === "neg") negAfterPick(r);
    save();
    if (TEST_SITE && settings.autoX && !["typed", "neg"].includes(puzzles[current]?.kind) && !r.solved) setTimeout(() => autoCross(r), 1350);
    if (game === "speed" && !survival() && !climb() && !negative()) {
      // Two seconds off, shown on the clock.
      const clock = $("dpClock");
      clock?.classList.remove("is-penalty");
      void clock?.offsetWidth;
      clock?.classList.add("is-penalty");
      showClock();
      if (state.timeUp) return;
    }
    revealing = true;
    render();
    revealing = false;
    if (coachGuess) coachAfterGuess();
    if (tip) tipAfterGuess();
    maybeGuessTip();
    tutAfterGuess();
  }

  // Themes: each hint's text shrinks until it fits its box (no word split,
  // nothing cut off); the big one above them stays on one line.
  function fitHints() {
    const over = el => el.scrollWidth > el.clientWidth + 0.5 || el.scrollHeight > el.clientHeight + 0.5;
    document.querySelectorAll("#dailyPickScreen .dp-hint-slot b, #dailyPickScreen .dp-hint-now b").forEach(el => {
      const big = !!el.closest(".dp-hint-now");
      el.classList.remove("is-split");
      let size = big ? 20 : 13;
      el.style.fontSize = `${size}px`;
      while (size > (big ? 11 : 9) && over(el)) el.style.fontSize = `${size -= 0.5}px`;
      // A word too long even then (on a small phone): it may break, with a hyphen.
      if (!big && over(el)) {
        el.classList.add("is-split");
        size = 11;
        el.style.fontSize = `${size}px`;
        while (size > 8 && over(el)) el.style.fontSize = `${size -= 0.5}px`;
      }
    });
  }
  // Themes: a wrong guess gives no feedback, just a big red X for a moment.
  function wrongX() {
    $("dpWrongX")?.remove();
    const el = document.createElement("div");
    el.id = "dpWrongX";
    el.className = "dp-wrong-x";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = `<svg viewBox="0 0 100 100"><path d="M20 20 80 80M80 20 20 80" fill="none" stroke="currentColor" stroke-width="13" stroke-linecap="butt"/></svg>`;
    // Over the word grid itself.
    const box = document.querySelector("#dailyPickScreen .dp-board")?.getBoundingClientRect();
    if (box) Object.assign(el.style, { inset: "auto", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    ($("dailyPickScreen") || document.body).appendChild(el);
    setTimeout(() => el.remove(), 1050);
  }

  // One row per puzzle: a white square per wrong guess, then the green one.
  // On the end screen, the day before something special: what's coming.
  function tomorrowTease() {
    if (game !== "daily" || playMode !== "daily" || DEMO || !state || state.date !== today()) return "";
    const next = addDays(state.date, 1), themes = dayThemes(next), week = speedWeek(next);
    const what = themes ? `${isSunday(next) ? `${themes[0].short} Sunday` : themeDayName(next)}`
      : next === week && !eventPaused(week) ? `a new event, ${weekName(week)}` : "";
    return what ? `<div class="dp-next-theme">Tomorrow: <b>${what}</b></div>` : "";
  }
  // The Sunday themes of the day being played (Daily or a past one), if any.
  const dayThemes_ = () => ((game === "daily" || game === "archive") && playMode !== "practice" && state ? dayThemes(state.date) : null);
  function shareText() {
    const link = ARCHIVE ? `${location.origin}/` : location.origin + location.pathname.replace(/index\.html$/, "");
    if (negative()) {
      const n = totalGuesses();
      return [`Unstruck Negative #${G().number(state.date)}`, `Lasted ${n} ${n === 1 ? "pick" : "picks"}`,
        state.rounds.slice(1).map((r, i) => `Grid ${i + 1}: ${(settings.colorblind ? "🟧" : "🟩").repeat(r.guesses.length)} ${r.guesses.length}`).join("\n"), link].join("\n");
    }
    if (climb()) {
      const green = settings.colorblind ? "🟧" : "🟩";
      return [
        `Unstruck ${climbName(state.date)} #${G().number(state.date)}`,
        `${totalGuesses()} guesses`,
        state.rounds.slice(1).map((r, i) => `${CLIMB_SIZES[i + 1]} words: ${"⬜".repeat(Math.max(0, r.guesses.length - 1))}${green} ${r.guesses.length}`).join("\n"),
        link
      ].join("\n");
    }
    if (game === "speed" && survival()) {
      const solved = survivedCount();
      return [
        `Unstruck Survival #${G().number(state.date)}`,
        solved === SURVIVAL_GRIDS ? `Survived all ${SURVIVAL_GRIDS} grids!` : `Survived ${solved} ${solved === 1 ? "grid" : "grids"}`,
        state.rounds.filter(r => r.solved).map(r => (r.lost ? "🟥" : settings.colorblind ? "🟧" : "🟩")).join(""),
        link
      ].join("\n");
    }
    if (game === "speed") {
      const solved = solvedCount();
      const streak = computeStats().current;
      return [
        `${G().title} #${G().number(state.date)}`,
        solved === SPEED_GRIDS ? `${solved}/${SPEED_GRIDS} grids, ${formatTime(speedLeft())} to spare` : `${solved}/${SPEED_GRIDS} grids in 3:00`,
        state.rounds.map(r => (r.solved ? (settings.colorblind ? "🟧" : "🟩") : "⬜")).join(""),
        `Guesses: ${totalGuesses()}`,
        ...(streak >= 5 ? [`🔥 ${streak}-day streak`] : []),
        link
      ].join("\n");
    }
    const green = settings.colorblind ? "🟧" : "🟩";
    const rows = state.rounds.map((r, i) => `${gridLabel(i)}: ${r.lost ? `🟥 lost`
      // Won by elimination: every guess was a miss, then the secret was left.
      // (Unless the secret itself was picked, in Pick two's last two.)
      : ELIM_KINDS.includes(puzzles[i].kind) && !r.guesses.includes(puzzles[i].answer) ? `${"⬜".repeat(r.guesses.length)}${green} ${r.guesses.length}`
      : `${"⬜".repeat(r.guesses.length - 1)}${green} ${r.guesses.length}`}`);
    const diff = totalGuesses() - G().par;
    const verdict = `${golfTerm(diff)} (${totalGuesses()}; ${diff === 0 ? "even" : `${diff > 0 ? "+" : "-"}${Math.abs(diff)}`} par)`;
    const streak = computeStats().current;
    const unit = G().unit;
    return [
      `${G().title} #${G().number(state.date)}${dayThemes_() ? ` · ${themeDayName(state.date)}: ${themesLine(dayThemes_())}` : ""}${game === "archive" ? " (from the archive)" : ""}`,
      ...rows,
      ...(() => { const bz = game === "daily" ? bonusResult(state.date) : null; return bz?.special ? [`Christmas special: ${bz.n} points`] : bz ? [`Bonus ${bonusLabel(bz.kind).toLowerCase()}: ${"⬜".repeat(Math.max(0, bz.n - 1))}${green} ${bz.n}`] : []; })(),
      `Total: ${verdict}`,
      ...(timerOff() ? [] : [`Time: ${formatTime(elapsed())}`]),
      // The streak only once it's worth bragging about.
      ...(streak >= 5 && game !== "archive" ? [`🔥 ${streak}-${unit} streak`] : []),
      // The Daily's link carries the score, so a friend's start screen can say
      // "A friend scored 8 today." (ref=share: counted apart).
      game === "daily" ? `${link}?ref=share&g=${totalGuesses()}` : link
    ].join("\n");
  }

  // ---- Autopilot and Pick two -----------------------------------------------
  // The words the game may still guess: not struck out, not guessed, not the secret.
  const elimCandidates = () => {
    const { words, answer } = puzzles[current];
    const r = round();
    return words.filter(w => w !== answer && !r.struck.includes(w) && !r.guesses.includes(w));
  };

  // Nothing left to guess: solved if the secret is still in, lost if it was
  // struck out. Returns true when that just finished the grid.
  function elimCheck() {
    const r = round();
    if (r.solved || !ELIM_KINDS.includes(puzzles[current].kind) || elimCandidates().length) return false;
    r.solved = true;
    r.lost = r.struck.includes(puzzles[current].answer);
    r.solvedAt = Math.round(elapsed());
    selected = "";
    if (allSolved()) stopClock();
    advanceTimer = setTimeout(nextPuzzle, ADVANCE_MS);
    return true;
  }

  // Pick two's offer: two words the game may guess. It stays put until one
  // of them is guessed or struck out. Once four or fewer words are left (and
  // the secret isn't struck out), the secret can be one of the two.
  function ensureOffer() {
    const r = round();
    const { kind, answer } = puzzles[current];
    if (kind !== "choice") return;
    const left = elimCandidates();
    // Down to 4 words or fewer (the secret among them, not struck out), the
    // secret can be offered too.
    if (left.length <= 3 && !r.struck.includes(answer)) left.push(answer);
    const want = Math.min(2, left.length);
    const keep = (r.offer || []).filter(w => left.includes(w));
    if (keep.length === want && (r.offer || []).length === want) return;
    const pool = left.filter(w => !keep.includes(w));
    while (keep.length < want) keep.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    r.offer = keep;
    save();
  }

  // Autopilot, on every clock tick: counts down, and guesses when it's time.
  // The countdown follows the game clock, so it pauses whenever the clock does.
  function autoTick() {
    if (!SET_GAMES.includes(game) || playMode !== "daily" || !runningSince) return;
    const r = round();
    if (puzzles[current]?.kind !== "auto" || r.solved || advanceTimer) return;
    if (r.autoDue == null) r.autoDue = elapsed(); // the first guess comes straight away
    const left = r.autoDue - elapsed();
    if (left <= 0) return autoGuess();
    const count = $("dpAutoCount");
    const n = String(Math.ceil(left / 1000));
    if (count && count.textContent !== n) {
      count.textContent = n;
      count.classList.remove("is-tick");
      void count.offsetWidth;
      count.classList.add("is-tick");
    }
  }

  function autoGuess() {
    const r = round();
    const left = elimCandidates();
    if (!left.length) { if (elimCheck()) { save(); render(); } return; }
    r.autoDue = elapsed() + autoGap(r.guesses.length + 1);
    selected = left[Math.floor(Math.random() * left.length)];
    guessSelected();
  }

  // A small stylized clock (face, hands, a crown on top), drawn in the text color.
  const CLOCK_ICON = `<svg class="dp-clock-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><circle cx="8" cy="9" r="5.6" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8 6.2V9l1.9 1.3M6.6 1.6h2.8M8 1.6v1.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  // The Share button's label: a share icon (box with an arrow) and the word.
  const SHARE_LABEL = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>Share`;

  // The phone's own share sheet (WhatsApp, Messages, Instagram, ...) where
  // there is one; otherwise the result is copied for pasting anywhere.
  async function share(button) {
    track("shared");
    const sent = await shareOut(shareText(), button, SHARE_LABEL);
    // Only a share that went through (or a copied link, where the phone
    // has no share sheet) unlocks Speed; closing the sheet doesn't.
    if (sent && passOn() && game === "daily" && playMode === "daily" && !speedPassOwn()) {
      store.set(SPEED_PASS_KEY, speedWeek(today()));
      track("speed-unlock-share");
      const slot = $("dpBonusSlot");
      if (slot) { slot.innerHTML = eventsCard(); slot.querySelector('[data-game="speed"]')?.classList.add("is-new"); }
      setMoveHash();
    }
  }

  // ---- Move your progress (Settings) -------------------------------------------
  // "Get a code" sends this browser's saved games (only Unstruck's own keys)
  // to the server under a 6-letter code; "Bring it here" in the other browser
  // fetches them once. Days played in either place are kept; the leaderboard
  // name comes along; anything else this browser already has stays as it is.
  const xferMsg = t => { if ($("dpXferMsg")) $("dpXferMsg").innerHTML = t; };
  // The code is copied as soon as it arrives. iPhones only allow copying
  // during the tap itself, so the copy starts at the tap with the code still
  // on its way (a ClipboardItem that waits for it), with plain copying as the
  // fallback elsewhere.
  function xferGet() {
    let give, fail;
    const codeText = new Promise((ok, no) => { give = ok; fail = no; });
    let copied = Promise.resolve(false);
    try {
      if (window.ClipboardItem && navigator.clipboard?.write) {
        copied = navigator.clipboard.write([new ClipboardItem({ "text/plain": codeText.then(t => new Blob([t], { type: "text/plain" })) })]).then(() => true, () => false);
      }
    } catch (e) { /* not supported here */ }
    codeText.catch(() => {});
    xferMake(give, fail, copied);
  }
  async function xferMake(give, fail, copied) {
    const out = {};
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^umt\./.test(k) && !PER_BROWSER.test(k)) out[k] = localStorage.getItem(k); } } catch (e) { return xferMsg("This browser won't share its saved games."); }
    if (!Object.keys(out).length) { fail(); return xferMsg("Nothing to move yet: play a game first."); }
    xferMsg("Making a code…");
    try {
      const res = await boardPost("transfer", { device: boardDevice() || "anonymousbrowser0000", data: JSON.stringify(out) });
      if (res.error) { fail(); return xferMsg(res.error); }
      const shown = `${res.code.slice(0, 3)}-${res.code.slice(3)}`;
      give(shown);
      $("dpXferCode").textContent = shown;
      const ok = (await copied) || (await copyText(shown).catch(() => false));
      xferMsg(`${ok ? "<b>Copied!</b> " : ""}In your other browser (or Home Screen icon), open Settings and ${ok ? "paste" : "enter"} this code. It works once, for ${res.minutes} minutes.${ok ? "" : " Tap the code to copy it."}`);
      track("transfer-code");
    } catch (e) { fail(); xferMsg("Couldn't reach the server. Try again in a bit."); }
  }
  // Tapping the code copies it again.
  async function xferCopyAgain() {
    const t = $("dpXferCode")?.textContent;
    if (!t) return;
    const ok = await copyText(t).catch(() => false);
    xferMsg(ok ? "<b>Copied!</b> Paste it in Settings in your other browser." : "Couldn't copy here: type the code in instead.");
  }
  async function xferClaim(event) {
    event.preventDefault();
    const code = ($("dpXferInput").value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length !== 6) return xferMsg("Codes have 6 letters and numbers, like K7P-4QX.");
    xferMsg("Bringing it over…");
    try {
      const res = await boardPost("claim", { device: boardDevice() || "anonymousbrowser0000", code });
      if (res.error) return xferMsg(res.error);
      const data = JSON.parse(res.data);
      for (const [k, v] of Object.entries(data)) {
        if (!/^umt\./.test(k) || typeof v !== "string") continue;
        const have = localStorage.getItem(k);
        if (k === "umt.unstruck.device" || have === null) { localStorage.setItem(k, v); continue; }
        if (/history/i.test(k)) { // both places' days, each day's own result
          try { const a = JSON.parse(have) || {}, b = JSON.parse(v) || {}; for (const d of Object.keys(b)) if (!(d in a)) a[d] = b[d]; localStorage.setItem(k, JSON.stringify(a)); } catch (e) { /* keep this one */ }
        }
      }
      track("transfer-claim");
      xferMsg("Done! Loading your progress…");
      setTimeout(() => location.reload(), 700);
    } catch (e) { xferMsg("Couldn't reach the server. Try again in a bit."); }
  }

  // ---- Accounts (test site for now) ---------------------------------------------
  // Optional: sign in with a code sent by email, pick a username, and the same
  // progress (streak, stats, badges, leaderboard name) is on every device.
  // Supabase holds it: its Auth for the sign-in, and two tables (made by
  // supabase/schema.sql). Each save is the same set of umt.* keys the "Move your
  // progress" code carries, merged the same way: every day played on either
  // side, the badges of both, and the account's leaderboard id.
  const acct = { user: null, name: "", step: "email", email: "", msg: "", busy: false, savedAt: 0, nameTry: "", reload: false };
  let sbc = null, sbLoad = null;
  const ACCT_SKIP = /^umt\.unstruck\.(seen\.|demo)/;
  const accountsOn = () => TEST_SITE && !DEMO;
  const sbReady = () => !!(SB_URL && SB_KEY && SB_LIB);
  const escA = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // The Supabase library, loaded only when it's needed (a sign-in, or a saved session).
  function sbClient() {
    if (!sbReady()) return Promise.resolve(null);
    if (sbc) return Promise.resolve(sbc);
    return sbLoad || (sbLoad = new Promise(resolve => {
      const s = document.createElement("script");
      s.src = SB_LIB;
      s.async = true;
      s.onload = () => {
        try {
          sbc = window.supabase.createClient(SB_URL, SB_KEY, { auth: { storageKey: SB_AUTH_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
          sbc.auth.onAuthStateChange(acctAuthChange);
        } catch (e) { sbc = null; }
        resolve(sbc);
      };
      s.onerror = () => { sbLoad = null; resolve(null); };
      document.head.appendChild(s);
    }));
  }
  // (Supabase asks for no awaited calls inside this callback: the work runs just after.)
  function acctAuthChange(event, session) {
    const was = acct.user?.id;
    acct.user = session?.user || null;
    if (acct.user && acct.user.id !== was) setTimeout(acctSignedIn, 0);
    if (!acct.user && was) { acct.name = ""; acct.step = "email"; acctRender(); }
  }
  async function acctSignedIn() {
    const c = sbc;
    if (!c || !acct.user) return;
    acct.step = "loading";
    acctRender();
    try {
      const { data } = await c.from("profiles").select("username").eq("id", acct.user.id).maybeSingle();
      acct.name = data?.username || "";
    } catch (e) { /* offline: try the save anyway */ }
    acct.reload = (await acctSync()) || acct.reload;
    acct.step = acct.name ? "done" : "name";
    if (acct.name && acct.reload) return acctReload();
    acctRender();
  }
  function acctDump() {
    const out = {};
    try {
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^umt\./.test(k) && !ACCT_SKIP.test(k)) out[k] = localStorage.getItem(k); }
    } catch (e) { /* storage blocked */ }
    return out;
  }
  // This device's keys, plus the account's: days from both, badges from both,
  // and the account's leaderboard id. Anything else: this device's, if it has one.
  function acctMerge(local, cloud) {
    const out = { ...local };
    for (const [k, v] of Object.entries(cloud || {})) {
      if (typeof v !== "string" || !/^umt\./.test(k) || ACCT_SKIP.test(k)) continue;
      const have = local[k];
      if (have == null || k === "umt.unstruck.device") { out[k] = v; continue; }
      if (have === v) continue;
      try {
        const a = JSON.parse(have), b = JSON.parse(v);
        if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a)) continue;
        if (k === BADGE_KEY) out[k] = JSON.stringify({ ...b, ...a, open: [...new Set([...(b.open || []), ...(a.open || [])])], pick: a.pick || b.pick || 0 });
        else if (/history/i.test(k) || k === SURVEY_KEY) out[k] = JSON.stringify({ ...b, ...a });
      } catch (e) { /* not JSON: keep this device's */ }
    }
    return out;
  }
  // Read the account's save, merge it in here, and save the merge back.
  // Resolves true when something here changed (so the page should reload).
  let acctSyncing = null;
  function acctSync() {
    if (acctSyncing) return acctSyncing;
    acctSyncing = (async () => {
      const c = sbc, id = acct.user?.id;
      if (!c || !id) return false;
      const { data, error } = await c.from("saves").select("data").eq("user_id", id).maybeSingle();
      if (error) return false;
      const local = acctDump(), merged = acctMerge(local, data?.data);
      let changed = false;
      for (const [k, v] of Object.entries(merged)) if (local[k] !== v) { try { localStorage.setItem(k, v); changed = true; } catch (e) { /* full */ } }
      let days = 0;
      try { days = Object.keys(JSON.parse(merged[HISTORY_KEY] || "{}")).length; } catch (e) { /* none */ }
      const { error: e2 } = await c.from("saves").upsert({ user_id: id, data: merged, days, updated_at: new Date().toISOString() });
      if (!e2) acct.savedAt = Date.now();
      return changed;
    })().catch(() => false);
    acctSyncing.finally(() => { acctSyncing = null; });
    return acctSyncing;
  }
  let acctTimer = 0;
  function acctSoon() {
    if (!acct.user || !acct.name) return;
    clearTimeout(acctTimer);
    acctTimer = setTimeout(acctSync, 1500);
  }
  function acctReload() {
    try {
      if (Date.now() - Number(sessionStorage.getItem("umt-acct-reload") || 0) < 20000) { acct.reload = false; return acctRender(); }
      sessionStorage.setItem("umt-acct-reload", String(Date.now()));
    } catch (e) { /* no session storage: reload once anyway */ }
    acct.msg = "Loading your progress…";
    acctRender();
    setTimeout(() => location.reload(), 600);
  }
  function acctSay(t) {
    acct.msg = t;
    const m = document.querySelector("#dpAcct .dp-acct-msg");
    if (m) m.innerHTML = t;
  }
  function acctRender() {
    const box = $("dpAcctBody");
    if (!box) return;
    const note = t => `<p class="dp-setting-note">${t}</p>`;
    const row = (id, input, btn) => `<form class="dp-xfer-row" id="${id}">${input}<button type="submit" class="dp-next dp-xfer-btn">${btn}</button></form>`;
    let h;
    if (!sbReady()) h = note("Accounts aren't switched on yet.");
    else if (acct.step === "loading") h = note("Loading your account…");
    else if (acct.user && !acct.name) h = note("Last step: pick a username. It's your name on the leaderboard too.")
      + row("dpAcctNameForm", `<input id="dpAcctName" class="dp-acct-in" maxlength="16" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="Username" value="${escA(acct.nameTry)}">`, "Save");
    else if (acct.user) h = note(`Signed in as <b>${escA(acct.name)}</b>. Your streak, stats and badges are saved to your account.`)
      + `<div class="dp-xfer-row"><button type="button" class="dp-link" id="dpAcctOut">Sign out</button></div>`;
    else if (acct.step === "code") h = note(`We emailed a code to <b>${escA(acct.email)}</b>. Enter it here (or tap the link in the email).`)
      + row("dpAcctCodeForm", `<input id="dpAcctCode" class="dp-acct-in is-code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="Code" aria-label="Code from the email">`, "Sign in")
      + `<div class="dp-xfer-row"><button type="button" class="dp-link" id="dpAcctBack">Use a different email</button></div>`;
    else h = note("Keep your streak, stats and badges on any device, and get a username.")
      + row("dpAcctEmailForm", `<input id="dpAcctEmail" class="dp-acct-in" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="Email" value="${escA(acct.email)}" aria-label="Email">`, "Send code");
    box.innerHTML = `${h}<p class="dp-setting-note dp-acct-msg" aria-live="polite">${acct.msg}</p>`;
  }
  async function acctSubmit(event) {
    const f = event.target;
    if (!f.closest?.("#dpAcct")) return;
    event.preventDefault();
    if (acct.busy) return;
    acct.busy = true;
    try {
      const c = await sbClient();
      if (!c) return acctSay("Couldn't reach the account server. Try again in a bit.");
      if (f.id === "dpAcctEmailForm") {
        const email = ($("dpAcctEmail").value || "").trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return acctSay("That doesn't look like an email address.");
        acctSay("Sending…");
        const { error } = await c.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname } });
        if (error) return acctSay(error.status === 429 ? "Too many tries. Wait a minute, then try again." : "Couldn't send the code. Try again in a bit.");
        acct.email = email;
        acct.step = "code";
        acct.msg = "";
        track("account-code-sent");
        acctRender();
        $("dpAcctCode")?.focus();
      } else if (f.id === "dpAcctCodeForm") {
        const token = ($("dpAcctCode").value || "").replace(/\D/g, "");
        if (token.length < 6) return acctSay("Enter the code from the email.");
        acctSay("Checking…");
        const { error } = await c.auth.verifyOtp({ email: acct.email, token, type: "email" });
        if (error) return acctSay("That code didn't work. Check it, or send a new one.");
        acct.msg = "";
        track("account-signed-in"); // the sign-in itself goes on in acctAuthChange
      } else if (f.id === "dpAcctNameForm") {
        const name = ($("dpAcctName").value || "").trim();
        acct.nameTry = name;
        if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) return acctSay("3 to 16 letters, numbers or _ (no spaces).");
        acctSay("Saving…");
        // The leaderboard's own name check first (it turns down rude names).
        const board = await boardPost("name", { device: boardDevice(), name }).catch(() => ({}));
        if (board.error) return acctSay(board.error);
        const { error } = await c.from("profiles").insert({ id: acct.user.id, username: name });
        if (error) return acctSay(error.code === "23505" ? "That username is taken. Try another." : "Couldn't save. Try again in a bit.");
        acct.name = name;
        acct.step = "done";
        acct.msg = "";
        track("account-created");
        acct.reload = (await acctSync()) || acct.reload;
        if (acct.reload) return acctReload();
        acctRender();
      }
    } finally { acct.busy = false; }
  }
  async function acctClick(event) {
    if (event.target.closest("#dpAcctBack")) { acct.step = "email"; acct.msg = ""; acctRender(); return; }
    if (event.target.closest("#dpAcctOut")) {
      await acctSync();
      try { await sbc?.auth.signOut({ scope: "local" }); } catch (e) { /* signed out here anyway */ }
      Object.assign(acct, { user: null, name: "", step: "email", msg: "Signed out. Your progress stays on this device too.", savedAt: 0 });
      track("account-signed-out");
      acctRender();
    }
  }
  function acctInit() {
    if (!accountsOn() || !$("dpAcct")) return;
    $("dpAcct").hidden = !sbReady();
    $("dpAcct").addEventListener("submit", acctSubmit);
    $("dpAcct").addEventListener("click", acctClick);
    acctRender();
    // A saved session, or back from the email's link: sign in quietly.
    let has = false;
    try { has = !!localStorage.getItem(SB_AUTH_KEY) || /access_token=|error_description=/.test(location.hash) || /[?&]code=/.test(location.search); } catch (e) { /* blocked */ }
    if (has) sbClient();
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") acctSoon(); });
  }
  // From the results: open Settings at the Account box.
  function acctOpen() {
    openSettings();
    setTimeout(() => { $("dpAcct")?.scrollIntoView({ block: "center" }); $("dpAcctEmail")?.focus({ preventScroll: true }); }, 50);
  }

  // ---- "Add to Home Screen" hint ------------------------------------------------
  // Once a player has finished on 2+ days, on their phone's own browser: a
  // small card with their phone's steps. Shown on at most 2 days; "Got it"
  // ends it for good, and so does opening Unstruck from the home screen.
  const HOME_KEY = "umt.unstruck.homeHint";
  // Opened from a Home Screen icon (its own app window on iPhone).
  const IN_HOME_APP = (() => { try { return navigator.standalone === true || matchMedia("(display-mode: standalone)").matches; } catch (e) { return false; } })();
  const FROM_HOME = IN_HOME_APP || (() => { try { return new URLSearchParams(location.search).get("ref") === "homescreen"; } catch (e) { return false; } })();
  // On iPhone, a Home Screen icon is a separate app with its own storage, and
  // it opens the link it was added from. So on the Daily's results, the link
  // carries this browser's progress (#move=..., read by unstruck/index.html),
  // and an icon added from here starts with the streak, stats and unlocks.
  // (The address bar only shows the site's name, and Share sends a clean link.)
  function setMoveHash() {
    if (!isIOS() || IN_HOME_APP || IN_APP || !standalonePage() || DEMO) return;
    try {
      const out = {};
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^umt\./.test(k) && !PER_BROWSER.test(k)) out[k] = localStorage.getItem(k); }
      const enc = btoa(unescape(encodeURIComponent(JSON.stringify(out)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      history.replaceState(null, "", `${location.pathname}${location.search}#move=${enc}`);
    } catch (e) { /* too big or blocked: no hand-off */ }
  }
  function clearMoveHash() {
    try { if (/^#move=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* fine */ }
  }
  // With a mouse, the words say "click" instead of "tap".
  const mouse = () => !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;
  const clk = html => mouse() ? String(html).replace(/\bTap\b/g, "Click").replace(/\btap\b/g, "click") : html;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = () => /Android/.test(navigator.userAgent);
  const inAppBrowser = () => /FBAN|FBAV|Instagram|Reddit|Snapchat|Line\/|TikTok|musical_ly|Twitter|LinkedIn|GSA\//i.test(navigator.userAgent);
  const SHARE_GLYPH = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" style="vertical-align:-2px"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  function homeHint() {
    if (END_SCREEN_ON) return ""; // (the first-day tour says it instead)
    if (game !== "daily" || playMode !== "daily" || DEMO || !standalonePage() || !over()) return "";
    if (!(isIOS() || isAndroid()) || IN_HOME_APP || IN_APP) return "";
    // From the first finished day (ad visitors often only have the one).
    if (Object.keys(loadHistory()).length < 1) return "";
    let h;
    try { h = JSON.parse(localStorage.getItem(HOME_KEY) || "{}"); } catch (e) { return ""; }
    if (h.done) return "";
    h.days = h.days || [];
    if (!h.days.includes(today())) {
      if (h.days.length >= 2) return "";
      h.days.push(today());
      try { localStorage.setItem(HOME_KEY, JSON.stringify(h)); } catch (e) { return ""; }
      track("homescreen-hint-shown");
    }
    // The steps for this phone and this browser. (The Share button on the
    // results shares the score's text, which has no "Add to Home Screen".)
    const ua = navigator.userAgent;
    const iosOther = /CriOS/.test(ua) ? "Chrome" : /FxiOS/.test(ua) ? "Firefox" : /EdgiOS/.test(ua) ? "Edge" : /OPiOS|OPT\//.test(ua) ? "Opera" : /DuckDuckGo/.test(ua) ? "DuckDuckGo" : "";
    // One quiet line, low on the page, with a ✕ to drop it.
    const steps = !isIOS() ? `<b>⋮</b> → Add to Home screen` : `<b>Share</b> ${SHARE_GLYPH} → Add to Home Screen`;
    void iosOther;
    // Inside an app's browser (Reddit, Instagram...): a return visit opens in
    // the real browser, where this progress isn't, so say that first.
    const app = /Reddit/i.test(ua) ? "the Reddit app" : "this app";
    const line = inAppBrowser() ? `Playing in ${app}? Open <b>playunstruck.com</b> in your browser to keep your streak.`
      : `Tip: add Unstruck to your Home Screen: ${steps}`;
    return `<div class="dp-home-hint is-mini"><span>${line}</span><button type="button" class="dp-home-x" data-home-hint aria-label="Hide this tip">✕</button></div>`;
  }

  // Under Share on the Daily's results: the week's events, each with its day
  // (a Sunday's own themes, the weekly Speed, Friday's bonus grid 4).
  // A new week's event glows in the table until the player opens it (Play or Rules).
  const EVENT_SEEN_KEY = "umt.unstruck.eventSeen";
  function eventsCard() {
    if (game !== "daily" || playMode !== "daily" || DEMO || !state || rookie()) return "";
    const t = today();
    const dow = new Date(`${t}T12:00:00Z`).getUTCDay();
    const next = day => addDays(t, (day - dow + 7) % 7); // today, if it's that day
    const fri = next(5), themes = dayThemes(t), bonus = fridaySpecial(fri);
    let done = null;
    try { done = (JSON.parse(localStorage.getItem(GAMES.sunday.historyKey)) || {})[t]; } catch (e) { /* none */ }
    let sped = null;
    try { sped = (JSON.parse(localStorage.getItem(GAMES.speed.historyKey)) || {})[GAMES.speed.period()]; } catch (e) { /* none */ }
    // One small table: what's on this week, and a Play button where there's something to play.
    const row = (cls, name, value) => `<div class="dp-evt-row${cls}"><span class="dp-evt-k">${name}</span><span class="dp-evt-v">${value}</span></div>`;
    const play = (which, label, cls = "dp-evt-go") => `<button type="button" class="${cls}" data-game="${which}">${label}</button>`;
    const name = bonus ? (TRY_KINDS[bonus.kind] || bonus.label) : "";
    // A twist with a test round: its name opens the rules and a practice grid.
    const kind = bonus && TRY_KINDS[bonus.kind] ? `<button type="button" class="dp-evt-try" data-try="${bonus.kind}">${name} <small>(try me)</small></button>` : name;
    const rows = `
      ${tourneyNow() ? ""
        : row(!sped && !eventPaused() && store.get(EVENT_SEEN_KEY) !== speedWeek(today()) ? " is-fresh" : "", "Weekly event:", eventPaused() ? `<span>${weekName()} <span class="dp-evt-soon">(tomorrow)</span></span>` : `${weekName()}${sped ? play("speed", isClimb(speedWeek(today())) ? `${sped.guesses} guesses` : isNeg(speedWeek(today())) ? `${sped.score} ${sped.score === 1 ? "pick" : "picks"}` : `${sped.score} ${sped.score === 1 ? "grid" : "grids"}`, "dp-evt-done") : play("speed", "Play")}`)}
      ${specialRow(row)}
      ${themes ? row(" is-today", "Sunday theme:", themesLine(themes)) : ""}
      ${!bonus ? "" : row(fri === t ? " is-today" : "", "Friday special 4th grid", fri !== t ? kind
        : done ? play("sunday", `${name}: ${done.score} ${done.score === 1 ? "guess" : "guesses"}`, "dp-evt-done") : `${kind}${play("sunday", "Play")}`)}
`;
    return `<div class="dp-events">${tourneyNow() ? tourneyCard() : ""}${rows.trim() ? `<div class="dp-evt">${rows}</div>` : ""}</div>`;
  }

  // ---- The result as an image (Instagram, TikTok, stories) ----------------------
  // 1080x1920, the main part in the middle 1080x1350 so a 4:5 crop keeps it.
  // Drawn and shared in the same tap (iPhones only share during the tap).
  function resultImage() {
    const W = 1080, H = 1920, c = document.createElement("canvas");
    c.width = W; c.height = H;
    // Drawn on a second canvas first, then centered top to bottom.
    const d = document.createElement("canvas"); d.width = W; d.height = H;
    const x = d.getContext("2d");
    const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    const ink = "#f1ece2", muted = "#a39d92", green = settings.colorblind ? "#f5793a" : "#4f9b5c", gold = settings.colorblind ? "#3d8fd9" : "#d9a63a", gray = "#55514a";
    x.fillStyle = "#1b1a18"; x.fillRect(0, 0, W, H);
    const rr = (px, py, w, h, r, fill) => { x.beginPath(); x.roundRect ? x.roundRect(px, py, w, h, r) : x.rect(px, py, w, h); x.fillStyle = fill; x.fill(); };
    const text = (t, px, py, size, color, weight = 700, align = "center", spacing = 0) => { x.font = `${weight} ${size}px ${FONT}`; x.fillStyle = color; x.textAlign = align; x.textBaseline = "alphabetic"; try { x.letterSpacing = `${spacing}px`; } catch (e) { /* older browsers */ } x.fillText(t, px, py); try { x.letterSpacing = "0px"; } catch (e) { /* fine */ } };
    let y = 0;
    // The logo: three struck tiles and the one left standing.
    const s = 74, g = 12, lx = W / 2 - s - g / 2;
    [[0, 0], [1, 0], [0, 1]].forEach(([i, j]) => { rr(lx + i * (s + g), y + j * (s + g), s, s, 16, "#3a3733"); rr(lx + i * (s + g) + 16, y + j * (s + g) + s / 2 - 4, s - 32, 8, 4, "#e5484d"); });
    rr(lx + s + g, y + s + g, s, s, 16, green);
    x.strokeStyle = "#fff"; x.lineWidth = 9; x.lineCap = "round"; x.lineJoin = "round"; x.beginPath(); x.moveTo(lx + s + g + 20, y + s + g + 38); x.lineTo(lx + s + g + 33, y + s + g + 51); x.lineTo(lx + s + g + 56, y + s + g + 24); x.stroke();
    y += 2 * s + g + 110;
    text("UNSTRUCK", W / 2, y, 92, ink, 900, "center", 8);
    const day = new Date(`${DEMO && game === "daily" ? today() : state.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
    y += 62; text(`#${G().number(state.date)} · ${day}`, W / 2, y, 38, muted, 500);
    const theme = dayThemes_();
    if (theme) { y += 64; text(`${themeDayName(state?.date)} · ${themesLine(theme)}`, W / 2, y, 36, gold, 700); }
    // The score.
    const diff = totalGuesses() - G().par;
    y += theme ? 230 : 250; text(String(totalGuesses()), W / 2, y, 230, ink, 900);
    y += 62; text("GUESSES", W / 2, y, 34, muted, 800, "center", 6);
    y += 74; text(`${golfTerm(diff)} (${diff === 0 ? "even" : relToPar(diff)} vs par ${G().par})`, W / 2, y, 44, diff <= 0 ? green : gold, 800);
    // Each grid: a gray square per miss, then the green one.
    y += 70;
    state.rounds.forEach((r, i) => {
      y += 96;
      const n = r.guesses.length, size = Math.min(56, Math.floor(520 / Math.max(1, n)) - 8);
      text(`Grid ${i + 1}`, 150, y, 38, muted, 700, "left");
      for (let k = 0; k < n; k++) rr(320 + k * (size + 8), y - 46 + (56 - size) / 2, size, size, 10, r.lost ? "#e5484d" : k === n - 1 ? green : gray);
      text(String(n), W - 150, y, 44, ink, 900, "right");
    });
    y += 110; text(`Time ${formatTime(elapsed())}`, W / 2, y, 40, muted, 700);
    const streak = computeStats().current;
    if (streak >= 2 && !DEMO) { y += 64; text(`🔥 ${streak}-day streak`, W / 2, y, 40, ink, 700); }
    y += 150; text("playunstruck.com", W / 2, y, 48, gold, 900);
    const cx = c.getContext("2d");
    cx.fillStyle = "#1b1a18"; cx.fillRect(0, 0, W, H);
    cx.drawImage(d, 0, Math.round((H - (y + 20)) / 2));
    return c;
  }
  function shareImage(button) {
    track("shared-image");
    let file;
    try {
      const url = resultImage().toDataURL("image/png");
      const bin = atob(url.split(",")[1]), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      file = new File([bytes], `unstruck-${G().number(state.date)}.png`, { type: "image/png" });
    } catch (e) { button.textContent = "Couldn't make the image"; return; }
    if (navigator.canShare?.({ files: [file] })) {
      navigator.share({ files: [file] }).catch(() => { /* closed the sheet */ });
      return;
    }
    // No sharing files here (most computers): download it instead.
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    button.textContent = "Saved!";
    setTimeout(() => { button.textContent = "Share as image"; }, 2500);
  }

  // The phone's share sheet, else the clipboard; the button says which.
  async function shareOut(text, button, label) {
    // In the app: the phone's own share sheet (Android's app browser has none).
    const sheet = IN_APP && window.Capacitor?.Plugins?.Share;
    if (sheet) {
      try { await sheet.share({ text }); return true; } catch (e) { if (/cancel/i.test(e?.message || "")) return false; }
    }
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return true;
      } catch (e) {
        if (e && e.name === "AbortError") return false; // closed the share sheet
      }
    }
    const copied = await copyText(text);
    button.textContent = copied ? "Copied!" : "Couldn't copy";
    setTimeout(() => { button.innerHTML = label; }, 2500);
    return copied;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // Older browsers, or no clipboard permission: copy from a hidden field.
      const field = document.createElement("textarea");
      field.value = text;
      field.setAttribute("readonly", "");
      field.style.cssText = "position:fixed;opacity:0;top:0;left:0";
      document.body.appendChild(field);
      field.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
      field.remove();
      return ok;
    }
  }

  function nextPuzzle() {
    advanceTimer = null;
    tipClear();
    current = firstUnsolved();
    selected = "";
    render();
    if (over()) return;
    maybeAnnounceRule();
    // Behind a new grid's rule card the flip would go unseen: it waits for "Got it".
    if (ruleOpen()) flapPending = true;
    else flapIn();
  }
  let flapPending = false;

  // A new grid comes up like a split-flap departures board: each tile flips
  // down and its letters spin through the alphabet before settling, left to
  // right, row by row.
  function flapIn() {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    // Letters spin only on word grids; flags and paints just flip.
    const spinning = !puzzles[current].kind || puzzles[current].kind === "arrows";
    const letters = "abcdefghijklmnopqrstuvwxyz";
    document.querySelectorAll("#dailyPickRoot .dp-word").forEach((button, i) => {
      const word = button.dataset.word;
      const delay = (i % 4) * 45 + Math.floor(i / 4) * 90;
      button.style.setProperty("--flap-delay", `${delay}ms`);
      button.classList.add("is-flap");
      button.addEventListener("animationend", () => button.classList.remove("is-flap"), { once: true });
      const text = button.querySelector(".dp-card-word");
      const finalHtml = text?.innerHTML;
      if (!spinning || !text) return;
      let frame = 0;
      const frames = 8;
      const spin = () => {
        if (!text.isConnected || button.dataset.word !== word) return;
        frame++;
        if (frame >= frames) { text.innerHTML = finalHtml; return; }
        text.textContent = frame >= frames ? word
          : [...word].map((c, k) => (k < frame - 2 ? c : letters[Math.floor(Math.random() * 26)])).join("");
        if (frame < frames) setTimeout(spin, 50);
      };
      text.textContent = [...word].map(() => letters[Math.floor(Math.random() * 26)]).join("");
      setTimeout(spin, delay);
    });
  }

  // ---- A new grid's rule ---------------------------------------------------
  // Grids 2 and 3 change what the feedback shows, so as each starts a short
  // card says how, once per day. The clock waits while it's up.
  const RULES = {
    oneletter: () => `Today this grid shows feedback for <b>just one letter</b> per guess, in turn: your 1st guess shows letter 1, the 2nd shows letter 2, and so on (the 6th goes back to letter 1). Colors mean the same as on grid 1.`,
    split: () => `Letters in the word show <span class="dp-help-chip" style="background:${SPLIT_FILL}"></span> half ${colorName("hit")}, half ${colorName("near")} &ndash; you won't know if they're in the right spot. Gray means not in the word.`,
    counts: () => `You only see <i class="dp-rule-count is-correct">2</i> how many letters are in the right spot and <i class="dp-rule-count is-present">1</i> how many are in the wrong spot &ndash; not which ones.`
  };
  const SPEED_RULE = `You have <b>3 minutes</b> to solve as many of this week's ${SPEED_GRIDS} grids as you can. Every grid has full feedback, like grid 1.</p>
      <p>Every guess costs <b>2 seconds</b>, right or wrong. The clock starts when you press Start.`;
  const CLIMB_RULE = `${CLIMB_SIZES.length} grids that grow: <b>${CLIMB_SIZES[0]} words</b>, then ${CLIMB_SIZES.slice(1, -1).join(", ")} and <b>${CLIMB_SIZES[CLIMB_SIZES.length - 1]}</b>.</p>
      <p>The first grid is a 2-word warm-up: <b>both words are right</b>, and it doesn't count. From the second on, the feedback goes like the Daily's grids, over and over: <b>full colors</b>, <b>split colors</b>, <b>counts only</b>, then again.</p>
      <p>No clock and no guess limit. Your score is your <b>total guesses</b>: fewer is better. You can leave anytime and pick up where you left off.`;
  // Climb's start card: no rules (they're behind the Rules button in the events table).
  const CLIMB_START = `<span class="dp-tn-ready">Are you ready?</span></p><p class="dp-tn-ready-sub">These are going to get bigger! Take all the time you need, no timer for this one. You can leave any time and come back where you left off.`;
  const survivalRule = () => survLives() === 1 ? `How many grids can you survive?</p>
      <p>You have <b>one life</b>. Grids 1-3 give you <b>5 guesses</b>, grids 4-6 <b>4</b>, grids 7-9 <b>3</b>, and every grid after that just <b>2</b>. Miss one and the run is over. Your score is how many grids you solved.</p>
      <p>No clock, so take your time. You can leave anytime and pick up right where you left off.` : `How many grids can you survive?</p>
      <p>You have <b>3 lives</b> and <b>3 guesses</b> per grid. Miss a grid and you lose a life and move on to the next. Lose all 3 lives and the run is over. Your score is how many grids you solved.</p>
      <p>No clock, so take your time. You can leave anytime and pick up right where you left off.`;
  const ruleOpen = () => !!$("dpRule") && !$("dpRule").hidden;

  // The Weekly's grids each get their own card, once a week, as they start.
  // Each comes with a worked example in a red box: a secret, a guess, and
  // why each tile came out the way it did.
  const fbName = f => ({ correct: `<b data-c="hit">${colorName("hit")}</b>`, present: `<b data-c="near">${colorName("near")}</b>`, absent: "<b>gray</b>" })[f];
  const WEEKLY_RULES = {
    typed: () => `<p>The secret is one of the 16 words, but you <b>don't pick a card</b> here: <b>type any 5-letter word</b> in the box and press Enter.</p>
      <p>Words on the board can't be typed. Tap cards to cross them off, or press <b>Auto cross off</b>. When one card is left, press the green <b>Solve!</b> button to win. A wrong one costs +1.</p>`,
    big: () => `<p>A <b>big grid</b>: 18 words instead of 16, with the full colors of grid 1.</p>
      <p>${fbName("correct")}: right letter, right spot.<br>${fbName("present")}: in the word, another spot.<br><b>Gray</b>: not in the word.</p>`,
    small: () => `<p>A <b>small grid</b>: just 12 words, but you only get the <b>counts</b>, like grid 3: how many letters are in the right spot ${countChip("X", "correct")} and in the wrong spot ${countChip("Y", "present")}, not which ones.</p>`,
    flags: () => {
      const demo = ["absent", "correct", "correct", "present", "absent", "correct"].map(f => `<span class="dp-cell is-${f}"></span>`).join("");
      return `<p>Find the secret <b>flag</b>. Each flag is cut into a grid of colors. Guess one, and each cell shows how that color compares with the secret flag (shades count as the same color):</p>
        <p>${fbName("correct")}: the secret has the same color in that cell.<br>${fbName("present")}: the secret has that color, in another cell.<br><b>Gray</b>: the secret has none of that color.</p>
        <div class="dp-example"><div class="dp-example-title">Example</div>
          <div class="dp-demo"><span class="dp-fb-grid is-demo" style="--cols:3">${demo}</span></div>
          <p>The two ${colorName("hit")} cells in the top row: the secret flag has those exact colors there. The ${colorName("near")} cell: that color is in the secret flag, just somewhere else. The gray cells: colors the secret flag doesn't have at all.</p>
        </div>`;
    },
    colors: () => {
      const mix = (c, a, b) => `<span class="dp-mix">${paintRow(c, "dp-paints dp-paints-inline")} ${PAINTS[c].name} = ${PAINTS[a].name} + ${PAINTS[b].name}</span>`;
      // Worked example; the feedback is computed by the game's own rule.
      const secret = "NKBNW";
      const guess = "RWPYO";
      const fb = paintFeedback(guess, secret);
      const why = [
        "red is part of the pink there",
        "no white there, but there's white in other spots",
        "purple shares blue with the blue there",
        "no yellow anywhere in the secret",
        "orange shares red with a pink in another spot"
      ];
      const row = (code, marks) => `<span class="dp-ex-row">${[...code].map((c, i) => `<span class="dp-ex-cell"><i style="background:${PAINTS[c].hex}"></i>${marks ? `<b class="is-${marks[i]}"></b>` : ""}<small>${i + 1}</small></span>`).join("")}</span>`;
      return `<p>Each row is five paints: <b>red</b>, <b>yellow</b>, <b>blue</b>, <b>white</b>, <b>black</b>, or a mix of two (black never mixes):</p>
        <div class="dp-mixes">${mix("O", "R", "Y")}${mix("P", "R", "B")}${mix("G", "Y", "B")}${mix("N", "R", "W")}${mix("C", "Y", "W")}${mix("L", "B", "W")}</div>
        <p>For each paint you guess:<br>${fbName("correct")}: it has a color in common with the secret's paint <b>in that spot</b> (it's that color, part of its mix, or a mix sharing one of its colors).<br>${fbName("present")}: it has a color in common with a paint <b>in another spot</b>.<br><b>Gray</b>: nothing in common with the secret.</p>
        <div class="dp-example"><div class="dp-example-title">Example</div>
          <div class="dp-ex-line"><span>Secret</span>${row(secret)}</div>
          <div class="dp-ex-line"><span>Guess</span>${row(guess, fb)}</div>
          <ol class="dp-ex-why">${[...guess].map((c, i) => `<li><b>${PAINTS[c].name[0].toUpperCase() + PAINTS[c].name.slice(1)}</b> is ${fbName(fb[i])}: ${why[i]}.</li>`).join("")}</ol>
        </div>`;
    },
    arrows: () => {
      const secret = "blade";
      const guess = "crane";
      const fb = arrowFeedback(guess, secret);
      const say = (g, a, f) => (f === "same" ? `${g.toUpperCase()} is right` : `the secret's ${a.toUpperCase()} comes ${f === "left" ? "before" : "after"} ${g.toUpperCase()}`);
      return `<p>Words again, but no colors. Under each letter of your guess, an arrow points to where the secret's letter in that spot is in the alphabet:</p>
        <p><b>←</b> it comes earlier (toward A).<br><b>→</b> it comes later (toward Z).<br><b>–</b> it's the right letter.</p>
        <div class="dp-example"><div class="dp-example-title">Example: the secret is BLADE</div>
          <div class="dp-demo"><div class="dp-row">${fb.map((f, i) => `<span class="dp-tile dp-arrow-tile is-${f}">${guess[i]}<small>${ARROWS[f]}</small></span>`).join("")}</div></div>
          <ol class="dp-ex-why">${fb.map((f, i) => `<li><b>${guess[i].toUpperCase()} ${ARROWS[f]}</b> ${say(guess[i], secret[i], f)}.</li>`).join("")}</ol>
        </div>`;
    },
    oneletter: () => {
      const secret = "blade";
      const guesses = ["crane", "slate", "flame"];
      const row = (g, k) => `<div class="dp-row">${feedback(g, secret).map((f, i) => `<span class="dp-tile is-${i === k ? f : "hidden"}">${g[i]}</span>`).join("")}</div>`;
      const said = (g, k) => {
        const f = feedback(g, secret)[k];
        return `${g[k].toUpperCase()} is ${fbName(f)}: ${f === "correct" ? "right letter, right spot" : f === "present" ? "in the word, another spot" : "not in the word"}`;
      };
      return `<p>Find the secret word, but each guess shows feedback for <b>just one letter</b>, in turn: your 1st guess shows letter 1, the 2nd shows letter 2, and so on. The 6th guess goes back to letter 1.</p>
        <p>${fbName("correct")}: right letter, right spot.<br>${fbName("present")}: in the word, another spot.<br><b>Gray</b>: not in the word.</p>
        <div class="dp-example"><div class="dp-example-title">Example: the secret is BLADE</div>
          <div class="dp-ex-rows">${guesses.map((g, k) => row(g, k)).join("")}</div>
          <ol class="dp-ex-why">${guesses.map((g, k) => `<li><b>${g.toUpperCase()}</b> shows letter ${k + 1}: ${said(g, k)}.</li>`).join("")}</ol>
        </div>`;
    },
    auto: () => `<p>You don't pick words here. <b>The game guesses for you</b>: straight away, then every 10 seconds, it guesses a random word that <b>isn't struck out</b> and <b>isn't the secret</b>, and shows its feedback. A big red number counts down to the next one.</p>
      <p>Tap words to <b>strike them out</b> as you rule them out, so they're never guessed. Tap again to bring one back.</p>
      <div class="dp-example"><div class="dp-example-title">How it ends</div>
        <ol class="dp-ex-why">
          <li><b>Solved</b> when the secret is the only word left that's neither struck out nor guessed.</li>
          <li>Your <b>score</b> is how many words the game guessed, so strike fast.</li>
          <li><b>Lost</b> if you've struck out the secret and there's nothing left to guess (counts as ${LOST_SCORE}).</li>
        </ol>
      </div>`,
    choice: () => `<p>You don't pick from the whole grid here. Under it, the game <b>offers two words</b>, never ones you've struck out, and not the secret, until only four or fewer words are left: then the secret can be one of them. Pick one, and you get its feedback; then you're offered the next two.</p>
      <p>Tap words to <b>strike them out</b> as you rule them out, so they're never offered. Tap again to bring one back.</p>
      <div class="dp-example"><div class="dp-example-title">How it ends</div>
        <ol class="dp-ex-why">
          <li><b>Solved</b> when you pick the secret, or when it's the only word left that's neither struck out nor guessed.</li>
          <li>Your <b>score</b> is how many words you guessed.</li>
          <li><b>Lost</b> if you've struck out the secret and there's nothing left to offer (counts as ${LOST_SCORE}).</li>
        </ol>
      </div>`
  };

  // Each Daily rule's full card shows once per device; days after that just
  // get the banner. Anyone who has finished a day before has seen them.
  const RULES_SEEN_KEY = "umt.unstruck.rulesSeen";
  // A newly introduced rule (Arrows on grid 3): the full card once per
  // device, whatever days were played before; the banner after that.
  function newRuleSeen(mode) {
    try {
      const seen = JSON.parse(localStorage.getItem(RULES_SEEN_KEY)) || {};
      if (seen[mode]) return true;
      seen[mode] = 1;
      localStorage.setItem(RULES_SEEN_KEY, JSON.stringify(seen));
    } catch (e) { /* private mode: show it */ }
    return false;
  }

  function ruleSeen(mode) {
    try {
      const seen = JSON.parse(localStorage.getItem(RULES_SEEN_KEY)) || {};
      if (seen[mode]) return true;
      if (Object.values(JSON.parse(localStorage.getItem(HISTORY_KEY)) || {}).some(d => !d.easy)) return true; // (after an easy first day, grids 2 and 3 are still new)
      seen[mode] = 1;
      localStorage.setItem(RULES_SEEN_KEY, JSON.stringify(seen));
    } catch (e) { /* private mode: show it */ }
    return false;
  }

  // A new Daily grid's banner: "Grid 2" and one line on its feedback. It
  // drops in over the board and leaves by itself; play goes on underneath.
  const BANNER_LINES = {
    full: () => `<span class="dp-help-chip" style="background:var(--dp-hit)"></span> right spot <span class="dp-help-chip" style="background:var(--dp-near)"></span> wrong spot`,
    split: () => `<span class="dp-help-chip" style="background:${SPLIT_FILL}"></span> in the word, spot not shown`,
    counts: () => `Only counts: <i class="dp-rule-count is-correct">2</i> right spot <i class="dp-rule-count is-present">1</i> wrong spot`,
    oneletter: () => `One letter per guess: 1st, 2nd, 3rd…`,
    arrows: () => `Arrows: <b>←</b> earlier <b>→</b> later <b>–</b> right letter`
  };
  // Grids 1-3 of the Daily, for players who've seen their rule before: a
  // small card over the middle of the grid with an example guess (game
  // words, a different one each day), which then shrinks into the
  // GRID n/3 label up top.
  const BANNER_EXAMPLES = {
    full: [["grid", "cabc"]],
    split: [["grid", "cscs"]],
    counts: [["grid", "11"]]
  };
  const BANNER_TEXT = {
    full: () => `${cap(colorName("hit"))} right spot, ${colorName("near")} wrong spot`,
    split: () => `${cap(colorName("hit"))} or ${colorName("near")}, you don't know which`,
    counts: ex => `${ex[1][0]} right spot, ${ex[1][1]} wrong spot. Not which letters.`
  };
  function bannerExample(mode) {
    const list = BANNER_EXAMPLES[mode];
    const ex = list[hash(`${state?.date}:${current}`) % list.length];
    const kind = { a: "correct", b: "present", c: "absent" };
    const tiles = mode === "counts"
      ? `<span class="dp-ban-word">${ex[0].toUpperCase()}</span>${countChip(ex[1][0], "correct")}${countChip(ex[1][1], "present")}`
      : [...ex[0]].map((l, i) => ex[1][i] === "s" ? `<span class="dp-say-tile" style="background:${SPLIT_FILL}">${l.toUpperCase()}</span>` : `<span class="dp-say-tile is-${ex[1][i] === "o" ? "absent" : kind[ex[1][i]]}">${l.toUpperCase()}</span>`).join("");
    return `${themeBadge()}<span class="dp-ban-row">${tiles}<span class="dp-ban-n">${current + 1}/${puzzles.length}</span></span><span class="dp-ban-r">${BANNER_TEXT[mode](ex)}</span>${capLine() ? `<span class="dp-ban-cap">${capLine()}</span>` : ""}`;
  }
  // A Sunday theme grid's words: said wherever the grid is announced.
  const themeBadge = () => (puzzles[current]?.theme ? `<span class="dp-ban-theme">${puzzles[current].theme.label}</span>` : "");
  const themeSuffix = () => (puzzles[current]?.theme ? ` · ${puzzles[current].theme.label}` : "");
  let bannerTimer = null;
  function showBanner() {
    const banner = $("dpBanner");
    if (!banner) return;
    const mode = puzzles[current].mode;
    const example = game === "daily" && BANNER_EXAMPLES[mode];
    banner.classList.remove("is-showing", "is-leaving", "is-ex", "is-fly");
    banner.style.transform = banner.style.opacity = "";
    banner.innerHTML = game === "bonus" ? (current ? `<b>Grid ${current}/${SPECIAL_GRIDS}</b><span>${current === 1 ? "Now it counts. Good luck!" : "Fewer points is better."}</span>` : `<b>Practice grid</b><span>This one doesn't count.</span>`) : example ? bannerExample(mode) : `<b>Grid ${current + 1}${themeSuffix()}</b><span>${BANNER_LINES[mode]()}</span>${capLine() ? `<span class="dp-ban-cap">${capLine()}</span>` : ""}`;
    banner.hidden = false;
    banner.classList.toggle("is-ex", !!example);
    // Over the middle of the grid (the drop zone for the older banner).
    const target = (example ? document.querySelector("#dailyPickRoot .dp-board") : null) || $("dpDrop");
    const t = target?.getBoundingClientRect(), box = banner.offsetParent?.getBoundingClientRect();
    if (t && box) banner.style.top = `${Math.round(t.top - box.top + t.height / 2 - banner.offsetHeight / 2)}px`;
    void banner.offsetWidth;
    banner.classList.add("is-showing");
    $("dailyPickScreen")?.classList.toggle("is-bannered", !!example);
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => example ? flyBanner() : hideBanner(), (example ? 1900 : 2200) + (puzzles[current]?.theme ? 800 : 0));
  }
  // Shrinks into the GRID n/3 label, which lights up as it lands.
  function flyBanner() {
    const banner = $("dpBanner"), label = document.querySelector("#dpTitle .dp-title-grid");
    clearTimeout(bannerTimer);
    $("dailyPickScreen")?.classList.remove("is-bannered");
    if (!banner || banner.hidden) return;
    if (!label || matchMedia("(prefers-reduced-motion: reduce)").matches) return hideBanner(true);
    const b = banner.getBoundingClientRect(), l = label.getBoundingClientRect();
    const dx = l.left + l.width / 2 - (b.left + b.width / 2), dy = l.top + l.height / 2 - (b.top + b.height / 2);
    banner.classList.remove("is-showing");
    banner.style.transform = "translateX(-50%)";
    void banner.offsetWidth;
    banner.classList.add("is-fly");
    banner.style.transform = `translate(${dx}px, ${dy}px) translateX(-50%) scale(.1)`;
    banner.style.opacity = "0";
    setTimeout(() => { label.classList.add("is-lit"); setTimeout(() => label.classList.remove("is-lit"), 650); }, 360);
    bannerTimer = setTimeout(hideBanner, 560);
  }

  // A tap on the banner sends it off early.
  function hideBanner(quick) {
    const banner = $("dpBanner");
    clearTimeout(bannerTimer);
    $("dailyPickScreen")?.classList.remove("is-bannered");
    if (!banner || banner.hidden) return;
    if (!quick) { banner.hidden = true; banner.classList.remove("is-showing", "is-leaving", "is-fly"); banner.style.transform = banner.style.opacity = ""; return; }
    banner.classList.add("is-leaving");
    bannerTimer = setTimeout(hideBanner, 180);
  }

  function maybeAnnounceRule() {
    if (game === "bonus") { // its siren card already said the rules
      state.announced = state.announced || [];
      if (!isSpecial(state.date) || over() || round().guesses.length || state.announced[current]) return;
      state.announced[current] = true;
      save();
      return showBanner();
    }
    const r = round();
    // A Daily grid with an unusual rule (a day's swap, like one-letter
    // feedback) always gets the full card with its worked example, like the
    // Experimental grids, and the clock waits until it's closed.
    const special = dailyLike() && !["full", "split", "counts"].includes(puzzles[current].mode) && !!WEEKLY_RULES[puzzles[current].mode];
    const rule = SET_GAMES.includes(game) ? WEEKLY_RULES[puzzles[current].kind]?.()
      : special ? WEEKLY_RULES[puzzles[current].mode]()
      : game === "speed" ? (current === 0 ? (climb() ? CLIMB_START : negative() ? NEG_RULE.replace(/^<p>|<\/p>$/g, "") : survival() ? survivalRule() : SPEED_RULE) : null)
      : game === "match" ? (current === 0 && !state.startedAt ? matchRule() : null) : RULES[puzzles[current].mode]?.();
    state.announced = state.announced || [];
    // A match's card shows until Start is pressed (its 5 minutes begin then, not before), even when they left with it up.
    if (playMode !== "daily" || r.guesses.length || (state.announced[current] && !(game === "match" && !state.startedAt)) || over()) return;
    if ((survival() || climb() || negative()) && current > 0) { state.announced[current] = true; save(); return showBanner(); }
    if (game === "match" && (current > 0 || state.startedAt)) { state.announced[current] = true; save(); return showBanner(); }
    // Grids 2 and 3: a short tip the first time, the banner after that.
    if (dailyLike() && !special && ["split", "counts"].includes(puzzles[current].mode)) {
      state.announced[current] = true;
      save();
      return ruleSeen(puzzles[current].mode) || shortTut() ? showBanner() : simpleFirst() ? tutGridStart(puzzles[current].mode) : tipStart(puzzles[current].mode);
    }
    // The Daily: a banner, or the full rule the first time it comes up.
    if (dailyLike() && (special ? newRuleSeen(puzzles[current].mode) : !rule || ruleSeen(puzzles[current].mode))) {
      state.announced[current] = true;
      save();
      return showBanner();
    }
    if (!rule) return;
    state.announced[current] = true;
    save();
    stopClock();
    $("dpRuleCard").dataset.sure = SET_GAMES.includes(game) || special ? "1" : "";
    $("dpRuleCard").innerHTML = `<div class="dp-rule-grid">${game === "speed" ? (climb() ? climbName(state.date) : negative() ? "Negative" : survival() ? `Survival · ${SURVIVAL_GRIDS} grids` : `Speed · ${SPEED_GRIDS} grids`) : game === "match" ? `${matchRun?.lab ? "Practice tournament" : `Tournament #${matchRun?.number || 1}`} · ${matchRun?.standin ? "Free grid" : "Match"}` : game === "sunday" ? `Friday special · Grid 4 · ${gridLabel(current)}` : `${SET_GAMES.includes(game) ? `Experimental · ${gridLabel(current)} · ` : ""}Grid ${current + 1} of ${puzzles.length}${special ? ` · ${KIND_INFO[puzzles[current].mode]?.label || ""} · new` : themeSuffix()}`}</div>
      <p>${rule}</p>
      <div class="dp-rule-foot"><button id="dpRuleClose" class="dp-next" type="button">${game === "match" ? "Start the clock" : game === "speed" ? "Start" : "Got it"}</button></div>`;
    $("dpRule").hidden = false;
    $("dpRuleClose").focus({ preventScroll: true });
    $("dpRuleCard").scrollTop = 0; // long cards start at the top
    requestAnimationFrame(updateRuleFade);
  }

  // The fade above the rule card's button only shows while there's more
  // text below to scroll to.
  function updateRuleFade() {
    const card = $("dpRuleCard");
    if (!card) return;
    card.classList.toggle("has-more", card.scrollHeight - card.scrollTop - card.clientHeight > 4);
  }

  // "Got it" asks once more before the rules go away.
  function askSure() {
    $("dpRuleClose").hidden = true;
    $("dpRuleClose").insertAdjacentHTML("afterend", `<div class="dp-sure" id="dpSure">
      <p>Are you sure you understand the rules?</p>
      <button id="dpRuleYes" class="dp-next" type="button">Yes, let's play</button>
      <button id="dpRuleBack" class="dp-link" type="button">Read them again</button></div>`);
    $("dpRuleYes").focus({ preventScroll: true });
    requestAnimationFrame(updateRuleFade);
    $("dpSure").scrollIntoView({ block: "nearest" });
  }

  function unaskSure() {
    $("dpSure")?.remove();
    $("dpRuleClose").hidden = false;
    $("dpRuleCard").scrollTop = 0;
  }

  function closeRule() {
    if (!ruleOpen()) return;
    $("dpRule").hidden = true;
    if (game === "match" && state && !state.startedAt && !over()) matchBegin();
    ruleDemoTimers.forEach(clearTimeout);
    $("dpRuleCard").classList.remove("is-demo");
    delete $("dpRuleCard").dataset.tap;
    startClock();
    if (flapPending) { flapPending = false; flapIn(); }
    maybeStartTip();
  }

  // Loads (or reloads, when the day or week has turned over) a game's
  // puzzles and saved progress into its slot.
  async function prepare(which) {
    const slot = slots[which];
    const period = GAMES[which].period();
    if (slot.puzzles && slot.state.date === period && (which === "speed" ? slot.lab === (labRun?.seed || "") : which === "match" ? slot.lab === matchRun?.seed : true)) return;
    const previous = game;
    game = which; // load() reads the game's own keys
    try {
      if (!wordList) {
        const text = await (await fetch(WORDS_URL)).text();
        wordList = [...new Set(text.split(/\s+/).map(w => w.toLowerCase()).filter(w => /^[a-z]{5}$/.test(w)))].sort();
      }
      if (which === "daily" || which === "archive") {
        slot.state = load();
        slot.puzzles = buildDay(wordList, period);
        // A past game, not begun: only the kinds of grid they've had so far.
        if (which === "archive" && !slot.state.rounds.some(r => r.guesses.length)) { const met = kindsMet(); slot.state.easy = met > 2 ? undefined : met === 2 ? 2 : true; }
        if (slot.state.easy) slot.puzzles = easyGrids(slot.puzzles, slot.state.easy);
        // Progress saved on an older version of a day's grids (words no
        // longer in them) starts the day over.
        const fits = slot.state.rounds.every((r, i) => [...r.guesses, ...r.struck].every(w => slot.puzzles[i]?.words.includes(w)));
        if (!fits) slot.state = { date: period, rounds: slot.puzzles.map(() => ({ guesses: [], struck: [], solved: false })), ...(slot.state.easy ? { easy: slot.state.easy } : {}) };
      } else if (which === "mini") {
        slot.puzzles = buildMini(wordList, period);
        slot.state = load(PUZZLE_COUNT);
      } else if (which === "twists") {
        slot.puzzles = buildTwists(wordList, period);
        slot.state = load(TWIST_KINDS.length);
      } else if (which === "speed") {
        slot.puzzles = buildSpeed(wordList, period);
        slot.state = load(slot.puzzles.length);
        slot.lab = labRun?.seed || "";
      } else if (which === "match") {
        slot.puzzles = buildMatch(wordList, matchRun.seed);
        slot.state = load(slot.puzzles.length);
        slot.lab = matchRun.seed;
        // Started on another device: its clock. Run out while away: over.
        if (!slot.state.startedAt && matchRun.startedAt) slot.state.startedAt = matchRun.startedAt;
        if (slot.state.startedAt && Date.now() - slot.state.startedAt >= MATCH_MS) slot.state.timeUp = true;
      } else if (which === "bonus") {
        // (A bonus game saved on an older grid of the day starts over, unless it was finished.)
        if (bonusKindOf(period) === "typed") await loadGuessDict();
        if (bonusKindOf(period) === "hints") await loadHintsBonus(period);
        slot.puzzles = buildBonus(wordList, period);
        slot.state = load(slot.puzzles.length);
        if (slot.state.rounds.some((r, i) => !r.solved && ![...r.guesses, ...r.struck].every(w => slot.puzzles[i].words.includes(w) || slot.puzzles[i].kind === "typed"))) slot.state = { date: period, rounds: slot.puzzles.map(() => ({ guesses: [], struck: [], solved: false })) };
      } else if (which === "sunday") {
        if (PIC_KINDS.includes(fridaySpecial(period)?.kind) && !catalog) {
          catalog = await (await fetch(`${MEDIA_URL}weekly.json`)).json();
          for (const kind of PIC_KINDS) if (catalog[kind]) catalog[kind].byId = Object.fromEntries(catalog[kind].items.map(item => [item.id, item]));
        }
        slot.puzzles = buildSunday(catalog, period, wordList);
        slot.state = load(1);
        if (fridaySpecial(period)?.kind === "typed") await loadGuessDict();
      } else {
        if (!catalog) {
          catalog = await (await fetch(`${MEDIA_URL}weekly.json`)).json();
          for (const kind of PIC_KINDS) if (catalog[kind]) catalog[kind].byId = Object.fromEntries(catalog[kind].items.map(item => [item.id, item]));
        }
        slot.puzzles = buildWeek(catalog, period, wordList);
        slot.state = load(slot.puzzles.length);
      }
    } finally {
      game = previous;
    }
  }

  async function open(which = game) {
    if (typeof which !== "string" || !GAMES[which]) which = "daily"; // e.g. a click event passed straight in
    applyColors(); // a theme day starts at midnight: dark from then
    if (!labNext) labRun = null; // any other way in leaves the test lab's run
    labNext = false;
    if (which === "speed" && (!speedUnlocked() || eventPaused())) which = "daily";
    if (which === "sunday" && !fridaySpecial(today())) which = "daily"; // only on the day
    if (which === "match" && !matchRun) which = "daily";
    if ((!WEEKLY_ENABLED && which === "weekly") || (!SPEED_ENABLED && which === "speed") || (!TWISTS_ENABLED && which === "twists") || (!MINI_ENABLED && which === "mini")) which = "daily";
    if (playMode === "practice") leavePractice();
    clearMoveHash();
    tipClear();
    closeChooser();
    if (window.showScreen) window.showScreen("dailyPickScreen");
    else $("dailyPickScreen").classList.add("active");
    document.body.classList.add("menu-mode");
    const root = $("dailyPickRoot");
    stopClock();
    clearTimeout(advanceTimer);
    advanceTimer = null;
    if (state) slots[game] = { puzzles, state, lab: slots[game]?.lab };
    if (!slots[which].puzzles || slots[which].state.date !== GAMES[which].period()) {
      root.textContent = which === "weekly" ? "Loading this week's puzzles…" : "Loading today's puzzles…";
    }
    try {
      await prepare(which);
    } catch (e) {
      root.innerHTML = `<div class="dp-board-note">Couldn't load the puzzles.<br><button type="button" class="dp-next" data-retry="${which}">Try again</button></div>`;
      bootDone();
      return;
    }
    game = which;
    ({ puzzles, state } = slots[which]);
    current = firstUnsolved();
    selected = "";
    render();
    // Once per page load: who this visit is, so the funnel can be read
    // properly (a reload after finishing can never "start").
    if (game === "daily" && playMode === "daily" && !loadTracked) {
      loadTracked = true;
      const kind = !introSeen() && !Object.keys(loadHistory()).length ? "new" : over() ? "finished" : totalGuesses() > 0 || (state.elapsed || 0) > 0 ? "inprogress" : "unplayed";
      track(`load-${kind}`);
      if (kind === "new") firstOpen();
      setTimeout(eventsRetry, 4000);
      setTimeout(pushSync, 3000);
      if (REF_VIA) track(`via-${REF_VIA}-open`);
      if (FRIEND) track("arrive-friend", `friend scored ${FRIEND.score}`);
      if (FROM_HOME) {
        track("arrive-homescreen");
        try { localStorage.setItem(HOME_KEY, JSON.stringify({ done: true, home: true })); } catch (e) { /* storage blocked */ }
      }
      if (AD_SOURCE) {
        // First time from this ad today: remember it, so the later steps count.
        let campaign = "";
        let content = "";
        try { const q = new URLSearchParams(location.search); campaign = (q.get("utm_campaign") || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32); content = (q.get("utm_content") || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32); } catch (e) { /* none */ }
        try { if (JSON.parse(localStorage.getItem(AD_KEY) || "null")?.day !== today()) localStorage.setItem(AD_KEY, JSON.stringify({ src: AD_SOURCE, campaign, content, day: today(), steps: {} })); } catch (e) { /* storage blocked */ }
        adTrack(`arrive-${kind}`);
      }
      seenPing("visit");
    }
    // The test lab page: always the lab, never the Daily.
    if (LAB_PAGE && TEST_SITE && which === "daily" && playMode === "daily") {
      splashDone = true;
      openLab();
      bootDone();
      return;
    }
    // Opening Unstruck shows the start screen first (not once the day is done).
    if (game === "daily" && playMode === "daily" && !splashDone && !over()) {
      splashDone = true;
      openSplash();
      setTimeout(maybeTourneyIntro, 1200); // (on top of the start screen)
      setTimeout(maybeTourneyNudge, 1400);
      bootDone();
      return;
    }
    if (which === "daily") { setTimeout(maybeTourneyIntro, 1000); setTimeout(maybeTourneyNudge, 1200); } // (the Daily is done, or its start screen was passed)
    beginPlay();
    bootDone();
  }

  // Off the start screen: the tutorial for newcomers, else the clock and the
  // grid's banner (or its rule, the first time).
  // A player's 4th day: the guess limits start to count, said once before grid 1.
  const CAPS_NEWS_KEY = "umt.unstruck.capsNews";
  const capsNewsDue = () => game === "daily" && playMode === "daily" && !DEMO && introSeen() && !store.get(CAPS_NEWS_KEY) && !!capOf(0)
    && Object.keys(loadHistory()).filter(d => d < state.date).length === 3 && !state.rounds.some(r => r.guesses.length);
  function capsNews() {
    store.set(CAPS_NEWS_KEY, "1");
    track("caps-news");
    const el = document.createElement("div");
    el.id = "dpCapsNews";
    el.className = "dp-survey";
    el.innerHTML = `<div class="dp-sv-card dp-sv-ask" role="dialog" aria-label="New today"><div class="dp-sv-h">New today</div>
      <p class="dp-sv-thanks">Max <b>${GRID_CAPS[0]}, ${GRID_CAPS[1]} and ${GRID_CAPS[2]}</b> guesses</p>
      <div class="dp-sv-pick"><button type="button" class="is-on" data-caps-ok>Got it</button></div></div>`;
    el.addEventListener("click", event => { if (event.target === el || event.target.closest("[data-caps-ok]")) { el.remove(); beginPlay(); } });
    ($("dailyPickScreen") || document.body).appendChild(el);
  }
  function beginPlay() {
    if (capsNewsDue()) return capsNews();
    const onb = game === "daily" && playMode === "daily" && !introSeen() ? onboardGroup() : "";
    if (onb === "solve" || onb === "short") return startSolveTut();
    if (game === "daily" && playMode === "daily" && easyStart()) easyDay();
    if (onb === "card") {
      // A: the opening card, then play (no tips).
      try { localStorage.setItem(INTRO_SEEN_KEY, "1"); } catch (e) { /* private mode */ }
      track("tutorial-start");
      return welcomeCard(() => { track("tutorial-done"); startClock(); maybeAnnounceRule(); });
    }
    if (onb === "new") {
      // C: no rules up front. Grid 1 says what to do in its guess spot; the rest comes
      // as they play (tutStart and the tut* functions).
      try { localStorage.setItem(INTRO_SEEN_KEY, "1"); } catch (e) { /* private mode */ }
      state.announced = state.announced || [];
      state.announced[0] = true;
      ruleSeen("full");
      save();
      tutStart();
      startClock();
      render();
      return;
    }
    if (dailyLike() && !introSeen()) {
      // New players learn on the real puzzle: tips on grid 1 as they play
      // (no practice round; it's only in How to play).
      const played = state.rounds?.some(r => r.guesses.length);
      const p = puzzles[0];
      if (!played && current === 0 && !p.kind && p.mode === "full") { startClock(); return startLiveCoach(); }
      try { localStorage.setItem(INTRO_SEEN_KEY, "1"); } catch (e) { /* private mode */ }
    }
    startClock();
    maybeAnnounceRule();
  }

  // ---- Experimental: pick Speed or the Flags / Colors / Arrows grids ----------
  // Each choice says whether it's already been played this day (or week).
  function playedNote(which) {
    const g = GAMES[which];
    let done = null;
    try { done = (JSON.parse(localStorage.getItem(g.historyKey)) || {})[g.period()]; } catch (e) { /* none */ }
    if (!done) return "";
    return which === "speed" ? `This week: ${done.score} ${done.score === 1 ? "grid" : "grids"}` : `This week: ${done.score} ${done.score === 1 ? "guess" : "guesses"}`;
  }

  function openChooser() {
    const option = (which, title, text) => `<button type="button" class="dp-choice" data-game="${which}">
      <b>${title}</b><span>${text}</span>${playedNote(which) ? `<em>${playedNote(which)}</em>` : ""}</button>`;
    $("dpChooseCard").innerHTML = `<div class="dp-rule-grid">Experimental</div>
      ${SPEED_ENABLED ? option("speed", "Speed", `3 minutes to solve as many of this week's ${SPEED_GRIDS} grids as you can`) : ""}
      ${WEEKLY_ENABLED ? option("weekly", "Flags · Colors · Arrows", "Three new kinds of grid, new every Monday") : ""}
      ${TWISTS_ENABLED ? option("twists", "One letter · Autopilot · Pick two", "Word grids with a twist: one letter of feedback at a time, guesses made for you, or a choice of two. New every Monday") : ""}
      ${MINI_ENABLED ? option("mini", "Unstruck 12", "Today's three kinds of grid, with 12 words instead of 16") : ""}
      <button type="button" class="dp-rate-open" id="dpRateOpen">★ Rate the grids</button>
      <button type="button" class="dp-link" id="dpChooseClose">Not now</button>`;
    $("dpChoose").hidden = false;
  }

  // ---- Rating the grids ------------------------------------------------------
  // 1 to 5 stars for each kind of grid, kept on this device, and shared as
  // text so the ratings can be sent back (WhatsApp, Messages, ...).
  const RATINGS_KEY = "umt.unstruck.ratings";
  const RATE_GROUPS = [
    ["Daily", [["grid1", "Grid 1 · full colors"], ["grid2", "Grid 2 · half colors"], ["grid3", "Grid 3 · counts"]]],
    ...(SPEED_ENABLED ? [["Speed", [["speed", "Speed"]]]] : []),
    ["Experimental 1", [["flags", "Flags"], ["colors", "Colors"], ["arrows", "Arrows"]]],
    ...(TWISTS_ENABLED ? [["Experimental 2", [["oneletter", "One letter"], ["auto", "Autopilot"], ["choice", "Pick two"]]]] : []),
    ...(MINI_ENABLED ? [["Experimental 3", [["mini", "Unstruck 12"]]]] : [])
  ];
  function loadRatings() {
    try { return JSON.parse(localStorage.getItem(RATINGS_KEY)) || {}; } catch (e) { return {}; }
  }

  function openRatings() {
    const ratings = loadRatings();
    const stars = key => [1, 2, 3, 4, 5].map(n => `<button type="button" class="dp-star${ratings[key] >= n ? " is-on" : ""}" data-rate="${key}" data-stars="${n}" aria-label="${n} star${n > 1 ? "s" : ""}">★</button>`).join("");
    $("dpChooseCard").innerHTML = `<div class="dp-rule-grid">Rate the grids</div>
      <div class="dp-rate-note">1 star = okay, 5 stars = great</div>
      ${RATE_GROUPS.map(([group, items]) => `<div class="dp-rate-group"><div class="dp-rate-head">${group}</div>
        ${items.map(([key, label]) => `<div class="dp-rate-row"><span>${label}</span><span class="dp-stars">${stars(key)}</span></div>`).join("")}</div>`).join("")}
      <button type="button" class="dp-next dp-brag" id="dpRateBrag">${SHARE_LABEL}</button>
      <button type="button" class="dp-link" id="dpRateBack">← Back</button>`;
    $("dpChooseCard").scrollTop = 0;
  }

  function rate(key, n) {
    const ratings = loadRatings();
    ratings[key] = ratings[key] === n ? 0 : n; // tapping the same star again clears it
    if (!ratings[key]) delete ratings[key];
    try { localStorage.setItem(RATINGS_KEY, JSON.stringify(ratings)); } catch (e) { /* private mode */ }
    if (ratings[key]) track(`rated-${key}-${n}`, `${key}: ${n} stars`);
    document.querySelectorAll(`.dp-star[data-rate="${key}"]`).forEach(star => star.classList.toggle("is-on", (ratings[key] || 0) >= +star.dataset.stars));
  }

  function ratingsText() {
    const ratings = loadRatings();
    const line = ([key, label]) => `${label}: ${ratings[key] ? `${ratings[key]}/5` : "not rated"}`;
    return ["Unstruck grid ratings (1 = okay, 5 = great)",
      ...RATE_GROUPS.flatMap(([group, items]) => ["", `${group}:`, ...items.map(line)])].join("\n");
  }

  function closeChooser() {
    if ($("dpChoose")) $("dpChoose").hidden = true;
  }

  // ---- Archive ---------------------------------------------------------------
  // Every past day, newest first; tap one to play its three grids.
  const prettyDay = date => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

  function showArchive() {
    const root = $("dailyPickRoot");
    if (!root) return;
    stopClock();
    clearTimeout(advanceTimer);
    advanceTimer = null;
    if (state) slots[game] = { puzzles, state, lab: slots[game]?.lab };
    $("dailyPickScreen").classList.remove("is-results");
    $("dpClock").hidden = true;
    $("dpTitle").innerHTML = `Unstruck <span class="dp-title-grid">Archive</span>`;
    const read = key => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { return {}; } };
    const played = read("umt.unstruck.archiveHistory");
    const onTheDay = read(HISTORY_KEY);
    const days = [];
    for (let d = addDays(today(), -1); d >= LAUNCH_DATE; d = addDays(d, -1)) days.push(d);
    const status = date => {
      const done = played[date];
      if (done) return `<em class="is-done">${done.score} guesses · ${golfTerm(done.score - DAY_PAR)}</em>`;
      const saved = read(`umt.unstruck.archive.${date}`);
      if (saved.rounds?.some(r => r.guesses.length)) return `<em>In progress</em>`;
      if (onTheDay[date]) return `<em>Played on the day: ${onTheDay[date].score}</em>`;
      return "";
    };
    root.innerHTML = `<div class="dp-archive">
      <p class="dp-archive-note">Past Dailies. Results here don't count toward your streak or stats.</p>
      ${days.length ? days.map(date => `<button type="button" class="dp-archive-day" data-archive-day="${date}">
        <b>#${puzzleNumber(date)}</b><span>${prettyDay(date)}</span>${status(date)}</button>`).join("")
        : `<p class="dp-archive-note">Nothing here yet: the first past day shows up tomorrow.</p>`}
      <a class="dp-link" href="/">Today's Unstruck →</a>
    </div>`;
    window.scrollTo(0, 0);
  }

  function playArchive(date) {
    archiveDate = date;
    open("archive");
  }

  // ---- Past games: the last few days, from the results --------------------
  function pastDays() {
    const days = [];
    for (let d = addDays(today(), -1); d >= LAUNCH_DATE && days.length < PAST_DAYS; d = addDays(d, -1)) days.push(d);
    return days;
  }
  function openPast() {
    track("past-open");
    const read = key => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { return {}; } };
    const replayed = read("umt.unstruck.archiveHistory");
    const onTheDay = read(HISTORY_KEY);
    const status = date => {
      if (replayed[date]) return `<em>Replayed: ${replayed[date].score} guesses</em>`;
      if (read(`umt.unstruck.archive.${date}`).rounds?.some(r => r.guesses.length)) return `<em>In progress</em>`;
      if (onTheDay[date]) return `<em>You played it: ${onTheDay[date].score} guesses</em>`;
      return "";
    };
    $("dpChooseCard").innerHTML = `<div class="dp-rule-grid">Past games</div>
      <p class="dp-past-note">The last ${pastDays().length} days. They don't count toward your streak or stats.${kindsMet() < 3 ? " They come with the types of grid you've seen so far." : ""}</p>
      ${pastDays().map(date => `<button type="button" class="dp-choice" data-past-day="${date}">
        <b>Unstruck #${puzzleNumber(date)}</b><span>${prettyDay(date).replace(/, \d{4}$/, "")}</span>${status(date)}</button>`).join("")}
      <button type="button" class="dp-link" id="dpChooseClose">Not now</button>`;
    $("dpChoose").hidden = false;
  }

  function renderArchiveSummary(root) {
    recordDay();
    setTitle(0);
    const diff = totalGuesses() - G().par;
    const grids = state.rounds.map((r, i) => {
      const t = gridTimes()[i];
      const time = t != null ? `<span class="dp-grid-time">${CLOCK_ICON}${formatTime(t)}</span>` : "";
      return `<div class="dp-grid-score"><span class="dp-grid-name">${gridLabel(i)}</span>
        <b>${r.guesses.length}</b><span class="dp-grid-unit">${r.guesses.length === 1 ? "Hole in one!" : "guesses"}</span>${time}</div>`;
    }).join("");
    root.innerHTML = `<div class="dp-summary">
      <div class="dp-archive-tag">From the archive · ${prettyDay(state.date)}</div>
      <div class="dp-score">
        <div class="dp-score-main">
          <div><div class="dp-score-num">${totalGuesses()}</div><div class="dp-score-label">guesses</div></div>
          <div><div class="dp-score-num dp-score-time">${formatTime(elapsed())}</div><div class="dp-score-label">time</div></div>
        </div>
        <div class="dp-score-verdict ${diff <= 0 ? "is-good" : "is-over"}">${golfTerm(diff)} <span>${diff === 0 ? `(even with par ${G().par})` : `(${relToPar(diff)} vs par ${G().par})`}</span></div>
      </div>
      <div class="dp-grid-scores">${grids}</div>
      <div class="dp-brag-row"><button type="button" class="dp-next dp-brag" id="dpBrag">${SHARE_LABEL}</button></div>
      ${ARCHIVE ? `<button type="button" class="dp-link" data-archive-list>← Back to the archive</button>` : `<button type="button" class="dp-link" data-past>Play another past game</button>
      <button type="button" class="dp-link" data-game="daily">← Back to today's Unstruck</button>`}
      <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${CONTACT_HTML}</div></div>`;
  }

  // The first real screen is up: the page's loading screen goes.
  function bootDone() {
    const screen = $("dailyPickScreen");
    if (!screen?.classList.contains("is-booting")) return;
    screen.classList.remove("is-booting");
    screen.querySelector(".dp-preload")?.remove();
    // The loading screen showed the logo whole: the start screen's doesn't redraw it.
    $("dpStart")?.querySelector(".dp-hero")?.classList.add("is-static");
  }

  // ---- Start screen --------------------------------------------------------
  let splashDone = false;
  let loadTracked = false;
  const splashOpen = () => !!$("dpStart") && !$("dpStart").hidden;

  // The start screen's picture: three words struck out one by one, then the
  // one left standing turns green. The whole game in two seconds.
  const HERO_SVG = `<svg class="dp-hero" viewBox="0 0 96 96" aria-hidden="true">
    <rect class="t" x="4" y="4" width="40" height="40" rx="10"/><rect class="t" x="52" y="4" width="40" height="40" rx="10"/><rect class="t" x="4" y="52" width="40" height="40" rx="10"/>
    <rect class="w" x="52" y="52" width="40" height="40" rx="10"/>
    <path class="s" d="M13 24h22"/><path class="s" d="M61 24h22"/><path class="s" d="M13 72h22"/>
    <path class="c" d="M62 72.5l6.5 6.5 13-14"/></svg>`;

  function openSplash() {
    const n = G().number(state.date);
    const { current: streak, atRisk } = computeStats();
    const started = totalGuesses() > 0;
    const day = new Date(`${DEMO && game === "daily" ? today() : state.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
    const isNew = !introSeen() && !Object.keys(loadHistory()).length;
    // A streak only reads as one from 2 days on.
    const label = started ? `Continue Unstruck #${n}` : streak >= 2 ? `Continue your ${streak}-day streak` : isNew ? "Play today's puzzle" : `Play Unstruck #${n}`;
    const sub = started ? `Grid ${current + 1} of ${puzzles.length}${firstGame() ? "" : ` · ${formatTime(elapsed())}`}` : streak >= 2 ? (atRisk ? "You missed a day. Play today to keep it." : `Play Unstruck #${n}`) : isNew ? "No sign-up." : "";
    const friend = FRIEND && (FRIEND.day === null || FRIEND.day === n) && !started ? `<div class="dp-start-friend">A friend scored <b>${FRIEND.score}</b> today.</div>` : "";
    $("dpStartCard").innerHTML = `${HERO_SVG}<div class="dp-start-title">Unstruck</div>
      ${isNew ? "" : `<div class="dp-start-date">#${n} · ${day}</div>`}
      ${fridaySpecial(state.date) && game === "daily" ? `<div class="dp-start-theme"><div class="dp-theme-pill is-sunday"><b>Friday special</b> · bonus grid 4: ${fridaySpecial(state.date).label}</div></div>` : ""}
      ${tourneyNow() && game === "daily" && !isNew ? `<div class="dp-start-theme"><button type="button" class="dp-theme-pill is-sunday dp-start-tn" data-tourney-open><b>Tournament</b> this week · see your matches</button></div>` : ""}

      ${started ? "" : `<div class="dp-start-pitch">${game === "daily" && !DEMO && [1, 2].includes(kindsMet(state.date)) ? "<b>New today:</b> the third grid<br>is a new type!" : "16 words. One is the answer.<br>Three grids."}</div>`}
      ${friend}
      <button type="button" class="dp-next dp-start-play" id="dpStartPlay">${label}</button>
      ${sub ? `<div class="dp-start-sub">${sub}</div>` : ""}
      ${isNew ? `<button type="button" class="dp-link dp-start-rules" id="dpStartHelp">Rules</button>` : `<button type="button" class="dp-link" id="dpStartHelp">How to play</button>
      ${!earlyDays() ? `<button type="button" class="dp-link" id="dpStartStats">Stats &amp; leaderboard</button>` : ""}`}`;
    $("dailyPickScreen").classList.add("is-splash");
    $("dpStart").hidden = false;
    setTitle(0);
    fitSplash();
    // New players (not sent by a friend's score) skip it: straight into
    // today's grid, tips and all.
    // (A microtask, not a timer: it runs before the next paint, so the start
    // screen never flashes up first.)
    if (isNew && !friend && !started && game === "daily" && !DEMO && !ARCHIVE) queueMicrotask(() => { if (splashOpen()) (adPuzzleFor() ? playAdPuzzle() : playFromSplash(true)); });
  }
  // The start card floats over the (hidden) grid; when it's taller than the
  // grid (a friend's score, a short phone), the frame grows to hold it.
  const splashFrame = () => $("dpStart")?.closest(".dp-card") || $("dailyPickScreen");
  function fitSplash() {
    const frame = splashFrame(), card = $("dpStartCard");
    if (!frame || !card) return;
    frame.style.minHeight = "";
    const need = card.getBoundingClientRect().bottom - frame.getBoundingClientRect().top + 16;
    if (need > frame.offsetHeight) frame.style.minHeight = `${Math.ceil(need)}px`;
  }

  // Help or the tutorial opened from the start screen: it steps aside while
  // they're up, and comes back when they close.
  let splashAside = false;
  function setSplashAside() {
    if (!splashOpen()) return;
    splashAside = true;
    $("dpStart").hidden = true; // the grid stays hidden (is-splash) meanwhile
  }
  function bringSplashBack() {
    if (!splashAside) return false;
    splashAside = false;
    $("dpStart").hidden = false;
    $("dailyPickScreen").classList.add("is-splash");
    setTitle(0);
    return true;
  }

  // A Reddit ad's own puzzle, just as its picture shows it (one guess made,
  // some words crossed out): someone who clicked it gets to finish it first,
  // then today's puzzle with the tips.
  const AD_PUZZLES = {
    shill_slake: { answer: "slake", guess: "shill", ask: "Only one of the 4 words left fits the clues.<br>Which one?",
      words: ["shank", "stack", "stent", "stilt", "spate", "spent", "steak", "stalk", "slake", "smelt", "shaky", "shill", "spine", "small", "smart", "skeet"],
      struck: ["shank", "stack", "stent", "spate", "steak", "stalk", "smelt", "shaky", "spine", "small", "skeet"] },
    yacht: { answer: "toast", guess: "yacht", ask: "Can you find the secret word?<br>Cross out what can't be it, then guess.",
      words: ["robot", "table", "toast", "yacht", "pilot", "coast", "spoon", "skate", "boost", "piano", "pasta", "smoke", "wagon", "shark", "storm", "raise"], struck: ["robot", "spoon", "shark"] }
  };
  const AD_PUZZLE_KEY = "umt.unstruck.adPuzzleDone";
  // Off since Dec 5: most ad visitors left on it without picking a word,
  // while the Daily with tips kept them. Set to true to bring it back.
  const AD_PUZZLE_ON = false;
  function adPuzzleFor() {
    if (!AD_PUZZLE_ON) return null;
    const key = adTag();
    try { if (localStorage.getItem(AD_PUZZLE_KEY)) return null; } catch (e) { return null; }
    return AD_PUZZLES[key] ? key : null;
  }
  async function playAdPuzzle() {
    const key = adPuzzleFor(), ad = AD_PUZZLES[key];
    track("splash-play");
    track("splash-skipped");
    track(`adpuzzle-${key.replace(/_/g, "-")}`);
    track("adpuzzle-start", `ad puzzle: ${key}`);
    adTrack("play");
    seenPing("visit");
    seenPing("play");
    $("dpStart").hidden = true;
    $("dailyPickScreen").classList.remove("is-splash");
    await startPractice({ showcase: true, ad: key, grids: [{ mode: "full", answer: ad.answer, words: ad.words }] });
    if (playMode !== "practice") return;
    state.rounds[0].guesses = [ad.guess];
    state.rounds[0].struck = [ad.guess, ...ad.struck];
    render();
    setTimeout(() => { if (playMode === "practice" && !round().solved) { tip = { stage: "ad", ask: ad.ask, at: Date.now() }; tipShow(); } }, 300);
  }
  // ---- Tutorial 2 (test site: ?new=2) ----------------------------------------------
  // 1: a game nearly won. SPILT was the last guess, 4 words are left and one fits: a short
  //    hello, what SPILT's colors say, and the player finds SLAKE.
  // 2: a game from the beginning (YACHT's grid), with crossing out.
  // 3: one on their own (or skip it), then today's puzzle.
  // Tutorial 3 ("short"): only the first of its games, without the lead-in, then today's puzzle
  // with two small tips on grid 1 (shortTip); grids 2 and 3 are explained once, on their first guess.
  const shortTut = () => store.get(ONB_KEY) === "short";
  const solveParts = () => (shortTut() ? 1 : 3);
  // (The ad's grid, with SPILT for SHILL: one L, so gray simply means "not in the word".)
  const SOLVE_START = { ...AD_PUZZLES.shill_slake, guess: "spilt", words: AD_PUZZLES.shill_slake.words.map(w => w === "shill" ? "spilt" : w) };
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  async function startSolveTut() {
    const reached = Number(store.get(`${ONB_KEY}.part`)) || 1; // (a reload goes on with the part they were at)
    if (reached > 1 && reached <= solveParts()) return startSolvePart(reached);
    const ad = SOLVE_START;
    track("tutorial-start");
    await startPractice({ showcase: true, ad: "solve", grids: [{ mode: "full", answer: ad.answer, words: ad.words }] });
    if (playMode !== "practice") return;
    state.solveTut = true;
    state.solvePart = 1;
    solveStep = 0;
    solveFx = { key: "", at: 0, late: 0, n: 1 };
    state.rounds[0].guesses = [ad.guess];
    state.rounds[0].struck = [ad.guess, ...ad.struck];
    stopClock();
    render();
    const el = document.createElement("div");
    el.className = "dp-welcome is-hello";
    el.innerHTML = `<div class="dp-intro-card dp-start-card dp-welcome-card dp-hello" role="dialog" aria-label="Welcome">
      ${HERO_SVG}
      <div class="dp-welcome-hi">Hello, welcome to</div>
      <div class="dp-start-title">Unstruck</div>
      <div class="dp-start-pitch">Find the <b>secret word</b> among 16 words.</div>
      <button type="button" class="dp-next dp-start-play">Get started</button>
      <button type="button" class="dp-link dp-hello-skip" data-hello-skip>Skip to today's puzzle</button></div>`;
    el.addEventListener("click", event => { 
      event.stopPropagation();
      if (event.target.closest("[data-hello-skip]") && !el.classList.contains("is-going")) { firstStep("start"); el.remove(); return solveSkip("hello"); }
      if (!event.target.closest(".dp-start-play") || el.classList.contains("is-going")) return;
      track("welcome-closed");
      firstStep("start");
      logStep("start");
      el.classList.add("is-going");
      setTimeout(() => { el.remove(); solveSaid = ""; solveFx.key = ""; if (state?.solveTut) render(); }, 150);
    });
    $("dailyPickScreen").appendChild(el);
  }
  // The secret word is five empty spots right under the last guess, and what a guess says
  // falls into them, letter by letter: green lands and stays, yellow lands, shakes its
  // head and leaves a "not here" mark, gray drops through. Guess (or Next) is always the
  // same button in the same place. (The board is redrawn on every tap: solveFx keeps the
  // time an animation began, so a tap in the middle of one never restarts or stops it.)
  let solveSaid = "", solveStep = 0; // 0: "we'll start in the middle of a game"; what a guess is good for; then green, yellow, gray; then they play
  let solveFx = { key: "", at: 0, late: 0, n: 0 };
  let solveEarly = []; // words crossed out before the first guess (they don't count as "eliminating")
  // During the color steps a tap on a word does nothing but point at Next.
  const solveBusy = () => !!state?.solveTut && state.solvePart === 1 && solveStep < solveSteps().length && !over();
  function solveNudge() {
    if (!calm()) document.querySelector(".dp-solve-next")?.animate([{ transform: "none" }, { transform: "scale(1.04)" }, { transform: "none" }], { duration: 220, easing: "ease-out" });
  }
  const solveSteps = () => [
    { kind: "plain", at: 2, lead: "We'll start in the middle of a game.", sub: "Your last guess: <b>SPILT</b>" },
    { kind: "plain", at: 2, lead: "Use it to find the secret word.", sub: "Its colors are your clues" },
    { kind: "correct", on: [0], at: 0, lead: `${cap(colorName("hit"))}: right spot`, sub: "It starts with <b>S</b>" },
    { kind: "present", on: [3], at: 3, lead: `${cap(colorName("near"))}: wrong spot`, sub: "It has an <b>L</b>, but not 4th" },
    { kind: "absent", on: [1, 2, 4], at: 2, lead: "Gray: not in the word", sub: "No <b>P</b>, no <b>I</b>, no <b>T</b>" }
  ].slice(shortTut() ? 2 : 0);
  // Everything the guesses say together. (only: just these letters of the last one, for the steps)
  function solveKnow(guesses, answer, only) {
    const spots = Array(5).fill(""), not = spots.map(() => new Set()), need = {}, most = {}, none = new Set();
    guesses.forEach((g, gi) => {
      const f = feedback(g, answer), n = {};
      [...g].forEach((c, i) => {
        if (only && gi === guesses.length - 1 && !only.includes(i)) return;
        if (f[i] === "correct") spots[i] = c; else not[i].add(c);
        if (f[i] !== "absent") n[c] = (n[c] || 0) + 1;
      });
      [...g].forEach((c, i) => { if (f[i] === "absent") { const all = [...g].filter((x, j) => x === c && f[j] !== "absent").length; if (all) most[c] = all; else none.add(c); } });
      for (const c in n) need[c] = Math.max(need[c] || 0, n[c]);
    });
    const has = Object.keys(need).filter(c => spots.filter(x => x === c).length < need[c]);
    return { spots, has, none: [...none], most, not: not.map((s, i) => spots[i] ? [] : [...s].filter(c => has.includes(c))) };
  }
  // The five spots, with the last guess falling in. (from: spots already known before it)
  function solveSpots(know, last, f, on, before) {
    return `<div class="dp-spots" role="img" aria-label="The secret word: ${know.spots.map(c => c ? c.toUpperCase() : "blank").join(", ")}">${know.spots.map((c, i) => {
      const falls = last && on.includes(i) && !(f[i] === "correct" && before[i]);
      return `<span class="dp-spot${c ? " is-known" : ""}${falls ? ` is-${f[i]}` : ""}" style="--i:${on.indexOf(i)}"><b class="dp-spot-q">?</b>${know.not[i].length ? `<span class="dp-spot-not">${know.not[i].slice(0, 3).map(x => `<s>${x.toUpperCase()}</s>`).join("")}</span>` : ""}${c ? `<b class="dp-spot-on">${c.toUpperCase()}</b>` : falls ? `<b class="dp-spot-off" aria-hidden="true">${last[i].toUpperCase()}</b>` : ""}</span>`;
    }).join("")}</div>`;
  }
  // The other letters, under the spots: in the word (their spot isn't known yet), or not.
  function solveTray(know, why) {
    const chip = (c, kind, k) => `<i class="is-${kind}${why === c ? " is-why" : ""}" style="--k:${k}">${c}</i>`;
    const twice = Object.keys(know.most).map(c => `${ORD[know.most[c]]} ${c.toUpperCase()}`);
    const no = [...know.none.map(c => c.toUpperCase()), ...twice];
    let k = 0;
    return `<div class="dp-tray">${know.has.length ? `<span class="dp-tray-set"><small>Has</small>${know.has.map(c => chip(c.toUpperCase(), "present", k++)).join("")}</span>` : ""}${no.length ? `<span class="dp-tray-set${no.length > 5 ? " is-many" : ""}"><small>No</small>${no.map(c => chip(c, "absent", k++)).join("")}</span>` : ""}</div>`;
  }
  const solveTap = n => `<i class="dp-tap is-${n}" aria-hidden="true"></i>`;
  function solvePanel() {
    const row = document.querySelector("#dailyPickRoot .dp-key-row"), board = document.querySelector("#dailyPickRoot .dp-board");
    if (!row || !board) return;
    if (state.solvePart === 3) return solveFree(board);
    const r = round(), two = state.solvePart === 2, answer = puzzles[current].answer, n = r.guesses.length, last = r.guesses[n - 1] || "", f = last ? feedback(last, answer) : [];
    if (!two && (selected || n > 1 || r.struck.length !== SOLVE_START.struck.length + 1)) solveStep = 9; // (already playing)
    const steps = two ? [] : solveSteps(), step = steps[solveStep], intro = !two && !solveStep && !shortTut();
    const key = `${two}${Math.min(solveStep, 5)}${n}`;
    if (key !== solveFx.key) solveFx = { key, at: Date.now(), late: n > solveFx.n ? 840 : 0, n };
    const ago = Date.now() - solveFx.at, fresh = ago < 2600;
    board.style.setProperty("--t", `${solveFx.late - ago}ms`);
    // The board: dealt at the start of a game; crossed out in a quick run when it starts in the middle.
    board.style.setProperty("--ring", `${-(Date.now() % 2800)}ms`); // (the glow goes on where it was, whatever is redrawn)
    if (fresh && (intro || (two && !n))) {
      board.classList.add(intro ? "is-cascade" : "is-deal");
      let k = 0;
      board.querySelectorAll(".dp-word").forEach((w, i) => w.style.setProperty("--k", intro ? (w.matches(".is-struck") ? k++ : 0) : i));
    }
    board.classList.toggle("is-quiet", !!step && !intro);
    board.classList.toggle("is-find", !two && !step && !selected && !r.solved);
    if (board.matches(".is-find")) board.querySelectorAll(".dp-word:not(.is-struck)").forEach((w, i) => w.style.setProperty("--k", i));
    if (!n) $("dpDrop").innerHTML = `<div class="dp-row dp-drop-row" aria-hidden="true">${"<span class=\"dp-tile is-blank\"></span>".repeat(5)}</div>`;
    // What to do, over the words.
    const say = r.solved || step ? null : solveSay(r, n, last, f, answer);
    const todo = document.createElement("div");
    const said = say && !say.press ? say.html : "";
    todo.className = `dp-ask${said ? "" : " is-off"}${said && said !== solveSaid ? " is-new" : ""}${solveFx.late - ago > 0 ? " is-late" : ""}`;
    todo.setAttribute("role", "status");
    todo.innerHTML = said ? `<div class="dp-ask-say">${said}</div>` : "";
    board.before(todo);
    // The secret word, and under it what the step says, the letters, or "press Guess".
    const el = document.createElement("div");
    el.className = `dp-solve dp-know${fresh ? " is-fresh" : ""}${intro ? " is-shut" : ""}${step ? " is-step" : ""}${fresh && (solveStep === 1 || two && !n) ? " is-open" : ""}${step && ago > 700 ? " is-still" : ""}`;
    el.style.setProperty("--t", `${solveFx.late - ago}ms`);
    const upto = step ? steps.slice(0, solveStep + 1).flatMap(x => x.on || []) : null;
    const know = solveKnow(r.guesses, answer, upto), before = solveKnow(r.guesses.slice(0, -1), answer).spots;
    const on = step ? step.on || [] : !two && n === 1 ? [] : last ? [0, 1, 2, 3, 4] : [];
    const press = say?.press ? `<div class="dp-press${solveSaid !== "press" ? " is-new" : ""}">Now press <b>Guess</b></div>` : "";
    el.innerHTML = `<div class="dp-know-cap">The secret word</div>${solveSpots(know, last, f, on, before)}
      <div class="dp-know-low">${step ? `<div class="dp-lesson is-${step.kind}" role="status"><b>${step.lead}</b><span>${step.sub}</span></div>` : press || (n && !r.solved ? solveTray(know, say?.why) : "")}</div>`;
    board.after(el);
    solveSaid = press ? "press" : said;
    row.classList.add("is-solve");
    const guess = row.querySelector(".dp-side-guess");
    if (selected && guess && !r.solved) { guess.classList.add("is-tut"); guess.innerHTML = `Guess <b>${selected.toUpperCase()}</b>`; }
    if (r.solved && guess) guess.style.visibility = "hidden";
    // Falls start from the letters of the guess, straight above the spots.
    const letters = [...document.querySelectorAll("#dpDrop .dp-row > *")], spot = el.querySelector(".dp-spot");
    if (letters[0]) el.style.setProperty("--dy", `${Math.round(letters[0].closest(".dp-row").getBoundingClientRect().top - spot.getBoundingClientRect().top)}px`);
    if (step) {
      const next = () => { if (Date.now() - solveFx.at < 320) return; solveStep++; logStep(`t1-next${solveStep}`); render(); }; // (a double tap never skips one)
      guess.outerHTML = `<button type="button" class="dp-next dp-side-guess dp-solve-next">${solveStep === steps.length - 1 ? "Got it" : "Next"}<span class="dp-pips" aria-hidden="true">${steps.map((x, i) => `<i class="${i <= solveStep ? "is-on" : ""}"></i>`).join("")}</span></button>`;
      row.querySelector(".dp-solve-next").addEventListener("click", event => { event.stopPropagation(); next(); });
      el.addEventListener("click", event => { event.stopPropagation(); next(); }); // (anywhere on it)
      letters.forEach((x, i) => x.classList.add(!step.on ? "is-even" : step.on.includes(i) ? "is-lit" : "is-dim"));
      const tip = el.querySelector(".dp-lesson"), t = letters[step.at]?.getBoundingClientRect();
      if (t) tip.style.setProperty("--at", `${t.left + t.width / 2 - el.getBoundingClientRect().left - tip.offsetLeft}px`);
      return;
    }
    // The bubble sits over its word's column, with its tip at the word, and the word shows the tap.
    if (say?.again) board.classList.remove("is-find");
    const target = !selected && say?.point && wordEl(say.point), bubble = todo.firstElementChild;
    if (!target || !bubble) return bubble?.classList.add("is-plain");
    target.classList.add("is-point");
    target.insertAdjacentHTML("beforeend", solveTap(say.taps));
    const box = board.getBoundingClientRect(), b = target.getBoundingClientRect(), x = b.left + b.width / 2 - box.left, w = bubble.offsetWidth;
    const left = Math.max(0, Math.min(box.width - w, x - w / 2));
    bubble.style.marginLeft = `${left}px`;
    bubble.style.setProperty("--at", `${Math.max(20, Math.min(w - 20, x - left))}px`);
  }
  // What to say now, one thing at a time.
  function solveSay(r, n, last, f, answer) {
    if (selected) return { press: true };
    const two = state.solvePart === 2, name = w => w.toUpperCase();
    if (!n) solveEarly = r.struck.slice();
    const start = two ? (n ? solveEarly : []) : SOLVE_START.struck;
    const crossed = r.struck.filter(w => !r.guesses.includes(w) && !start.includes(w));
    // One tap where two were asked for: the word is crossed out now, and one more tap picks it.
    if ((two ? !n : true) && crossed.length === 1 && crossed[0] === r.struck[r.struck.length - 1]) return { html: `<b>Tap ${name(crossed[0])} again</b><span>One tap crosses out, two pick</span>`, point: crossed[0], taps: 1, again: true };
    const wrongly = n ? r.struck.find(w => !r.guesses.includes(w) && r.guesses.every(x => fbKey(x, w) === fbKey(x, answer))) : "";
    if (wrongly) return { html: `<b>${name(wrongly)} still fits</b><span>Tap it to bring it back</span>`, point: wrongly, taps: 1, again: true };
    if (!two) {
      const why = n < 2 ? "" : !last.includes("l") ? "it has no L" : `its L is ${last[3] === "l" ? "4th" : "5th"}`;
      return { html: why ? `<b>Not ${name(last)}: ${why}</b><span>Try another. Tap it twice</span>` : `<b>Can you find it?</b><span>Use the clues, then tap it twice ${solveTap(2)}</span>` };
    }
    if (!n) return { html: "<b>Try YACHT first</b><span>Tap it twice</span>", point: "yacht", taps: 2 };
    const ex = !crossed.length && n === 1 ? solveOut(r, last, f) : null;
    if (ex) return { html: `<b>Now try to eliminate words</b><span>${name(ex.w)} ${ex.why}: tap it once</span>`, point: ex.w, taps: 1, why: ex.c.toUpperCase() };
    const left = coachLeft().length;
    return { html: left ? `<b>Eliminate more words <i class="dp-count">${left}</i></b><span>Or tap one twice to guess it</span>` : "<b>Now guess!</b><span>Tap a word twice</span>" };
  }
  // Part 3: on their own, on the game's normal board. One line until they start.
  function solveFree(board) {
    const r = round();
    if (selected && !r.solved) document.querySelector("#dailyPickRoot .dp-side-guess")?.classList.add("is-tut");
    // (Its place over the words stays once they've started, so nothing moves.)
    if (r.guesses.length || r.struck.length || selected) { solveFx.key = "3"; return board.insertAdjacentHTML("beforebegin", `<div class="dp-ask is-one is-off"></div>`); }
    if (solveFx.key !== "3") { solveFx = { key: "3", at: Date.now(), late: 0, n: 0 }; board.classList.add("is-deal"); }
    board.style.setProperty("--t", "0ms");
    board.querySelectorAll(".dp-word").forEach((w, i) => w.style.setProperty("--k", i));
    board.insertAdjacentHTML("beforebegin", `<div class="dp-ask is-one${solveSaid === "free" ? "" : " is-new"}" role="status"><div class="dp-ask-say is-plain"><b>Your turn! Tap any word twice</b></div></div>`);
    solveSaid = "free";
  }
  // Part 2: a whole game from the beginning (YACHT's grid); part 3: one on their own.
  async function startSolvePart(part) {
    const ad = part === 2 ? AD_PUZZLES.yacht : COACH_GRIDS[0];
    track(`tutorial-part${part}`);
    logStep(`t${part}-start`);
    store.set(`${ONB_KEY}.part`, part);
    await startPractice({ showcase: true, ad: `solve${part}`, grids: [{ mode: "full", answer: ad.answer, words: ad.words }] });
    if (playMode !== "practice") return;
    state.solveTut = true;
    state.solvePart = part;
    solveEarly = [];
    solveSaid = "";
    solveFx = { key: "", at: 0, late: 0, n: 0 };
    stopClock();
    render();
  }
  const anA = letter => `${/[aefhilmnorsx]/.test(letter) ? "an" : "a"} ${letter.toUpperCase()}`;
  // A word to cross out, with the plainest reason there is (top row first: the bubble is right above it).
  function solveOut(r, g, f) {
    const p = puzzles[current], colored = [...g].filter((c, i) => f[i] !== "absent");
    const out = p.words.filter(w => !r.struck.includes(w) && !r.guesses.includes(w) && fbKey(g, w) !== f.join());
    for (const some of [out.filter(w => p.words.indexOf(w) < 4), out]) {
      for (const w of some) { const c = colored.find(x => !w.includes(x)); if (c) return { w, c, why: `has no ${c.toUpperCase()}` }; }
      for (const w of some) { const c = [...g].find(x => !colored.includes(x) && w.includes(x)); if (c) return { w, c, why: `has ${anA(c)}` }; }
    }
    return null;
  }
  // The card after each part: the word turns up tile by tile; after the last, what the daily's grids show.
  function solveDone() {
    const part = state.solvePart, end = part === solveParts(), word = puzzles[0].answer.toUpperCase();
    const short = shortTut();
    const [title, text, go] = short ? ["You got it!", "That's how it works. Now the real one.", "Play today's puzzle"] : part === 1 ? ["Good job!", "Ok, now let's try one from the beginning.", "Let's go"]
      : part === 2 ? ["You got it!", "Now one on your own.", "One more"] : ["You're ready!", "Today's puzzle has 3 grids:", "Play today's puzzle"];
    const grids = [["All colors", `<i class="is-hit"></i><i class="is-near"></i><i></i>`], ["Letters,<br>no spots", `<i class="is-half"></i><i class="is-half"></i><i></i>`], ["Just<br>counts", `<i class="is-hit is-round">2</i><i class="is-near is-round">1</i>`]];
    return `<div class="dp-summary dp-coach-done dp-won">
      ${short ? "" : `<div class="dp-won-bar" role="img" aria-label="Part ${part} of ${solveParts()} done">${Array.from({ length: solveParts() }, (x, i) => `<i class="${i < part - 1 ? "is-on" : i === part - 1 ? "is-now" : ""}"></i>`).join("")}</div>`}
      <div class="dp-won-row" role="img" aria-label="${word}">${[...word].map((c, i) => `<b style="--i:${i}">${c}</b>`).join("")}</div>
      <div class="dp-verdict">${title}</div>
      <p class="dp-done-lead">${text}</p>
      ${end && !short ? `<div class="dp-won-grids">${grids.map(([t, s], i) => `<div style="--i:${i}"><small>Grid ${i + 1}</small><span aria-hidden="true">${s}</span><p>${t}</p></div>`).join("")}</div>` : ""}
      <button type="button" class="dp-next dp-brag dp-done-play" data-ad-done>${go}</button>
      ${!end ? `<button type="button" class="dp-link" data-solve-skip>Skip to today's puzzle</button>` : ""}
    </div>`;
  }
  // Skip, from anywhere in the tutorial: straight into today's grid 1.
  function solveSkip(from) {
    if (!state?.solveTut) return;
    track(`tutorial-skip-${from || (over() ? `after${state.solvePart}` : `part${state.solvePart}`)}`);
    adTrack("tutorial-skip");
    adPuzzleDone(true);
  }
  // Solved: on to today's puzzle (the tips start there).
  function adPuzzleDone(skip) {
    if (state.solveTut && !skip && state.solvePart < solveParts() && over()) return startSolvePart(state.solvePart + 1);
    track("adpuzzle-next");
    if (state.solveTut) {
      try { localStorage.setItem(INTRO_SEEN_KEY, "1"); } catch (e) { /* private mode */ }
      if (!skip) track("tutorial-done");
      store.set(`${ONB_KEY}.part`, 0);
      ruleSeen("full");
      dailyState.announced = dailyState.announced || [];
      dailyState.announced[0] = true; // (grid 1 is the kind they just solved)
    }
    try { localStorage.setItem(AD_PUZZLE_KEY, "1"); } catch (e) { /* private mode */ }
    tipClear();
    leavePractice();
    current = firstUnsolved();
    selected = "";
    setTitle(current + 1);
    render();
    beginPlay();
  }

  function playFromSplash(auto) {
    track("splash-play");
    if (auto) track("splash-skipped");
    adTrack("play");
    seenPing("visit");
    seenPing("play");
    closeSplash();
  }

  function closeSplash() {
    if (!splashOpen()) return;
    $("dpStart").hidden = true;
    splashFrame().style.minHeight = "";
    $("dailyPickScreen").classList.remove("is-splash");
    splashFrame().style.minHeight = "";
    setTitle(current + 1);
    flapIn();
    beginPlay();
  }

  // ---- Practice grid ----------------------------------------------------------
  // ---- Guided first game -------------------------------------------------------
  // New players learn by playing a hand-made practice grid with a hand that
  // shows each move. Only the word (or button) the hand points at responds,
  // so the explanations always match what's on screen.
  // The pointing hand, with a ripple where the fingertip taps.
  // A simple cartoon hand pointing up: one finger, a rounded fist (one
  // clean outline, drawn as a thicker ink copy under the white), a red cuff.
  // The fingertip is at (22, 0) of its 64 x 76 box.
  const HAND_PARTS = `<rect x="15" y="3" width="14" height="40" rx="7"/><rect x="11" y="28" width="44" height="34" rx="15"/>`;
  const HAND_HTML = `<span class="dp-hand-ripple"></span><svg viewBox="0 0 64 76" aria-hidden="true" stroke-linejoin="round" stroke-linecap="round">
    <g fill="#2b2925" stroke="#2b2925" stroke-width="6.4">${HAND_PARTS}</g>
    <g fill="#fffdf8">${HAND_PARTS}</g>
    <path d="M33 29v9M43 30v8" fill="none" stroke="#2b2925" stroke-width="2.6" opacity=".35"/>
    <rect x="17" y="59" width="32" height="13" rx="6" fill="#e5484d" stroke="#2b2925" stroke-width="3.2"/></svg>`;
  // The tutorial grid: picked so that whatever word a newcomer guesses first,
  // some secret gives a green, a yellow and grays, and leaves 4 to 6 words
  // that still fit. The secret is chosen right after that first guess.
  // ?showcase on the Vowel Play site: one fixed, hand-picked grid for ad
  // screenshots and videos (never a real day's puzzle, and never counted).
  // Answer TOAST. First guess YACHT: T green (last), A yellow, Y C H gray.
  // Then: SKATE (no T at the end), BOOST (no A), COAST (the C is gray).
  const SHOWCASE = (() => { try { return new URLSearchParams(location.search).has("showcase"); } catch (e) { return false; } })();
  const SHOWCASE_GRID = { showcase: true, grids: [{ mode: "full", answer: "toast", words: ["robot", "table", "toast", "yacht", "pilot", "coast", "spoon", "skate", "boost", "piano", "pasta", "smoke", "wagon", "shark", "storm", "raise"] }] };
  const COACH_GRIDS = [
    { mode: "full", answer: "fruit", words: ["great", "paint", "exact", "orbit", "flint", "joint", "habit", "fruit",
      "faint", "about", "trunk", "sweat", "think", "eight", "adopt", "sight"] }
  ];
  const up = w => `<b>${w.toUpperCase()}</b>`;
  const cap = t => t[0].toUpperCase() + t.slice(1);
  // A small burst of confetti (instead of an emoji).
  const PARTY = `<svg class="dp-party" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true">
    <path d="M5 27 11.5 9.5 22.5 20.5Z" fill="#f2c14e" stroke="#b8860b" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M8.2 18.6 13.4 23.8M9.9 13.9 18.1 22.1" stroke="#e5484d" stroke-width="2" stroke-linecap="round"/>
    <path d="M16 6.5c1.5-1.7 3.4-1.8 4.6-.6M24.5 11.5c1.7-1.5 3.6-1.4 4.6-.2M20 2.5v2.3M28.5 6.5l-1.8 1.4M26.5 17.5h2.4" fill="none" stroke="#3b7dd8" stroke-width="2" stroke-linecap="round"/>
    <circle cx="23.2" cy="5.8" r="1.4" fill="#e5484d"/><circle cx="29" cy="14" r="1.3" fill="#3f9d4f"/><circle cx="17.5" cy="10.5" r="1.2" fill="#3f9d4f"/>
  </svg>`;
  // A little feedback tile, to point at the ones on the board.
  const tile = (letter, kind) => `<span class="dp-say-tile is-${kind}">${letter.toUpperCase()}</span>`;
  const ORD = ["1st", "2nd", "3rd", "4th", "5th"];
  const fbKey = (g, s) => feedback(g, s).join();

  // The secret for the tutorial, once the first guess is known: the one
  // whose feedback has a green and a yellow (and grays), leaves 4 to 6
  // words that fit, and has a good second guess among them.
  function coachSecret(words, g) {
    let best = null;
    for (const s of words) {
      if (s === g) continue;
      const f = feedback(g, s);
      const c = f.filter(x => x === "correct").length, p = f.filter(x => x === "present").length;
      const fits = words.filter(w => w !== g && fbKey(g, w) === f.join());
      let score = (c ? 4 : 0) + (p ? 4 : 0) + (c + p <= 3 ? 1 : 0) + (fits.length >= 4 && fits.length <= 6 ? 3 : fits.length >= 3 && fits.length <= 7 ? 1 : 0);
      const others = fits.filter(w => w !== s);
      if (others.length) score += Math.max(...others.map(n => new Set(fits.map(x => fbKey(n, x))).size)) >= fits.length - 1 ? 2 : 0;
      if (!best || score > best.score) best = { s, score };
    }
    return best ? best.s : words.find(w => w !== g);
  }

  // Why a word can't be the secret, from one guess's feedback.
  function whyOut(w, g, f, only) {
    const kept = new Set(g.split("").filter((x, i) => f[i] !== "absent"));
    for (let i = 0; i < 5; i++) {
      if (only && only !== "absent") break;
      if (f[i] === "absent" && !kept.has(g[i]) && w.includes(g[i])) return { kind: "absent", letter: g[i], text: `${up(w)}: has ${/[aefhilmnorsx]/.test(g[i]) ? "an" : "a"} ${g[i].toUpperCase()} (gray)`, short: `${tile(g[i], "absent")} is gray, so ${up(w)} is out` };
    }
    for (let i = 0; i < 5; i++) {
      if (only && only !== "correct") break;
      if (f[i] === "correct" && w[i] !== g[i]) return { kind: "correct", letter: g[i], text: `${up(w)}: no ${g[i].toUpperCase()} in ${ORD[i]} (${colorName("hit")})`, short: `${tile(g[i], "correct")} is ${colorName("hit")} ${ORD[i]}, but ${up(w)} has no ${g[i].toUpperCase()} there` };
    }
    for (let i = 0; i < 5; i++) {
      if (only && only !== "present") break;
      if (f[i] !== "present") continue;
      if (!w.includes(g[i])) return { kind: "present", letter: g[i], text: `${up(w)}: no ${g[i].toUpperCase()} (${colorName("near")} means it's in the word)`, short: `${tile(g[i], "present")} is ${colorName("near")}, but ${up(w)} has no ${g[i].toUpperCase()}` };
      if (w[i] === g[i]) return { kind: "present", letter: g[i], text: `${up(w)}: ${g[i].toUpperCase()} in ${ORD[i]} (${colorName("near")} means not there)`, short: `${tile(g[i], "present")} is ${colorName("near")} (wrong spot), but ${up(w)} has it ${ORD[i]}` };
    }
    return only ? null : { kind: "other", text: `${up(w)}: doesn't match the colors`, short: `${up(w)} doesn't match the colors` };
  }

  // The tutorial is a handful of phases, each moved on by what the player
  // does (a tap anywhere moves past a message; the right tap moves on):
  // intro -> pick -> guess -> colors -> cross -> next -> guess2 -> free -> found
  let coach = null; // { phase, prevInput, msg, examples, sug }

  async function startCoach() {
    if (coach?.live) coachEnd(false);
    await startPractice({ grids: COACH_GRIDS });
    if (playMode !== "practice") return;
    coach = { phase: "pick", prevInput: settings.input, msg: "" };
    settings.input = "tap"; // the guided game is played with taps
    selected = "";
    $("dailyPickScreen").classList.add("is-coaching");
    render();
    // Test site: the new players' welcome card first, then the guided grid.
    if (TEST_SITE && !asLive()) welcomeCard(() => { if (coach && !coach.live) coachShow(); });
    else coachShow();
  }

  // The same tips on the real Daily's grid 1: never blocking a tap, never
  // touching the answer or crossing anything out for the player.
  function startLiveCoach() {
    state.announced = state.announced || [];
    state.announced[0] = true; // the tips explain grid 1 (no rule card)
    ruleSeen("full");
    save();
    track("tutorial-start");
    adTrack("tutorial-start");
    try { localStorage.setItem(NEW_TIPS_KEY, state.date); } catch (e) { /* private mode */ }
    coach = { phase: "pick", live: true, prevInput: settings.input, msg: "" };
    settings.input = "tap";
    selected = "";
    $("dailyPickScreen").classList.add("is-coaching", "is-live");
    render();
    // The welcome is for brand-new players only (not someone who's played before).
    // (Test group B "tips": no opening card, straight to the tips.)
    if (Object.keys(loadHistory()).length || ["tips", "direct"].includes(store.get(ONB_KEY))) coachShow();
    else welcomeCard(() => { if (coach?.live) coachShow(); });
  }
  // A new player's first moment: one card in the middle, then the tips.
  // A new player's first moment: the rules in four short steps, with a small
  // demo that plays itself on a loop (pick, guess, read the colors, cross
  // out, guess again), then the tips on the real grid.
  const DEMO_WORDS = ["crane", "sloth", "trace", "piano", "mouse", "brave"];
  function welcomeCard(then, label) {
    const still = !label && STILL_CARDS[store.get("umt.unstruck.still")];
    if (still) return stillCard(still, then);
    if (TEST_SITE && !asLive()) return welcomeList(then, label); // test: one card, a small picture per step
    const el = document.createElement("div");
    el.className = "dp-welcome";
    const tile = w => `<span class="dp-wd-word" data-w="${w}">${w.toUpperCase()}</span>`;
    el.innerHTML = `<div class="dp-intro-card dp-start-card dp-welcome-card is-demo" role="dialog" aria-label="Welcome">
      <div class="dp-welcome-hi">Welcome to</div>
      <div class="dp-start-title">Unstruck</div>
      <div class="dp-start-pitch"><b>16 words. One is the secret.</b> Find it!</div>
      <div class="dp-wd" aria-hidden="true">
        <div class="dp-wd-grid">${DEMO_WORDS.map(tile).join("")}</div>
        <div class="dp-wd-bar"><span class="dp-wd-row">${"<i></i>".repeat(5)}</span><span class="dp-wd-go">Guess</span></div>
        <span class="dp-wd-hand">${HAND_HTML}</span>
        <div class="dp-wd-note"><span><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="currentColor"/></svg>How to play</span></div>
      </div>
      <ol class="dp-welcome-steps">
        <li data-s="1">Tap a word <b>twice</b>, then press <b>Guess</b>.</li>
        <li data-s="2">The colors compare it to the secret:<br><span class="dp-help-chip" style="background:var(--dp-hit)"></span> right spot <span class="dp-help-chip" style="background:var(--dp-near)"></span> other spot <span class="dp-help-chip" style="background:var(--dp-miss)"></span> not in it</li>
        <li data-s="3">Tap once to <b>cross out</b> words that can't be it.</li>
        <li data-s="4"><b>Keep guessing</b> until you find it.</li>
      </ol>
      <button type="button" class="dp-next dp-start-play">Let's go</button></div>`;
    let done = false;
    const timers = [];
    const close = () => { if (done) return; done = true; timers.forEach(clearTimeout); track("welcome-closed"); firstStep("start"); logStep("start"); el.remove(); then(); };
    let demo = null;
    // A tap on the picture ("How to play") plays it; anywhere else closes the card.
    el.addEventListener("click", event => {
      event.stopPropagation();
      if (event.target.closest(".dp-wd")) { if (demo?.play()) { track("welcome-demo-play"); logStep("demo"); } return; }
      close();
    });
    ($("dailyPickScreen") || document.body).appendChild(el);
    demo = welcomeDemo(el, timers, () => done);
  }
  // The welcome without any animation, in four versions to choose from (test site: ?new=a to d).
  // The example's secret is TRACE; every word crossed out really is ruled out by CRANE's colors.
  const wsTiles = (w, kinds) => `<span class="dp-ws-tiles">${[...w].map((l, i) => `<i class="is-${kinds[i]}">${l}</i>`).join("")}</span>`;
  const wsWord = (w, cls = "", style = "") => `<span class="dp-wd-word ${cls}"${style ? ` style="${style}"` : ""}>${w}</span>`;
  const wsChip = (c, text) => `<span><span class="dp-help-chip" style="background:var(--dp-${c})"></span>${text}</span>`;
  const WS_FB = ["present", "correct", "correct", "absent", "correct"];
  const WS_KEY = () => `<div class="dp-ws-key">${wsChip("hit", "right spot")}${wsChip("near", "other spot")}${wsChip("miss", "not in it")}</div>`;
  const STILL_CARDS = {
    // A: a whole game in one picture
    a: { html: () => `<div class="dp-ws-name">Unstruck</div>
      <h3>16 words. One is the secret.</h3>
      <div class="dp-ws-box">
        <div class="dp-ws-say">You guess <b>CRANE</b>:</div>
        ${wsTiles("CRANE", WS_FB)}${WS_KEY()}
        <div class="dp-ws-say">Cross out what can't be it:</div>
        <div class="dp-ws-grid">${["SLOTH", "BRAVE", "PIANO", "TRACE", "MOUSE", "GRAPE", "TRAIN", "BEACH"].map(w => (w === "TRACE" ? wsWord(w, "is-solved") : wsWord(w, "is-struck"))).join("")}</div>
        <div class="dp-ws-say">Only <b>TRACE</b> is left. That's it!</div>
      </div>`, go: "Play" },
    // B: three pictures, three short lines
    b: { html: () => `<div class="dp-ws-name">Unstruck</div>
      <h3>Find the secret word</h3>
      <div class="dp-ws-rows">
        <div>${wsWord("CRANE", "is-picked")}<p><b>Guess</b> one of the 16 words.</p></div>
        <div>${wsTiles("CRANE", WS_FB)}<p><b>Read the colors.</b> Green: right spot. Yellow: other spot.</p></div>
        <div>${wsWord("SLOTH", "is-struck")}<p><b>Cross out</b> what can't be it.</p></div>
      </div>`, go: "Play" },
    // More of B. B1: three steps, a headline and one line each; the last picture ends on the secret
    b1: { cls: "is-b1", html: () => `<div class="dp-ws-name">Unstruck</div>
      <h3>Find the secret word</h3>
      <div class="dp-ws-list">
        <div><i>1</i><p><b>Guess a word</b>One of the 16 is the secret.</p>${wsWord("CRANE", "is-picked")}</div>
        <div><i>2</i><p><b>Read the colors</b>${wsChip("hit", "right spot")}${wsChip("near", "other spot")}${wsChip("miss", "not in it")}</p>${wsTiles("CRANE", WS_FB)}</div>
        <div><i>3</i><p><b>Cross out</b>Then guess again until you find it.</p><span class="dp-ws-stack">${wsWord("SLOTH", "is-struck")}${wsWord("TRACE", "is-solved")}</span></div>
      </div>`, go: "Play" },
    // B2: side by side, the same four words three times; what changes in a step stands out
    b2: { cls: "is-b2", html: () => {
      const col = (n, name, ...rows) => `<div><b><i>${n}</i>${name}</b>${rows.join("")}</div>`;
      const next = `<svg viewBox="0 0 10 18" width="11" height="20" aria-hidden="true"><path d="M2 2l6 7-6 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      return `<div class="dp-ws-name">Unstruck</div>
      <h3>Find the secret word</h3>
      <div class="dp-ws-strip">
        ${col(1, "Guess", wsWord("CRANE", "is-picked"), wsWord("SLOTH"), wsWord("TRACE"), wsWord("PIANO"))}${next}
        ${col(2, "Colors", wsTiles("CRANE", WS_FB), wsWord("SLOTH"), wsWord("TRACE"), wsWord("PIANO"))}${next}
        ${col(3, "Cross out", wsTiles("CRANE", WS_FB), wsWord("SLOTH", "is-struck"), wsWord("TRACE", "is-solved"), wsWord("PIANO", "is-struck"))}
      </div>${WS_KEY()}`; }, go: "Play" },
    // B3: four numbered steps down to the solution, all pictures in one column
    b3: { cls: "is-b3", html: () => `<div class="dp-ws-name">Unstruck</div>
      <h3>16 words. One is the secret.</h3>
      <div class="dp-ws-line">
        <div><i>1</i><b>Guess a word</b>${wsWord("CRANE", "is-picked")}</div>
        <div><i>2</i><b>Read the colors</b>${wsTiles("CRANE", WS_FB)}${WS_KEY()}</div>
        <div><i>3</i><b>Cross out</b>${wsWord("SLOTH", "is-struck")}</div>
        <div class="is-end"><i>4</i><b>One left? Solved!</b>${wsWord("TRACE", "is-solved")}</div>
      </div>`, go: "Play" },
    // B4: big pictures on the ad's cream
    b4: { cls: "is-b4", html: () => `<div class="dp-ws-name">Unstruck</div>
      <h3>Find the secret word</h3>
      <div class="dp-ws-big">
        <div>${wsWord("CRANE")}<p><b>Guess</b> one of 16 words.</p></div>
        <div>${wsTiles("CRANE", WS_FB)}<p><b>Green:</b> right spot. <b>Yellow:</b> other spot.</p></div>
        <div><span class="dp-ws-pair">${wsWord("SLOTH", "is-struck", "rotate:-4deg")}${wsWord("PIANO", "is-struck", "rotate:3deg")}</span><p><b>Cross out</b> what can't be it.</p></div>
      </div>`, go: "Play" },
    // C: like the ad, almost no text
    c: { cls: "is-poster", html: () => `<div class="dp-ws-name">Unstruck</div>
      <h3>Find the <em>one</em> word.<br><s>Strike out</s> the rest.</h3>
      <div class="dp-ws-pile" aria-hidden="true">
        ${[["TRAIL", 2, 6, -13], ["NOISE", 66, 2, 9], ["PLANT", -2, 62, 14], ["STORM", 70, 60, -12], ["CHAIR", 34, 78, -4]].map(([w, x, y, r]) => wsWord(w, "is-struck", `left:${x}%;top:${y}%;rotate:${r}deg`)).join("")}
        <span class="dp-ws-win">SHAPE<i><svg viewBox="0 0 24 24" width="13" height="13"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg></i></span>
      </div>
      <p class="dp-ws-foot">We'll show you how on your first grid.</p>`, go: "Play" },
    // D: no card over the game, only a strip at the bottom: the real grid stays in view
    d: { cls: "is-sheet", html: () => `<h3>One of these words is the secret.</h3>
      <p>Tap a word <b>twice</b>, then press <b>Guess</b>. The colors show you how close you are.</p>`, go: "Start" }
  };
  function stillCard({ cls = "", html, go }, then) {
    const el = document.createElement("div");
    el.className = `dp-welcome dp-ws ${cls}`;
    el.innerHTML = `<div class="dp-intro-card dp-start-card dp-welcome-card" role="dialog" aria-label="Welcome to Unstruck">${html()}<button type="button" class="dp-next dp-start-play">${go}</button></div>`;
    let done = false;
    el.addEventListener("click", event => { event.stopPropagation(); if (done) return; done = true; track("welcome-closed"); firstStep("start"); logStep("start"); el.remove(); then(); });
    ($("dailyPickScreen") || document.body).appendChild(el);
  }
  // Test site: the welcome as one card with the four steps, each with a small
  // picture that plays once (no looping demo).
  function welcomeList(then, label = "Let's go") {
    const el = document.createElement("div");
    el.className = "dp-welcome";
    const fb = (w, kinds) => `<span class="dp-wl-fb">${[...w].map((l, i) => `<i class="is-${kinds[i]}" style="--i:${i}">${l}</i>`).join("")}</span>`;
    const chip = c => `<span class="dp-help-chip" style="background:var(--dp-${c})"></span>`;
    el.innerHTML = `<div class="dp-intro-card dp-start-card dp-welcome-card dp-wl" role="dialog" aria-label="Welcome">
      <div class="dp-welcome-hi">Welcome to</div>
      <div class="dp-start-title">Unstruck</div>
      <div class="dp-start-pitch"><b>16 words. One is the secret.</b> Find it!</div>
      <ol class="dp-wl-steps">
        <li style="--d:0"><span class="dp-wl-pic"><span class="dp-wd-word dp-wl-pick">CRANE</span><span class="dp-wl-go">Guess</span></span>
          <span>Tap a word <b>twice</b>, then press <b>Guess</b>.</span></li>
        <li style="--d:1"><span class="dp-wl-pic">${fb("CRANE", ["present", "correct", "correct", "absent", "correct"])}</span>
          <span>The colors compare it to the secret: <span class="dp-wl-key">${chip("hit")}right spot</span> <span class="dp-wl-key">${chip("near")}other spot</span> <span class="dp-wl-key">${chip("miss")}not in it</span></span></li>
        <li style="--d:2"><span class="dp-wl-pic dp-wl-two"><span class="dp-wd-word dp-wl-strike">SLOTH</span><span class="dp-wd-word dp-wl-strike">PIANO</span></span>
          <span>Tap a word <b>once</b> to <b>cross it out</b> when it can't be the secret.</span></li>
        <li style="--d:3"><span class="dp-wl-pic">${fb("TRACE", Array(5).fill("correct"))}</span>
          <span><b>Keep guessing</b> until it's all green!</span></li>
      </ol>
      <button type="button" class="dp-next dp-start-play">${label}</button></div>`;
    let done = false;
    const close = () => { if (done) return; done = true; track("welcome-closed"); el.remove(); then(); };
    el.addEventListener("click", event => { event.stopPropagation(); if (event.target === el || event.target.closest(".dp-start-play")) close(); });
    ($("dailyPickScreen") || document.body).appendChild(el);
  }
  // The demo: it waits under a "How to play" note, plays once when that's
  // tapped, then waits again (tap to watch again). The secret is TRACE.
  function welcomeDemo(el, timers, stopped) {
    const box = el.querySelector(".dp-wd"), hand = el.querySelector(".dp-wd-hand"), row = el.querySelector(".dp-wd-row"), go = el.querySelector(".dp-wd-go");
    const word = w => el.querySelector(`.dp-wd-word[data-w="${w}"]`);
    const fb = { crane: ["present", "correct", "correct", "absent", "correct"], trace: ["correct", "correct", "correct", "correct", "correct"] };
    const show = (w) => { row.innerHTML = [...w].map((l, i) => `<i class="is-${fb[w][i]}" style="--i:${i}">${l.toUpperCase()}</i>`).join(""); };
    const step = n => el.querySelectorAll(".dp-welcome-steps li").forEach(li => li.classList.toggle("is-now", +li.dataset.s === n));
    const at = target => { const b = box.getBoundingClientRect(), t = target.getBoundingClientRect(); hand.style.transform = `translate(${t.left - b.left + t.width / 2 - 4}px, ${t.top - b.top + t.height / 2 + 4}px)`; };
    const tap = () => { hand.classList.remove("is-tap"); void hand.offsetWidth; hand.classList.add("is-tap"); };
    const waiting = () => { el.querySelectorAll(".dp-wd-word").forEach(w => w.className = "dp-wd-word"); row.innerHTML = "<i></i>".repeat(5); go.classList.remove("is-on"); hand.classList.add("is-rest"); box.classList.add("is-intro"); step(0); };
    waiting();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      hand.hidden = true;
      return { play() { box.classList.remove("is-intro"); show("crane"); word("crane").classList.add("is-guessed"); word("sloth").classList.add("is-struck"); return true; } };
    }
    const plan = [
      [0, () => { box.classList.remove("is-intro"); step(1); }],
      [500, () => { hand.classList.remove("is-rest"); at(word("crane")); }],
      [900, tap], [1150, () => { tap(); word("crane").classList.add("is-picked"); go.classList.add("is-on"); }],
      [1600, () => at(go)], [2000, () => { tap(); word("crane").className = "dp-wd-word is-guessed"; go.classList.remove("is-on"); show("crane"); step(2); }],
      [3500, () => { step(3); at(word("sloth")); }], [3900, () => { tap(); word("sloth").classList.add("is-struck"); }],
      [4300, () => at(word("mouse"))], [4700, () => { tap(); word("mouse").classList.add("is-struck"); }],
      [5300, () => { step(4); at(word("trace")); }], [5700, tap], [5950, () => { tap(); word("trace").classList.add("is-picked"); go.classList.add("is-on"); }],
      [6400, () => at(go)], [6800, () => { tap(); word("trace").className = "dp-wd-word is-solved"; go.classList.remove("is-on"); show("trace"); }],
      [7300, () => hand.classList.add("is-rest")],
      [9000, () => { running = false; waiting(); }]
    ];
    let running = false;
    return {
      play() {
        if (running || stopped()) return false;
        running = true;
        plan.forEach(([ms, fn]) => timers.push(setTimeout(() => { if (!stopped()) fn(); }, ms)));
        return true;
      }
    };
  }

  // A new player's first day: on grids 2 and 3, one bubble once they've
  // picked their first word there, on what's different.
  const NEW_TIPS_KEY = "umt.unstruck.newTipsDay";
  // Test site: play as a brand-new player (see ?new at the top).
  const testBackup = () => { try { return !!localStorage.getItem(TEST_BACKUP_KEY); } catch (e) { return false; } };
  function testAsNewPlayer(group) { location.href = `${location.pathname}?new=${group}`; }
  // Under the game: the way in, and back out.
  if (GAME_PAGE) setTimeout(() => {
    if (document.querySelector(".dp-test-bar")) return;
    const bar = document.createElement("div");
    bar.className = "dp-test-bar";
    bar.innerHTML = `<small>See it as a new player</small><button type="button" data-as="b1">B1</button><button type="button" data-as="b2">B2</button><button type="button" data-as="b3">B3</button><button type="button" data-as="live">Day 1</button><button type="button" data-as="day2">Day 2</button><button type="button" data-as="day3">Day 3</button><button type="button" data-as="1">Old: usual 3 grids</button><button type="button" data-as="2">Old: Tutorial 2</button>${testBackup() ? `<button type="button" data-as="">Back to my own game</button>` : ""}`;
    bar.addEventListener("click", event => { const b = event.target.closest("button"); if (b) b.dataset.as ? testAsNewPlayer(b.dataset.as) : testRestore(); });
    document.body.appendChild(bar);
  }, 0);
  function testRestore() {
    try {
      const data = JSON.parse(localStorage.getItem(TEST_BACKUP_KEY) || "null");
      if (!data) return;
      Object.keys(localStorage).filter(k => k.startsWith("umt.") && k !== "umt.unstruck.device").forEach(k => localStorage.removeItem(k));
      for (const [k, v] of Object.entries(data)) localStorage.setItem(k, v);
      localStorage.removeItem(TEST_BACKUP_KEY);
    } catch (e) { return; }
    location.href = location.pathname;
  }
  // ---- New-player test: three ways in (a third of brand-new players each) ---------------
  // A "card": the opening rules card, then they play (no tips).
  // B "tips": no opening card, the tips on grid 1 as they play.
  // C "new": the new tutorial (grid 1 straight away, one tap picks the first word, then
  //   short bubbles as they play: see tutStart). The same end screen as everyone.
  // Test site: ?onboard=card, tips or new picks the group (for a new browser), and
  // ?onboard=live what new players get on the live site today: the welcome card, then the tips.
  const ONB_KEY = "umt.unstruck.onboard";
  const ONB_GROUPS = ["card", "tips", "new"];
  const ONB_PARAM = (() => { try { const v = new URLSearchParams(location.search).get("onboard"); return ONB_GROUPS.includes(v) || (TEST_SITE && ["live", "solve", "short", "easy", "direct"].includes(v)) ? v : ""; } catch (e) { return ""; } })();
  const fromAd = () => { try { const ad = JSON.parse(localStorage.getItem(AD_KEY) || "null"); return !!ad && ad.src === "reddit" && ad.day === today(); } catch (e) { return false; } };
  // How long a visitor from an ad looks before their first tap (seconds with the page in view):
  // step-stay0 at the start, then at 3, 10 and 30 seconds; it stops once they tap a word (admin, Evaluation).
  function stayClock() {
    let seen = 0;
    logStep("stay0");
    const timer = setInterval(() => {
      if (eventsSent.has("first-tap")) return clearInterval(timer);
      if (document.hidden) return;
      seen++;
      if ([3, 10, 30].includes(seen)) logStep(`stay${seen}`);
      if (seen >= 30) clearInterval(timer);
    }, 1000);
  }
  function onboardGroup() {
    let g = store.get(ONB_KEY);
    if (ONB_GROUPS.includes(g) || ["live", "solve", "short", "easy", "direct"].includes(g)) return g;
    if (DEMO || Object.keys(loadHistory()).length || introSeen()) return ""; // (not a brand-new player: unchanged, not counted)
    // (As on the live site: grid 1's feedback on all three grids.)
    const ad = !ONB_PARAM && fromAd();
    g = (TEST_SITE && ONB_PARAM) || "easy";
    store.set(ONB_KEY, g);
    if (ad && store.get(ONB_KEY) === g) {
      track(`tut-${g === "live" ? "old" : g}`); // (admin, Tutorial test)
      try { localStorage.setItem(STEPS_KEY, slots.daily?.state?.date || today()); } catch (e) { /* storage blocked */ }
      logStep("on");
      stayClock();
    }
    track(`onb-${g}`);
    if (g === "new") { settings.firstPick = "single"; saveSettings(); } // (a grid's first word: one tap picks it)
    return g;
  }
  // Tutorial 4 ("easy"): the old tips on today's grid 1, and all three grids of the first day show
  // grid 1's feedback. The usual three kinds from the next day.
  // One new kind of grid per day played: day 1 is grid 1 three times (easy: true), day 2 grids 1, 1
  // and 2 (easy: 2), then the usual three. (Day 2's last grid is the day's grid 2: its words were picked for it.)
  const easyGrids = (list, easy) => (easy === 2 ? [{ ...list[0], ...LEVELS[0] }, { ...list[2], ...LEVELS[0] }, { ...list[1], ...LEVELS[1] }] : list.map(p => ({ ...p, ...LEVELS[0] })));
  // How many kinds they've had, by the days they finished (without the day "but"): 0 to 3.
  function kindsMet(but) {
    if (!easyStart()) return 3;
    let past = {};
    try { past = JSON.parse(localStorage.getItem(HISTORY_KEY)) || {}; } catch (e) { /* none */ } // (the Daily's, also from a past game)
    const days = Object.entries(past).filter(([d]) => d !== but).map(([, x]) => x);
    return days.some(x => !x.easy) ? 3 : days.some(x => x.easy === 2) ? 2 : days.length ? 1 : 0;
  }
  function easyDay() {
    const met = kindsMet(state.date);
    if (state.rounds.some(r => r.guesses.length)) return;
    // (A day with a new kind of grid: that one comes with its tips.)
    if (met === 1 || met === 2) store.set(NEW_TIPS_KEY, state.date);
    if (state.easy || met > 1) return;
    state.easy = met ? 2 : true;
    puzzles = easyGrids(puzzles, state.easy);
    slots.daily = { ...slots.daily, puzzles, state };
    save();
    render();
  }
  const easyStart = () => ["easy", "direct"].includes(store.get(ONB_KEY));
  const asLive = () => TEST_SITE && ["live", "easy", "direct"].includes(store.get(ONB_KEY));
  // The new tutorial's first game (the Daily, before or just after it's finished).
  const simpleFirst = () => game === "daily" && playMode === "daily" && !DEMO && store.get(ONB_KEY) === "new"
    && Object.keys(loadHistory()).filter(d => d !== state?.date).length === 0;
  // ---- C: the new tutorial ---------------------------------------------------------------
  // Learn by playing. Grid 1 comes straight up; its guess spot says what to do, and one
  // tap picks the first word. After that, one short bubble at the moment it matters, never
  // in the way of a tap (taps go through it):
  //   1. after the first guess: what its colors say, and a word they rule out, with the
  //      hand on it ("tap it once to cross it out")
  //   2. once a word's crossed out: tap a word twice to pick the next guess
  //   3. a word picked: "Now tap Guess", the hand on it
  // Grids 2 and 3 get one line each as they start, and grid 3 a counting tip after its
  // first guess. "tutorial-start" when grid 1 starts, "tutorial-done" when it's solved.
  let tutc = null;   // grid 1's guidance: { step: "pick" | "clue" | "more" | "go", crossed, ex, last, shown }
  let tutMsg = null; // the bubble up now: { text, hand (a function: what the hand points at), small, drop (any tap sends it off), at }
  let tutTaught = false; // crossing out explained (a grid 1 solved in one guess leaves it for grid 2)
  function tutStart() {
    tutc = { step: "pick", crossed: false, shown: 0 };
    track("tutorial-start");
  }
  function tutEnd() {
    if (!tutc) return;
    tutc = null;
    tutHide();
    track("tutorial-done");
  }
  function tutSay(text, opts = {}) {
    tutMsg = { text, ...opts, at: Date.now() };
    tutShow();
  }
  function tutHide() {
    tutMsg = null;
    $("dpTutSay")?.remove();
    $("dpTutHand")?.remove();
  }
  // Draws the bubble (and the hand), clear of the guess's feedback and the Guess button.
  function tutShow() {
    if (!tutMsg || !$("dailyPickRoot")?.querySelector(".dp-board")) return;
    const screen = $("dailyPickScreen");
    let say = $("dpTutSay");
    if (!say) { say = document.createElement("div"); say.id = "dpTutSay"; say.className = "dp-coach-say dp-think is-passive"; screen.appendChild(say); }
    const html = `<span class="dp-say-text">${clk(tutMsg.text)}</span><i class="dp-think-dot is-1"></i><i class="dp-think-dot is-2"></i>`;
    if (say.dataset.html !== html) { say.innerHTML = html; say.dataset.html = html; say.classList.remove("is-pop"); void say.offsetWidth; say.classList.add("is-pop"); }
    say.classList.toggle("is-small", !!tutMsg.small);
    const target = tutMsg.hand?.() || null;
    const tb = target?.getBoundingClientRect();
    let hand = $("dpTutHand"), handBox = null;
    if (tb?.width) {
      if (!hand) { hand = document.createElement("div"); hand.id = "dpTutHand"; hand.className = "dp-coach-hand"; hand.innerHTML = HAND_HTML; screen.appendChild(hand); }
      const x = tb.left + tb.width / 2, y = tb.top + tb.height * (target.id === "dpGuess" ? .6 : .62);
      hand.style.left = `${x}px`;
      hand.style.top = `${y}px`;
      handBox = { left: x - 24, right: x + 46, top: y - 6, bottom: y + 72 };
    } else hand?.remove();
    const drop = $("dpDrop");
    placeThink(say, target || drop, handBox ? [{ b: handBox, weight: 12 }] : [], [drop, drop, $("dpGuess"), document.querySelector("#dailyPickRoot .dp-key-row")], [...document.querySelectorAll("#dailyPickRoot .dp-word")]);
  }
  // What a guess's colors say, in a few words, with the letters as little tiles.
  function tutColors(g, f) {
    const by = kind => [...new Set([...g].filter((c, i) => f[i] === kind))];
    const green = by("correct"), yellow = by("present").filter(c => !green.includes(c));
    const gray = by("absent").filter(c => !green.includes(c) && !yellow.includes(c));
    const tiles = (a, kind) => `<span class="dp-say-tiles">${a.map(c => tile(c, kind)).join("")}</span>`;
    const one = a => a.length === 1;
    return [
      green.length && `${tiles(green, "correct")} ${one(green) ? "is in the right spot" : "are in the right spots"}.`,
      yellow.length && `${tiles(yellow, "present")} ${one(yellow) ? "is in the word, but in another spot" : "are in the word, but in other spots"}.`,
      gray.length && `${tiles(gray, "absent")} ${one(gray) ? "is" : "are"} not in the word.`
    ].filter(Boolean).join(" ");
  }
  // A word the guess rules out, and why in a few words (a gray letter first: the easiest to see).
  function tutExample(g, f) {
    const r = round(), p = puzzles[current];
    const open = p.words.filter(w => !r.guesses.includes(w) && !r.struck.includes(w) && fbKey(g, w) !== f.join());
    for (const kind of ["absent", "correct", "present"]) {
      for (const w of open) {
        const why = whyOut(w, g, f, kind);
        if (!why) continue;
        const L = tile(why.letter, kind);
        const text = kind === "absent" ? `${up(w)} has ${L}, so it's out.`
          : kind === "correct" ? `${up(w)} has no ${L} in that spot, so it's out.`
          : w.includes(why.letter) ? `${up(w)} has ${L} in that same spot, so it's out.`
          : `${up(w)} has no ${L}, so it's out.`;
        return { w, text };
      }
    }
    return open[0] ? { w: open[0], text: `${up(open[0])} doesn't match the colors, so it's out.` } : null;
  }
  // Grid 1, after a guess (not solved): the colors, then one word to cross out.
  function tutClue() {
    const r = round(), p = puzzles[current];
    const g = r.guesses[r.guesses.length - 1], f = feedback(g, p.answer);
    const ex = tutExample(g, f);
    tutc.step = "clue";
    tutc.ex = ex?.w || "";
    tutc.last = "";
    tutc.shown++;
    tutTaught = true;
    track("clue-shown");
    tutClueSay(`<span class="dp-say-head"><b>A clue!</b> ${tutColors(g, f)}</span>${ex ? `${ex.text} <b>Tap it once</b> to cross it out.` : "Cross out words that can't be it: <b>tap once</b>."}`);
  }
  function tutClueSay(text) {
    tutc.clue = text;
    const ex = tutc.ex;
    tutSay(text, { hand: () => ex && !round().struck.includes(ex) ? wordEl(ex) : null });
  }
  // What grid 1's bubble says now, after a tap.
  function tutStep() {
    if (!tutc) return;
    if (tutc.step === "go") return tutSay("Now tap <b>Guess</b>.", { hand: () => $("dpGuess"), small: true });
    if (tutc.last) {
      // A word crossed out that could still be it: most likely they meant to pick it.
      return tutSay(`<b>One tap crosses a word out.</b><br>Tap ${up(tutc.last)} again to pick it.`, { hand: () => wordEl(tutc?.last), small: true });
    }
    if (tutc.step === "more") return tutSay("<b>Nice!</b> Cross out any others that can't be it.<br>Then tap a word <b>twice</b> to pick your next guess.");
    if (tutc.step === "clue" && tutc.clue) return tutClueSay(tutc.clue);
  }
  function tutAfterTap(word) {
    if (shortEx && word === shortEx && round().struck.includes(word)) { shortEx = ""; return shortTip(500); }
    if (!tutc || !simpleFirst() || current !== 0 || !["clue", "more", "go"].includes(tutc.step)) return;
    const r = round(), p = puzzles[current];
    const fits = !r.guesses.some(g => fbKey(g, word) !== fbKey(g, p.answer));
    tutc.last = "";
    if (selected) tutc.step = "go";
    else if (r.struck.includes(word)) {
      if (fits) tutc.last = word;
      else {
        if (!tutc.crossed) track("clue-crossed");
        // (the "Nice!" once; after that, the bubble gets out of the way)
        if (tutc.step === "more") return tutHide();
        tutc.crossed = true;
        tutc.step = "more";
      }
    } else if (tutc.step === "go") tutc.step = tutc.crossed ? "more" : "clue";
    tutStep();
  }
  // The first time a player guesses on grid 2 and on grid 3: what it says, on their own guess.
  const GRID_SEEN = { split: "umt.unstruck.splitSeen", counts: "umt.unstruck.countsSeen" };
  const gridNew = () => { const key = GRID_SEEN[puzzles[current]?.mode]; return !!key && !puzzles[current].kind && playMode === "daily" && !DEMO && !coach && !asLive() && firstDay() && !store.get(key); };
  // It looks like Tutorial 2: the words dim, the letters it's about light up, and a bubble in
  // their color points at them. It takes the place of the panel underneath, so nothing moves;
  // the clock waits, and Next goes on. (Redrawn with the board: gx keeps the step.)
  let gx = null; // { r, grid, steps, step, at }
  function gridExplain() {
    const r = round(), grid = current;
    if (!gridNew() || r.solved || r.guesses.length !== 1) return false;
    const mode = puzzles[grid].mode, g = r.guesses[0], G = `<b>${g.toUpperCase()}</b>`, f = feedback(g, puzzles[grid].answer);
    const list = (a, and) => a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} ${and} ${a[a.length - 1]}`;
    let steps;
    if (mode === "counts") {
      const [c, n] = fbCounts(g, puzzles[grid].answer), count = countsExample(), of = k => k ? `<b>${k}</b> ${k === 1 ? "letter" : "letters"} of ${G}` : `No letter of ${G}`;
      steps = c + n ? [
        { kind: "correct", on: [1], lead: `${cap(colorName("hit"))}: right spot`, sub: of(c) },
        { kind: "present", on: [2], lead: `${cap(colorName("near"))}: wrong spot`, sub: of(n) },
        // (counting is the trick: a word that shares another number of letters is out)
        { kind: "plain", on: [1, 2], lead: `The secret has ${c + n} ${c + n === 1 ? "letter" : "letters"} of ${g.toUpperCase()}`, sub: count && count.shares !== count.secretShares ? `<b>${count.word.toUpperCase()}</b> has ${count.shares || "none"}, so it's out` : "Which? That's hidden" }
      ] : [{ kind: "plain", on: [1, 2], lead: `No letter of ${g.toUpperCase()} is in the word`, sub: "A great clue!" }];
    } else {
      const at = on => [...g].map((x, k) => k).filter(k => (f[k] !== "absent") === on), yes = at(true), no = at(false);
      const has = [...new Set(yes.map(k => g[k]))], bold = c => `<b>${c.toUpperCase()}</b>`;
      const not = [...new Set(no.map(k => g[k]))].map(c => has.includes(c) ? `only ${["", "one", "two", "three"][yes.filter(k => g[k] === c).length]} ${bold(c)}` : `no ${bold(c)}`);
      steps = [
        yes.length && { kind: "plain", on: yes, lead: `${cap(colorName("hit"))}-${colorName("near")}: in the word`, sub: `${list(has.map(bold), "and")}, but the spot is hidden` },
        no.length && { kind: "absent", on: no, lead: "Gray: not in the word", sub: cap(not.join(", ")) }
      ].filter(Boolean);
    }
    tutHide();
    setTimeout(() => {
      if (current !== grid || r.guesses.length !== 1 || r.solved || round() !== r || !gridNew()) return;
      store.set(GRID_SEEN[mode], "1");
      track(`${mode}-explained`);
      selected = "";
      stopClock();
      gx = { r, grid, steps, step: 0, at: Date.now() };
      render();
    }, 1000);
    return true;
  }
  function gxNext() {
    if (!gx || Date.now() - gx.at < 320) return; // (a double tap never skips one)
    gx.at = Date.now();
    if (++gx.step < gx.steps.length) return render();
    gx = null;
    render();
    startClock();
    if (simpleFirst() && !tutTaught) { tutTaught = true; tutSay("Now <b>tap once</b> to cross out words that can't be it.<br>Tap a word <b>twice</b> to pick it.", { drop: true }); }
  }
  function gxShow() {
    if (gx && (gx.r !== state?.rounds?.[current] || gx.r.solved)) gx = null;
    const center = document.querySelector("#dailyPickRoot .dp-center"), step = gx && center && gx.steps[gx.step];
    $("dailyPickScreen")?.classList.toggle("is-gx", !!step);
    if (!step) return;
    const letters = [...document.querySelectorAll("#dpDrop .dp-row > *")];
    letters.forEach((x, i) => x.classList.add(step.on.includes(i) ? "is-lit" : "is-dim"));
    const el = document.createElement("div");
    el.className = `dp-gx${Date.now() - gx.at < 400 ? " is-fresh" : ""}`;
    el.innerHTML = `<div class="dp-gx-say"><div class="dp-lesson is-${step.kind}" role="status"><b>${step.lead}</b><span>${step.sub}</span></div></div>
      <button type="button" class="dp-next dp-solve-next">${gx.step === gx.steps.length - 1 ? "Got it" : "Next"}${gx.steps.length > 1 ? `<span class="dp-pips" aria-hidden="true">${gx.steps.map((x, i) => `<i class="${i <= gx.step ? "is-on" : ""}"></i>`).join("")}</span>` : ""}</button>`;
    el.addEventListener("click", event => { event.stopPropagation(); gxNext(); });
    center.appendChild(el);
    // (the bubble's own size and place, not what it measures while it pops in)
    const tip = el.querySelector(".dp-lesson"), box = { left: el.getBoundingClientRect().left + tip.offsetLeft, width: tip.offsetWidth }, t = step.on.map(i => letters[i]?.getBoundingClientRect()).filter(Boolean);
    // One arrow for each letter it's about.
    const mid = box.width / 2, at = t.map(b => b.left + b.width / 2 - box.left).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
    tip.style.setProperty("--at", `${at[0]}px`);
    tip.insertAdjacentHTML("beforeend", at.filter((x, i) => !i || (x > 14 && x < box.width - 14)).map(x => `<i class="dp-gx-tip" style="left:${x}px"></i>`).join(""));
  }
  // Tutorial 3, today's grid 1: up to two words the player's own guess rules out, each for a
  // different kind of reason ("ROBOT has no A", then "SKATE doesn't end in T").
  let shortSeen = []; // the kinds of reason shown so far
  let shortEx = "";
  function shortTip(wait) {
    const r = round(), grid = current, n = r.guesses.length;
    if (!shortTut() || game !== "daily" || playMode !== "daily" || grid !== 0 || !n || r.solved || shortSeen.length > 1 || !firstDay() || Object.keys(loadHistory()).some(d => d !== state.date)) return;
    const p = puzzles[0], g = r.guesses[n - 1], f = feedback(g, p.answer);
    const open = p.words.filter(w => !r.guesses.includes(w) && !r.struck.includes(w) && w !== p.answer);
    let ex = null;
    for (const kind of ["present", "correct", "absent"]) {
      if (ex || shortSeen.includes(kind)) continue;
      for (const w of open) {
        const why = whyOut(w, g, f, kind), i = why && kind === "correct" ? [...g].findIndex((c, k) => f[k] === "correct" && w[k] !== c) : -1;
        // (a plain reason only: the letter's missing, the start or the end is wrong, or it has a gray letter)
        if (!why || (kind === "present" && w.includes(why.letter)) || (kind === "correct" && ![0, 4].includes(i))) continue;
        const L = why.letter.toUpperCase();
        ex = { w, kind, text: kind === "present" ? `has no ${tile(L, kind)}` : kind === "absent" ? `has ${/[aefhilmnorsx]/i.test(L) ? "an" : "a"} ${tile(L, kind)}` : `doesn't ${i ? "end in" : "start with"} ${tile(L, kind)}` };
        break;
      }
    }
    if (!ex) return;
    setTimeout(() => {
      if (state?.rounds?.[0] !== r || current !== 0 || r.guesses.length !== n || r.solved || r.struck.includes(ex.w) || selected) return;
      shortSeen.push(ex.kind);
      shortEx = ex.w;
      track(`short-tip${shortSeen.length}`);
      tutSay(`<b>${up(ex.w)} ${ex.text}</b><br>${shortSeen.length === 1 ? "Tap it once to cross it out." : "So it's out too."}`, { hand: () => r.struck.includes(ex.w) ? null : wordEl(ex.w), drop: true, small: true });
    }, wait);
  }
  function tutAfterGuess() {
    if (gridExplain()) return;
    shortTip(1000);
    if (!simpleFirst()) return;
    const r = round(), grid = current;
    tutHide();
    if (grid === 0 && tutc) {
      if (r.solved) return tutEnd();
      // The first clue (and again after the second guess if nothing's been crossed out yet).
      if (r.guesses.length === 1 || (!tutc.crossed && tutc.shown < 2)) {
        tutc.step = "wait";
        const n = r.guesses.length;
        setTimeout(() => { if (tutc && current === 0 && round().guesses.length === n && !round().solved) tutClue(); }, 900);
      } else tutc.step = "own";
      return;
    }
    if (r.solved || r.guesses.length !== 1) return;
    const mode = puzzles[grid].mode;
    setTimeout(() => {
      if (current !== grid || round().guesses.length !== 1 || round().solved) return;
      if (mode === "counts") {
        // Grid 3: how to use the counts, on a word this guess rules out.
        const ex = countsExample();
        if (!ex) return;
        const [c, n] = fbCounts(ex.guess, puzzles[grid].answer);
        const letters = k => `<b>${k}</b> ${k === 1 ? "letter" : "letters"}`;
        tutSay(ex.shares !== ex.secretShares
          ? `${up(ex.guess)} got ${countChip(c, "correct")} ${countChip(n, "present")}, so the secret shares ${letters(ex.secretShares)} with it. ${up(ex.word)} shares ${ex.shares}, so it's out: <b>tap it once</b>.`
          : `If ${up(ex.word)} were the secret, ${up(ex.guess)} would show ${countChip(ex.shows[0], "correct")} ${countChip(ex.shows[1], "present")}. It doesn't, so it's out: <b>tap it once</b>.`,
        { hand: () => round().struck.includes(ex.word) ? null : wordEl(ex.word), drop: true });
      } else if (!tutTaught) {
        tutTaught = true;
        tutSay("Now <b>tap once</b> to cross out words that can't be it.<br>Tap a word <b>twice</b> to pick it.", { drop: true });
      }
    }, 900);
  }
  // Grids 2 and 3, as they start: what's different, in one line (play goes on underneath;
  // any tap sends it off).
  function tutGridStart(mode) {
    const text = mode === "split"
      ? `<b>Grid 2:</b> ${splitTile("a")} means the letter is in the word, but not whether it's in the right spot.`
      : `<b>Grid 3:</b> no colors, just counts: ${countChip(2, "correct")} letters in the right spot, ${countChip(1, "present")} in the wrong spot.`;
    setTimeout(() => { if (simpleFirst() && puzzles[current]?.mode === mode && !round().guesses.length) tutSay(text, { drop: true }); }, 700);
  }
  // (grid 2: a small "same as before" at its start, with the hand; grids 2
  // and 3: what's different, after the first guess)
  function newTipsDay() {
    try { return playMode === "daily" && dailyLike() && !coach && localStorage.getItem(NEW_TIPS_KEY) === state.date; } catch (e) { return false; }
  }
  function gridTip(stage, extra) {
    const key = `${current}:${stage}`;
    state.pickTips = Array.isArray(state.pickTips) ? {} : state.pickTips || {};
    if (state.pickTips[key]) return;
    state.pickTips[key] = true;
    save();
    tip = { mode: puzzles[current].mode, grid: current, stage, at: Date.now(), ...extra };
    tipShow();
  }
  // Grid 3: a word the first guess's counts rule out (never the answer).
  const fbCounts = (g, w) => { const f = feedback(g, w); return [f.filter(x => x === "correct").length, f.filter(x => x === "present").length]; };
  // Grid 3's example: a word the first guess rules out, ideally one that
  // shares a different number of letters with the guess than the secret does
  // (that's the counting trick the tip teaches).
  function countsExample() {
    const r = round(), p = puzzles[current], g = r.guesses[0], want = fbCounts(g, p.answer), sum = c => c[0] + c[1];
    const open = p.words.filter(x => x !== p.answer && !r.guesses.includes(x) && !r.struck.includes(x));
    const w = open.find(x => sum(fbCounts(g, x)) !== sum(want)) || open.find(x => fbCounts(g, x).join() !== want.join());
    return w ? { word: w, guess: g, shows: fbCounts(g, w), shares: sum(fbCounts(g, w)), secretShares: sum(want) } : null;
  }
  // Grid 2: once a word's picked (tapped twice), the hand points at Guess.
  function maybePressTip() {
    if (!newTipsDay() || !selected || round().guesses.length || puzzles[current]?.mode !== "split") return;
    gridTip("press");
  }
  function maybeStartTip() {
    if (!newTipsDay() || round().guesses.length || puzzles[current]?.mode !== "split") return;
    gridTip("same");
  }
  function maybeGuessTip() {
    const r = round();
    if (gridNew()) return; // (gridExplain says it)
    if (!newTipsDay() || r.solved || r.guesses.length !== 1 || !["split", "counts"].includes(puzzles[current]?.mode)) return;
    const grid = current;
    setTimeout(() => { if (current === grid && round().guesses.length === 1 && !round().solved) gridTip("pick", puzzles[grid].mode === "counts" ? countsExample() : null); }, 650);
  }

  function coachEnd(done) {
    if (!coach) return;
    settings.input = coach.prevInput;
    clearTimeout(coach.timer);
    coach = null;
    $("dailyPickScreen")?.classList.remove("is-coaching", "is-live");
    ["dpCoachHand", "dpCoachSay", "dpCoachDim", "dpCoachSplash", "dpCoachSkipWrap"].forEach(id => $(id)?.remove());
    document.querySelectorAll(".dp-coach-focus").forEach(el => el.classList.remove("dp-coach-focus"));
    try { localStorage.setItem(INTRO_SEEN_KEY, "1"); } catch (e) { /* private mode */ }
    if (done) { track("tutorial-done"); adTrack("tutorial-done"); }
  }

  // The words that can't be the secret, given every guess so far.
  function coachOut() {
    const r = round(), p = puzzles[current];
    return p.words.filter(w => !r.guesses.includes(w) && r.guesses.some(g => fbKey(g, w) !== fbKey(g, p.answer)));
  }
  const coachLeft = () => coachOut().filter(w => !round().struck.includes(w));
  const firstGuess = () => round().guesses[0];

  function coachSet(phase, msg = "") {
    // How far new players get (admin "Where new players stop"): picked a
    // word, made a guess, crossed one out.
    if (phase !== coach.phase && ["guess", "cross", "free"].includes(phase)) track(`tutorial-at-${phase}`);
    coach.phase = phase;
    coach.msg = msg;
    coachShow();
  }
  const coachCanGuess = () => !coach || coach.live || ["guess", "free"].includes(coach.phase);

  // Before a word tap goes through: is it one the tutorial wants now?
  function coachAllows(word) {
    if (!coach || coach.live) return true;
    const r = round();
    const struck = r.struck.includes(word);
    if (coach.phase === "pick" || coach.phase === "guess") {
      // Only one word on the go before the first guess.
      r.struck = r.struck.filter(w => w === word);
      if (selected && selected !== word) selected = "";
      return true;
    }
    if (coach.phase === "auto" || coach.phase === "wait") return false;
    if (coach.phase === "cross") {
      if (struck) return coachNo("That one's already crossed out.");
      if (!coachOut().includes(word)) return coachNo(`${up(word)} still fits, so it stays.`);
      return true;
    }
    return true;
  }
  function coachNo(msg) {
    const hand = $("dpCoachHand");
    hand?.classList.remove("is-nudge"); void hand?.offsetWidth; hand?.classList.add("is-nudge");
    coach.msg = `<span class="dp-say-no">${msg}</span>`;
    coachShow();
    return false;
  }

  // After a word tap went through.
  function coachAfterTap(word) {
    if (!coach) return;
    const r = round();
    coach.last = word;
    // On their own now: once they tap a word, the bubble gets out of the way.
    if (coach.phase === "free") { coach.quiet = true; return coachShow(); }
    if (coach.phase === "pick" || coach.phase === "guess") return coachSet(selected ? "guess" : "pick", r.struck.includes(word) ? "pickAgain" : "");
    if (coach.live && coach.phase === "cross") {
      if (selected) return coachSet("free");
      if (!r.struck.includes(word)) return;
      return coachOut().includes(word) ? coachSet("free", "yes")
        : coachSet("cross", `<span class="dp-say-no">${up(word)} still fits, so it could be it<br>(tap it again to pick it).</span>`);
    }
    // One right cross-out is enough: the rest go by themselves, then it's
    // the player's game.
    if (coach.phase === "cross" && r.struck.includes(word)) return coachLeft().length ? coachAutoCross() : coachSet("free");
  }

  // The lesson's learned after two examples: the rest cross themselves
  // out, one by one, then on to the next guess.
  function coachAutoCross() {
    coachSet("auto");
    clearTimeout(coach.timer);
    const step = () => {
      if (!coach || coach.phase !== "auto") return;
      const w = coachLeft()[0];
      if (!w) return coachSet("free");
      round().struck.push(w);
      toggled = { word: w, kind: "struck" };
      render();
      toggled = null;
      coach.timer = setTimeout(step, 260);
    };
    coach.timer = setTimeout(step, 900);
  }

  // After a guess: the first one decides the secret (before its feedback).
  function coachBeforeGuess() {
    if (coach && (coach.live || coach.phase === "guess") && !round().guesses.length) {
      const p = puzzles[current];
      if (!coach.live) p.answer = coachSecret(p.words, selected);
      const f = feedback(selected, p.answer);
      // Two worked examples: a word out for a gray letter, one out for a
      // green or yellow one.
      const out = p.words.filter(w => w !== selected && fbKey(selected, w) !== f.join());
      const pickBy = (kind, not) => out.find(w => w !== not && whyOut(w, selected, f, kind));
      const e1 = pickBy("absent");
      const e2 = pickBy("correct", e1) || pickBy("present", e1);
      coach.examples = [e1 && { w: e1, kind: "absent" }, e2 && { w: e2, kind: whyOut(e2, selected, f, "correct") ? "correct" : "present" }].filter(Boolean);
      if (!coach.examples.length && out[0]) coach.examples = [{ w: out[0] }];
    }
  }
  function coachAfterGuess() {
    if (!coach) return;
    const r = round();
    if (r.solved) return coach.live ? coachEnd(true) : coachSet("found");
    // The bubble steps aside while the tiles flip in, then explains them.
    if (coach.phase === "guess" && r.guesses.length === 1) { coachSet("wait"); return setTimeout(() => coach && coachSet("cross"), 650); }
    if (coach.live) { coach.quiet = r.guesses.length > 2; coach.msg = coach.quiet ? "" : "own"; }
    return coachSet("free", coach.msg);
  }

  // A tap anywhere (not on a word) moves past a message.
  function coachScreenTap(event) {
    if (event.target.id === "labChat") return; // (the test site's feedback chat: the bubble it's about stays up)
    // (not the tap that just closed a card and brought the tip up)
    if (tip && $("dpTipSay") && !event.target.closest?.(".dp-word") && Date.now() - (tip.at || 0) > 400) tipHide();
    if (tutMsg?.drop && !event.target.closest?.(".dp-word") && Date.now() - tutMsg.at > 400) tutHide();
    if (!coach) return;
    if (event.target.closest?.("#dpCoachSkip")) { event.stopPropagation(); track(`tutorial-skip-${coach.phase}`, `skipped at: ${coach.phase}`); adTrack("tutorial-skip"); const live = coach.live; coachEnd(false); if (!live) endPractice(); return; }
  }

  function coachEl(id, cls, parent = $("dailyPickScreen")) {
    let el = $(id);
    if (!el) { el = document.createElement("div"); el.id = id; el.className = cls; parent.appendChild(el); }
    return el;
  }
  const wordEl = w => document.querySelector(`#dailyPickRoot .dp-word[data-word="${w}"]`);

  // What the bubble says and points at, for the current phase.
  function coachContent() {
    const r = round(), p = puzzles[current];
    const twice = r.guesses.length || settings.firstPick !== "single";
    const g = firstGuess();
    const f = g ? feedback(g, p.answer) : null;
    const lit = r.guesses.length ? document.querySelector("#dpDrop") : null;
    const unstruck = p.words.filter(w => !r.struck.includes(w) && !r.guesses.includes(w));
    switch (coach.phase) {
      case "pick": {
        const demo = p.words[5];
        if (coach.msg === "pickAgain") return { text: `<b>Once more</b> to pick it!`, target: wordEl(coach.last), beside: true, noHand: coach.live, avoid: [...unstruck.map(wordEl), $("dpGuess")] };
        return { text: `16 words: find the one <b>secret</b> word.<br>To do that, ${twice ? "tap any word <b>twice</b> to pick it, then press <b>Guess</b>." : "tap any word to pick it, then press <b>Guess</b>."}`,
          target: coach.live ? null : wordEl(demo), double: twice, avoid: [...unstruck.map(wordEl), $("dpGuess")] };
      }
      case "guess":
        return { text: `Now press <b>Guess</b>.`, target: $("dpGuess") };
      case "wait":
        return { hide: true };
      case "cross": {
        // One word to cross out, and why (the feedback is right above).
        const exo = (coach.examples || []).find(x => !r.struck.includes(x.w));
        const ex = exo?.w;
        const lead = coach.msg ? `<span class="dp-say-lead">${coach.msg}</span>` : "";
        const why = ex ? (whyOut(ex, g, f, exo.kind) || whyOut(ex, g, f)) : null;
        return { text: `${lead}${why ? `${why.short}.<br><b>Tap it once</b> to cross it out (optional, but it helps).` : "Cross out a word that can't be it: <b>tap it once</b> (optional, but it helps)."}`,
          target: ex ? wordEl(ex) : null, avoid: [lit, document.querySelector("#dailyPickRoot .dp-key"), ...coachLeft().map(wordEl)], soft: unstruck.map(wordEl) };
      }
      case "auto":
        return { text: `<b>Yes!</b> I'll cross out the rest that can't be it.`, avoid: [lit, ...p.words.map(wordEl)] };
      case "free": {
        if (coach.quiet) return { hide: true };
        if (coach.live && coach.msg === "own") return { text: `<b>You've got this!</b> Finish it from here.<small>This is grid 1 of 3${state.easy ? "" : ", and grid 3 is the hardest"}.</small>`, avoid: [lit, $("dpGuess"), ...unstruck.map(wordEl)] };
        if (coach.live && selected) return { text: `Now press <b>Guess</b>.`, target: $("dpGuess") };
        if (coach.live) return { text: `${coach.msg === "yes" ? "<b>Yes!</b> " : ""}Cross out the rest that can't be it,<br>then tap your next guess <b>twice</b> to pick it.`,
          avoid: [lit, $("dpGuess"), ...unstruck.map(wordEl)] };
        return { text: `<b>Your turn!</b> Now pick your next word,<br>and finish it from here.`,
          avoid: [lit, $("dpGuess"), ...unstruck.map(wordEl)] };
      }
      case "found":
        return { text: `<b>Found it!</b> ${PARTY}`, avoid: [lit] };
    }
    return { text: "" };
  }

  // Draws the bubble (over the screen, never moving the board) and the hand.
  function coachShow() {
    if (!coach || !$("dailyPickRoot")?.querySelector(".dp-board")) return;
    document.querySelectorAll(".dp-coach-focus").forEach(el => el.classList.remove("dp-coach-focus"));
    $("dpCoachDim")?.remove();
    $("dpCoachSplash")?.remove();
    const c = coachContent();
    const say = coachEl("dpCoachSay", "dp-coach-say dp-think");
    const hand = coachEl("dpCoachHand", "dp-coach-hand");
    if (!hand.firstChild) hand.innerHTML = HAND_HTML;
    if (c.hide) { say.hidden = true; hand.hidden = true; return; }
    const skip = coachEl("dpCoachSkipWrap", "dp-coach-skipwrap", $("dailyPickScreen").querySelector(".dp-head") || $("dailyPickScreen"));
    if (!skip.firstChild) skip.innerHTML = `<button type="button" class="dp-coach-skip" id="dpCoachSkip">${coach.live ? "Hide tips" : "Skip tutorial"}</button>`;
    const html = `<span class="dp-say-text">${clk(c.text)}</span>${c.small ? `<small>${clk(c.small)}</small>` : ""}<i class="dp-think-dot is-1"></i><i class="dp-think-dot is-2"></i>`;
    if (say.dataset.html !== html) { say.innerHTML = html; say.dataset.html = html; say.classList.remove("is-pop"); void say.offsetWidth; say.classList.add("is-pop"); }
    say.hidden = false;
    // A message (no action yet) takes taps; otherwise taps go through it.
    say.classList.add("is-passive"); // every step is a tap on the board
    c.focus?.classList.add("dp-coach-focus");
    const target = c.target || null;
    const tb = target?.getBoundingClientRect();
    hand.hidden = !tb || !!c.noHand;
    let handBox = null;
    if (tb && !c.noHand) {
      const x = tb.left + tb.width / 2, y = tb.top + tb.height * (target.id === "dpGuess" ? .6 : .62);
      hand.style.left = `${x}px`;
      hand.style.top = `${y}px`;
      hand.classList.toggle("is-double", !!c.double);
      handBox = { left: x - 24, right: x + 46, top: y - 6, bottom: y + 72 };
    }
    const skipBox = $("dpCoachSkipWrap")?.getBoundingClientRect();
    // (with a mouse; on a phone the whole board is in view anyway)
    if (c.beside && mouse() && placeBeside(say, target, handBox)) return;
    placeThink(say, target, [...(handBox ? [{ b: handBox, weight: 12 }] : []), ...(skipBox?.width ? [{ b: skipBox, weight: 12 }] : [])], c.avoid, c.soft);
  }

  // A short nudge right beside the word just tapped (where the eyes are):
  // to its right, its left or just above it, whichever hides the fewest
  // other words. Returns false when none fits, so the usual spot is used.
  function placeBeside(say, target, handBox) {
    const tb = target?.getBoundingClientRect();
    if (!tb?.width) return false;
    const vw = window.innerWidth, vh = window.innerHeight, GAP = 34;
    say.classList.add("is-beside");
    say.classList.remove("is-tail-down", "is-tail-up", "is-tail-left", "is-tail-right");
    say.querySelectorAll(".dp-think-dot").forEach(d => { d.style.top = d.style.bottom = d.style.display = ""; });
    say.style.width = "max-content";
    say.style.maxWidth = `${Math.min(260, vw - 16)}px`;
    const W = say.offsetWidth, H = say.offsetHeight;
    const midY = Math.round(Math.max(8, Math.min(vh - H - 8, tb.top + tb.height / 2 - H / 2)));
    const rightEdge = Math.max(tb.right, handBox?.right || 0);
    const spots = [
      { left: Math.max(tb.right + GAP, rightEdge + 8), top: midY, tail: "is-tail-left" },
      { left: tb.left - GAP - W, top: midY, tail: "is-tail-right" },
      { left: Math.max(8, Math.min(vw - W - 8, tb.left + tb.width / 2 - W / 2)), top: Math.round(tb.top - H - 38), tail: "is-tail-down" }
    ].filter(o => o.left >= 8 && o.left + W <= vw - 8 && o.top >= 8);
    if (!spots.length) { say.classList.remove("is-beside"); say.style.maxWidth = ""; return false; }
    // the side that hides the fewest other words (and never the hand)
    const others = [...document.querySelectorAll("#dailyPickRoot .dp-word, #dpGuess")].filter(el => el !== target).map(el => el.getBoundingClientRect());
    if (handBox) others.push(handBox, handBox, handBox);
    const cost = o => others.reduce((sum, r) => sum + Math.max(0, Math.min(o.left + W, r.right) - Math.max(o.left, r.left)) * Math.max(0, Math.min(o.top + H, r.bottom) - Math.max(o.top, r.top)), 0);
    const { left, top, tail } = spots.reduce((best, o) => cost(o) < cost(best) ? o : best);
    if (tail === "is-tail-down") say.style.setProperty("--tail-x", `${Math.max(22, Math.min(W - 22, tb.left + tb.width / 2 - left))}px`);
    say.style.left = `${Math.round(left)}px`;
    say.style.top = `${top}px`;
    say.classList.add(tail);
    return true;
  }

  // Where a thought bubble goes: the spot that covers the least of what
  // matters now (the thing to tap, the hand, the feedback, words still to
  // tap), as close to the target as it can; its dots trail toward it.
  function placeThink(say, target, extra = [], avoid = [], soft = []) {
    const tb = target?.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    say.classList.remove("is-beside", "is-tail-left", "is-tail-right");
    say.style.maxWidth = "";
    const W = Math.min(350, vw - 16);
    const left = Math.round((vw - W) / 2);
    say.style.width = `${W}px`;
    say.style.left = `${left}px`;
    const H = say.offsetHeight;
    const boxes = [...extra];
    const add = (el, weight) => { const b = el?.getBoundingClientRect?.(); if (b && b.width) boxes.push({ b, weight }); };
    add(target, 12);
    // Room above and below the target for the trailing dots.
    if (tb) boxes.push({ b: { left: tb.left, right: tb.right, top: tb.top - 30, bottom: tb.bottom + 30 }, weight: 6 });
    (avoid || []).forEach(el => add(el, 5));
    (soft || []).forEach(el => add(el, 1));
    const ty = tb ? tb.top + tb.height / 2 : vh / 2;
    let best = null;
    for (let top = 8; top <= Math.max(8, vh - H - 8); top += 4) {
      let cost = 0;
      for (const { b, weight } of boxes) {
        const ix = Math.max(0, Math.min(left + W, b.right) - Math.max(left, b.left));
        const iy = Math.max(0, Math.min(top + H, b.bottom) - Math.max(top, b.top));
        cost += ix * iy * weight;
      }
      cost += Math.abs(top + H / 2 - ty) * 8;
      if (!best || cost < best.cost) best = { top, cost };
    }
    say.style.top = `${best.top}px`;
    // (only when it's close: across other things they'd point at the wrong one)
    const below = tb && tb.top > best.top + H && tb.top - (best.top + H) < 70;
    const above = tb && tb.bottom < best.top && best.top - tb.bottom < 70;
    say.classList.toggle("is-tail-down", !!below);
    say.classList.toggle("is-tail-up", !!above);
    if (tb) say.style.setProperty("--tail-x", `${Math.max(26, Math.min(W - 26, tb.left + tb.width / 2 - left))}px`);
    // The dots trail into the gap and stop at the target's edge, never on it:
    // two dots when there's room, one when it's tight, none when it touches.
    const gap = below ? tb.top - (best.top + H) : above ? best.top - tb.bottom : 0;
    const [d1, d2] = say.querySelectorAll(".dp-think-dot");
    if (d1 && d2) {
      const side = below ? "top" : "bottom", other = below ? "bottom" : "top";
      [d1, d2].forEach(d => { d.style[other] = ""; d.style.display = ""; });
      if (gap < 12) { d1.style.display = d2.style.display = "none"; }
      else if (gap < 34) { d2.style.display = "none"; d1.style[side] = `calc(100% + ${Math.max(2, (gap - 16) / 2)}px)`; }
      else { d1.style[side] = `calc(100% + ${Math.min(6, gap * .12)}px)`; d2.style[side] = `calc(100% + ${Math.min(26, gap - 13)}px)`; }
    }
  }

  // ---- First time on grid 2 or 3: a short tip in a thought bubble ----------
  // When the grid starts it says what its feedback means (the clock waits
  // until a tap); after the first guess there, it reads that guess's own
  // feedback. Any tap sends it off, and a tap on a word still counts.
  let tip = null; // { mode, grid, stage: "start" | "wait" | "after" }
  // Now a small card instead of a bubble: a tap anywhere sends it off.
  // A new kind of grid, the first time: a star pops up in a little burst of confetti.
  const NEW_CHALLENGE = (() => {
    const colors = ["#f2c64d", "#4f9b5c", "#e5484d", "#5b8fd6", "#c46ad8", "#ffe58a"];
    const bits = Array.from({ length: 18 }, (_, i) => {
      const a = (i * 20 + 9) * Math.PI / 180, far = 1 + (i * 7 % 5) / 9;
      const x = Math.round(Math.cos(a) * 52 * far), y = Math.round(Math.sin(a) * 21 * far), c = colors[i % colors.length];
      const at = `style="--x:${x}px;--y:${y}px;--r:${i * 67 % 360}deg;animation-delay:${180 + i * 37 % 120}ms"`;
      return i % 3 ? `<rect class="dp-nc-bit" x="78" y="29" width="4" height="7" rx="1" fill="${c}" ${at}/>` : `<circle class="dp-nc-bit" cx="80" cy="32" r="2.6" fill="${c}" ${at}/>`;
    }).join("");
    return `<div class="dp-newch"><svg viewBox="0 0 160 64" aria-hidden="true">${bits}<path class="dp-nc-star" d="M80 11l6.3 13.2 14.5 1.9-10.6 10 2.7 14.4L80 43.4l-12.9 7.1 2.7-14.4-10.6-10 14.5-1.9z" fill="#f2c64d" stroke="#d9a63a" stroke-width="1.5" stroke-linejoin="round"/></svg><b>New challenge!</b></div>`;
  })();
  function tipStart(mode) {
    tipClear();
    stopClock();
    const card = $("dpRuleCard");
    card.dataset.sure = "";
    card.dataset.tap = "1";
    const solver = TEST_SITE && store.get(ONB_KEY) === "solve"; // (tutorial 2: shorter, and says that it's different now)
    const text = solver ? (mode === "split" ? `${splitTile("a")} is in the word.<br>Right or wrong spot? That's hidden.` : `Only counts: ${countChip("X", "correct")} right spot,<br>${countChip("Y", "present")} wrong spot.`)
      : mode === "split"
      ? `You see which letters are in the word ${splitTile("a")}, not whether they're in the right spot.`
      : `You see how many letters are in the ${countChip("X", "correct")} right spot and ${countChip("Y", "present")} wrong spot, not which ones.`;
    card.innerHTML = `<div class="dp-rule-grid">Grid ${current + 1} of ${puzzles.length}${themeSuffix()}</div>${solver ? "" : NEW_CHALLENGE}
      ${solver ? `<p class="dp-tip-new">${mode === "split" ? "Now the feedback is different" : "The feedback changes again"}</p>` : ""}<p class="dp-tip-card">${text}</p>
      <div class="dp-wd is-one" aria-hidden="true">
        <div class="dp-wd-grid">${["crane", "sloth", "trace"].map(w => `<span class="dp-wd-word" data-w="${w}">${w.toUpperCase()}</span>`).join("")}</div>
        <div class="dp-wd-bar"><span class="dp-wd-row">${"<i></i>".repeat(5)}</span><span class="dp-wd-go">Guess</span></div>
        <span class="dp-wd-hand">${HAND_HTML}</span>
      </div>${capLine() ? `<p class="dp-tip-cap">${capLine()}</p>` : ""}
      <div class="dp-rule-foot"><button id="dpRuleClose" class="dp-next" type="button">Got it</button><small class="dp-tip-tap">or tap anywhere</small></div>`;
    card.classList.add("is-demo");
    $("dpRule").hidden = false;
    gridDemo(card, mode);
    $("dpRuleClose").focus({ preventScroll: true });
    card.scrollTop = 0;
    requestAnimationFrame(updateRuleFade);
  }
  // The grid 2 / grid 3 card's demo: one guess (CRANE, secret TRACE) and the
  // feedback that grid gives, on a loop while the card is up.
  let ruleDemoTimers = [];
  function gridDemo(card, mode) {
    ruleDemoTimers.forEach(clearTimeout);
    ruleDemoTimers = [];
    const box = card.querySelector(".dp-wd"), hand = card.querySelector(".dp-wd-hand"), row = card.querySelector(".dp-wd-row"), go = card.querySelector(".dp-wd-go");
    const crane = card.querySelector('.dp-wd-word[data-w="crane"]');
    const fb = ["present", "correct", "correct", "absent", "correct"];
    const show = () => {
      row.innerHTML = mode === "counts"
        ? `<span class="dp-wd-said">CRANE</span>${countChip(3, "correct")}${countChip(1, "present")}`
        : [..."CRANE"].map((l, i) => fb[i] === "absent" ? `<i class="is-absent" style="--i:${i}">${l}</i>` : `<i class="is-split" style="--i:${i};background:${SPLIT_FILL}">${l}</i>`).join("");
    };
    const at = t => { const b = box.getBoundingClientRect(), r = t.getBoundingClientRect(); hand.style.transform = `translate(${r.left - b.left + r.width / 2 - 4}px, ${r.top - b.top + r.height / 2 + 4}px)`; };
    const tap = () => { hand.classList.remove("is-tap"); void hand.offsetWidth; hand.classList.add("is-tap"); };
    const live = () => ruleOpen() && card.contains(box);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { show(); crane.classList.add("is-guessed"); hand.hidden = true; return; }
    const plan = [
      [0, () => { crane.className = "dp-wd-word"; row.innerHTML = "<i></i>".repeat(5); go.classList.remove("is-on"); hand.classList.add("is-rest"); }],
      [450, () => { hand.classList.remove("is-rest"); at(crane); }],
      [850, tap], [1100, () => { tap(); crane.classList.add("is-picked"); go.classList.add("is-on"); }],
      [1550, () => at(go)], [1950, () => { tap(); crane.className = "dp-wd-word is-guessed"; go.classList.remove("is-on"); show(); }],
      [2500, () => hand.classList.add("is-rest")]
    ];
    const run = () => { if (!live()) return; plan.forEach(([ms, fn]) => ruleDemoTimers.push(setTimeout(() => { if (live()) fn(); }, ms))); ruleDemoTimers.push(setTimeout(run, 5200)); };
    requestAnimationFrame(run);
  }
  function tipClear() {
    tutHide();
    gx = null;
    $("dpTipSay")?.remove();
    $("dpTipHand")?.remove();
    tip = null;
  }
  function tipHide() {
    if (!tip || !$("dpTipSay")) return;
    $("dpTipSay").remove();
    $("dpTipHand")?.remove();
    if (tip.stage === "start") { tip.stage = "wait"; startClock(); } else tip = null;
  }
  // One tip per grid, at its start, is enough: the first guess ends it.
  function tipAfterGuess() {
    if (tip && ["pick", "press", "count"].includes(tip.stage)) tipClear();
    if (tip && tip.stage === "wait") tip = null;
  }
  const countChip = (n, kind) => `<span class="dp-say-count is-${kind}">${n}</span>`;
  const splitTile = letter => `<span class="dp-say-tile" style="background:${SPLIT_FILL}">${letter.toUpperCase()}</span>`;
  function tipContent() {
    const r = round();
    const tap = "Tap anywhere to start";
    if (tip.stage === "start") {
      return tip.mode === "split"
        ? { text: `<b>Grid 2:</b> ${splitTile("a")} could be either<br><b>${colorName("hit")}</b> (right spot) or <b>${colorName("near")}</b> (somewhere else).`, small: tap }
        : { text: `<b>Grid 3</b> shows only counts:<br>${countChip("X", "correct")} right spot, ${countChip("Y", "present")} wrong spot, not which letters.`, small: tap };
    }
    if (tip.stage === "ad") return { text: `${tip.ask}<br><span class="dp-say-sub">Tap a word <b>twice</b> to pick it, then press <b>Guess</b>.</span>` };
    if (tip.stage === "same") return { text: `Same as before: tap a word <b>twice</b>,<br>then press <b>Guess</b>.`, compact: true };
    if (tip.stage === "press") return { text: `Now press <b>Guess</b>.`, compact: true, handOn: $("dpGuess") };
    if (tip.stage === "count") return { text: `One way to eliminate words is by <b>counting the number of common letters</b> between the words.` };
    if (tip.stage === "pick") {
      if (tip.mode === "split") return { text: `Now you don't see whether a colored letter is ${colorName("hit")} or ${colorName("near")}.<br>Otherwise, it's similar.` };
      const lead = `Now you only see <b>how many</b> letters are ${colorName("hit")} or ${colorName("near")}.`;
      if (!tip.word) return { text: lead };
      if (tip.shares !== tip.secretShares) return { text: `Tip: <b>count the letters</b> each word shares with ${up(tip.guess)}. The secret shares <b>${tip.secretShares}</b>. ${up(tip.word)} shares ${tip.shares}, so it's out: <b>tap it once</b>.`,
        handOn: wordEl(tip.word), single: true };
      return { text: `If ${up(tip.word)} were the secret, ${up(tip.guess)} would show ${countChip(tip.shows[0], "correct")} ${countChip(tip.shows[1], "present")}.<br>It doesn't, so <b>tap ${up(tip.word)} once</b> to cross it out.`,
        handOn: wordEl(tip.word), single: true };
    }
    return { text: "" };
  }
  function tipShow() {
    if (!tip || !$("dailyPickRoot")?.querySelector(".dp-board")) return;
    const c = tipContent();
    let say = $("dpTipSay");
    if (!say) { say = document.createElement("div"); say.id = "dpTipSay"; say.className = "dp-coach-say dp-think is-pop is-tip"; $("dailyPickScreen").appendChild(say); }
    say.innerHTML = `<span class="dp-say-text">${clk(c.text)}</span>${c.small ? `<small>${clk(c.small)}</small>` : ""}${c.compact ? "" : `<i class="dp-think-dot is-1"></i><i class="dp-think-dot is-2"></i>`}`;
    say.classList.toggle("is-small", !!c.compact);
    // The "same as before" one: the hand double-taps a word.
    let handBox = null;
    $("dpTipHand")?.remove();
    const tb = c.handOn?.getBoundingClientRect();
    if (tb?.width) {
      const hand = document.createElement("div");
      hand.id = "dpTipHand"; hand.className = "dp-coach-hand"; hand.innerHTML = HAND_HTML;
      const x = tb.left + tb.width / 2, y = tb.top + tb.height * (c.handOn.id === "dpGuess" ? .6 : .62);
      hand.style.left = `${x}px`; hand.style.top = `${y}px`;
      $("dailyPickScreen").appendChild(hand);
      handBox = { left: x - 24, right: x + 46, top: y - 6, bottom: y + 72 };
    }
    const drop = $("dpDrop");
    placeThink(say, c.handOn || drop, handBox ? [{ b: handBox, weight: 12 }] : [], [document.querySelector(".dp-key-row"), $("dpGuess"), ...(c.handOn && c.handOn !== drop ? [drop] : [])], [...document.querySelectorAll("#dailyPickRoot .dp-word")]);
  }

  // Friday twists you can try any time: the rules, then a practice grid.
  async function loadGuessDict() {
    if (guessDict) return;
    guessDict = new Set(wordList);
    try { (await (await fetch(GUESSES_URL)).text()).split(/\s+/).forEach(w => /^[a-z]{5}$/.test(w) && guessDict.add(w)); } catch (e) { /* the word list alone */ }
  }
  function openTry(kind) {
    const rule = WEEKLY_RULES[kind]?.();
    if (!rule) return;
    const card = $("dpRuleCard");
    card.dataset.sure = "";
    delete card.dataset.tap;
    card.innerHTML = `<div class="dp-rule-grid">Friday special rules · ${TRY_KINDS[kind]}</div>${rule}
      <div class="dp-rule-foot dp-try-foot"><button type="button" class="dp-next" data-try-go="${kind}">Try a test round</button><button type="button" class="dp-link" data-try-close>Not now</button></div>`;
    $("dpRule").hidden = false;
    card.scrollTop = 0;
    requestAnimationFrame(updateRuleFade);
  }
  let tryCount = 0;
  async function startTry(kind) {
    $("dpRule").hidden = true;
    if (!wordList) await open("daily");
    if (!wordList) return;
    if (kind === "typed") await loadGuessDict();
    const p = buildPuzzle(wordList, `unstruck-try-${kind}-${tryCount++}`, new Set(), RECIPES[0], WORD_COUNT);
    await startPractice({ tryKind: kind, grids: [{ answer: p.answer, words: p.words, mode: "full", kind }] });
  }

  // ---- Test lab (test site only) -------------------------------------------------
  // Every kind of grid, the weekly events and the Sunday themes, each a fresh
  // deal every time it's picked. Played as practice (no stats, no leaderboard),
  // except Survival / Speed, which run as the real thing on their own storage.
  // Each one has a status (tap it to change), kept on this device.
  const LAB_STATUS_KEY = "unstruck-lab.status"; // (not umt.*: never synced)
  const LAB_ITEMS = [
    ["Daily grids", [["g1", "Grid 1 · full colors", "done"], ["g2", "Grid 2 · split colors", "done"], ["g3", "Grid 3 · counts only", "done"],
      ["day", "A whole day (3 grids)", "done"], ["letters", "Letter grid (few letters)", "test"]]],
    ["Special grids", [["slice", "Slice: swipe to cross off, swipe again to undo", "test"], ["throw", "Throw: fling a word up or down to cross it off", "test"], ["falling", "Falling: slice the word that still fits", "test"], ["falling1", "Falling: one clue at a time", "test"], ["big", "Big grid (25 words)", "test"], ["small", "Small grid (12 words, counts)", "test"], ["arrows", "Arrows (3 grids)", "test"], ["arrowsabc", "Arrows + alphabet (1 grid)", "test"],
      ["typed", "Typing", "test"], ["colors", "Colors", "test"], ["flags", "Flags", "test"], ["oneletter", "One letter", "test"],
      ["auto", "Autopilot", "test"], ["choice", "Pick two", "test"], ["numbers", "Numbers (5-digit numbers)", "test"], ["wordthemes", "Hints: no colors, a hint at a time", "test"], ["neg", "Negative: last as long as you can (practice + 3 grids)", "test"]]],
    ["Weekly events", [["survival", `Survival (${SURVIVAL_GRIDS} grids, ${survLives() === 1 ? "1 life" : `${survLives()} lives`})`, "done"], ["speed", "Speed (3 minutes)", "test"], ["climb", `Climb (${CLIMB_SIZES.join(", ")} words)`, "test"], ["tourney", "Tournament (practice: you + 7 bots)", "test"]]]
  ];
  const LAB_THEMES = ["spanish", "winter", "christmas", "food", "french", "animals", "music", "italian", "ocean", "sports", "birthday", "love"];
  const LAB_THEME_DONE = ["spanish", "winter"];
  let labTab = "grids"; // or "themes"
  let labShow = "test"; // or "done", "old" (obsolete): the subtab, by status
  let labCount = 0;
  const labStatuses = () => { try { return JSON.parse(localStorage.getItem(LAB_STATUS_KEY)) || {}; } catch (e) { return {}; } };
  const labStatusOf = (id, dflt) => labStatuses()[id] || dflt;
  // Tapping the status switches To test / Finished; the x makes it Obsolete (tap that to bring it back).
  const LAB_STATUS = { test: "To test", done: "Finished", old: "Obsolete" };
  const labChip = (id, dflt) => {
    const v = labStatusOf(id, dflt), to = (next, cls, text, aria) => `<button type="button" class="${cls}" data-lab-status="${id}" data-lab-to="${next}"${aria ? ` aria-label="${aria}"` : ""}>${text}</button>`;
    return to(v === "test" ? "done" : "test", `dp-lab-status is-${v}`, LAB_STATUS[v]) + (v === "old" ? "" : to("old", "dp-lab-x", "&times;", "Mark as obsolete"));
  };
  // For the test site's feedback chat (client/lab-chat.js): what's being played right now.
  const saying = () => { const el = document.querySelector("#dpCoachSay, #dpTutSay, #dpTipSay, #dpTourSay, .dp-solve"); return el && !el.hidden ? el.innerText.trim() : ""; };
  if (TEST_SITE) window.unstruckLabState = () => (!state || !puzzles ? {} : { lab: state.lab || null, labPage: LAB_PAGE, start: splashOpen(), tutorial: { kind: store.get(ONB_KEY) || "", phase: coach?.phase || tutc?.step || "", tour: tour ? tour.i + 1 : 0, saying: saying() }, game, playMode, date: state.date, current, count: puzzles.length, done: over() && !advanceTimer, selected, settings, state, puzzles: puzzles.map(({ words, answer, kind, mode, themeList, theme }) => ({ words, answer, kind, mode, themeList, theme: theme?.key })) });
  function openLab() {
    if (!TEST_SITE || !LAB_PAGE) return;
    closeSplash(); // (the start screen would sit on top of it)
    hideBanner();
    stopClock();
    const row = x => `<div class="dp-lab-row"><button type="button" class="dp-lab-play" ${x.go}>${x.label}</button>${labChip(x.id, x.dflt)}</div>`;
    // Each tab's groups, split by status.
    const groups = labTab === "themes"
      ? [["", LAB_THEMES.map(key => ({ go: `data-lab-go="theme" data-lab-theme="${key}"`, id: `theme-${key}`, label: THEMES[key].short, dflt: LAB_THEME_DONE.includes(key) ? "done" : "test" }))]]
      : LAB_ITEMS.map(([head, items]) => [head, items.map(([id, label, dflt]) => ({ go: `data-lab-go="${id}"`, id, label, dflt }))]);
    const count = v => groups.reduce((n, [, items]) => n + items.filter(x => labStatusOf(x.id, x.dflt) === v).length, 0);
    const shown = groups.map(([head, items]) => [head, items.filter(x => labStatusOf(x.id, x.dflt) === labShow)]).filter(([, items]) => items.length);
    const tabs = (attr, on, list) => `<div class="dp-lb-pick" role="tablist">${list.map(([k, l]) => `<button type="button" role="tab" ${attr}="${k}" aria-selected="${on === k}" class="${on === k ? "is-on" : ""}">${l}</button>`).join("")}</div>`;
    $("dpChooseCard").innerHTML = `<div class="dp-rule-grid">Test lab</div>
      ${tabs("data-lab-tab", labTab, [["grids", "Grids"], ["themes", "Themes"]])}
      ${tabs("data-lab-show", labShow, [["test", `To test ${count("test")}`], ["done", `Finished ${count("done")}`], ["old", `Obsolete ${count("old")}`]])}
      <div class="dp-rate-note">${labTab === "themes" ? "Tap one for a themed day: 3 fresh grids with its background." : "Tap one for a fresh grid every time."} ${labShow === "old" ? "Tap Obsolete to bring it back." : `Tap a status to move it to ${labShow === "done" ? "To test" : "Finished"}, or × if it's obsolete.`}</div>
      ${shown.map(([head, items]) => `<div class="dp-rate-group">${head ? `<div class="dp-rate-head">${head}</div>` : ""}${items.map(row).join("")}</div>`).join("") || `<div class="dp-rate-note">${{ test: "Nothing left to test.", done: "Nothing finished yet.", old: "Nothing obsolete." }[labShow]}</div>`}
      <a class="dp-link" href="/">Go to the test game</a>`;
    $("dpChoose").classList.add("is-lab"); // (over the whole screen, however short the game behind it is)
    $("dpChoose").hidden = false;
    $("dpChooseCard").scrollTop = 0;
  }
  function labClick(event) {
    const st = event.target.closest("[data-lab-status]");
    if (st) {
      event.preventDefault();
      const all = labStatuses(), id = st.dataset.labStatus;
      all[id] = st.dataset.labTo;
      try { localStorage.setItem(LAB_STATUS_KEY, JSON.stringify(all)); } catch (e) { /* private mode */ }
      event.stopPropagation();
      const at = $("dpChooseCard").scrollTop;
      openLab(); // (it moves to the other subtab)
      $("dpChooseCard").scrollTop = at;
      return true;
    }
    const tab = event.target.closest("[data-lab-tab], [data-lab-show]");
    if (tab) { event.stopPropagation(); if (tab.dataset.labTab) labTab = tab.dataset.labTab; else labShow = tab.dataset.labShow; openLab(); return true; }
    const go = event.target.closest("[data-lab-go]");
    if (go) { event.stopPropagation(); labStart(go.dataset.labGo, go.dataset.labTheme || ""); return true; }
    return false;
  }
  const labLabel = (id, theme) => (id === "theme" ? `${THEMES[theme].short} day` : LAB_ITEMS.flatMap(([, items]) => items).find(([k]) => k === id)?.[1] || id);
  // Themes (no colors): every word has 4 themes, broad to specific, from a
  // theme tree (scripts/build-word-themes.py), shown one at a time, broadest
  // first. The other 15 words are picked so each new theme rules a few more
  // out; guesses give no feedback at all.
  let wordThemes = null;
  let themeShownKey = ""; // the theme last shown (its pop-in plays once)
  async function themeGrid(seed) {
    if (!wordThemes) {
      try { wordThemes = await (await fetch(`${MEDIA_URL}word-themes.json?v=3`)).json(); } catch (e) { return null; }
      wordThemes.count = {};
      for (const ids of Object.values(wordThemes.words)) for (const id of ids) wordThemes.count[id] = (wordThemes.count[id] || 0) + 1;
    }
    const rand = mulberry32(hash(seed));
    const all = Object.keys(wordThemes.words);
    const size = id => wordThemes.count[id] || 0;
    // Secrets: everyday words (the Daily's list) whose third theme another word
    // shares too, so every theme up to the last still leaves a choice.
    const everyday = new Set(wordList || []);
    const secrets = all.filter(w => { const ids = wordThemes.words[w]; return ids.length >= 3 && (!everyday.size || everyday.has(w)) && size(ids[2]) >= 2; });
    for (let tries = 0; tries < 40; tries++) {
      const answer = secrets[Math.floor(rand() * secrets.length)];
      const ids = wordThemes.words[answer];
      const order = ids.slice(0, 4).sort((a, b) => size(b) - size(a));
      const K = order.length;
      // level j: has the first j themes but not theme j+1 (ruled out by clue j+1)
      const level = w => { let j = 0; while (j < K && wordThemes.words[w].includes(order[j])) j++; return j; };
      const pools = Array.from({ length: K + 1 }, () => []);
      for (const w of shuffle(all.filter(w => w !== answer), rand)) pools[level(w)].push(w);
      const want = K === 3 ? [6, 5, 3, 1] : [5, 4, 3, 2, 1];
      const words = [answer];
      for (let j = K; j >= 0; j--) words.push(...pools[j].slice(0, want[j] || 0));
      for (let j = 0; words.length < WORD_COUNT && j <= K; j++) for (const w of pools[j]) { if (words.length >= WORD_COUNT) break; if (!words.includes(w)) words.push(w); }
      if (words.length < WORD_COUNT) continue;
      return { kind: "themes", answer, words: shuffle(words.slice(0, WORD_COUNT), rand), mode: "full", themeList: order.map(id => wordThemes.themes[id]) };
    }
    return null;
  }
  async function labStart(id, theme) {
    closeChooser();
    const nonce = `${Date.now().toString(36)}${labCount++}`;
    if (id === "tourney") {
      const res = await tourneyPost({ action: "lab-new" }).catch(() => null);
      track("lab-tourney");
      return openTourney(res?.week || null, "matches");
    }
    if (id === "survival" || id === "speed" || id === "climb") {
      try { localStorage.removeItem("unstruck-lab.speed"); } catch (e) { /* none */ }
      if (playMode === "practice") leavePractice();
      labRun = { event: id, seed: nonce };
      labNext = true;
      track(`lab-${id}`);
      return open("speed");
    }
    if (!wordList) await open("daily");
    if (!wordList) return;
    if (id === "falling" || id === "falling1") { track(`lab-${id}`); return openFalling(id === "falling1"); }
    if (id === "typed") await loadGuessDict();
    if (id === "flags" && !catalog) {
      try {
        catalog = await (await fetch(`${MEDIA_URL}weekly.json`)).json();
        for (const kind of PIC_KINDS) if (catalog[kind]) catalog[kind].byId = Object.fromEntries(catalog[kind].items.map(item => [item.id, item]));
      } catch (e) { return; }
    }
    const seed = n => `unstruck-lab:${id}:${nonce}:${n}`;
    const recipe = n => pickRecipe(mulberry32(hash(`${seed(n)}:recipe`)));
    const word = (n, size = WORD_COUNT, taken = new Set(), list = wordList) => buildPuzzle(list, seed(n), taken, recipe(n), size);
    let grids;
    if (id === "g1" || id === "g2" || id === "g3") grids = [{ ...word(1), ...LEVELS[+id[1] - 1] }];
    else if (id === "day" || id === "theme") {
      const t = id === "theme" ? themeOf(theme, `lab-${nonce}`) : null;
      const list = t ? [...new Set(t.list.filter(w => /^[a-z0-9]{5}$/.test(w)))].sort() : wordList;
      const taken = new Set();
      grids = [0, 1, 2].map(i => { const p = word(i + 1, WORD_COUNT, taken, list); p.words.forEach(w => taken.add(w)); return { ...p, ...LEVELS[i], ...(t ? { theme: { key: t.key, label: t.label, short: t.short } } : {}) }; });
    } else if (id === "letters") grids = [{ ...buildLetterGrid(wordList, seed(1), new Set(), "full"), mode: "full" }];
    else if (id === "colors") grids = [{ kind: "colors", ...buildColors(seed(1)), mode: "full" }];
    else if (id === "flags") grids = [picPuzzle(catalog, "flags", seed(1))].filter(Boolean);
    else if (id === "big") grids = [{ ...word(1, BIG_GRID), kind: "big", mode: "full" }];
    else if (id === "arrows") {
      const taken = new Set();
      grids = ["full", "full", "split"].map((arrowMode, i) => { const p = word(i + 1, WORD_COUNT, taken); p.words.forEach(w => taken.add(w)); return { ...p, kind: "arrows", mode: "full", arrowMode }; });
    } else if (id === "arrowsabc") {
      grids = [{ ...word(1), kind: "arrows", mode: "full", arrowMode: "full", abc: true }];
    } else if (id === "wordthemes") {
      const g = await themeGrid(seed(1));
      if (!g) return;
      grids = [g];
    } else if (id === "numbers") { const t = themeOf("numbers", `lab-${nonce}`); grids = [{ ...word(1, WORD_COUNT, new Set(), t.list), mode: "full" }]; }
    else if (id === "throw") grids = [{ ...word(1), ...LEVELS[0], throws: true }];
    else if (id === "slice") grids = [{ ...word(1), ...LEVELS[0], slice: true }];
    else if (id === "neg") {
      const taken = new Set();
      grids = [0, 0, 1, 2].map((lv, i) => { const g = buildNegative(wordList, seed(i + 1), LEVELS[lv].mode, taken); g.words.forEach(w => taken.add(w)); return g; });
    }
    else if (id === "small") grids = [{ ...word(1, MINI_WORDS), kind: "small", mode: "counts" }];
    else grids = [{ ...word(1), kind: id, mode: "full" }]; // arrows, typed, oneletter, auto, choice
    if (!grids.length) return;
    await startPractice({ lab: { id, label: labLabel(id, theme), ...(theme ? { theme } : {}) }, grids });
    if (id === "neg") {
      $("dpRuleCard").innerHTML = `<div class="dp-rule-grid">Negative</div>${NEG_RULE}<div class="dp-rule-foot dp-try-foot"><button type="button" class="dp-next" data-try-close>Start</button></div>`;
      $("dpRule").hidden = false;
    }
  }

  async function startPractice(custom) {
    clearMoveHash();
    if (game !== "daily" || !wordList) await open("daily");
    if (!wordList) return;
    // Practice from the start screen's help: the start screen doesn't come back.
    setSplashAside();
    splashAside = false;
    $("dailyPickScreen").classList.remove("is-splash");
    splashFrame().style.minHeight = "";
    closeIntro();
    closeHelp();
    closeRule();
    stopClock();
    clearTimeout(advanceTimer);
    advanceTimer = null;
    if (playMode === "daily") { dailyPuzzles = puzzles; dailyState = state; }
    tipClear();
    playMode = "practice";
    // The tutorial runs as practice; count it on its own (first time or a replay).
    if (custom?.tryKind) track(`try-${custom.tryKind}`);
    else if (custom?.lab) track(`lab-${custom.lab.id}`);
    else if (!custom?.showcase) track(custom ? (introSeen() ? "tutorial-replay" : "tutorial-start") : "practice");
    if (coach && !custom) coachEnd(false);
    puzzles = custom?.grids ? custom.grids.map(g => ({ answer: g.answer, words: g.words.slice(), mode: g.mode, ...(g.kind ? { kind: g.kind } : {}), ...(g.theme ? { theme: g.theme } : {}), ...(g.arrowMode ? { arrowMode: g.arrowMode } : {}), ...(g.abc ? { abc: true } : {}), ...(g.slice ? { slice: true } : {}), ...(g.throws ? { throws: true } : {}), ...(g.themeList ? { themeList: g.themeList } : {}) }))
      : [{ ...buildPuzzle(wordList, PRACTICE_SEED, new Set(), RECIPES[0], PRACTICE_WORDS), ...LEVELS[0] }];
    state = { date: "practice", coached: !!custom && !custom.showcase && !custom.tryKind && !custom.lab, showcase: !!custom?.showcase, tryKind: custom?.tryKind || "", lab: custom?.lab || null, adPuzzle: custom?.ad || "", rounds: puzzles.map(() => ({ guesses: [], struck: [], solved: false })) };
    current = 0;
    selected = "";
    render();
    startClock();
  }

  // Back to the day's puzzles exactly where they were left.
  function leavePractice() {
    coachEnd(false);
    stopClock();
    clearTimeout(advanceTimer);
    advanceTimer = null;
    playMode = "daily";
    puzzles = dailyPuzzles;
    state = dailyState;
  }

  function endPractice() {
    if (state?.solveTut) return adPuzzleDone();
    if (LAB_PAGE && TEST_SITE) { leavePractice(); render(); return openLab(); }
    leavePractice();
    current = firstUnsolved();
    selected = "";
    render();
    startClock();
    maybeAnnounceRule();
  }

  // ---- Settings (top of the How to play page) ---------------------------------
  // A theme day (a Sunday special): the whole game is dark that day, even
  // for players who chose Light (the themes' looks are made for dark).
  const themeDayToday = () => { try { return !!dayThemes(today()); } catch (e) { return false; } };
  const lightNow = () => !!settings.light && !themeDayToday();
  function applyColors() {
    $("dailyPickScreen")?.classList.toggle("dp-cb", !!settings.colorblind);
    $("dailyPickScreen")?.classList.toggle("dp-light", lightNow());
    // On its own page the whole page goes light too.
    if ("unstruckStandalone" in document.body.dataset) document.body.classList.toggle("dp-light-page", lightNow());
    const note = $("dpThemeDayNote");
    if (note) note.hidden = !(settings.light && themeDayToday());
    document.querySelectorAll("#dailyPickScreen [data-c]").forEach(el => { el.textContent = colorName(el.dataset.c); });
  }

  const TIMER_NOTES = {
    on: "The clock runs while you play.",
    hidden: "The clock still counts (for the leaderboard), you just don't see it while you play.",
    off: "No clock at all: your time isn't kept or shared, and you're not on the leaderboard. You'll still see where you'd rank, and the averages."
  };
  function timerNote() { if ($("dpTimerNote")) $("dpTimerNote").textContent = TIMER_NOTES[settings.timer] || TIMER_NOTES.on; }
  function syncSettingsUi() {
    document.querySelectorAll('#dailyPickScreen input[name="dpTimer"]').forEach(el => { el.checked = el.value === (settings.timer || "on"); });
    timerNote();
    if (REMIND_ON) remindSettings();
    document.querySelectorAll('#dailyPickScreen input[name="dpTheme"]').forEach(el => { el.checked = el.value === (settings.light ? "light" : "dark"); });
    document.querySelectorAll('#dailyPickScreen input[name="dpColors"]').forEach(el => { el.checked = el.value === (settings.colorblind ? "colorblind" : "standard"); });
    document.querySelectorAll('#dailyPickScreen input[name="dpLayout"]').forEach(el => { el.checked = el.value === settings.layout; });
    document.querySelectorAll('#dailyPickScreen input[name="dpInput"]').forEach(el => { el.checked = el.value === settings.input; });
    document.querySelectorAll('#dailyPickScreen input[name="dpFirstPick"]').forEach(el => { el.checked = el.value === settings.firstPick; });
    document.querySelectorAll('#dailyPickScreen input[name="dpHaptic"]').forEach(el => { el.checked = el.value === (settings.haptic ? "on" : "off"); });
    document.querySelectorAll('#dailyPickScreen input[name="dpSwipe"]').forEach(el => { el.checked = el.value === (settings.swipe ? "on" : "off"); });
    document.querySelectorAll('#dailyPickScreen input[name="dpAutoX"]').forEach(el => { el.checked = el.value === (settings.autoX ? "on" : "off"); });
    document.querySelectorAll('#dailyPickScreen input[name="dpBoardGrids"]').forEach(el => { el.checked = el.value === (settings.boardGrids ? "on" : "off"); });
    document.querySelectorAll('#dailyPickScreen input[name="dpBoardAvg"]').forEach(el => { el.checked = el.value === (settings.boardAvg ? "on" : "off"); });
    $("dpFirstPickGroup")?.toggleAttribute("hidden", settings.input !== "tap");
    if ($("dpInputNote")) $("dpInputNote").innerHTML = INPUT_NOTES[settings.input] || "";
    if ($("dpSetCb")) $("dpSetCb").checked = !!settings.colorblind;
    if ($("dpSetLight")) $("dpSetLight").checked = !!settings.light;
  }

  function onSettingChange(event) {
    if (event.target.name === "dpTheme" || event.target.name === "dpColors") {
      if (event.target.name === "dpTheme") settings.light = event.target.value === "light";
      else settings.colorblind = event.target.value === "colorblind";
      saveSettings();
      applyColors();
      return;
    }
    if (event.target.name === "dpBoardGrids" || event.target.name === "dpBoardAvg") {
      settings[event.target.name === "dpBoardGrids" ? "boardGrids" : "boardAvg"] = event.target.value === "on";
      track(`setting-${event.target.name === "dpBoardGrids" ? "board-grids" : "board-avg"}-${event.target.value}`);
      saveSettings();
      boardRender();
      return;
    }
    if (event.target.name === "dpTimer") {
      settings.timer = event.target.value;
      saveSettings();
      timerNote();
      track(`timer-${settings.timer}`);
      showClock();
      return;
    }
    if (event.target.name === "dpHaptic") {
      settings.haptic = event.target.value === "on";
      saveSettings();
      tickLabels();
      buzz(8);
      track(`haptic-${event.target.value}`);
      return;
    }
    if (event.target.name === "dpSwipe") {
      settings.swipe = event.target.value === "on";
      saveSettings();
      track(`swipe-${event.target.value}`);
      return;
    }
    if (event.target.name === "dpAutoX") {
      settings.autoX = event.target.value === "on";
      saveSettings();
      return;
    }
    if (event.target.name === "dpFirstPick") {
      settings.firstPick = event.target.value;
      if (state && !round().guesses.length) selected = "";
      saveSettings();
      return;
    }
    if (event.target.name === "dpLayout" || event.target.name === "dpInput") {
      settings[event.target.name === "dpLayout" ? "layout" : "input"] = event.target.value;
      $("dpFirstPickGroup")?.toggleAttribute("hidden", settings.input !== "tap");
    if ($("dpInputNote")) $("dpInputNote").innerHTML = INPUT_NOTES[settings.input] || "";
      if (settings.input === "drag") selected = "";
      saveSettings();
      return;
    }
    if (event.target.id === "dpSetCb") {
      settings.colorblind = event.target.checked;
      saveSettings();
      applyColors();
      if (state && $("dailyPickRoot") && !$("dailyPickRoot").hidden) render();
    }
    if (event.target.id === "dpSetLight") {
      settings.light = event.target.checked;
      saveSettings();
      applyColors();
    }
  }

  function close() {
    closeRule();
    closeIntro();
    closeHelp();
    stopClock();
    window.UmtGameHub?.showHub();
  }

  // First visit: a step-by-step tutorial over the grid (also from the "?"
  // page). The full rules live behind "?". The clock waits while either is open.
  const INTRO_SEEN_KEY = "umt.unstruck.tutorialSeen";
  const introOpen = () => !!$("dpIntro") && !$("dpIntro").hidden;
  let tutorialStep = 0;

  // Little tiles for the tutorial's pictures.
  const demoWord = (word, cls = "") => `<span class="dp-demo-word ${cls}">${word}</span>`;
  const demoTiles = (word, kinds) => `<span class="dp-demo-row">${[...word].map((ch, i) => `<span class="dp-tile is-${kinds[i]}">${ch}</span>`).join("")}</span>`;
  // First time: one short card. The full rules live under ?.
  const TUTORIAL = [
    () => ({
      title: "How to play",
      body: `<p class="dp-tut-lead">Find the <b>secret word</b> among the 16.</p>
        <div class="dp-demo dp-demo-cards">
          <span class="dp-word dp-demo-card is-struck"><span class="dp-card-face"><span class="dp-card-word">slate</span></span></span>
          <span class="dp-word dp-demo-card is-guessed"><span class="dp-card-face"><span class="dp-card-fb">${["c", "r", "a", "n", "e"].map((c, i) => `<i class="is-${["absent", "correct", "present", "absent", "absent"][i]}">${c}</i>`).join("")}</span></span></span>
        </div>
        <ol class="dp-tut-steps">
          <li>${settings.input === "xbtn" ? "<b>Tap</b> a word to pick it, then press <b>Guess</b>." : settings.input === "hold" ? "<b>Hold</b> a word until its circle fills to guess it." : settings.input === "tap" ? "<b>Tap</b> a word to pick it, then press <b>Guess</b>." : `<b>Drag</b> a word into the box ${settings.layout === "bottom" ? "under the grid" : "in the middle"} to guess it.`}</li>
          <li>Its letters light up: <b data-c="hit">${colorName("hit")}</b> = right spot, <b data-c="near">${colorName("near")}</b> = wrong spot, <b>gray</b> = not in the word.</li>
          <li><b>Tap</b> the words that can't be it to cross them out (tap again to bring one back), and guess again.</li>
        </ol>
        <p class="dp-tut-small">Three grids a day. Fewer guesses is better. The full rules are under <b>?</b></p>`,
      last: true
    })
  ];

  function renderTutorial() {
    const step = TUTORIAL[tutorialStep]();
    const dots = TUTORIAL.map((_, i) => `<i class="${i === tutorialStep ? "is-on" : ""}"></i>`).join("");
    const many = TUTORIAL.length > 1;
    $("dpIntroCard").innerHTML = `
      ${many ? `<div class="dp-tut-step">Step ${tutorialStep + 1} of ${TUTORIAL.length}</div>` : ""}
      <h3>${step.title}</h3>
      <div class="dp-tut-body">${clk(step.body)}</div>
      ${many ? `<div class="dp-tut-dots">${dots}</div>` : ""}
      <div class="dp-tut-nav">
        ${!many ? "" : tutorialStep ? `<button type="button" class="dp-link" data-tut="back">← Back</button>` : `<button type="button" class="dp-link" data-tut="skip">Skip</button>`}
        <button type="button" class="dp-next" data-tut="${step.last ? "done" : "next"}">${step.last ? "Let's play" : "Next →"}</button>
      </div>
      ${step.last ? `<button class="dp-link" type="button" data-practice="start">or try a practice grid first</button>` : ""}`;
  }

  function onTutorialClick(event) {
    const action = event.target.closest?.("[data-tut]")?.dataset.tut;
    if (!action) return;
    if (action === "next") tutorialStep = Math.min(tutorialStep + 1, TUTORIAL.length - 1);
    if (action === "back") tutorialStep = Math.max(tutorialStep - 1, 0);
    if (action === "skip" || action === "done") return closeIntro();
    renderTutorial();
  }
  const helpOpen = () => (!!$("dpHelp") && !$("dpHelp").hidden) || settingsOpen();
  const settingsOpen = () => !!$("dpSettings") && !$("dpSettings").hidden;

  // While Settings is open the gear becomes a red ✕, like the ? does.
  let gearIcon = null;
  function setGearButton(open) {
    const button = $("dpSettingsBtn");
    if (!button) return;
    gearIcon = gearIcon || button.innerHTML;
    button.innerHTML = open ? "✕" : gearIcon;
    button.setAttribute("aria-label", open ? "Close settings" : "Settings");
    button.classList.toggle("is-open", open);
  }

  // Settings take the grid's place, like How to play.
  function openSettings() {
    hideBanner();
    closeHelp();
    setSplashAside();
    closeIntro();
    stopClock();
    syncSettingsUi();
    $("dailyPickRoot").hidden = true;
    $("dpSettings").hidden = false;
    setGearButton(true);
  }
  function closeSettings() {
    if (!settingsOpen()) return;
    $("dpSettings").hidden = true;
    $("dailyPickRoot").hidden = false;
    setGearButton(false);
    if (state) render();
    if (bringSplashBack()) return;
    startClock();
  }

  function introSeen() {
    try { return !!localStorage.getItem(INTRO_SEEN_KEY); } catch (e) { return true; }
  }

  function openIntro() {
    stopClock();
    // From the start screen (or the help opened over it): back there afterwards.
    const back = splashAside || splashOpen();
    splashAside = false;
    closeHelp();
    stopClock(); // closing the help may have started it
    setSplashAside();
    splashAside = back;
    tutorialStep = 0;
    renderTutorial();
    $("dpIntro").hidden = false;
    $("dpIntro").querySelector("[data-tut]")?.focus({ preventScroll: true });
    try { localStorage.setItem(INTRO_SEEN_KEY, "1"); } catch (e) { /* private mode */ }
  }

  function closeIntro() {
    const intro = $("dpIntro");
    if (!intro || intro.hidden) return;
    intro.hidden = true;
    if (bringSplashBack()) return;
    startClock();
    maybeAnnounceRule();
  }

  function openHelp() {
    const help = $("dpHelp");
    if (!help) return;
    if (settingsOpen()) { $("dpSettings").hidden = true; setGearButton(false); }
    hideBanner();
    setSplashAside();
    closeIntro();
    stopClock();
    // It takes the grid's place, so the card grows to fit and nothing scrolls.
    $("dailyPickRoot").hidden = true;
    help.hidden = false;
    setHelpButton(true);
    $("dpHelpClose")?.focus({ preventScroll: true });
    // Test site: the new players' welcome card comes first; the full rules are under it.
    if (TEST_SITE && !asLive() && !document.querySelector(".dp-welcome")) welcomeCard(() => {}, "See the full rules");
  }

  // The "?" becomes an ✕ while the rules are open, and closes them.
  function setHelpButton(open) {
    const button = $("dpHelpBtn");
    if (!button) return;
    button.textContent = open ? "✕" : "?";
    button.setAttribute("aria-label", open ? "Close how to play" : "How to play");
    button.classList.toggle("is-open", open);
  }

  function closeHelp() {
    const help = $("dpHelp");
    if (!help || help.hidden) return;
    help.hidden = true;
    $("dailyPickRoot").hidden = false;
    setHelpButton(false);
    if (bringSplashBack()) return;
    startClock();
  }

  // ---- New version: a tab left open (phones keep them for days) checks
  // whether the site has been updated, and reloads onto the new version at a
  // safe moment: on coming back to the tab (progress is saved when it's left)
  // or while the start screen or the results are showing. Never mid-tutorial.
  const MY_BUILD = (() => { try { return (document.currentScript?.src || "").match(/game\.([0-9a-f]{8})\.js/)?.[1] || ""; } catch (e) { return ""; } })();
  let newBuild = false, lastBuildCheck = 0;
  async function checkBuild() {
    if (!MY_BUILD || newBuild || Date.now() - lastBuildCheck < 60000) return newBuild;
    lastBuildCheck = Date.now();
    try {
      const v = await (await fetch("version.json", { cache: "no-store" })).json();
      newBuild = !!v.game && v.game !== MY_BUILD;
    } catch (e) { /* offline: try later */ }
    return newBuild;
  }
  const reloadSafe = () => playMode !== "practice" && !coach && !tour && !helpOpen() && !settingsOpen();
  function reloadIfNew(anywhere) {
    if (!newBuild || !reloadSafe()) return;
    if (anywhere || !state || over() || splashOpen()) { if (state && runningSince) stopClock(); location.reload(); }
  }
  setInterval(async () => { if (!document.hidden && await checkBuild()) reloadIfNew(false); }, 10 * 60 * 1000);
  document.addEventListener("visibilitychange", async () => { if (!document.hidden && await checkBuild()) reloadIfNew(true); });

  // Switching apps or tabs pauses the clock; coming back resumes it.
  document.addEventListener("visibilitychange", () => {
    if (!state) return;
    if (document.hidden) stopClock();
    // Back after midnight Eastern with Unstruck still open: load the new day.
    else if (playMode === "daily" && state.date !== G().period() && $("dailyPickScreen")?.classList.contains("active")) { splashDone = false; open(); }
    else if (!(tip && tip.stage === "start" && $("dpTipSay"))) startClock(); // a grid's first tip holds the clock
  });
  window.addEventListener("pagehide", () => { if (state) stopClock(); });
  // Back to the screen (maybe a new day, without a reload): the notification check-in.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pushSync(); });

  const SPLIT_CHIP = SPLIT_FILL;
  // Settings: the note for the chosen way to guess only.
  const INPUT_NOTES = {
    drag: "Tap to cross out, drag to the box to guess.",
    tap: "Tap once to cross out, twice to pick.",
    hold: "Tap to cross out, hold to guess.",
    xbtn: "Tap the ✕ to cross out, the word to pick."
  };
  const MARKUP = `
    <div class="menu-center dp-card">
      <div class="dp-head">
        <div id="dpClock" class="dp-clock" aria-label="Time" hidden>0:00</div>
        <h2 id="dpTitle" class="menu-title">UNSTRUCK</h2>
        <div class="dp-head-buttons">
          <button id="dpTrophyBtn" class="dp-help-btn dp-trophy-btn" type="button" aria-label="Achievements"><svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/></svg></button>
          <button id="dpSettingsBtn" class="dp-help-btn dp-gear-btn" type="button" aria-label="Settings"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button>
          <button id="dpHelpBtn" class="dp-help-btn" type="button" aria-label="How to play">?</button>
          <button id="dpBackBtn" class="dp-close" type="button" aria-label="Close"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button>
        </div>
      </div>
      <div id="dailyPickRoot"></div>
      <div id="dpIntro" class="dp-intro" role="dialog" aria-modal="true" aria-label="Welcome to Unstruck" hidden>
        <div id="dpIntroCard" class="dp-intro-card dp-tutorial"></div>
      </div>
      <div id="dpBanner" class="dp-banner" role="status" hidden></div>
      <div id="dpChoose" class="dp-intro" role="dialog" aria-modal="true" aria-label="Experimental" hidden>
        <div id="dpChooseCard" class="dp-intro-card dp-choose-card"></div>
      </div>
      <div id="dpStart" class="dp-intro dp-start" role="dialog" aria-modal="true" aria-label="Start Unstruck" hidden>
        <div id="dpStartCard" class="dp-intro-card dp-start-card"></div>
      </div>
      <div id="dpRule" class="dp-intro" role="dialog" aria-modal="true" aria-label="This grid's rule" hidden>
        <div id="dpRuleCard" class="dp-intro-card"></div>
      </div>
      <div id="dpSettings" class="dp-help dp-settings-panel" role="dialog" aria-modal="true" aria-labelledby="dpSettingsTitle" hidden>
        <h3 id="dpSettingsTitle">Settings</h3>
        <details class="dp-sec"><summary class="dp-sec-title">Gameplay <small>timer on, hidden or off</small></summary>
        <div class="dp-setting-group is-row">
          <div class="dp-setting-label">Timer</div>
          <div class="dp-seg" role="radiogroup" aria-label="Timer">
            <label><input type="radio" name="dpTimer" value="on"><span>On</span></label>
            <label><input type="radio" name="dpTimer" value="hidden"><span>Hidden</span></label>
            <label><input type="radio" name="dpTimer" value="off"><span>Off</span></label>
          </div>
        </div>
        <p class="dp-setting-note" id="dpTimerNote"></p>
        </details>
        <details class="dp-sec"><summary class="dp-sec-title">Look <small>theme, colors, guess box</small></summary>
        <div class="dp-setting-group is-row">
          <div class="dp-setting-label">Theme</div>
          <div class="dp-seg" role="radiogroup" aria-label="Theme">
            <label><input type="radio" name="dpTheme" value="dark"><span>Dark</span></label>
            <label><input type="radio" name="dpTheme" value="light"><span>Light</span></label>
          </div>
        </div>
        <p class="dp-setting-note" id="dpThemeDayNote" hidden>Today is a theme day, so everything is dark. Light comes back tomorrow.</p>
        <div class="dp-setting-group is-row">
          <div class="dp-setting-label">Colors</div>
          <div class="dp-seg" role="radiogroup" aria-label="Colors">
            <label><input type="radio" name="dpColors" value="standard"><span><i class="dp-sw" style="background:#3f9d4f"></i><i class="dp-sw" style="background:#c9a227"></i>Standard</span></label>
            <label><input type="radio" name="dpColors" value="colorblind"><span><i class="dp-sw" style="background:#f5793a"></i><i class="dp-sw" style="background:#3d8fd9"></i>Color-blind</span></label>
          </div>
        </div>
        <div class="dp-setting-group is-row">
          <div class="dp-setting-label">Guess box</div>
          <div class="dp-seg" role="radiogroup" aria-label="Guess box position">
            <label><input type="radio" name="dpLayout" value="middle"><span>Middle</span></label>
            <label><input type="radio" name="dpLayout" value="bottom"><span>Bottom</span></label>
          </div>
        </div>
        </details>
        <details class="dp-sec"><summary class="dp-sec-title">How to guess <small>tap, drag, hold…</small></summary>
        <div class="dp-setting-group">
          <div class="dp-seg" role="radiogroup" aria-label="How to guess">
            <label><input type="radio" name="dpInput" value="drag"><span>Drag</span></label>
            <label><input type="radio" name="dpInput" value="tap"><span>Tap</span></label>
            <label><input type="radio" name="dpInput" value="hold"><span>Hold</span></label>
            <label><input type="radio" name="dpInput" value="xbtn"><span>✕ button</span></label>
          </div>
          <p class="dp-setting-note" id="dpInputNote"></p>
        </div>
        ${canTick() || appHaptics() || (isAndroid() && navigator.vibrate) ? `<div class="dp-setting-group is-row">
          <div class="dp-setting-label">Touch feedback</div>
          <div class="dp-seg" role="radiogroup" aria-label="Touch feedback">
            <label><input type="radio" name="dpHaptic" value="on"><span>On</span></label>
            <label><input type="radio" name="dpHaptic" value="off"><span>Off</span></label>
          </div>
        </div>` : ""}
        ${TEST_SITE ? `<div class="dp-setting-group is-row">
          <div class="dp-setting-label">Auto cross-out</div>
          <div class="dp-seg" role="radiogroup" aria-label="Auto cross-out">
            <label><input type="radio" name="dpAutoX" value="off"><span>Off</span></label>
            <label><input type="radio" name="dpAutoX" value="on"><span>On</span></label>
          </div>
        </div>
        <p class="dp-setting-note" style="margin-top:-6px">After each guess, the words it rules out cross themselves out.</p>` : ""}
        ${TEST_SITE ? `<div class="dp-setting-group is-row">
          <div class="dp-setting-label">Swipe to cross out</div>
          <div class="dp-seg" role="radiogroup" aria-label="Swipe to cross out">
            <label><input type="radio" name="dpSwipe" value="off"><span>Off</span></label>
            <label><input type="radio" name="dpSwipe" value="on"><span>On</span></label>
          </div>
        </div>
        <p class="dp-setting-note" style="margin-top:-6px">Slide sideways over words to cross them all out.</p>` : ""}
        <div class="dp-setting-group is-row" id="dpFirstPickGroup">
          <div class="dp-setting-label">First pick of a grid</div>
          <div class="dp-seg" role="radiogroup" aria-label="First pick of a grid">
            <label><input type="radio" name="dpFirstPick" value="double"><span>2 taps</span></label>
            <label><input type="radio" name="dpFirstPick" value="single"><span>1 tap</span></label>
          </div>
        </div>
        </details>
        <details class="dp-sec"><summary class="dp-sec-title">Leaderboard <small>what it shows</small></summary>
        <div class="dp-setting-group is-row is-sub">
          <div class="dp-setting-label">Guesses per grid</div>
          <div class="dp-seg" role="radiogroup" aria-label="Leaderboard: guesses per grid">
            <label><input type="radio" name="dpBoardGrids" value="off"><span>Off</span></label>
            <label><input type="radio" name="dpBoardGrids" value="on"><span>On</span></label>
          </div>
        </div>
        <div class="dp-setting-group is-row is-sub">
          <div class="dp-setting-label">Today's averages</div>
          <div class="dp-seg" role="radiogroup" aria-label="Leaderboard: today's averages">
            <label><input type="radio" name="dpBoardAvg" value="off"><span>Off</span></label>
            <label><input type="radio" name="dpBoardAvg" value="on"><span>On</span></label>
          </div>
        </div>
        <div class="dp-setting-group dp-xfer dp-acct" id="dpAcct" hidden>
          <div class="dp-setting-label">Account <span class="dp-acct-opt">optional</span></div>
          <div id="dpAcctBody"></div>
        </div>
        </details>
        ${REMIND_ON ? `<details class="dp-sec"><summary class="dp-sec-title">Daily reminder <small>notification or email</small></summary><div class="dp-setting-group" id="dpRemindSet"></div></details>` : ""}
        <details class="dp-sec" id="dpOtherDevices"><summary class="dp-sec-title">Other devices <small>move your streak</small></summary>
        <div class="dp-setting-group dp-xfer" id="dpXfer">
          <p class="dp-setting-note">Streak, stats and leaderboard name, to another browser, phone or Home Screen icon.</p>
          <div class="dp-xfer-row"><button type="button" class="dp-next dp-xfer-btn" id="dpXferGet">Get a code</button><span class="dp-xfer-code" id="dpXferCode"></span></div>
          <form class="dp-xfer-row" id="dpXferForm"><input id="dpXferInput" maxlength="8" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Enter a code" aria-label="Code from your other browser"><button type="submit" class="dp-next dp-xfer-btn">Bring it here</button></form>
          <p class="dp-setting-note" id="dpXferMsg" aria-live="polite"></p>
        </div>
        </details>
        <button id="dpSettingsClose" class="dp-next" type="button">Done</button>
      </div>
      <div id="dpHelp" class="dp-help" role="dialog" aria-modal="true" aria-labelledby="dpHelpTitle" hidden>
        <h3 id="dpHelpTitle">How to play</h3>
        <p>Find the <b>secret word</b> among 16.</p>
        <p>${clk(`<b>Tap twice</b> to pick, then <b>Guess</b>.<br><b>Tap once</b> to cross out words that don't fit.`)}</p>
        <ul class="dp-help-grids">
          <li><b>Grid 1:</b> <span class="dp-help-chip" style="background:var(--dp-hit)"></span> right spot, <span class="dp-help-chip" style="background:var(--dp-near)"></span> wrong spot, <span class="dp-help-chip" style="background:var(--dp-miss)"></span> not in word</li>
          <li><b>Grid 2:</b> <span class="dp-help-chip" style="background:${SPLIT_CHIP}"></span> in the word, spot hidden</li>
          <li><b>Grid 3:</b> <i class="dp-rule-count is-correct">2</i> right spot, <i class="dp-rule-count is-present">1</i> wrong spot</li>
        </ul>
        <p>Max guesses: <b>${GRID_CAPS.join(", ")}</b>. Run out: limit + ${CAP_PENALTY}.</p>
        <p>Score: total guesses. Par ${DAY_PAR}.</p>
        ${EXPERIMENTAL_BUTTON && WEEKLY_ENABLED ? `<p><b>Experimental</b> (the button next to Share once you've finished the Daily) has two extras. <b>Flags · Colors · Arrows</b>, new every Monday, is three different grids: <b>Flags</b>, where each flag is split into a grid of colors; <b>Colors</b>, rows of five paints where a paint matches a tile when they have a color in common (white, red and pink all match pink); and <b>Arrows</b>, words where each letter's arrow points to the secret's letter in the alphabet. Each grid explains itself when it starts.</p>` : ""}
        ${EXPERIMENTAL_BUTTON && TWISTS_ENABLED ? `<p><b>One letter · Autopilot · Pick two</b> (also under Experimental, new every Monday): word grids with a twist. <b>One letter</b> shows feedback for just one letter per guess, in turn. In <b>Autopilot</b> the game guesses for you every 10 seconds while you strike words out, and in <b>Pick two</b> you choose between two words it offers. In both, you solve it when only the secret is left, and lose if you strike the secret out. Each grid explains itself when it starts.</p>` : ""}
        ${EXPERIMENTAL_BUTTON && SPEED_ENABLED ? `<p><b>Speed</b> (also under Experimental): 3 minutes to solve as many of the day's ${SPEED_GRIDS} grids as you can, all with full feedback. Every guess costs 2 seconds, right or wrong.</p>` : ""}
        <button id="dpHelpClose" class="dp-next" type="button">Got it</button>
        <button id="dpTutorialBtn" class="dp-link" type="button">Replay the tutorial</button>
        <button class="dp-link" type="button" data-practice="start">Play the practice grid</button>
        <div class="dp-copyright">&copy; 2026 Unstruck. All rights reserved.<br>${CONTACT_HTML}</div>
        ${EXPERIMENTAL_BUTTON && WEEKLY_ENABLED ? `<div class="dp-copyright">Flags: <a href="https://github.com/lipis/flag-icons" target="_blank" rel="noopener">flag-icons</a>, MIT.</div>` : ""}
      </div>
    </div>`;

  document.addEventListener("DOMContentLoaded", () => {
    const screen = $("dailyPickScreen");
    if (!screen) return;
    // The page's own loading screen stays up (over the game, hidden behind
    // it) until the first real screen is ready: no half-built card or
    // "Loading…" line flashes in between.
    const preload = screen.querySelector(".dp-preload");
    screen.innerHTML = MARKUP;
    if (preload) {
      screen.classList.add("is-booting");
      screen.appendChild(preload);
      setTimeout(bootDone, 6000); // never stuck behind it
    }
    if (VIDEO) {
      screen.classList.add("dp-video");
      // A circle where each tap lands, so viewers can follow the taps.
      document.addEventListener("pointerdown", event => {
        const dot = document.createElement("div");
        dot.className = "dp-tap-dot";
        dot.style.left = `${event.clientX}px`;
        dot.style.top = `${event.clientY}px`;
        document.body.appendChild(dot);
        setTimeout(() => dot.remove(), 650);
      }, true);
    }
    applyColors();
    syncSettingsUi();
    screen.addEventListener("change", onSettingChange);
    // Practice buttons live in the pop-up, the rules page and the scorecards.
    screen.addEventListener("click", event => {
      if (event.target.closest?.('.dp-evt [data-game="speed"], [data-week-rules], .dp-evt [data-tourney-open]')) store.set(EVENT_SEEN_KEY, speedWeek(today()));
      const tnOpen = event.target.closest?.("[data-tourney-open]");
      if (tnOpen) return openTourney(tnOpen.dataset.tourneyOpen || (matchRun && game === "match" ? matchRun.week : null));
      const tab = event.target.closest?.("[data-game]");
      if (tab) {
        if (tab.dataset.game !== game || playMode === "practice") open(tab.dataset.game);
        return;
      }
      if (event.target.closest?.('[data-coach="again"]')) return startCoach();
      if (event.target.closest?.("[data-showcase]")) return startPractice(SHOWCASE_GRID);
      if (event.target.closest?.("[data-acct-open]")) return acctOpen();
      if (TEST_SITE && event.target.closest?.("[data-lab-open]")) return openLab();
      if (event.target.closest?.("[data-next-theme]")) { const r = round(); r.themesShown = Math.max(1, r.themesShown || 1) + 1; track("theme-next"); save(); return render(); }
      const labGo = TEST_SITE && event.target.closest?.("[data-lab-go]");
      if (labGo) return labStart(labGo.dataset.labGo, labGo.dataset.labTheme || "");
      if (event.target.closest?.("[data-end-again]")) { track("end-again"); return endScreen(); }
      const testOnb = TEST_SITE && event.target.closest?.("[data-test-onb]");
      if (testOnb) return testAsNewPlayer(testOnb.dataset.testOnb);
      if (TEST_SITE && event.target.closest?.("[data-test-restore]")) return testRestore();
      const testSurvey = TEST_SITE && event.target.closest?.("[data-test-survey]");
      if (testSurvey) { $("dpSurvey")?.remove(); return surveyPop(testSurvey.dataset.testSurvey); }
      if (TEST_SITE && event.target.closest?.("[data-test-reset]")) {
        // Test site only: forget this week's run so it can be played again.
        const week = GAMES.speed.period();
        try {
          localStorage.removeItem(GAMES.speed.storeKey);
          const h = JSON.parse(localStorage.getItem(GAMES.speed.historyKey) || "{}"); delete h[week]; localStorage.setItem(GAMES.speed.historyKey, JSON.stringify(h));
          localStorage.removeItem(`umt.unstruck.speedSent.${week}`);
        } catch (e) { /* private mode */ }
        location.reload();
        return;
      }
      const tryIt = event.target.closest?.("[data-try]");
      if (tryIt) return openTry(tryIt.dataset.try);
      const tryGo = event.target.closest?.("[data-try-go]");
      if (tryGo) return startTry(tryGo.dataset.tryGo);
      if (event.target.closest?.("[data-try-close]")) { $("dpRule").hidden = true; return; }
      if (event.target.closest?.("[data-week-rules]")) {
        // Survival's (or Climb's) rules, any time, from the events table.
        const card = $("dpRuleCard");
        card.dataset.sure = "";
        delete card.dataset.tap;
        const climbing = isClimb(speedWeek(today())), neg = isNeg(speedWeek(today()));
        card.innerHTML = `<div class="dp-rule-grid">${climbing ? climbName() : neg ? "Negative" : `Survival · ${SURVIVAL_GRIDS} grids`}</div>${neg ? NEG_RULE : `<p>${climbing ? CLIMB_RULE : survivalRule()}</p>`}
          <div class="dp-rule-foot dp-try-foot"><button type="button" class="dp-next" data-try-close>Got it</button></div>`;
        $("dpRule").hidden = false;
        card.scrollTop = 0;
        track(climbing ? "climb-rules" : neg ? "negative-rules" : "survival-rules");
        return;
      }
      if (event.target.closest?.("[data-ad-done]")) return adPuzzleDone();
      if (event.target.closest?.("[data-solve-skip]")) return solveSkip();
      const past = event.target.closest?.("[data-past-day]");
      if (past) { track("past-play"); $("dpEnd")?.remove(); $("dailyPickScreen")?.classList.remove("has-end"); return playArchive(past.dataset.pastDay); }
      if (event.target.closest?.("[data-past]")) return openPast();
      if (event.target.closest?.("[data-typed-guess]")) return typedGuessLast(round());
      if (event.target.closest?.("[data-like]")) return bonusLikeSend(event.target.closest("[data-like]"));
      if (event.target.closest?.("[data-auto-cross]")) { const r = round(); if (puzzles[current]?.kind === "typed" && !r.solved) autoCross(r); return; }
      const button = event.target.closest?.("[data-practice]");
      if (!button) return;
      if (button.dataset.practice === "start") startPractice();
      else endPractice();
    });
    const standalone = "unstruckStandalone" in document.body.dataset;
    $("hubDailyPickBtn")?.addEventListener("click", () => open("daily"));
    $("dpBackBtn")?.addEventListener("click", close);
    $("dpHelpBtn")?.addEventListener("click", () => ($("dpHelp") && !$("dpHelp").hidden ? closeHelp() : openHelp()));
    $("dpSettingsBtn")?.addEventListener("click", () => (settingsOpen() ? closeSettings() : openSettings()));
    $("dpTrophyBtn")?.addEventListener("click", openAchievements);
    if (DEMO) $("dpTrophyBtn")?.setAttribute("hidden", "");
    badgeDefs();
    badgeButtonUpdate();
    $("dpSettingsClose")?.addEventListener("click", closeSettings);
    $("dpXferGet")?.addEventListener("click", xferGet);
    $("dpXferCode")?.addEventListener("click", xferCopyAgain);
    $("dpXferForm")?.addEventListener("submit", xferClaim);
    acctInit();
    if (DEMO) $("dpXfer")?.setAttribute("hidden", "");
    $("dpHelpClose")?.addEventListener("click", closeHelp);
    $("dpIntro")?.addEventListener("click", onTutorialClick);
    $("dpTutorialBtn")?.addEventListener("click", () => { closeHelp(); startCoach(); });
    // The coach: Skip, and a tap anywhere moves past a message.
    document.addEventListener("click", coachScreenTap, true);
    window.addEventListener("resize", () => { if (coach) coachShow(); if (tip && $("dpTipSay")) tipShow(); if (tutMsg) tutShow(); });
    $("dailyPickScreen").addEventListener("click", event => {
      if (!tour) return;
      if (event.target.closest?.("#dpTourSkip")) { event.stopPropagation(); if (tour) tour.later = []; tourEnd(); return; }
      const st = tour.steps[tour.i];
      if (st.tap) {
        // Only the gear goes on from here (its own handler opens Settings).
        if (st.tapSel && event.target.closest?.(st.tapSel)) return; // its own handler takes it from here
        if (event.target.closest?.("#dpSettingsBtn")) { setTimeout(() => { if (!tour) return; tour.i++; tourShow(); }, 50); return; }
        event.stopPropagation(); event.preventDefault(); const h = $("dpTourHand"); h?.classList.remove("is-nudge"); void h?.offsetWidth; h?.classList.add("is-nudge");
        return;
      }
      event.stopPropagation(); event.preventDefault();
      // Done (or the ✕) in Settings: close it and go to the goodbye.
      // (Found by position: the dim sits over the Done button.)
      const hit = el => { const b = el?.getBoundingClientRect(); return !!b && event.clientX >= b.left && event.clientX <= b.right && event.clientY >= b.top && event.clientY <= b.bottom; };
      if (st.settings && (hit($("dpSettingsClose")) || hit($("dpSettingsBtn")))) {
        document.querySelectorAll(".dp-coach-focus").forEach(el => el.classList.remove("dp-coach-focus"));
        closeSettings();
        tour.i = tour.steps.length - 1;
        tourShow();
        return;
      }
      tourNext();
    }, true);
    $("dpRuleCard")?.addEventListener("scroll", updateRuleFade, { passive: true });
    window.addEventListener("resize", updateRuleFade);
    $("dpRule")?.addEventListener("click", event => {
      if ($("dpRuleCard").dataset.tap) return closeRule(); // a grid's first-time card: any tap
      if (event.target.closest("#dpRuleClose")) return $("dpRuleCard").dataset.sure ? askSure() : closeRule(); // Experimental and unusual grids ask again
      if (event.target.closest("#dpRuleYes")) return closeRule();
      if (event.target.closest("#dpRuleBack")) return unaskSure();
    });
    $("dpBanner")?.addEventListener("click", () => $("dpBanner").classList.contains("is-ex") && !$("dpBanner").classList.contains("is-fly") ? flyBanner() : hideBanner(true));
    $("dpChoose")?.addEventListener("click", event => {
      if (TEST_SITE && labClick(event)) return;
      if (LAB_PAGE) return; // the lab page stays on the lab
      if (event.target.closest("#dpChooseClose") || event.target === $("dpChoose")) closeChooser();
      else if (event.target.closest("#dpRateOpen")) openRatings();
      else if (event.target.closest("#dpRateBack")) openChooser();
      else if (event.target.closest("#dpRateBrag")) { track("ratings-shared"); shareOut(ratingsText(), event.target.closest("#dpRateBrag"), SHARE_LABEL); }
      else {
        const star = event.target.closest("[data-rate]");
        if (star) rate(star.dataset.rate, +star.dataset.stars);
      }
    });
    $("dpStart")?.addEventListener("click", event => {
      if (event.target.closest("#dpStartPlay")) playFromSplash();
      else if (event.target.closest("#dpStartHelp")) { track("splash-help"); openHelp(); }
      else if (event.target.closest("#dpStartStats")) openStatsPreview();
    });
    // Keyboard: Enter or Space crosses a word out (or brings it back); G guesses it.
    $("dailyPickRoot")?.addEventListener("keydown", event => {
      const word = event.target.closest?.(".dp-word.is-tappable");
      if (!word) return;
      if (["Enter", " "].includes(event.key)) { event.preventDefault(); onWordClick(word.dataset.word, "strike"); }
      else if ((event.key === "g" || event.key === "G") && !ELIM_KINDS.includes(puzzles[current]?.kind)) { selected = word.dataset.word; guessSelected(); }
    });
    initDrag();
    window.addEventListener("resize", () => { requestAnimationFrame(fitWords); requestAnimationFrame(fitHints); });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") { closeRule(); closeIntro(); closeHelp(); closeSettings(); closeChooser(); }
    });
    $("dailyPickRoot")?.addEventListener("submit", event => { if (event.target.classList?.contains("dp-remind-form")) return remindSubmit(event); });
    $("dpSettings")?.addEventListener("submit", event => { if (event.target.classList?.contains("dp-remind-form")) remindSubmit(event); });
    const emailClick = event => { const b = event.target.closest?.("[data-remind-email]"); if (b) remindEmailOpen(b); };
    $("dailyPickRoot")?.addEventListener("click", emailClick);
    $("dpSettings")?.addEventListener("click", emailClick);
    // Phone notifications on / off (the card and Settings).
    const pushClick = async event => {
      if (event.target.closest?.("[data-push-test]")) {
        const box = event.target.closest(".dp-remind, #dpRemindSet");
        const say = t => {
          let m = box?.querySelector(".dp-remind-msg");
          if (!m && box) { m = document.createElement("p"); m.className = "dp-setting-note dp-remind-msg"; box.appendChild(m); }
          if (m) m.textContent = t;
        };
        say("Sending…");
        const res = await pushTestSend();
        say(res.error || "Sent! It should show up in a few seconds (swipe down from the top to see it).");
        return;
      }
      if (event.target.closest?.("[data-app-get]")) { track(`app-get-${isIOS() ? "iphone" : "android"}`); return; }
      if (IN_APP && event.target.closest?.("[data-app-remind]")) {
        const box = event.target.closest(".dp-remind");
        return appRemindOn(t => { const m = box?.querySelector(".dp-remind-msg"); if (m) m.textContent = t; });
      }
      const on = event.target.closest?.("[data-push-on]"), off = event.target.closest?.("[data-push-off]");
      if (!on && !off) return;
      const box = event.target.closest(".dp-remind, #dpRemindSet");
      const say = t => { const m = box?.querySelector(".dp-remind-msg"); if (m) m.textContent = t; };
      if (off) { await pushDisable(); remindSettings(); return; }
      if (!(await pushEnable(say))) return;
      if (box?.id === "dpRemindSet") {
        remindSettings();
        const q = document.createElement("div");
        q.className = "dp-push-seen";
        $("dpRemindSet")?.querySelector(".dp-push-row")?.after(q);
        return pushSeenAsk(q);
      }
      const card = $("dpRemind");
      if (card) { card.outerHTML = `<div class="dp-remind is-done" id="dpRemindDone"><div class="dp-push-seen"></div></div>`; pushSeenAsk($("dpRemindDone")?.querySelector(".dp-push-seen")); }
    };
    $("dailyPickRoot")?.addEventListener("click", pushClick);
    $("dpSettings")?.addEventListener("click", pushClick);
    // "Not interested": the card goes, with a note that it's in Settings.
    $("dailyPickRoot")?.addEventListener("click", event => {
      if (!event.target.closest?.("[data-remind-no]")) return;
      store.set(PUSH_ASK_KEY, "no");
      track("remind-no");
      ntTrack("no");
      const card = $("dpRemind");
      if (card) card.outerHTML = `<div class="dp-remind is-done is-quiet" id="dpRemindNote">Okay! You can turn on reminders any time in Settings.</div>`;
      // A few seconds, then it fades away (and it's gone on a reload anyway).
      setTimeout(() => { const n = $("dpRemindNote"); if (!n) return; n.classList.add("is-fading"); setTimeout(() => n.remove(), 600); }, 5000);
    });
    $("dailyPickRoot")?.addEventListener("submit", event => { if (event.target.id === "dpLbForm") boardSaveName(event); if (event.target.id === "dpTypeForm") typedSubmit(event); });
    // Typing with the phone keyboard up: shrink the cards so the whole grid
    // and the box fit above the keyboard, and keep the grid's top in view.
    const kbFit = () => {
      const screen = $("dailyPickScreen"), vv = window.visualViewport;
      if (!screen?.classList.contains("dp-kb") || !vv) return;
      const form = $("dpTypeForm"), board = document.querySelector("#dailyPickRoot .dp-board");
      if (!form || !board) return;
      const rows = Math.ceil(board.querySelectorAll(".dp-word").length / 4) || 4;
      const tile = Math.max(34, Math.min(78, Math.floor((vv.height - form.offsetHeight - 30 - 7 * (rows - 1)) / rows)));
      screen.style.setProperty("--kb-tile", `${tile}px`);
      requestAnimationFrame(() => {
        const top = board.getBoundingClientRect().top + (vv.offsetTop || 0) + window.scrollY - 8;
        window.scrollTo({ top: Math.max(0, top), behavior: "auto" });
      });
    };
    $("dailyPickRoot")?.addEventListener("focusin", event => {
      if (event.target.id !== "dpTypeInput" || !matchMedia("(pointer: coarse)").matches) return;
      $("dailyPickScreen")?.classList.add("dp-kb");
      kbFit();
      setTimeout(kbFit, 350); // after the keyboard has slid up
    });
    $("dailyPickRoot")?.addEventListener("focusout", () => setTimeout(() => {
      if (document.activeElement?.id === "dpTypeInput") return;
      $("dailyPickScreen")?.classList.remove("dp-kb");
      $("dailyPickScreen")?.style.removeProperty("--kb-tile");
    }, 150));
    window.visualViewport?.addEventListener("resize", kbFit);
    // A computer's keyboard works on a typed grid too.
    document.addEventListener("keydown", event => {
      if (event.metaKey || event.ctrlKey || event.altKey || !$("dpKbd") || /^(INPUT|TEXTAREA)$/.test(event.target?.tagName || "")) return;
      if (document.querySelector("#dailyPickScreen .dp-survey") || ruleOpen() || settingsOpen()) return;
      const k = event.key === "Enter" ? "enter" : event.key === "Backspace" ? "back" : /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : "";
      if (!k) return;
      event.preventDefault();
      typedKey(k);
    });
    $("dailyPickRoot")?.addEventListener("input", event => {
      if (event.target.id !== "dpTypeInput") return;
      const clean = event.target.value.replace(/[^a-z]/gi, "").slice(0, 5).toUpperCase();
      if (clean !== event.target.value) event.target.value = clean;
      typedDraft = clean.toLowerCase();
      if (typedMsg) { typedMsg = ""; document.querySelector("#dailyPickRoot .dp-type-msg")?.remove(); }
    });
    $("dailyPickRoot")?.addEventListener("click", event => {
      if (event.target.closest?.("#dpGuess")) return guessSelected();
      if (event.target.closest?.("[data-reset-marks]")) return resetMarks();
      if (event.target.closest?.("[data-lost-next]")) return lostNext();
      const kb = event.target.closest?.("[data-kb]");
      if (kb) return typedKey(kb.dataset.kb);
      if (event.target.closest?.("[data-bonus-back]")) return open("daily");
      if (event.target.closest?.("[data-bonus-open]")) return isSpecial(state.date) && !bonusSeen().includes(state.date) ? bonusIntro(true) : open("bonus"); // its rules first
      // Taps on the board are handled with dragging (initDrag).
      if (event.target.closest?.(".dp-board")) return;
      const shareButton = event.target.closest?.("#dpBrag");
      if (shareButton) share(shareButton);
      if (event.target.closest?.("[data-bonus-share]")) { track("speed-locked-tap"); share($("dpBrag") || event.target.closest("[data-bonus-share]")); }
      if (event.target.closest?.("#dpExperimental")) openChooser();
      const day = event.target.closest?.("[data-archive-day]");
      if (day) return playArchive(day.dataset.archiveDay);
      if (event.target.closest?.("[data-archive-list]")) return showArchive();
      if (event.target.closest?.("[data-contact]")) track("contact");
      if (event.target.closest?.("[data-demo-new]")) return location.reload();
      if (event.target.closest?.("[data-share-image]")) return shareImage(event.target.closest("[data-share-image]"));
      if (event.target.closest?.("[data-home-hint]")) {
        try { localStorage.setItem(HOME_KEY, JSON.stringify({ done: true })); } catch (e) { /* storage blocked */ }
        track("homescreen-hint-dismiss");
        event.target.closest(".dp-home-hint")?.remove();
        return;
      }
      const pickBoard = event.target.closest?.("[data-board]");
      if (pickBoard) { boardGame = pickBoard.dataset.board; track(`board-${boardGame}`); boardRender(); boardLoad(); return; }
      if (event.target.closest?.("[data-preview-play]")) { track("preview-play"); return closeStatsPreview(); }
      const retry = event.target.closest?.("[data-retry]");
      if (retry) return open(retry.dataset.retry);
      const pick = event.target.closest?.("[data-pick]");
      if (pick && !round().solved) { selected = pick.dataset.pick; guessSelected(); }
      const view = event.target.closest?.("[data-view]");
      if (view && view.dataset.view !== summaryView) {
        // Both views are always on the page, stacked in the same space, so
        // switching just swaps which one shows and nothing below moves.
        summaryView = view.dataset.view;
        document.querySelectorAll("#dailyPickScreen [data-view]").forEach(b => b.classList.toggle("is-on", b.dataset.view === summaryView));
        document.querySelectorAll("#dailyPickScreen [data-pane]").forEach(pane => pane.dataset.pane === summaryView ? pane.removeAttribute("aria-hidden") : pane.setAttribute("aria-hidden", "true"));
        if (summaryView === "board") { track("board-open"); boardRender(); boardLoad(); }
      }
    });
    // Speed's week moved from Monday to Sunday during week #1: carry that
    // week's pass, run and result over to the new key.
    try {
      const OLD = "2026-11-30", NEW = "2026-11-29";
      if (store.get(SPEED_PASS_KEY) === OLD) store.set(SPEED_PASS_KEY, NEW);
      const run = JSON.parse(localStorage.getItem(GAMES.speed.storeKey) || "null");
      if (run && run.date === OLD) { run.date = NEW; localStorage.setItem(GAMES.speed.storeKey, JSON.stringify(run)); }
      const hist = JSON.parse(localStorage.getItem(GAMES.speed.historyKey) || "null");
      if (hist && hist[OLD]) { hist[NEW] = hist[OLD]; delete hist[OLD]; localStorage.setItem(GAMES.speed.historyKey, JSON.stringify(hist)); }
      if (localStorage.getItem(`umt.unstruck.speedSent.${OLD}`)) localStorage.setItem(`umt.unstruck.speedSent.${NEW}`, "1");
    } catch (e) { /* storage blocked */ }
    // From a friend's shared link: today's Speed round is on the house.
    if (ARRIVED_SHARED && passOn() && !speedPassOwn() && !speedGift()) { store.set(SPEED_GIFT_KEY, today()); track("speed-gift"); }
    // ?reset in the address starts this device's current day (and week) over:
    // saved progress and the current period's results, for every game.
    if (new URLSearchParams(location.search).has("reset")) {
      try {
        for (const key of Object.keys(GAMES)) {
          if (key === "archive") continue;
          const g = GAMES[key];
          localStorage.removeItem(g.storeKey);
          const hist = JSON.parse(localStorage.getItem(g.historyKey) || "null");
          if (hist && hist[g.period()]) { delete hist[g.period()]; localStorage.setItem(g.historyKey, JSON.stringify(hist)); }
        }
        localStorage.removeItem(SPEED_PASS_KEY);
        localStorage.removeItem(SPEED_GIFT_KEY);
        localStorage.removeItem(HOME_KEY); // the Home Screen hint shows again
        window.history.replaceState(null, "", location.pathname + location.hash);
      } catch (e) { /* storage blocked */ }
    }
    // On its own page there's nothing to close back to, so it just starts.
    if (standalone) {
      $("dpBackBtn").remove();
      if (ARCHIVE) { showArchive(); bootDone(); }
      else open();
    } else if (SHOWCASE) {
      // The Vowel Play site only: straight into the showcase grid, once the
      // site's own menu has finished loading (it would cover the game).
      const go = () => setTimeout(async () => {
        await startPractice(SHOWCASE_GRID);
        setTimeout(() => { if (!$("dailyPickScreen")?.classList.contains("active")) window.showScreen?.("dailyPickScreen"); }, 800);
      }, 400);
      if (document.readyState === "complete") go(); else window.addEventListener("load", go, { once: true });
    }
  });
}());
