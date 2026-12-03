// public/cuddle/cuddle-ui.js
// Card-only renderer and menu integration for Cuddle. No keyboard handlers are registered.
(function () {
  "use strict";

  // Same two lists (and same source) the main game uses: guesses is the
  // broad dictionary a submitted word is checked against, secrets is the
  // curated pool the actual secret is drawn from. See helpers.js's own
  // fetches of these same endpoints into window.ALLOWED_GUESSES/SECRETS --
  // fetched independently here rather than reused, so Cuddle doesn't
  // depend on load order with the rest of the page.
  const GUESSES_URL = "/api/allowed-guesses";
  const SECRETS_URL = "/api/allowed-secrets";
  const ROOT_ID = "cuddleRoot";
  const VOWEL_ORDER = Object.freeze(["A", "E", "I", "O", "U"]);
  const VOWEL_SET = new Set(VOWEL_ORDER);
  const CARD_STATUS_ORDER = Object.freeze({ green: 0, yellow: 1, unused: 2, red: 3 });
  let root = null;
  let wordLists = null;
  let game = null;
  let landing = true;
  let rulesOpen = false;
  let detailsOpen = false;
  let actionMode = "play";
  let selectedCards = new Set();
  let uiMessage = "";
  // Set when New run was tried with no Cuddle Coin left.
  let newRunCoinNote = false;
  // The quest reward screen opens with a short "Quest complete" stamp the
  // first time it shows for a given quest; re-renders of the same screen
  // (a refresh, Double Pick's second choice) open straight onto the cards.
  let questStampKey = "";
  let questStampUntil = 0;
  const QUEST_STAMP_MS = 950;
  let loadingPromise = null;
  const RECONNECT_GRACE_MS = 30000;
  const RECONNECT_RETRY_MS = 3000;

  // Joker Lens (cuddle-skill-tree.js): the letter the draft's Joker
  // would become, once the word is finished and some letter works.
  function jokerLensLetter(game) {
    const tree = window.CuddleSkillTree;
    const node = tree && typeof tree.findNode === "function" ? tree.findNode("jokerLens") : null;
    if (!node || !(tree.level(game, node) > 0) || typeof game.jokerPreview !== "function") return null;
    const preview = game.jokerPreview();
    return preview ? preview.letter : null;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  // Wraps a "$5"/"+$5"/"-$1" dollar figure inside already-escaped reward
  // text in a gold span, so a reward's payoff reads at a glance instead of
  // blending into the surrounding description. Call AFTER escapeHtml (the
  // "$" it looks for survives escaping unchanged).
  // Money in gold, and points won ("+20 points") in green.
  function goldenMoney(escapedHtml) {
    return String(escapedHtml ?? "").replace(
      /[+-]?\$\d[\d,]*/g,
      match => `<span class="cuddle-money-figure">${match}</span>`
    ).replace(
      /\+\d[\d,]* points?/g,
      match => `<span class="cuddle-points-figure">${match}</span>`
    );
  }

  // A button on reward screens that opens your badges (cuddle-progression.js).
  function badgesButton() {
    const progression = window.CuddleProgression;
    if (!progression || typeof progression.openTree !== "function") return "";
    const count = typeof progression.badgeList === "function" ? progression.badgeList(game).length : 0;
    return `<button type="button" class="cuddle-btn cuddle-btn-ghost cuddle-upgrade-badges" data-action="open-badges">Your badges${count ? ` (${count})` : ""}</button>`;
  }

  // Small star badge on a reward/upgrade card still in the picker, shown
  // only when taking THIS option would complete a synergy the player has
  // already half-earned. Two registries can answer: the engine's own pairs
  // and the reward pairs in cuddle-rebalance-v5.js.
  // Offer keys can wrap the reward id ("legendary:cullRare",
  // "removeLetter:FB"), so the bare id is asked about as well.
  function synergyIdsFor(optionId) {
    const raw = String(optionId || "");
    const bare = raw.replace(/^legendary:/, "").replace(/:.*$/, "");
    return bare && bare !== raw ? [raw, bare] : [raw];
  }

  function pendingSynergyFor(optionId) {
    if (!game || !optionId) return null;
    const sources = [
      window.CuddleSynergies?.preview,
      window.CuddleEngine?.rewardInteractionSynergy,
      window.CuddleRebalanceV5?.rewardInteractionSynergy
    ];
    for (const id of synergyIdsFor(optionId)) {
      for (const lookup of sources) {
        if (typeof lookup !== "function") continue;
        try {
          const found = lookup(game, id);
          if (found) return found;
        } catch (error) {
          // A registry that can't answer just doesn't contribute a badge.
        }
      }
    }
    return null;
  }

  // A card that would complete a combo glows and carries a small star in
  // its top-right corner; tapping the star (not the card) opens a note
  // naming the combo, the earlier pick it pairs with and what it adds.
  function interactionBonusBadge(optionId, inline = false) {
    const synergy = pendingSynergyFor(optionId);
    if (!synergy) return "";
    // The boss card shows its reward's details from the reward icon, so it
    // keeps the small "Bonus" flag in its row of traits.
    if (inline) {
      return `<span class="umt-interaction-badge" title="${escapeHtml(synergy.title)}: ${escapeHtml(synergy.description)}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 1.5l3.22 6.53 7.21 1.05-5.22 5.09 1.23 7.18L12 17.9l-6.44 3.45 1.23-7.18-5.22-5.09 7.21-1.05z"/></svg>
      Bonus
    </span>`;
    }
    // One short line under the description: the combo, its partner and
    // what it adds. Plain text, nothing to tap, so a tap on it is a tap on
    // the card.
    const partner = synergy.partner ? ` + ${escapeHtml(synergy.partner)}` : "";
    const effect = synergy.effect || synergy.description || "";
    return `<span class="umt-combo-line" title="${escapeHtml(synergy.title)}">`
      + `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 1.5l3.22 6.53 7.21 1.05-5.22 5.09 1.23 7.18L12 17.9l-6.44 3.45 1.23-7.18-5.22-5.09 7.21-1.05z"/></svg>`
      + `<span><b>Combo${partner}:</b> ${goldenMoney(escapeHtml(effect))}</span></span>`;
  }

  function interactionBonusDetail(optionId, inline = false) {
    const synergy = pendingSynergyFor(optionId);
    if (!synergy) return "";
    const pairing = synergy.partner ? ` <em>with ${escapeHtml(synergy.partner)}</em>` : "";
    const effect = synergy.effect || synergy.description || "";
    if (inline) {
      return `<span class="umt-combo-detail"><b>${escapeHtml(synergy.icon || "✨")} ${escapeHtml(synergy.title)}</b>${pairing}`
        + `<span>${goldenMoney(escapeHtml(effect))}</span></span>`;
    }
    // Cards spell the combo out on their own line (interactionBonusBadge).
    return "";
  }

  // The star toggles its note without choosing the card it sits on.
  function toggleComboInfo(event) {
    const star = event.target.closest && event.target.closest("[data-combo-info]");
    if (!star) return false;
    if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    const card = star.closest(".cuddle-choice");
    const pop = card && card.querySelector(".umt-combo-pop");
    if (!pop) return true;
    const opening = pop.hidden;
    document.querySelectorAll(".umt-combo-pop").forEach(other => { other.hidden = true; });
    document.querySelectorAll("[data-combo-info]").forEach(other => other.setAttribute("aria-expanded", "false"));
    pop.hidden = !opening;
    star.setAttribute("aria-expanded", opening ? "true" : "false");
    return true;
  }
  document.addEventListener("click", toggleComboInfo, true);
  document.addEventListener("keydown", toggleComboInfo, true);

  function showScreen(id) {
    if (typeof window.showScreen === "function") {
      window.showScreen(id);
      return;
    }
    document.querySelectorAll(".screen").forEach(screen => {
      screen.classList.toggle("active", screen.id === id);
    });
  }

  async function loadWords() {
    if (wordLists) return wordLists;
    if (loadingPromise) return loadingPromise;
    loadingPromise = Promise.all([
      fetch(GUESSES_URL, { cache: "no-cache" }),
      fetch(SECRETS_URL, { cache: "no-cache" })
    ])
      .then(async ([guessesResponse, secretsResponse]) => {
        if (!guessesResponse.ok) throw new Error(`Could not load Cuddle guesses (${guessesResponse.status}).`);
        if (!secretsResponse.ok) throw new Error(`Could not load Cuddle secrets (${secretsResponse.status}).`);
        const [guessesRaw, secretsRaw] = await Promise.all([guessesResponse.json(), secretsResponse.json()]);
        const guesses = window.CuddleEngine.normalizeWords(guessesRaw);
        const secrets = window.CuddleEngine.normalizeWords(secretsRaw);
        if (secrets.length < 12) throw new Error("The secret list contains fewer than 12 usable words.");
        if (!guesses.length) throw new Error("The guess list is empty.");
        wordLists = { guesses, secrets };
        return wordLists;
      })
      .finally(() => { loadingPromise = null; });
    return loadingPromise;
  }

  // A dropped connection while fetching the secret list used to dump the
  // player straight to a dead-end error screen with no way back in except
  // leaving and reopening Cuddle by hand. Retry quietly for up to 30s
  // (RECONNECT_GRACE_MS) before giving up -- the saved run itself is
  // already safe in localStorage, only the word list needs the network.
  async function loadWordsWithRetry(onRetrying) {
    const deadline = Date.now() + RECONNECT_GRACE_MS;
    for (;;) {
      try {
        return await loadWords();
      } catch (error) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw error;
        onRetrying(Math.ceil(remainingMs / 1000));
        await new Promise(resolve => setTimeout(resolve, Math.min(RECONNECT_RETRY_MS, remainingMs)));
      }
    }
  }

  // -- Resume after closing the site ----------------------------------
  // Closing or reloading the page used to always drop the player back on
  // the main menu, even seconds later, although the run itself is saved.
  // While the Cuddle screen is showing, the moment the page is hidden
  // (tab closed, app switched, reload) is remembered; loading the site
  // again within the grace window reopens Cuddle where it was -- inside the
  // run, or on Cuddle's own title page if that's where the player was.
  // The window matches how long the multiplayer server holds a
  // disconnected player's seat (cleanupDisconnectedPlayers(io, 60_000) in
  // server/index.js).
  const RESUME_KEY = "umtCuddleResume";
  const RESUME_GRACE_MS = 60 * 1000;
  // Set while a resume is still loading, so hiding the page again in that
  // moment remembers the run it was heading back into, not the loader.
  let resumingInto = null;

  function cuddleScreenActive() {
    return Boolean(document.getElementById("cuddleScreen")?.classList.contains("active"));
  }

  function rememberCuddleSession() {
    try {
      if (cuddleScreenActive()) {
        const view = resumingInto || (landing ? "landing" : "run");
        localStorage.setItem(RESUME_KEY, JSON.stringify({ at: Date.now(), view }));
      } else {
        localStorage.removeItem(RESUME_KEY);
      }
    } catch (_error) {
      // Private mode / blocked storage: the site just opens on the menu.
    }
  }

  function forgetCuddleSession() {
    try {
      localStorage.removeItem(RESUME_KEY);
    } catch (_error) {
      // Nothing stored to forget.
    }
  }

  function resumeCuddleIfRecent() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(RESUME_KEY) || "null");
      localStorage.removeItem(RESUME_KEY);
    } catch (_error) {
      saved = null;
    }
    if (!saved || !Number.isFinite(Number(saved.at))) return;
    if (Date.now() - Number(saved.at) > RESUME_GRACE_MS) return;
    // A link that opens something specific (a room invite, a join code)
    // wins over resuming.
    if (/[?&#](room|roomId|join|invite|code)=/i.test(window.location.search + window.location.hash)) return;
    openCuddle({ resume: saved.view === "run" });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") rememberCuddleSession();
  });
  window.addEventListener("pagehide", rememberCuddleSession);
  // After client.js's own DOMContentLoaded handler has put up the main
  // menu, so resuming is the last word on which screen shows.
  window.addEventListener("load", () => setTimeout(resumeCuddleIfRecent, 0), { once: true });

  // -- Stay in Cuddle through a dropped connection ------------------------
  // The multiplayer reconnect runs even while Cuddle is open: with an old
  // room id still stored it tries to rejoin, fails, and puts up the main
  // menu -- throwing the player out of their run after a connection blip
  // or an app switch. Within RETURN_GRACE_MS of Cuddle last being on
  // screen, any switch to the main menu that the player didn't ask for
  // (Cuddle's own Back button) brings Cuddle straight back.
  const RETURN_GRACE_MS = 30 * 1000;
  let cuddleSeenAt = 0;
  let cuddleSeenView = "landing";
  let leftCuddleOnPurpose = false;

  function noteCuddleSeen() {
    if (!cuddleScreenActive()) return;
    cuddleSeenAt = Date.now();
    cuddleSeenView = resumingInto || (landing ? "landing" : "run");
  }

  function returnToCuddleIfDropped() {
    if (leftCuddleOnPurpose || !cuddleSeenAt) return;
    if (Date.now() - cuddleSeenAt > RETURN_GRACE_MS) return;
    if (cuddleScreenActive()) return;
    const onMenu = ["startupScreen", "gameHubScreen"]
      .some(id => document.getElementById(id)?.classList.contains("active"));
    if (!onMenu) return;
    openCuddle({ resume: cuddleSeenView === "run" });
  }

  if (window.CuddlePulse) window.CuddlePulse.on(noteCuddleSeen, 5000);
  else setInterval(noteCuddleSeen, 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") noteCuddleSeen();
    else setTimeout(returnToCuddleIfDropped, 0);
  });

  function guardMainMenu() {
    const original = window.showScreen;
    if (typeof original !== "function" || original.__umtCuddleGuard) return;
    const guarded = function showScreenGuardingCuddle(id) {
      if (cuddleScreenActive() && id !== "cuddleScreen") noteCuddleSeen();
      const result = original.apply(this, arguments);
      // Straight away, before the menu is ever painted.
      if (id === "startupScreen" || id === "gameHubScreen") returnToCuddleIfDropped();
      return result;
    };
    guarded.__umtCuddleGuard = true;
    window.showScreen = guarded;
  }
  if (document.readyState === "complete") guardMainMenu();
  else window.addEventListener("load", guardMainMenu, { once: true });

  async function openCuddle(options) {
    // Also bound directly as a click handler, where the first argument is
    // the click event -- only an explicit { resume: true } resumes.
    const resume = Boolean(options && options.resume === true);
    resumingInto = resume ? "run" : null;
    leftCuddleOnPurpose = false;
    showScreen("cuddleScreen");
    root = document.getElementById(ROOT_ID);
    if (!root) return;
    root.innerHTML = renderLoading();
    try {
      const loadedWords = await loadWordsWithRetry(secondsLeft => {
        if (root) root.innerHTML = renderReconnecting(secondsLeft);
      });
      game = window.CuddleEngine.CuddleGame.load(loadedWords);
      // Resuming a run that was in progress goes straight back into it,
      // exactly as the landing page's Continue button would.
      landing = !(resume && game?.state && !["lost", "won"].includes(game.state.status));
      resumingInto = null;
      detailsOpen = false;
      actionMode = "play";
      selectedCards = new Set();
      uiMessage = "";
      render();
    } catch (error) {
      resumingInto = null;
      root.innerHTML = renderFatal(error?.message || "Cuddle could not start.");
    }
  }

  function renderLoading() {
    return `
      <div class="cuddle-loading-card" role="status">
        <div class="cuddle-logo is-art" aria-hidden="true"><img class="cuddle-logo-img" src="cuddle/icons/cuddle-logo.svg" alt="" width="88" height="88"></div>
        <h2>Opening Cuddle…</h2>
        <p>Shuffling the letter deck.</p>
      </div>`;
  }

  function renderReconnecting(secondsLeft) {
    return `
      <div class="cuddle-loading-card" role="status">
        <div class="cuddle-logo is-art" aria-hidden="true"><img class="cuddle-logo-img" src="cuddle/icons/cuddle-logo.svg" alt="" width="88" height="88"></div>
        <h2>Reconnecting…</h2>
        <p>Connection dropped while opening Cuddle. Your saved run is safe — retrying for ${secondsLeft}s.</p>
      </div>`;
  }

  function renderFatal(message) {
    return `
      <div class="cuddle-loading-card cuddle-fatal" role="alert">
        <div class="cuddle-logo" aria-hidden="true">!</div>
        <h2>Cuddle could not load</h2>
        <p>${escapeHtml(message)}</p>
        <button class="cuddle-btn cuddle-btn-primary" data-action="retry-load">Try again</button>
        <button class="cuddle-btn" data-action="back">Back to menu</button>
      </div>`;
  }

  function currentState() {
    return game?.state || null;
  }

  // Rounds the player is scored on. Boss rounds sit between them and are
  // pass/fail, so they are never part of this count.
  function scoringRounds() {
    return window.CuddleEngine.THRESHOLDS.length;
  }

  let keepRowFrame = 0;
  function render() {
    if (!root) return;
    // In place where it can (cuddle-morph.js): only what changed is touched.
    const html = landing || !game?.state ? renderLanding() : renderRun();
    const screen = landing || !game?.state ? "landing" : "run";
    if (window.CuddleMorph) window.CuddleMorph.update(root, html, screen);
    else root.innerHTML = html;
    syncQuickModeTimer();
    syncPageScrollLock();
    // Measured on the next frame, with the browser's own layout, rather
    // than forcing a layout of the freshly rebuilt screen right here.
    if (!keepRowFrame) keepRowFrame = requestAnimationFrame(() => { keepRowFrame = 0; keepCurrentRowVisible(); });
    // The bolt-on modules patch their panels in on the next frame, which can
    // shrink the board after the first pass; watch for that and re-align.
    watchScrollerResize();
  }

  // cuddle.css's compact layout locks #cuddleScreen to overflow:hidden
  // whenever .cuddle-play-area is on screen (:has(.cuddle-play-area)), and
  // unlocks it again the moment a guess ends the round and swaps in the
  // upgrade/round-end overlay's markup instead -- back and forth, many times
  // a round, entirely inside this one screen (showScreen() is never called
  // again after Cuddle first opens). client/helpers.js's resetPageScroll()
  // documents exactly this failure mode for the setter/guesser screens: a
  // browser that keeps its scroll offset when overflow flips to hidden
  // leaves the page shifted with no way to scroll back -- Chromium clamps it
  // itself, iOS Safari does not, which reads as the game being stuck until a
  // reload. showScreen() already calls resetPageScroll() once, on the way
  // into Cuddle; this covers every later lock/unlock inside it.
  let playAreaWasLocked = false;
  function syncPageScrollLock() {
    const isLocked = Boolean(root?.querySelector(".cuddle-play-area"));
    if (isLocked === playAreaWasLocked) return;
    playAreaWasLocked = isLocked;
    if (typeof window.resetPageScroll === "function") window.resetPageScroll();
  }

  // On short screens the board scrolls inside its own box so the quest, the
  // hand and Submit all stay put (see the compact layout in cuddle.css).
  // Because render() rebuilds the whole subtree, that box comes back scrolled
  // to the top, which would hide the row the player is actually typing into
  // once a few guesses are down. Nudge it back into view -- only when there is
  // a real scroller, so the desktop layout is untouched.
  // The player's own scrolling wins: while a finger is on the screen, or
  // once they have scrolled the board themselves, a re-render or a resize
  // leaves it where they put it (it used to snap back to the current row
  // mid-swipe, which felt like the touch hadn't registered). Placing a
  // letter, removing one or submitting a guess brings the row back.
  let touching = false;
  let userScrolled = false;
  let lastRowKey = "";
  let lastScroller = null;
  document.addEventListener("touchstart", (event) => {
    touching = true;
    if (event.target instanceof Element && event.target.closest("#cuddleRoot .cuddle-left-column, #cuddleRoot .cuddle-board")) userScrolled = true;
  }, { capture: true, passive: true });
  const untouch = () => { touching = false; };
  document.addEventListener("touchend", untouch, { capture: true, passive: true });
  document.addEventListener("touchcancel", untouch, { capture: true, passive: true });
  document.addEventListener("wheel", (event) => {
    if (event.target instanceof Element && event.target.closest("#cuddleRoot .cuddle-left-column, #cuddleRoot .cuddle-board")) userScrolled = true;
  }, { capture: true, passive: true });

  function rowKey() {
    const state = game?.state;
    if (!state) return "";
    return [state.runId || "", state.round || 0, (state.history || []).length, (state.draft || []).length].join(":");
  }

  function keepCurrentRowVisible() {
    const current = root?.querySelector(".cuddle-board-row.is-current-row");
    if (!current) return;
    const scroller = findScrollableAncestor(current);
    if (!scroller) return;
    const key = rowKey();
    const moved = key !== lastRowKey || scroller !== lastScroller;
    if (moved) {
      lastRowKey = key;
      lastScroller = scroller;
      userScrolled = false;
    }
    if (touching || (!moved && userScrolled)) return;
    const scrollerBox = scroller.getBoundingClientRect();
    const rowBox = current.getBoundingClientRect();
    if (rowBox.top >= scrollerBox.top && rowBox.bottom <= scrollerBox.bottom) return;
    const target = rowBox.bottom > scrollerBox.bottom
      ? scroller.scrollTop + (rowBox.bottom - scrollerBox.bottom) + 12
      : scroller.scrollTop - (scrollerBox.top - rowBox.top) - 12;
    scroller.scrollTop = Math.max(0, target);
  }

  // render() replaces the board every time, so the observer is re-pointed at
  // the new element rather than kept alive across renders.
  let scrollerObserver = null;
  function watchScrollerResize() {
    if (typeof ResizeObserver !== "function") return;
    const board = root?.querySelector(".cuddle-board");
    if (!scrollerObserver) scrollerObserver = new ResizeObserver(() => keepCurrentRowVisible());
    scrollerObserver.disconnect();
    if (board) scrollerObserver.observe(board);
  }

  function findScrollableAncestor(element) {
    let node = element.parentElement;
    while (node && node !== root) {
      const overflowY = getComputedStyle(node).overflowY;
      if ((overflowY === "auto" || overflowY === "scroll")
        && node.scrollHeight > node.clientHeight + 1) return node;
      node = node.parentElement;
    }
    return null;
  }

  // Quick Mode is the one boss that needs a real clock. The deadline lives
  // here rather than in the engine because it is wall-clock UI state: a
  // saved run that is reopened later should get a fresh minute, not a timer
  // that expired while the tab was closed.
  let quickModeTimer = null;
  let quickModeDeadline = 0;
  let quickModeGuessIndex = -1;
  let quickModeSeconds = 0;

  function clearQuickModeTimer() {
    if (quickModeTimer) clearInterval(quickModeTimer);
    quickModeTimer = null;
    quickModeDeadline = 0;
    quickModeGuessIndex = -1;
    const watch = document.getElementById("cuddleQuickClock");
    if (watch) watch.remove();
  }

  function syncQuickModeTimer() {
    const state = currentState();
    // A Quick Mode boss runs the clock all fight; a Quick Mode guess of a
    // challenge or a mixed boss runs it for that guess only.
    const planSeconds = () => Number(window.CuddleRebalanceV5?.guessTimerSeconds?.(game)) || 0;
    // Quick Mode is 45 seconds a guess on Hard (a boss saved at 60 too).
    const hardQuick = state?.boss?.id === "quickMode" && state?.megaState?.difficulty === "hard";
    const seconds = hardQuick ? 45 : Number(state?.boss?.secondsPerGuess) || planSeconds();
    const running = Boolean(
      seconds && state.status === "playing" && !state.roundIntroPending && !state.pendingRoundEnd
    );
    if (!running) {
      clearQuickModeTimer();
      return;
    }
    // Restart the clock whenever a new guess begins.
    if (quickModeGuessIndex !== state.guessesUsed) {
      quickModeGuessIndex = state.guessesUsed;
      quickModeDeadline = Date.now() + seconds * 1000;
    }
    quickModeSeconds = seconds;
    paintQuickModeClock();
    if (quickModeTimer) return;
    quickModeTimer = setInterval(() => {
      const live = currentState();
      if (!live || live.status !== "playing" || !(live.boss?.secondsPerGuess || planSeconds())) {
        clearQuickModeTimer();
        return;
      }
      if (Date.now() >= quickModeDeadline) {
        clearQuickModeTimer();
        // Out of time: the guess is lost. forfeitGuess burns the turn
        // exactly as if it had been submitted and missed.
        const result = game.forfeitGuess();
        setUiMessage(result?.ok ? "Out of time -- that guess was lost." : "");
        render();
        return;
      }
      paintQuickModeClock();
    }, 250);
  }

  // The countdown is a big round watch pinned to the board's corner. It lives on the page body, outside the redrawn screen, so a
  // tap never rebuilds (or blinks) it; it is placed over the board on
  // every tick.
  function quickModeWatch() {
    let el = document.getElementById("cuddleQuickClock");
    if (el) return el;
    el = document.createElement("div");
    el.id = "cuddleQuickClock";
    el.className = "umt-quick-watch";
    el.setAttribute("role", "timer");
    el.innerHTML = `<span class="umt-quick-watch-time"></span><small>sec</small>`;
    document.body.appendChild(el);
    return el;
  }

  function placeQuickModeWatch(el) {
    const board = document.querySelector("#cuddleRoot .cuddle-board");
    const screen = document.getElementById("cuddleScreen");
    if (!board || !screen || !screen.classList.contains("active")) {
      if (!el.hidden) el.hidden = true;
      return;
    }
    const box = board.getBoundingClientRect();
    const size = el.offsetWidth || 72;
    // Inside the board's bottom-right corner: the rows fill from the top,
    // so that corner stays clear until the last guesses (the top-right
    // corner covered the header's buttons).
    const bottom = Math.min(box.bottom, window.innerHeight);
    const x = Math.round(box.right - size - 10);
    const y = Math.round(Math.max(box.top + 10, bottom - size - 10));
    const left = `${x}px`;
    const top = `${y}px`;
    if (el.style.left !== left) el.style.left = left;
    if (el.style.top !== top) el.style.top = top;
    // Out of the way of anything opened over the board (a pop-up, the
    // cash-out, the tour): it would sit on top of it.
    const under = document.elementFromPoint(x + size / 2, y + size / 2);
    const covered = Boolean(under && under.closest && under.closest(
      "[role='dialog'], .cuddle-overlay, .cuddle-money-overlay, .umt-pack-overlay, .umt-boss-entrance, .umt-tut, .umt-help-layer"
    ));
    if (el.hidden !== covered) el.hidden = covered;
  }

  function paintQuickModeClock() {
    if (!quickModeDeadline) return;
    const el = quickModeWatch();
    const left = Math.max(0, Math.ceil((quickModeDeadline - Date.now()) / 1000));
    // Written only when the second changes.
    const time = el.firstElementChild;
    if (time && time.textContent !== String(left)) {
      time.textContent = String(left);
      el.setAttribute("aria-label", `${left} seconds left for this guess`);
      el.style.setProperty("--watch-left", String(Math.max(0, Math.min(1, left / (quickModeSeconds || 60)))));
    }
    if (el.classList.contains("is-urgent") !== (left <= 10)) el.classList.toggle("is-urgent", left <= 10);
    placeQuickModeWatch(el);
  }
  // A redraw rebuilds the clock empty; painting it straight away keeps it
  // from blinking out until the next tick.
  window.CuddleQuickClock = { paint: () => { if (quickModeDeadline) paintQuickModeClock(); } };
  window.addEventListener("resize", () => { if (quickModeDeadline) paintQuickModeClock(); });
  document.addEventListener("scroll", () => { if (quickModeDeadline) paintQuickModeClock(); }, true);

  // The home page: just Cuddle and four buttons. Tutorial, New run and
  // More each open a small menu of their own.

  function renderLanding() {
    const state = currentState();
    const hasRun = Boolean(state);
    const finished = state?.status === "won" || state?.status === "lost";
    const seed = hasRun && window.CuddleSeed ? window.CuddleSeed.current({ state }) : "";
    const where = hasRun ? (finished ? (state.status === "won" ? "Run won" : "Run ended") : `Stage ${state.round}`) : "";
    return `
      <div class="cuddle-landing">
        <div class="cuddle-landing-top">
          <button class="cuddle-icon-btn" data-action="back" aria-label="Back to game choice">←</button>
        </div>
        <section class="cuddle-hero">
          <h1>CUDDLE</h1>
          <p class="cuddle-tagline">Guess words, collect upgrades, beat the bosses.</p>
          <button type="button" class="cuddle-play-btn" data-action="menu-play" aria-label="Play"><img class="cuddle-play-face" src="cuddle/icons/play-guesser.webp?v=2" alt="" width="560" height="560"></button>
          <div class="cuddle-landing-actions cuddle-landing-pair">
            <button class="cuddle-btn ${needsTutorial() && !hasRun ? "cuddle-btn-primary" : "cuddle-btn-ghost"}" data-action="menu-tutorial">Tutorial</button>
            <button class="cuddle-btn cuddle-btn-ghost" data-action="menu-more">More</button>
          </div>
        </section>
        ${landingMenu ? renderLandingMenu() : ""}
        ${rulesOpen ? renderRulesOverlay() : ""}
      </div>`;
  }

  // The home page's small menus.
  function renderLandingMenu() {
    const wallet = window.CuddleAchievements;
    const menu = (title, body) => `
      <div class="cuddle-overlay cuddle-newrun-overlay" role="dialog" aria-modal="true" aria-labelledby="cuddleMenuTitle">
        <section class="cuddle-modal cuddle-newrun-modal cuddle-landing-menu">
          <button class="cuddle-modal-close" data-action="close-menu" aria-label="Close">×</button>
          <h2 id="cuddleMenuTitle">${title}</h2>
          ${body}
        </section>
      </div>`;
    if (landingMenu === "play") {
      const state = currentState();
      const finished = state?.status === "won" || state?.status === "lost";
      const seed = state && window.CuddleSeed ? window.CuddleSeed.current({ state }) : "";
      const where = state ? (finished ? (state.status === "won" ? "Run won" : "Run ended") : `Stage ${state.round}`) : "";
      if (needsTutorial()) {
        return menu("Play", `
          <div class="cuddle-menu-list">
            ${state ? `<button class="cuddle-btn cuddle-continue-btn" data-action="continue">
              <span>${finished ? "Review run" : "Continue"}</span>
              <small>${escapeHtml(where)}</small>
            </button>` : ""}
            <p class="cuddle-menu-note">Play the Tutorial run first. It's short, and it opens the full game.</p>
            <button class="cuddle-btn cuddle-btn-primary" data-action="new-run-easy">Play the Tutorial run</button>
          </div>`);
      }
      const live = liveRun();
      return menu("Play", `
        <div class="cuddle-menu-list">
          ${state ? `<button class="cuddle-btn ${live ? "cuddle-btn-primary" : ""} cuddle-continue-btn" data-action="continue">
            <span>${finished ? "Review run" : "Continue"}</span>
            <small>${escapeHtml(where)}${seed ? ` · Seed ${escapeHtml(seed)}` : ""}</small>
          </button>` : ""}
          <button class="cuddle-btn ${live ? "" : "cuddle-btn-primary"} cuddle-continue-btn" data-action="play-new-run">
            <span>New run</span>
            <small>${escapeHtml(difficultyLabel())}</small>
          </button>
        </div>
        ${newRunCoinNote ? `<p class="umt-newrun-broke" role="alert">No Cuddle Coins left: a run costs 1. You get 1 free each day, and 1 for each achievement you claim.</p>` : ""}
        <div class="cuddle-play-foot">
          <details class="cuddle-newrun-more"${seedDraft ? " open" : ""}>
            <summary>Seed</summary>
            <label class="cuddle-seed-field">
              <span>Seed</span>
              <input id="cuddleSeedInput" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false"
                maxlength="16" placeholder="Random" value="${escapeHtml(seedDraft)}">
            </label>
          </details>
          ${difficultySelect()}
        </div>`);
    }
    if (landingMenu === "tutorial") {
      return menu("Tutorial", `
        <div class="cuddle-menu-list">
          <button class="cuddle-btn cuddle-btn-primary" data-action="new-run-easy">Tutorial run</button>
          <button class="cuddle-btn" data-action="rules">Rules</button>
        </div>`);
    }
    if (landingMenu === "more") {
      return menu("More", `
        <div class="cuddle-menu-list">
          ${wallet ? `<button class="cuddle-btn" data-action="achievements">Achievements</button>` : ""}
          ${window.CuddleRankings ? `<button class="cuddle-btn" data-action="rankings">Rankings</button>` : ""}
        </div>
        ${window.CuddleUnlocks ? window.CuddleUnlocks.landingHtml() : ""}`);
    }
    return "";
  }

  // The run difficulty a new run starts on: "medium", "hard" or "hard:N"
  // (Hard at Ascension N). It stays picked for next time.
  const DIFFICULTY_KEY = "umt-cuddle-difficulty-v1";

  function pickedDifficulty() {
    let saved = "";
    try { saved = String(window.localStorage.getItem(DIFFICULTY_KEY) || ""); } catch (_error) { /* not saved */ }
    if (saved !== "hard" || hardLocked()) return "medium";
    return "hard";
  }

  function pickDifficulty(value) {
    const [difficulty, level] = String(value || "").split(":");
    const hard = difficulty === "hard" && !hardLocked();
    try { window.localStorage.setItem(DIFFICULTY_KEY, hard ? "hard" : "medium"); } catch (_error) { /* not saved */ }
    if (hard && window.CuddleAscension) window.CuddleAscension.select(Number(level) || 0);
  }

  function ascensionUnlocked() {
    const ladder = window.CuddleAscension && typeof window.CuddleAscension.ladder === "function" ? window.CuddleAscension.ladder() : null;
    return ladder ? { unlocked: Number(ladder.unlocked) || 0, selected: Number(ladder.selected) || 0 } : { unlocked: 0, selected: 0 };
  }

  function difficultyLabel() {
    if (pickedDifficulty() !== "hard") return "Standard";
    return window.CuddleAscension ? window.CuddleAscension.hardLabel() : "Hard";
  }

  // The Play pop-up's difficulty, bottom right.
  function difficultySelect() {
    const hard = pickedDifficulty() === "hard";
    const ladder = ascensionUnlocked();
    const current = hard ? `hard:${ladder.selected}` : "medium";
    const options = [["medium", "Standard"]];
    if (!hardLocked()) {
      options.push(["hard:0", "Hard"]);
      for (let level = 1; level <= ladder.unlocked; level += 1) options.push([`hard:${level}`, `Hard · A${level}`]);
    }
    return `
      <label class="cuddle-difficulty-pick${hardLocked() ? " is-single" : ""}" title="${hardLocked() ? "Win a Standard run to unlock Hard" : "Difficulty"}">
        <span>Difficulty</span>
        <select id="cuddleDifficultySelect" aria-label="Difficulty"${options.length < 2 ? " disabled" : ""}>
          ${options.map(([value, label]) => `<option value="${value}"${value === current ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}
        </select>
      </label>`;
  }

  // A new player plays the Tutorial run first: Standard and Hard open once
  // a run has been played through (cuddle-first-run.js counts it when it
  // ends or beats its boss), so anyone who has played before is past it.
  function needsTutorial() {
    const first = window.CuddleFirstRun;
    return Boolean(first && typeof first.experienced === "function" && !first.experienced());
  }

  // Hard opens once a Medium run is won (cuddle-unlocks.js).
  function hardLocked() {
    return Boolean(window.CuddleUnlocks && !window.CuddleUnlocks.hardUnlocked());
  }

  function lockIcon() {
    return window.CuddleIcons ? window.CuddleIcons.svg("🔒", "cuddle-lock-icon") : "🔒 ";
  }

  function renderRun() {
    const state = currentState();
    const rules = game.getRulesSummary();
    const bossGoal = window.CuddleBranchMap && typeof window.CuddleBranchMap.nextBossRequirement === "function"
      ? window.CuddleBranchMap.nextBossRequirement(game)
      : null;
    return `
      <div class="cuddle-shell">
        <header class="cuddle-header">
          <div class="cuddle-header-side">
            <button class="cuddle-icon-btn" data-action="run-menu" aria-label="Cuddle menu">←</button>
          </div>
          <div class="cuddle-header-title">
            <span class="cuddle-eyebrow">SINGLE-PLAYER CAMPAIGN</span>
            <div class="cuddle-header-title-line">
              <span class="cuddle-header-score cuddle-header-points" aria-label="${game.bankedScore()} points"><span class="cuddle-header-points-value">${game.bankedScore()}</span>${bossGoal && bossGoal.required > 0 ? `<span class="cuddle-header-boss-goal" title="Points needed for the next boss" aria-label="of ${bossGoal.required} needed for the next boss">/${bossGoal.required}</span>` : ""}</span>
              <span class="cuddle-header-money" aria-label="${Number(state.cuddleMoney || 0)} money">$${Number(state.cuddleMoney || 0).toLocaleString()}</span>
            </div>
          </div>
          <div class="cuddle-header-side cuddle-header-side-right">
            <button class="cuddle-icon-btn" data-action="rules" aria-label="How to play">?</button>
          </div>
        </header>

        <main class="cuddle-play-area">
          <section class="cuddle-left-column">
            ${renderBoard(state)}
          </section>
          <section class="cuddle-right-column">
            ${renderStatusAnnouncement(state)}
            ${renderHand(state, rules)}
          </section>
        </main>
        ${renderStateOverlay(state)}
        ${rulesOpen ? renderRulesOverlay() : ""}
      </div>`;
  }

  // The run's numbers, each one something the player can act on. Rows that
  // don't apply yet (no quest bonus, a single quest at a time) are left out
  // rather than shown as a zero. cuddle-stability-v2.js adds the hint,
  // Joker and Cuddle meter rows to "Your hand", and cuddle-rebalance-v5.js
  // adds the boss curses as their own group.
  // The guess window and its cost are explained once per world, in the
  // popup that opens on entering it (cuddle-world-intro.js); late rows are
  // still tinted on the board.
  function renderLateBanner() {
    return "";
  }

  function renderRunDetails(state, rules, drawPile) {
    const signed = value => `${value > 0 ? "+" : ""}${value}`;
    const row = (label, value, className = "") =>
      `<span class="cuddle-detail-badge ${className}"><b>${escapeHtml(label)}</b> ${escapeHtml(value)}</span>`;
    const boss = game.isBossRound();
    const bonusWindow = game._solveGuessThreshold ? game._solveGuessThreshold() : 6;
    // A spare guess pays as five greens (a BONUS row on the cash-out) plus
    // the early-guess rate ("Solved N guesses early" in the bonus box) --
    // cuddle-coach-expansion.js's applyUnusedRowMoney.
    const perSpare = 10 + rules.earlyPoint;
    const scoring = [
      `<span class="cuddle-detail-tiles">`
        + `<span class="cuddle-detail-tile is-green"><b>Green</b> ${signed(rules.greenPoints)}</span>`
        + `<span class="cuddle-detail-tile is-yellow"><b>Yellow</b> ${signed(rules.yellowPoints)}</span>`
        + `<span class="cuddle-detail-tile is-grey"><b>Grey</b> ${signed(rules.greyPoints)}</span>`
        + `</span>`,
      boss
        ? row("Guesses left", String(Math.max(0, (state.maxGuesses || window.CuddleEngine?.MAX_GUESSES || 6) - state.guessesUsed)))
        : row("Free guesses", `${bonusWindow} (later ones are extra guesses)`),
      boss || !game._lateGuessPenalty || (typeof game.lateGuessesFree === "function" && game.lateGuessesFree()) ? "" : row(`Each extra guess`, `-${latePenaltyAmounts(bonusWindow).replace(/, /g, ", -")} pts`, "is-penalty"),
      row("Each spare guess", `${signed(perSpare)} pts`),
      row("Each unused mulligan", `${signed(rules.mulliganPoints)} pts`),
      rules.questPoints > 0 ? row("Each quest", `${signed(rules.questPoints)} pts`) : ""
    ];
    const hand = [
      row("Letters in hand", `all vowels + ${rules.handSize} consonants`),
      row("Mulligans", `${state.mulligansLeft} of ${rules.mulligans} left · swap up to ${rules.mulliganSize}`),
      row("Letters left in deck", String(drawPile)),
      (rules.questSlots || 1) > 1 ? row("Quests at once", String(rules.questSlots)) : ""
    ];
    return `
      <div class="cuddle-stat-group" data-cuddle-stats="scoring">
        <h3 class="cuddle-stat-group-title">Scoring</h3>
        <div class="cuddle-detail-badges">${scoring.join("")}</div>
      </div>
      <div class="cuddle-stat-group" data-cuddle-stats="hand">
        <h3 class="cuddle-stat-group-title">Your hand</h3>
        <div class="cuddle-detail-badges">${hand.join("")}</div>
      </div>`;
  }

  // What each special-tile kind looks like before it's played, and what a
  // hover on it says it pays.
  const SPECIAL_TILE_KINDS = Object.freeze({
    money: { glyph: "$", title: "Money square: a yellow here pays $2, a green $4" },
    points: { glyph: "●", title: "Points square (green dot): a yellow here pays 5 points, a green 10" },
    mulligan: { glyph: "↻", title: "Mulligan square: a yellow or green here gives an extra mulligan" },
    joker: { glyph: "★", title: "Joker square: a yellow or green here gives you a Joker card" },
    hint: { glyph: "?", title: "Oracle square: a yellow or green here reveals a letter and its position" },
    devil: { glyph: "♆", title: "Devil square: a letter here that's not in the answer tests every consonant left in your hand; the ones not in the answer are thrown out" }
  });

  // A reward card's text: the badge page's own words for the level it
  // gives (one source for both), else the card's saved description.
  function choiceText(choice) {
    const tree = window.CuddleSkillTree;
    let text = "";
    try {
      if (tree && typeof tree.pickText === "function") text = tree.pickText(game, choice.key) || tree.pickText(game, choice.title) || "";
    } catch (_error) {
      text = "";
    }
    return text || choice.description || "";
  }

  // Tapping a special square (empty, or already played) says what it is in
  // a small bubble above it; a tap anywhere else, or a scroll, puts it away.
  // (A hover's `title` never shows on a phone.)
  let squareTip = null;
  function hideSquareTip() {
    if (squareTip && squareTip.parentNode) squareTip.parentNode.removeChild(squareTip);
    squareTip = null;
  }
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const tile = target && target.closest ? target.closest(".cuddle-tile.is-special-tile") : null;
    const wasShowing = squareTip && squareTip.__tile === tile;
    hideSquareTip();
    if (!tile || wasShowing || tile.closest("button")) return;
    const match = /\bis-special-(money|points|mulligan|joker|hint|devil)\b/.exec(tile.className);
    const kind = match && SPECIAL_TILE_KINDS[match[1]];
    if (!kind) return;
    const tip = document.createElement("div");
    tip.className = "umt-square-tip";
    tip.setAttribute("role", "status");
    tip.textContent = kind.title;
    tip.__tile = tile;
    tip.style.cssText = "position:fixed;z-index:99999;max-width:min(260px,80vw);padding:8px 11px;border-radius:10px;"
      + "background:#1c1730;color:#f3efff;border:1px solid #8b7bd8;font:600 13px/1.35 system-ui,sans-serif;"
      + "box-shadow:0 6px 18px rgba(0,0,0,.45);pointer-events:none;visibility:hidden";
    document.body.appendChild(tip);
    const box = tile.getBoundingClientRect();
    const width = tip.offsetWidth;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, box.left + box.width / 2 - width / 2));
    const above = box.top - tip.offsetHeight - 8;
    tip.style.left = `${left}px`;
    tip.style.top = `${above >= 8 ? above : box.bottom + 8}px`;
    tip.style.visibility = "visible";
    squareTip = tip;
  }, true);
  window.addEventListener("scroll", hideSquareTip, { passive: true, capture: true });

  // The last "new row" the board animated in, so a re-render of the same
  // row (every tap redraws the board) doesn't replay the slide.
  let lastArrivedRowKey = "";
  // When each special square started its burst (a yellow on one pops a
  // little, a green more). The board is redrawn several times right after
  // a guess, so the burst carries its elapsed time into each redraw and
  // stops being drawn once it's over.
  const specialBurstStart = new Map();
  const SPECIAL_BURST_MS = 1500;

  function renderBoard(state) {
    const rows = [];
    // A normal round no longer has to fit inside state.maxGuesses -- a
    // player can keep guessing past it (see cuddle-engine.js's
    // submitDraft), so the board has to grow past that many rows too, or
    // guesses beyond it would simply have nowhere to render. Boss rounds
    // are still genuinely capped at maxGuesses, so this only ever adds
    // rows when there's real history (or a live draft) past it, never
    // pads a normal board with extra empty ones.
    // A strict stage (Jackpot Run, Guess Sprint, an event's penalty) must be
    // solved within the world's 6/5/4-guess limit, so it shows exactly that
    // many rows -- even if another upgrade raised maxGuesses, those rows
    // could never be played.
    const strictLimit = !game.isBossRound() && typeof game._hardGuessLimit === "function"
      ? game._hardGuessLimit()
      : Infinity;
    const rowCount = Number.isFinite(strictLimit)
      ? Math.max(strictLimit, state.history.length)
      : Math.max(
        state.maxGuesses,
        state.history.length + (state.status === "playing" ? 1 : 0)
      );
    // Special squares (cuddle-points-money.js) are marked on the board before
    // they are played -- a large faint symbol for their kind -- so they can
    // actually be aimed at, then keep showing what they paid once the guess
    // through them has landed.
    const moneyTiles = Array.isArray(state.cuddleMoneyTiles) ? state.cuddleMoneyTiles : [];
    // A stage with no guess limit shows only the rows played so far plus
    // the one being typed: six empty rows read as "you have six guesses",
    // which isn't true here. The unplayed rows still take their space
    // (hidden, not removed) so the board keeps its six-row shape, and each
    // new row slides in as it's reached.
    const unlimited = !game.isBossRound() && !Number.isFinite(strictLimit);
    // No late rows where late guesses are free (a trial under Tight Window).
    const lateFree = typeof game.lateGuessesFree === "function" && game.lateGuessesFree();
    const lateWindow = unlimited && !lateFree && typeof game._lateGuessPenalty === "function" ? game._solveGuessThreshold() : 0;
    const liveRow = state.status === "playing" ? state.history.length : -1;
    const arrivalKey = `${state.runId || "run"}:${state.round}:${state.secret || ""}:${liveRow}`;
    const arriving = unlimited && liveRow > 0 && arrivalKey !== lastArrivedRowKey;
    if (unlimited) lastArrivedRowKey = arrivalKey;
    for (let row = 0; row < rowCount; row += 1) {
      const history = state.history[row];
      const isDraft = !history && row === state.history.length && state.status === "playing";
      // Past the quick-solve window: every such guess costs points.
      const lateRow = lateWindow > 0 && row + 1 > lateWindow && (history || isDraft);
      const hiddenFuture = unlimited && !history && !isDraft;
      const tiles = [];
      // Tiles a boss, challenge or curse marks on this row, drawn with the
      // row itself (not added a moment later) so typing a letter doesn't
      // make them flicker. The pending pulse is locked to the clock, so a
      // re-render picks it up mid-beat instead of restarting it.
      let maskCols = [];
      if (history && Array.isArray(history.maskedIndices)) {
        maskCols = history.maskedIndices;
      } else if (isDraft && typeof game.maskSpanPreview === "function") {
        try {
          const preview = game.maskSpanPreview();
          maskCols = preview && Array.isArray(preview.indices) ? preview.indices : [];
        } catch {
          maskCols = [];
        }
      }
      const maskPulse = isDraft ? ` style="animation-delay:-${Date.now() % 1600}ms"` : "";
      for (let column = 0; column < 5; column += 1) {
        // state.draft[column] is read directly (not via getDraftCards(),
        // which compacts gaps away) so a card Drag Mode dropped at a
        // specific tile renders there even while earlier tiles are still
        // genuinely empty, rather than everything sliding down to fill in
        // from the left.
        const draftCardId = isDraft ? state.draft[column] : null;
        const draftCard = draftCardId ? game.getHandCard(draftCardId) : null;
        const letter = history?.word[column] || draftCard?.glyph || "";
        // shownFeedback is what a boss lets the board reveal; it matches
        // feedback exactly in an ordinary round.
        const result = (history?.shownFeedback || history?.feedback || [])[column] || "";
        // The joker card in the current draft still carries its raw star
        // glyph (unresolved), and a submitted guess only knows which
        // column it resolved at via history.jokerIndex -- either way, mark
        // that one tile so it reads as the joker rather than a plain letter.
        const isJokerTile = draftCard
          ? draftCard.glyph === window.CuddleEngine.CUDDLE_JOKER_GLYPH
          : Boolean(history?.jokerRevealed && history.jokerIndex === column);
        const moneyTile = moneyTiles.find(tile => tile && tile.row === row && tile.col === column);
        const tileKind = moneyTile ? (SPECIAL_TILE_KINDS[moneyTile.kind] ? moneyTile.kind : "money") : null;
        // A square the latest guess just paid out bursts once, bigger for
        // a green than a yellow.
        const burstKey = moneyTile ? `${state.runId || ""}:${state.round || 0}:${state.secret || ""}:${row}:${column}` : "";
        let bursting = false;
        let burstShift = 0;
        if (moneyTile && moneyTile.paid && moneyTile.payout > 0 && history
            && row === state.history.length - 1 && (result === "green" || result === "yellow" || moneyTile.hit)) {
          if (!specialBurstStart.has(burstKey)) specialBurstStart.set(burstKey, Date.now());
          burstShift = Date.now() - specialBurstStart.get(burstKey);
          bursting = burstShift < SPECIAL_BURST_MS;
        }
        const moneyClass = !moneyTile
          ? ""
          : ` is-special-tile is-special-${tileKind}`
            + (moneyTile.paid ? (moneyTile.payout > 0 ? " is-special-won" : " is-special-missed") : "")
            // A square set off from beside it (Squares II) bursts gold.
            + (bursting ? ` is-special-burst is-burst-${result === "green" ? "green" : "yellow"}` : "");
        // data-special draws the unplayed tile's watermark; once paid, the
        // same attribute carries the payout ("+$4", "+10", "Hint") instead.
        const moneyBadge = !moneyTile || (moneyTile.paid && !moneyTile.payout)
          ? ""
          : moneyTile.paid
            ? ` data-special-paid="${escapeHtml(moneyTile.label || (tileKind === "money" ? `+$${moneyTile.payout}` : `+${moneyTile.payout}`))}"`
            : ` data-special="${SPECIAL_TILE_KINDS[tileKind].glyph}" title="${escapeHtml(SPECIAL_TILE_KINDS[tileKind].title)}"`;
        const burstStyle = bursting ? ` style="--burst-shift:-${burstShift}ms"` : "";
        const masked = maskCols.includes(column);
        const tileClass = (result ? ` is-${result}` : letter ? " is-filled" : "")
          + (isJokerTile ? " is-joker" : "") + (isJokerTile && draftCard && draftCard.questJoker ? " is-quest-joker" : "") + moneyClass
          + (masked ? ` umt-masked-tile${isDraft ? " is-mask-pending" : ""}` : "");
        const maskStyle = masked ? maskPulse : "";
        // Joker Lens: the draft's Joker shows the letter it will become.
        const jokerAs = isJokerTile && draftCard ? jokerLensLetter(game) : null;
        if (draftCard) {
          tiles.push(`
            <button type="button" class="cuddle-tile is-draft-tile${tileClass}"${maskStyle}
              data-draft-index="${column}" data-draft-card-id="${escapeHtml(draftCard.id)}"
              data-drag-index="${column}"${moneyBadge}
              aria-label="Remove ${escapeHtml(draftCard.glyph)} from the current word"
              title="Click to return ${escapeHtml(draftCard.glyph)} to your hand">
              ${jokerAs ? `<span class="cuddle-joker-as" data-joker-as>${escapeHtml(jokerAs)}</span>` : escapeHtml(letter)}
            </button>`);
        } else if (isDraft) {
          // Empty, but still a live target -- Drag Mode (cuddle-drag-mode.js)
          // can drop a card here even though there's nothing yet to tap.
          tiles.push(`<span class="cuddle-tile${tileClass}"${maskStyle} data-drag-index="${column}"${moneyBadge}></span>`);
        } else {
          // Alphabet Compass (cuddle-compass.js): a small arrow toward the
          // secret's letter in this spot, or a dash when it matches.
          // Arrow Signs (a boss or challenge) puts the same marks on its
          // tiles in place of their colours.
          const arrow = Array.isArray(history?.umtArrows)
            ? history.umtArrows.find(mark => mark && mark.index === column)
            : null;
          const compass = arrow || (Array.isArray(history?.umtCompass)
            ? history.umtCompass.find(mark => mark && mark.index === column)
            : null);
          const compassSource = arrow ? "boss" : (history?.umtCompassSource || "badge");
          const compassMark = compass
            ? `<span class="umt-compass-mark is-${compass.dir === "L" ? "left" : compass.dir === "R" ? "right" : "match"}" ${compass.far ? " is-far" : ""}" data-dir="${compass.dir}"${compass.far ? ' data-far="1"' : ""} data-source="${compassSource}" title="${compass.dir === "L" ? `The secret's letter here comes ${compass.far ? "much " : ""}earlier in the alphabet` : compass.dir === "R" ? `The secret's letter here comes ${compass.far ? "much " : ""}later in the alphabet` : "This letter matches the secret here"}">${window.CuddleCompass ? window.CuddleCompass.glyph(compass) : compass.dir === "L" ? "&larr;" : compass.dir === "R" ? "&rarr;" : "&ndash;"}</span>`
            : "";
          // Precise Green: how many times this letter is in the answer.
          const letterCount = history?.greenLetterCounts && (result === "green" || result === "yellow")
            ? Number(history.greenLetterCounts[String(letter || "").toUpperCase()]) || 0
            : 0;
          const countMark = letterCount
            ? `<span class="umt-count-mark" title="${escapeHtml(String(letter || "").toUpperCase())} is in the answer ${letterCount === 1 ? "once" : `${letterCount} times`}">${letterCount}</span>`
            : "";
          // Echo Peaks (cuddle-world-identity.js): how many times the
          // answer holds this found letter.
          const echoCount = history?.umtEcho && history.umtEcho[column];
          const echoMark = echoCount ? `<span class="umt-echo-mark" title="The answer has this letter ${echoCount} times">×${echoCount}</span>` : "";
          tiles.push(`<span class="cuddle-tile${tileClass}${compass ? " has-compass" : ""}${arrow ? " is-arrow-sign" : ""}"${moneyBadge}${burstStyle}>${escapeHtml(letter)}${compassMark}${countMark}${echoMark}</span>`);
        }
      }
      // Count Only replaces the row's score with the only thing it tells you:
      // how many greens and yellows the guess actually hit.
      const counts = history?.bossCounts;
      // Every other boss round never scores (scoreDelta is always 0 there),
      // so a plain "+0" told the player nothing -- show instead whether the
      // boss's constraint actually applied to this specific guess. Its
      // window can end mid-round, so later guesses go back to normal.
      const bossBadge = state.boss && history && !counts
        ? (history.bossActive
            ? `<span class="cuddle-row-score is-boss-active" title="${escapeHtml(state.boss.title || "Boss power")} applied to this guess">${escapeHtml(state.boss.icon || "⚡")}</span>`
            : `<span class="cuddle-row-score is-boss-inactive" title="${escapeHtml(state.boss.title || "Boss power")} no longer applies to this guess">—</span>`)
        : null;
      // A too-late guess's flat penalty is separate from the tile-color
      // scoreDelta above -- shown as its own small suffix so the number
      // itself still reads as "what this guess's tiles were worth." (The
      // early-solve bonus is the cash-out's, not a row's.)
      const rowBonus = 0;
      const rowPenalty = history?.latePenalty || 0;
      const score = counts
        ? `<span class="cuddle-row-score is-counts" title="${counts.green} green, ${counts.yellow} yellow">` +
            `<span class="cuddle-row-score-count is-green">🟩${counts.green}</span>` +
            `<span class="cuddle-row-score-count is-yellow">🟨${counts.yellow}</span>` +
          `</span>`
        : bossBadge
          ? bossBadge
          : history
            ? `<span class="cuddle-row-score ${history.scoreDelta < 0 ? "is-negative" : ""}">${history.scoreDelta >= 0 ? "+" : ""}${history.scoreDelta}${rowBonus ? `<small> +${rowBonus}</small>` : ""}${rowPenalty ? `<small class="is-negative"> -${rowPenalty}</small>` : ""}</span>`
            : lateRow && isDraft
              ? `<span class="cuddle-row-score is-late" title="An extra guess: past your ${lateWindow} free guesses, so it costs points">-${game._lateGuessPenalty(row + 1)}</span>`
              : `<span class="cuddle-row-score">${row + 1}</span>`;
      // The active row is tagged so a short screen, where the board scrolls
      // inside its own column, can keep it in view after every render.
      const rowClass = (isDraft ? " is-current-row" : "")
        + (lateRow ? " is-late-row" : "")
        + (isDraft && arriving ? " is-arriving" : "")
        + (hiddenFuture ? " is-future-hidden" : "")
        + (history?.umtWashout ? " is-washout-row" : "");
      // A washed-out hand (cuddle-washout.js) spent this guess.
      const washLabel = history?.umtWashout ? `<span class="umt-washout-label">Washed out</span>` : "";
      rows.push(`<div class="cuddle-board-row${rowClass}"${hiddenFuture ? ' aria-hidden="true"' : ""}>${tiles.join("")}${score}${washLabel}</div>`);
    }
    // Letters excluded this run show as a chip in the play strip above the
    // board (cuddle-clues.js), not as a line under it.
    return `${renderLateBanner(state, strictLimit)}<section class="cuddle-board" aria-label="Guess board">${rows.join("")}</section>`;
  }

  function renderStatusAnnouncement(state) {
    const draftWord = game.getDraftWord();
    const validation = game.canSubmit();
    const draftError = state.status === "playing" && draftWord.length === 5 && !validation.ok
      ? validation.error
      : "";
    const message = uiMessage || draftError || state.lastMessage || "";
    return `<div class="cuddle-sr-status" role="status" aria-live="polite">${escapeHtml(message)}</div>`;
  }

  function groupedHand(state) {
    const groups = new Map();
    state.hand.forEach(card => {
      if (!groups.has(card.glyph)) groups.set(card.glyph, []);
      groups.get(card.glyph).push(card);
    });
    const sourceRank = source => source === "infinite" ? 0 : source === "reward" ? 1 : 2;
    const allGroups = [...groups.entries()]
      .map(([glyph, cards]) => ({
        glyph,
        cards: cards.slice().sort((a, b) => (
          sourceRank(a.source) - sourceRank(b.source) || a.id.localeCompare(b.id)
        ))
      }));
    // Letters whose result is being withheld ("?" cards) sit together,
    // right after the known-good ones, instead of scattered alphabetically
    // among the untried letters. A blue card (in the word, place unknown)
    // ranks with the yellows it half-resembles.
    // Same rule the card itself uses to show "?" (see renderHandCard).
    const cardRank = glyph => {
      if (window.CuddleBurdens?.isDeadGlyph(glyph)) return 200;
      if (window.CuddleBurdens?.isLuckyGlyph(glyph)) return 190;
      if (window.CuddleBurdens?.isIdeaGlyph(glyph)) return 180;
      const status = game.getCardKnowledgeStatus(glyph);
      if (status === "unused" && typeof game.isGlyphUnknown === "function" && game.isGlyphUnknown(glyph)) return 1.8;
      if ((status === "yellow" || status === "green") && typeof game.isGlyphBlue === "function" && game.isGlyphBlue(glyph)) return 1.5;
      return CARD_STATUS_ORDER[status] ?? 99;
    };
    const sortByColorThenLetter = (a, b) => (
      cardRank(a.glyph) - cardRank(b.glyph) || a.glyph.localeCompare(b.glyph)
    );
    // All consonants stay in one row (sortByColorThenLetter already ranks
    // green and yellow ahead of grey/red), rather than pulling known ones
    // out into a separate row above.
    return {
      vowels: allGroups
        .filter(group => VOWEL_SET.has(group.glyph))
        .sort(sortByColorThenLetter),
      consonants: allGroups
        .filter(group => !VOWEL_SET.has(group.glyph))
        .sort(sortByColorThenLetter)
    };
  }

  function renderHandCard(group, state, limit) {
    // A displayed glyph is reusable in play mode, whether its backing card is finite or persistent.
    const persistentCard = group.cards.find(card => game.isInfiniteCard(card));
    const draftedCount = state.draft.filter(id => group.cards.some(card => card.id === id)).length;
    // An ice world (cuddle-world-identity.js) freezes one letter each
    // guess: it stays in hand and can't be mulliganed.
    const frozen = Boolean(window.CuddleWorldIdentity?.isFrozenGlyph?.(game, group.glyph));
    const selectable = group.cards.filter(card => (
      !game.isInfiniteCard(card)
      && !state.draft.includes(card.id)
      && !frozen
    ));
    const selectedCount = selectable.filter(card => selectedCards.has(card.id)).length;
    const unselectedCount = selectable.length - selectedCount;
    // A boss can withhold what a played letter actually did. Those letters go
    // to the unknown pile: still playable, but drawn with a question mark
    // instead of a colour that would give the answer away. state.unknownGlyphs
    // only ever grows (a boss's masked guess adds to it, nothing removes a
    // single letter once its OWN masked guess ends), so a letter tested again
    // in a later, unmasked guess would stay stuck on "?" forever if this
    // just trusted that flag -- only fall back to "unknown" when nothing
    // concrete is actually known yet.
    const trueStatus = game.getCardKnowledgeStatus(group.glyph);
    const unknown = trueStatus === "unused"
      && typeof game.isGlyphUnknown === "function" && game.isGlyphUnknown(group.glyph);
    // Blue Mode's letters read yellow to the scoring logic (all it can
    // safely conclude is "present"), but the player was only ever shown
    // blue -- so the hand shows blue too, matching the board.
    const blueOnly = (trueStatus === "yellow" || trueStatus === "green")
      && typeof game.isGlyphBlue === "function" && game.isGlyphBlue(group.glyph);
    // A water world (cuddle-world-identity.js) shows every letter known to
    // be in the answer as blue in the hand, green or yellow.
    const watery = (trueStatus === "yellow" || trueStatus === "green")
      && Boolean(window.CuddleWorldIdentity?.handIsBlue?.(game));
    const status = unknown ? "unknown" : (blueOnly || watery) ? "blue" : trueStatus;
    // getDraftWord().length counts gaps Drag Mode has padded out too (each
    // renders as a literal space), so it reaches 5 as soon as ANY tile has
    // been positionally placed -- long before the word is actually full.
    // Count real letters instead, or every other hand card falsely locks
    // out after a single drag to a non-adjacent tile.
    const realDraftLetterCount = state.draft.filter(Boolean).length;
    const disabled = state.status !== "playing"
      || (actionMode === "play" && realDraftLetterCount >= 5)
      || (actionMode !== "play" && selectable.length === 0)
      || (actionMode !== "play" && selectedCount === 0 && (unselectedCount === 0 || selectedCards.size >= limit));
    const isJoker = group.glyph === window.CuddleEngine.CUDDLE_JOKER_GLYPH;
    // Quest Satchel's Joker: only for the quest's guess, then it's gone.
    const questJokerOnly = isJoker && group.cards.length > 0 && group.cards.every(card => card && card.questJoker);
    // A dead card (cuddle-burdens.js): no letter, only good for a mulligan.
    if (window.CuddleBurdens?.isDeadGlyph(group.glyph)) {
      const deadCount = group.cards.length;
      const deadDisabled = state.status !== "playing"
        || (actionMode !== "play" && selectable.length === 0)
        || (actionMode !== "play" && selectedCount === 0 && (unselectedCount === 0 || selectedCards.size >= limit));
      const deadLabel = `Dead card${deadCount > 1 ? ` ×${deadCount}` : ""}: no letter, can't be played. Mulligan it away.`;
      return `
      <button class="cuddle-card is-dead${selectedCount ? " is-selected" : ""}" data-card-glyph="${escapeHtml(group.glyph)}" data-fx-glyph="${escapeHtml(group.glyph)}" data-fx-count="${deadCount}" ${deadDisabled ? "disabled" : ""}
        aria-pressed="${selectedCount > 0 ? "true" : "false"}" aria-label="${escapeHtml(deadLabel)}" title="${escapeHtml(deadLabel)}">
        <span class="cuddle-card-letter cuddle-card-dead" aria-hidden="true">${window.CuddleBurdens.skullSvg()}</span>
        ${deadCount > 1 ? `<span class="cuddle-card-count" aria-hidden="true">×${deadCount}</span>` : ""}
      </button>`;
    }
    // An angel card (Cards rank III, cuddle-burdens.js): a dead card that
    // turned over when drawn. Tapped, it flies to heaven for points.
    if (window.CuddleBurdens?.isAngelGlyph?.(group.glyph)) {
      const card = group.cards[0];
      const fresh = window.CuddleBurdens.isFreshAngel(game, card.id);
      const angelLabel = `Angel card: tap to send it to heaven for +${window.CuddleBurdens.ANGEL_POINTS} points and draw a new card.`;
      return `
      <button class="cuddle-card is-angel${fresh ? " is-turning" : ""}" data-umt-angel="${escapeHtml(card.id)}" ${state.status !== "playing" ? "disabled" : ""}
        aria-label="${escapeHtml(angelLabel)}" title="${escapeHtml(angelLabel)}">
        <span class="cuddle-card-letter cuddle-card-angel" aria-hidden="true">${window.CuddleBurdens.angelSvg()}</span>
        ${fresh ? `<span class="cuddle-card-angel-was" aria-hidden="true">${window.CuddleBurdens.skullSvg()}</span>` : ""}
        ${group.cards.length > 1 ? `<span class="cuddle-card-count" aria-hidden="true">×${group.cards.length}</span>` : ""}
      </button>`;
    }
    // An idea card (Idea Cards): no letter; mulligan it away for a yellow hint.
    if (window.CuddleBurdens?.isIdeaGlyph(group.glyph)) {
      const ideaCount = group.cards.length;
      const ideaDisabled = state.status !== "playing"
        || (actionMode !== "play" && selectable.length === 0)
        || (actionMode !== "play" && selectedCount === 0 && (unselectedCount === 0 || selectedCards.size >= limit));
      // A super idea (Idea Cards level 3) gives a green instead.
      const superIdea = group.glyph === window.CuddleBurdens.SUPER_IDEA_GLYPH;
      const ideaDoes = { promote: "a yellow letter you've found turns green", yellow: "a new yellow hint", green: "a green hint: a letter in its spot" };
      const ideaKind = typeof window.CuddleBurdens.ideaEffect === "function" ? window.CuddleBurdens.ideaEffect(game, superIdea ? { superIdea: true } : null) : (superIdea ? "green" : "yellow");
      const ideaLabel = `${superIdea ? "Super idea card" : "Idea card"}${ideaCount > 1 ? ` ×${ideaCount}` : ""}: no letter, can't be played. Mulligan it away: ${ideaDoes[ideaKind] || ideaDoes.yellow}.`;
      return `
      <button class="cuddle-card is-idea${superIdea ? " is-super-idea" : ""}${selectedCount ? " is-selected" : ""}" data-card-glyph="${escapeHtml(group.glyph)}" data-fx-glyph="${escapeHtml(group.glyph)}" data-fx-count="${ideaCount}" ${ideaDisabled ? "disabled" : ""}
        aria-pressed="${selectedCount > 0 ? "true" : "false"}" aria-label="${escapeHtml(ideaLabel)}" title="${escapeHtml(ideaLabel)}">
        <span class="cuddle-card-letter cuddle-card-idea" aria-hidden="true">${window.CuddleBurdens.bulbSvg()}</span>
        ${ideaCount > 1 ? `<span class="cuddle-card-count" aria-hidden="true">×${ideaCount}</span>` : ""}
      </button>`;
    }
    // A lucky card (Lucky Clover): no letter, but it pays if it's still in hand at the solve.
    if (window.CuddleBurdens?.isLuckyGlyph(group.glyph)) {
      const luckyCount = group.cards.length;
      const luckyDisabled = state.status !== "playing"
        || (actionMode !== "play" && selectable.length === 0)
        || (actionMode !== "play" && selectedCount === 0 && (unselectedCount === 0 || selectedCards.size >= limit));
      // Without Lucky Clover (a lucky card from the Cards school) it pays
      // the first level's points.
      const per = window.CuddleBurdens.luckyPoints(game) || 0;
      const luckyLabel = `Lucky card${luckyCount > 1 ? ` ×${luckyCount}` : ""}: no letter, can't be played. Still in hand when you solve: +${per} points each; mulliganed: +${window.CuddleBurdens.LUCKY_MULLIGAN_POINTS}.`;
      return `
      <button class="cuddle-card is-lucky${selectedCount ? " is-selected" : ""}" data-card-glyph="${escapeHtml(group.glyph)}" data-fx-glyph="${escapeHtml(group.glyph)}" data-fx-count="${luckyCount}" ${luckyDisabled ? "disabled" : ""}
        aria-pressed="${selectedCount > 0 ? "true" : "false"}" aria-label="${escapeHtml(luckyLabel)}" title="${escapeHtml(luckyLabel)}">
        <span class="cuddle-card-letter cuddle-card-lucky" aria-hidden="true">${window.CuddleBurdens.cloverSvg()}</span>
        ${luckyCount > 1 ? `<span class="cuddle-card-count" aria-hidden="true">×${luckyCount}</span>` : ""}
      </button>`;
    }
    const classes = [
      "cuddle-card",
      `is-card-${status}`,
      persistentCard ? "is-infinite" : "",
      VOWEL_SET.has(group.glyph) ? "is-vowel" : "",
      draftedCount ? "has-drafted" : "",
      selectedCount ? "is-selected" : "",
      isJoker ? "is-joker" : "",
      questJokerOnly ? "is-quest-joker" : "",
      frozen ? "is-frozen" : ""
    ].filter(Boolean).join(" ");
    // A green card's position isn't otherwise visible from the hand -- the
    // board only shows it once that position has actually been guessed.
    // That's exactly the case a hint (or Golden Compass/meter reward) fills
    // in without a guess ever landing there, so the position badge matters
    // most for those, but it's shown for every green card uniformly since
    // the underlying knowledge (state.revealedPositions) doesn't track how
    // a position became known.
    const revealedPositions = state.revealedPositions || [];
    // Every place the letter is known to go: a letter the answer uses twice
    // shows both ("#3,5").
    const positions = status === "green"
      ? revealedPositions.map((glyph, index) => (glyph === group.glyph ? index + 1 : 0)).filter(Boolean)
      : [];
    const statusLabel = status === "unknown" ? "unknown · result withheld"
      : status === "green" ? (positions.length ? `green · position${positions.length > 1 ? "s" : ""} ${positions.join(" and ")}` : "green")
        : status === "blue" ? "blue · in the answer, placement unknown"
          : status === "yellow" ? "yellow"
            : status === "red" ? "red · not in the secret"
              : "grey · unused";
    const count = group.cards.length;
    // The joker's one hand card only ever shows a single physical copy, so
    // the ordinary copies badge below never fires for it -- reuse that same
    // slot instead to show total uses left: the banked charges plus the one
    // charge this very card already represents.
    const jokerUsesLeft = isJoker ? Number(state.megaState?.jokerCharges || 0) + 1 : 0;
    const badgeValue = isJoker ? jokerUsesLeft : count;
    const showBadge = questJokerOnly ? false : isJoker ? jokerUsesLeft > 0 : count > 1;
    const details = [
      questJokerOnly ? "quest Joker: any letter, for this quest's guess only" : "reusable while in hand",
      questJokerOnly ? "gone after this guess"
        : isJoker ? `${jokerUsesLeft} use${jokerUsesLeft === 1 ? "" : "s"} left this run`
        : persistentCard ? "stays in hand after a guess" : `${count} ${count === 1 ? "copy" : "copies"}`,
      statusLabel,
      frozen ? "frozen: can't be mulliganed this guess" : "",
      draftedCount ? `${draftedCount} in the grid` : "",
      selectedCount ? `${selectedCount} selected` : ""
    ].filter(Boolean).join(" · ");
    return `
      <button class="${classes}" data-card-glyph="${escapeHtml(group.glyph)}" data-fx-glyph="${escapeHtml(group.glyph)}" data-fx-count="${count}" ${disabled ? "disabled" : ""}
        aria-pressed="${draftedCount > 0 || selectedCount > 0 ? "true" : "false"}"
        aria-label="${escapeHtml(group.glyph)}: ${escapeHtml(details)}"
        title="${escapeHtml(details)}">
        <span class="cuddle-card-letter">${escapeHtml(group.glyph)}</span>
        ${unknown ? `<span class="cuddle-card-unknown" aria-hidden="true">?</span>` : ""}
        ${positions.length ? `<span class="cuddle-card-position" aria-hidden="true">#${positions.join(",")}</span>` : ""}
        ${showBadge ? `<span class="cuddle-card-count" aria-hidden="true">×${badgeValue}</span>` : ""}
        ${frozen ? `<span class="cuddle-card-ice" aria-hidden="true"></span>` : ""}
      </button>`;
  }

  // Preset Trial's curse (cuddle-curses.js): the stage's last guess is a
  // pick from a short list instead of tiles. A tap selects a word; "Lock
  // in" plays it, since a wrong pick ends the run.
  let presetSelection = { key: "", word: "" };
  // The Level-Up stop's picks before they're confirmed: { key, picks: [] }
  // (key: the offer they belong to).
  let levelPickSelection = { key: "", picks: [] };
  // The pick folded away ("Hide list"), so the guesses above can be read;
  // per pick, so a new pick opens unfolded.
  let presetHiddenKey = "";

  // A trial's words the player has crossed out by hand (nothing is crossed
  // out for them: telling which ones the guesses ruled out is the trial).
  // Kept on the run for this stage, and shared with the list above the
  // board (cuddle-clues.js).
  function presetStruckKey(state) {
    return `${state.runId || ""}:${state.round || 0}:${state.secret || ""}`;
  }

  function presetStruck() {
    const state = currentState();
    const record = state && state.umtPresetStruck;
    return record && record.key === presetStruckKey(state) && Array.isArray(record.words) ? record.words : [];
  }

  function togglePresetStruck(word) {
    const state = currentState();
    if (!state || !word) return;
    const words = presetStruck().slice();
    const at = words.indexOf(word);
    if (at >= 0) words.splice(at, 1);
    else words.push(word);
    state.umtPresetStruck = { key: presetStruckKey(state), words };
    if (words.includes(presetSelection.word)) presetSelection = { key: presetSelection.key, word: "" };
    try { game.save(); } catch (_error) { /* next save */ }
  }

  function renderPresetPick(pick) {
    if (presetSelection.key !== pick.key) presetSelection = { key: pick.key, word: "" };
    const chosen = presetSelection.word;
    const struck = presetStruck();
    const early = typeof game.presetPickIsEarly === "function" && game.presetPickIsEarly();
    // Each word: cross it out (or back in) on the left, pick it on the right.
    const words = pick.words.map(word => {
      const out = struck.includes(word);
      return `<div class="cuddle-preset-row${out ? " is-struck" : ""}${word === chosen ? " is-selected" : ""}">`
        + `<button type="button" class="cuddle-preset-strike" data-action="preset-strike" data-word="${escapeHtml(word)}" aria-pressed="${out ? "true" : "false"}" aria-label="${out ? `Bring ${escapeHtml(word)} back` : `Cross out ${escapeHtml(word)}`}">${out ? "↺" : "✕"}</button>`
        + `<button type="button" class="cuddle-preset-word${word === chosen ? " is-selected" : ""}" data-action="preset-select" data-word="${escapeHtml(word)}" aria-pressed="${word === chosen ? "true" : "false"}"${out ? " disabled" : ""} aria-label="Pick ${escapeHtml(word)}">`
        + word.split("").map(letter => `<span>${escapeHtml(letter)}</span>`).join("")
        + `</button></div>`;
    }).join("");
    const left = pick.words.length - pick.words.filter(word => struck.includes(word)).length;
    if (presetHiddenKey === pick.key) {
      return `
      <section class="cuddle-hand-panel cuddle-preset-pick is-folded" aria-label="The answer pick, hidden">
        <div class="cuddle-preset-fold">
          <span><b>Your final pick is waiting</b>${chosen ? ` · ${escapeHtml(chosen)} selected` : ` · ${left} word${left === 1 ? "" : "s"} left`}</span>
          <button type="button" class="cuddle-btn cuddle-btn-primary" data-action="preset-show">Show the list</button>
        </div>
      </section>`;
    }
    return `
      <section class="cuddle-hand-panel cuddle-preset-pick" aria-labelledby="cuddlePresetTitle">
        <div class="cuddle-preset-top">
          <h3 id="cuddlePresetTitle">Pick a word</h3>
          <button type="button" class="cuddle-preset-hide" data-action="preset-hide" aria-label="Hide the list to see your guesses">Hide list</button>
        </div>
        <div class="cuddle-preset-words">${words}</div>
        <button type="button" class="cuddle-btn cuddle-btn-primary cuddle-preset-lock" data-action="preset-lock"${chosen ? "" : " disabled"}>${chosen ? `Lock in ${escapeHtml(chosen)}` : "Lock in a word"}</button>
        ${early ? `<button type="button" class="cuddle-btn cuddle-btn-ghost cuddle-preset-back" data-action="preset-back">Keep guessing</button>` : ""}
      </section>`;
  }

  // A Pair trial (cuddle-curses.js): no typing. Each guess is one of two
  // words from the list; after it, two more words or the answer pick.
  function renderPairPanel(panel) {
    const pay = item => `+${item.points} points, +$${item.money}`;
    if (panel.phase === "pair") {
      // Each word as five small tiles. The ones a challenge or curse marks
      // on this guess (outlined on the board too) sit on a purple tile.
      let marked = null;
      try {
        marked = typeof game.maskSpanPreview === "function" ? game.maskSpanPreview() : null;
      } catch {
        marked = null;
      }
      const cols = marked && Array.isArray(marked.indices) ? marked.indices : [];
      const tiles = word => word.split("").map((letter, index) =>
        `<i class="cuddle-pair-tile${cols.includes(index) ? " is-marked" : ""}">${escapeHtml(letter)}</i>`).join("");
      const words = panel.pair.map(item => `<button type="button" class="cuddle-pair-word" data-action="pair-word" data-word="${escapeHtml(item.word)}"`
        + ` aria-label="Play ${escapeHtml(item.word)}"><span class="cuddle-pair-tiles" aria-hidden="true">${tiles(item.word)}</span>${item.listed ? `<small>on the list</small>` : ""}</button>`).join("");
      return `
      <section class="cuddle-hand-panel cuddle-pair-panel" aria-labelledby="cuddlePairTitle">
        <div class="cuddle-pair-head">
          <h3 id="cuddlePairTitle">Guess ${panel.guess}: play one of these words</h3>
          <p>If it's the answer, you pass: ${pay(panel.payNow)}.</p>
        </div>
        <div class="cuddle-pair-words">${words}</div>
        <button type="button" class="cuddle-btn cuddle-btn-ghost cuddle-pair-redraw" data-action="pair-redraw"${panel.mulligans > 0 ? "" : " disabled"}>Mulligan: 2 new words <span>${panel.mulligans} left</span></button>
      </section>`;
    }
    return `
      <section class="cuddle-hand-panel cuddle-pair-panel" aria-labelledby="cuddlePairTitle">
        <div class="cuddle-pair-head">
          <h3 id="cuddlePairTitle">Read the board. What next?</h3>
          <p>Pick the answer from the list now: a right pick passes for ${pay(panel.payNow)}. A wrong pick ends the run.</p>
        </div>
        <div class="cuddle-pair-actions">
          <button type="button" class="cuddle-btn cuddle-btn-primary" data-action="pair-pick">Pick the answer <span>${pay(panel.payNow)}</span></button>
          <button type="button" class="cuddle-btn" data-action="pair-next">Show two more words <span>${panel.lastProbe ? "then you must pick" : `pass then pays ${pay(panel.payNext)}`}</span></button>
        </div>
      </section>`;
  }

  function renderHand(state, rules) {
    const presetPick = state.status === "playing" && typeof game.presetPick === "function" ? game.presetPick() : null;
    if (presetPick) return renderPresetPick(presetPick);
    const pairPanel = state.status === "playing" && typeof game.presetPairPanel === "function" ? game.presetPairPanel() : null;
    if (pairPanel) return renderPairPanel(pairPanel);
    const unlimitedMulligans = typeof game.hasUnlimitedMulligans === "function" && game.hasUnlimitedMulligans();
    // A one-mulligan-per-guess limit (Steady Hand, Locked Opener): the
    // button shows 1 (0 once used, or if none are left), in red.
    const mulliganCap = typeof game.mulliganWindowCap === "function" ? game.mulliganWindowCap() : null;
    const mulligansShown = mulliganCap == null
      ? state.mulligansLeft
      : unlimitedMulligans ? mulliganCap : Math.min(mulliganCap, state.mulligansLeft);
    const limit = game.getMulliganLimit();
    const groups = groupedHand(state);
    const vowels = groups.vowels.map(group => renderHandCard(group, state, limit)).join("");
    const consonants = groups.consonants.map(group => renderHandCard(group, state, limit)).join("");
    const submit = game.canSubmit();
    const isPlaying = state.status === "playing";
    const isMulliganMode = isPlaying && actionMode === "mulligan";
    const showSubmitRow = isPlaying && (actionMode === "play" || isMulliganMode);
    const selectedCount = selectedCards.size;
    const mulliganValid = selectedCount >= 1 && selectedCount <= limit;
    // The deck beside Mulligan (cuddle-deck-fx.js deals tiles out of it).
    const deck = window.CuddleDeckFx
      ? window.CuddleDeckFx.deckHtml((state.deck || []).length, `${state.runId || "run"}:${state.round || 0}:${(state.usedSecrets || []).length}`)
      : "";
    return `
      <section class="cuddle-hand-panel">
        ${showSubmitRow ? `
          <div class="cuddle-submit-row ${isMulliganMode ? "is-mulligan-mode" : ""}${deck ? " has-deck" : ""}">
            ${deck}
            ${isMulliganMode ? `
              <button class="cuddle-btn cuddle-btn-primary cuddle-mulligan cuddle-mulligan-confirm" data-action="confirm-mulligan" ${mulliganValid ? "" : "disabled"}>
                Confirm mulligan <span class="cuddle-mulligan-count"><b>${selectedCount}</b>/${limit} selected</span>
              </button>
              <button class="cuddle-btn cuddle-backspace" data-action="cancel-mode" aria-label="Cancel mulligan" title="Cancel mulligan">✕</button>
            ` : `
              <button class="cuddle-btn cuddle-mulligan${mulliganCap != null ? " is-capped" : ""}" data-action="mulligan-mode" ${mulligansShown > 0 || (unlimitedMulligans && mulliganCap == null) ? "" : "disabled"}
                title="${mulliganCap != null ? `Only one mulligan on this guess (a challenge): ${mulliganCap ? "1 left" : "used"}. ${state.mulligansLeft} left in all.` : `Mulligan: ${unlimitedMulligans ? "unlimited" : `${state.mulligansLeft} left`}, up to ${rules.mulliganSize} cards`}">
                Mulligan <span>${mulliganCap == null && unlimitedMulligans ? "&infin;" : mulligansShown}</span>
              </button>
              <button class="cuddle-btn cuddle-btn-primary cuddle-submit" data-action="submit" ${submit.ok ? "" : "disabled"}>Submit word</button>
              <button class="cuddle-btn cuddle-backspace" data-action="backspace" ${state.draft.length ? "" : "disabled"}
                aria-label="Delete the last drafted card" title="Delete last letter">⌫</button>
            `}
          </div>` : ""}
        <div class="cuddle-hand" aria-label="Letter card hand">
          <div class="cuddle-hand-row cuddle-hand-vowels" aria-label="Bold, always-available vowels">${vowels}</div>
          <div class="cuddle-hand-row cuddle-hand-consonants" aria-label="Consonants">${consonants || `<p class="cuddle-draft-empty">No consonant cards are currently available.</p>`}</div>
        </div>
      </section>`;
  }

  /* UMT_CUDDLE_SINGLEPLAYER_V2: ROUND INTRO START */
  function renderRoundIntroOverlay(state) {
    const target = game.getTarget();
    const needed = Math.max(0, target - state.score);
    const totalRounds = window.CuddleEngine.THRESHOLDS.length;
    const modifications = typeof game.getCurrentModifications === "function"
      ? game.getCurrentModifications()
      : game.getUpgradeSummary();
    return `
      <div class="cuddle-overlay" role="dialog" aria-modal="true" aria-labelledby="cuddleRoundIntroTitle">
        <section class="cuddle-modal cuddle-round-intro">
          <span class="cuddle-modal-kicker">ROUND ${state.round} OF ${totalRounds}</span>
          <h2 id="cuddleRoundIntroTitle">Ready for round ${state.round}</h2>
          <button class="cuddle-btn cuddle-btn-primary cuddle-round-start" data-action="start-round">Start round ${state.round}</button>
          <p>Solve the fixed secret and finish the round at or above the next score target.</p>
          <div class="cuddle-round-intro-stats">
            <div><span>Current points</span><strong>${state.score}</strong></div>
            <div><span>Next target</span><strong>${target}</strong></div>
            <div><span>Still needed</span><strong>${needed}</strong></div>
          </div>
          <div class="cuddle-round-modifications">
            <h3>Current modifications</h3>
            <ul>${modifications.map(line => `<li>${escapeHtml(line)}</li>`).join("")}</ul>
          </div>
        </section>
      </div>`;
  }

  function renderStateOverlay(state) {
    if (state.status === "bossChoice") return renderBossChoiceOverlay(state);
    if (state.status === "playing" && state.roundIntroPending) return renderRoundIntroOverlay(state);
    if (state.status === "questReward") return renderQuestRewardOverlay(state);
    if (state.status === "upgrade") return renderUpgradeOverlay(state);
    if (state.status === "lost") return renderEndOverlay(state, false);
    if (state.status === "won") return renderEndOverlay(state, true);
    return "";
  }

  // Every boss choice shows its permanent reward, including the final boss.
  // Bosses never add a second ordinary post-round reward.
  // The curse a boss leaves on the run once it's beaten -- its own power,
  // on one or two of the first guesses of every later stage (see
  // cuddle-stability-v2.js commitBossCurse and the engine's _clearBoss).
  // The final boss has none: no stage follows it.
  function bossCurseNote(option, isFinal) {
    if (!option || isFinal) return "";
    const info = typeof window.CuddleRebalanceV5?.burdenInfo === "function"
      ? window.CuddleRebalanceV5.burdenInfo(option.curseId || option.id)
      : null;
    if (!info) return "";
    // Mirrors pickRatchetGuessIndices: the first boss's curse claims one of
    // the first three guesses, the second's two of the first four.
    const later = Number(currentState()?.bossesCleared || 0) >= 1;
    const where = later ? "Two of your first four guesses" : "One of your first three guesses";
    return `${where} in every stage: ${info[1].charAt(0).toLowerCase()}${info[1].slice(1)}`;
  }
  function renderBossChoiceOverlay(state) {
    const options = state.bossOffer || [];
    const isFinal = options.some(option => option.gate === "final");
    return `
      <div class="cuddle-overlay" role="dialog" aria-modal="true" aria-labelledby="cuddleBossTitle">
        <section class="cuddle-modal cuddle-modal-wide cuddle-boss-modal">
          <span class="cuddle-modal-kicker">${isFinal ? "FINAL BOSS" : "BOSS ROUND"}</span>
          <h2 id="cuddleBossTitle">${isFinal ? "One last secret" : "Choose your boss"}</h2>
          <p>${isFinal
            ? "Beat this round to win the run."
            : "Beat a boss to choose 1 of 3 legendary rewards."}</p>
          <div class="cuddle-choice-grid">
            ${options.map(option => bossCardMarkup(option, isFinal)).join("")}
          </div>
        </section>
      </div>`;
  }

  // A boss card keeps its name and its rule; what you win and what skipping
  // it costs sit behind two icons (a plus and a minus) that open a short
  // note when tapped, so the cards stay light to scan. Fighting is its own
  // button now that tapping the card opens those notes instead.
  const BURDEN_ICON = Object.freeze({
    countOnly: "numbers", delayedFeedback: "hourglass", hideFeedback: "seeNoEvil",
    hiddenMargins: "fog", blueMode: "blueDot", fakeFeedback: "liar", arrowMode: "compass", quickMode: "stopwatch",
    noMulligans: "noEntry", shortHand: "hand", questTrial: "clipboard",
    presetWordsTrial: "scroll", questEndurance: "runner"
  });
  let bossTraitOpen = { bossId: null, trait: null };

  function rewardIconFile(id) {
    const art = window.CuddleBadgeArt;
    if (art && art.has(id)) return art.url(id);
    const slug = String(id || "gift").replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
    return `cuddle/icons/reward-${slug || "gift"}.svg`;
  }

  function iconSvgFor(name) {
    return window.CuddleIcons ? window.CuddleIcons.svg(name) : "";
  }

  // The boss stop's own icon from the map (cuddle-worlds.js), so a boss
  // card looks like the stop you chose. The reward-icon passes skip boss
  // cards, so nothing redraws it.
  function bossCardIcon(isFinal, option) {
    const worlds = window.CuddleWorlds;
    return worlds && typeof worlds.iconSvg === "function"
      ? worlds.iconSvg(isFinal ? "final" : "boss")
      : escapeHtml(option.icon || "💀");
  }

  function bossCardMarkup(option, isFinal) {
    const id = String(option.id);
    // A boss's reward is no longer its own: beating any boss opens a pick
    // of three Legendary rewards, so the card shows only its curse.
    const reward = null;
    // Bosses no longer leave a curse behind, so the card shows no (−).
    const burden = "";
    const open = bossTraitOpen.bossId === id ? bossTraitOpen.trait : null;
    const bonus = reward ? pendingSynergyFor(reward.id) : null;
    const trait = (kind, label, iconHtml, extraClass = "") => `
      <button type="button" class="umt-boss-trait is-${kind}${open === kind ? " is-open" : ""}${extraClass}"
        data-boss-trait="${kind}" data-boss-trait-for="${escapeHtml(id)}" aria-expanded="${open === kind}"
        aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
        <span class="umt-boss-trait-art">${iconHtml}</span>
        <span class="umt-boss-trait-sign" aria-hidden="true">${kind === "reward" ? "+" : "−"}</span>
      </button>`;
    let info = "";
    if (open === "reward" && reward) {
      info = `<div class="umt-boss-trait-info is-reward" role="note">
          <b>Win: ${escapeHtml(reward.title)}</b>
          <span>${goldenMoney(escapeHtml(window.CuddleSkillTree?.pickText?.(game, reward.id) || reward.description))}</span>
          ${interactionBonusDetail(reward.id, true)}
        </div>`;
    } else if (open === "burden" && burden) {
      info = `<div class="umt-boss-trait-info is-burden" role="note">
          <b>Curse, for the rest of the run</b>
          <span>${escapeHtml(burden)}</span>
        </div>`;
    }
    const rewardArt = reward
      ? `<img src="${rewardIconFile(reward.id)}" alt="" onerror="this.onerror=null;this.src='cuddle/icons/reward-gift.svg'">`
      : "";
    return `
      <div class="cuddle-choice cuddle-boss-choice" data-boss-id="${escapeHtml(id)}">
        <span class="cuddle-choice-icon umt-boss-card-icon">${bossCardIcon(isFinal, option)}</span>
        <strong>${escapeHtml(option.title)}</strong>
        <small>${goldenMoney(escapeHtml(option.description))}</small>
        <div class="umt-boss-traits">
          ${reward ? trait("reward", `Reward: ${reward.title}. Tap to read.`, rewardArt, bonus ? " has-bonus" : "") : ""}
          ${burden ? trait("burden", "Its curse for the rest of the run. Tap to read.", iconSvgFor(BURDEN_ICON[option.curseId || id] || "skull")) : ""}
          ${bonus ? interactionBonusBadge(reward.id, true) : ""}
        </div>
        ${info}
        <button type="button" class="cuddle-btn cuddle-btn-primary umt-boss-fight" data-boss-id="${escapeHtml(id)}">Fight ${escapeHtml(option.title)}</button>
      </div>`;
  }
  /* UMT_CUDDLE_SINGLEPLAYER_V2: ROUND INTRO END */
  function renderQuestRewardOverlay(state) {
    const history = Array.isArray(state.history) ? state.history : [];
    const entry = history[history.length - 1] || null;
    const stampKey = `${state.runId || ""}:${state.round}:${history.length}`;
    const reducedMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (stampKey !== questStampKey) {
      questStampKey = stampKey;
      questStampUntil = reducedMotion ? 0 : Date.now() + QUEST_STAMP_MS;
    }
    const stamping = Date.now() < questStampUntil;
    // Every render rebuilds the overlay; carrying the elapsed time in as a
    // negative delay keeps a mid-stamp re-render from restarting it.
    const stampAt = stamping ? Math.max(0, Date.now() - (questStampUntil - QUEST_STAMP_MS)) : 0;
    const quest = entry && entry.questComplete && entry.questId
      ? (window.CuddleQuestBook?.QUESTS || []).find(item => item && item.id === entry.questId)
      : null;
    const stamp = stamping
      ? `<div class="cuddle-quest-stamp" aria-hidden="true">`
        + `<span class="cuddle-quest-stamp-mark"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>`
        + `<b>Quest complete</b>`
        + (quest && quest.title ? `<small>${escapeHtml(quest.title)}</small>` : "")
        + `</div>`
      : "";
    return `
      <div class="cuddle-overlay${stamping ? " is-quest-stamping" : ""}"${stamping ? ` style="--qs-at:-${stampAt}ms"` : ""} role="dialog" aria-modal="true" aria-labelledby="cuddleRewardTitle">
        ${stamp}
        <section class="cuddle-modal cuddle-modal-wide cuddle-compact-cards">
          <h2 id="cuddleRewardTitle">Quest reward</h2>
          <div class="cuddle-choice-grid">
            ${state.questRewardChoices.map(reward => `
              <button class="cuddle-choice" data-reward-id="${escapeHtml(reward.id)}">
                <span class="cuddle-choice-icon">${escapeHtml(reward.icon || "✨")}</span>
                <strong>${escapeHtml(reward.title)}</strong>
                <small>${goldenMoney(escapeHtml(reward.description))}</small>
                ${interactionBonusBadge(reward.id)}
                ${interactionBonusDetail(reward.id)}
              </button>`).join("")}
          </div>
          <button class="cuddle-btn cuddle-btn-ghost" data-action="refresh-rewards" ${state.questRewardRefreshesLeft > 0 ? "" : "disabled"}>
            Refresh choices (${state.questRewardRefreshesLeft})
          </button>
        </section>
      </div>`;
  }

  // Skipping an ordinary reward (cuddle-strategies.js): +40 points or +$25,
  // or both with Monk's Vow.
  // Black Market (cuddle-new-badges.js): $50 for a random badge, once a
  // reward screen, on top of the pick.
  function marketRow() {
    const badges = window.CuddleNewBadges;
    const offer = badges && typeof badges.marketOffer === "function" ? badges.marketOffer(game) : null;
    if (!offer) return "";
    return `<div class="umt-skip-row umt-market-row"><button class="cuddle-btn cuddle-btn-ghost umt-skip-btn is-money" data-action="buy-random-badge"${offer.affordable ? "" : " disabled"}>Black Market: a random badge for $${offer.price}</button>`
      + `<small>${offer.affordable ? "On top of the reward you pick." : `You have $${offer.wallet}.`}</small></div>`;
  }

  function skipRow() {
    if (typeof game.canSkipUpgrade !== "function" || !game.canSkipUpgrade()) return "";
    const S = window.CuddleStrategies;
    // A level-up screen's skip pays less than a new badge's.
    const pay = S && typeof S.skipPay === "function" ? S.skipPay(game) : { points: 40, money: 15, vow: false };
    const points = pay.points;
    const money = pay.money;
    // Clean Slate (cuddle-new-badges.js): a skip also levels up a badge.
    const slate = window.CuddleNewBadges && window.CuddleNewBadges.hasCleanSlate && window.CuddleNewBadges.hasCleanSlate(game)
      ? `<small>Clean Slate: skipping also levels up ${window.CuddleNewBadges.cleanSlateCount && window.CuddleNewBadges.cleanSlateCount(game) >= 2 ? "two" : "one"} of your badges.</small>` : "";
    if (pay.vow) {
      return `<div class="umt-skip-row"><button class="cuddle-btn cuddle-btn-ghost umt-skip-btn" data-action="skip-upgrade" data-skip-kind="both">Skip: +${points} points and +$${money}</button><small>Monk's Vow: a skip pays both.</small>${slate}</div>`;
    }
    return `<div class="umt-skip-row">
            <button class="cuddle-btn cuddle-btn-ghost umt-skip-btn" data-action="skip-upgrade" data-skip-kind="points">Skip: +${points} points</button>
            <button class="cuddle-btn cuddle-btn-ghost umt-skip-btn is-money" data-action="skip-upgrade" data-skip-kind="money">Skip: +$${money}</button>
            ${slate}
          </div>`;
  }

  // Level-ups (an after-stage level turn, the Level-Up stop, a Hard Trial's
  // or Duel's level-ups): a list, not badge cards, so it never looks like
  // picking a new badge. Each row is a badge you hold: its level now, an
  // arrow, the level it would reach and what that level does. You have
  // one or more level-ups to hand out, all at once from the same list:
  // tap a row to give it one, tap it again for a second (when it can take
  // it). No new offer is drawn between them.
  function levelUpNode(choice) {
    const tree = window.CuddleSkillTree;
    if (!tree) return null;
    return (typeof tree.findNode === "function" && (tree.findNode(choice.key || choice.id) || tree.findNode(choice.id)))
      || (typeof tree.findNodeByName === "function" ? tree.findNodeByName(choice.title) : null)
      || null;
  }

  function levelUpLevel(node) {
    try { return node ? Number(window.CuddleSkillTree.level(game, node)) || 0 : 0; } catch (_error) { return 0; }
  }

  // Whether this offer is level-ups only: every choice a badge you hold
  // that can still go up.
  function isLevelUpScreen(state) {
    if (!state || state.status !== "upgrade" || state.upgradePhase !== "round") return false;
    if (state.legendaryOffer || state.umtEventPick) return false;
    const stop = state.umtLevelStop;
    const choices = Array.isArray(state.upgradeChoices) ? state.upgradeChoices : [];
    if (!choices.length) return false;
    if (stop && stop.picker) return true;
    if (stop && stop.badgeFirst && Number(stop.pick) <= 1) return false;
    // A level-up turn says so itself: a Trial's or Duel's level-ups after
    // its badge, or the after-stage turn (cuddle-reward-rhythm.js).
    if (stop && stop.badgeFirst) return true;
    const rhythm = window.CuddleRewardRhythm && typeof window.CuddleRewardRhythm.shown === "function"
      ? window.CuddleRewardRhythm.shown(state) : null;
    if (rhythm === "level") return true;
    return choices.every(choice => {
      const node = levelUpNode(choice);
      const level = levelUpLevel(node);
      return Boolean(node) && level > 0 && level < Math.max(1, Number(node.maxLevel) || 1);
    });
  }

  function levelStopKey(state) {
    const stop = state.umtLevelStop || {};
    return [state.runId || "", state.round || 0, state.secret || "", (stop.done || []).join(","),
      (state.upgradeChoices || []).map(choice => choice.key).join(",")].join(":");
  }

  // The level-ups handed out so far on this screen (a key per level-up, so
  // a badge given two shows up twice).
  function levelPickerSelection(state) {
    const key = levelStopKey(state);
    if (levelPickSelection.key !== key) levelPickSelection = { key, picks: [] };
    const offered = new Set((state.upgradeChoices || []).map(choice => String(choice.key)));
    levelPickSelection.picks = levelPickSelection.picks.filter(pick => offered.has(pick));
    return levelPickSelection.picks;
  }

  function levelPickerRemaining(state) {
    const stop = state.umtLevelStop;
    if (!stop) return 1;
    const owed = Math.max(1, (Number(stop.of) || 1) - (Number(stop.pick) || 1) + 1);
    // Never more than the offered badges can take (a badge with one level
    // left takes one), or the screen could never be completed.
    const room = (state.upgradeChoices || []).reduce((sum, choice) => sum + levelRoom(choice), 0);
    return room > 0 ? Math.min(owed, room) : owed;
  }

  // How many more levels this badge can take on this screen.
  function levelRoom(choice) {
    const node = levelUpNode(choice);
    return Math.max(0, Math.max(1, Number(node && node.maxLevel) || 1) - levelUpLevel(node));
  }

  // What a level-up changes, in the badge's own words: the text of the
  // level it has now against the one it would reach, word by word. Words
  // that go are crossed out, words that come in are green, the rest is
  // plain ("Hold [1] 2 more consonants"). When the two say too little in
  // common for that to read well, it's "Now: ..." and "Next: ..." instead.
  function levelChangeHtml(from, to) {
    const plain = text => goldenMoney(escapeHtml(String(text || "")));
    const a = String(from || "").trim();
    const b = String(to || "").trim();
    if (!a) return plain(b);
    if (a === b) return plain(b);
    // Words, with a closing full stop or comma as a token of its own.
    const words = text => text.match(/[^\s.,;:!?]+(?:[.,;:!?](?=\S))*[^\s.,;:!?]*|[.,;:!?]/g) || [];
    const x = words(a);
    const y = words(b);
    // "consonant" and "consonants" are the same word here.
    const alike = (p, q) => p === q || p.replace(/s$/i, "") === q.replace(/s$/i, "");
    // Longest common run of words (LCS), then walk it.
    const dp = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
    for (let i = x.length - 1; i >= 0; i -= 1) {
      for (let j = y.length - 1; j >= 0; j -= 1) {
        dp[i][j] = alike(x[i], y[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const same = dp[0][0];
    if (same < Math.max(2, Math.ceil(Math.max(x.length, y.length) * 0.45))) {
      return `<span class="cuddle-lvl-now"><b>Now:</b> ${plain(a)}</span><span class="cuddle-lvl-next"><b>Next:</b> ${plain(b)}</span>`;
    }
    const parts = [];
    let gone = [];
    let added = [];
    const flush = () => {
      if (gone.length) parts.push(`<del class="cuddle-lvl-old">${escapeHtml(gone.join(" "))}</del>`);
      if (added.length) parts.push(`<ins class="cuddle-lvl-new">${escapeHtml(added.join(" "))}</ins>`);
      gone = [];
      added = [];
    };
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && alike(x[i], y[j])) {
        flush();
        parts.push(escapeHtml(y[j]));
        i += 1;
        j += 1;
      } else if (j < y.length && (i >= x.length || dp[i][j + 1] >= dp[i + 1][j])) {
        added.push(y[j]);
        j += 1;
      } else {
        gone.push(x[i]);
        i += 1;
      }
    }
    flush();
    // Spaces between words, none before a full stop or comma.
    return parts.reduce((out, part) => out + (out && !/^[.,;:!?]$/.test(part) ? " " : "") + part, "");
  }

  function renderLevelUpgrade(state) {
    const tree = window.CuddleSkillTree;
    const art = window.CuddleBadgeArt;
    const picks = levelPickerSelection(state);
    const total = levelPickerRemaining(state);
    const stop = state.umtLevelStop || null;
    const rows = (state.upgradeChoices || []).map(choice => {
      const node = levelUpNode(choice);
      const title = (node && node.title) || choice.title || "";
      const level = levelUpLevel(node);
      const max = Math.max(1, Number(node && node.maxLevel) || 1);
      const given = picks.filter(pick => pick === String(choice.key)).length;
      const target = Math.min(max, level + Math.max(1, given));
      const text = node && tree && typeof tree.levelText === "function" ? tree.levelText(node, target) : (choice.description || "");
      const was = node && tree && typeof tree.levelText === "function" && level > 0 ? tree.levelText(node, level) : "";
      const icon = node && art && art.has(node.id) ? art.img(node.id) : `<span>${escapeHtml(choice.icon || "⬆️")}</span>`;
      const tier = String((node && node.tier) || choice.tier || "common").toLowerCase();
      const pips = given ? `<span class="cuddle-lvl-given" aria-hidden="true">${"<i></i>".repeat(given)}</span>` : "";
      return `
        <button type="button" class="cuddle-lvl-row is-${escapeHtml(tier)}${given ? " is-picked" : ""}" data-action="level-pick" data-key="${escapeHtml(choice.key)}"
          aria-pressed="${given > 0}" aria-label="${escapeHtml(title)}: level ${level} to level ${target}${given ? `, ${given} level-up${given === 1 ? "" : "s"} given` : ""}">
          <span class="cuddle-lvl-icon">${icon}</span>
          <span class="cuddle-lvl-main">
            <strong>${escapeHtml(title)}</strong>
            <small class="cuddle-lvl-text">${levelChangeHtml(was, text)}</small>
          </span>
          <span class="cuddle-lvl-step" aria-hidden="true">
            <span class="cuddle-lvl-cap">Level</span>
            <span class="cuddle-lvl-nums"><b class="cuddle-lvl-from">${level}</b><span class="cuddle-lvl-arrow">➜</span><b class="cuddle-lvl-to">${target}</b></span>
            <span class="cuddle-lvl-cap">${target >= max ? "max" : `of ${max}`}</span>
          </span>
          ${pips}
        </button>`;
    }).join("");
    const left = total - picks.length;
    const ready = left === 0;
    const kicker = stop && stop.picker ? "LEVEL-UP STOP" : stop && stop.badgeFirst ? "LEVEL-UPS" : "UPGRADE";
    const heading = total > 1 ? `Hand out ${total} level-ups` : "Level up a badge";
    const lead = total > 1
      ? "Tap a badge to give it a level, tap it again for a second one."
      : "Tap the badge to level up.";
    const refreshCost = typeof game.getUpgradeRefreshCost === "function" ? game.getUpgradeRefreshCost() : null;
    const canRefresh = refreshCost !== null && (refreshCost === 0 || Number(state.cuddleMoney) >= refreshCost);
    const refresh = refreshCost === null ? ""
      : `<button class="cuddle-btn cuddle-btn-ghost cuddle-lvl-refresh" data-action="refresh-upgrades" ${canRefresh && !picks.length ? "" : "disabled"}>${refreshCost === 0 ? "Other badges (free)" : `Other badges ($${refreshCost})`}</button>`;
    return `
      <div class="cuddle-overlay" role="dialog" aria-modal="true" aria-labelledby="cuddleUpgradeTitle">
        <section class="cuddle-modal cuddle-modal-wide cuddle-upgrade-modal cuddle-lvl-modal">
          <div class="cuddle-lvl-head">
            <div>
              <span class="cuddle-modal-kicker">${kicker}</span>
              <h2 id="cuddleUpgradeTitle">${heading}</h2>
            </div>
            <span class="cuddle-upgrade-wallet" data-upgrade-wallet aria-label="Money: $${Number(state.cuddleMoney || 0)}">
              <span>Money</span><b>$${Number(state.cuddleMoney || 0).toLocaleString()}</b>
            </span>
          </div>
          <p class="cuddle-lvl-lead">${lead}</p>
          <div class="cuddle-lvl-bar">
            <div class="cuddle-lvl-count" aria-live="polite">${Array.from({ length: total }, (_v, index) => `<i class="${index < picks.length ? "is-on" : ""}"></i>`).join("")}<span>${ready ? "All handed out" : `${left} left`}</span></div>
            ${badgesButton()}
          </div>
          <div class="cuddle-lvl-list">${rows}</div>
          <button type="button" class="cuddle-btn cuddle-btn-primary cuddle-level-go" data-action="level-pick-go"${ready ? "" : " disabled"}>
            ${ready ? "Level up" : `Pick ${left} more`}
          </button>
          ${skipRow()}
          ${refresh}
        </section>
      </div>`;
  }

  function renderUpgradeOverlay(state) {
    if (isLevelUpScreen(state)) return renderLevelUpgrade(state);
    const milestone = state.upgradePhase === "milestone";
    const startingRewards = state.upgradePhase === "difficultyStart";
    const refreshCost = typeof game.getUpgradeRefreshCost === "function"
      ? game.getUpgradeRefreshCost()
      : null;
    const canRefresh = refreshCost !== null
      && (refreshCost === 0 || Number(state.cuddleMoney) >= refreshCost);
    const refreshLabel = refreshCost === 0
      ? "Refresh choices (free)"
      : refreshCost === null
        ? "Refresh unavailable"
        : `Refresh choices ($${refreshCost})`;
    const waystone = typeof game.isWaystoneUpgrade === "function" && game.isWaystoneUpgrade();
    const legendary = Boolean(state.legendaryOffer);
    // Wide Margins adds its extra choices at the end of an ordinary offer:
    // those cards carry a small mark saying where they came from.
    const wideExtra = legendary || startingRewards ? 0 : Math.min(2, Number(state.cuddleBonuses?.wideChoice || 0));
    const wideFrom = state.upgradeChoices.length - wideExtra >= 2 ? state.upgradeChoices.length - wideExtra : Infinity;
    // An event's choose-one-of-three (cuddle-expanded-stages.js).
    const eventPick = waystone && state.umtEventPick ? state.umtEventPick : null;
    const eventTier = eventPick ? String(eventPick.tier || "").replace(/^./, c => c.toUpperCase()) : "";
    const kicker = eventPick
      ? (eventPick.kicker || `EVENT · ${String(eventPick.title || "").toUpperCase()}`)
      : legendary
      ? "BOSS DEFEATED"
      : milestone
      ? `POINTS MILESTONE · ${state.upgradeMilestone}`
      : startingRewards
        ? "STARTING REWARDS"
        : state.umtLevelStop
          ? (state.umtLevelStop.badgeFirst
            ? `LEVEL-UPS · ${state.umtLevelStop.pick - 1} OF ${state.umtLevelStop.of - 1}`
            : `LEVEL-UPS · ${state.umtLevelStop.pick} OF ${state.umtLevelStop.of}`)
        : waystone
          ? "NEW BADGE"
          // An ordinary after-stage pick: just its heading.
          : "";
    // The after-stage pick takes turns (cuddle-reward-rhythm.js): a level
    // for a badge you hold, then a new badge.
    const rhythm = window.CuddleRewardRhythm ? window.CuddleRewardRhythm.shown(state) : null;
    // Whether the choices are new badges, level-ups of badges you hold, or
    // both, so the heading says which (a Trial's or Duel's pick can mix them).
    const tree = window.CuddleSkillTree;
    const held = choice => {
      const node = tree && typeof tree.findNode === "function"
        ? (tree.findNode(choice.key || choice.id) || (typeof tree.findNodeByName === "function" ? tree.findNodeByName(choice.title) : null))
        : null;
      try { return Boolean(node && Number(tree.level(game, node)) > 0); } catch (_error) { return false; }
    };
    const heldCount = state.upgradeChoices.filter(held).length;
    const pickWhat = (prefix) => heldCount === 0
      ? `Choose ${prefix} badge`
      : heldCount === state.upgradeChoices.length
        ? `Level up ${prefix} badge`
        : `Choose ${prefix} badge or level-up`;
    const article = word => (/^[AEIOU]/.test(word) ? "an" : "a");
    const heading = eventPick
      ? pickWhat(`${article(eventTier)} ${eventTier}`)
      : legendary
      ? "Choose a legendary reward"
      : milestone
      ? pickWhat("a bonus")
      : startingRewards
        ? "Choose a starting reward"
        : state.umtLevelStop
          ? "Level up a badge"
        : waystone && !eventPick
          ? "Choose a new badge"
        : rhythm === "level"
          ? "Level up a badge"
          : rhythm === "new"
            ? "Choose a new badge"
            : "Improve the run";
    // The solved word now shows on the cash-out just before this screen,
    // so an ordinary round's reward screen goes straight to the choices.
    const body = milestone
      ? `Your total score reached ${state.upgradeMilestone}. This choice is in addition to the round reward.`
      : startingRewards
        ? "Pick a reward to begin the run with."
        : "";
    return `
      <div class="cuddle-overlay" role="dialog" aria-modal="true" aria-labelledby="cuddleUpgradeTitle">
        <section class="cuddle-modal cuddle-modal-wide cuddle-upgrade-modal cuddle-compact-cards">
          <span class="cuddle-upgrade-wallet" data-upgrade-wallet aria-label="Money: $${Number(state.cuddleMoney || 0)}">
            <span>Money</span><b>$${Number(state.cuddleMoney || 0).toLocaleString()}</b>
          </span>
          ${kicker ? `<span class="cuddle-modal-kicker">${kicker}</span>` : ""}
          <h2 id="cuddleUpgradeTitle">${heading}</h2>
          ${body ? `<p>${body}</p>` : ""}
          ${badgesButton()}
          <div class="cuddle-choice-grid">
            ${state.upgradeChoices.map((choice, index) => `
              <button class="cuddle-choice${index >= wideFrom ? " is-wide-extra" : ""}" data-upgrade-key="${escapeHtml(choice.key)}">
                ${index >= wideFrom ? `<span class="umt-wide-tag">Wide Margins</span>` : ""}
                <span class="cuddle-choice-icon">${escapeHtml(choice.icon || "⬆️")}</span>
                <strong>${escapeHtml(choice.title)}</strong>
                <small>${goldenMoney(escapeHtml(choiceText(choice)))}</small>
                ${interactionBonusBadge(choice.key || choice.id)}
                ${interactionBonusDetail(choice.key || choice.id)}
              </button>`).join("")}
          </div>
          ${skipRow()}
          ${marketRow()}
          <div class="cuddle-upgrade-refresh${refreshCost === null ? " is-no-refresh" : ""}">
            ${refreshCost === null
              ? `<small>${legendary ? "Legendary picks can't be refreshed." : waystone ? "A free badge's offer is fixed: no refreshes." : "These choices can't be refreshed."}</small>`
              : `<button class="cuddle-btn cuddle-btn-ghost" data-action="refresh-upgrades" ${canRefresh ? "" : "disabled"}>
              ${escapeHtml(refreshLabel)}
            </button>
            <small>${(() => {
              const haggler = typeof game.hagglerLevel === "function" ? game.hagglerLevel() : (typeof game.hasHaggler === "function" && game.hasHaggler() ? 1 : 0);
              if (haggler >= 3) return "Haggler: the first two refreshes on each reward screen are free, then $1 each.";
              if (haggler === 2) return "Haggler: the first two refreshes on each reward screen are free, then $1, $3, $5, and so on.";
              if (haggler === 1) return "Haggler: the first refresh on each reward screen is free, then $1, $3, $5, and so on.";
              return "Refreshes on each reward screen cost $3, then $5, $7, and so on.";
            })()}</small>`}
          </div>
        </section>
      </div>`;
  }

  /* UMT_CUDDLE_SINGLEPLAYER_V2: END SHARE START */
  function buildCuddleShareText(state, won) {
    const totalRounds = window.CuddleEngine.THRESHOLDS.length;
    const round = state.lastRoundSummary?.round || state.round;
    const grid = (state.history || []).map(entry => (
      (entry.feedback || []).map(result => (
        result === "green" ? "🟩" : result === "yellow" ? "🟨" : "⬛"
      )).join("")
    )).join("\n");
    const lastEntry = state.history?.[state.history.length - 1];
    const lines = [
      `Cuddle ${won ? "🏆" : "🌙"} · Round ${round}/${totalRounds}`,
      `${won ? "Campaign complete" : "Run ended"} · ${state.score} points`,
      `Guesses: ${(state.history || []).length}`
    ];
    if (grid) lines.push(grid);
    if (lastEntry?.questFinalBonus) lines.push(`Quest finish bonus: +${lastEntry.questFinalBonus}`);
    return lines.join("\n");
  }

  async function copyCuddleShareText(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // Fall through to the selection-based copy for browsers that expose
        // Clipboard API support but deny it in the current context.
      }
    }
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (!copied) throw new Error("Clipboard copy was not available.");
  }

  function setCuddleShareStatus(message) {
    const status = document.getElementById("cuddleShareStatus");
    if (status) status.textContent = message;
  }

  async function shareFinishedRun() {
    const state = currentState();
    if (!state || !["won", "lost"].includes(state.status)) return;
    const won = state.status === "won";
    const text = buildCuddleShareText(state, won);
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({
          title: "Cuddle round result",
          text,
          url: window.location.href
        });
        setCuddleShareStatus("Round shared.");
        return;
      }
      await copyCuddleShareText(`${text}\n${window.location.href}`);
      setCuddleShareStatus("Round copied to the clipboard.");
    } catch (error) {
      if (error?.name === "AbortError") return;
      try {
        await copyCuddleShareText(`${text}\n${window.location.href}`);
        setCuddleShareStatus("Round copied to the clipboard.");
      } catch {
        setCuddleShareStatus("Sharing was unavailable in this browser.");
      }
    }
  }

  // -- Winning a run -------------------------------------------------------
  // Every won run is kept in this browser (score, money, difficulty, date),
  // apart from the run save itself so a new run never wipes it. The win
  // screen compares against the best earlier win on the same difficulty.
  var RECORDS_KEY = "umtCuddleRecords";
  // Easy is shown as "Tutorial" (the id stays "easy").
  var DIFFICULTY_NAMES = { easy: "Tutorial", medium: "Standard", hard: "Hard" };

  function readRecords() {
    try {
      const list = JSON.parse(localStorage.getItem(RECORDS_KEY) || "[]");
      return Array.isArray(list) ? list.filter(item => item && Number.isFinite(Number(item.score))) : [];
    } catch {
      return [];
    }
  }

  function writeRecords(list) {
    try {
      localStorage.setItem(RECORDS_KEY, JSON.stringify(list.slice(0, 60)));
    } catch {
      // Private mode or full storage: the win still shows, it just isn't kept.
    }
  }

  function runDifficulty(state) {
    const value = String(state?.megaState?.difficulty || "hard").toLowerCase();
    return DIFFICULTY_NAMES[value] ? value : "hard";
  }

  // Records a won run once (keyed by its run id) and says how it ranks.
  function recordWin(state) {
    const records = readRecords();
    const runId = String(state.runId || state.startedAt || "run");
    const difficulty = runDifficulty(state);
    let entry = records.find(item => item.runId === runId);
    if (!entry) {
      entry = {
        runId,
        score: Number(state.score) || 0,
        money: Number(state.cuddleMoney) || 0,
        difficulty,
        at: Date.now(),
        celebrated: false
      };
      records.push(entry);
      records.sort((a, b) => b.score - a.score);
      writeRecords(records);
    }
    const sameDifficulty = records.filter(item => item.difficulty === difficulty);
    const earlier = sameDifficulty.filter(item => item.runId !== runId);
    const previousBest = earlier.reduce((best, item) => Math.max(best, Number(item.score) || 0), 0);
    return {
      entry,
      records,
      difficulty,
      previousBest,
      isBest: !earlier.length || entry.score > previousBest,
      top: sameDifficulty.slice(0, 3)
    };
  }

  function bestWins() {
    const best = {};
    readRecords().forEach(item => {
      if (!(item.difficulty in best) || item.score > best[item.difficulty]) best[item.difficulty] = item.score;
    });
    return best;
  }

  // The celebration plays once per won run, the first time its screen is
  // free of the final cash-out. Renders rebuild the overlay, so every
  // animation carries the elapsed time as a negative delay (--win-t) and
  // resumes instead of restarting.
  var WIN_TIMING = Object.freeze({ tiles: 200, tileStep: 260, countFrom: 1900, countFor: 1500 });
  var winCelebration = { runId: null, startedAt: 0, frame: 0 };
  function reducedMotion() {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function finalPayoutShowing() {
    const money = currentState()?.cuddleMoneyMode;
    return Boolean((money && money.pendingPayout && money.pendingPayout.id !== money.lastAnimatedPayoutId)
      || document.getElementById("cuddleMoneyPayoutOverlay")
      || window.CuddleMoneyMode?.payoutActive?.());
  }

  // Milliseconds into the celebration, or null when it isn't playing.
  function winElapsed(state, standing) {
    const runId = String(state.runId || state.startedAt || "run");
    if (winCelebration.runId === runId) return Date.now() - winCelebration.startedAt;
    if (standing.entry.celebrated || reducedMotion() || finalPayoutShowing()) return null;
    standing.entry.celebrated = true;
    writeRecords(standing.records);
    winCelebration.runId = runId;
    winCelebration.startedAt = Date.now();
    setTimeout(launchWinConfetti, WIN_TIMING.countFrom - 150);
    cancelAnimationFrame(winCelebration.frame);
    winCelebration.frame = requestAnimationFrame(tickWinScore);
    return 0;
  }

  function tickWinScore() {
    const el = document.querySelector("[data-win-score]");
    const elapsed = Date.now() - winCelebration.startedAt;
    const progress = Math.max(0, Math.min(1, (elapsed - WIN_TIMING.countFrom) / WIN_TIMING.countFor));
    if (el) {
      const final = Number(el.dataset.winScore) || 0;
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = Math.round(final * eased).toLocaleString();
    }
    if (progress < 1) winCelebration.frame = requestAnimationFrame(tickWinScore);
  }

  // Confetti in the board's own colours: small rounded tiles bursting up
  // from the middle of the screen, then drifting down.
  function launchWinConfetti() {
    // On the page itself: inside the Cuddle screen it sat under the
    // overlay's dimmed backdrop.
    const host = document.body;
    if (!host || reducedMotion()) return;
    document.querySelectorAll(".cuddle-win-confetti").forEach(el => el.remove());
    const canvas = document.createElement("canvas");
    canvas.className = "cuddle-win-confetti";
    canvas.setAttribute("aria-hidden", "true");
    host.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    if (!ctx) { canvas.remove(); return; }
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const size = () => {
      canvas.width = Math.round(window.innerWidth * ratio);
      canvas.height = Math.round(window.innerHeight * ratio);
    };
    size();
    const colours = ["#6bd68f", "#3aa76d", "#f6c956", "#c6a8ff", "#fff3cf"];
    const width = window.innerWidth;
    const height = window.innerHeight;
    const pieces = Array.from({ length: 150 }, (_, index) => {
      const fromLeft = index % 2 === 0;
      return {
        x: width * (fromLeft ? 0.06 : 0.94),
        y: height * 0.72,
        vx: (fromLeft ? 1 : -1) * (0.8 + Math.random() * 3.6),
        vy: -(6 + Math.random() * 7),
        size: 6 + Math.random() * 7,
        spin: (Math.random() - 0.5) * 0.3,
        turn: Math.random() * Math.PI,
        sway: Math.random() * Math.PI * 2,
        colour: colours[index % colours.length]
      };
    });
    const started = performance.now();
    const life = 4200;
    const step = (now) => {
      const t = now - started;
      if (t > life || !canvas.isConnected) { canvas.remove(); return; }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.globalAlpha = t > life - 800 ? Math.max(0, (life - t) / 800) : 1;
      pieces.forEach(piece => {
        piece.vy += 0.22;
        piece.vx *= 0.985;
        piece.vy = Math.min(piece.vy, 4.2);
        piece.sway += 0.06;
        piece.x += piece.vx + Math.sin(piece.sway) * 0.6;
        piece.y += piece.vy;
        piece.turn += piece.spin;
        ctx.save();
        ctx.translate(piece.x, piece.y);
        ctx.rotate(piece.turn);
        ctx.scale(1, Math.abs(Math.cos(piece.turn * 1.7)) * 0.7 + 0.3);
        ctx.fillStyle = piece.colour;
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") ctx.roundRect(-piece.size / 2, -piece.size / 2, piece.size, piece.size, 2);
        else ctx.rect(-piece.size / 2, -piece.size / 2, piece.size, piece.size);
        ctx.fill();
        ctx.restore();
      });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function renderWinOverlay(state) {
    // The stages this run actually cleared (cuddle-run-stats.js), not a fixed count.
    const totalRounds = Number(state.umtRunStats && state.umtRunStats.stages) || window.CuddleEngine.THRESHOLDS.length;
    const standing = recordWin(state);
    const elapsed = winElapsed(state, standing);
    const playing = elapsed !== null && elapsed < WIN_TIMING.countFrom + WIN_TIMING.countFor + 1600;
    const score = Number(state.score) || 0;
    const shownScore = playing && elapsed < WIN_TIMING.countFrom ? 0 : score;
    const difficultyName = DIFFICULTY_NAMES[standing.difficulty];
    // The Tutorial run keeps its end card plain: no best score, no records, no seed.
    const tutorial = Boolean(window.CuddleEasyMode && window.CuddleEasyMode.isEasy(game));
    const best = tutorial ? "" : standing.isBest
      ? `<p class="cuddle-win-best is-new">New best on ${difficultyName}${standing.previousBest ? ` · was ${standing.previousBest.toLocaleString()}` : ""}</p>`
      : `<p class="cuddle-win-best">Best on ${difficultyName}: ${standing.previousBest.toLocaleString()}</p>`;
    const top = !tutorial && standing.top.length > 1
      ? `<ol class="cuddle-win-records" aria-label="Best ${difficultyName} wins">${standing.top.map(item => `
          <li class="${item.runId === standing.entry.runId ? "is-this-run" : ""}">
            <b>${Number(item.score).toLocaleString()}</b>
            <span>${new Date(item.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
          </li>`).join("")}</ol>`
      : "";
    return `
      <div class="cuddle-overlay cuddle-win-overlay${playing ? " is-celebrating" : ""}" role="dialog" aria-modal="true" aria-labelledby="cuddleEndTitle"
        style="--win-t:${playing ? -elapsed : -99999}ms">
        <section class="cuddle-modal cuddle-end-modal cuddle-win-modal">
          <span class="cuddle-modal-kicker">${totalRounds} STAGE${totalRounds === 1 ? "" : "S"} CLEARED · ${difficultyName.toUpperCase()}${state.umtAscension && state.umtAscension.level > 0 ? ` · ASCENSION ${state.umtAscension.level}` : ""}</span>
          <div class="cuddle-win-row" aria-hidden="true">
            ${"CHAMP".split("").map((letter, index) => `<span class="cuddle-win-tile" style="--i:${index}">${letter}</span>`).join("")}
          </div>
          <h2 id="cuddleEndTitle">You beat Cuddle</h2>
          <div class="cuddle-win-score">
            <span>Final score</span>
            <strong data-win-score="${score}">${shownScore.toLocaleString()}</strong>
          </div>
          ${best}
          ${window.CuddleAscension ? window.CuddleAscension.winHtml(state) : ""}
          ${top}
          ${tutorial ? "" : seedChip(state)}
          ${renderRunStats(state)}
          ${renderEndBadges()}
          <p id="cuddleShareStatus" class="cuddle-share-status" role="status" aria-live="polite"></p>
          <div class="cuddle-modal-actions">
            <button class="cuddle-btn cuddle-btn-primary" data-action="share-run">Share round</button>
            <button class="cuddle-btn" data-action="run-menu">Start another run</button>
            <button class="cuddle-btn cuddle-btn-ghost" data-action="back">Main menu</button>
          </div>
        </section>
      </div>`;
  }

  // The run in numbers (kept by cuddle-run-stats.js).
  function renderRunStats(state) {
    const stats = window.CuddleRunStats ? window.CuddleRunStats.of(state) : null;
    if (!stats) return "";
    const skull = `<svg class="cuddle-end-skull" viewBox="-6 -7 12 13" aria-hidden="true"><path d="M0 -6.2a4.6 4.6 0 0 0-4.6 4.6c0 1.6.8 2.6 1.9 3.2v1.7a.7.7 0 0 0 .7.7h4a.7.7 0 0 0 .7-.7V1.6c1.1-.6 1.9-1.6 1.9-3.2A4.6 4.6 0 0 0 0-6.2z"/><circle cx="-1.7" cy="-1.6" r="1.15"/><circle cx="1.7" cy="-1.6" r="1.15"/></svg>`;
    return `<div class="cuddle-end-stats cuddle-run-stats">
            <div><span>Guesses taken</span><strong>${stats.guesses.toLocaleString()}</strong></div>
            <div><span>Letters tested</span><strong>${stats.letters.toLocaleString()}</strong></div>
            <div><span>Solved within the free guesses</span><strong>${stats.inWindow} <small>of ${stats.stages}</small></strong></div>
            <div><span>Skulls collected</span><strong>${skull}${stats.skulls}</strong></div>
          </div>`;
  }

  // Every badge the run collected, under the upgrade list.
  function renderEndBadges() {
    const list = window.CuddleProgression && typeof window.CuddleProgression.badgeList === "function"
      ? window.CuddleProgression.badgeList(game)
      : [];
    if (!list.length) return "";
    return `<section class="cuddle-end-badges" aria-label="Badges collected">
            <h3>Badges collected <span>${list.length}</span></h3>
            <ul>${list.map(badge => `<li class="${badge.kind === "combo" ? "is-combo" : ""}" style="--t:${escapeHtml(badge.color)}" title="${escapeHtml(badge.title)}">`
              + `<span class="cuddle-end-badge-hex" aria-hidden="true">${badge.icon}</span>`
              + `<b>${escapeHtml(badge.title)}</b>`
              + (badge.maxLevel > 1 ? `<small>${badge.level}/${badge.maxLevel}</small>` : badge.level > 1 ? `<small>×${badge.level}</small>` : "")
              + `</li>`).join("")}</ul>
          </section>`;
  }

  function renderEndOverlay(state, won) {
    if (won) return renderWinOverlay(state);
    // The stages this run actually cleared (cuddle-run-stats.js), not a fixed count.
    const totalRounds = Number(state.umtRunStats && state.umtRunStats.stages) || window.CuddleEngine.THRESHOLDS.length;
    return `
      <div class="cuddle-overlay" role="dialog" aria-modal="true" aria-labelledby="cuddleEndTitle">
        <section class="cuddle-modal cuddle-end-modal">
          <span class="cuddle-modal-kicker">${won ? `${totalRounds} STAGE${totalRounds === 1 ? "" : "S"} CLEARED` : "RUN ENDED"}</span>
          <div class="cuddle-end-icon" aria-hidden="true">${won ? "🏆" : "🌙"}</div>
          <h2 id="cuddleEndTitle">${won ? "Cuddle complete" : "The deck goes quiet"}</h2>
          <p>${won
            ? `You won the campaign with ${state.score} points.`
            : escapeHtml(state.failureReason || "The run could not continue.")}</p>
          ${window.CuddleEasyMode && window.CuddleEasyMode.isEasy(game) ? "" : seedChip(state)}
          ${renderRunStats(state)}
          ${renderEndBadges()}
          <p class="cuddle-share-help">Share the final round grid without revealing the answer.</p>
          <p id="cuddleShareStatus" class="cuddle-share-status" role="status" aria-live="polite"></p>
          <div class="cuddle-modal-actions">
            <button class="cuddle-btn cuddle-btn-primary" data-action="share-run">Share round</button>
            <button class="cuddle-btn" data-action="run-menu">Start another run</button>
            <button class="cuddle-btn cuddle-btn-ghost" data-action="back">Main menu</button>
          </div>
        </section>
      </div>`;
  }
  /* UMT_CUDDLE_SINGLEPLAYER_V2: END SHARE END */
  function renderRulesOverlay() {
    const state = currentState();
    const rules = state ? game.getRulesSummary() : {
      handSize: 5,
      freeVowels: 5,
      mulligans: 2,
      mulliganSize: 3,
      yellowPoints: 1,
      greenPoints: 2,
      greyPoints: 0,
      earlyPoint: 5,
      mulliganPoints: 1,
      questPoints: 0,
      questCadence: 3
    };
    const tile = (cls, text) => `<span class="cuddle-rule-chip is-${cls}">${text}</span>`;
    return `
      <div class="cuddle-overlay cuddle-rules-overlay" role="dialog" aria-modal="true" aria-labelledby="cuddleRulesTitle">
        <section class="cuddle-modal cuddle-rules-modal">
          <button class="cuddle-modal-close" data-action="close-rules" aria-label="Close rules">×</button>
          <span class="cuddle-modal-kicker">HOW TO PLAY</span>
          <h2 id="cuddleRulesTitle">Cuddle rules</h2>
          <div class="cuddle-rules-grid">
            <article><strong>Guess the word</strong><p>Each stage hides a five-letter word. Build guesses from your tiles. ${tile("green", "Green")} right spot, ${tile("yellow", "Yellow")} wrong spot, ${tile("grey", "Grey")} not in the word.</p></article>
            <article><strong>Your tiles</strong><p>Any card in your hand can be used as many times as you like in a word. After a guess, vowels stay in your hand (they turn ${tile("red", "red")} once ruled out), and so do letters found in the answer; other consonants you guessed with are used up and redrawn from your deck. A mulligan (${rules.mulligans} per stage) swaps consonants you can't use. Out of luck? Tap your deck to wash out: new consonants and +2 mulligans, for a guess.</p></article>
            <article><strong>Points</strong><p>Every tile pays: grey ${rules.greyPoints}, yellow ${rules.yellowPoints}, green ${rules.greenPoints}. Unused rows and mulligans pay a bonus. Each world gives you free guesses (6, then 5, then 4); every extra guess after them costs points.</p></article>
            <article><strong>Money</strong><p>Harder stops pay money (a skull stop pays $15 and up), and so do money squares, some quests and skipped rewards. Spend it in shops, on packs, at events and on reward refreshes.</p></article>
            <article><strong>The map</strong><p>Pick a stop on each row: Cuddle stages (some with a challenge, skulls show how hard), events, trials and duels. Before each boss: a shop, a new badge, or level-ups.</p></article>
            <article><strong>Badges</strong><p>After each stage, take a new badge or level up ones you hold; they last the whole run. Common, Rare or Epic; Legendary only after a boss. Quests pop up every few guesses and pay a bonus pick.</p></article>
            <article><strong>Bosses</strong><p>Each world ends in a boss you can only face with enough points. Bosses bend the rules and leave a curse, but give a Legendary pick. Beat the final boss to win.</p></article>
          </div>
          ${glossaryMarkup()}
          <button class="cuddle-btn cuddle-btn-primary" data-action="close-rules">Got it</button>
          ${landing && window.CuddleTutorial && window.CuddleTutorial.isDone() ? `<button type="button" class="cuddle-tut-replay" data-umt-tut="replay">Replay the tour</button>` : ""}
        </section>
      </div>`;
  }

  // The Rules screen's glossary: every thing a run can show, with a small
  // picture (a coloured tile, a board square's own mark, or the game's icon
  // for it; emoji become the game's drawings on screen).
  const GLOSSARY = [
    { group: "Tiles and cards", items: [
      { pic: ["tile", "green", "A"], term: "Green", text: "Right letter, right spot." },
      { pic: ["tile", "yellow", "A"], term: "Yellow", text: "In the word, wrong spot." },
      { pic: ["tile", "grey", "A"], term: "Grey", text: "Not in the word. In your hand, ruled-out cards turn red." },
      { pic: ["emoji", "🃏"], term: "Joker card", text: "Goes in any spot and turns into a letter for it when you submit. One a word." },
      { pic: ["emoji", "🍀"], term: "Lucky card", text: "No letter. In your hand when you solve: bonus points." },
      { pic: ["emoji", "💀"], term: "Dead card", text: "No letter; takes up a spot. Mulligan it away." },
      { pic: ["emoji", "💡"], term: "Idea card", text: "No letter. Mulligan it away for a hint about the answer." },
      { pic: ["emoji", "✨"], term: "Angel card", text: "A dead card turned angel: tap it for +10 points and a new card." }
    ] },
    { group: "Actions", items: [
      { pic: ["emoji", "🔄"], term: "Mulligan", text: "Swap consonants you can't use for new ones. Unused ones pay points." },
      { pic: ["emoji", "🌊"], term: "Wash out", text: "Tap your deck: every consonant is swapped and +2 mulligans, for a guess." },
      { pic: ["emoji", "🪝"], term: "Fish Hook", text: "Once a stage, catch any letter that isn't greyed out." }
    ] },
    { group: "Squares on the board", items: [
      { pic: ["square", "money", "$"], term: "Money square", text: "A yellow here pays $2, a green $4." },
      { pic: ["square", "points", "●"], term: "Points square", text: "A yellow here pays 5 points, a green 10." },
      { pic: ["square", "mulligan", "↻"], term: "Mulligan square", text: "A yellow or green here gives an extra mulligan." },
      { pic: ["square", "joker", "★"], term: "Joker square", text: "A yellow or green here gives you a Joker card." },
      { pic: ["square", "hint", "?"], term: "Oracle square", text: "A yellow or green here reveals a letter and its spot." },
      { pic: ["square", "devil", "♆"], term: "Devil square", text: "A letter not in the answer here tests your hand's consonants and throws out the wrong ones." }
    ] },
    { group: "Guesses and points", items: [
      { pic: ["emoji", "⏳"], term: "Free guesses", text: "6, then 5, then 4 by world. Solving within them pays a bonus for each one spare." },
      { pic: ["emoji", "⚡"], term: "Extra guesses", text: "Guesses after your free ones cost points." },
      { pic: ["emoji", "❤"], term: "Cuddle Meter", text: "Not lives: fills with every grey or yellow tile; when full, you get a reward." },
      { pic: ["emoji", "📜"], term: "Quest", text: "A small goal for your next guess. Meet it to pick a bonus." },
      { pic: ["emoji", "💰"], term: "Money", text: "From harder stops, money squares, quests and skips. Spend it in shops." },
      { pic: ["emoji", "🪙"], term: "Cuddle Coin", text: "A run costs 1. You start with 5 and get 1 a day." }
    ] },
    { group: "Badges", items: [
      { pic: ["emoji", "🏅"], term: "Badge", text: "A power for the rest of the run. Most have 3 levels." },
      { pic: ["emoji", "💎"], term: "Rarity", text: "Common, Rare, Epic, then Legendary (only after a boss)." },
      { pic: ["emoji", "🧩"], term: "School", text: "A badge's colour family. Enough points in one school give ranks I to III, each with a bonus." }
    ] },
    { group: "Stops on the map", items: [
      { pic: ["emoji", "🎯"], term: "Cuddle stop", text: "A plain stage. A heart means easier, skulls mean a twist that pays more." },
      { pic: ["emoji", "🎁"], term: "Event", text: "Pick one choice: safe, bold or a gamble." },
      { pic: ["emoji", "🛒"], term: "Shop", text: "Spend money on badges and packs." },
      { pic: ["emoji", "❓"], term: "Unknown stop", text: "Hidden until you enter it." },
      { pic: ["emoji", "🔒"], term: "Trial", text: "Find the answer among a list of words. A wrong pick ends the run." },
      { pic: ["emoji", "⚔"], term: "Duel", text: "Race an AI to the same word." },
      { pic: ["emoji", "💀"], term: "Boss", text: "Ends each world. It bends a rule and leaves a curse, but gives a Legendary pick." }
    ] }
  ];

  function glossaryPic(pic) {
    if (pic[0] === "tile") return `<span class="cuddle-gloss-pic cuddle-gloss-tile is-${pic[1]}">${escapeHtml(pic[2])}</span>`;
    if (pic[0] === "square") return `<span class="cuddle-gloss-pic cuddle-gloss-square is-special-${pic[1]}">${escapeHtml(pic[2])}</span>`;
    return `<span class="cuddle-gloss-pic cuddle-gloss-emoji">${escapeHtml(pic[1])}</span>`;
  }

  function glossaryMarkup() {
    return `<section class="cuddle-glossary" aria-labelledby="cuddleGlossaryTitle">
      <h3 id="cuddleGlossaryTitle">Glossary</h3>
      ${GLOSSARY.map(group => `<h4>${escapeHtml(group.group)}</h4><dl class="cuddle-gloss-list">${group.items.map(item => `
        <div class="cuddle-gloss-item">${glossaryPic(item.pic)}<dt>${escapeHtml(item.term)}</dt><dd>${escapeHtml(item.text)}</dd></div>`).join("")}</dl>`).join("")}
    </section>`;
  }

  function setUiMessage(message) {
    uiMessage = message || "";
  }

  function resetActionMode() {
    actionMode = "play";
    selectedCards = new Set();
  }

  function cardsForGlyph(glyph) {
    const state = currentState();
    const sourceRank = source => source === "infinite" ? 0 : source === "reward" ? 1 : 2;
    return state.hand
      .filter(card => card.glyph === glyph)
      .sort((a, b) => sourceRank(a.source) - sourceRank(b.source) || a.id.localeCompare(b.id));
  }

  function choosePlayCard(glyph) {
    const cards = cardsForGlyph(glyph);
    const card = cards.find(item => game.isInfiniteCard(item)) || cards[0];
    if (!card) return { ok: false, error: `${glyph} is not currently in your hand.` };
    return game.toggleDraft(card.id);
  }

  function chooseUtilityCard(glyph) {
    const state = currentState();
    const limit = game.getMulliganLimit();
    const eligible = cardsForGlyph(glyph).filter(card => (
      !game.isInfiniteCard(card)
      && !state.draft.includes(card.id)
    ));
    const unselected = eligible.filter(card => !selectedCards.has(card.id));
    const selected = eligible.filter(card => selectedCards.has(card.id));
    if (unselected.length && selectedCards.size < limit) {
      selectedCards.add(unselected[0].id);
      return;
    }
    // Once the group has reached its available/global selection limit, the
    // next click clears that letter's selected copies so grouped cards remain
    // practical without a keyboard or modifier key.
    selected.forEach(card => selectedCards.delete(card.id));
  }

  // What's typed in the lobby's Seed box; kept here because every render
  // rebuilds the box.
  let seedDraft = "";
  // The New run popup.
  // The open home-page menu: "play", "tutorial", "more" or null.
  let landingMenu = null;

  function liveRun() {
    const state = currentState();
    return Boolean(state && state.status !== "won" && state.status !== "lost");
  }

  // (No "start over?" check: New run replaces the run in play.)
  function requestNewRun(difficulty) {
    startNewRun(difficulty);
  }

  function seedChip(state) {
    const seed = window.CuddleSeed ? window.CuddleSeed.current({ state }) : "";
    if (!seed) return "";
    return `<button type="button" class="cuddle-seed-chip" data-action="copy-seed" data-seed="${escapeHtml(seed)}" aria-label="Copy seed ${escapeHtml(seed)}">`
      + `<span>Seed</span><b>${escapeHtml(seed)}</b></button>`;
  }

  function startNewRun(difficulty) {
    if (!wordLists) return;
    // A run costs one Cuddle Coin (cuddle-achievements.js).
    const wallet = window.CuddleAchievements;
    if (wallet && !wallet.spend(difficulty)) {
      newRunCoinNote = true;
      return;
    }
    newRunCoinNote = false;
    landingMenu = null;
    game = new window.CuddleEngine.CuddleGame(wordLists);
    if (window.CuddleSeed) window.CuddleSeed.setNext(seedDraft);
    seedDraft = "";
    game.startNew(difficulty);
    // The coin goes into the machine (cuddle-coin-start.js).
    window.CuddleCoinStart?.play({ difficulty, ascension: Number(game.state?.umtAscension?.level) || 0 });
    landing = false;
    rulesOpen = false;
    detailsOpen = false;
    resetActionMode();
    setUiMessage("");
  }

  function handleAction(action, dataset = {}) {
    switch (action) {
      case "back":
        rulesOpen = false;
        // Cuddle sits on the game-choice screen (client/game-hub.js).
        // Leaving on purpose means the next visit starts on the menu.
        forgetCuddleSession();
        leftCuddleOnPurpose = true;
        cuddleSeenAt = 0;
        if (window.UmtGameHub) window.UmtGameHub.showHub({ from: "cuddleScreen" });
        else showScreen("startupScreen");
        return false;
      case "run-menu":
        landing = true;
        rulesOpen = false;
        detailsOpen = false;
        resetActionMode();
        setUiMessage("");
        return true;
      case "continue":
        landingMenu = null;
        landing = false;
        rulesOpen = false;
        detailsOpen = false;
        resetActionMode();
        return true;
      case "toggle-details":
        detailsOpen = !detailsOpen;
        return true;
      case "copy-seed": {
        const seed = String(dataset.seed || "");
        const fallback = () => setUiMessage(`Seed: ${seed}`);
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(seed).then(() => { setUiMessage(`Seed ${seed} copied.`); render(); }, () => { fallback(); render(); });
          } else fallback();
        } catch (_error) {
          fallback();
        }
        return true;
      }
      case "new-run":
        // (From anywhere else: the home page is where runs start.)
        landing = true;
        rulesOpen = false;
        return true;
      case "achievements":
        if (window.CuddleAchievements) window.CuddleAchievements.open();
        return false;
      case "rankings":
        if (window.CuddleRankings) window.CuddleRankings.open();
        return false;
      case "new-run-easy":
        requestNewRun("easy");
        return true;
      case "play-new-run":
        if (needsTutorial()) return false;
        requestNewRun(pickedDifficulty());
        return true;
      case "menu-play":
      case "menu-tutorial":
      case "menu-more":
        landingMenu = action.slice(5);
        newRunCoinNote = false;
        return true;
      case "close-menu":
        landingMenu = null;
        return true;
      case "reroll-quest": {
        const result = game.rerollActiveQuest();
        setUiMessage(result.ok ? "" : result.error);
        return true;
      }
      case "retry-load":
        openCuddle();
        return false;
      case "rules":
        rulesOpen = true;
        return true;
      case "close-rules":
        rulesOpen = false;
        return true;
      /* UMT_CUDDLE_SINGLEPLAYER_V2: ACTIONS START */
      case "start-round": {
        const result = game.dismissRoundIntro();
        setUiMessage(result.ok ? "" : result.error);
        resetActionMode();
        return true;
      }
      case "share-run":
        void shareFinishedRun();
        return false;
      /* UMT_CUDDLE_SINGLEPLAYER_V2: ACTIONS END */
      // Fold the pick away to read the board, and bring it back.
      case "preset-hide": {
        const pick = typeof game.presetPick === "function" ? game.presetPick() : null;
        presetHiddenKey = pick ? pick.key : "";
        return true;
      }
      case "preset-show":
        presetHiddenKey = "";
        return true;
      case "preset-select":
        if (presetStruck().includes(String(dataset.word || ""))) return false;
        presetSelection = { key: presetSelection.key, word: String(dataset.word || "") };
        return true;
      // Cross a trial word out by hand, or bring it back (here and in the
      // list above the board).
      case "preset-strike":
        togglePresetStruck(String(dataset.word || "").toUpperCase());
        return true;
      // A word tapped in the Open trial's list: answer early with it.
      case "preset-early": {
        if (typeof game.openPresetPickEarly !== "function" || !game.openPresetPickEarly()) return true;
        const pick = game.presetPick();
        if (pick) presetSelection = { key: pick.key, word: String(dataset.word || "").toUpperCase() };
        return true;
      }
      case "pair-word": {
        const result = typeof game.submitPairWord === "function" ? game.submitPairWord(String(dataset.word || "")) : { ok: false };
        setUiMessage(result.ok ? "" : result.error || "");
        resetActionMode();
        return true;
      }
      case "open-badges":
        if (window.CuddleProgression) window.CuddleProgression.openTree(game);
        return false;
      case "level-pick": {
        const state = game.state;
        const picks = levelPickerSelection(state);
        const key = String(dataset.key || "");
        const total = levelPickerRemaining(state);
        const choice = (state.upgradeChoices || []).find(item => String(item.key) === key);
        const given = picks.filter(pick => pick === key).length;
        const room = choice ? levelRoom(choice) : 0;
        // Room left on the screen and on the badge: one more level for it.
        // Otherwise a tap takes this badge's levels back (or, on a full
        // screen, moves the oldest level-up over to it).
        if (given < room && picks.length < total) picks.push(key);
        else if (given > 0) {
          for (let index = picks.length - 1; index >= 0; index -= 1) if (picks[index] === key) picks.splice(index, 1);
        } else if (room > 0) {
          picks.shift();
          picks.push(key);
        }
        return true;
      }
      case "level-pick-go": {
        const state = game.state;
        const picks = levelPickerSelection(state).slice();
        if (picks.length !== levelPickerRemaining(state)) return false;
        levelPickSelection = { key: "", picks: [] };
        const result = typeof game.applyLevelUps === "function" ? game.applyLevelUps(picks) : game.chooseUpgrade(picks[0]);
        if (!result || result.ok === false) setUiMessage((result && result.error) || "That badge couldn't be levelled.");
        resetActionMode();
        return true;
      }
      case "pair-redraw": {
        const result = typeof game.presetPairRedraw === "function" ? game.presetPairRedraw() : { ok: false };
        setUiMessage(result.ok ? "" : result.error || "");
        return true;
      }
      case "pair-next":
        if (typeof game.presetPairNext === "function") game.presetPairNext();
        return true;
      // "Pick the answer": the list's early pick (cuddle-curses.js).
      case "pair-pick":
        if (typeof game.openPresetPickEarly === "function") game.openPresetPickEarly();
        presetSelection = { key: "", word: "" };
        return true;
      case "preset-back":
        if (typeof game.closePresetPickEarly === "function") game.closePresetPickEarly();
        presetSelection = { key: "", word: "" };
        return true;
      case "preset-lock": {
        const word = presetSelection.word;
        if (!word || typeof game.submitPresetPick !== "function") return true;
        const result = game.submitPresetPick(word);
        setUiMessage(result.ok ? "" : result.error);
        presetSelection = { key: "", word: "" };
        resetActionMode();
        return true;
      }
      case "submit": {
        const result = game.submitDraft();
        if (!result.ok) setUiMessage(result.error);
        else setUiMessage("");
        resetActionMode();
        return true;
      }
      case "backspace": {
        const result = game.backspaceDraft();
        setUiMessage(result.ok ? "" : result.error);
        return true;
      }
      case "mulligan-mode":
        // The word being built is left alone. Cards already placed in it
        // are not offered for replacement anyway (renderHandCard filters
        // them out of `selectable`, and mulligan() rejects them outright),
        // so wiping the draft to guarantee a clean selection cost the
        // player their word for no reason.
        actionMode = "mulligan";
        selectedCards = new Set();
        setUiMessage("Choose cards to replace, then confirm.");
        return true;
      case "cancel-mode":
        resetActionMode();
        setUiMessage("");
        return true;
      case "confirm-mulligan": {
        const result = game.mulligan([...selectedCards]);
        if (result.ok && window.CuddleDeckFx) window.CuddleDeckFx.shuffle();
        setUiMessage(result.ok ? "" : result.error);
        resetActionMode();
        return true;
      }
      case "refresh-rewards": {
        const result = game.refreshQuestRewards();
        setUiMessage(result.ok ? "" : result.error);
        return true;
      }
      case "buy-random-badge": {
        const result = typeof game.buyRandomBadge === "function" ? game.buyRandomBadge() : { ok: false, error: "The Black Market is closed." };
        setUiMessage(result.ok ? (result.message || "") : result.error);
        if (result.ok && result.spent) requestAnimationFrame(() => flyWalletChange(-result.spent));
        return true;
      }
      case "skip-upgrade": {
        const result = typeof game.skipUpgrade === "function" ? game.skipUpgrade(dataset.skipKind) : { ok: false, error: "Skipping isn't available." };
        setUiMessage(result.ok ? "" : result.error);
        return true;
      }
      case "refresh-upgrades": {
        const before = Number(game.state?.cuddleMoney || 0);
        const result = game.refreshUpgradeChoices();
        setUiMessage(result.ok ? (result.message || "") : result.error);
        const spent = before - Number(game.state?.cuddleMoney || 0);
        if (result.ok && spent > 0) requestAnimationFrame(() => flyWalletChange(-spent));
        return true;
      }
      default:
        return false;
    }
  }

  // A short "-$3" that rises off the reward screen's Money chip when a
  // refresh is paid for. Lives in <body>, not the Cuddle root, so a
  // re-render mid-flight can't cut it off.
  function flyWalletChange(amount) {
    const chip = document.querySelector("#cuddleRoot [data-upgrade-wallet]");
    if (!chip || !amount) return;
    const rect = chip.getBoundingClientRect();
    const fly = document.createElement("span");
    fly.className = `cuddle-wallet-fly ${amount < 0 ? "is-spend" : "is-gain"}`;
    fly.textContent = `${amount < 0 ? "-" : "+"}$${Math.abs(amount)}`;
    fly.setAttribute("aria-hidden", "true");
    fly.style.left = `${rect.left + rect.width / 2}px`;
    fly.style.top = `${rect.top}px`;
    document.body.appendChild(fly);
    chip.classList.remove("is-bumped");
    void chip.offsetWidth;
    chip.classList.add("is-bumped");
    setTimeout(() => fly.remove(), 1300);
  }

  function handleClick(event) {
    const actionButton = event.target.closest("[data-action]");
    if (actionButton) {
      event.preventDefault();
      const shouldRender = handleAction(actionButton.dataset.action, actionButton.dataset);
      if (shouldRender) render();
      return;
    }

    const traitButton = event.target.closest("[data-boss-trait]");
    if (traitButton) {
      const id = traitButton.dataset.bossTraitFor;
      const trait = traitButton.dataset.bossTrait;
      const same = bossTraitOpen.bossId === id && bossTraitOpen.trait === trait;
      bossTraitOpen = same ? { bossId: null, trait: null } : { bossId: id, trait };
      render();
      return;
    }

    // Only the Fight button picks a boss; the card itself just holds the
    // reward / skip notes.
    const bossButton = event.target.closest("button[data-boss-id]");
    if (bossButton) {
      bossTraitOpen = { bossId: null, trait: null };
      const result = game.chooseBoss(bossButton.dataset.bossId);
      setUiMessage(result.ok ? "" : result.error);
      resetActionMode();
      render();
      return;
    }

    const rewardButton = event.target.closest("[data-reward-id]");
    // The cards are still fading in under the stamp: a tap there was aimed
    // at the board, not at a reward the player hasn't seen yet.
    if (rewardButton && Date.now() < questStampUntil) return;
    if (rewardButton) {
      const result = game.chooseQuestReward(rewardButton.dataset.rewardId);
      setUiMessage(result.ok ? "" : result.error);
      resetActionMode();
      render();
      return;
    }

    const upgradeButton = event.target.closest("[data-upgrade-key]");
    if (upgradeButton) {
      const result = game.chooseUpgrade(upgradeButton.dataset.upgradeKey);
      setUiMessage(result.ok ? "" : result.error);
      resetActionMode();
      render();
      return;
    }

    const draftTile = event.target.closest("[data-draft-index]");
    if (draftTile && game?.state?.status === "playing" && actionMode === "play") {
      const result = game.removeDraftAt(Number(draftTile.dataset.draftIndex));
      setUiMessage(result.ok ? "" : result.error);
      render();
      return;
    }

    const cardButton = event.target.closest("[data-card-glyph]");
    if (!cardButton || !game?.state || game.state.status !== "playing") return;
    const glyph = cardButton.dataset.cardGlyph;
    // A dead, idea or lucky card can't be played: tapping it explains it.
    // (Choosing cards for a mulligan still selects it.)
    if (actionMode === "play" && showSpecialCardInfo(cardButton)) return;
    if (actionMode === "play") {
      const result = choosePlayCard(glyph);
      setUiMessage(result.ok ? "" : result.error);
      if (result.code === "oneJoker") shakeHand();
    } else {
      chooseUtilityCard(glyph);
    }
    render();
  }

  // A small note over a special card: what it is and what it does.
  function specialCardInfo(cardButton) {
    const burdens = window.CuddleBurdens;
    if (!burdens) return null;
    if (cardButton.classList.contains("is-dead")) {
      return { tone: "dead", title: "Dead card", lines: ["It has no letter, so it can't be played. It just takes up a spot in your hand.", "Mulligan it away to get rid of it."] };
    }
    if (cardButton.classList.contains("is-super-idea")) {
      return { tone: "idea", title: "Super idea card", lines: ["It has no letter, so it can't be played.", "Mulligan it away: one letter of the answer turns green, in its spot."] };
    }
    if (cardButton.classList.contains("is-idea")) {
      const kind = typeof burdens.ideaEffect === "function" ? burdens.ideaEffect(game, null) : "yellow";
      const does = kind === "promote"
        ? "Mulligan it away: a yellow letter you've found goes to its spot and turns green (with no yellow yet, a new letter turns yellow)."
        : kind === "green" ? "Mulligan it away: one letter of the answer turns green, in its spot."
        : "Mulligan it away: one letter of the answer turns yellow.";
      return { tone: "idea", title: "Idea card", lines: ["It has no letter, so it can't be played.", does] };
    }
    if (cardButton.classList.contains("is-lucky")) {
      const per = burdens.luckyPoints(game) || 0;
      return { tone: "lucky", title: "Lucky card", lines: ["It has no letter, so it can't be played.", `Keep it in your hand when you solve: +${per} points.`, `Or mulligan it away now: +${burdens.LUCKY_MULLIGAN_POINTS} points.`] };
    }
    return null;
  }

  function hideSpecialCardInfo() {
    document.querySelectorAll(".umt-card-info").forEach(el => el.remove());
  }

  function showSpecialCardInfo(cardButton) {
    return showInfoNote(cardButton, specialCardInfo(cardButton), cardButton.dataset.cardGlyph);
  }

  // The same small note, over any element: a title and a few lines.
  function showInfoNote(cardButton, info, glyph) {
    if (!info) return false;
    const open = document.querySelector(".umt-card-info");
    hideSpecialCardInfo();
    // A second tap on the same card closes it.
    if (open && open.dataset.glyph === glyph) return true;
    const box = cardButton.getBoundingClientRect();
    const note = document.createElement("div");
    note.className = `umt-card-info is-${info.tone}`;
    note.dataset.glyph = glyph;
    note.setAttribute("role", "note");
    note.innerHTML = `<strong>${escapeHtml(info.title)}</strong>`
      + info.lines.map(line => `<span>${goldenMoney(escapeHtml(line)).replace(/[+-]?\d+ points?/g, match => `<b class="is-points">${match}</b>`)}</span>`).join("");
    document.body.appendChild(note);
    const width = note.offsetWidth;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, box.left + box.width / 2 - width / 2));
    note.style.left = `${left}px`;
    // Above the card, or below it when there's no room (the header).
    const above = box.top - note.offsetHeight - 10;
    if (above < 8) note.classList.add("is-below");
    note.style.top = `${above < 8 ? box.bottom + 10 : above}px`;
    note.style.setProperty("--arrow", `${box.left + box.width / 2 - left}px`);
    setTimeout(hideSpecialCardInfo, 6000);
    return true;
  }

  // Any other tap, a scroll or a re-render puts the note away.
  document.addEventListener("pointerdown", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (target && (target.closest(".umt-card-info") || target.closest(".cuddle-card.is-dead, .cuddle-card.is-idea, .cuddle-card.is-lucky, .cuddle-heart-badge"))) return;
    hideSpecialCardInfo();
  }, true);

  // The heart in the header is the Cuddle Meter; a tap says what it is
  // (its tooltip only shows on a mouse hover).
  document.addEventListener("click", event => {
    const heart = event.target instanceof Element ? event.target.closest("#cuddleScreen .cuddle-heart-badge") : null;
    if (!heart) return;
    event.preventDefault();
    showInfoNote(heart, {
      tone: "meter",
      title: "Cuddle Meter",
      lines: ["Not lives: it fills up. Every grey or yellow tile your guesses show adds 1; when it's full you get its reward and it starts again.", `${heart.getAttribute("title") || ""}.`]
    }, "meter");
  });
  window.addEventListener("scroll", hideSpecialCardInfo, true);

  // A refused tap (a second Joker in one word) shakes the tile keyboard.
  // Runs a frame later so it lands on the freshly rendered hand; also used
  // by the Word Duel screen (cuddle-expanded-stages.js).
  function shakeHand() {
    window.requestAnimationFrame(() => {
      const hand = document.querySelector("#cuddleRoot .cuddle-hand");
      if (!hand) return;
      hand.classList.remove("is-refusing");
      void hand.offsetWidth;
      hand.classList.add("is-refusing");
      window.setTimeout(() => hand.classList.remove("is-refusing"), 450);
    });
  }
  window.CuddleShakeHand = shakeHand;

  /* UMT_CUDDLE_REBALANCE_V3: UI START */
  function cuddleV3ToastStack(state) {
    const boss = state?.bossRewardNotice;
    const burden = state?.burdenNotice;
    const synergy = state?.synergyNotice;
    const hint = state?.coachHintNotice;
    const meter = state?.coachMeterNotice;
    if (!boss && !burden && !synergy && !hint && !meter) return "";
    const burdenIcon = burden && typeof window.CuddleRebalanceV5?.defeatedBossIcon === "function"
      ? window.CuddleRebalanceV5.defeatedBossIcon("umt-power-svg umt-toast-svg")
      : "💀";
    return `
      <div class="cuddle-v3-toast-stack" aria-live="polite">
        ${boss ? `
          <section class="cuddle-v3-toast is-boss" role="status">
            <span class="cuddle-v3-toast-icon">${escapeHtml(boss.icon || "🎁")}</span>
            <div><small>${escapeHtml(boss.bossTitle || "Boss")} cleared</small><strong>${escapeHtml(boss.title || "Boss reward received")}</strong><p>${goldenMoney(escapeHtml(boss.message || "Permanent bonus received."))}</p></div>
            <button type="button" data-cuddle-v3-action="dismiss-boss-reward" aria-label="Dismiss boss reward">×</button>
          </section>` : ""}
        ${burden ? `
          <section class="cuddle-v3-toast is-burden" role="status">
            <span class="cuddle-v3-toast-icon">${burdenIcon}</span>
            <div><small>Boss curse</small><strong>${escapeHtml(burden.title || "Negative bonus active")}</strong><p>${escapeHtml(burden.description || "A future guess carries this burden.")}</p></div>
            <button type="button" data-cuddle-v3-action="dismiss-burden" aria-label="Dismiss burden notice">×</button>
          </section>` : ""}
        ${synergy ? `
          <section class="cuddle-v3-toast is-synergy" role="status">
            <span class="cuddle-v3-toast-icon">${escapeHtml(synergy.icon || "✨")}</span>
            <div><small>${escapeHtml(synergy.eyebrow || "Reward interaction")}</small><strong>${escapeHtml(synergy.title || "Combination unlocked")}</strong><p>${escapeHtml(synergy.message || "A new combination bonus is active.")}</p></div>
            <button type="button" data-cuddle-v3-action="dismiss-synergy" aria-label="Dismiss combination bonus">×</button>
          </section>` : ""}
        ${hint ? `
          <section class="cuddle-v3-toast is-hint" role="status">
            <span class="cuddle-v3-toast-icon">💡</span>
            <div><small>Guesser Hint</small><strong>${hint.count > 1 ? `${hint.count} hints granted` : "Hint granted"}</strong><p>An exact letter and position ${hint.count > 1 ? "were" : "was"} revealed automatically.</p></div>
            <button type="button" data-cuddle-v3-action="dismiss-coach-hint" aria-label="Dismiss hint notice">×</button>
          </section>` : ""}
        ${meter ? `
          <section class="cuddle-v3-toast is-meter" role="status">
            <span class="cuddle-v3-toast-icon">🫶</span>
            <div><small>Cuddle Meter full</small><strong>${escapeHtml(meter.label || "Reward received")}</strong><p>The Cuddle Meter filled and granted its reward.</p></div>
            <button type="button" data-cuddle-v3-action="dismiss-coach-meter" aria-label="Dismiss Cuddle Meter notice">×</button>
          </section>` : ""}
      </div>`;
  }
  function cuddleV3EnhanceRenderedRun() {
    const state = currentState();
    if (!root || landing || !state || !game) return;

    if (typeof game.getMysteryKind === "function") {
      root.querySelectorAll("[data-card-glyph]").forEach(card => {
        const kind = game.getMysteryKind(card.dataset.cardGlyph);
        if (!kind) return;
        card.classList.add(`is-mystery-${kind}`);
        card.dataset.mysteryKind = kind;
      });
    }

    const shell = root.querySelector(".cuddle-shell") || root;
    const toasts = cuddleV3ToastStack(state);
    // The screen is updated in place (cuddle-morph.js), so last render's
    // notices may still be here: a dismissed one stayed on screen.
    const old = root.querySelector(".cuddle-v3-toast-stack");
    if (old && (!toasts || old.outerHTML.replace(/\s+/g, " ") !== toasts.trim().replace(/\s+/g, " "))) old.remove();
    if (toasts && !root.querySelector(".cuddle-v3-toast-stack")) shell.insertAdjacentHTML("beforeend", toasts);
    scheduleToastDismissals(state);
  }

  // Notices close themselves after a few seconds (the × still closes one
  // at once). They used to stay until dismissed, sitting over the play
  // area until the player found the ×.
  const TOAST_LIFETIME_MS = 6000;
  const TOAST_KINDS = [
    ["bossRewardNotice", "dismissBossRewardNotice"],
    ["burdenNotice", "dismissBurdenNotice"],
    ["synergyNotice", "dismissSynergyNotice"],
    ["coachHintNotice", "dismissCoachHintNotice"],
    ["coachMeterNotice", "dismissCoachMeterNotice"]
  ];
  const toastTimers = new Map();
  function scheduleToastDismissals(state) {
    TOAST_KINDS.forEach(([field, method]) => {
      const notice = state && state[field];
      const key = notice ? JSON.stringify(notice) : "";
      const pending = toastTimers.get(field);
      if (pending && pending.key === key) return;
      if (pending) clearTimeout(pending.timer);
      if (!notice) { toastTimers.delete(field); return; }
      const timer = setTimeout(() => {
        toastTimers.delete(field);
        const live = currentState();
        if (!live || !live[field] || JSON.stringify(live[field]) !== key) return;
        if (typeof game?.[method] !== "function") return;
        game[method]();
        render();
      }, TOAST_LIFETIME_MS);
      toastTimers.set(field, { key, timer });
    });
  }

  const cuddleV3OriginalSyncQuickModeTimer = syncQuickModeTimer;
  syncQuickModeTimer = function syncCuddleV3QuickModeTimer() {
    const state = currentState();
    if (state?.boss?.secondsPerGuess
        && typeof game?._bossActive === "function"
        && !game._bossActive()) {
      clearQuickModeTimer();
      return;
    }
    cuddleV3OriginalSyncQuickModeTimer();
  };

  const cuddleV3OriginalRender = render;
  render = function renderCuddleV3() {
    cuddleV3OriginalRender();
    cuddleV3EnhanceRenderedRun();
  };

  document.addEventListener("click", event => {
    const button = event.target.closest("[data-cuddle-v3-action]");
    if (!button) return;
    event.preventDefault();
    const action = button.dataset.cuddleV3Action;
    if (action === "dismiss-boss-reward") game?.dismissBossRewardNotice?.();
    else if (action === "dismiss-burden") game?.dismissBurdenNotice?.();
    else if (action === "dismiss-synergy") game?.dismissSynergyNotice?.();
    else if (action === "dismiss-coach-hint") game?.dismissCoachHintNotice?.();
    else if (action === "dismiss-coach-meter") game?.dismissCoachMeterNotice?.();
    else return;
    render();
  });
  /* UMT_CUDDLE_REBALANCE_V3: UI END */
  /* UMT_CUDDLE_CAMPAIGN_UI START */
  const cuddleCampaignOriginalRenderRun = renderRun;
  renderRun = function renderRunWithCampaignMap() {
    if (!window.CuddleCampaign || !game?.state) {
      return cuddleCampaignOriginalRenderRun();
    }
    if (game.state.status === "shop") {
      return window.CuddleCampaign.renderShop(game);
    }
    // A stage that leads straight back to the map (no reward screen, as in
    // the Tutorial run) keeps its board up while its solve plays and its
    // cash-out is showing; the map comes once it's collected.
    if (game.state.status === "branchMap" && window.CuddleBranchMap
        && !(finalPayoutShowing() && Array.isArray(game.state.history) && game.state.history.length)) {
      return window.CuddleBranchMap.renderMapScreen(game);
    }
    if (game.state.status === "playing" && game.state.roundIntroPending
        && typeof window.CuddleCampaign.renderRoundIntroMap === "function") {
      return window.CuddleCampaign.renderRoundIntroMap(game);
    }
    return window.CuddleCampaign.insertMap(cuddleCampaignOriginalRenderRun(), game);
  };

  const cuddleCampaignOriginalRender = render;
  render = function renderWithCampaignMap() {
    cuddleCampaignOriginalRender();
    window.CuddleCampaign?.afterRender?.(root, game, landing);
  };

  window.addEventListener("cuddle:campaign-update", () => {
    if (!landing && game?.state) render();
  });

  document.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest("[data-cuddle-campaign-action]");
    if (!button || !root?.contains(button)) return;
    event.preventDefault();
    const result = window.CuddleCampaign?.handleUiAction?.(
      game,
      button.dataset.cuddleCampaignAction,
      button.dataset.shopItemId
    ) || { ok: false, error: "Campaign action unavailable." };
    setUiMessage(result.ok ? (result.message || "") : result.error);
    resetActionMode();
    render();
  });
  /* UMT_CUDDLE_CAMPAIGN_UI END */
  document.addEventListener("DOMContentLoaded", () => {
    root = document.getElementById(ROOT_ID);
    document.getElementById("cuddleBtn")?.addEventListener("click", openCuddle);
    root?.addEventListener("click", handleClick);
    // The Seed box keeps its text across renders (they rebuild it).
    root?.addEventListener("input", event => {
      if (event.target && event.target.id === "cuddleSeedInput") seedDraft = String(event.target.value || "").slice(0, 16);
    });
    root?.addEventListener("change", event => {
      if (!event.target || event.target.id !== "cuddleDifficultySelect") return;
      pickDifficulty(event.target.value);
      render();
    });
  });

  window.CuddleMode = Object.freeze({ open: openCuddle });
}());
