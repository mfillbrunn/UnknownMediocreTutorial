// client/wordoku.js — Wordoku, a single-player letter puzzle on the game hub.
//
// A 9x9 grid of letters. Tap a letter to cross it out (tap again to bring it
// back). Solved when every run of 2+ letters left in each row and column is
// a word and no letter is left on its own. Score = letters crossed out; par
// is the generator's known answer (client/wordoku-engine.js).
//
// Opened from #hubWordokuBtn on the game choice; "back" returns there via
// UmtGameHub.showHub(). Progress lives in localStorage ("wordoku:v1").
// The word list is public/wordlists/wordoku-words.txt (one word per line).

(function () {
  "use strict";

  const Engine = window.WordokuEngine;
  const WORDS_URL = "wordlists/wordoku-words.txt";
  const STORE_KEY = "wordoku:v1";
  const { N, SIZE } = Engine;

  let dict = null;
  let dictPromise = null;
  let mode = "daily"; // "daily" | "practice"
  let puzzle = null;  // { letters, answer, par, seed }
  let crossed = [];
  let history = [];   // cell ids in tap order, for Undo
  let lastSolved = false;
  let built = false;
  let store = loadStore();

  const $ = id => document.getElementById(id);

  // ---- Storage ---------------------------------------------------------------
  function loadStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object") return parsed;
    } catch (_) { /* private mode, bad JSON */ }
    return {};
  }

  function saveStore() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (_) { /* full or blocked */ }
  }

  function packCrossed(list) {
    const ids = [];
    list.forEach((x, i) => { if (x) ids.push(i); });
    return ids;
  }

  function unpackCrossed(ids) {
    const list = new Array(SIZE).fill(false);
    if (Array.isArray(ids)) ids.forEach(i => { if (i >= 0 && i < SIZE) list[i] = true; });
    return list;
  }

  // ---- Dates and seeds -------------------------------------------------------
  function easternDate(now) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"
      }).formatToParts(now || new Date());
      const get = type => parts.find(p => p.type === type).value;
      return `${get("year")}-${get("month")}-${get("day")}`;
    } catch (_) {
      return (now || new Date()).toISOString().slice(0, 10);
    }
  }

  function prettyDate(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d, 12));
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  }

  function loadDict() {
    if (dict) return Promise.resolve(dict);
    if (!dictPromise) {
      dictPromise = fetch(WORDS_URL)
        .then(res => { if (!res.ok) throw new Error(`word list ${res.status}`); return res.text(); })
        .then(text => { dict = Engine.buildDict(text); return dict; })
        .catch(err => { dictPromise = null; throw err; });
    }
    return dictPromise;
  }

  function makePuzzle(seed) {
    // A seed that can't be filled in budget moves on to the next one, so
    // every seed still maps to the same puzzle everywhere.
    for (let k = 0; k < 20; k++) {
      const p = Engine.generate(dict, k ? `${seed}#${k}` : seed);
      if (p) return p;
    }
    return null;
  }

  // ---- Screen ------------------------------------------------------------------
  const SEAL = '<span class="wk-seal" aria-hidden="true"><span>語</span></span>';

  function build() {
    if (built) return;
    built = true;
    const screen = $("wordokuScreen");
    screen.innerHTML = `
      <div class="wk-wrap">
        <header class="wk-top">
          <button id="wkBack" class="wk-icon-btn wk-back" type="button" aria-label="Back to game choice">&#8592;</button>
          <h2 class="wk-title">${SEAL}<span>Wordoku</span></h2>
          <div class="wk-top-right">
            <button id="wkTheme" class="wk-icon-btn" type="button" aria-label="Switch paper or ink theme">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg>
            </button>
            <button id="wkHelpBtn" class="wk-icon-btn" type="button" aria-label="How to play">?</button>
          </div>
        </header>

        <div class="wk-modes" role="group" aria-label="Puzzle">
          <button id="wkModeDaily" class="wk-mode" type="button">Daily</button>
          <button id="wkModePractice" class="wk-mode" type="button">Practice</button>
        </div>

        <div class="wk-stats" aria-live="polite">
          <div class="wk-stat"><span class="wk-stat-num" id="wkCrossed">0</span><span class="wk-stat-label">crossed</span></div>
          <div class="wk-stat"><span class="wk-stat-num" id="wkPar">–</span><span class="wk-stat-label">par</span></div>
          <div class="wk-stat"><span class="wk-stat-num" id="wkWords">0</span><span class="wk-stat-label">words</span></div>
        </div>

        <div class="wk-board-wrap">
          <div id="wkBoard" class="wk-board" role="grid" aria-label="Wordoku grid"></div>
          <div id="wkLoading" class="wk-loading">Preparing the puzzle…</div>
        </div>

        <p id="wkStatus" class="wk-status" aria-live="polite"></p>

        <div class="wk-actions">
          <button id="wkUndo" class="wk-btn" type="button">Undo</button>
          <button id="wkReset" class="wk-btn" type="button">Reset</button>
          <button id="wkNew" class="wk-btn wk-btn-main" type="button">New puzzle</button>
        </div>
      </div>

      <div id="wkHelp" class="wk-modal" hidden>
        <div class="wk-card" role="dialog" aria-modal="true" aria-labelledby="wkHelpTitle">
          <h3 id="wkHelpTitle">${SEAL} How to play</h3>
          <ol class="wk-rules">
            <li>Tap a letter to cross it out. Tap again to bring it back.</li>
            <li>In every row and column, each stretch of 2 or more letters left must be a word, read left to right or top to bottom.</li>
            <li>A letter on its own is fine if it’s part of a word the other way. A letter in no word at all isn’t allowed.</li>
            <li>Cross out as few as you can. <b>Par</b> is a known answer; beat it if you can.</li>
          </ol>
          <div class="wk-example" aria-label="Example: L E T T E R X Y Z, cross out X, Y and Z to leave LETTER">
            ${"LETTERXYZ".split("").map((ch, i) => `<span class="wk-ex-cell${i > 5 ? " is-crossed" : " in-word"}">${ch}</span>`).join("")}
          </div>
          <p class="wk-note">Letters turn dark ink once they’re part of a real word.</p>
          <button id="wkHelpClose" class="wk-btn wk-btn-main" type="button">Play</button>
        </div>
      </div>

      <div id="wkDone" class="wk-modal" hidden>
        <div class="wk-card wk-done-card" role="dialog" aria-modal="true" aria-labelledby="wkDoneTitle">
          <div class="wk-stamp" aria-hidden="true"><span>解</span></div>
          <h3 id="wkDoneTitle">Solved</h3>
          <p id="wkDoneScore" class="wk-done-score"></p>
          <p id="wkDoneNote" class="wk-note"></p>
          <div class="wk-done-actions">
            <button id="wkDoneLook" class="wk-btn" type="button">See grid</button>
            <button id="wkDoneNew" class="wk-btn wk-btn-main" type="button">New puzzle</button>
          </div>
        </div>
      </div>`;

    const board = $("wkBoard");
    // Nine 3x3 boxes, each with nine cells, so the thick box lines are gaps.
    for (let b = 0; b < 9; b++) {
      const box = document.createElement("div");
      box.className = "wk-box";
      box.setAttribute("role", "presentation");
      for (let k = 0; k < 9; k++) {
        const r = Math.floor(b / 3) * 3 + Math.floor(k / 3);
        const c = (b % 3) * 3 + (k % 3);
        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = "wk-cell";
        cell.dataset.cell = String(r * N + c);
        cell.setAttribute("role", "gridcell");
        box.appendChild(cell);
      }
      board.appendChild(box);
    }

    board.addEventListener("click", event => {
      const cell = event.target instanceof Element ? event.target.closest(".wk-cell") : null;
      if (cell) toggle(Number(cell.dataset.cell));
    });
    $("wkBack").addEventListener("click", close);
    $("wkHelpBtn").addEventListener("click", openHelp);
    $("wkHelpClose").addEventListener("click", closeHelp);
    $("wkTheme").addEventListener("click", toggleTheme);
    $("wkModeDaily").addEventListener("click", () => switchMode("daily"));
    $("wkModePractice").addEventListener("click", () => switchMode("practice"));
    $("wkUndo").addEventListener("click", undo);
    $("wkReset").addEventListener("click", reset);
    $("wkNew").addEventListener("click", newPuzzle);
    $("wkDoneNew").addEventListener("click", () => { hideDone(); newPuzzle(); });
    $("wkDoneLook").addEventListener("click", hideDone);
    for (const id of ["wkHelp", "wkDone"]) {
      $(id).addEventListener("click", event => { if (event.target === $(id)) $(id).hidden = true; });
    }
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !$("wordokuScreen").classList.contains("active")) return;
      if (!$("wkHelp").hidden) closeHelp();
      else if (!$("wkDone").hidden) hideDone();
    });
    applyTheme();
  }

  // ---- Theme -------------------------------------------------------------------
  function currentTheme() {
    if (store.theme === "ink" || store.theme === "paper") return store.theme;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "ink" : "paper";
  }

  function applyTheme() {
    $("wordokuScreen").dataset.wkTheme = currentTheme();
  }

  function toggleTheme() {
    store.theme = currentTheme() === "ink" ? "paper" : "ink";
    saveStore();
    applyTheme();
  }

  // ---- Puzzle state ------------------------------------------------------------
  function slotFor(which) {
    if (!store[which] || typeof store[which] !== "object") store[which] = {};
    return store[which];
  }

  function loadCurrent() {
    let seed;
    const slot = slotFor(mode);
    if (mode === "daily") {
      const today = easternDate();
      if (slot.date !== today) {
        store.daily = { date: today, crossed: [], solved: false, best: null };
      }
      seed = `daily-${today}`;
    } else {
      if (!slot.seed) {
        slot.seed = `p-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
        slot.crossed = [];
        slot.solved = false;
      }
      seed = slot.seed;
    }
    puzzle = makePuzzle(seed);
    crossed = unpackCrossed(slotFor(mode).crossed);
    history = [];
    lastSolved = !!slotFor(mode).solved;
    saveStore();
  }

  function persist(result) {
    const slot = slotFor(mode);
    slot.crossed = packCrossed(crossed);
    if (result.solved) {
      slot.solved = true;
      if (slot.best == null || result.crossedCount < slot.best) slot.best = result.crossedCount;
    }
    saveStore();
  }

  function toggle(i) {
    if (!puzzle || !(i >= 0 && i < SIZE)) return;
    crossed[i] = !crossed[i];
    history.push(i);
    render(true);
  }

  function undo() {
    if (!history.length) return;
    const i = history.pop();
    crossed[i] = !crossed[i];
    render(false);
  }

  function reset() {
    if (!puzzle || !crossed.some(Boolean)) return;
    crossed = new Array(SIZE).fill(false);
    history = [];
    render(false);
  }

  function newPuzzle() {
    if (mode === "daily") { switchMode("practice", true); return; }
    store.practice = { seed: null };
    loadCurrent();
    render(false);
  }

  function switchMode(next, fresh) {
    if (!dict) return;
    mode = next;
    store.mode = next;
    if (fresh) store.practice = { seed: null };
    hideDone();
    loadCurrent();
    render(false);
  }

  // ---- Render ------------------------------------------------------------------
  function render(fromTap) {
    if (!puzzle) return;
    const result = Engine.evaluate(puzzle.letters, crossed, dict);
    const inWord = new Set();
    for (const run of result.runs) if (run.valid) run.cells.forEach(i => inWord.add(i));

    document.querySelectorAll("#wkBoard .wk-cell").forEach(cell => {
      const i = Number(cell.dataset.cell);
      const isCrossed = crossed[i];
      cell.textContent = puzzle.letters[i];
      cell.classList.toggle("is-crossed", isCrossed);
      cell.classList.toggle("in-word", !isCrossed && inWord.has(i));
      cell.classList.toggle("is-solved", result.solved && !isCrossed);
      cell.setAttribute("aria-label", `${puzzle.letters[i]}, row ${Math.floor(i / N) + 1}, column ${(i % N) + 1}${isCrossed ? ", crossed out" : ""}`);
      cell.setAttribute("aria-pressed", isCrossed ? "true" : "false");
    });

    $("wkCrossed").textContent = String(result.crossedCount);
    $("wkPar").textContent = String(puzzle.par);
    $("wkWords").textContent = String(result.words);
    $("wkModeDaily").classList.toggle("is-active", mode === "daily");
    $("wkModePractice").classList.toggle("is-active", mode === "practice");
    $("wkModeDaily").setAttribute("aria-pressed", String(mode === "daily"));
    $("wkModePractice").setAttribute("aria-pressed", String(mode === "practice"));
    $("wkModeDaily").textContent = mode === "daily" && store.daily?.date ? `Daily · ${prettyDate(store.daily.date)}` : "Daily";
    $("wkUndo").disabled = !history.length;
    $("wkReset").disabled = !crossed.some(Boolean);
    $("wordokuScreen").classList.toggle("wk-is-solved", result.solved);

    $("wkStatus").textContent = statusText(result);
    persist(result);

    if (result.solved && fromTap && !lastSolved) showDone(result);
    lastSolved = result.solved;
  }

  function statusText(result) {
    const slot = slotFor(mode);
    if (result.solved) {
      const best = slot.best != null && slot.best < result.crossedCount ? ` · your best: ${slot.best}` : "";
      return `Solved with ${result.crossedCount} crossed out (${parText(result.crossedCount)})${best}`;
    }
    if (!result.crossedCount) return "Tap letters to cross them out.";
    const notWords = result.runs.filter(r => !r.valid).length;
    const parts = [];
    if (notWords) parts.push(`${notWords} ${notWords === 1 ? "line isn’t a word" : "lines aren’t words"} yet`);
    if (result.lonely.length) parts.push(`${result.lonely.length} ${result.lonely.length === 1 ? "letter is" : "letters are"} on ${result.lonely.length === 1 ? "its" : "their"} own`);
    if (!parts.length && !result.words) return "Keep at least one word.";
    return parts.join(" · ");
  }

  function parText(score) {
    const diff = score - puzzle.par;
    if (diff === 0) return "par";
    return diff < 0 ? `${-diff} under par` : `${diff} over par`;
  }

  function showDone(result) {
    const diff = result.crossedCount - puzzle.par;
    $("wkDoneTitle").textContent = diff < 0 ? "Brilliant" : diff === 0 ? "Solved on par" : "Solved";
    $("wkDoneScore").innerHTML = `<b>${result.crossedCount}</b> crossed out <span>· par ${puzzle.par}</span>`;
    $("wkDoneNote").textContent = diff < 0
      ? `You beat the known answer by ${-diff}.`
      : diff === 0
        ? "Exactly the known answer."
        : `${diff} more than needed. Try for par?`;
    $("wkDone").hidden = false;
    const stamp = $("wkDone").querySelector(".wk-stamp");
    stamp.classList.remove("is-pressing");
    void stamp.offsetWidth; // restart the stamp animation
    stamp.classList.add("is-pressing");
  }

  function hideDone() {
    const done = $("wkDone");
    if (done) done.hidden = true;
  }

  function openHelp() {
    $("wkHelp").hidden = false;
    $("wkHelpClose").focus({ preventScroll: true });
  }

  function closeHelp() {
    $("wkHelp").hidden = true;
    if (!store.seenHelp) { store.seenHelp = true; saveStore(); }
  }

  // ---- Open / close ------------------------------------------------------------
  function open() {
    build();
    applyTheme();
    if (window.showScreen) window.showScreen("wordokuScreen");
    else $("wordokuScreen").classList.add("active");
    document.body.classList.add("menu-mode", "wk-open");
    $("wkLoading").hidden = !!dict;
    return loadDict().then(() => {
      $("wkLoading").hidden = true;
      mode = store.mode === "practice" ? "practice" : "daily";
      loadCurrent();
      render(false);
      if (!store.seenHelp) openHelp();
    }).catch(() => {
      $("wkLoading").textContent = "Couldn’t load the word list. Check your connection and try again.";
    });
  }

  function close() {
    document.body.classList.remove("wk-open");
    $("wkHelp").hidden = true;
    hideDone();
    if (window.UmtGameHub?.showHub) window.UmtGameHub.showHub();
    else $("wordokuScreen").classList.remove("active");
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("hubWordokuBtn")?.addEventListener("click", open);
  });

  // Leaving by any other route (the hub's showScreen) drops the body flag.
  const observer = new MutationObserver(() => {
    const screen = $("wordokuScreen");
    if (screen && !screen.classList.contains("active")) document.body.classList.remove("wk-open");
  });
  document.addEventListener("DOMContentLoaded", () => {
    const screen = $("wordokuScreen");
    if (screen) observer.observe(screen, { attributes: true, attributeFilter: ["class"] });
  });

  window.Wordoku = Object.freeze({
    open,
    close,
    // For tests: the puzzle on screen and its known answer.
    debug: () => puzzle && { letters: puzzle.letters, answer: puzzle.answer.slice(), par: puzzle.par, mode, crossed: crossed.slice() }
  });
}());
