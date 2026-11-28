// client/wordsnake.js — Wordsnake, a single-player word puzzle on the game hub.
//
// A square grid of letters. Drag (or tap cell by cell) through letters that
// touch up, down, left or right to draw a snake; a snake that spells a word
// (3+ letters, read from where it starts) locks in with its own color. Tap
// a locked snake to remove it. Solved when every cell is covered. Score is
// the time taken plus hints used (a hint shows where a hidden word starts).
//
// Opened from #hubWordsnakeBtn on the game choice; "back" returns there via
// UmtGameHub.showHub(). Rules and the generator live in
// client/wordsnake-engine.js; the word list is
// public/wordlists/wordsnake-words.txt. Progress is kept in localStorage
// ("wordsnake:v1").

(function () {
  "use strict";

  const Engine = window.WordsnakeEngine;
  const WORDS_URL = "wordlists/wordsnake-words.txt";
  const STORE_KEY = "wordsnake:v1";
  const DAILY_SIZE = 6;
  const SIZES = [5, 6, 7];
  const COLORS = 9; // .ws-c0 .. .ws-c8 in css/wordsnake.css

  let dict = null;
  let dictPromise = null;
  let mode = "daily";   // "daily" | "practice"
  let puzzle = null;    // engine puzzle: { size, letters, words, seed }
  let game = null;      // saved state: { seed, size, snakes:[{cells,color}], hints:[], elapsed, solved }
  let owner = null;     // cell -> snake index
  let draft = null;     // { cells:[], tap:bool }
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

  // ---- Dates ------------------------------------------------------------------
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
    return new Date(Date.UTC(y, m - 1, d, 12))
      .toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  }

  function formatTime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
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

  // ---- Game state ------------------------------------------------------------
  function newState(seed, size) {
    return { seed: String(seed), size, snakes: [], hints: [], elapsed: 0, solved: false };
  }

  function validState(s) {
    return s && typeof s === "object" && typeof s.seed === "string" && SIZES.includes(s.size)
      && Array.isArray(s.snakes) && Array.isArray(s.hints);
  }

  function loadCurrent() {
    stopClock();
    draft = null;
    if (mode === "daily") {
      const date = easternDate();
      store.daily = store.daily && typeof store.daily === "object" ? store.daily : {};
      let s = store.daily[date];
      if (!validState(s) || s.seed !== date || s.size !== DAILY_SIZE) s = newState(date, DAILY_SIZE);
      store.daily[date] = s;
      // Keep only the last week of daily games.
      Object.keys(store.daily).sort().slice(0, -7).forEach(k => { delete store.daily[k]; });
      game = s;
    } else {
      let s = store.practice;
      if (!validState(s)) s = newState(randomSeed(), practiceSize());
      store.practice = s;
      game = s;
    }
    puzzle = Engine.generate(dict, game.seed, game.size, { candidates: 12 });
    // Drop anything saved that no longer fits (e.g. the word list changed).
    const used = new Set();
    game.snakes = game.snakes.filter(sn => {
      if (!sn || !Engine.checkSnake(dict, puzzle.letters, game.size, sn.cells)) return false;
      if (sn.cells.some(x => used.has(x))) return false;
      sn.cells.forEach(x => used.add(x));
      if (!Number.isInteger(sn.color)) sn.color = 0;
      return true;
    });
    game.hints = game.hints.filter(i => Number.isInteger(i) && i >= 0 && i < puzzle.words.length);
    game.elapsed = Number(game.elapsed) || 0;
    rebuildOwner();
    saveStore();
    startClock();
  }

  function practiceSize() {
    return SIZES.includes(store.practiceSize) ? store.practiceSize : 6;
  }

  function randomSeed() {
    return `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  }

  function rebuildOwner() {
    owner = new Array(game.size * game.size).fill(-1);
    game.snakes.forEach((sn, k) => sn.cells.forEach(x => { owner[x] = k; }));
  }

  function coveredCount() {
    return owner.filter(x => x >= 0).length;
  }

  function nextColor() {
    const counts = new Array(COLORS).fill(0);
    game.snakes.forEach(sn => { counts[sn.color % COLORS]++; });
    let best = 0;
    for (let i = 1; i < COLORS; i++) if (counts[i] < counts[best]) best = i;
    // Prefer a color unlike the last snake's, so neighbors differ.
    const last = game.snakes[game.snakes.length - 1];
    if (last && best === last.color) {
      for (let i = 0; i < COLORS; i++) if (i !== last.color && counts[i] === counts[best]) { best = i; break; }
    }
    return best;
  }

  // ---- Clock -------------------------------------------------------------------
  let clockStart = 0;   // performance.now() when the running stretch began
  let clockTimer = 0;

  function clockRunning() { return clockStart > 0; }

  function startClock() {
    if (!game || game.solved || clockRunning()) return;
    if (!isOpen() || document.hidden) return;
    clockStart = performance.now();
    clockTimer = setInterval(renderClock, 500);
  }

  function stopClock() {
    if (!clockRunning()) return;
    game.elapsed += performance.now() - clockStart;
    clockStart = 0;
    clearInterval(clockTimer);
    saveStore();
  }

  function elapsedNow() {
    if (!game) return 0;
    return game.elapsed + (clockRunning() ? performance.now() - clockStart : 0);
  }

  function renderClock() {
    const el = $("wsTime");
    if (el) el.textContent = formatTime(elapsedNow());
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopClock();
    else startClock();
  });
  window.addEventListener("pagehide", () => stopClock());

  // ---- Screen ------------------------------------------------------------------
  const LOGO = '<img class="ws-logo" src="assets/wordsnake/wordsnake-logo.svg" alt="" width="28" height="28">';

  function build() {
    if (built) return;
    built = true;
    const screen = $("wordsnakeScreen");
    screen.innerHTML = `
      <div class="ws-wrap">
        <header class="ws-top">
          <button id="wsBack" class="ws-icon-btn" type="button" aria-label="Back to game choice">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
          </button>
          <h2 class="ws-title">${LOGO}<span>Wordsnake</span></h2>
          <button id="wsHelpBtn" class="ws-icon-btn" type="button" aria-label="How to play">?</button>
        </header>

        <div class="ws-modes" role="group" aria-label="Puzzle">
          <button id="wsModeDaily" class="ws-mode" type="button">Daily</button>
          <button id="wsModePractice" class="ws-mode" type="button">Practice</button>
        </div>

        <div class="ws-bar">
          <span class="ws-chip" title="Time"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9.5 2.5h5"/></svg><span id="wsTime">0:00</span></span>
          <span class="ws-chip" id="wsLeft">36 left</span>
          <button id="wsHint" class="ws-chip ws-chip-btn" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3Z"/></svg><span id="wsHintLabel">Hint</span></button>
        </div>

        <div id="wsPill" class="ws-pill" aria-live="polite">
          <span id="wsPillText" class="ws-pill-text"></span>
          <span class="ws-pill-actions">
            <button id="wsPillOk" class="ws-pill-btn ws-pill-ok" type="button" aria-label="Lock in this word">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
            </button>
            <button id="wsPillX" class="ws-pill-btn" type="button" aria-label="Clear these letters">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </span>
        </div>

        <div class="ws-board-wrap">
          <div id="wsBoard" class="ws-board" aria-label="Wordsnake grid">
            <div id="wsCells" class="ws-layer ws-cells" aria-hidden="true"></div>
            <svg id="wsSvg" class="ws-layer ws-svg" aria-hidden="true"></svg>
            <div id="wsLetters" class="ws-layer ws-letters" role="grid"></div>
          </div>
          <div id="wsLoading" class="ws-loading">Making the puzzle…</div>
        </div>

        <div class="ws-actions">
          <div id="wsSizes" class="ws-sizes" role="group" aria-label="Grid size">
            ${SIZES.map(n => `<button class="ws-size" type="button" data-size="${n}">${n}×${n}</button>`).join("")}
          </div>
          <button id="wsClear" class="ws-btn" type="button">Clear</button>
          <button id="wsNew" class="ws-btn ws-btn-main" type="button">New puzzle</button>
          <button id="wsResult" class="ws-btn ws-btn-main" type="button">Result</button>
        </div>
      </div>

      <div id="wsHelp" class="ws-modal" hidden>
        <div class="ws-card" role="dialog" aria-modal="true" aria-labelledby="wsHelpTitle">
          <h3 id="wsHelpTitle">How to play</h3>
          <ol class="ws-rules">
            <li>Drag through letters that touch <b>up, down, left or right</b> to spell a word of 3 or more letters. No diagonals.</li>
            <li>Words read from where you start. A real word locks in as a colored snake. Tap a snake to take it back.</li>
            <li>Snakes can’t cross. Cover <b>every letter</b> to solve the puzzle. Any set of real words that fills the board counts.</li>
            <li>Stuck? A <b>hint</b> rings where a hidden word starts and dots its second letter. Fewer hints and a faster time is a better score.</li>
          </ol>
          <div class="ws-example">
            <svg viewBox="0 0 4 2" aria-hidden="true">
              <polyline points="0.5,0.5 1.5,0.5 1.5,1.5 0.5,1.5" class="ws-snake ws-c1"/>
              <circle cx="0.5" cy="0.5" r="0.35" class="ws-cap ws-c1"/>
              <polyline points="2.5,1.5 2.5,0.5 3.5,0.5 3.5,1.5" class="ws-snake ws-c3"/>
              <circle cx="2.5" cy="1.5" r="0.35" class="ws-cap ws-c3"/>
              <g class="ws-ex-letters">
                <text x="0.5" y="0.5">S</text><text x="1.5" y="0.5">U</text><text x="2.5" y="0.5">I</text><text x="3.5" y="0.5">S</text>
                <text x="0.5" y="1.5">K</text><text x="1.5" y="1.5">N</text><text x="2.5" y="1.5">D</text><text x="3.5" y="1.5">K</text>
              </g>
            </svg>
            <p class="ws-note"><b>SUNK</b> and <b>DISK</b> cover this little board. The big dot marks where each word starts.</p>
          </div>
          <p class="ws-note">You can also tap letters one by one, then tap the last letter again (or ✓) to lock the word in.</p>
          <button id="wsHelpClose" class="ws-btn ws-btn-main" type="button">Play</button>
        </div>
      </div>

      <div id="wsDone" class="ws-modal" hidden>
        <div class="ws-card ws-done-card" role="dialog" aria-modal="true" aria-labelledby="wsDoneTitle">
          <h3 id="wsDoneTitle">Solved!</h3>
          <p id="wsDoneSub" class="ws-note"></p>
          <div class="ws-done-score">
            <div><span id="wsDoneTime" class="ws-big">0:00</span><span class="ws-small">time</span></div>
            <div><span id="wsDoneHints" class="ws-big">0</span><span class="ws-small">hints</span></div>
          </div>
          <div id="wsDoneWords" class="ws-done-words"></div>
          <p id="wsDoneNote" class="ws-note"></p>
          <div class="ws-done-actions">
            <button id="wsDoneLook" class="ws-btn" type="button">See board</button>
            <button id="wsDoneNew" class="ws-btn ws-btn-main" type="button">New puzzle</button>
          </div>
        </div>
      </div>`;

    const board = $("wsBoard");
    board.addEventListener("pointerdown", onDown);
    board.addEventListener("pointermove", onMove);
    board.addEventListener("pointerup", onUp);
    board.addEventListener("pointercancel", onCancel);
    board.addEventListener("contextmenu", e => e.preventDefault());

    $("wsBack").addEventListener("click", close);
    $("wsHelpBtn").addEventListener("click", openHelp);
    $("wsHelpClose").addEventListener("click", closeHelp);
    $("wsModeDaily").addEventListener("click", () => switchMode("daily"));
    $("wsModePractice").addEventListener("click", () => switchMode("practice"));
    $("wsHint").addEventListener("click", useHint);
    $("wsClear").addEventListener("click", clearAll);
    $("wsNew").addEventListener("click", newPractice);
    $("wsResult").addEventListener("click", showDone);
    $("wsPillOk").addEventListener("click", () => submitDraft());
    $("wsPillX").addEventListener("click", () => { draft = null; render(); });
    $("wsSizes").addEventListener("click", e => {
      const btn = e.target instanceof Element ? e.target.closest(".ws-size") : null;
      if (!btn) return;
      const n = Number(btn.dataset.size);
      if (n === game.size && !game.solved && game.snakes.length) { renderSizes(); return; }
      store.practiceSize = n;
      newPractice();
    });
    $("wsDoneLook").addEventListener("click", hideDone);
    $("wsDoneNew").addEventListener("click", () => {
      hideDone();
      if (mode === "daily") switchMode("practice");
      else newPractice();
    });
    $("wsHelp").addEventListener("click", e => { if (e.target === $("wsHelp")) closeHelp(); });
    $("wsDone").addEventListener("click", e => { if (e.target === $("wsDone")) hideDone(); });
    document.addEventListener("keydown", e => {
      if (!isOpen()) return;
      if (e.key === "Escape") {
        if (!$("wsHelp").hidden) closeHelp();
        else if (!$("wsDone").hidden) hideDone();
        else if (draft) { draft = null; render(); }
      } else if (e.key === "Enter" && draft) submitDraft();
    });
  }

  function buildBoard() {
    const n = game.size;
    const cells = $("wsCells");
    const letters = $("wsLetters");
    const board = $("wsBoard");
    board.style.setProperty("--ws-n", String(n));
    board.dataset.size = String(n);
    cells.innerHTML = "";
    letters.innerHTML = "";
    for (let i = 0; i < n * n; i++) {
      const c = document.createElement("div");
      c.className = "ws-cell";
      cells.appendChild(c);
      const l = document.createElement("div");
      l.className = "ws-letter";
      l.setAttribute("role", "gridcell");
      l.dataset.cell = String(i);
      l.textContent = puzzle.letters[i];
      letters.appendChild(l);
    }
    $("wsSvg").setAttribute("viewBox", `0 0 ${n} ${n}`);
    board.dataset.built = `${game.seed}:${n}`;
  }

  // ---- Rendering ---------------------------------------------------------------
  function center(cell) {
    const n = game.size;
    return [(cell % n) + 0.5, Math.floor(cell / n) + 0.5];
  }

  function snakeSvg(cells, cls) {
    const pts = cells.map(center);
    const [sx, sy] = pts[0];
    const line = pts.length > 1
      ? `<polyline class="ws-snake ${cls}" points="${pts.map(p => p.join(",")).join(" ")}"/>`
      : "";
    return `${line}<circle class="ws-cap ${cls}" cx="${sx}" cy="${sy}" r="0.35"/>`;
  }

  function render(animateSolve) {
    if (!puzzle) return;
    const board = $("wsBoard");
    if (board.dataset.built !== `${game.seed}:${game.size}`) buildBoard();
    const n = game.size;

    // Snakes, hints, then the draft on top.
    let svg = "";
    game.snakes.forEach((sn, k) => {
      svg += `<g class="ws-snake-g" data-snake="${k}">${snakeSvg(sn.cells, `ws-c${sn.color % COLORS}`)}</g>`;
    });
    const drawn = new Set(game.snakes.map(sn => sn.cells.join(",")));
    game.hints.forEach(i => {
      const w = puzzle.words[i];
      if (drawn.has(w.cells.join(","))) return; // found: the hint has done its job
      const [ax, ay] = center(w.cells[0]);
      const [bx, by] = center(w.cells[1]);
      svg += `<g class="ws-hint"><line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}"/>`
        + `<circle class="ws-hint-ring" cx="${ax}" cy="${ay}" r="0.4"/>`
        + `<circle class="ws-hint-dot" cx="${bx}" cy="${by}" r="0.09"/></g>`;
    });
    if (draft && draft.cells.length) {
      const valid = draftIsWord();
      svg += `<g class="ws-draft${valid ? " is-word" : ""}" id="wsDraftG">${snakeSvg(draft.cells, `ws-c${nextColor()}`)}</g>`;
    }
    $("wsSvg").innerHTML = svg;

    const inDraft = new Set(draft ? draft.cells : []);
    const letterEls = $("wsLetters").children;
    for (let i = 0; i < n * n; i++) {
      const el = letterEls[i];
      el.classList.toggle("is-covered", owner[i] >= 0);
      el.classList.toggle("is-draft", inDraft.has(i));
    }

    // Bar.
    const left = n * n - coveredCount();
    $("wsLeft").textContent = game.solved ? "All covered" : `${left} left`;
    const hintsLeft = availableHint() >= 0;
    $("wsHint").disabled = game.solved || !hintsLeft;
    $("wsHintLabel").textContent = game.hints.length ? `Hint · ${game.hints.length}` : "Hint";
    renderClock();

    // Pill.
    const pill = $("wsPill");
    const text = $("wsPillText");
    pill.classList.remove("is-word", "is-tap", "is-idle", "is-solved");
    if (draft && draft.cells.length) {
      pill.classList.remove("is-shaking");
      text.textContent = Engine.spell(puzzle.letters, draft.cells);
      if (draftIsWord()) pill.classList.add("is-word");
      if (draft.tap) pill.classList.add("is-tap");
      $("wsPillOk").disabled = draft.cells.length < Engine.MIN_LEN;
    } else if (game.solved) {
      pill.classList.add("is-idle", "is-solved");
      text.textContent = `Solved in ${formatTime(game.elapsed)}${game.hints.length ? ` · ${plural(game.hints.length, "hint")}` : ""}`;
    } else {
      pill.classList.add("is-idle");
      text.textContent = game.snakes.length ? `${plural(game.snakes.length, "word")} so far` : "Drag through letters to spell a word";
    }

    // Modes and actions.
    $("wsModeDaily").classList.toggle("is-on", mode === "daily");
    $("wsModePractice").classList.toggle("is-on", mode === "practice");
    $("wsModeDaily").setAttribute("aria-pressed", String(mode === "daily"));
    $("wsModePractice").setAttribute("aria-pressed", String(mode === "practice"));
    $("wsSizes").hidden = mode !== "practice";
    $("wsNew").hidden = mode !== "practice";
    $("wsClear").hidden = game.solved || !game.snakes.length;
    $("wsResult").hidden = !(game.solved && mode === "daily");
    renderSizes();

    board.classList.toggle("is-solved", game.solved);
    if (animateSolve) {
      board.classList.remove("is-celebrating");
      void board.offsetWidth;
      board.classList.add("is-celebrating");
    }
  }

  function renderSizes() {
    document.querySelectorAll("#wsSizes .ws-size").forEach(btn => {
      const on = Number(btn.dataset.size) === game.size;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", String(on));
    });
  }

  function plural(k, word) { return `${k} ${word}${k === 1 ? "" : "s"}`; }

  function draftIsWord() {
    return !!draft && draft.cells.length >= Engine.MIN_LEN
      && dict.set.has(Engine.spell(puzzle.letters, draft.cells));
  }

  // ---- Pointer input -------------------------------------------------------------
  let pointer = null; // { id, moved, startCell, removeSnake, tapEnd }

  function cellAt(event, strict) {
    const rect = $("wsLetters").getBoundingClientRect();
    const n = game.size;
    const fx = (event.clientX - rect.left) / rect.width * n;
    const fy = (event.clientY - rect.top) / rect.height * n;
    if (fx < 0 || fy < 0 || fx >= n || fy >= n) return -1;
    const c = Math.floor(fx), r = Math.floor(fy);
    if (strict) {
      // Only count a new cell once the finger is well inside it, so the
      // corners between cells don't jitter.
      const dx = fx - c - 0.5, dy = fy - r - 0.5;
      if (dx * dx + dy * dy > 0.42 * 0.42) return -1;
    }
    return r * n + c;
  }

  function onDown(event) {
    if (!puzzle || game.solved || pointer) return;
    if (event.button !== undefined && event.button !== 0) return;
    const cell = cellAt(event, false);
    if (cell < 0) return;
    event.preventDefault();
    try { $("wsBoard").setPointerCapture(event.pointerId); } catch (_) { /* fine */ }
    pointer = { id: event.pointerId, moved: false, startCell: cell, removeSnake: -1, tapEnd: false };

    if (owner[cell] >= 0) {
      pointer.removeSnake = owner[cell];
      return;
    }
    if (draft && draft.tap && draft.cells.length) {
      const cells = draft.cells;
      const last = cells[cells.length - 1];
      const at = cells.indexOf(cell);
      if (cell === last) pointer.tapEnd = true;
      else if (at >= 0) cells.length = at + 1;
      else if (Engine.adjacent(last, cell, game.size)) cells.push(cell);
      else draft = { cells: [cell], tap: true };
    } else {
      draft = { cells: [cell], tap: true };
    }
    render();
  }

  function onMove(event) {
    if (!pointer || pointer.id !== event.pointerId || !draft || pointer.removeSnake >= 0) return;
    event.preventDefault();
    const target = cellAt(event, true);
    if (target < 0) return;
    if (extendTo(target)) {
      pointer.moved = true;
      render();
    }
  }

  // Walk the draft toward the target cell one step at a time, backing up
  // over its own cells and stopping at anything in the way.
  function extendTo(target) {
    const n = game.size;
    const cells = draft.cells;
    let changed = false;
    const at = cells.indexOf(target);
    if (at >= 0) {
      if (at === cells.length - 1) return false;
      cells.length = at + 1;
      return true;
    }
    for (let guard = 0; guard < 2 * n; guard++) {
      const last = cells[cells.length - 1];
      if (last === target) break;
      const lr = Math.floor(last / n), lc = last % n;
      const tr = Math.floor(target / n), tc = target % n;
      const steps = [];
      if (tr !== lr) steps.push(last + (tr > lr ? n : -n));
      if (tc !== lc) steps.push(last + (tc > lc ? 1 : -1));
      // Take the longer way first, unless it's blocked.
      if (steps.length === 2 && Math.abs(tc - lc) > Math.abs(tr - lr)) steps.reverse();
      const step = steps.find(x => owner[x] < 0 && !cells.includes(x));
      if (step === undefined) break;
      cells.push(step);
      changed = true;
    }
    return changed;
  }

  function onUp(event) {
    if (!pointer || pointer.id !== event.pointerId) return;
    const p = pointer;
    pointer = null;
    if (p.removeSnake >= 0) {
      if (cellAt(event, false) === p.startCell) removeSnake(p.removeSnake);
      return;
    }
    if (!draft) return;
    if (p.moved) {
      submitDraft();
    } else if (p.tapEnd) {
      submitDraft();
    } else {
      draft.tap = true;
      render();
    }
  }

  function onCancel(event) {
    if (!pointer || pointer.id !== event.pointerId) return;
    pointer = null;
    if (draft && draft.cells.length > 1 && !draft.tap) draft = null;
    render();
  }

  // ---- Moves -------------------------------------------------------------------
  function submitDraft() {
    if (!draft || !puzzle || game.solved) return false;
    const cells = draft.cells.slice();
    if (cells.length === 1) {
      // A single cell from a drag that came back to where it began: keep it
      // as a tap start.
      draft.tap = true;
      render();
      return false;
    }
    if (!Engine.checkSnake(dict, puzzle.letters, game.size, cells) || cells.some(x => owner[x] >= 0)) {
      reject();
      return false;
    }
    game.snakes.push({ cells, color: nextColor() });
    draft = null;
    rebuildOwner();
    const solvedNow = coveredCount() === game.size * game.size;
    if (solvedNow) finish();
    saveStore();
    render(solvedNow);
    if (solvedNow) setTimeout(showDone, 900);
    return true;
  }

  function reject() {
    const word = Engine.spell(puzzle.letters, draft.cells);
    const board = $("wsBoard");
    const pill = $("wsPill");
    $("wsPillText").textContent = draft.cells.length < Engine.MIN_LEN ? "Too short" : `${word}? Not a word`;
    pill.classList.remove("is-word", "is-idle", "is-tap");
    [board, pill].forEach(el => { el.classList.remove("is-shaking"); void el.offsetWidth; el.classList.add("is-shaking"); });
    const g = $("wsDraftG");
    if (g) g.classList.add("is-bad");
    draft = null;
    setTimeout(() => {
      board.classList.remove("is-shaking");
      pill.classList.remove("is-shaking");
      if (!draft) render();
    }, 450);
  }

  function removeSnake(k) {
    if (game.solved || !game.snakes[k]) return;
    game.snakes.splice(k, 1);
    rebuildOwner();
    saveStore();
    render();
  }

  function clearAll() {
    if (game.solved) return;
    game.snakes = [];
    draft = null;
    rebuildOwner();
    saveStore();
    render();
  }

  function finish() {
    stopClock();
    game.solved = true;
    game.solvedWords = game.snakes.map(sn => Engine.spell(puzzle.letters, sn.cells));
    store.stats = store.stats && typeof store.stats === "object" ? store.stats : {};
    const key = mode === "daily" ? "daily" : `p${game.size}`;
    const stat = store.stats[key] || { solved: 0, best: null };
    stat.solved++;
    const prevBest = stat.best;
    if (!game.hints.length && (stat.best == null || game.elapsed < stat.best)) stat.best = Math.round(game.elapsed);
    store.stats[key] = stat;
    game.newBest = !game.hints.length && stat.best === Math.round(game.elapsed) && prevBest !== stat.best;
  }

  // A hint: the first answer word the player hasn't drawn or been shown yet,
  // preferring one whose start is still free.
  function availableHint() {
    if (!puzzle || !game) return -1;
    const drawn = new Set(game.snakes.map(sn => sn.cells.join(",")));
    let best = -1, bestCovered = Infinity;
    puzzle.words.forEach((w, i) => {
      if (game.hints.includes(i) || drawn.has(w.cells.join(","))) return;
      const covered = w.cells.filter(x => owner[x] >= 0).length + (owner[w.cells[0]] >= 0 ? 10 : 0);
      if (covered < bestCovered) { best = i; bestCovered = covered; }
    });
    return best;
  }

  function useHint() {
    if (game.solved) return;
    const i = availableHint();
    if (i < 0) return;
    game.hints.push(i);
    saveStore();
    render();
  }

  // ---- Modes ---------------------------------------------------------------------
  function switchMode(next) {
    if (next === mode && game) return;
    stopClock();
    mode = next;
    store.mode = mode;
    hideDone();
    loadCurrent();
    render();
  }

  function newPractice() {
    if (mode !== "practice") { switchMode("practice"); return; }
    stopClock();
    store.practice = newState(randomSeed(), practiceSize());
    hideDone();
    loadCurrent();
    render();
  }

  // ---- Dialogs ---------------------------------------------------------------------
  function showDone() {
    if (!game || !game.solved || !isOpen()) return;
    $("wsDoneTime").textContent = formatTime(game.elapsed);
    $("wsDoneHints").textContent = String(game.hints.length);
    $("wsDoneSub").textContent = mode === "daily"
      ? `Daily puzzle · ${prettyDate(game.seed)}`
      : `Practice · ${game.size}×${game.size}`;
    const answer = new Set(puzzle.words.map(w => w.cells.join(",")));
    const own = game.snakes.filter(sn => !answer.has(sn.cells.join(","))).length;
    $("wsDoneWords").innerHTML = game.snakes.map(sn =>
      `<span class="ws-word ws-bg${sn.color % COLORS}">${Engine.spell(puzzle.letters, sn.cells)}</span>`).join("");
    const notes = [];
    if (game.newBest) notes.push("New best time without hints!");
    if (own) notes.push(`${plural(own, "word")} differed from ours. Still counts.`);
    if (mode === "daily") notes.push("A new daily puzzle comes at midnight Eastern.");
    $("wsDoneNote").textContent = notes.join(" ");
    $("wsDoneNew").textContent = mode === "daily" ? "Practice" : "New puzzle";
    $("wsDone").hidden = false;
    $("wsDoneNew").focus({ preventScroll: true });
  }

  function hideDone() {
    const done = $("wsDone");
    if (done) done.hidden = true;
  }

  function openHelp() {
    $("wsHelp").hidden = false;
    $("wsHelpClose").focus({ preventScroll: true });
  }

  function closeHelp() {
    $("wsHelp").hidden = true;
    if (!store.seenHelp) { store.seenHelp = true; saveStore(); }
  }

  // ---- Open / close ----------------------------------------------------------------
  function isOpen() {
    const s = $("wordsnakeScreen");
    return !!s && s.classList.contains("active");
  }

  function open() {
    build();
    if (window.showScreen) window.showScreen("wordsnakeScreen");
    else $("wordsnakeScreen").classList.add("active");
    document.body.classList.add("menu-mode", "ws-open");
    $("wsLoading").hidden = !!dict;
    return loadDict().then(() => {
      $("wsLoading").hidden = true;
      mode = store.mode === "practice" ? "practice" : "daily";
      // Today's daily may have rolled over since the last visit.
      loadCurrent();
      render();
      if (!store.seenHelp) openHelp();
    }).catch(() => {
      $("wsLoading").textContent = "Couldn’t load the word list. Check your connection and try again.";
    });
  }

  function close() {
    stopClock();
    document.body.classList.remove("ws-open");
    $("wsHelp").hidden = true;
    hideDone();
    if (window.UmtGameHub?.showHub) window.UmtGameHub.showHub();
    else $("wordsnakeScreen").classList.remove("active");
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("hubWordsnakeBtn")?.addEventListener("click", open);
    const screen = $("wordsnakeScreen");
    // Leaving by any other route (the hub's showScreen) stops the clock.
    if (screen) {
      new MutationObserver(() => {
        if (!screen.classList.contains("active")) {
          document.body.classList.remove("ws-open");
          if (game) stopClock();
        }
      }).observe(screen, { attributes: true, attributeFilter: ["class"] });
    }
  });

  window.Wordsnake = Object.freeze({
    open,
    close,
    // For tests: the puzzle on screen, its known answer and the player's state.
    debug: () => puzzle && {
      size: game.size, letters: puzzle.letters, mode, seed: game.seed,
      answer: puzzle.words.map(w => ({ word: w.word, cells: w.cells.slice() })),
      snakes: game.snakes.map(sn => sn.cells.slice()),
      hints: game.hints.slice(), solved: game.solved, elapsed: elapsedNow()
    }
  });
}());
